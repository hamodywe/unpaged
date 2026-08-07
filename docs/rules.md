# Rules

Every check `unpaged` performs, what it means, why it is worth reporting, and how to fix it.

Severities: **error** — the alert will not reach a human. **warning** — it reaches somebody, but not in a way anyone chose. **info** — a note about coverage of the analysis, not a defect.

## The three routing rules everything here rests on

From the Alertmanager documentation, and implemented in `src/route/match.ts`:

1. Children are tried **in order**; the **first** whose matchers all pass wins.
2. A match with `continue: true` does not stop the search — later siblings are tried too.
3. If no child matches, the alert is delivered by the **current node's** receiver.

The third rule is why this failure is silent. There is no "unrouted" state: Alertmanager always delivers, so there is nothing to observe, log or alert on.

Two matching details are worth stating because getting them backwards produces confident, wrong answers:

- **An absent label compares equal to the empty string.** `team=""` matches an alert with no `team` label.
- **Matcher regular expressions are anchored at both ends.** `severity=~"crit"` does **not** match `critical`.

---

## `alert-reaches-nobody` — error

An alert matches no route, and the root receiver notifies nothing — either it has no notifier block, or it is named `null`, `blackhole`, `none`, `default` or similar.

**Why it matters.** The alert fires. It shows up in the Alertmanager UI. Prometheus is healthy, the delivery is recorded as successful, `promtool` and `amtool check-config` both pass. And no human is told. Every signal that would normally reveal a broken pipeline is green, because the pipeline is not broken — it delivered the alert exactly where the configuration said to.

This is usually a labelling drift rather than a mistake in the routing tree: a team is created, its alerts get `team: data`, and the routing tree was written before that team existed.

**Fix.** Add a route whose matchers cover these alerts, or give the root receiver a real notifier so the catch-all is at least audible.

---

## `receiver-notifies-nothing` — error, or warning when named like a black hole

An alert is routed to a receiver that declares no notifier: no `slack_configs`, `pagerduty_configs`, `webhook_configs`, `email_configs`, or any of the others.

**Why it matters.** The route is correct, the match is correct, and Alertmanager reports success — it delivered to a receiver configured to do nothing. This is what a receiver looks like after somebody removes a broken integration meaning to come back to it, and there is no error anywhere to remind them.

**Why the name matters.** A receiver called `null` is how you deliberately discard noise, and that is legitimate, so it is reported as a **warning** rather than an error. It is still listed, because a route into a black hole looks identical to a route that works, and the difference matters when somebody is deciding whether an alert is covered.

**Not reported here.** A route naming a receiver that does not exist at all is a configuration error Alertmanager itself rejects; `amtool check-config` says so better.

**Fix.** Add a notifier block, or route these alerts somewhere that has one.

---

## `route-unreachable` — error

A route has a sibling above it that matches everything it matches, and that sibling does not set `continue`.

```yaml
routes:
  - matchers: ['severity="page"']              # takes everything below
    receiver: pagerduty
  - matchers: ['severity="page"', 'team="platform"']   # never reached
    receiver: platform-slack
```

**Why it matters.** First match wins. The narrow route below is dead, its receiver is never used, and the file reads as though those alerts have special handling. This is the same failure as a misordered redirect file, and just as invisible.

**How it is decided.** Only for equality matchers. A regular expression that happens to subsume another is left alone, because accusing a working route of being dead costs more than missing one.

**Fix.** Move the narrow route above the broad one, or set `continue: true` on the broad one so the search carries on.

---

## `alert-always-inhibited` — error

An alert's own labels satisfy both the `source` and the `target` matchers of an inhibition rule.

**Why it matters.** Inhibition exists to hide a symptom while its cause is already paging. An alert that satisfies both sides silences *itself* the moment it fires. It is routed correctly, it appears in the UI, its notification is suppressed, and the suppression is exactly what the configuration asked for. This is the most convincing form of a covered alert that is not.

**Fix.** Narrow the source or target matchers so a single alert cannot satisfy both — usually by matching the source on `alertname` rather than on a severity that the symptom also carries.

---

## `alert-falls-through-to-root` — warning

An alert matches no route, and the root receiver *does* notify something.

**Why it is only a warning.** A watched catch-all is a legitimate design, and reporting it as a failure would fire on a lot of working setups. It is still worth knowing: the catch-all is where alerts go to be ignored once it collects more than a handful, and nobody notices the moment it crosses that line.

**Fix.** Add routes for these alerts, or confirm the catch-all is genuinely watched.

---

## `receiver-never-routed-to` — warning

A receiver is defined and no route names it.

**Why it matters.** It is configuration that does nothing. Usually it is left over from a route that was renamed or removed, and it makes the file read as though those notifications are still wired up — which is exactly the impression somebody checks against when they ask whether an alert is covered.

**When it stays quiet.** In an otherwise healthy configuration, an unused receiver is often one prepared for future use. It is only reported alongside other findings.

**Fix.** Route something to it, or remove it.

---

## `routing-label-is-templated` — info

An alert sets a label from a Go template, and the routing tree matches on that label.

```yaml
labels:
  severity: '{{ if gt $value 100 }}page{{ else }}warning{{ end }}'
```

**Why it is reported.** The value is real at run time and unknown here. Everything else in the report is computed from labels that could be read; for these rules the answer depends on data this tool does not have. Saying so is more useful than quietly excluding them and letting the summary imply full coverage.

**Fix.** Check these with `amtool config routes test` against a concrete label set, or set routing labels to literals and keep templates for annotations — which is better practice anyway, since a routing decision that changes with a metric value is hard to reason about during an incident.

---

## `no-alertmanager-config` — info

Alerting rules were found and no routing tree.

**Why it is reported at all.** Where an alert goes is decided entirely by the routing tree. Without it nothing can be checked, and reporting a clean result would be an answer that was never computed — the same class of silence this tool exists to find. It is `info` so a rules-only repository does not fail by default, and `--fail-on info` makes it fatal for a pipeline that must never skip the check.

**Fix.** Point the tool at the repository holding `alertmanager.yml`, or pass `--config`.

---

## Deliberate non-findings

Cases where `unpaged` stays quiet on purpose.

| Situation | Why nothing is reported |
|---|---|
| A recording rule | It produces a series, not a notification. |
| A route naming a receiver that does not exist | Alertmanager rejects the config; `amtool check-config` reports it better. |
| An invalid matcher regular expression | Same — a config-validity question, not a routing one. |
| A regex route that subsumes a later sibling | Only equality is decided. A wrong answer would accuse a working route of being dead. |
| An unused receiver in an otherwise clean config | Usually prepared for future use. |
| A `null` receiver reached on purpose | Discarding noise is legitimate; reported as a warning, not an error. |
| `mute_time_intervals` and grouping delays | Timing is not modelled at all, and is documented as a limitation rather than half-checked. |

The bias throughout is toward under-reporting. A missed finding costs one alert. A false positive costs the user's trust in every other finding, and then the check gets removed from the pipeline — which leaves them exactly where they started, except more confident.
