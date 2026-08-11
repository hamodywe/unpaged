#!/usr/bin/env node
/**
 * The command line.
 *
 * Exit codes are the contract: 0 clean, 1 findings at or above the threshold,
 * 2 the tool could not run. A gate that exits 2 when it meant 1 is the same
 * class of silent failure this tool reports, so the two are kept distinct.
 */

import { realpathSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { analyze } from './analyze.ts';
import { renderJson } from './report/json.ts';
import { renderTerminal } from './report/terminal.ts';
import type { Severity } from './types.ts';
import { VERSION } from './version.ts';

interface CliOptions {
  readonly root: string;
  readonly config?: string;
  readonly json: boolean;
  readonly verbose: boolean;
  readonly failOn: Severity;
}

const SEVERITY_ORDER: Readonly<Record<Severity, number>> = { error: 3, warning: 2, info: 1 };

const HELP = `unpaged — the alerts that reach nobody

Alertmanager never says "no route matched". It always has an answer: if
nothing you wrote applies, the alert is delivered by the route it stopped at,
which is the root — usually a receiver called default or null that somebody
added to make the config validate.

    route:
      receiver: null                    <- everything unmatched ends here
      routes:
        - matchers: ['severity="page"']
          receiver: pagerduty

An alert labelled severity: critical fires, appears in the Alertmanager UI,
and reaches no human at all. Prometheus is healthy. The pipeline is green.
Nothing anywhere reports a problem, because from Alertmanager's point of view
there was not one — it delivered.

amtool can answer this for one label set you type by hand. This answers it for
every rule you have.

USAGE
  unpaged [path] [options]

OPTIONS
  --config <file>      alertmanager.yml, if not in one of the usual places
  --json               machine-readable report
  --verbose            show where every alert ends up
  --fail-on <level>    error | warning | info        (default: error)
  -h, --help
  -v, --version

EXIT CODES
  0  clean, or nothing at or above the threshold
  1  findings at or above the threshold
  2  bad usage, or a path that could not be read

Reads your alerting rules and your routing tree. No network, nothing executed,
no Prometheus required.

https://github.com/hamodywe/unpaged
`;

export function parseArgs(argv: readonly string[]): CliOptions | 'help' | 'version' {
  let root: string | undefined;
  let config: string | undefined;
  let json = false;
  let verbose = false;
  let failOn: Severity = 'error';

  const cursor = { current: 0 };
  const valueFor = (argument: string, flag: string): string => {
    const value = argument.startsWith(`${flag}=`)
      ? argument.slice(flag.length + 1)
      : argv[++cursor.current];

    if (value === undefined || value === '') throw new Error(`${flag} needs a value`);
    return value;
  };

  for (cursor.current = 0; cursor.current < argv.length; cursor.current += 1) {
    const argument = argv[cursor.current] as string;

    if (argument === '-h' || argument === '--help') return 'help';
    if (argument === '-v' || argument === '--version') return 'version';

    if (argument === '--json') { json = true; continue; }
    if (argument === '--verbose') { verbose = true; continue; }

    if (argument === '--config' || argument.startsWith('--config=')) {
      config = valueFor(argument, '--config');
      continue;
    }

    if (argument === '--fail-on' || argument.startsWith('--fail-on=')) {
      const value = valueFor(argument, '--fail-on');
      if (value !== 'error' && value !== 'warning' && value !== 'info') {
        throw new Error(`unknown level for --fail-on: ${value} (expected error, warning or info)`);
      }
      failOn = value;
      continue;
    }

    if (argument.startsWith('-')) throw new Error(`unknown option: ${argument}`);

    if (root !== undefined) throw new Error(`unexpected second path: ${argument}`);
    root = argument;
  }

  return { root: root ?? '.', config, json, verbose, failOn };
}

async function main(): Promise<number> {
  let options: CliOptions | 'help' | 'version';

  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`unpaged: ${(error as Error).message}\n\n`);
    process.stderr.write('Run `unpaged --help` for usage.\n');
    return 2;
  }

  if (options === 'help') {
    process.stdout.write(HELP);
    return 0;
  }

  if (options === 'version') {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }

  let report;
  try {
    report = await analyze({ root: options.root, config: options.config, failOn: options.failOn });
  } catch (error) {
    process.stderr.write(`unpaged: ${(error as Error).message}\n`);
    return 2;
  }

  process.stdout.write(
    options.json
      ? renderJson(report)
      : `${renderTerminal(report, process.stdout, { verbose: options.verbose })}\n`,
  );

  const threshold = SEVERITY_ORDER[options.failOn];
  const triggered = report.findings.filter(
    (finding) => SEVERITY_ORDER[finding.severity] >= threshold,
  );

  if (triggered.length === 0) return 0;

  const { unpaged, alerts } = report.summary;
  process.stderr.write(
    unpaged > 0
      ? `unpaged: fail — ${unpaged} of ${alerts} alerting rules would page nobody\n`
      : `unpaged: fail — ${triggered.length} finding${triggered.length === 1 ? '' : 's'} at or above ${options.failOn}\n`,
  );

  return 1;
}

// Run only when invoked as a program: the tests import `parseArgs` from here,
// and without this guard that import runs the CLI against the test runner's own
// arguments, setting `process.exitCode` and failing a suite in which every
// assertion passed. `pathToFileURL` is what makes the comparison correct on
// Windows.
const entryPoint = process.argv[1];
// npm installs bins as symlinks and Node resolves the main module to its real
// path, so comparing against the raw argv[1] would never match on Linux or
// macOS — the CLI would print nothing and exit 0.
const entryUrl = (): string => {
  try {
    return pathToFileURL(realpathSync(entryPoint as string)).href;
  } catch {
    return pathToFileURL(entryPoint as string).href;
  }
};

if (entryPoint !== undefined && import.meta.url === entryUrl()) {
  main()
    .then((code) => { process.exitCode = code; })
    .catch((error: unknown) => {
      process.stderr.write(`unpaged: ${(error as Error).message}\n`);
      process.exitCode = 2;
    });
}
