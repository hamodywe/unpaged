import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import {
  analyze, checkAlwaysInhibited, checkFellThrough, checkSilentReceivers,
  checkTemplatedLabels, checkUnreachableRoutes, checkUnusedReceivers,
} from '../src/analyze.ts';
import { anchored, flatten, matches, resolve, routeMatches, subsumes } from '../src/route/match.ts';
import { parseMatcher, readAlertmanager, readMatchers } from '../src/scan/alertmanager.ts';
import { readRules } from '../src/scan/rules.ts';
import { parseYaml, asMap } from '../src/yaml.ts';
import type { AlertRule, Matcher, Receiver, Route, RoutingConfig } from '../src/types.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SILENT = path.join(REPO_ROOT, 'examples', 'silent');
const HEARD = path.join(REPO_ROOT, 'examples', 'heard');

const ids = (findings: readonly { ruleId: string }[]) => new Set(findings.map((f) => f.ruleId));

const alert = (name: string, labels: Record<string, string> = {}): AlertRule => ({
  file: 'rules.yml', group: 'g', name,
  labels: { alertname: name, ...labels },
  templatedLabels: [], expr: 'up == 0', forDuration: null, line: 1,
});

const route = (
  routePath: string,
  matchers: Matcher[],
  receiver: string | null,
  routes: Route[] = [],
  continues = false,
): Route => ({ path: routePath, receiver, matchers, continue: continues, routes, line: 1 });

const eq = (label: string, value: string): Matcher => ({ label, operator: '=', value });

const config = (root: Route | null, receivers: Receiver[] = []): RoutingConfig => ({
  file: 'alertmanager.yml', root, receivers, inhibitions: [],
});

const receiver = (name: string, notifiers: string[] = []): Receiver => ({ name, notifiers, line: 1 });

describe('matchers', () => {
  it('compares an absent label as the empty string', () => {
    assert.equal(matches(eq('team', ''), {}), true);
    assert.equal(matches(eq('team', 'platform'), {}), false);
  });

  it('handles the four operators', () => {
    const labels = { severity: 'critical' };
    assert.equal(matches({ label: 'severity', operator: '=', value: 'critical' }, labels), true);
    assert.equal(matches({ label: 'severity', operator: '!=', value: 'critical' }, labels), false);
    assert.equal(matches({ label: 'severity', operator: '=~', value: 'crit.*' }, labels), true);
    assert.equal(matches({ label: 'severity', operator: '!~', value: 'crit.*' }, labels), false);
  });

  it('anchors regular expressions the way Alertmanager does', () => {
    // `severity=~"crit"` must NOT match `critical`.
    assert.equal(anchored('crit').test('critical'), false);
    assert.equal(anchored('crit.*').test('critical'), true);
  });

  it('treats an invalid expression as matching nothing', () => {
    assert.equal(anchored('([').test('anything'), false);
  });

  it('parses the modern matcher syntax', () => {
    assert.deepEqual(parseMatcher('severity="critical"'), { label: 'severity', operator: '=', value: 'critical' });
    assert.deepEqual(parseMatcher('team!~"^(a|b)$"'), { label: 'team', operator: '!~', value: '^(a|b)$' });
    assert.deepEqual(parseMatcher('severity=page'), { label: 'severity', operator: '=', value: 'page' });
  });

  it('reads the deprecated match and match_re together with matchers', () => {
    const map = asMap(parseYaml(
      "matchers: ['a=\"1\"']\nmatch:\n  b: '2'\nmatch_re:\n  c: 'x.*'\n",
    ).value);
    const parsed = readMatchers(map ?? {});

    assert.equal(parsed.length, 3);
    assert.ok(parsed.some((m) => m.label === 'b' && m.operator === '='));
    assert.ok(parsed.some((m) => m.label === 'c' && m.operator === '=~'));
  });

  it('requires every matcher on a route to pass', () => {
    const node = route('root.0', [eq('a', '1'), eq('b', '2')], 'x');
    assert.equal(routeMatches(node, { a: '1', b: '2' }), true);
    assert.equal(routeMatches(node, { a: '1' }), false);
  });
});

describe('walking the routing tree', () => {
  it('takes the first matching child and stops', () => {
    const root = route('root', [], 'fallback', [
      route('root.0', [eq('severity', 'page')], 'pagerduty'),
      route('root.1', [eq('severity', 'page')], 'slack'),
    ]);
    assert.deepEqual(resolve(root, alert('A', { severity: 'page' })).receivers, ['pagerduty']);
  });

  it('carries on past a match that sets continue', () => {
    const root = route('root', [], 'fallback', [
      route('root.0', [eq('severity', 'page')], 'pagerduty', [], true),
      route('root.1', [eq('severity', 'page')], 'slack'),
    ]);
    assert.deepEqual(resolve(root, alert('A', { severity: 'page' })).receivers, ['pagerduty', 'slack']);
  });

  it('delivers to the current node when no child matches', () => {
    // The rule that makes an unrouted alert land somewhere silently.
    const root = route('root', [], 'fallback', [
      route('root.0', [eq('severity', 'page')], 'pagerduty'),
    ]);
    const destination = resolve(root, alert('A', { severity: 'critical' }));

    assert.deepEqual(destination.receivers, ['fallback']);
    assert.equal(destination.fellThrough, true);
  });

  it('descends into a nested route', () => {
    const root = route('root', [], 'fallback', [
      route('root.0', [eq('team', 'platform')], 'team-default', [
        route('root.0.0', [eq('severity', 'page')], 'pagerduty'),
      ]),
    ]);
    assert.deepEqual(
      resolve(root, alert('A', { team: 'platform', severity: 'page' })).receivers,
      ['pagerduty'],
    );
  });

  it('uses the parent receiver when a nested route matches nothing', () => {
    const root = route('root', [], 'fallback', [
      route('root.0', [eq('team', 'platform')], 'team-default', [
        route('root.0.0', [eq('severity', 'page')], 'pagerduty'),
      ]),
    ]);
    assert.deepEqual(
      resolve(root, alert('A', { team: 'platform', severity: 'warning' })).receivers,
      ['team-default'],
    );
  });

  it('flattens the tree in the order it is tried', () => {
    const root = route('root', [], 'a', [route('root.0', [], 'b', [route('root.0.0', [], 'c')])]);
    assert.deepEqual(flatten(root).map((node) => node.path), ['root', 'root.0', 'root.0.0']);
  });
});

describe('unreachable siblings', () => {
  it('knows a broad equality route subsumes a narrower one', () => {
    const earlier = route('root.0', [eq('team', 'platform')], 'a');
    const later = route('root.1', [eq('team', 'platform'), eq('severity', 'page')], 'b');
    assert.equal(subsumes(earlier, later), true);
  });

  it('knows a route with no matchers subsumes everything', () => {
    assert.equal(subsumes(route('root.0', [], 'a'), route('root.1', [eq('x', '1')], 'b')), true);
  });

  it('does not claim subsumption when the earlier route continues', () => {
    const earlier = route('root.0', [eq('team', 'platform')], 'a', [], true);
    const later = route('root.1', [eq('team', 'platform'), eq('severity', 'page')], 'b');
    assert.equal(subsumes(earlier, later), false);
  });

  it('refuses to reason about regular expressions', () => {
    // A regex that happens to subsume another is left alone; a wrong answer
    // here would accuse a working route of being dead.
    const earlier = route('root.0', [{ label: 'team', operator: '=~', value: '.*' }], 'a');
    assert.equal(subsumes(earlier, route('root.1', [eq('team', 'x')], 'b')), false);
  });

  it('reports the dead route with the one that shadows it', () => {
    const root = route('root', [], 'fallback', [
      route('root.0', [eq('severity', 'page')], 'a'),
      route('root.1', [eq('severity', 'page'), eq('team', 'x')], 'b'),
    ]);
    const findings = checkUnreachableRoutes(config(root));

    assert.equal(findings[0]?.ruleId, 'route-unreachable');
    assert.match(findings[0]?.fix ?? '', /root\.0/);
  });
});

describe('alerts that fall through', () => {
  const root = route('root', [], 'null', [route('root.0', [eq('severity', 'page')], 'pd')]);

  it('is an error when the root receiver notifies nothing', () => {
    const destinations = [resolve(root, alert('A', { severity: 'critical' }))];
    const findings = checkFellThrough(destinations, config(root, [receiver('null')]));

    assert.equal(findings[0]?.ruleId, 'alert-reaches-nobody');
    assert.equal(findings[0]?.severity, 'error');
  });

  it('is only a warning when the catch-all is audible', () => {
    const audible = route('root', [], 'slack', [route('root.0', [eq('severity', 'page')], 'pd')]);
    const destinations = [resolve(audible, alert('A', { severity: 'critical' }))];
    const findings = checkFellThrough(destinations, config(audible, [receiver('slack', ['slack_configs'])]));

    assert.equal(findings[0]?.ruleId, 'alert-falls-through-to-root');
    assert.equal(findings[0]?.severity, 'warning');
  });

  it('says nothing when every alert matches a route', () => {
    const destinations = [resolve(root, alert('A', { severity: 'page' }))];
    assert.deepEqual(checkFellThrough(destinations, config(root, [receiver('null')])), []);
  });
});

describe('receivers that notify nothing', () => {
  const root = route('root', [], 'slack', [route('root.0', [eq('severity', 'ticket')], 'jira')]);

  it('reports a receiver with no notifier block', () => {
    const destinations = [resolve(root, alert('A', { severity: 'ticket' }))];
    const byName = new Map([['jira', receiver('jira')], ['slack', receiver('slack', ['slack_configs'])]]);
    const findings = checkSilentReceivers(destinations, byName, config(root, [...byName.values()]));

    assert.equal(findings[0]?.ruleId, 'receiver-notifies-nothing');
    assert.equal(findings[0]?.severity, 'error');
  });

  it('is gentler about one that is named like a black hole', () => {
    const discard = route('root', [], 'slack', [route('root.0', [eq('severity', 'noise')], 'null')]);
    const destinations = [resolve(discard, alert('A', { severity: 'noise' }))];
    const byName = new Map([['null', receiver('null')], ['slack', receiver('slack', ['slack_configs'])]]);
    const findings = checkSilentReceivers(destinations, byName, config(discard, [...byName.values()]));

    assert.equal(findings[0]?.severity, 'warning', 'discarding noise on purpose is legitimate');
  });

  it('accepts a receiver with a notifier', () => {
    const destinations = [resolve(root, alert('A', { severity: 'ticket' }))];
    const byName = new Map([
      ['jira', receiver('jira', ['webhook_configs'])],
      ['slack', receiver('slack', ['slack_configs'])],
    ]);
    assert.deepEqual(checkSilentReceivers(destinations, byName, config(root, [...byName.values()])), []);
  });
});

describe('unused receivers', () => {
  it('reports one no route names', () => {
    const root = route('root', [], 'slack', []);
    const findings = checkUnusedReceivers(
      config(root, [receiver('slack', ['slack_configs']), receiver('old', ['email_configs'])]),
      [],
    );
    assert.equal(findings[0]?.ruleId, 'receiver-never-routed-to');
  });

  it('says nothing when every receiver is named', () => {
    const root = route('root', [], 'slack', []);
    assert.deepEqual(checkUnusedReceivers(config(root, [receiver('slack', ['slack_configs'])]), []), []);
  });
});

describe('inhibition that never lifts', () => {
  it('reports an alert matching both sides', () => {
    const withRule: RoutingConfig = {
      ...config(route('root', [], 'x')),
      inhibitions: [{
        source: [eq('severity', 'page')],
        target: [eq('scope', 'node')],
        equal: ['team'],
        line: 1,
      }],
    };
    const findings = checkAlwaysInhibited([alert('A', { severity: 'page', scope: 'node' })], withRule);
    assert.equal(findings[0]?.ruleId, 'alert-always-inhibited');
  });

  it('accepts a rule whose sides cannot both apply', () => {
    const withRule: RoutingConfig = {
      ...config(route('root', [], 'x')),
      inhibitions: [{
        source: [eq('alertname', 'NodeDown')],
        target: [eq('scope', 'node-service')],
        equal: ['instance'],
        line: 1,
      }],
    };
    assert.deepEqual(
      checkAlwaysInhibited([alert('ServiceDown', { scope: 'node-service' })], withRule),
      [],
    );
  });
});

describe('templated routing labels', () => {
  it('lists alerts whose routing label cannot be resolved', () => {
    const root = route('root', [], 'x', [route('root.0', [eq('severity', 'page')], 'pd')]);
    const templated: AlertRule = { ...alert('A'), templatedLabels: ['severity'] };
    const findings = checkTemplatedLabels([templated], config(root));

    assert.equal(findings[0]?.ruleId, 'routing-label-is-templated');
    assert.equal(findings[0]?.severity, 'info', 'this is an admission, not an accusation');
  });

  it('says nothing when the templated label is not routed on', () => {
    const root = route('root', [], 'x', [route('root.0', [eq('severity', 'page')], 'pd')]);
    const templated: AlertRule = { ...alert('A'), templatedLabels: ['summary_extra'] };
    assert.deepEqual(checkTemplatedLabels([templated], config(root)), []);
  });
});

describe('reading rule files', () => {
  it('finds alerts and adds the implicit alertname label', async () => {
    const scan = await readRules(SILENT);
    const found = scan.rules.find((rule) => rule.name === 'ApiDown');

    assert.notEqual(found, undefined);
    assert.equal(found?.labels['alertname'], 'ApiDown');
    assert.equal(found?.labels['severity'], 'page');
  });

  it('ignores recording rules, which notify nobody by design', async () => {
    const scan = await readRules(SILENT);
    assert.ok(scan.rules.every((rule) => rule.name !== ''));
  });

  it('reads the routing tree and the receivers', async () => {
    const parsed = await readAlertmanager(SILENT);
    assert.equal(parsed?.root?.receiver, 'null');
    assert.ok((parsed?.receivers.length ?? 0) >= 4);
    assert.equal(parsed?.inhibitions.length, 1);
  });
});

describe('the silent fixture', () => {
  it('finds every mechanism', async () => {
    const rules = ids((await analyze({ root: SILENT })).findings);
    for (const id of [
      'alert-reaches-nobody', 'route-unreachable', 'receiver-notifies-nothing',
      'alert-always-inhibited', 'receiver-never-routed-to',
    ]) {
      assert.ok(rules.has(id), `missing ${id}`);
    }
  });

  it('counts three of five alerts as paging nobody', async () => {
    const { summary } = await analyze({ root: SILENT });
    assert.equal(summary.alerts, 5);
    assert.equal(summary.unpaged, 3);
  });

  it('says where each alert actually ends up', async () => {
    const report = await analyze({ root: SILENT });
    const database = report.destinations.find((d) => d.rule.name === 'DatabaseConnectionsExhausted');

    assert.deepEqual(database?.receivers, ['null']);
    assert.equal(database?.fellThrough, true);
  });
});

describe('the heard fixture', () => {
  it('stays completely silent', async () => {
    // A rule that fires on a routing tree doing everything right fires
    // everywhere.
    const report = await analyze({ root: HEARD });
    assert.deepEqual(report.findings, []);
    assert.equal(report.summary.unpaged, 0);
  });

  it('routes the same alerts to real receivers', async () => {
    // Silence is not achieved by routing everything to one catch-all.
    const report = await analyze({ root: HEARD });
    const targets = new Set(report.destinations.flatMap((d) => d.receivers));
    assert.ok(targets.size >= 3, 'the fixture should exercise several receivers');
  });

  it('produces the same report twice', async () => {
    assert.equal(
      JSON.stringify(await analyze({ root: HEARD })),
      JSON.stringify(await analyze({ root: HEARD })),
    );
  });
});

describe('a repository with rules and no routing', () => {
  it('says so rather than reporting clean', async () => {
    const report = await analyze({ root: SILENT, config: 'nope.yml' });
    assert.equal(report.summary.routeFile, null);
    assert.equal(report.findings[0]?.ruleId, 'no-alertmanager-config');
  });
});
