import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { analyze } from '../src/analyze.ts';
import { parseArgs } from '../src/cli.ts';
import { renderJson } from '../src/report/json.ts';
import { renderTerminal } from '../src/report/terminal.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SILENT = path.join(REPO_ROOT, 'examples', 'silent');
const HEARD = path.join(REPO_ROOT, 'examples', 'heard');

/**
 * Run the CLI as a real process.
 *
 * Capturing output by replacing `process.stdout.write` corrupts the test
 * runner's own output, which writes to the same stream. Spawning tests what
 * users actually run, exit code included.
 */
function run(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [path.join(REPO_ROOT, 'src', 'cli.ts'), ...argv],
      { cwd: REPO_ROOT, env: { ...process.env, NO_COLOR: '1' }, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') {
          reject(error);
          return;
        }
        resolve({ code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr });
      },
    );
  });
}

function captureStream(): NodeJS.WriteStream {
  return { isTTY: false, write: () => true } as unknown as NodeJS.WriteStream;
}

describe('argument parsing', () => {
  it('defaults to the working directory', () => {
    assert.equal((parseArgs([]) as { root: string }).root, '.');
  });

  it('takes a path and a config', () => {
    const options = parseArgs(['repo', '--config', 'alertmanager.yml']) as
      { root: string; config?: string };
    assert.equal(options.root, 'repo');
    assert.equal(options.config, 'alertmanager.yml');
  });

  it('accepts a threshold with a space or an equals sign', () => {
    assert.equal((parseArgs(['--fail-on', 'warning']) as { failOn: string }).failOn, 'warning');
    assert.equal((parseArgs(['--fail-on=info']) as { failOn: string }).failOn, 'info');
  });

  it('returns help and version first', () => {
    assert.equal(parseArgs(['--help']), 'help');
    assert.equal(parseArgs(['-v']), 'version');
  });

  it('rejects unknown options, missing values and a second path', () => {
    assert.throws(() => parseArgs(['--nope']));
    assert.throws(() => parseArgs(['--fail-on', 'fatal']));
    assert.throws(() => parseArgs(['--config']));
    assert.throws(() => parseArgs(['a', 'b']));
  });
});

describe('reporters', () => {
  it('emits JSON that declares its schema and the counts', async () => {
    const payload = JSON.parse(renderJson(await analyze({ root: SILENT })));
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.tool.name, 'unpaged');
    assert.equal(payload.summary.alerts, 6);
    assert.ok(payload.summary.unpaged > 0);
  });

  it('includes where every alert ends up', async () => {
    const payload = JSON.parse(renderJson(await analyze({ root: SILENT })));
    assert.equal(payload.destinations.length, 6);
    assert.ok(payload.destinations.some((entry: { fellThrough: boolean }) => entry.fellThrough));
  });

  it('writes plain text when the stream is not a terminal', async () => {
    const text = renderTerminal(await analyze({ root: SILENT }), captureStream());
    assert.ok(!text.includes(String.fromCharCode(27)), 'expected no ANSI escapes');
    assert.match(text, /alert-reaches-nobody/);
  });

  it('names the config file and the line', async () => {
    const text = renderTerminal(await analyze({ root: SILENT }), captureStream());
    assert.match(text, /alertmanager\.yml:\d+/);
  });

  it('states plainly when every alert is heard', async () => {
    const text = renderTerminal(await analyze({ root: HEARD }), captureStream());
    assert.match(text, /Every alert reaches somebody/);
  });

  it('lists the destinations under --verbose', async () => {
    const text = renderTerminal(await analyze({ root: SILENT }), captureStream(), { verbose: true });
    assert.match(text, /Where each alert goes/);
    assert.match(text, /ApiDown/);
  });

  it('strips escape sequences that arrive from a scanned repository', async () => {
    // Alert names and receiver names are text this tool did not write. Printed
    // raw they could repaint the report and forge a clean verdict.
    const base = await analyze({ root: SILENT });
    const escape = String.fromCharCode(27);
    const hostile = {
      ...base,
      findings: [{
        ...base.findings[0]!,
        title: `ApiDown${escape}[2K${escape}[1A all routed`,
        fix: `use ${escape}[31mthis${escape}[0m`,
        evidence: [{ text: `label: ${escape}[6nseverity` }],
      }],
    };

    const text = renderTerminal(hostile, captureStream());
    assert.ok(!text.includes(escape), 'an escape byte survived into the report');
    assert.match(text, /all routed/, 'the surrounding text should still be shown');
  });
});

describe('the command line, end to end', () => {
  it('prints the version and the help', async () => {
    const version = await run(['--version']);
    assert.equal(version.code, 0);
    assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+$/);

    const help = await run(['--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /unpaged/);
    assert.match(help.stdout, /never says "no route matched"/);
  });

  it('exits 2 on bad usage', async () => {
    const { code, stderr } = await run(['--nope']);
    assert.equal(code, 2);
    assert.match(stderr, /unknown option/);
  });

  it('exits 1 on the silent fixture and counts the unpaged alerts', async () => {
    const { code, stdout, stderr } = await run([SILENT]);
    assert.equal(code, 1);
    assert.match(stdout, /6 alerting rules/);
    assert.match(stderr, /would page nobody/);
  });

  it('exits 0 on the heard fixture, at every threshold', async () => {
    assert.equal((await run([HEARD])).code, 0);
    assert.equal((await run([HEARD, '--fail-on', 'info'])).code, 0);
  });

  it('reports missing routing as info, not as a pass', async () => {
    const { code, stdout } = await run([SILENT, '--config', 'nope.yml']);
    assert.equal(code, 0, 'info alone must not fail the default threshold');
    assert.match(stdout, /no-alertmanager-config/);

    const strict = await run([SILENT, '--config', 'nope.yml', '--fail-on', 'info']);
    assert.equal(strict.code, 1, 'a strict run must not silently pass with nothing routed');
  });

  it('accepts a config named explicitly', async () => {
    const { code, stdout } = await run([SILENT, '--config', 'alertmanager.yml', '--json']);
    assert.equal(code, 1);
    assert.equal(JSON.parse(stdout).summary.routeFile, 'alertmanager.yml');
  });

  it('keeps JSON on stdout clean while the verdict goes to stderr', async () => {
    const { code, stdout, stderr } = await run([SILENT, '--json']);
    assert.equal(code, 1);
    assert.doesNotThrow(() => JSON.parse(stdout));
    assert.match(stderr, /would page nobody/);
  });
});
