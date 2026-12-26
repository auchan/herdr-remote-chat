import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { locale } from "./lib/i18n";
import { start } from "./lib/store";
import { applyTheme, savedTheme } from "./lib/theme";
import "./styles.css";

document.documentElement.lang = locale;
applyTheme(savedTheme());
void start();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (import.meta.env.PROD) navigator.serviceWorker?.register("/sw.js").catch(() => {});
