/**
 * Reading the Alertmanager configuration.
 *
 * Two matcher syntaxes are in the wild and both are read. The modern one is a
 * list of strings — `matchers: ['severity="critical"']` — and the deprecated
 * pair `match:` and `match_re:` is still in most configurations that have been
 * running for a while. A tool that read only one of them would silently
 * conclude that half the tree matches nothing.
 */

import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { asArray, asMap, asString, asStringArray, isMap, parseYaml, type YamlMap, type YamlValue } from '../yaml.ts';
import type { InhibitRule, Matcher, Receiver, Route, RoutingConfig } from '../types.ts';

/** Where the configuration usually lives. */
const CONFIG_FILES = [
  'alertmanager.yml',
  'alertmanager.yaml',
  'config/alertmanager.yml',
  'alertmanager/alertmanager.yml',
  'alertmanager/config.yml',
  'deploy/alertmanager.yml',
];

/** Keys that mean "this receiver actually sends something". */
const NOTIFIER_KEYS = [
  'email_configs', 'slack_configs', 'pagerduty_configs', 'webhook_configs',
  'opsgenie_configs', 'victorops_configs', 'pushover_configs', 'wechat_configs',
  'telegram_configs', 'sns_configs', 'discord_configs', 'webex_configs',
  'msteams_configs', 'msteamsv2_configs', 'jira_configs', 'rocketchat_configs',
];

export async function readAlertmanager(
  root: string,
  explicit?: string,
): Promise<RoutingConfig | null> {
  const candidates = explicit === undefined ? CONFIG_FILES : [explicit];

  for (const relative of candidates) {
    const absolute = path.resolve(root, relative);
    const info = await stat(absolute).catch(() => undefined);
    if (info?.isFile() !== true) continue;

    const source = await readFile(absolute, 'utf8').catch(() => undefined);
    if (source === undefined) continue;

    const parsed = parseYaml(source);
    const document = asMap(parsed.value);
    if (document === null) continue;
    // A file with no `route:` is not an Alertmanager configuration.
    if (document['route'] === undefined && document['receivers'] === undefined) continue;

    return {
      file: relative,
      root: readRoute(document['route'], 'root', parsed.lines, 'route'),
      receivers: readReceivers(document['receivers'], parsed.lines),
      inhibitions: readInhibitions(document['inhibit_rules'], parsed.lines),
    };
  }

  return null;
}

export function readRoute(
  value: YamlValue | undefined,
  routePath: string,
  lines: ReadonlyMap<string, number>,
  key: string,
): Route | null {
  const map = asMap(value);
  if (map === null) return null;

  const children: Route[] = [];
  for (const [index, child] of asArray(map['routes']).entries()) {
    const parsed = readRoute(child, `${routePath}.${index}`, lines, `${key}.routes[${index}]`);
    if (parsed !== null) children.push(parsed);
  }

  return {
    path: routePath,
    receiver: asString(map['receiver']),
    matchers: readMatchers(map),
    continue: map['continue'] === true,
    routes: children,
    line: lines.get(key) ?? 1,
  };
}

/**
 * Matchers from all three spellings.
 *
 * `matchers` is the current one; `match` and `match_re` are deprecated and
 * still everywhere. Alertmanager applies all of them together, so they are
 * collected into one list.
 */
export function readMatchers(map: YamlMap): Matcher[] {
  const matchers: Matcher[] = [];

  for (const entry of asStringArray(map['matchers'])) {
    const parsed = parseMatcher(entry);
    if (parsed !== null) matchers.push(parsed);
  }

  const match = asMap(map['match']);
  if (match !== null) {
    for (const [label, value] of Object.entries(match)) {
      matchers.push({ label, operator: '=', value: stringify(value) });
    }
  }

  const matchRe = asMap(map['match_re']);
  if (matchRe !== null) {
    for (const [label, value] of Object.entries(matchRe)) {
      matchers.push({ label, operator: '=~', value: stringify(value) });
    }
  }

  return matchers;
}

/** `severity="critical"`, `team!~"^(a|b)$"`, and the unquoted forms. */
export function parseMatcher(text: string): Matcher | null {
  const parsed = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(=~|!~|!=|=)\s*(.*?)\s*$/.exec(text);
  const label = parsed?.[1];
  const operator = parsed?.[2];
  const raw = parsed?.[3];

  if (label === undefined || operator === undefined || raw === undefined) return null;

  const value = /^"(.*)"$/.exec(raw)?.[1] ?? /^'(.*)'$/.exec(raw)?.[1] ?? raw;

  return { label, operator: operator as Matcher['operator'], value };
}

function readReceivers(
  value: YamlValue | undefined,
  lines: ReadonlyMap<string, number>,
): Receiver[] {
  const receivers: Receiver[] = [];

  for (const [index, entry] of asArray(value).entries()) {
    const map = asMap(entry);
    if (map === null) continue;

    const name = asString(map['name']);
    if (name === null) continue;

    receivers.push({
      name,
      notifiers: NOTIFIER_KEYS.filter((key) => asArray(map[key]).length > 0),
      line: lines.get(`receivers[${index}]`) ?? 1,
    });
  }

  return receivers;
}

function readInhibitions(
  value: YamlValue | undefined,
  lines: ReadonlyMap<string, number>,
): InhibitRule[] {
  const rules: InhibitRule[] = [];

  for (const [index, entry] of asArray(value).entries()) {
    const map = asMap(entry);
    if (map === null) continue;

    rules.push({
      source: readScopedMatchers(map, 'source'),
      target: readScopedMatchers(map, 'target'),
      equal: asStringArray(map['equal']),
      line: lines.get(`inhibit_rules[${index}]`) ?? 1,
    });
  }

  return rules;
}

/** An inhibition rule spells its matchers `source_matchers` / `target_match`. */
function readScopedMatchers(map: YamlMap, scope: 'source' | 'target'): Matcher[] {
  const scoped: YamlMap = {};

  const matchers = map[`${scope}_matchers`];
  const match = map[`${scope}_match`];
  const matchRe = map[`${scope}_match_re`];

  if (matchers !== undefined) scoped['matchers'] = matchers;
  if (match !== undefined) scoped['match'] = match;
  if (matchRe !== undefined) scoped['match_re'] = matchRe;

  return readMatchers(scoped);
}

function stringify(value: YamlValue): string {
  if (typeof value === 'string') return value;
  if (value === null) return '';
  if (isMap(value) || Array.isArray(value)) return '';
  return String(value);
}
