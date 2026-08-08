/**
 * The analysis.
 *
 * One question, asked of every alerting rule in the repository: if this fires
 * at three in the morning, does a human find out?
 *
 * Alertmanager never answers "no route matched". If nothing you wrote applies,
 * the alert is delivered by whatever route it stopped at — usually the root,
 * usually a receiver called `default` or `null` that somebody added to make the
 * config validate. The alert fires, the pipeline is healthy, the dashboards are
 * green, and the page goes into a channel nobody has opened since the migration.
 *
 * `amtool config routes test` can answer this for one label set you type by
 * hand. Nothing answers it for every rule you have.
 */

import path from 'node:path';
import { readAlertmanager } from './scan/alertmanager.ts';
import { readRules } from './scan/rules.ts';
import { flatten, matches, resolve, subsumes } from './route/match.ts';
import type {
  AlertRule, Destination, Evidence, Finding, InhibitRule, Options, Receiver,
  Report, Route, RoutingConfig, Severity,
} from './types.ts';

const SEVERITY_ORDER: Readonly<Record<Severity, number>> = { error: 3, warning: 2, info: 1 };
const MAX_LISTED = 10;

/** Receiver names that conventionally mean "throw this away". */
const BLACKHOLE = /^(null|blackhole|devnull|dev-null|none|noop|drop|discard|default)$/i;

export async function analyze(options: Options): Promise<Report> {
  const root = path.resolve(options.root);
  const warnings: string[] = [];

  const scan = await readRules(root);
  warnings.push(...scan.warnings);

  const config = await readAlertmanager(root, options.config);

  if (scan.rules.length === 0) {
    return empty(config?.file ?? null, [...warnings, 'no alerting rules found — nothing here to check']);
  }

  if (config === null || config.root === null) {
    return {
      summary: {
        alerts: scan.rules.length, reaching: 0, unpaged: 0,
        routeFile: null, ruleFiles: scan.files,
      },
      destinations: [],
      findings: [noConfig(scan.rules, options.config)],
      warnings,
    };
  }

  const byName = new Map(config.receivers.map((receiver) => [receiver.name, receiver]));
  const destinations = scan.rules.map((rule) => resolve(config.root as Route, rule));

  const findings = [
    ...checkFellThrough(destinations, config),
    ...checkSilentReceivers(destinations, byName, config),
    ...checkUnreachableRoutes(config),
    ...checkUnusedReceivers(config, destinations),
    ...checkAlwaysInhibited(scan.rules, config),
    ...checkTemplatedLabels(scan.rules, config),
  ];

  const unpaged = new Set(
    findings
      .filter((finding) => finding.severity === 'error')
      .flatMap((finding) => finding.evidence.map((entry) => entry.text)),
  );

  const reaching = destinations.filter((destination) =>
    destination.receivers.some((name) => {
      const receiver = byName.get(name);
      return receiver !== undefined && receiver.notifiers.length > 0 && !BLACKHOLE.test(name);
    })).length;

  return {
    summary: {
      alerts: scan.rules.length,
      reaching,
      unpaged: scan.rules.length - reaching,
      routeFile: config.file,
      ruleFiles: scan.files,
    },
    destinations,
    findings: findings.sort(bySeverityThenPlace),
    warnings,
  };
}

function empty(routeFile: string | null, warnings: string[]): Report {
  return {
    summary: { alerts: 0, reaching: 0, unpaged: 0, routeFile, ruleFiles: [] },
    destinations: [],
    findings: [],
    warnings,
  };
}

function bySeverityThenPlace(a: Finding, b: Finding): number {
  const bySeverity = SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity];
  if (bySeverity !== 0) return bySeverity;
  if (a.file !== b.file) return a.file.localeCompare(b.file);
  return a.line - b.line;
}

function noConfig(rules: readonly AlertRule[], explicit?: string): Finding {
  return {
    ruleId: 'no-alertmanager-config',
    severity: 'info',
    title: explicit === undefined
      ? `${rules.length} alerting rule${rules.length === 1 ? '' : 's'} found, and no Alertmanager configuration to route them`
      : `no Alertmanager configuration at ${explicit}`,
    consequence:
      'Where an alert goes is decided entirely by the routing tree, so without it nothing here can be checked. Reporting a clean result would be an answer that was never computed — which is the same class of silence this tool exists to find.',
    fix: 'Point the tool at the repository holding alertmanager.yml, or pass --config <path>.',
    file: rules[0]?.file ?? '.',
    line: 1,
    evidence: rules.slice(0, MAX_LISTED).map((rule) => ({
      text: rule.name, file: rule.file, line: rule.line,
    })),
  };
}

function evidenceFor(destinations: readonly Destination[]): Evidence[] {
  return destinations.slice(0, MAX_LISTED).map((destination) => ({
    text: destination.rule.name,
    file: destination.rule.file,
    line: destination.rule.line,
  }));
}

/**
 * Alerts that no route was written for.
 *
 * They are not dropped — Alertmanager always delivers — so they land on the
 * root receiver. That is fine if the root receiver pages somebody, and it is
 * the quietest possible failure if it does not.
 */
export function checkFellThrough(
  destinations: readonly Destination[],
  config: RoutingConfig,
): Finding[] {
  const fallen = destinations.filter((destination) => destination.fellThrough);
  if (fallen.length === 0) return [];

  const rootReceiver = config.root?.receiver ?? null;
  const receiver = rootReceiver === null
    ? undefined
    : config.receivers.find((entry) => entry.name === rootReceiver);

  const silent = rootReceiver === null
    || BLACKHOLE.test(rootReceiver)
    || (receiver?.notifiers.length ?? 0) === 0;

  return [{
    ruleId: silent ? 'alert-reaches-nobody' : 'alert-falls-through-to-root',
    severity: silent ? 'error' : 'warning',
    title: silent
      ? `${fallen.length} alert${fallen.length === 1 ? ' matches' : 's match'} no route and end${fallen.length === 1 ? 's' : ''} at \`${rootReceiver ?? 'no receiver'}\`, which notifies nothing`
      : `${fallen.length} alert${fallen.length === 1 ? ' matches' : 's match'} no route and fall${fallen.length === 1 ? 's' : ''} through to \`${rootReceiver}\``,
    consequence: silent
      ? 'Alertmanager never reports that nothing matched — it delivers to whatever route the alert stopped at, and that is the root. The root receiver here sends nothing, so these alerts fire, appear in the Alertmanager UI, and reach no human at all. Every dashboard involved stays green.'
      : 'Nothing was written for these alerts, so they are handled by the catch-all. That may be intended. It is worth knowing, because the catch-all is where alerts go to be ignored once it collects more than a handful.',
    fix: silent
      ? 'Add a route whose matchers cover these alerts, or give the root receiver a real notifier so the catch-all is at least audible.'
      : 'Add routes for these alerts, or confirm the catch-all is genuinely watched.',
    file: config.file,
    line: config.root?.line ?? 1,
    evidence: evidenceFor(fallen),
  }];
}

/**
 * Alerts routed to a receiver that sends nothing.
 *
 * A receiver with a name and no notifier blocks is valid configuration and is
 * how a `null` receiver is written on purpose. It is also what a receiver looks
 * like after somebody removes a broken integration and means to come back to it.
 */
export function checkSilentReceivers(
  destinations: readonly Destination[],
  byName: ReadonlyMap<string, Receiver>,
  config: RoutingConfig,
): Finding[] {
  const grouped = new Map<string, Destination[]>();

  for (const destination of destinations) {
    if (destination.fellThrough) continue;

    for (const name of destination.receivers) {
      const receiver = byName.get(name);
      // A receiver named by a route but never defined is a configuration error
      // Alertmanager itself rejects; `amtool check-config` says so better.
      if (receiver === undefined) continue;
      if (receiver.notifiers.length > 0 && !BLACKHOLE.test(name)) continue;

      const group = grouped.get(name);
      if (group === undefined) grouped.set(name, [destination]);
      else group.push(destination);
    }
  }

  return [...grouped].map(([name, group]) => {
    const receiver = byName.get(name);
    const isNamedNull = BLACKHOLE.test(name);

    return {
      ruleId: 'receiver-notifies-nothing',
      severity: (isNamedNull ? 'warning' : 'error') as Severity,
      title: `${group.length} alert${group.length === 1 ? ' routes' : 's route'} to \`${name}\`, which has no notifier`,
      consequence: isNamedNull
        ? 'The name suggests this is deliberate, and discarding noisy alerts is a legitimate thing to do. It is listed because a route into a black hole looks identical to a route that works, and the difference matters when somebody is deciding whether an alert is covered.'
        : 'The receiver exists, the route matches, and Alertmanager reports success — it delivered the alert to a receiver that was configured to do nothing with it. There is no error anywhere: not in the logs, not in the UI, not in any check. The alert is simply never seen.',
      fix: isNamedNull
        ? 'Nothing, if this is intended — consider naming it `null` so it reads as deliberate.'
        : `Add a notifier block to \`${name}\`, or route these alerts somewhere that has one.`,
      file: config.file,
      line: receiver?.line ?? 1,
      evidence: evidenceFor(group),
    };
  });
}

/**
 * Routes that can never be reached.
 *
 * Children are tried in order and the first match wins unless it sets
 * `continue`. A broad route placed above a narrow sibling makes the sibling
 * dead — the same shape as a misordered redirect file, and just as silent.
 */
export function checkUnreachableRoutes(config: RoutingConfig): Finding[] {
  if (config.root === null) return [];

  const findings: Finding[] = [];

  for (const node of flatten(config.root)) {
    for (const [index, later] of node.routes.entries()) {
      const shadow = node.routes
        .slice(0, index)
        .find((earlier) => subsumes(earlier, later));

      if (shadow === undefined) continue;

      findings.push({
        ruleId: 'route-unreachable',
        severity: 'error',
        title: `the route at \`${later.path}\` can never be reached`,
        consequence:
          'Alertmanager takes the first child whose matchers all pass and stops there unless that child sets `continue: true`. An earlier sibling here matches everything this route matches, so nothing ever reaches it. The receiver it names is never used, and the configuration reads as though those alerts are handled.',
        fix: `Move this route above \`${shadow.path}\`, or set \`continue: true\` on \`${shadow.path}\` so the search carries on.`,
        file: config.file,
        line: later.line,
        evidence: [
          { text: `shadowed by ${shadow.path}: ${describe(shadow)}`, file: config.file, line: shadow.line },
          { text: `this route: ${describe(later)}`, file: config.file, line: later.line },
        ],
      });
    }
  }

  return findings;
}

/** Receivers nothing routes to. */
export function checkUnusedReceivers(
  config: RoutingConfig,
  destinations: readonly Destination[],
): Finding[] {
  if (config.root === null) return [];

  const named = new Set(
    flatten(config.root)
      .map((route) => route.receiver)
      .filter((name): name is string => name !== null),
  );

  const unused = config.receivers.filter((receiver) => !named.has(receiver.name));
  if (unused.length === 0) return [];

  // Only interesting when something else is going wrong: an unused receiver in
  // an otherwise healthy config is usually one prepared for future use.
  const reached = new Set(destinations.flatMap((destination) => destination.receivers));
  if (unused.every((receiver) => reached.has(receiver.name))) return [];

  return [{
    ruleId: 'receiver-never-routed-to',
    severity: 'warning',
    title: `${unused.length} receiver${unused.length === 1 ? ' is' : 's are'} defined and never routed to`,
    consequence:
      'A receiver no route names is configuration that does nothing. Usually it is left over from a route that was renamed or removed, and it makes the file read as though those notifications are still wired up — which is exactly the impression somebody checks against when they ask whether an alert is covered.',
    fix: 'Route something to it, or remove it.',
    file: config.file,
    line: unused[0]?.line ?? 1,
    evidence: unused.slice(0, MAX_LISTED).map((receiver) => ({
      text: receiver.name, file: config.file, line: receiver.line,
    })),
  }];
}

/**
 * Alerts an inhibition rule always suppresses.
 *
 * Inhibition is for hiding a symptom while its cause is already paging. A rule
 * whose target matches an alert whose own labels also satisfy the source is a
 * rule that suppresses it against itself, permanently.
 */
export function checkAlwaysInhibited(
  rules: readonly AlertRule[],
  config: RoutingConfig,
): Finding[] {
  const findings: Finding[] = [];

  for (const inhibition of config.inhibitions) {
    if (inhibition.source.length === 0 || inhibition.target.length === 0) continue;

    const always = rules.filter((rule) =>
      inhibition.target.every((matcher) => matches(matcher, rule.labels))
      && inhibition.source.every((matcher) => matches(matcher, rule.labels)));

    if (always.length === 0) continue;

    findings.push({
      ruleId: 'alert-always-inhibited',
      severity: 'error',
      title: always.length === 1
        ? 'an alert matches both sides of an inhibition rule'
        : `${always.length} alerts match both sides of an inhibition rule`,
      consequence:
        'An inhibition rule silences the target while the source is firing. These alerts satisfy both, so each one silences itself the moment it fires. It is routed correctly, it appears in the Alertmanager UI, and no notification is ever sent — the most convincing form of a covered alert that is not.',
      fix: 'Narrow the source or target matchers so a single alert cannot satisfy both.',
      file: config.file,
      line: inhibition.line,
      evidence: [
        { text: `source: ${describeMatchers(inhibition.source)}`, file: config.file, line: inhibition.line },
        { text: `target: ${describeMatchers(inhibition.target)}`, file: config.file, line: inhibition.line },
        ...always.slice(0, MAX_LISTED).map((rule) => ({
          text: rule.name, file: rule.file, line: rule.line,
        })),
      ],
    });
  }

  return findings;
}

/**
 * Alerts whose routing depends on a label the tool cannot resolve.
 *
 * A templated label is a real value at run time and an unknown here. Rather
 * than guess — in either direction — the affected alerts are listed so a person
 * can check them with `amtool`, which can be given a concrete label set.
 */
export function checkTemplatedLabels(
  rules: readonly AlertRule[],
  config: RoutingConfig,
): Finding[] {
  if (config.root === null) return [];

  const routed = new Set(
    flatten(config.root).flatMap((route) => route.matchers.map((matcher) => matcher.label)),
  );

  const affected = rules.filter((rule) =>
    rule.templatedLabels.some((label) => routed.has(label)));

  if (affected.length === 0) return [];

  return [{
    ruleId: 'routing-label-is-templated',
    severity: 'info',
    title: `${affected.length} alert${affected.length === 1 ? ' sets a routing label' : 's set routing labels'} from a template`,
    consequence:
      'The routing tree matches on these labels, and their values are only known when the alert fires against real series. Everything above is computed from the labels that could be read; for these rules the answer depends on data this tool does not have.',
    fix: 'Check these with `amtool config routes test` against a concrete label set, or set the routing labels to literals and keep templates for annotations.',
    file: affected[0]?.file ?? config.file,
    line: affected[0]?.line ?? 1,
    evidence: affected.slice(0, MAX_LISTED).map((rule) => ({
      text: `${rule.name} — templated: ${rule.templatedLabels.join(', ')}`,
      file: rule.file,
      line: rule.line,
    })),
  }];
}

function describe(route: Route): string {
  const matchers = describeMatchers(route.matchers);
  const receiver = route.receiver === null ? '' : ` → ${route.receiver}`;
  return `${matchers === '' ? 'no matchers' : matchers}${receiver}`;
}

function describeMatchers(matchers: readonly { label: string; operator: string; value: string }[]): string {
  return matchers.map((matcher) => `${matcher.label}${matcher.operator}"${matcher.value}"`).join(', ');
}

export { BLACKHOLE };
export type { InhibitRule };
