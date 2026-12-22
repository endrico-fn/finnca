import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { AccountPathDisplay, AlertBanner, Badge, InspectorDrawer, Status } from "@/components/ui";
import { type AccountListItem, commands } from "@/lib/bindings";
import { formatDisplayDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { AccountPropertiesSection } from "./AccountPropertiesSection";
import { getAccountTypeMeta } from "./accountMeta";
import { accountDetailQueryKey } from "./queryKeys";

export interface AccountInspectorDrawerProps {
  accountId: string | null;
  initialAccount?: AccountListItem | null;
  baseCurrency: string;
  onClose: () => void;
  onDeleted?: () => void;
}

export function AccountInspectorDrawer({
  accountId,
  initialAccount = null,
  baseCurrency,
  onClose,
  onDeleted,
}: AccountInspectorDrawerProps) {
  const session = useSessionStore((state) => state.session);
  const dateFormat = useUiStore((state) => state.dateFormat);

  const detailQuery = useQuery({
    queryKey: accountDetailQueryKey(session?.vaultId, accountId ?? ""),
    enabled: Boolean(accountId) && !initialAccount,
    queryFn: async () => {
      if (!accountId) {
        throw new Error("Missing account identifier.");
      }
      const result = await commands.getAccountDetail(accountId, 1);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const liveAccount = initialAccount ?? detailQuery.data?.account ?? null;
  const lastSnapshotRef = useRef<AccountListItem | null>(null);

  useEffect(() => {
    if (accountId && liveAccount) {
      lastSnapshotRef.current = liveAccount;
    } else if (accountId && !liveAccount && lastSnapshotRef.current?.id !== accountId) {
      lastSnapshotRef.current = null;
    }
  }, [accountId, liveAccount]);

  const account = accountId ? liveAccount : lastSnapshotRef.current;
  const typeMeta = account ? getAccountTypeMeta(account.accountType) : null;

  const subtitleParts: string[] = [];
  if (account) {
    if (account.childCount > 0) {
      subtitleParts.push(
        `${account.childCount} ${account.childCount === 1 ? "subaccount" : "subaccounts"}`,
      );
    }
    subtitleParts.push(
      `${account.postingCount} ${account.postingCount === 1 ? "posting" : "postings"}`,
    );
    subtitleParts.push(`Last activity ${formatDisplayDate(account.lastActivityDate, dateFormat)}`);
  }

  return (
    <InspectorDrawer
      variant="floating"
      open={Boolean(accountId)}
      onClose={onClose}
      title={account ? `Edit · ${account.path}` : "Edit Account"}
      subtitle={account ? subtitleParts.join(" · ") : "Loading account..."}
      badge={
        typeMeta ? (
          <Badge tone={typeMeta.badgeTone} size="xs">
            {typeMeta.label}
          </Badge>
        ) : undefined
      }
    >
      {detailQuery.isError && (
        <AlertBanner
          tone="negative"
          onRetry={() => void detailQuery.refetch()}
          className="mb-4 px-3 py-2"
        >
          {detailQuery.error instanceof Error
            ? detailQuery.error.message
            : "Failed to load account detail."}
        </AlertBanner>
      )}

      {!account ? (
        <div className="py-6 text-center text-xs text-ink-muted">Loading account...</div>
      ) : (
        <div className="space-y-4">
          <section className="space-y-2 border-b border-hairline pb-3.5">
            <AccountPathDisplay path={account.path} showRootBadge />
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge
                tone={
                  account.currencyCode ? "neutral" : account.isPlaceholder ? "neutral" : "accent"
                }
                mono
                size="xs"
              >
                {account.currencyCode ?? (account.isPlaceholder ? "GROUP" : "MULTI")}
              </Badge>
              <Status
                tone={account.isArchived ? "neutral" : "positive"}
                label={account.isArchived ? "Archived" : "Active"}
              />
              {account.isPlaceholder && (
                <Badge tone="neutral" mono size="xs">
                  PLACEHOLDER
                </Badge>
              )}
              {account.isSystem && (
                <Badge tone="info" mono size="xs">
                  FX SYSTEM
                </Badge>
              )}
            </div>
          </section>

          <AccountPropertiesSection
            key={account.id}
            account={account}
            baseCurrency={baseCurrency}
            onCloseDrawer={onClose}
            onDeleted={onDeleted}
          />
        </div>
      )}
    </InspectorDrawer>
  );
}
