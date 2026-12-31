import { useCallback, useEffect, useRef } from "react";
import { bridge } from "../../bridge";
import type { UserProfileDto } from "../../types";
import type { AccountModel } from "../session/useAccount";

interface Inputs {
  account: Pick<AccountModel, "authed" | "myProfile" | "setMyProfile">;
}

export function useOwnProfile({
  account: { authed, myProfile, setMyProfile },
}: Inputs) {
  const handleSelfProfileUpdated = useCallback((updated: UserProfileDto) => {
    if (!updated) return;
    setMyProfile((prev) => {
      if (!prev) {
        return {
          uid: updated.uid,
          display_name: updated.display_name || updated.account_name || updated.uid,
          avatar: updated.avatar || "",
        };
      }
      if (!updated.is_self && prev.uid !== updated.uid) return prev;
      const nextName =
        updated.display_name && updated.display_name.trim() !== prev.uid
          ? updated.display_name
          : prev.display_name;
      const nextAvatar = updated.avatar || prev.avatar;
      if (nextName === prev.display_name && nextAvatar === prev.avatar) return prev;
      return {
        ...prev,
        display_name: nextName,
        avatar: nextAvatar,
      };
    });
  }, []);

  const selfProfileBackfillUidRef = useRef<string | null>(null);
  useEffect(() => {
    if (!authed) {
      selfProfileBackfillUidRef.current = null;
      return;
    }
    const uid = myProfile?.uid?.trim() || "";
    if (!uid) return;
    const hasName = Boolean(myProfile?.display_name?.trim());
    const hasAvatar = Boolean(myProfile?.avatar?.trim());
    if (hasName && hasAvatar) return;
    if (selfProfileBackfillUidRef.current === uid) return;
    selfProfileBackfillUidRef.current = uid;
    let cancelled = false;
    void bridge
      .getUserProfile(uid)
      .then((res) => {
        if (!cancelled && res) {
          handleSelfProfileUpdated({ ...res, is_self: true });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [authed, myProfile?.uid, myProfile?.display_name, myProfile?.avatar, handleSelfProfileUpdated]);

  return {
    handleSelfProfileUpdated,
  };
}

export type OwnProfileModel = ReturnType<typeof useOwnProfile>;
