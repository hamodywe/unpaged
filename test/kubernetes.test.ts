import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { analyze } from '../src/analyze.ts';
import { groupsRoot, readRules, splitDocuments } from '../src/scan/rules.ts';
import { asMap, parseYaml } from '../src/yaml.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SILENT = path.join(REPO_ROOT, 'examples', 'silent');

/** Write a throwaway directory of rule files and read it. */
async function withRules<T>(
  files: Readonly<Record<string, string>>,
  run: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), 'unpaged-'));
  try {
    for (const [name, body] of Object.entries(files)) {
      await writeFile(path.join(dir, name), body, 'utf8');
    }
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const CRD = `apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: platform
spec:
  groups:
    - name: platform
      rules:
        - alert: ApiDown
          expr: up == 0
          labels:
            severity: page
`;

describe('where the groups live', () => {
  it('reads a plain rules file', () => {
    const document = asMap(parseYaml('groups:\n  - name: a\n').value);
    const found = groupsRoot(document ?? {});

    assert.notEqual(found.map['groups'], undefined);
    assert.equal(found.prefix, '');
  });

  it('reads a PrometheusRule, where groups sit under spec', () => {
    // The shape kube-prometheus-stack generates, and the one that found no
    // alerts at all before: a tool reporting zero alerts reports no problems.
    const document = asMap(parseYaml(CRD).value);
    const found = groupsRoot(document ?? {});

    assert.notEqual(found.map['groups'], undefined);
    assert.equal(found.prefix, 'spec.', 'line positions are keyed from the document root');
  });

  it('leaves a document with neither alone', () => {
    const document = asMap(parseYaml('kind: ConfigMap\ndata:\n  a: b\n').value);
    assert.equal(groupsRoot(document ?? {}).map['groups'], undefined);
  });

  it('finds the alerts in a CRD on disk', async () => {
    const scan = await withRules({ 'rule.yaml': CRD }, (dir) => readRules(dir));
    assert.deepEqual(scan.rules.map((rule) => rule.name), ['ApiDown']);
  });

  it('points at the line the alert is actually on', async () => {
    // Every alert in a CRD reported line 1 while the position lookup was
    // missing the `spec.` prefix — a finding nobody can act on.
    const scan = await withRules({ 'rule.yaml': CRD }, (dir) => readRules(dir));
    assert.equal(scan.rules[0]?.line, 9, 'the line holding `- alert: ApiDown`');
  });
});

describe('multi-document manifests', () => {
  it('splits on a document separator', () => {
    assert.equal(splitDocuments('a: 1\n---\nb: 2\n').length, 2);
  });

  it('keeps each document line offset, so reports point at the real line', () => {
    const documents = splitDocuments('a: 1\n---\nb: 2\n');
    assert.equal(documents[0]?.offset, 0);
    assert.equal(documents[1]?.offset, 2);
  });

  it('ignores an empty leading document', () => {
    assert.equal(splitDocuments('---\na: 1\n').length, 1);
  });

  it('treats a file with no separator as one document', () => {
    assert.equal(splitDocuments('a: 1\n').length, 1);
  });

  it('does not split on a dashed line inside a value', () => {
    // `---` only separates documents at column zero on its own line.
    assert.equal(splitDocuments('a: |\n  ---\nb: 2\n').length, 1);
  });

  it('reads alerts from every document, not only the first', async () => {
    const manifest = `apiVersion: v1
kind: ConfigMap
metadata:
  name: unrelated
---
${CRD}`;
    const scan = await withRules({ 'bundle.yaml': manifest }, (dir) => readRules(dir));
    assert.deepEqual(scan.rules.map((rule) => rule.name), ['ApiDown']);
  });

  it('reports a line number past the separator', async () => {
    const manifest = `kind: ConfigMap\n---\n${CRD}`;
    const scan = await withRules({ 'bundle.yaml': manifest }, (dir) => readRules(dir));
    assert.ok((scan.rules[0]?.line ?? 0) > 2, 'the offset should push it past the separator');
  });
});

describe('malformed and empty input', () => {
  it('says nothing about a file with no rules', async () => {
    const scan = await withRules({ 'cm.yaml': 'kind: ConfigMap\ndata: {}\n' }, (dir) => readRules(dir));
    assert.deepEqual(scan.rules, []);
  });

  it('does not treat a recording rule as an alert', async () => {
    const recording = `groups:
  - name: a
    rules:
      - record: job:up:sum
        expr: sum(up)
      - alert: RealAlert
        expr: up == 0
`;
    const scan = await withRules({ 'r.yaml': recording }, (dir) => readRules(dir));
    assert.deepEqual(scan.rules.map((rule) => rule.name), ['RealAlert']);
  });

  it('survives a truncated file', async () => {
    const scan = await withRules(
      { 'broken.yaml': 'groups:\n  - name: a\n    rules:\n      - alert: X\n        expr: [' },
      (dir) => readRules(dir),
    );
    assert.doesNotThrow(() => scan.rules.length);
  });
});

describe('the silent fixture, with a CRD alongside a plain rules file', () => {
  it('reads both files', async () => {
    const report = await analyze({ root: SILENT });
    assert.equal(report.summary.ruleFiles.length, 2);
    assert.equal(report.summary.alerts, 6);
  });

  it('routes the CRD alert like any other', async () => {
    const report = await analyze({ root: SILENT });
    const ingress = report.destinations.find((entry) => entry.rule.name === 'IngressCertExpiring');

    assert.notEqual(ingress, undefined);
    assert.equal(ingress?.fellThrough, true, 'no route matches team=edge in the broken fixture');
  });
});
