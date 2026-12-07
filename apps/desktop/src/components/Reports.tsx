import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, CircleDashed, ExternalLink, Lightbulb, MinusCircle, RotateCw, SkipForward, Wrench, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call } from "@/lib/api";
import type { LifecycleReport, QuickFix, StepLog, StepResult, WorkflowReport } from "@/lib/types";
import { cn, formatDuration } from "@/lib/utils";

function Icon({ status }: { status: string }) {
  switch (status) {
    case "ok":
      return <CheckCircle2 className="size-4 text-success" />;
    case "error":
    case "failed":
    case "cancelled":
      return <XCircle className="size-4 text-danger" />;
    case "warning":
      return <AlertTriangle className="size-4 text-warning" />;
    case "skipped":
      return <MinusCircle className="size-4 text-muted-foreground" />;
    default:
      return <CircleDashed className="size-4 text-warning" />;
  }
}

/**
 * Compte rendu de démarrage/arrêt, étape par étape (façon CI) : l'étape en
 * échec est dépliée avec sa sortie, la cause probable et les corrections.
 * `onRerun(skip)` relance le démarrage en ignorant les étapes `skip`.
 */
export function LifecycleView({ reports, onRerun }: { reports: LifecycleReport[]; onRerun?: (skip: string[]) => void }) {
  return (
    <div className="space-y-4">
      {reports.map((r, i) => {
        const skipped = r.steps.filter((s) => s.status === "skipped" && s.message === "ignorée à votre demande").map((s) => s.step);
        const failed = r.steps.find((s) => s.status === "error");
        return (
          <div key={i}>
            <div className={cn("mb-2 flex items-center gap-2 rounded-md px-3 py-2 text-[13px]", r.dry_run ? "bg-muted/50" : r.success ? "bg-success/10 text-success" : "bg-danger/10 text-danger")}>
              <Icon status={r.dry_run ? "simulated" : r.success ? "ok" : "error"} />
              <span className="font-medium">
                {r.dry_run ? "Simulation — rien n'a été lancé" : r.success ? (r.action === "stop" ? "Projet arrêté" : "Projet démarré") : failed ? `Échec à l'étape « ${failed.step} »` : "Échec"}
              </span>
              <span className="ml-auto text-[11px] text-muted-foreground">{r.project}</span>
            </div>
            <ol className="overflow-hidden rounded-md border">
              {r.steps.map((s, j) => (
                <StepRow key={j} step={s} slug={r.project} onRerun={onRerun ? (extra) => onRerun([...skipped, ...extra]) : undefined} />
              ))}
              {!r.steps.length && <li className="px-3 py-2 text-muted-foreground">Aucune étape configurée pour ce projet.</li>}
            </ol>
          </div>
        );
      })}
    </div>
  );
}

function StepRow({ step: s, slug, onRerun }: { step: StepLog; slug: string; onRerun?: (skip: string[]) => void }) {
  const problem = s.status === "error" || s.status === "warning";
  const [open, setOpen] = useState(problem);
  const [busy, setBusy] = useState<string | null>(null);
  const expandable = !!(s.output || s.hint || s.fixes?.length);

  const apply = async (f: QuickFix) => {
    if (f.action === "retry") return onRerun?.([]);
    if (f.action === "skip" && f.arg) return onRerun?.([f.arg]);
    if (f.action === "open_url" && f.arg) return void runAction(() => call("open_url", { url: f.arg }));
    if (f.action === "run" && f.arg) {
      setBusy(f.arg);
      const r = await runAction<string>((y) => call("project_quick_fix", { slug, id: f.arg, confirmed: y }), { title: f.label, danger: false });
      setBusy(null);
      if (r !== undefined) {
        toast.success(`${f.label} : fait. Relance du démarrage…`);
        onRerun?.([]);
      }
    }
  };

  const fixes = (s.fixes ?? []).filter((f) => onRerun || f.action === "open_url" || f.action === "run");
  return (
    <li className={cn("border-b last:border-0", s.status === "error" && "bg-danger/5")}>
      <button className={cn("flex w-full items-start gap-2 px-3 py-2 text-left", expandable ? "hover:bg-muted/40" : "cursor-default")} onClick={() => expandable && setOpen(!open)} aria-expanded={expandable ? open : undefined}>
        <span className="mt-0.5"><Icon status={s.status} /></span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{s.step}</span>
          <span className={cn("block break-words text-[12px]", s.status === "error" ? "text-danger" : "text-muted-foreground")}>{s.message}</span>
        </span>
        {s.duration_ms != null && <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{formatDuration(s.duration_ms)}</span>}
        {expandable && (open ? <ChevronDown className="mt-0.5 size-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />)}
      </button>
      {expandable && open && (
        <div className="space-y-2 px-3 pb-3 pl-9">
          {s.hint && (
            <div className="flex gap-2 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-[12px]">
              <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-warning" />
              <span>{s.hint}</span>
            </div>
          )}
          {s.output && <pre className="max-h-56 overflow-auto rounded-md bg-muted/60 p-2 font-mono text-[11px] leading-relaxed">{s.output}</pre>}
          {!!fixes.length && (
            <div className="flex flex-wrap gap-2">
              {fixes.map((f, k) => (
                <Button key={f.label} size="sm" variant={k === 0 && f.action !== "retry" ? "default" : "secondary"} loading={busy === f.arg} onClick={() => void apply(f)}>
                  {f.action === "open_url" ? <ExternalLink /> : f.action === "retry" ? <RotateCw /> : f.action === "skip" ? <SkipForward /> : <Wrench />}
                  {f.label}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export function WorkflowView({ report }: { report: WorkflowReport }) {
  return (
    <div>
      <div className="mb-2 text-[12px] text-muted-foreground">
        {report.workflow} · {report.dry_run ? "simulation" : report.success ? "succès" : "échec"} · {formatDuration(report.duration_ms)}
      </div>
      <ul className="space-y-1">
        {report.steps.map((s: StepResult) => (
          <li key={s.id} className="flex items-start gap-2">
            <Icon status={s.status} />
            <span className="font-medium">{s.name}</span>
            <span className="min-w-0 flex-1 break-words text-muted-foreground">{s.message}</span>
            {s.attempts > 1 && <span className="text-[11px] text-muted-foreground">{s.attempts} essais</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
