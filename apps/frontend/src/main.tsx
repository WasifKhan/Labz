import React from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App.js";
import { AppearanceProvider } from "./lib/appearance";
import { initializeLiveSession } from "./lib/liveSession";
import "./styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("Missing #root mount point");

initializeLiveSession();

createRoot(container).render(
  <React.StrictMode>
    <AppearanceProvider>
      <App />
    </AppearanceProvider>
  </React.StrictMode>,
);
