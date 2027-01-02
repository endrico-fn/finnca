import { ArrowRight, Download, ShieldCheck } from "lucide-react";
import {
  AlertBanner,
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui";
import { useSessionStore } from "@/stores/sessionStore";
import { useUpdaterStore } from "@/stores/updaterStore";

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatReleaseDate(raw?: string): string | null {
  if (!raw) {
    return null;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return raw;
  }
  return parsed.toISOString().slice(0, 10);
}

export function UpdateDialog() {
  const currentVersion = useUpdaterStore((state) => state.currentVersion);
  const status = useUpdaterStore((state) => state.status);
  const availableUpdate = useUpdaterStore((state) => state.availableUpdate);
  const downloadedBytes = useUpdaterStore((state) => state.downloadedBytes);
  const totalBytes = useUpdaterStore((state) => state.totalBytes);
  const error = useUpdaterStore((state) => state.error);
  const dialogOpen = useUpdaterStore((state) => state.dialogOpen);
  const setDialogOpen = useUpdaterStore((state) => state.setDialogOpen);
  const downloadAndInstallUpdate = useUpdaterStore((state) => state.downloadAndInstallUpdate);
  const sessionStatus = useSessionStore((state) => state.status);

  const isBusy = status === "downloading" || status === "installing";
  const progressPct =
    totalBytes && totalBytes > 0
      ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
      : null;
  const formattedDate = formatReleaseDate(availableUpdate?.date);
  const canInstall =
    Boolean(availableUpdate) && (status === "available" || status === "error") && !isBusy;

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isBusy) {
      return;
    }
    setDialogOpen(nextOpen);
  };

  return (
    <Dialog open={dialogOpen} onOpenChange={handleOpenChange}>
      <DialogContent size="md" showCloseButton={!isBusy}>
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle>Software Update</DialogTitle>
            {availableUpdate && (
              <Badge tone="accent" mono size="xs" className="inline-flex items-center gap-1">
                <span>v{currentVersion}</span>
                <ArrowRight aria-hidden="true" className="h-2.5 w-2.5" />
                <span>v{availableUpdate.version}</span>
              </Badge>
            )}
          </div>
          <DialogDescription>
            Signed releases via GitHub · Verified with Ed25519 signature before installation.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-4">
          {error && (
            <AlertBanner tone="negative" className="px-3 py-2">
              {error}
            </AlertBanner>
          )}

          {availableUpdate ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 rounded-xs border border-hairline bg-canvas px-3 py-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink">
                  <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
                  <span>Finnca v{availableUpdate.version}</span>
                </span>
                {formattedDate && (
                  <span className="font-mono text-caption text-ink-muted tabular-nums">
                    {formattedDate}
                  </span>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                  Release Notes
                </div>
                <pre className="max-h-52 overflow-y-auto whitespace-pre-wrap rounded-xs border border-hairline bg-canvas p-3 font-mono text-label leading-relaxed text-ink-secondary">
                  {availableUpdate.body?.trim() ||
                    "Maintenance release and stability improvements."}
                </pre>
              </div>
            </div>
          ) : (
            <p className="text-xs text-ink-muted">
              No pending update selected. Check for updates from Settings or the Command Palette.
            </p>
          )}

          {isBusy && (
            <div className="space-y-1.5 rounded-xs border border-accent-border bg-accent-subtle px-3 py-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-label text-ink">
                <span>
                  {status === "installing"
                    ? "Verifying signature & restarting..."
                    : "Downloading signed package..."}
                </span>
                <span className="tabular-nums text-accent">
                  {progressPct !== null ? `${progressPct}%` : formatMegabytes(downloadedBytes)}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-xs bg-canvas">
                <div
                  className="h-full bg-accent transition-[width] duration-fast ease-move"
                  style={{ width: progressPct !== null ? `${progressPct}%` : "100%" }}
                />
              </div>
              {totalBytes !== null && totalBytes > 0 && (
                <div className="font-mono text-caption text-ink-muted tabular-nums">
                  {formatMegabytes(downloadedBytes)} / {formatMegabytes(totalBytes)}
                </div>
              )}
            </div>
          )}

          {sessionStatus === "unlocked" && availableUpdate && !isBusy && (
            <p className="font-mono text-caption text-ink-muted">
              Your active encrypted vault will be checkpointed and locked automatically before
              restarting.
            </p>
          )}
        </DialogBody>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isBusy}
            onClick={() => handleOpenChange(false)}
          >
            Later
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            leftIcon={<Download className="h-3.5 w-3.5" />}
            disabled={!canInstall}
            loading={isBusy}
            onClick={() => void downloadAndInstallUpdate()}
          >
            {status === "installing"
              ? "Restarting..."
              : status === "downloading"
                ? "Downloading..."
                : "Download & Restart"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
