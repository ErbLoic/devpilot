// Primitives d'interface (style shadcn/ui, adaptées au design system DevPilot).
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2, MoreHorizontal, X } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-accent text-accent-foreground hover:bg-accent/90",
        secondary: "border bg-card hover:bg-muted",
        ghost: "hover:bg-muted text-muted-foreground hover:text-foreground",
        danger: "bg-danger/90 text-white hover:bg-danger",
        outline: "border hover:bg-muted",
      },
      size: { default: "h-8 px-3", sm: "h-7 px-2 text-[12px]", icon: "h-7 w-7", lg: "h-9 px-4" },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, loading, children, disabled, ...props }, ref) => (
  <button
    ref={ref}
    className={cn(buttonVariants({ variant, size }), className)}
    disabled={disabled || loading}
    aria-busy={loading || undefined}
    // Bouton icône : le titre (infobulle) sert aussi de nom accessible.
    aria-label={props["aria-label"] ?? (size === "icon" && typeof props.title === "string" ? props.title : undefined)}
    {...props}
  >
    {loading && <Loader2 className="animate-spin" />}
    {children}
  </button>
));
Button.displayName = "Button";

export function Card({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-lg border bg-card", className)} {...p} />;
}

export function CardHeader({ title, description, actions, icon }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b px-4 py-3">
      <div className="flex min-w-0 items-center gap-2">
        {icon && <span className="text-muted-foreground [&_svg]:size-4">{icon}</span>}
        <div className="min-w-0">
          <div className="truncate font-medium">{title}</div>
          {description && <div className="truncate text-[12px] text-muted-foreground">{description}</div>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  );
}

const badgeTones = {
  neutral: "bg-muted text-muted-foreground",
  success: "bg-success/15 text-success",
  warning: "bg-warning/15 text-warning",
  danger: "bg-danger/15 text-danger",
  accent: "bg-accent/15 text-accent",
};

export function Badge({ tone = "neutral", className, children }: { tone?: keyof typeof badgeTones; className?: string; children: React.ReactNode }) {
  return <span className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium", badgeTones[tone], className)}>{children}</span>;
}

export function toneOf(status: string | undefined | null): keyof typeof badgeTones {
  switch ((status ?? "").toLowerCase()) {
    case "ok":
    case "running":
    case "healthy":
    case "success":
    case "opened":
      return "success";
    case "warning":
    case "skipped":
    case "simulated":
    case "paused":
    case "pending":
    case "manual":
    case "starting":
    case "created":
    case "restarting":
      return "warning";
    case "error":
    case "failed":
    case "exited":
    case "dead":
    case "unhealthy":
    case "cancelled":
    case "canceled":
      return "danger";
    case "merged":
      return "accent";
    default:
      return "neutral";
  }
}

export function StatusBadge({ status }: { status: string | undefined | null }) {
  if (!status) return null;
  return <Badge tone={toneOf(status)}>{status}</Badge>;
}

export function Dot({ tone }: { tone: "success" | "warning" | "danger" | "neutral" }) {
  const c = { success: "bg-success", warning: "bg-warning", danger: "bg-danger", neutral: "bg-muted-foreground/50" }[tone];
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", c)} />;
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => (
  <input ref={ref} className={cn("h-8 w-full rounded-md border border-input bg-background px-2.5 text-[13px] placeholder:text-muted-foreground focus:border-accent focus:outline-none", className)} {...p} />
));
Input.displayName = "Input";

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...p }, ref) => (
  <textarea ref={ref} className={cn("w-full rounded-md border border-input bg-background p-2.5 font-mono text-[12px] focus:border-accent focus:outline-none", className)} spellCheck={false} {...p} />
));
Textarea.displayName = "Textarea";

export function Select({ className, ...p }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn("h-8 rounded-md border border-input bg-background px-2 text-[13px] focus:border-accent focus:outline-none", className)} {...p} />;
}

export function Label({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <label className="mb-1 block text-[12px] font-medium text-muted-foreground">
      {children}
      {hint && <span className="ml-1 font-normal opacity-70">— {hint}</span>}
    </label>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("skeleton h-4", className)} />;
}

export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-2 p-4">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-6" />
      ))}
    </div>
  );
}

export function Empty({ icon, title, description, action }: { icon?: React.ReactNode; title: string; description?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      {icon && <div className="mb-1 text-muted-foreground [&_svg]:size-8 [&_svg]:stroke-[1.5]">{icon}</div>}
      <div className="font-medium">{title}</div>
      {description && <div className="max-w-md text-[12px] text-muted-foreground">{description}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const [open, setOpen] = React.useState(false);
  const e = error as { message?: string; hint?: string; details?: string };
  return (
    <div className="m-4 rounded-md border border-danger/30 bg-danger/5 p-3 text-[12px]">
      <div className="font-medium text-danger">{e?.message ?? String(error)}</div>
      {e?.hint && <div className="mt-1 text-muted-foreground">Piste : {e.hint}</div>}
      <div className="mt-2 flex gap-2">
        {onRetry && (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            Réessayer
          </Button>
        )}
        {e?.details && (
          <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>
            {open ? "Masquer" : "Détails techniques"}
          </Button>
        )}
      </div>
      {open && e?.details && <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap text-muted-foreground">{e.details}</pre>}
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs, className }: { value: T; onChange: (v: T) => void; tabs: { id: T; label: React.ReactNode; count?: number }[]; className?: string }) {
  return (
    <div className={cn("flex items-center gap-1 border-b px-3", className)} role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn("-mb-px border-b-2 px-2.5 py-2 text-[13px] transition-colors", value === t.id ? "border-accent text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
        >
          {t.label}
          {t.count != null && <span className="ml-1.5 rounded bg-muted px-1 text-[11px] text-muted-foreground">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Dialog({ open, onClose, title, description, children, footer, wide }: { open: boolean; onClose: () => void; title: React.ReactNode; description?: React.ReactNode; children?: React.ReactNode; footer?: React.ReactNode; wide?: boolean }) {
  React.useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6 animate-fade-in" onMouseDown={onClose}>
      <div role="dialog" aria-modal className={cn("flex max-h-full w-full flex-col rounded-lg border bg-card shadow-2xl", wide ? "max-w-4xl" : "max-w-lg")} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between border-b px-4 py-3">
          <div>
            <div className="font-medium">{title}</div>
            {description && <div className="text-[12px] text-muted-foreground">{description}</div>}
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Fermer">
            <X />
          </Button>
        </div>
        <div className="min-h-0 overflow-auto p-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t px-4 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function PageHeader({ title, description, actions, icon }: { title: string; description?: React.ReactNode; actions?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-6 pb-4 pt-5">
      <div className="flex items-center gap-2.5">
        {icon && <span className="text-muted-foreground [&_svg]:size-5">{icon}</span>}
        <div>
          <h1 className="text-[17px] font-semibold tracking-tight">{title}</h1>
          {description && <p className="text-[12px] text-muted-foreground">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Pre({ children, className }: { children: React.ReactNode; className?: string }) {
  return <pre className={cn("overflow-auto whitespace-pre-wrap break-all rounded-md border bg-background p-3 font-mono text-[12px] leading-relaxed", className)}>{children}</pre>;
}

/** Menu « ⋯ » : range les actions secondaires d'une ligne. */
export function MoreMenu({ items, label = "Plus d'actions" }: { items: ({ label: string; icon?: React.ReactNode; onClick: () => void; danger?: boolean } | false | null | undefined)[]; label?: string }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative inline-block">
      <Button size="icon" variant="ghost" aria-label={label} title={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        <MoreHorizontal />
      </Button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-40 mt-1 min-w-[190px] overflow-hidden rounded-md border bg-card py-1 text-left text-[13px] shadow-xl animate-fade-in">
          {items.filter((i): i is Exclude<typeof i, false | null | undefined> => !!i).map((i) => (
            <button
              key={i.label}
              role="menuitem"
              className={cn("flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted [&_svg]:size-3.5 [&_svg]:shrink-0", i.danger ? "text-danger" : "[&_svg]:text-muted-foreground")}
              onClick={() => {
                setOpen(false);
                i.onClick();
              }}
            >
              {i.icon}
              {i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
