import { useCallback } from "react";
import type { MessageDto } from "../../types";
import { isMiniAppPermissionDeclared } from "../../utils/miniAppBridge";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { InboxModel } from "../conversation/useInbox";
import type { MiniSessionsModel } from "./useMiniSessions";
import type { AlertsModel } from "../notifications/useAlerts";
import type { LaunchMiniAppModel } from "./useLaunchMiniApp";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  inbox: Pick<InboxModel, "selectedIdRef" | "threadsRef">;
  miniSessions: Pick<MiniSessionsModel,
    | "miniAppSidePanelOpen" | "setForwardedToMiniApp" | "forwardedMiniAppSeqRef"
    | "activeMiniAppSessionRef" | "miniAppsRef" | "groupMiniAppOverviewRef"
  >;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  launchMiniApp: Pick<LaunchMiniAppModel, "openMiniAppWithPermissionCheck">;
}

export function useShareToMiniApp({
  environment: { tRef },
  inbox: { selectedIdRef, threadsRef },
  miniSessions: {
    miniAppSidePanelOpen, setForwardedToMiniApp, forwardedMiniAppSeqRef, activeMiniAppSessionRef,
    miniAppsRef, groupMiniAppOverviewRef,
  },
  alerts: { showSocialNotice },
  launchMiniApp: { openMiniAppWithPermissionCheck },
}: Inputs) {
  const handleForwardMessageToMiniApp = useCallback(
    (msg: MessageDto) => {
      const curSession = activeMiniAppSessionRef.current;
      const activeAcceptsForward = Boolean(
        miniAppSidePanelOpen &&
          curSession &&
          isMiniAppPermissionDeclared(curSession.manifest, "messages:selection"),
      );

      let targetAppId: string | null = activeAcceptsForward ? curSession?.app_id ?? null : null;
      let targetGroupId: string | null = activeAcceptsForward ? curSession?.group_id ?? null : null;
      if (!targetAppId) {
        const preferred =
          miniAppsRef.current.find(
            (a) =>
              a.enabled &&
              a.app_id === "vn.teza.thread-notes" &&
              isMiniAppPermissionDeclared(a.manifest, "messages:selection"),
          ) ??
          miniAppsRef.current.find(
            (a) =>
              a.enabled &&
              a.scope !== "group" &&
              isMiniAppPermissionDeclared(a.manifest, "messages:selection"),
          ) ??
          miniAppsRef.current.find(
            (a) => a.enabled && isMiniAppPermissionDeclared(a.manifest, "messages:selection"),
          );
        if (!preferred) {
          showSocialNotice(tRef.current("miniAppNoForwardTargetNotice"), "warn");
          return;
        }
        targetAppId = preferred.app_id;
        targetGroupId = null;
        void openMiniAppWithPermissionCheck({
          appId: preferred.app_id,
          mode: "side-panel",
          manifestHint: preferred.manifest,
          sha256Hint: preferred.sha256,
        });
      }

      const seq = ++forwardedMiniAppSeqRef.current;
      setForwardedToMiniApp({
        seq,
        targetAppId,
        targetGroupId,
        message: {
          msg_id: msg.msg_id,
          thread_id: msg.thread_id,
          sender_id: msg.sender_id,
          sender_name: msg.sender_name,
          text: msg.text,
          ts: msg.ts,
          msg_type: msg.msg_type,
          attachment_name: msg.attachment_name,
        },
      });
      showSocialNotice(tRef.current("miniAppMessageForwardedToast"), "info");
    },
    [miniAppSidePanelOpen, openMiniAppWithPermissionCheck, showSocialNotice],
  );

  const handlePinMessageToBulletinBoard = useCallback(
    (msg: MessageDto) => {
      const targetAppId = "vn.teza.bulletin-board";
      const curSession = activeMiniAppSessionRef.current;
      const normalizeGroupId = (raw?: string | null): string => {
        const s = (raw || "").trim();
        if (!s) return "";
        if (s.startsWith("group_")) return s.slice(6);
        if (/^g\d+$/i.test(s)) return s.slice(1);
        return s;
      };
      const targetThread =
        threadsRef.current.find((th) => th.id === msg.thread_id) ??
        (selectedIdRef.current
          ? threadsRef.current.find((th) => th.id === selectedIdRef.current)
          : null);
      const approvedGroupBinding =
        targetThread?.kind === "group"
          ? groupMiniAppOverviewRef.current?.bindings.find(
              (b) => b.app_id === targetAppId && b.status === "approved",
            )
          : undefined;
      const curGroupNorm = normalizeGroupId(curSession?.group_id);
      const msgThreadNorm = normalizeGroupId(msg.thread_id);
      const sameBulletinContext =
        targetThread?.kind === "group" && approvedGroupBinding
          ? Boolean(curGroupNorm && msgThreadNorm && curGroupNorm === msgThreadNorm)
          : !curGroupNorm ||
            (targetThread?.kind === "group" &&
              Boolean(msgThreadNorm) &&
              curGroupNorm === msgThreadNorm);
      const alreadyOpenBulletin = Boolean(
        miniAppSidePanelOpen &&
          curSession &&
          curSession.app_id === targetAppId &&
          sameBulletinContext,
      );

      let targetGroupId: string | null = alreadyOpenBulletin ? curSession?.group_id ?? null : null;
      if (!alreadyOpenBulletin) {
        const installed = miniAppsRef.current.find((a) => a.app_id === targetAppId);
        targetGroupId = approvedGroupBinding ? targetThread?.id ?? null : null;
        void openMiniAppWithPermissionCheck({
          appId: targetAppId,
          mode: "side-panel",
          groupId: targetGroupId,
          manifestHint: approvedGroupBinding?.manifest ?? installed?.manifest,
          sha256Hint: approvedGroupBinding?.sha256 ?? installed?.sha256,
        });
      }

      const seq = ++forwardedMiniAppSeqRef.current;
      setForwardedToMiniApp({
        seq,
        targetAppId,
        targetGroupId,
        message: {
          msg_id: msg.msg_id,
          thread_id: msg.thread_id,
          sender_id: msg.sender_id,
          sender_name: msg.sender_name,
          text: msg.text,
          ts: msg.ts,
          msg_type: "teza_bulletin_pin_personal",
          attachment_name: msg.attachment_name,
        },
      });
    },
    [miniAppSidePanelOpen, openMiniAppWithPermissionCheck],
  );

  return {
    handleForwardMessageToMiniApp, handlePinMessageToBulletinBoard,
  };
}

export type ShareToMiniAppModel = ReturnType<typeof useShareToMiniApp>;
