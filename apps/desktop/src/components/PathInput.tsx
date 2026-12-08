import { FolderOpen } from "lucide-react";
import { toast } from "sonner";
import { Button, Input } from "@/components/ui";
import { errorMessage, tauriRuntime } from "@/lib/api";

/**
 * Champ de chemin avec bouton « Parcourir… » (sélecteur natif de Windows).
 * La saisie manuelle reste possible, par exemple pour un chemin Linux WSL.
 */
export function PathInput({
  value,
  onChange,
  onPicked,
  directory = true,
  filters,
  placeholder,
  autoFocus,
  title,
}: {
  value: string;
  onChange: (v: string) => void;
  /** Appelé après un choix dans le sélecteur (pas pendant la saisie). */
  onPicked?: (v: string) => void;
  directory?: boolean;
  filters?: { name: string; extensions: string[] }[];
  placeholder?: string;
  autoFocus?: boolean;
  title?: string;
}) {
  const browse = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ directory, multiple: false, filters, title, defaultPath: value.trim() || undefined });
      if (typeof picked === "string" && picked) {
        onChange(picked);
        onPicked?.(picked);
      }
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="flex gap-2">
      <Input className="flex-1" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} autoFocus={autoFocus} />
      <Button type="button" variant="secondary" disabled={!tauriRuntime} onClick={browse}>
        <FolderOpen /> Parcourir…
      </Button>
    </div>
  );
}
