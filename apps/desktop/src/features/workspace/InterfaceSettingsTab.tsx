import type { FormEvent } from "react";
import { Panel, PanelBody, PanelHeader, ToggleSwitch } from "@/components/ui";
import { SoftwareUpdatePanel } from "@/features/updates";
import type { AnimationLevel, UiDensity, VaultSettings_Serialize } from "@/lib/bindings";
import { KeyboardShortcutsPanel } from "./KeyboardShortcutsPanel";
import { SegmentedRadioGroup, SettingRow, SettingsSaveBar } from "./SettingsPrimitives";

export interface InterfaceSettingsTabProps {
  draft: VaultSettings_Serialize | null;
  isDirty: boolean;
  isSaving: boolean;
  settingsError: string | null;
  dirtySummary?: string;
  updateDraft: <K extends keyof VaultSettings_Serialize>(
    key: K,
    value: VaultSettings_Serialize[K],
  ) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
}

export function InterfaceSettingsTab({
  draft,
  isDirty,
  isSaving,
  settingsError,
  dirtySummary,
  updateDraft,
  onSubmit,
}: InterfaceSettingsTabProps) {
  return (
    <div className="space-y-[var(--space-section-gap)]">
      {draft && (
        <form
          onSubmit={(event) => void onSubmit(event)}
          className="space-y-[var(--space-section-gap)]"
        >
          <Panel>
            <PanelHeader
              title="Interface Density, Privacy & Motion"
              description="Customize utilitarian spacing rhythm, default privacy masking, and motion level."
            />
            <PanelBody className="divide-y divide-hairline">
              <SettingRow
                htmlFor="settings-privacy-default"
                label="Privacy Mode on Unlock"
                description="Start every newly unlocked session with monetary figures masked."
              >
                <ToggleSwitch
                  id="settings-privacy-default"
                  label="Privacy Mode on Unlock"
                  checked={draft.privacyModeDefault}
                  onChange={(checked) => updateDraft("privacyModeDefault", checked)}
                  disabled={isSaving}
                />
              </SettingRow>

              <SettingRow
                label="Layout Density"
                description="Controls spacing rhythm across ledger tables, panels, and account rows."
              >
                <SegmentedRadioGroup<UiDensity>
                  ariaLabel="Layout Density"
                  value={draft.density}
                  onChange={(value) => updateDraft("density", value)}
                  disabled={isSaving}
                  options={[
                    { value: "Compact", label: "Compact", hint: "High data density" },
                    { value: "Comfortable", label: "Comfortable", hint: "Relaxed padding" },
                  ]}
                />
              </SettingRow>

              <SettingRow
                label="Animation Level"
                description="Select reduced motion to disable non-essential interface transitions."
              >
                <SegmentedRadioGroup<AnimationLevel>
                  ariaLabel="Animation Level"
                  value={draft.animationLevel}
                  onChange={(value) => updateDraft("animationLevel", value)}
                  disabled={isSaving}
                  options={[
                    { value: "Full", label: "Full", hint: "Snappy feedback" },
                    { value: "Reduced", label: "Reduced", hint: "Minimal motion" },
                  ]}
                />
              </SettingRow>
            </PanelBody>
          </Panel>

          <SettingsSaveBar
            isDirty={isDirty}
            isSaving={isSaving}
            error={settingsError}
            dirtySummary={dirtySummary}
          />
        </form>
      )}

      <SoftwareUpdatePanel />

      <KeyboardShortcutsPanel />
    </div>
  );
}
