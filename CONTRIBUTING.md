# Contributing

Thanks for taking the time. The most valuable contribution to this project is a
**routing tree this tool judged wrongly** — an alert it said reaches nobody that
actually pages someone, or one it approved of that turned out to be silent
during an incident.

## Getting set up

```bash
git clone https://github.com/hamodywe/unpaged
cd unpaged
npm install          # devDependencies only — there are no runtime dependencies
npm test
npm run typecheck
```

Node 22.18 or newer is needed for development, because the test suite runs the
TypeScript sources directly using Node's built-in type stripping. The published
package is compiled and supports Node 20.10; CI verifies that by running the
built CLI on 20.10 rather than assuming it.

Useful while working:

```bash
node src/cli.ts examples/silent --verbose   # the broken fixture
node src/cli.ts examples/heard              # the correct one, must be silent
```

Neither Prometheus nor Alertmanager is required to develop or run this.

## Reporting a wrong verdict

Include the routing tree, the alert's labels, and — if you have it — what
`amtool` says, because it uses the real implementation:

```bash
amtool config routes test --config.file=alertmanager.yml severity=critical team=data
```

If `amtool` and this tool disagree, `amtool` is right and that is a bug here.
Say so in the issue and it will be treated as one.

## Working on the routing logic

`src/route/match.ts` is the part that has to be exactly right, and it is small
on purpose. Four behaviours are load-bearing, and each has a test that states it
in words:

- children are tried **in order**, first match wins;
- `continue: true` carries the search on to later siblings;
- an alert matching no child is delivered by the **current node's** receiver —
  this is why the failure is silent, and the whole reason for the project;
- an **absent label compares equal to the empty string**, and matcher regular
  expressions are **anchored at both ends**.

Before changing any of them, check the behaviour against
[prometheus/alertmanager](https://github.com/prometheus/alertmanager) — the
dispatch code, not the documentation — and cite it in the pull request. A change
here that makes one configuration behave better and silently changes routing for
everyone else is the worst regression this project can have.

## The bar for a new check

A check earns its place if it can answer all four:

1. **Will a human provably not be told, or is it only suspicious?** Provably is
   an error. Suspicious is a warning. Nothing is reported on a hunch.
2. **Does `promtool` or `amtool check-config` already say it?** Config validity
   is their job and they do it better. This tool answers a question neither of
   them asks.
3. **What is the one-line fix?** Every finding prints a specific remediation. If
   the fix cannot be stated in a sentence, the check is not ready.
4. **Does it stay silent on `examples/heard`?** That fixture routes to five
   receivers and orders its routes correctly. A rule that fires on it fires on
   every well-configured setup.

When in doubt, under-report. A missed finding costs one alert; a false positive
costs trust in every other finding, and then the check is removed — which leaves
people exactly where they started, except more confident.

## Tests

`node --test` over `test/*.test.ts`. Three conventions matter:

- **CLI tests spawn a subprocess.** Never capture output by replacing
  `process.stdout.write` — the test runner writes to the same stream, and the
  result is a suite that reports passing while swallowing failures.
- **`src/cli.ts` only runs when it is the entry point.** The tests import
  `parseArgs` from it; without that guard the import executes the CLI against
  the test runner's own arguments and fails the suite while every assertion
  passes.
- **Every fixture has a correct twin.** `examples/silent` and `examples/heard`
  hold the same five alerts routed two ways, and the second is asserted to
  produce zero findings.

## Style

- TypeScript, strict, ESM.
- **Zero runtime dependencies.** This is not negotiable — the tool runs in CI on
  other people's repositories.
- Comments explain *why*. What the code does should be legible from the code.
- Read-only and offline. Nothing is contacted and nothing is executed.

## Commits

[Conventional Commits](https://www.conventionalcommits.org/):
`type(scope): subject` — imperative, lowercase, no trailing period. The body
explains why.

```
fix(match): anchor matcher regular expressions at both ends

Alertmanager anchors them, so severity=~"crit" does not match critical.
Without the anchors this tool reported alerts as routed that would fall
through to the root in production.
```

## Code of conduct

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).
