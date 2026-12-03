import { useState } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { Button, Dialog, Input } from "@/components/ui";
import { ApiError, errorMessage } from "./api";

interface ConfirmRequest {
  title: string;
  message: string;
  danger?: boolean;
  /** Confirmation renforcée : texte à retaper à l'identique. */
  typed?: string;
  resolve: (ok: boolean) => void;
}

const useConfirmStore = create<{ req: ConfirmRequest | null; set: (r: ConfirmRequest | null) => void }>((set) => ({ req: null, set: (req) => set({ req }) }));

/** Demande une confirmation explicite à l'utilisateur. */
export function confirmAction(opts: Omit<ConfirmRequest, "resolve">): Promise<boolean> {
  return new Promise((resolve) => useConfirmStore.getState().set({ ...opts, resolve }));
}

export function ConfirmHost() {
  const { req, set } = useConfirmStore();
  const [typed, setTyped] = useState("");
  if (!req) return null;
  const close = (ok: boolean) => {
    req.resolve(ok);
    set(null);
    setTyped("");
  };
  const blocked = req.typed != null && typed !== req.typed;
  return (
    <Dialog
      open
      onClose={() => close(false)}
      title={req.title}
      footer={
        <>
          <Button variant="secondary" onClick={() => close(false)}>
            Annuler
          </Button>
          <Button variant={req.danger ? "danger" : "default"} disabled={blocked} onClick={() => close(true)} autoFocus={!req.typed}>
            Confirmer
          </Button>
        </>
      }
    >
      <p className="whitespace-pre-wrap text-[13px]">{req.message}</p>
      {req.typed != null && (
        <div className="mt-3">
          <p className="mb-1 text-[12px] text-muted-foreground">
            Retapez <span className="font-mono text-foreground">{req.typed}</span> pour confirmer :
          </p>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
        </div>
      )}
    </Dialog>
  );
}

/**
 * Exécute une action. Si le moteur exige une confirmation, la demande puis
 * relance l'action avec `confirmed = true`. Affiche un toast de résultat.
 */
export async function runAction<T>(fn: (confirmed: boolean) => Promise<T>, opts: { success?: string | ((r: T) => string); title?: string; danger?: boolean } = {}): Promise<T | undefined> {
  try {
    const r = await fn(false);
    if (opts.success) toast.success(typeof opts.success === "function" ? opts.success(r) : opts.success);
    return r;
  } catch (e) {
    if (e instanceof ApiError && e.needsConfirmation) {
      const what = e.message.replace(/^confirmation requise : /, "");
      const ok = await confirmAction({ title: opts.title ?? "Confirmation requise", message: `Voulez-vous vraiment ${what} ?`, danger: opts.danger ?? true });
      if (!ok) return undefined;
      try {
        const r = await fn(true);
        if (opts.success) toast.success(typeof opts.success === "function" ? opts.success(r) : opts.success);
        return r;
      } catch (e2) {
        toast.error(errorMessage(e2));
        return undefined;
      }
    }
    toast.error(errorMessage(e));
    return undefined;
  }
}
