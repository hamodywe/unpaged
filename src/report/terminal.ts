/**
 * The report.
 *
 * The headline is the only number anybody needs at three in the morning: how
 * many of your alerts actually reach a human.
 */

import { bar, createStyler, padEnd, type StyleName, type Styler } from './style.ts';
import type { Finding, Report, Severity } from '../types.ts';

export interface TerminalOptions {
  /** Show where every alert ends up, not only the broken ones. */
  readonly verbose?: boolean;
}

const BAR_WIDTH = 30;
const MAX_EVIDENCE = 10;
const MAX_TEXT = 300;

const SEVERITY_COLOUR: Readonly<Record<Severity, StyleName>> = {
  error: 'red',
  warning: 'yellow',
  info: 'grey',
};

/**
 * Make a string safe to print.
 *
 * Alert names, labels and receiver names come from a repository this tool did
 * not write. One containing an escape sequence could otherwise repaint the
 * report and forge a clean verdict, which is the failure this tool exists to
 * catch.
 */
function plain(text: string): string {
  const stripped = text.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').trim();
  return stripped.length > MAX_TEXT ? `${stripped.slice(0, MAX_TEXT - 1)}…` : stripped;
}

export function renderTerminal(
  report: Report,
  stream: NodeJS.WriteStream,
  options: TerminalOptions = {},
): string {
  const style = createStyler(stream);
  const lines: string[] = [];

  for (const warning of report.warnings) lines.push(`${style('yellow', 'note')} ${plain(warning)}`);
  if (report.warnings.length > 0) lines.push('');

  if (report.summary.alerts === 0) return lines.join('\n');

  if (report.summary.routeFile === null) {
    for (const finding of report.findings) lines.push(...renderFinding(finding, style));
    return lines.join('\n');
  }

  lines.push(...renderHeadline(report, style));
  lines.push('');

  if (report.findings.length === 0) {
    lines.push(style('green', 'Every alert reaches somebody.'));
    lines.push('');
  } else {
    for (const finding of report.findings) lines.push(...renderFinding(finding, style));
  }

  if (options.verbose === true) lines.push(...renderDestinations(report, style));

  return lines.join('\n');
}

function renderHeadline(report: Report, style: Styler): string[] {
  const { alerts, reaching, unpaged, routeFile, ruleFiles } = report.summary;

  const head = unpaged === 0
    ? `${style('bold', `${alerts} alerting rule${alerts === 1 ? '' : 's'}`)} · ${style('green', 'all reach somebody')}`
    : `${style('bold', `${alerts} alerting rule${alerts === 1 ? '' : 's'}`)} · ${reaching} reach somebody · ${style('red', `${unpaged} page nobody`)}`;

  const ratio = alerts === 0 ? 0 : reaching / alerts;

  return [
    head,
    `  ${style(ratio === 1 ? 'green' : ratio < 0.5 ? 'red' : 'yellow', bar(ratio, BAR_WIDTH))} ${style('dim', `${Math.round(ratio * 100)}% would wake somebody up`)}`,
    '',
    `  ${style('grey', `${routeFile} · ${ruleFiles.length} rule file${ruleFiles.length === 1 ? '' : 's'}`)}`,
  ];
}

function renderFinding(finding: Finding, style: Styler): string[] {
  const colour = SEVERITY_COLOUR[finding.severity];
  const lines: string[] = [];

  lines.push(
    `${style(colour, padEnd(finding.severity, 7))} ${style('bold', finding.ruleId)} ${style('dim', `${finding.file}:${finding.line}`)}`,
  );
  lines.push(`  ${plain(finding.title)}`);
  lines.push(`  ${style('grey', `so: ${finding.consequence}`)}`);
  lines.push(`  ${style('cyan', `fix: ${plain(finding.fix)}`)}`);

  for (const evidence of finding.evidence.slice(0, MAX_EVIDENCE)) {
    const where = evidence.file === undefined || evidence.line === undefined
      ? ''
      : style('dim', `${plain(evidence.file)}:${evidence.line} — `);
    lines.push(`    ${where}${plain(evidence.text)}`);
  }

  if (finding.evidence.length > MAX_EVIDENCE) {
    lines.push(style('dim', `    … and ${finding.evidence.length - MAX_EVIDENCE} more`));
  }

  lines.push('');
  return lines;
}

function renderDestinations(report: Report, style: Styler): string[] {
  const lines = [style('bold', 'Where each alert goes'), ''];

  for (const destination of report.destinations) {
    const target = destination.receivers.length === 0
      ? style('red', 'nowhere')
      : destination.receivers.join(', ');

    lines.push(`  ${padEnd(plain(destination.rule.name), 34)} ${style('dim', '→')} ${plain(target)}`);
  }

  lines.push('');
  return lines;
}
