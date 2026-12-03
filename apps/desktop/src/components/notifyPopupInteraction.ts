/**
 * Pure input-guard helpers for floating notification toasts so they never
 * capture keyboard focus or switch conversations on Enter/Space keystrokes,
 * while permitting normal typing and submission inside `[data-notify-reply]`.
 */

export const NOTIFY_QUICK_REPLY_SELECTOR = "[data-notify-reply]";

export interface PointerLikeClickEvent {
  /** Number of clicks (0 for keyboard-synthesized Enter/Space clicks, >= 1 for pointer clicks). */
  detail?: number;
  /** Mouse button index (0 = primary/left button) when present. */
  button?: number;
}

export interface KeyLikeEvent {
  key: string;
  isComposing?: boolean;
}

export interface ElementLike {
  closest?: (selector: string) => unknown;
}

/**
 * Return true if `node` is (or is nested inside) a `[data-notify-reply]` container.
 */
export function isNotifyQuickReplyTarget(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const candidate = node as ElementLike;
  if (typeof candidate.closest !== "function") return false;
  try {
    return Boolean(candidate.closest(NOTIFY_QUICK_REPLY_SELECTOR));
  } catch {
    return false;
  }
}

/**
 * Return true only for a primary-button (left) pointer press.
 */
export function isPrimaryMouseDown(e: Pick<PointerLikeClickEvent, "button">): boolean {
  return e.button === 0;
}

/**
 * Return true only for an explicit pointer click (`detail > 0`), rejecting
 * keyboard-synthesized `click` events (`detail === 0`) triggered by Enter/Space.
 */
export function isExplicitPointerClick(e: PointerLikeClickEvent): boolean {
  return typeof e.detail === "number" && e.detail > 0;
}

/**
 * Decide whether the floating notification window should immediately blur its
 * active element on window focus.
 * - Default toast mode (`isQuickReplyTarget === false`): ALWAYS blur (non-focus-stealing).
 * - Quick-reply mode (`isQuickReplyTarget === true`): DO NOT blur so the user can type.
 */
export function shouldBlurOnNotifyWindowFocus(isQuickReplyTarget = false): boolean {
  return !isQuickReplyTarget;
}

/**
 * Decide how the floating notification popup window should react to a keydown
 * event:
 * - `"dismiss"` on Escape (unless IME composition is active inside quick reply)
 * - `"block"` on Enter / Space outside quick reply (never opens a thread)
 * - `"ignore"` on Enter / Space inside quick reply (lets input handle typing & submit),
 *   and for all other keys
 */
export function classifyNotifyPopupKey(
  e: KeyLikeEvent,
  isQuickReplyTarget = false,
): "dismiss" | "block" | "ignore" {
  if (e.key === "Escape") {
    if (isQuickReplyTarget && e.isComposing) {
      return "ignore";
    }
    return "dismiss";
  }
  if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
    return isQuickReplyTarget ? "ignore" : "block";
  }
  return "ignore";
}
