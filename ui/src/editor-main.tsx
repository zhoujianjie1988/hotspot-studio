import React from "react";
import { createRoot } from "react-dom/client";
import { ReportEditorApp } from "./ReportEditorApp";
import { ErrorBoundary } from "./ErrorBoundary";
import "./index.css";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <ErrorBoundary scopeLabel="热点报告审阅">
        <ReportEditorApp />
      </ErrorBoundary>
    </React.StrictMode>
  );
}
