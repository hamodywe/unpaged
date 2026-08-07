/**
 * Walking the Alertmanager routing tree, the way Alertmanager walks it.
 *
 * The algorithm is small and the consequences of getting it wrong are large:
 *
 *   - children are tried **in order**, and the **first** whose matchers all
 *     pass wins;
 *   - a matching child with `continue: true` does not stop the search, so
 *     later siblings are tried as well;
 *   - if no child matches, the alert is delivered by the **current node's**
 *     receiver — which is why an alert nobody wrote a route for still goes
 *     somewhere, silently, and usually somewhere nobody watches.
 *
 * That last rule is the whole reason this tool exists. Alertmanager never
 * reports "no route matched"; it always has an answer.
 */

import type { AlertRule, Destination, Matcher, Route } from '../types.ts';

/** True when a matcher passes against a set of labels. */
export function matches(matcher: Matcher, labels: Readonly<Record<string, string>>): boolean {
  // An absent label is the empty string, which is how Alertmanager compares it.
  const value = labels[matcher.label] ?? '';

  switch (matcher.operator) {
    case '=': return value === matcher.value;
    case '!=': return value !== matcher.value;
    case '=~': return anchored(matcher.value).test(value);
    case '!~': return !anchored(matcher.value).test(value);
    default: return false;
  }
}

/**
 * Compile a matcher's regular expression the way Alertmanager does.
 *
 * Alertmanager anchors both ends, so `severity=~"crit"` does **not** match
 * `critical`. Getting this wrong in either direction would produce confident,
 * wrong routing answers.
 */
export function anchored(pattern: string): RegExp {
  try {
    return new RegExp(`^(?:${pattern})$`);
  } catch {
    // An invalid expression matches nothing rather than throwing; the config
    // would be rejected by Alertmanager itself, and `amtool check-config`
    // reports that better than this tool could.
    return /$.^/;
  }
}

/** True when every matcher on a route passes. */
export function routeMatches(route: Route, labels: Readonly<Record<string, string>>): boolean {
  return route.matchers.every((matcher) => matches(matcher, labels));
}

/**
 * Resolve where an alert is delivered.
 *
 * Returns every receiver reached, because `continue: true` means an alert can
 * land in more than one, and the path taken so a report can explain it.
 */
export function resolve(root: Route, rule: AlertRule): Destination {
  const receivers: string[] = [];
  const path: string[] = [];

  const walk = (node: Route): void => {
    path.push(node.path);

    let matchedChild = false;

    for (const child of node.routes) {
      if (!routeMatches(child, rule.labels)) continue;

      matchedChild = true;
      walk(child);
      if (!child.continue) return;
    }

    // No child took it, so this node delivers it itself.
    if (!matchedChild && node.receiver !== null) receivers.push(node.receiver);
  };

  if (!routeMatches(root, rule.labels)) {
    // The root's own matchers can exclude an alert entirely. Alertmanager
    // treats the root as always matching in practice, but a configuration that
    // puts matchers there is worth reporting rather than silently ignoring.
    return { rule, receivers: [], path: [], fellThrough: true };
  }

  walk(root);

  return {
    rule,
    receivers: [...new Set(receivers)],
    path,
    fellThrough: path.length === 1,
  };
}

/** Every route in the tree, depth first, in the order Alertmanager tries them. */
export function flatten(root: Route): Route[] {
  const out: Route[] = [root];
  for (const child of root.routes) out.push(...flatten(child));
  return out;
}

/**
 * True when `earlier` matches everything `later` does.
 *
 * Used to find sibling routes that can never be reached. Only decidable for
 * equality matchers: a regular expression that happens to subsume another is
 * left alone rather than guessed at, because a wrong answer here would accuse
 * a working route of being dead.
 */
export function subsumes(earlier: Route, later: Route): boolean {
  if (earlier.continue) return false;
  if (earlier.matchers.length === 0) return true;

  return earlier.matchers.every((matcher) => {
    if (matcher.operator !== '=') return false;

    return later.matchers.some((candidate) =>
      candidate.label === matcher.label
      && candidate.operator === '='
      && candidate.value === matcher.value);
  });
}
