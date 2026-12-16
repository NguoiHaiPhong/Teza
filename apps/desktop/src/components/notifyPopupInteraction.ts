export const NOTIFY_QUICK_REPLY_SELECTOR = "[data-notify-reply]";

export interface PointerLikeClickEvent {
  detail?: number;
  button?: number;
}

export interface KeyLikeEvent {
  key: string;
  isComposing?: boolean;
}

export interface ElementLike {
  closest?: (selector: string) => unknown;
}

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

export function isPrimaryMouseDown(e: Pick<PointerLikeClickEvent, "button">): boolean {
  return e.button === 0;
}

export function isExplicitPointerClick(e: PointerLikeClickEvent): boolean {
  return typeof e.detail === "number" && e.detail > 0;
}

export function shouldBlurOnNotifyWindowFocus(isQuickReplyTarget = false): boolean {
  return !isQuickReplyTarget;
}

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
