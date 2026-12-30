import { lazy } from "react";

export const ActiveCallBar = lazy(() =>
  import("../../components/ActiveCallBar").then((m) => ({ default: m.ActiveCallBar })),
);

export const AddGroupMembersModal = lazy(() =>
  import("../../components/AddGroupMembersModal").then((m) => ({ default: m.AddGroupMembersModal })),
);

export const AiChatPanel = lazy(() => import("../../components/AiChatPanel"));

export const CreateGroupModal = lazy(() =>
  import("../../components/CreateGroupModal").then((m) => ({ default: m.CreateGroupModal })),
);

export const CreatePollModal = lazy(() =>
  import("../../components/CreatePollModal").then((m) => ({ default: m.CreatePollModal })),
);

export const JoinGroupByLinkModal = lazy(() =>
  import("../../components/JoinGroupByLinkModal").then((m) => ({ default: m.JoinGroupByLinkModal })),
);

export const CreateReminderModal = lazy(() =>
  import("../../components/CreateReminderModal").then((m) => ({ default: m.CreateReminderModal })),
);

export const SendContactCardModal = lazy(() =>
  import("../../components/SendContactCardModal").then((m) => ({
    default: m.SendContactCardModal,
  })),
);

export const SendBankAccountModal = lazy(() =>
  import("../../components/SendBankAccountModal").then((m) => ({
    default: m.SendBankAccountModal,
  })),
);

export const LanShareModal = lazy(() =>
  import("../../components/LanShareModal").then((m) => ({
    default: m.LanShareModal,
  })),
);

export const QuickVietQrModal = lazy(() =>
  import("../../components/QuickVietQrModal").then((m) => ({
    default: m.QuickVietQrModal,
  })),
);

export const DownloadOverlay = lazy(() =>
  import("../../components/DownloadOverlay").then((m) => ({ default: m.DownloadOverlay })),
);

export const FindUserModal = lazy(() =>
  import("../../components/FindUserModal").then((m) => ({ default: m.FindUserModal })),
);

export const FolderEditorModal = lazy(() =>
  import("../../components/FolderEditorModal").then((m) => ({ default: m.FolderEditorModal })),
);

export const ForwardModal = lazy(() =>
  import("../../components/ForwardModal").then((m) => ({ default: m.ForwardModal })),
);

export const FriendRequestsModal = lazy(() => import("../../components/FriendRequestsModal"));

export const ContactsView = lazy(() => import("../../components/ContactsView"));

export const IncomingCallModal = lazy(() =>
  import("../../components/IncomingCallModal").then((m) => ({ default: m.IncomingCallModal })),
);

export const MediaLightbox = lazy(() =>
  import("../../components/MediaLightbox").then((m) => ({ default: m.MediaLightbox })),
);

export const MediaHubModal = lazy(() => import("../../components/MediaHubModal"));

export const PhoneSyncModal = lazy(() => import("../../components/PhoneSyncModal"));

export const MediaVideoPip = lazy(() =>
  import("../../components/MediaVideoPip").then((m) => ({ default: m.MediaVideoPip })),
);

export const NavDrawer = lazy(() =>
  import("../../components/NavDrawer").then((m) => ({ default: m.NavDrawer })),
);

export const QuickMessagesModal = lazy(() =>
  import("../../components/QuickMessagesModal").then((m) => ({ default: m.QuickMessagesModal })),
);

export const QuickSearchModal = lazy(() =>
  import("../../components/QuickSearchModal").then((m) => ({ default: m.QuickSearchModal })),
);

export const ReplyThreadPanel = lazy(() =>
  import("../../components/ReplyThreadPanel").then((m) => ({ default: m.ReplyThreadPanel })),
);

export const ScheduledMessagesModal = lazy(() => import("../../components/ScheduledMessagesModal"));

export const ScreenshotEditorModal = lazy(() =>
  import("../../components/ScreenshotEditorModal").then((m) => ({ default: m.ScreenshotEditorModal })),
);

export const SettingsModal = lazy(() =>
  import("../../features/settings").then((m) => ({ default: m.SettingsModal })),
);

export const StickerStoreModal = lazy(() =>
  import("../../components/StickerStoreModal").then((m) => ({ default: m.StickerStoreModal })),
);

export const LocalHistoryBackupModal = lazy(() =>
  import("../../components/LocalHistoryBackupModal").then((m) => ({
    default: m.LocalHistoryBackupModal,
  })),
);

export const TranslateSettingsModal = lazy(() =>
  import("../../components/TranslateSettingsModal").then((m) => ({
    default: m.TranslateSettingsModal,
  })),
);

export const AiTranslateSetupModal = lazy(() =>
  import("../../components/AiTranslateSetupModal").then((m) => ({
    default: m.AiTranslateSetupModal,
  })),
);

export const MemeStudioModal = lazy(() =>
  import("../../components/MemeStudioModal").then((m) => ({ default: m.MemeStudioModal })),
);

export const AiComposeModal = lazy(() =>
  import("../../components/AiComposeModal").then((m) => ({
    default: m.AiComposeModal,
  })),
);

export const UpdateModal = lazy(() =>
  import("../../components/UpdateModal").then((m) => ({ default: m.UpdateModal })),
);

export const WhatsNewModal = lazy(() =>
  import("../../components/WhatsNewModal").then((m) => ({ default: m.WhatsNewModal })),
);

export const FeatureGuideModal = lazy(() =>
  import("../../components/FeatureGuideModal").then((m) => ({ default: m.FeatureGuideModal })),
);

export const GuidedTourOverlay = lazy(() =>
  import("../../components/GuidedTourOverlay").then((m) => ({ default: m.GuidedTourOverlay })),
);

export const UserProfileModal = lazy(() =>
  import("../../components/UserProfileModal").then((m) => ({ default: m.UserProfileModal })),
);

export const VideoCallOverlay = lazy(() =>
  import("../../components/VideoCallOverlay").then((m) => ({ default: m.VideoCallOverlay })),
);

export const CallCaptionsOverlay = lazy(() =>
  import("../../components/CallCaptionsOverlay").then((m) => ({ default: m.CallCaptionsOverlay })),
);

export const MiniAppSidePanel = lazy(() =>
  import("../../components/MiniAppSidePanel").then((m) => ({ default: m.MiniAppSidePanel })),
);

export const MiniAppPermissionModal = lazy(() =>
  import("../../components/MiniAppPermissionModal").then((m) => ({
    default: m.MiniAppPermissionModal,
  })),
);

export const MiniAppPostSummaryModal = lazy(() =>
  import("../../components/MiniAppPermissionModal").then((m) => ({
    default: m.MiniAppPostSummaryModal,
  })),
);

export const MiniAppQuickBuilderModal = lazy(() =>
  import("../../components/MiniAppQuickBuilderModal").then((m) => ({
    default: m.MiniAppQuickBuilderModal,
  })),
);

export const WebAppHub = lazy(() =>
  import("../../components/WebAppHub").then((m) => ({ default: m.WebAppHub })),
);

export const WebAppWorkspace = lazy(() =>
  import("../../components/WebAppWorkspace").then((m) => ({ default: m.WebAppWorkspace })),
);
