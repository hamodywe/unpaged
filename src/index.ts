/**
 * The library surface.
 *
 * Everything the CLI does is reachable from here, so a pipeline can read
 * `summary.unpaged` directly, or take `destinations` and publish a table of
 * where every alert goes.
 */

export {
  analyze,
  checkAlwaysInhibited,
  checkFellThrough,
  checkSilentReceivers,
  checkTemplatedLabels,
  checkUnreachableRoutes,
  checkUnusedReceivers,
} from './analyze.ts';

export {
  anchored,
  flatten,
  matches,
  resolve,
  routeMatches,
  subsumes,
} from './route/match.ts';

export {
  parseMatcher,
  readAlertmanager,
  readMatchers,
  readRoute,
} from './scan/alertmanager.ts';

export { readRules, type RuleScan } from './scan/rules.ts';
export { renderJson } from './report/json.ts';
export { renderTerminal, type TerminalOptions } from './report/terminal.ts';
export { VERSION } from './version.ts';

export type {
  AlertRule, Destination, Evidence, Finding, InhibitRule, MatchOperator, Matcher,
  Options, Receiver, Report, Route, RoutingConfig, Severity, Summary,
} from './types.ts';
