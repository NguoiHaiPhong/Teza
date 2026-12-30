import type { MemeSource } from "../../components/MemeStudioModal";
import { type MemeDestination, type MemeSelection } from "../../utils/memeDraft";

export type MemeStudioSession = {
  target: MemeDestination;
  selection: MemeSelection;
  source: MemeSource;
  destination: string;
};
