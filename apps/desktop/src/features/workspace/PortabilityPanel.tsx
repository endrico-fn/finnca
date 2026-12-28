import { PortabilityExportSection } from "./PortabilityExportSection";
import { PortabilityImportSection } from "./PortabilityImportSection";

export function PortabilityPanel() {
  return (
    <div className="space-y-[var(--space-section-gap)]">
      <PortabilityImportSection />
      <PortabilityExportSection />
    </div>
  );
}
