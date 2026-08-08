# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] — 2026-08-08

Coverage fix. 0.1.0 found **no alerts at all** in a repository that defines them as Kubernetes custom resources, and reporting zero alerts reads exactly like reporting zero problems — the failure this tool exists to find, in the tool itself.

### Added

- **`PrometheusRule` custom resources are read.** The Prometheus Operator puts the same `groups:` structure under `spec:`, which is how kube-prometheus-stack generates alerts and how most alerts in a Kubernetes repository are written. Only the root-level shape was read before, so those files were parsed, matched no `groups:` key, and contributed nothing.
- **Multi-document manifests are read in full.** A file is split on `---` and every document is scanned. Previously only the first document was parsed, silently dropping every alert after a separator — common in a bundled manifest where the rules follow a ConfigMap or a ServiceMonitor. Line numbers carry each document's offset, so a finding points at the real line in the real file. A `---` inside a block scalar is not treated as a separator.
- `groupsRoot` and `splitDocuments` are exported for anyone building on the scanner.
- `examples/silent/rules/kubernetes.yaml` — a `PrometheusRule` in both fixtures, so the correct twin has to route it too, and CI fails if CRD discovery ever regresses.

### Fixed

- Alerts inside a `PrometheusRule` reported line 1. Line positions are keyed by their path from the document root, and the `spec.` prefix was missing from the lookup — a finding pointing at the wrong line is a finding nobody can act on.
- Grammar in two findings when exactly one alert is involved: "1 alert routes to `jira`" and "1 alert matches no route and ends at `null`".

## [0.1.0] — 2026-08-08

First release.

### Added

- Walks the Alertmanager routing tree the way Alertmanager walks it: children in order, first match wins, `continue: true` carries the search on, and an alert that matches no child is delivered by the current node's receiver. That last rule is what makes an unrouted alert silent, and it is the reason this tool exists.
- Reads alerting rules from every `groups:` file in the repository and resolves each one against the tree — the question `amtool config routes test` answers for one hand-typed label set at a time.
- Both matcher syntaxes: the modern `matchers:` list and the deprecated `match:` / `match_re:` pair, which is still in most configurations that have been running for a while.
- `alert-reaches-nobody` — no route matches and the root receiver notifies nothing.
- `receiver-notifies-nothing` — routed correctly, to a receiver with no notifier block. A warning rather than an error when the receiver is named like a deliberate black hole.
- `route-unreachable` — a sibling above it matches everything it does, decided only for equality matchers.
- `alert-always-inhibited` — the alert satisfies both sides of an inhibition rule, so it silences itself.
- `alert-falls-through-to-root`, `receiver-never-routed-to`, `routing-label-is-templated` and `no-alertmanager-config`.
- Two matching details that produce wrong answers if reversed, and are covered by tests: an absent label compares equal to the empty string, and matcher regular expressions are anchored at both ends, so `severity=~"crit"` does not match `critical`.
- `--config`, `--json`, `--verbose` and `--fail-on` flags; exit `1` on findings, `2` on bad usage.
- Two fixtures, `examples/silent` and `examples/heard` — the same five alerts routed two ways. The second routes to five receivers and is asserted to produce zero findings: the silence is earned, not achieved by sending everything to one catch-all.
- 59 tests, run directly against the TypeScript sources with `node --test`.

### Notes

- Zero runtime dependencies. Read-only, offline, deterministic — no Prometheus or Alertmanager is contacted and nothing is executed.
- Templated routing labels are listed rather than guessed at, in either direction. Timing (`mute_time_intervals`, grouping) and labels added outside the rule file (`external_labels`, relabelling) are not modelled, and are documented as limitations rather than half-checked.

[Unreleased]: https://github.com/hamodywe/unpaged/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/hamodywe/unpaged/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/hamodywe/unpaged/releases/tag/v0.1.0
