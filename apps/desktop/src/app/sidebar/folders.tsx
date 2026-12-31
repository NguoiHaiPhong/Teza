import {
  ArrowDownCircle, Bookmark, Briefcase, Flame, Folder, Heart, MessageSquare, MessagesSquare, Shield,
  Star, Tag, User, Users,
} from "lucide-react";
import { type TranslationKey } from "../../i18n";
import type { FolderFilter } from "../../types";

export const FOLDER_ICON_MAP: Record<string, typeof Folder> = {
  folder: Folder,
  briefcase: Briefcase,
  star: Star,
  heart: Heart,
  users: Users,
  user: User,
  tag: Tag,
  bookmark: Bookmark,
  flame: Flame,
  shield: Shield,
};

export function renderFolderIcon(iconId: string, className = "h-5 w-5") {
  const Icon = FOLDER_ICON_MAP[iconId] ?? Folder;
  return <Icon className={className} />;
}

export const FOLDERS: { id: FolderFilter; labelKey: TranslationKey; icon: typeof MessageSquare }[] = [
  { id: "priority", labelKey: "folderPriority", icon: Star },
  { id: "low_priority", labelKey: "folderLowPriority", icon: ArrowDownCircle },
  { id: "all", labelKey: "folderAll", icon: MessagesSquare },
  { id: "cloud", labelKey: "folderCloud", icon: Bookmark },
];
