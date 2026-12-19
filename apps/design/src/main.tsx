// The designs app's entry: its frame (shell.tsx) on the page.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./shell";

import "./styles.css";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
