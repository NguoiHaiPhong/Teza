import { Suspense } from "react";
import { bridge } from "../../bridge";
import { TtsSpeakingPill } from "../../components/TtsSpeakingPill";
import { PasscodeLockScreen } from "../../components/PasscodeLockScreen";
import { DEFAULT_PASSCODE_CONFIG, verifyPasscode } from "../../utils/passcode";
import { FeatureGuideModal, GuidedTourOverlay } from "../shell/lazyWindows";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "./useLockState";
import type { TourStateModel } from "../guide/useTourState";
import type { SignInModel } from "../session/useSignIn";
import type { ResetSessionModel } from "../session/useResetSession";
import type { PasscodeActionsModel } from "./usePasscodeActions";
import type { GuidedTourModel } from "../guide/useGuidedTour";
import type { GuideActionsModel } from "../guide/useGuideActions";
import type { LockedCallBannerModel } from "../calls/useLockedCallBanner";

interface Inputs {
  account: Pick<AccountModel, "authed" | "setAuthed" | "myProfile">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel,
    | "passcodeCfg" | "setIsLocked" | "passcodeUnlockedSessionRef" | "lastActivityAtRef"
    | "effectiveLocked"
  >;
  tourState: Pick<TourStateModel,
    | "featureGuideOpen" | "setFeatureGuideOpen" | "activeTour" | "completedTourScenes"
  >;
  signIn: SignInModel;
  resetSession: ResetSessionModel;
  passcodeActions: Pick<PasscodeActionsModel, "handleUpdatePasscode">;
  guidedTour: Pick<GuidedTourModel,
    | "handleCloseGuidedTour" | "handleCompleteTourScene" | "handleChangeGuidedTour"
    | "handleStartTourScene" | "handleSpotlightFeatureGuide"
  >;
  guideActions: Pick<GuideActionsModel, "handleFeatureGuideAction">;
  lockedCallBanner: LockedCallBannerModel;
}

export function LockAndGuide({
  account: { authed, setAuthed, myProfile },
  feedback: { showError },
  lockState: {
    passcodeCfg, setIsLocked, passcodeUnlockedSessionRef, lastActivityAtRef, effectiveLocked,
  },
  tourState: { featureGuideOpen, setFeatureGuideOpen, activeTour, completedTourScenes },
  signIn: { refreshQr },
  resetSession: { resetSessionUi },
  passcodeActions: { handleUpdatePasscode },
  guidedTour: {
    handleCloseGuidedTour, handleCompleteTourScene, handleChangeGuidedTour, handleStartTourScene,
    handleSpotlightFeatureGuide,
  },
  guideActions: { handleFeatureGuideAction },
  lockedCallBanner: { passcodeActiveCallBanner },
}: Inputs) {
  return (
    <>
      {featureGuideOpen && authed && !effectiveLocked && (
        <Suspense fallback={null}>
          <FeatureGuideModal
            open={featureGuideOpen}
            completedScenes={completedTourScenes}
            onClose={() => setFeatureGuideOpen(false)}
            onStartTourScene={handleStartTourScene}
            onSpotlightAnchor={handleSpotlightFeatureGuide}
            onRunAction={handleFeatureGuideAction}
          />
        </Suspense>
      )}

      {activeTour && authed && !effectiveLocked && (
        <Suspense fallback={null}>
          <GuidedTourOverlay
            tour={activeTour}
            completedScenes={completedTourScenes}
            onChangeTour={handleChangeGuidedTour}
            onCompleteScene={handleCompleteTourScene}
            onClose={handleCloseGuidedTour}
          />
        </Suspense>
      )}

      <TtsSpeakingPill />

      <PasscodeLockScreen
        open={effectiveLocked}
        myName={myProfile?.display_name}
        activeCallBanner={passcodeActiveCallBanner}
        onLockoutChange={handleUpdatePasscode}
        onUnlock={async (pin) => {
          const ok = await verifyPasscode(pin, passcodeCfg);
          if (ok) {
            passcodeUnlockedSessionRef.current = true;
            lastActivityAtRef.current = Date.now();
            setIsLocked(false);
          }
          return ok;
        }}
        onLogout={() => {
          void bridge
            .logout()
            .then(() => {
              handleUpdatePasscode(DEFAULT_PASSCODE_CONFIG);
              setAuthed(false);
              resetSessionUi();
              void refreshQr();
            })
            .catch(showError);
        }}
      />
    </>
  );
}
