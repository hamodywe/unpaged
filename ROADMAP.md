# Roadmap

What is planned, what is being considered, and what will not be built. Dated
items are intentions, not commitments.

## Shipped — 0.1.0

- The Alertmanager routing walk, applied to every alerting rule in a repository.
- Both matcher syntaxes, inhibition rules, and receiver notifier detection.
- Eight checks, from the alert nobody routed to the one that silences itself.

## Next

**Time intervals.** `mute_time_intervals` and `active_time_intervals` can
suppress a notification entirely, and a route muted around the clock is exactly
the kind of silence this tool exists to find. It is the largest gap today and
the most obviously in scope.

**`external_labels` and relabelling.** Labels added by the Prometheus
configuration change routing and are invisible in the rule file. Reading
`prometheus.yml` for `external_labels` is straightforward; `alert_relabel_configs`
is more work and matters for the same reason.

**Kubernetes operator resources.** `PrometheusRule` and `AlertmanagerConfig`
CRDs are how a large share of setups are written now. The rules inside them are
the same shape; the wrapper and the namespace-scoped route grafting are the
work.

**Grouping and repeat intervals.** A `group_interval` measured in hours delays a
page past the point of usefulness. Not silence exactly, but the same family.

**SARIF output.** So findings land as annotations on the pull request that
introduced them, next to the diff, rather than in a log nobody opens.

## Considered

**Reading live Alertmanager state.** The API can say which alerts are currently
firing and where they went — ground truth rather than inference. It needs
network access and a token, and the offline guarantee is what makes this safe to
run in any pipeline. If it happens it will be an opt-in subcommand.

**Checking that a notifier works.** A `slack_configs` pointing at a revoked
webhook looks healthy here. Verifying it means sending something, which a static
analysis tool should not do to your on-call channel.

**Evaluating PromQL.** Whether an expression can ever be true is a different and
much harder question, and it belongs to a different tool. `promtool` and unit
tests cover the parts of it that are tractable.

## Not planned

**Contacting anything.** No Prometheus, no Alertmanager, no notifier. That is
what makes this safe to run against a repository you have not read.

**Validating configuration.** `promtool check rules` and `amtool check-config`
do that well. This answers the question neither of them asks.

**Fixing files in place.** Read-only is a design constraint, not a missing
feature.

**Runtime dependencies.** There will not be any.

---

Requests and disagreements belong in
[issues](https://github.com/hamodywe/unpaged/issues). A real routing tree this
tool judged wrongly — especially one where `amtool` disagrees with it — will
move an item up this list faster than anything else.
