# unpaged

**Finds the Prometheus alerts that reach nobody.**

Alertmanager never says *"no route matched"*. It always has an answer: if nothing you wrote applies, the alert is delivered by the route it stopped at — which is the root, and the root receiver is usually a `null` somebody added to make the config validate.

```yaml
route:
  receiver: 'null'                      # everything unmatched ends here
  routes:
    - matchers: ['severity="page"']
      receiver: pagerduty
```

An alert labelled `severity: critical` fires. It appears in the Alertmanager UI. It reaches no human at all.

Prometheus is healthy. Alertmanager reports a successful delivery, because from its point of view there was one. `promtool check rules` passes — the rule is valid. `amtool check-config` passes — the config is valid. Nothing anywhere is wrong, and nobody gets paged.

`amtool config routes test severity=critical team=data` will tell you, for one label set you type by hand. **Nothing tells you for every rule you have** — which is the set that matters, because the alert you forgot to route is by definition the one you are not going to think to test.

```
$ npx unpaged .

6 alerting rules · 2 reach somebody · 4 page nobody
  ██████████                     33% would wake somebody up

  alertmanager.yml · 2 rule files

error   alert-reaches-nobody alertmanager.yml:1
  3 alerts match no route and end at `null`, which notifies nothing
  fix: Add a route whose matchers cover these alerts, or give the root receiver
       a real notifier so the catch-all is at least audible.
    rules/kubernetes.yaml:15 — IngressCertExpiring
    rules/platform.yml:14 — DatabaseConnectionsExhausted
    rules/platform.yml:22 — PipelineBacklogGrowing

error   alert-always-inhibited alertmanager.yml:20
  an alert matches both sides of an inhibition rule
```

---

## Install

```bash
npx unpaged .                  # no install
npm install --save-dev unpaged
```

Node 20.10 or newer. **Zero runtime dependencies.** No Prometheus, no Alertmanager, no network.

## Quick start

```bash
unpaged .                              # scan the repository
unpaged . --verbose                    # show where every alert ends up
unpaged . --config deploy/am.yml       # config somewhere unusual
unpaged . --json                       # machine-readable
```

Exit code `1` when something at or above the threshold is found, `0` when clean, `2` on bad usage. In CI, beside `promtool`:

```yaml
- run: promtool check rules rules/*.yml
- run: npx unpaged .
```

### Options

| Flag | Meaning |
|---|---|
| `--config <file>` | `alertmanager.yml`, if not in one of the usual places |
| `--json` | JSON report on stdout, verdict on stderr |
| `--verbose` | Show where every alert ends up |
| `--fail-on <level>` | `error` (default), `warning`, or `info` |
| `-h, --help` / `-v, --version` | |

---

## What it checks

| Rule | Severity | What it means |
|---|---|---|
| `alert-reaches-nobody` | error | No route matches, and the root receiver notifies nothing. |
| `receiver-notifies-nothing` | error | Routed correctly, to a receiver with no notifier block. |
| `route-unreachable` | error | A sibling above it matches everything it does. Dead branch. |
| `alert-always-inhibited` | error | The alert satisfies both sides of an inhibition rule, so it silences itself. |
| `alert-falls-through-to-root` | warning | Unmatched, but the catch-all is at least audible. |
| `receiver-never-routed-to` | warning | Defined, and nothing routes to it. |
| `routing-label-is-templated` | info | A routing label is built from a template, so the answer needs real data. |
| `no-alertmanager-config` | info | Rules but no routing tree. Never reported as a pass. |

Full reasoning and the fix for each is in [`docs/rules.md`](docs/rules.md).

### What it reads

Every `.yaml` / `.yml` file in the repository that has a `groups:` key and at least one `alert:`, in either shape:

- a **plain Prometheus rules file**, with `groups:` at the root;
- a **`PrometheusRule`** custom resource, where the identical structure sits under `spec:` — how kube-prometheus-stack and the Prometheus Operator define alerts, and how most alerts in a Kubernetes repository are actually written.

Multi-document manifests are read in full: a file is split on `---` and every document is scanned, so alerts after the first separator are not dropped. Reported line numbers account for the separator and point at the real line in the real file.

Recording rules are skipped — they produce a series, not a notification.

### The routing rules this is built on

The whole tool is three sentences from the Alertmanager documentation, applied to every rule you have:

1. Children are tried **in order**; the **first** whose matchers all pass wins.
2. A match with `continue: true` does not stop the search, so later siblings are tried too.
3. If no child matches, the alert is delivered by the **current node's** receiver.

The third is the one that makes this failure silent. There is no "unrouted" state to observe or alert on — Alertmanager always delivers.

Two details that produce wrong answers if you get them backwards, and which are covered by tests here: an **absent label compares equal to the empty string**, and matcher regular expressions are **anchored at both ends**, so `severity=~"crit"` does *not* match `critical`.

---

## Try it

Two fixtures ship with the repo: the same five alerts, routed two ways.

```bash
git clone https://github.com/hamodywe/unpaged && cd unpaged
node src/cli.ts examples/silent    # five findings, 3 of 5 page nobody, exit 1
node src/cli.ts examples/heard     # silent, exit 0
```

`examples/heard` is the point of the pair. It is not a single catch-all that swallows everything — it routes to five receivers, orders the narrow route before the broad one so both are reachable, and has an inhibition rule whose two sides genuinely cannot both apply. It does real work and the tool says nothing, because there is nothing to say. A check that fires on a routing tree doing everything right fires everywhere, and then people turn it off.

## Limitations

Stated plainly, because a tool that overstates its coverage is worse than no tool.

- **Templated labels cannot be resolved.** `severity: '{{ $labels.tier }}'` is a real value at run time and an unknown here. Affected alerts are listed under `routing-label-is-templated` rather than guessed at — in either direction.
- **Labels added outside the rule file are invisible.** `external_labels` from the Prometheus config, and anything a relabelling rule adds, are not read. Both can change routing.
- **Route subsumption is only decided for equality matchers.** A regular expression that happens to subsume another is left alone; accusing a working route of being dead is worse than missing one.
- **Notification success is not modelled.** A receiver with a valid `slack_configs` pointing at a revoked webhook looks healthy here. This checks that *something* is configured to fire, not that it works.
- **Timing is not modelled.** `mute_time_intervals`, `active_time_intervals`, `group_wait` and `repeat_interval` can all delay or suppress a notification, and none is considered.
- **One configuration at a time.** Alertmanager clusters with different configs per replica are outside what a repository scan can see.
- **`amtool check-config` still matters.** Undefined receivers, invalid regex and schema errors are its job and it reports them better.

## FAQ

**Doesn't `amtool` do this?**
For one label set at a time, yes, and accurately — it uses the real implementation. What it cannot do is enumerate your rules and check all of them, which is the question you want answered before an incident rather than during one. Run both.

**We have a catch-all that is genuinely watched.**
Then falling through is a `warning` here, not an `error`, and the report says so. The distinction is whether the root receiver has a notifier and is not named like a black hole.

**Is a `null` receiver wrong?**
No. Discarding noisy alerts on purpose is legitimate, and a receiver named `null` is reported as a warning rather than an error for exactly that reason. It is listed because a route into a black hole looks identical to a route that works.

**Will it change my files?**
No. It reads, it reports, it exits. There is no write path in the codebase.

## Roadmap

See [ROADMAP.md](ROADMAP.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). A routing tree this tool judged wrongly is the most useful thing you can send.

## License

[MIT](LICENSE)
