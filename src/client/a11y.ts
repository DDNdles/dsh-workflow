/**
 * WAI-ARIA tabs helper shared by the center and run-detail tab lists.
 *
 * `ArrowLeft`/`ArrowRight` move with wrap-around, `Home`/`End` jump to the ends.
 * The target is activated immediately (automatic activation), which is what these
 * tab panels do — there is no expensive lazy load behind a tab.
 */
export function tabListTarget(key: string, index: number, count: number): number | undefined {
  if (count <= 0 || index < 0 || index >= count) return undefined;
  switch (key) {
    case 'ArrowRight': return (index + 1) % count;
    case 'ArrowLeft': return (index - 1 + count) % count;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return undefined;
  }
}

/** Focus the `target`-th `[role=tab]` inside a tablist element. */
export function focusTab(list: { querySelectorAll?: (selector: string) => ArrayLike<{ focus?: () => void }> } | null | undefined, target: number): void {
  const tabs = list?.querySelectorAll?.('[role="tab"]');
  const button = tabs?.[target];
  if (typeof button?.focus === 'function') button.focus();
}

/**
 * Keydown handler for a tablist: arrows/Home/End select the next tab, move focus
 * and prevent the page from scrolling. Other keys are left to the browser.
 */
export function activateTabKey<K extends string>(
  event: { key: string; preventDefault?: () => void; currentTarget?: unknown },
  keys: readonly K[],
  active: string,
  select: (key: K) => void,
): void {
  const target = tabListTarget(event.key, keys.indexOf(active as K), keys.length);
  if (target === undefined) return;
  event.preventDefault?.();
  select(keys[target]);
  if (event.currentTarget) focusTab(event.currentTarget as Parameters<typeof focusTab>[0], target);
}