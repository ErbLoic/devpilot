import { invoke } from "@tauri-apps/api/core";
import type { ErrorReport } from "./types";

/** Erreur métier remontée par le moteur, avec piste de résolution. */
export class ApiError extends Error {
  hint?: string | null;
  details?: string | null;
  code: number;
  constructor(r: ErrorReport) {
    super(r.message);
    this.hint = r.hint;
    this.details = r.details;
    this.code = r.exit_code;
  }
  get needsConfirmation() {
    return this.code === 7 && this.message.startsWith("confirmation requise");
  }
}

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!inTauri) {
    throw new ApiError({ message: "DevPilot doit être lancé via l'application de bureau (Tauri).", exit_code: 1 });
  }
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    if (e && typeof e === "object" && "message" in e) throw new ApiError(e as ErrorReport);
    throw new ApiError({ message: String(e), exit_code: 1 });
  }
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.hint ? `${e.message} — ${e.hint}` : e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}
