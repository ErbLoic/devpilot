import { CheckCircle2, CircleDashed, MinusCircle, XCircle, AlertTriangle } from "lucide-react";
import type { LifecycleReport, StepResult, WorkflowReport } from "@/lib/types";
import { formatDuration } from "@/lib/utils";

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

export function LifecycleView({ reports }: { reports: LifecycleReport[] }) {
  return (
    <div className="space-y-3">
      {reports.map((r, i) => (
        <div key={i}>
          <div className="mb-1 text-[12px] font-medium text-muted-foreground">
            {r.action} · {r.project} {r.dry_run && "(simulation)"}
          </div>
          <ul className="space-y-1">
            {r.steps.map((s, j) => (
              <li key={j} className="flex items-start gap-2">
                <Icon status={s.status} />
                <span className="font-medium">{s.step}</span>
                <span className="min-w-0 flex-1 break-words text-muted-foreground">{s.message}</span>
              </li>
            ))}
            {!r.steps.length && <li className="text-muted-foreground">Aucune étape configurée pour ce projet.</li>}
          </ul>
        </div>
      ))}
    </div>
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
