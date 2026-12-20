import { PortabilityExportSection } from "./PortabilityExportSection";
import { PortabilityImportSection } from "./PortabilityImportSection";

export function PortabilityPanel() {
  return (
    <div className="space-y-5">
      <PortabilityImportSection />
      <PortabilityExportSection />
    </div>
  );
}
