import "@vitejs/plugin-react/preamble";
import "../../../../../internal/modules/investment/chart/identity.js";
import { createRoot } from "react-dom/client";
import { InvestmentPreview } from "./InvestmentPreview";
import "../../../styles.css";
import "./preview.css";

const root = document.getElementById("investment-preview");
if (root) {
  const view = createRoot(root);
  view.render(<InvestmentPreview />);
  window.addEventListener("pagehide", () => view.unmount(), { once: true });
  window.addEventListener("pageshow", event => {
    if (event.persisted) location.reload();
  });
}
