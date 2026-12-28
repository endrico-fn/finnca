import type { FinncaError } from "@/lib/bindings";
import { formatFinncaError } from "@/lib/format";

export type IpcResult<T> = { status: "ok"; data: T } | { status: "error"; error: FinncaError };

export class FinncaIpcError extends Error {
  readonly code: FinncaError["code"];
  readonly raw: FinncaError;

  constructor(error: FinncaError) {
    super(formatFinncaError(error));
    this.name = "FinncaIpcError";
    this.code = error.code;
    this.raw = error;
  }
}

export function expectOk<T>(result: IpcResult<T>): T {
  if (result.status === "error") {
    throw new FinncaIpcError(result.error);
  }
  return result.data;
}
