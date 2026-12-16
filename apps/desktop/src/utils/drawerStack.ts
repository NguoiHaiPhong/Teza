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

export const DRAWER_MIN_WIDTH = 280;
export const DRAWER_MAX_WIDTH = 560;
export const DRAWER_DEFAULT_WIDTH = 340;
export const DRAWER_WIDTH_STORAGE_KEY = "litechat.drawerWidth";

export function clampDrawerWidth(
  rawWidth: number,
  viewportWidth: number,
  isCompactOverlay = false,
): number {
  const safeRaw = Number.isFinite(rawWidth) ? rawWidth : DRAWER_DEFAULT_WIDTH;
  const maxByViewport =
    Number.isFinite(viewportWidth) && viewportWidth > 0
      ? Math.floor(viewportWidth * (isCompactOverlay ? 0.9 : 0.45))
      : DRAWER_MAX_WIDTH;
  const effectiveMax = Math.max(DRAWER_MIN_WIDTH, Math.min(DRAWER_MAX_WIDTH, maxByViewport));
  return Math.round(Math.min(effectiveMax, Math.max(DRAWER_MIN_WIDTH, safeRaw)));
}

function isSameTopFrame(a: DrawerStackFrame, b: DrawerStackFrame): boolean {
  if (a.kind !== b.kind) return false;
  return a.userId === b.userId;
}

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

export function popDrawerFrame(stack: readonly DrawerStackFrame[]): DrawerStackFrame[] {
  if (stack.length === 0) return [];
  return stack.slice(0, -1);
}

export function topDrawerFrame(stack: readonly DrawerStackFrame[]): DrawerStackFrame | null {
  return stack.length > 0 ? stack[stack.length - 1] : null;
}
