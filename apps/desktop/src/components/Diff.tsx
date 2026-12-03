import { useState } from "react";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";

interface Row {
  left?: { n: number; text: string; kind: "del" | "ctx" };
  right?: { n: number; text: string; kind: "add" | "ctx" };
  hunk?: string;
}

/** Transforme un patch unifié en lignes côte à côte. */
export function toSideBySide(patch: string): Row[] {
  const rows: Row[] = [];
  let l = 0;
  let r = 0;
  let dels: { n: number; text: string }[] = [];
  let adds: { n: number; text: string }[] = [];
  const flush = () => {
    const max = Math.max(dels.length, adds.length);
    for (let i = 0; i < max; i++) {
      const d = dels[i];
      const a = adds[i];
      rows.push({ left: d ? { ...d, kind: "del" } : undefined, right: a ? { ...a, kind: "add" } : undefined });
    }
    dels = [];
    adds = [];
  };
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) {
      flush();
      const m = /-(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      l = m ? Number(m[1]) : l;
      r = m ? Number(m[2]) : r;
      rows.push({ hunk: line });
    } else if (line.startsWith("---") || line.startsWith("+++") || line.startsWith("diff ") || line.startsWith("index ")) {
      continue;
    } else if (line.startsWith("-")) {
      dels.push({ n: l++, text: line.slice(1) });
    } else if (line.startsWith("+")) {
      adds.push({ n: r++, text: line.slice(1) });
    } else {
      flush();
      if (line === "" ) continue;
      const t = line.startsWith(" ") ? line.slice(1) : line;
      rows.push({ left: { n: l++, text: t, kind: "ctx" }, right: { n: r++, text: t, kind: "ctx" } });
    }
  }
  flush();
  return rows;
}

export function DiffView({ patch, defaultMode = "unified" }: { patch: string; defaultMode?: "unified" | "split" }) {
  const [mode, setMode] = useState(defaultMode);
  if (!patch?.trim()) return <p className="text-[12px] text-muted-foreground">Aucune différence affichable (fichier binaire, renommage ou diff trop volumineux).</p>;
  return (
    <div>
      <div className="mb-2 flex justify-end gap-1">
        <Button size="sm" variant={mode === "unified" ? "default" : "ghost"} onClick={() => setMode("unified")}>Unifié</Button>
        <Button size="sm" variant={mode === "split" ? "default" : "ghost"} onClick={() => setMode("split")}>Côte à côte</Button>
      </div>
      {mode === "unified" ? (
        <pre className="max-h-[60vh] overflow-auto rounded-md border bg-background p-2 font-mono text-[12px] leading-5">
          {patch.split("\n").map((l, i) => (
            <div key={i} className={l.startsWith("+") && !l.startsWith("+++") ? "bg-success/10 text-success" : l.startsWith("-") && !l.startsWith("---") ? "bg-danger/10 text-danger" : l.startsWith("@@") ? "text-accent" : "text-muted-foreground"}>{l || " "}</div>
          ))}
        </pre>
      ) : (
        <div className="max-h-[60vh] overflow-auto rounded-md border bg-background font-mono text-[12px] leading-5">
          <table className="w-full table-fixed border-collapse">
            <tbody>
              {toSideBySide(patch).map((row, i) =>
                row.hunk ? (
                  <tr key={i}><td colSpan={4} className="bg-accent/5 px-2 text-accent">{row.hunk}</td></tr>
                ) : (
                  <tr key={i}>
                    <td className="w-10 select-none pr-2 text-right text-muted-foreground/60">{row.left?.n}</td>
                    <td className={cn("whitespace-pre-wrap break-all border-r px-1", row.left?.kind === "del" && "bg-danger/10 text-danger")}>{row.left?.text}</td>
                    <td className="w-10 select-none pr-2 text-right text-muted-foreground/60">{row.right?.n}</td>
                    <td className={cn("whitespace-pre-wrap break-all px-1", row.right?.kind === "add" && "bg-success/10 text-success")}>{row.right?.text}</td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
