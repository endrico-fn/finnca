import type { FinncaError } from "@/lib/bindings";
import { formatFinncaError } from "@/lib/format";

export type IpcResult<T> = { status: "ok"; data: T } | { status: "error"; error: FinncaError };

export function expectOk<T>(result: IpcResult<T>): T {
  if (result.status === "error") {
    throw new Error(formatFinncaError(result.error));
  }
  return result.data;
}
