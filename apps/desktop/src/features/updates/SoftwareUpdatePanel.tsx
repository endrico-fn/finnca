import { ArrowUpCircle, RefreshCw, ShieldCheck } from "lucide-react";
import {
  AlertBanner,
  Badge,
  Button,
  Panel,
  PanelBody,
  PanelHeader,
  ToggleSwitch,
} from "@/components/ui";
import { SettingRow } from "@/features/workspace/SettingsPrimitives";
import { useUpdaterStore } from "@/stores/updaterStore";

function formatLastChecked(timestamp: number | null): string {
  if (timestamp === null) {
    return "Not checked yet";
  }
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) {
    return "Recently";
  }
  return `${parsed.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function SoftwareUpdatePanel() {
  const currentVersion = useUpdaterStore((state) => state.currentVersion);
  const status = useUpdaterStore((state) => state.status);
  const availableUpdate = useUpdaterStore((state) => state.availableUpdate);
  const error = useUpdaterStore((state) => state.error);
  const lastCheckedAt = useUpdaterStore((state) => state.lastCheckedAt);
  const autoCheckEnabled = useUpdaterStore((state) => state.autoCheckEnabled);
  const setAutoCheckEnabled = useUpdaterStore((state) => state.setAutoCheckEnabled);
  const setDialogOpen = useUpdaterStore((state) => state.setDialogOpen);
  const checkForUpdates = useUpdaterStore((state) => state.checkForUpdates);

  const isChecking = status === "checking";
  const isBusy = status === "downloading" || status === "installing";

  return (
    <Panel>
      <PanelHeader
        title="Software Updates"
        description="Signed releases via GitHub · Verified locally with Ed25519 signature."
        actions={
          <Badge tone="accent" mono size="xs" className="inline-flex items-center gap-1">
            <ShieldCheck aria-hidden="true" className="h-3 w-3" />
            <span>v{currentVersion}</span>
          </Badge>
        }
      />
      <PanelBody className="divide-y divide-hairline">
        <SettingRow
          label="Installed Version"
          description={`Last checked: ${formatLastChecked(lastCheckedAt)}`}
        >
          <div className="flex items-center justify-end gap-2">
            {status === "up-to-date" && (
              <Badge tone="positive" mono size="xs">
                Up to date
              </Badge>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={isChecking}
              disabled={isBusy}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
              onClick={() => void checkForUpdates({ silent: false })}
            >
              Check for Updates
            </Button>
          </div>
        </SettingRow>

        <SettingRow
          htmlFor="settings-auto-check-updates"
          label="Auto-Check on Startup"
          description="Check silently for signed GitHub releases on launch. Zero vault or ledger data is ever sent."
        >
          <ToggleSwitch
            id="settings-auto-check-updates"
            label="Auto-Check on Startup"
            checked={autoCheckEnabled}
            onChange={setAutoCheckEnabled}
          />
        </SettingRow>

        {availableUpdate && (
          <div className="pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xs border border-accent-border bg-accent-subtle px-3 py-2.5">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-medium text-ink">
                  <ArrowUpCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-accent" />
                  <span>Update available: Finnca v{availableUpdate.version}</span>
                </div>
                <p className="mt-0.5 text-label text-ink-secondary">
                  Review release notes and install with automatic signature verification.
                </p>
              </div>
              <Button type="button" variant="primary" size="sm" onClick={() => setDialogOpen(true)}>
                View &amp; Install Update
              </Button>
            </div>
          </div>
        )}

        {status === "error" && error && (
          <div className="pt-3.5">
            <AlertBanner tone="negative" className="px-3 py-2">
              {error}
            </AlertBanner>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}
