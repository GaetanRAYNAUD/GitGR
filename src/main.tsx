import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./i18n";
import "./styles.css";
import { installEscapeGuard } from "./lib/escapeGuard";

// Échap qui ferme une fenêtre ou un menu ne fait pas sortir du plein écran (macOS).
installEscapeGuard();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
