export const COMPOSER_BUTTON_WIDTH_PX = 36;
export const COMPOSER_ATTACH_MENU_BUTTON_WIDTH_PX = 48;
export const COMPOSER_SCREENSHOT_BUTTON_WIDTH_PX = 48;
export const COMPOSER_BUTTON_GAP_PX = 4;
export const COMPOSER_RIGHT_OVERHEAD_PX = 124;
export const COMPOSER_WRAP_HYSTERESIS_PX = 20;
export const COMPOSER_TOP_ROW_PADDING_PX = 28;

export interface ComposerInlineMenuSpec {
  hasAttach: boolean;
  hasAttachMenu?: boolean;
  hasScreenshot: boolean;
  hasDraftTranslate: boolean;
  hasUtilitiesButton: boolean;
}

export function computeComposerInlineMenuWidth(spec: ComposerInlineMenuSpec): number {
  const widths: number[] = [];
  if (spec.hasAttach) {
    widths.push(
      spec.hasAttachMenu
        ? COMPOSER_ATTACH_MENU_BUTTON_WIDTH_PX
        : COMPOSER_BUTTON_WIDTH_PX,
    );
  }
  if (spec.hasScreenshot) widths.push(COMPOSER_SCREENSHOT_BUTTON_WIDTH_PX);
  if (spec.hasDraftTranslate) widths.push(COMPOSER_BUTTON_WIDTH_PX);
  if (spec.hasUtilitiesButton) widths.push(COMPOSER_BUTTON_WIDTH_PX);
  if (widths.length === 0) return 0;
  return (
    widths.reduce((sum, w) => sum + w, 0) +
    COMPOSER_BUTTON_GAP_PX * (widths.length - 1)
  );
}

export function computeComposerBaseButtonsWidth(
  spec: Omit<ComposerInlineMenuSpec, "hasUtilitiesButton" | "hasAttachMenu"> & {
    hasLanShare?: boolean;
  },
): {
  width: number;
  count: number;
} {
  const widths: number[] = [];
  if (spec.hasAttach) widths.push(COMPOSER_BUTTON_WIDTH_PX);
  if (spec.hasLanShare) widths.push(COMPOSER_BUTTON_WIDTH_PX);
  if (spec.hasScreenshot) widths.push(COMPOSER_SCREENSHOT_BUTTON_WIDTH_PX);
  if (spec.hasDraftTranslate) widths.push(COMPOSER_BUTTON_WIDTH_PX);
  if (widths.length === 0) return { width: 0, count: 0 };
  return {
    width:
      widths.reduce((sum, w) => sum + w, 0) +
      COMPOSER_BUTTON_GAP_PX * (widths.length - 1),
    count: widths.length,
  };
}

export function computeComposerToolbarWrapped(
  containerWidth: number,
  inlineMenuWidth: number,
  prevWrapped: boolean,
  rightOverheadPx = COMPOSER_RIGHT_OVERHEAD_PX,
): boolean {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return prevWrapped;
  }
  if (inlineMenuWidth <= 0) {
    return false;
  }
  const availableInputWidth = containerWidth - inlineMenuWidth - rightOverheadPx;
  const minInlineInputWidth = inlineMenuWidth * 2;
  if (prevWrapped) {
    return availableInputWidth < minInlineInputWidth + COMPOSER_WRAP_HYSTERESIS_PX;
  }
  return availableInputWidth < minInlineInputWidth;
}

export function partitionComposerUtilityItems<T>(
  wrapped: boolean,
  containerWidth: number,
  baseButtonsWidth: number,
  baseButtonCount: number,
  utilityItems: readonly T[],
  hasExtraDropdownContent: boolean,
): { promoted: T[]; overflow: T[] } {
  if (!wrapped || utilityItems.length === 0) {
    return { promoted: [], overflow: [...utilityItems] };
  }

  const usable = Math.max(0, containerWidth - COMPOSER_TOP_ROW_PADDING_PX);
  const gapAfterBase = baseButtonCount > 0 ? COMPOSER_BUTTON_GAP_PX : 0;
  const itemSlot = COMPOSER_BUTTON_WIDTH_PX + COMPOSER_BUTTON_GAP_PX;

  const widthForCount = (count: number) =>
    count <= 0
      ? 0
      : count * COMPOSER_BUTTON_WIDTH_PX + (count - 1) * COMPOSER_BUTTON_GAP_PX;

  if (
    !hasExtraDropdownContent &&
    baseButtonsWidth + gapAfterBase + widthForCount(utilityItems.length) <= usable
  ) {
    return { promoted: [...utilityItems], overflow: [] };
  }

  const plusReserve = COMPOSER_BUTTON_WIDTH_PX + COMPOSER_BUTTON_GAP_PX;
  const remaining = usable - baseButtonsWidth - gapAfterBase - plusReserve;
  const maxPromoted =
    remaining < COMPOSER_BUTTON_WIDTH_PX
      ? 0
      : Math.min(
          utilityItems.length,
          Math.floor((remaining + COMPOSER_BUTTON_GAP_PX) / itemSlot),
        );

  return {
    promoted: utilityItems.slice(0, maxPromoted),
    overflow: utilityItems.slice(maxPromoted),
  };
}
