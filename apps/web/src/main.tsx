import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/loading";
import { SignInGate } from "./components/SignInGate";
import { ToastProvider } from "./components/toast";
import "@fontsource-variable/anek-latin";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <ToastProvider>
        <SignInGate>
          <App />
        </SignInGate>
      </ToastProvider>
    </ErrorBoundary>
  </StrictMode>,
);
