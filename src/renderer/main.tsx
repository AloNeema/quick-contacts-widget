import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "@fontsource-variable/inter/opsz.css";
import "./styles.css";

// Files dropped anywhere but a drop zone do nothing (drop zones handle their own drops first).
for (const type of ["dragover", "drop"] as const) window.addEventListener(type, (e) => e.preventDefault());

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
