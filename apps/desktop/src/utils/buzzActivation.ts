import { isImeComposingEvent } from "./searchNormalize.ts";

type Modifiers = Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "getModifierState">;
type BuzzKey = Modifiers & Pick<KeyboardEvent, "key" | "repeat" | "isComposing" | "keyCode">;
type BuzzClick = Modifiers & Pick<MouseEvent, "button" | "detail" | "defaultPrevented">;

function modified(event: Modifiers): boolean {
  return event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.getModifierState("AltGraph");
}

export function blockBuzzKey(event: BuzzKey): boolean {
  return (event.key === "Enter" || event.key === " " || event.key === "Spacebar") &&
    (event.repeat || modified(event) || isImeComposingEvent(event));
}

export function isBuzzActivation(event: BuzzClick, focused: boolean): boolean {
  return !event.defaultPrevented && !modified(event) && event.button === 0 &&
    (event.detail === 1 || (event.detail === 0 && focused));
}

export interface BuzzRequest {
  threadKey: string;
  send: () => Promise<void>;
}

export function isCurrentBuzzRequest(
  request: BuzzRequest | null,
  threadKey: string | undefined,
  send: BuzzRequest["send"] | undefined,
  disabled: boolean,
): request is BuzzRequest {
  return !disabled && request !== null && request.threadKey === threadKey && request.send === send;
}
