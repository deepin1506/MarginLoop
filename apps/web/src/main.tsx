import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/loading";
import { SignInGate } from "./components/SignInGate";
import { applyTextSize } from "./components/TextSize";
import { ToastProvider } from "./components/toast";
import { setLang, currentLang, useLang } from "./i18n";
import "@fontsource-variable/anek-latin";
import "@fontsource-variable/anek-devanagari";
import "./styles.css";

/** Draws everything again when the language changes. Nothing is closed or lost by that. */
function Root() {
  useLang();
  return (
    <ErrorBoundary>
      <ToastProvider>
        <SignInGate>
          <App />
        </SignInGate>
      </ToastProvider>
    </ErrorBoundary>
  );
}

applyTextSize();
setLang(currentLang()); // tells the page which language it's in
createRoot(document.getElementById("root")!).render(<StrictMode><Root /></StrictMode>);
