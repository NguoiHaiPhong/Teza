import type { MutualGroupDto, UserProfileDto } from "../types.ts";

export type DrawerStackFrame =
  | {
      kind: "profile";
      userId: string;
      initialProfile?: UserProfileDto | null;
    }
  | {
      kind: "mutual_groups";
      userId: string;
      displayName: string;
      groups: MutualGroupDto[];
    };

export const MAX_DRAWER_STACK_DEPTH = 8;

function isSameTopFrame(a: DrawerStackFrame, b: DrawerStackFrame): boolean {
  if (a.kind !== b.kind) return false;
  return a.userId === b.userId;
}

/**
 * Push a slide-in screen onto the Right Info Drawer navigation stack.
 * Deduplicates consecutive identical top frames and caps depth cleanly.
 */
export function pushDrawerFrame(
  stack: readonly DrawerStackFrame[],
  frame: DrawerStackFrame,
): DrawerStackFrame[] {
  if (stack.length > 0 && isSameTopFrame(stack[stack.length - 1], frame)) {
    const next = stack.slice(0, -1);
    next.push(frame);
    return next;
  }
  const next = [...stack, frame];
  if (next.length > MAX_DRAWER_STACK_DEPTH) {
    return next.slice(next.length - MAX_DRAWER_STACK_DEPTH);
  }
  return next;
}

/** Pop one layer from the Right Info Drawer stack (used by Back button and Esc). */
export function popDrawerFrame(stack: readonly DrawerStackFrame[]): DrawerStackFrame[] {
  if (stack.length === 0) return [];
  return stack.slice(0, -1);
}

/** Peek the currently active top frame of the Right Info Drawer stack, or `null` at root. */
export function topDrawerFrame(stack: readonly DrawerStackFrame[]): DrawerStackFrame | null {
  return stack.length > 0 ? stack[stack.length - 1] : null;
}
