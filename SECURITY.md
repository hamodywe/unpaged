# Security Policy

## Reporting a vulnerability

Please report security issues privately through
[GitHub Security Advisories](https://github.com/hamodywe/unpaged/security/advisories/new)
rather than as a public issue.

Expect an acknowledgement within 72 hours and an assessment within seven days.

## Supported versions

The latest minor release receives security fixes. This project is pre-1.0.

## Scope

unpaged reads alerting rules and an Alertmanager configuration, then prints
text. The following are in scope:

- **Code execution while scanning.** Nothing in a scanned repository should ever
  be executed. YAML is parsed as data, PromQL expressions are read as text and
  never evaluated, and no Go template is rendered.
- **Denial of service.** A crafted configuration that makes a scan hang or
  exhaust memory. Directory descent is depth-capped, the routing tree is walked
  once per rule, and matcher regular expressions are compiled with a guard that
  turns an invalid pattern into one that matches nothing rather than throwing.
- **Report injection.** Terminal escape sequences in an alert name, a label or a
  receiver name that repaint the report and forge a clean verdict. Control
  characters are stripped and text is length-capped before printing.
- **Path traversal.** A construction that gets the walker to read outside the
  scanned directory, including through `--config`.
- **Silent under-reporting.** A configuration constructed so that an alert which
  reaches nobody is reported as routed. Because this tool is used as a gate on
  alerting coverage, a reliable way to produce a false clean report is worth
  more to an attacker than a crash.

## Credentials in scanned files

An `alertmanager.yml` frequently contains real secrets: PagerDuty routing keys,
Slack webhook URLs, SMTP passwords. This tool reads them and **never prints
them**. Findings quote receiver names, route matchers and alert names only; no
notifier configuration is echoed, in the terminal report or in the JSON. If you
find a path that emits a secret, that is a vulnerability and worth reporting
privately.

It also makes no network requests, so nothing read from a configuration is ever
sent anywhere.

## Out of scope

- **A wrong verdict.** A missed silent alert or a false alarm is a correctness
  bug and a genuinely useful report, but it is not a security issue. The
  deliberate non-findings documented in `docs/rules.md` are by design.
- **The alerting coverage of repositories unpaged scans.** That is the finding.
- **Configuration validity.** Undefined receivers, invalid regular expressions
  and schema errors are `amtool check-config`'s job.

## This tool's posture

- **No network access.** It never contacts Prometheus, Alertmanager, or any
  notifier.
- **Read-only.** unpaged never writes to the repository it scans.
- **Zero runtime dependencies.** Installing it does not widen your supply chain.
- **No install script.**
