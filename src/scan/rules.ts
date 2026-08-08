/**
 * Reading Prometheus alerting rules.
 *
 * Only the labels matter here, because labels are the entire input to routing.
 * A label whose value is a Go template — `severity: '{{ $labels.tier }}'` —
 * cannot be resolved without evaluating the alert against real series, so it is
 * recorded separately and every check that depends on it stays quiet. Guessing
 * would mean telling somebody their page is going nowhere when it is fine.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { asArray, asMap, asString, isMap, parseYaml, type YamlMap } from '../yaml.ts';
import type { AlertRule } from '../types.ts';

/** Directories worth walking for rule files. */
const SKIP = new Set(['node_modules', '.git', 'vendor', 'dist', 'build', '.cache']);
const MAX_DEPTH = 8;

export interface RuleScan {
  readonly rules: readonly AlertRule[];
  readonly files: readonly string[];
  readonly warnings: readonly string[];
}

export async function readRules(root: string): Promise<RuleScan> {
  const rules: AlertRule[] = [];
  const files: string[] = [];
  const warnings: string[] = [];

  for (const relative of await findYamlFiles(root)) {
    const source = await readFile(path.join(root, relative), 'utf8').catch(() => undefined);
    if (source === undefined) continue;

    // A cheap gate before parsing: any rules file has a `groups:` key and at
    // least one `alert:`, and a repository is mostly other YAML.
    if (!/^\s*groups\s*:/m.test(source)) continue;
    if (!/^\s*-?\s*alert\s*:/m.test(source)) continue;

    const before = rules.length;
    let parsedAny = false;

    // A manifest file routinely holds several documents. Reading only the
    // first would silently drop every alert after the first `---`.
    for (const chunk of splitDocuments(source)) {
      const parsed = parseYaml(chunk.text);
      const document = asMap(parsed.value);
      if (document === null) continue;

      parsedAny = true;

      const { map, prefix } = groupsRoot(document);
      rules.push(...readGroups(map, relative, parsed.lines, chunk.offset, prefix));
    }

    if (!parsedAny) warnings.push(`${relative} could not be parsed`);
    if (rules.length > before) files.push(relative);
  }

  return { rules, files, warnings };
}

/**
 * The map holding `groups:`, whichever shape the file is written in.
 *
 * A plain Prometheus rules file has `groups:` at the root. A Kubernetes
 * `PrometheusRule` — which is how most clusters define alerts, and what
 * kube-prometheus-stack generates — puts the identical structure under `spec`.
 * Reading only the first found no alerts at all in the majority of real
 * repositories, and a tool that reports zero alerts reports no problems.
 *
 * The prefix comes back with it because line positions are keyed by their path
 * from the document root. Without it every alert in a CRD reports line 1, which
 * is a report nobody can act on.
 */
export function groupsRoot(document: YamlMap): { map: YamlMap; prefix: string } {
  if (document['groups'] !== undefined) return { map: document, prefix: '' };

  const spec = asMap(document['spec']);
  return spec !== null && spec['groups'] !== undefined
    ? { map: spec, prefix: 'spec.' }
    : { map: document, prefix: '' };
}

/**
 * Split a multi-document YAML file, keeping each document's line offset.
 *
 * Kubernetes manifests are routinely several documents in one file. The offset
 * keeps reported line numbers pointing at the real line rather than at the
 * position within a fragment.
 */
export function splitDocuments(source: string): { text: string; offset: number }[] {
  const lines = source.split('\n');
  const documents: { text: string; offset: number }[] = [];

  let current: string[] = [];
  let offset = 0;

  for (const [index, line] of lines.entries()) {
    if (/^---\s*$/.test(line)) {
      if (current.some((entry) => entry.trim() !== '')) {
        documents.push({ text: current.join('\n'), offset });
      }
      current = [];
      offset = index + 1;
      continue;
    }
    current.push(line);
  }

  if (current.some((entry) => entry.trim() !== '')) {
    documents.push({ text: current.join('\n'), offset });
  }

  return documents.length > 0 ? documents : [{ text: source, offset: 0 }];
}

function readGroups(
  document: YamlMap,
  file: string,
  lines: ReadonlyMap<string, number>,
  lineOffset = 0,
  keyPrefix = '',
): AlertRule[] {
  const rules: AlertRule[] = [];

  for (const [groupIndex, group] of asArray(document['groups']).entries()) {
    const groupMap = asMap(group);
    if (groupMap === null) continue;

    const groupName = asString(groupMap['name']) ?? '';

    for (const [ruleIndex, entry] of asArray(groupMap['rules']).entries()) {
      const ruleMap = asMap(entry);
      if (ruleMap === null) continue;

      const name = asString(ruleMap['alert']);
      // A `record:` rule produces a series, not a notification.
      if (name === null) continue;

      const { labels, templated } = readLabels(ruleMap['labels']);

      rules.push({
        file,
        group: groupName,
        name,
        // `alertname` is added by Prometheus and routes match on it constantly.
        labels: { alertname: name, ...labels },
        templatedLabels: templated,
        expr: asString(ruleMap['expr']) ?? '',
        forDuration: asString(ruleMap['for']),
        line: lineOffset + (lines.get(`${keyPrefix}groups[${groupIndex}].rules[${ruleIndex}]`)
          ?? lines.get(`${keyPrefix}groups[${groupIndex}]`)
          ?? 1),
      });
    }
  }

  return rules;
}

function readLabels(value: unknown): {
  labels: Record<string, string>;
  templated: string[];
} {
  const labels: Record<string, string> = {};
  const templated: string[] = [];

  if (!isMap(value as never)) return { labels, templated };

  for (const [key, raw] of Object.entries(value as YamlMap)) {
    const text = typeof raw === 'string' ? raw : raw === null ? '' : String(raw);
    if (text.includes('{{')) {
      templated.push(key);
      continue;
    }
    labels[key] = text;
  }

  return { labels, templated };
}

async function findYamlFiles(root: string): Promise<string[]> {
  const found: string[] = [];

  const walk = async (dir: string, prefix: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) return;

    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);

    for (const entry of entries) {
      if (SKIP.has(entry.name)) continue;
      if (entry.name.startsWith('.') && entry.isDirectory()) continue;

      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;

      if (entry.isDirectory()) {
        await walk(path.join(dir, entry.name), relative, depth + 1);
        continue;
      }
      if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) found.push(relative);
    }
  };

  const info = await stat(root).catch(() => undefined);
  if (info?.isDirectory() !== true) return found;

  await walk(root, '', 0);
  return found.sort((a, b) => a.localeCompare(b));
}
