import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { start } from "./lib/store";
import { applyLook } from "./lib/look";
import "./styles.css";

applyLook();
void start();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (import.meta.env.PROD) navigator.serviceWorker?.register("/sw.js").catch(() => {});
