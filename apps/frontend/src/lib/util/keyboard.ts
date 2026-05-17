const EDITABLE_SELECTOR = [
  "input",
  "textarea",
  "select",
  "[contenteditable='']",
  "[contenteditable='true']",
  "[role='textbox']",
  "[data-shortcuts-ignore]",
].join(",");

/**
 * True when a global keyboard shortcut should stand down because the
 * event started in a text entry/editor surface.
 */
export function shouldIgnoreGlobalShortcutForTyping(
  target: EventTarget | null,
): boolean {
  const element = eventTargetElement(target);
  if (!element) return false;
  if (element.matches(EDITABLE_SELECTOR)) return true;
  return Boolean(element.closest(EDITABLE_SELECTOR));
}

function eventTargetElement(target: EventTarget | null): Element | null {
  if (!target) return null;
  if (target instanceof Element) return target;
  const node = target instanceof Node ? target : null;
  return node?.parentElement ?? null;
}
