import { commands, type VaultSummary_Serialize } from "@/lib/bindings";
import { formatFinncaError } from "@/lib/format";

export function formatVaultModalError(error: Parameters<typeof formatFinncaError>[0]): string {
  if (error.code === "InvalidPassphrase") {
    return "Invalid master passphrase. Please check your entry and try again.";
  }
  return formatFinncaError(error);
}

export async function safelyRefreshVaultRegistry(): Promise<VaultSummary_Serialize[] | null> {
  try {
    const res = await commands.listVaults();
    if (res?.status === "ok") {
      return res.data;
    }
  } catch {
    return null;
  }
  return null;
}
