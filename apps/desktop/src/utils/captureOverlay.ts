import type { MonitorInfoDto, WindowSnapRectDto } from "../types.ts";
import type { CropRect } from "./screenshotEditor.ts";

export interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Find the front-most visible window under virtual-desktop-relative coordinate `(px, py)`.
 * `windowRects` is ordered front-to-back by Win32 `EnumWindows`.
 */
export function findSnappedWindowRect(
  windowRects: readonly WindowSnapRectDto[],
  px: number,
  py: number,
): WindowSnapRectDto | null {
  for (const r of windowRects) {
    if (r.w > 0 && r.h > 0 && px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h) {
      return r;
    }
  }
  return null;
}

/**
 * Locate the monitor containing virtual-desktop-relative coordinate `(px, py)` and return its
 * bounds in virtual-desktop-relative coordinates (`0..vw`, `0..vh`).
 */
export function findMonitorBoxForPoint(
  monitors: readonly MonitorInfoDto[],
  vx: number,
  vy: number,
  vw: number,
  vh: number,
  px: number,
  py: number,
): { box: RectBox; index: number } {
  if (monitors.length === 0) {
    return { box: { x: 0, y: 0, w: vw, h: vh }, index: 0 };
  }
  for (let i = 0; i < monitors.length; i += 1) {
    const m = monitors[i];
    const x = m.left - vx;
    const y = m.top - vy;
    if (px >= x && px < x + m.width && py >= y && py < y + m.height) {
      return { box: { x, y, w: m.width, h: m.height }, index: i };
    }
  }
  // Nearest monitor fallback
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < monitors.length; i += 1) {
    const m = monitors[i];
    const x = m.left - vx;
    const y = m.top - vy;
    const cx = Math.max(x, Math.min(x + m.width, px));
    const cy = Math.max(y, Math.min(y + m.height, py));
    const d = (px - cx) ** 2 + (py - cy) ** 2;
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  const chosen = monitors[bestIdx];
  return {
    box: { x: chosen.left - vx, y: chosen.top - vy, w: chosen.width, h: chosen.height },
    index: bestIdx,
  };
}

/**
 * Position the Zalo-PC-style floating toolbar (and optional stroke/color sub-bar) cleanly around
 * the active selection while guaranteeing it stays 100% inside the monitor bounds.
 */
export function computeFloatingToolbarLayout(
  sel: CropRect,
  monitor: RectBox,
  toolbarW: number,
  toolbarH: number,
  subBarH = 0,
): {
  left: number;
  top: number;
  subBarPlacement: "below" | "above";
} {
  const margin = 10;
  const gap = 8;
  const totalH = toolbarH + (subBarH > 0 ? subBarH + 6 : 0);

  const minX = monitor.x + margin;
  const maxX = Math.max(minX, monitor.x + monitor.w - toolbarW - margin);
  const left = Math.round(Math.max(minX, Math.min(maxX, sel.x + sel.w - toolbarW)));

  const belowY = sel.y + sel.h + gap;
  const aboveContainerTop = sel.y - gap - totalH;

  if (belowY + totalH <= monitor.y + monitor.h - margin) {
    return { left, top: Math.round(belowY), subBarPlacement: "below" };
  }
  if (aboveContainerTop >= monitor.y + margin) {
    return { left, top: Math.round(aboveContainerTop), subBarPlacement: "above" };
  }
  // Full-monitor or tight-vertical selection fallback: dock entire bar+sub-bar inside bottom-right
  const minY = monitor.y + margin;
  const maxY = Math.max(minY, monitor.y + monitor.h - totalH - margin);
  const dockedTop = Math.max(minY, Math.min(maxY, sel.y + sel.h - totalH - gap));
  return { left, top: Math.round(dockedTop), subBarPlacement: "above" };
}

/**
 * Position the live pixel magnifier loupe beside the cursor while keeping it completely inside
 * the active monitor.
 */
export function computeMagnifierPosition(
  cursorX: number,
  cursorY: number,
  monitor: RectBox,
  loupeW: number,
  loupeH: number,
): { left: number; top: number } {
  const offset = 18;
  const margin = 10;
  const rightSpace = monitor.x + monitor.w - (cursorX + offset);
  const bottomSpace = monitor.y + monitor.h - (cursorY + offset);

  const rawLeft = rightSpace >= loupeW + margin ? cursorX + offset : cursorX - offset - loupeW;
  const rawTop = bottomSpace >= loupeH + margin ? cursorY + offset : cursorY - offset - loupeH;

  const minX = monitor.x + margin;
  const maxX = Math.max(minX, monitor.x + monitor.w - loupeW - margin);
  const minY = monitor.y + margin;
  const maxY = Math.max(minY, monitor.y + monitor.h - loupeH - margin);

  return {
    left: Math.round(Math.max(minX, Math.min(maxX, rawLeft))),
    top: Math.round(Math.max(minY, Math.min(maxY, rawTop))),
  };
}

/**
 * Position the horizontal bottom action toolbar (Zalo PC style: OCR / Pin / Save / Copy / Cancel /
 * Forward / Attach / Send) right underneath the selection, flipping above when near the bottom
 * monitor edge, or docking inside bottom-right on full-screen selections.
 */
export function computeBottomActionToolbarLayout(
  sel: CropRect,
  monitor: RectBox,
  barW: number,
  barH: number,
): {
  left: number;
  top: number;
  placement: "below" | "above" | "inside";
} {
  const margin = 10;
  const gap = 8;

  const minX = monitor.x + margin;
  const maxX = Math.max(minX, monitor.x + monitor.w - barW - margin);
  const left = Math.round(Math.max(minX, Math.min(maxX, sel.x + sel.w - barW)));

  const belowY = sel.y + sel.h + gap;
  const aboveY = sel.y - gap - barH;

  if (belowY + barH <= monitor.y + monitor.h - margin) {
    return { left, top: Math.round(belowY), placement: "below" };
  }
  if (aboveY >= monitor.y + margin) {
    return { left, top: Math.round(aboveY), placement: "above" };
  }
  const minY = monitor.y + margin;
  const maxY = Math.max(minY, monitor.y + monitor.h - barH - margin);
  const dockedTop = Math.max(minY, Math.min(maxY, sel.y + sel.h - barH - gap));
  return { left, top: Math.round(dockedTop), placement: "inside" };
}

/**
 * Position the vertical drawing toolbar (Zalo PC style: Rect / Ellipse / Arrow / Pen / Highlighter
 * / Mosaic / Text / Undo / Redo) along the right edge of the selection, flipping to the left edge
 * near the monitor's right boundary or docking inside the right edge on full-screen selections
 * without colliding with the bottom action toolbar.
 *
 * Also computes the position of the optional stroke/color sub-palette beside the vertical bar.
 */
export function computeRightDrawingToolbarLayout(
  sel: CropRect,
  monitor: RectBox,
  barW: number,
  barH: number,
  subBarW: number,
  subBarH: number,
  bottomBar?: { left: number; top: number; placement: "below" | "above" | "inside" } | null,
): {
  left: number;
  top: number;
  placement: "right" | "left" | "inside";
  subBar: { left: number; top: number; side: "right" | "left" };
} {
  const margin = 10;
  const gap = 8;
  const subGap = 6;

  const rightX = sel.x + sel.w + gap;
  const leftX = sel.x - gap - barW;

  let left: number;
  let placement: "right" | "left" | "inside";
  if (rightX + barW <= monitor.x + monitor.w - margin) {
    left = rightX;
    placement = "right";
  } else if (leftX >= monitor.x + margin) {
    left = leftX;
    placement = "left";
  } else {
    const minX = monitor.x + margin;
    const maxX = Math.max(minX, monitor.x + monitor.w - barW - margin);
    left = Math.max(minX, Math.min(maxX, sel.x + sel.w - barW - gap));
    placement = "inside";
  }

  const minY = monitor.y + margin;
  const maxYDefault = Math.max(minY, monitor.y + monitor.h - barH - margin);
  // Prevent collision with the horizontal bottom bar when both dock inside a full-screen crop
  const maxY =
    placement === "inside" && bottomBar?.placement === "inside"
      ? Math.max(minY, Math.min(maxYDefault, bottomBar.top - barH - gap))
      : maxYDefault;

  // Align bottom of the vertical drawing bar cleanly to the selection's bottom-right corner
  const preferredTop = sel.y + sel.h - barH;
  const top = Math.round(Math.max(minY, Math.min(maxY, preferredTop)));

  // Place vertical stroke/color sub-palette beside the drawing bar, preferring outward side
  const subRightX = left + barW + subGap;
  const subLeftX = left - subGap - subBarW;
  let subLeft: number;
  let subSide: "right" | "left";
  if (placement === "right" && subRightX + subBarW <= monitor.x + monitor.w - margin) {
    subLeft = subRightX;
    subSide = "right";
  } else if (placement === "left" && subLeftX >= monitor.x + margin) {
    subLeft = subLeftX;
    subSide = "left";
  } else if (subLeftX >= monitor.x + margin) {
    subLeft = subLeftX;
    subSide = "left";
  } else if (subRightX + subBarW <= monitor.x + monitor.w - margin) {
    subLeft = subRightX;
    subSide = "right";
  } else {
    subLeft = Math.max(monitor.x + margin, Math.min(monitor.x + monitor.w - subBarW - margin, subLeftX));
    subSide = "left";
  }
  const subMaxY = Math.max(minY, monitor.y + monitor.h - subBarH - margin);
  const subTop = Math.round(Math.max(minY, Math.min(subMaxY, top + (barH - subBarH) / 2)));

  return {
    left: Math.round(left),
    top,
    placement,
    subBar: { left: Math.round(subLeft), top: subTop, side: subSide },
  };
}

/**
 * Position the OCR result card right beside the selected region (preferring right -> left ->
 * centered inside the active monitor), leaving clearance for the vertical drawing toolbar.
 */
export function computeOcrPopoverPosition(
  sel: CropRect,
  monitor: RectBox,
  popW: number,
  popH: number,
  rightClearance = 0,
): { left: number; top: number } {
  const gap = 12;
  const margin = 12;
  const minX = monitor.x + margin;
  const maxX = Math.max(minX, monitor.x + monitor.w - popW - margin);
  const minY = monitor.y + margin;
  const maxY = Math.max(minY, monitor.y + monitor.h - popH - margin);

  let left: number;
  const rightCandidate = sel.x + sel.w + gap + rightClearance;
  if (rightCandidate + popW <= monitor.x + monitor.w - margin) {
    left = rightCandidate;
  } else if (sel.x - gap - popW >= monitor.x + margin) {
    left = sel.x - gap - popW;
  } else {
    left = monitor.x + (monitor.w - popW) / 2;
  }

  const top = Math.max(minY, Math.min(maxY, sel.y));
  return {
    left: Math.round(Math.max(minX, Math.min(maxX, left))),
    top: Math.round(top),
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const hex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`.toUpperCase();
}
