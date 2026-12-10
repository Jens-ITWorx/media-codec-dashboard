import React from "react";
import ReactDOM from "react-dom/client";

import "@fontsource/ibm-plex-sans-condensed/latin-400.css";
import "@fontsource/ibm-plex-sans-condensed/latin-500.css";
import "@fontsource/ibm-plex-sans-condensed/latin-600.css";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "@fontsource/jetbrains-mono/latin-600.css";

import App from "./App";
import { AuthGate } from "./components/AuthGate";
import { applyWorkspacePreferences, readWorkspacePreferences } from "./lib/preferences";
import "./design/tokens.css";
import "./global.css";
import "./clarity.css";
// The resolved rules of the former legacy layers, in their place in the cascade: after the base, before the lazy screens.
import "./components/GenericPartsRegie.css";
import "./components/SharedPartsRegie.css";
import "./components/MediaDetailRegie.css";
import "./components/ProcessingPartsRegie.css";
import "./components/QualityPartsRegie.css";
import "./components/OverviewPartsRegie.css";
import "./components/StatisticsPartsRegie.css";
import "./components/CrossPartsRegie.css";

applyWorkspacePreferences(readWorkspacePreferences());

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AuthGate><App /></AuthGate>
  </React.StrictMode>,
);
