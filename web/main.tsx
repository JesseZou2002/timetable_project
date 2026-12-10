import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { I18nProvider } from "./I18nContext.js";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<I18nProvider><App /></I18nProvider>);
