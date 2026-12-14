import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { NotifyToastWindow } from "./components/NotifyToastWindow";
import { I18nProvider } from "./i18n";
import { EmojiStyleProvider } from "./utils/emojiStyleContext";
import { parsePopoutWindowParams } from "./utils/popoutWindow";
import "./styles.css";

const search = typeof window !== "undefined" ? window.location.search : "";
const isNotifyView = new URLSearchParams(search).get("view") === "notify";
const popoutParams = isNotifyView ? null : parsePopoutWindowParams(search);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <I18nProvider>
      <EmojiStyleProvider>
        {isNotifyView ? (
          <NotifyToastWindow />
        ) : (
          <App
            popoutThreadId={popoutParams?.threadId ?? null}
            popoutTitleHint={popoutParams?.titleHint ?? ""}
          />
        )}
      </EmojiStyleProvider>
    </I18nProvider>
  </React.StrictMode>,
);
