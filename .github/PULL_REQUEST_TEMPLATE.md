# What and why

<!-- What changes, and what problem it solves. The why matters more than the what. -->

## Checklist

- [ ] `npm test` passes
- [ ] `npm run typecheck` is clean
- [ ] `node src/cli.ts examples/heard` is still **silent** — that fixture routes
      to five receivers on purpose, so a rule that fires on it fires everywhere
- [ ] `node src/cli.ts examples/silent` still finds every mechanism
- [ ] No runtime dependencies added
- [ ] Nothing is contacted and nothing is executed
- [ ] No notifier configuration can reach the report — findings quote names and matchers only
- [ ] Docs updated (`README.md`, `docs/rules.md`, `CHANGELOG.md`) if behaviour changed

## If this changes the routing logic

- [ ] Checked against [prometheus/alertmanager](https://github.com/prometheus/alertmanager) dispatch code, not the docs, and cited above
- [ ] First-match-wins, `continue`, and current-node delivery all still hold
- [ ] An absent label still compares equal to the empty string
- [ ] Matcher regular expressions are still anchored at both ends
- [ ] There is a test that states the rule in words

## If this adds or changes a check

- [ ] The finding states a **one-line fix**
- [ ] Severity matches certainty — provably unheard is an error, unchosen is a warning
- [ ] There is a fixture for it, and a case that must *not* fire
- [ ] It does not duplicate what `promtool` or `amtool check-config` already report
