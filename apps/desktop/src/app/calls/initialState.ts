import type { CallStateDto } from "../../types";

export const DEFAULT_CALL_STATE: CallStateDto = {
  available: false,
  unavailable_reason: null,
  phase: "idle",
  active: null,
};
