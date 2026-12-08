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

/** Vrai quand l'interface tourne dans l'application de bureau (runtime Tauri présent). */
export const tauriRuntime = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * Mode démo : uniquement en développement (`npm run dev`), dans un navigateur, avec `?demo` dans l'URL.
 * Les appels sont servis par des données fictives (`lib/demo.ts`) pour travailler l'interface sans le moteur.
 * La condition `import.meta.env.DEV` est fausse au build : ce code n'est pas embarqué en production.
 */
export const demoMode = !tauriRuntime && import.meta.env.DEV && typeof location !== "undefined" && new URLSearchParams(location.search).has("demo");

/** Les données sont disponibles (application de bureau ou mode démo). */
export const inTauri = tauriRuntime || demoMode;

export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (import.meta.env.DEV && demoMode) {
    const { demoCall } = await import("./demo");
    return demoCall<T>(cmd, args);
  }
  if (!tauriRuntime) {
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
