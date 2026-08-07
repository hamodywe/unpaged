/** Public types. Everything crossing a module boundary is declared here. */

export type Severity = 'error' | 'warning' | 'info';

/** One alerting rule, as Prometheus would evaluate it. */
export interface AlertRule {
  /** The file it came from, relative to the scan root. */
  readonly file: string;
  /** The `groups[].name` it belongs to. */
  readonly group: string;
  /** The `alert:` name. */
  readonly name: string;
  /** Labels the alert carries when it fires, including the ones it sets. */
  readonly labels: Readonly<Record<string, string>>;
  /** Label values built from a template expression, which cannot be resolved here. */
  readonly templatedLabels: readonly string[];
  readonly expr: string;
  readonly forDuration: string | null;
  readonly line: number;
}

/** How a matcher compares a label. */
export type MatchOperator = '=' | '!=' | '=~' | '!~';

export interface Matcher {
  readonly label: string;
  readonly operator: MatchOperator;
  readonly value: string;
}

/** One node of the Alertmanager routing tree. */
export interface Route {
  /** Dotted position in the tree, for reporting: `root.0.2`. */
  readonly path: string;
  readonly receiver: string | null;
  readonly matchers: readonly Matcher[];
  readonly continue: boolean;
  readonly routes: readonly Route[];
  readonly line: number;
}

/** A receiver, and whether it actually notifies anything. */
export interface Receiver {
  readonly name: string;
  /** Notifier blocks it declares: `slack_configs`, `webhook_configs`, … */
  readonly notifiers: readonly string[];
  readonly line: number;
}

export interface RoutingConfig {
  readonly file: string;
  readonly root: Route | null;
  readonly receivers: readonly Receiver[];
  /** `inhibit_rules`, which can suppress an alert that did route correctly. */
  readonly inhibitions: readonly InhibitRule[];
}

export interface InhibitRule {
  readonly source: readonly Matcher[];
  readonly target: readonly Matcher[];
  readonly equal: readonly string[];
  readonly line: number;
}

/** Where an alert ends up. */
export interface Destination {
  readonly rule: AlertRule;
  /** Receivers that would be notified, in the order Alertmanager reaches them. */
  readonly receivers: readonly string[];
  /** The route nodes that matched, for explaining the path taken. */
  readonly path: readonly string[];
  /** True when only the root route matched — nothing was written for this alert. */
  readonly fellThrough: boolean;
}

export interface Evidence {
  readonly text: string;
  readonly file?: string;
  readonly line?: number;
}

export interface Finding {
  readonly ruleId: string;
  readonly severity: Severity;
  readonly title: string;
  /** Why this matters — the consequence, not a restatement of the title. */
  readonly consequence: string;
  /** What to change, in one sentence. */
  readonly fix: string;
  readonly file: string;
  readonly line: number;
  readonly evidence: readonly Evidence[];
}

export interface Summary {
  readonly alerts: number;
  /** Alerts that reach a receiver which notifies something. */
  readonly reaching: number;
  /** Alerts that reach nobody, or a receiver that notifies nothing. */
  readonly unpaged: number;
  readonly routeFile: string | null;
  readonly ruleFiles: readonly string[];
}

export interface Report {
  readonly summary: Summary;
  readonly destinations: readonly Destination[];
  readonly findings: readonly Finding[];
  readonly warnings: readonly string[];
}

export interface Options {
  readonly root: string;
  /** Explicit Alertmanager configuration path. */
  readonly config?: string;
  readonly failOn?: Severity;
}
