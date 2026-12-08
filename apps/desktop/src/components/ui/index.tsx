// Primitives d'interface du système de design DevPilot (inspirées de shadcn/ui).
// Toutes les pages passent par ces composants : modifier l'apparence ici la change partout.
import { cva, type VariantProps } from "class-variance-authority";
import { AlertCircle, Loader2, MoreHorizontal, X } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-[13px] font-medium transition-[background-color,border-color,color,box-shadow,transform] duration-150 active:translate-y-px disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-accent text-accent-foreground shadow-raised hover:brightness-110",
        secondary: "border bg-elevated text-foreground shadow-sm hover:border-input hover:bg-muted",
        ghost: "text-muted-foreground hover:bg-muted hover:text-foreground",
        danger: "bg-danger text-white shadow-raised hover:brightness-110",
        outline: "border text-foreground hover:bg-muted",
        subtle: "bg-accent/15 text-accent hover:bg-accent/20",
      },
      size: { default: "h-8 px-3", sm: "h-7 px-2.5 text-[12px]", icon: "h-7 w-7", lg: "h-9 px-4 text-[13.5px]" },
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
  return <div className={cn("rounded-xl border bg-card shadow-card", className)} {...p} />;
}

export function CardHeader({ title, description, actions, icon }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
      <div className="flex min-w-0 items-center gap-2.5">
        {icon && <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground [&_svg]:size-3.5">{icon}</span>}
        <div className="min-w-0">
          <div className="truncate text-[13px] font-semibold">{title}</div>
          {description && <div className="truncate text-[12px] text-muted-foreground">{description}</div>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  );
}

const badgeTones = {
  neutral: "bg-muted text-muted-foreground ring-foreground/5",
  success: "bg-success/10 text-success ring-success/20",
  warning: "bg-warning/10 text-warning ring-warning/20",
  danger: "bg-danger/10 text-danger ring-danger/20",
  accent: "bg-accent/15 text-accent ring-accent/25",
};

export type Tone = keyof typeof badgeTones;

export function Badge({ tone = "neutral", className, children }: { tone?: Tone; className?: string; children: React.ReactNode }) {
  return <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-px text-[11px] font-medium ring-1 ring-inset [&_svg]:size-3", badgeTones[tone], className)}>{children}</span>;
}

export function toneOf(status: string | undefined | null): Tone {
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
  const tone = toneOf(status);
  return (
    <Badge tone={tone}>
      <span className={cn("size-1.5 rounded-full", tone === "neutral" ? "bg-muted-foreground/60" : "bg-current")} />
      {status}
    </Badge>
  );
}

export function Dot({ tone, pulse }: { tone: "success" | "warning" | "danger" | "neutral"; pulse?: boolean }) {
  const c = { success: "bg-success", warning: "bg-warning", danger: "bg-danger", neutral: "bg-muted-foreground/40" }[tone];
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", c, pulse && tone === "success" && "animate-pulse-ring")} />;
}

const field = "w-full rounded-md border border-input bg-background/60 text-[13px] shadow-sm transition-[border-color,box-shadow] placeholder:text-muted-foreground/70 hover:border-muted-foreground/30 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:opacity-60";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => <input ref={ref} className={cn(field, "h-8 px-2.5", className)} {...p} />);
Input.displayName = "Input";

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...p }, ref) => (
  <textarea ref={ref} className={cn(field, "p-2.5 font-mono text-[12px] leading-relaxed", className)} spellCheck={false} {...p} />
));
Textarea.displayName = "Textarea";

export function Select({ className, ...p }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(field, "h-8 w-auto cursor-pointer px-2", className)} {...p} />;
}

export function Label({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <label className="mb-1.5 block text-[12px] font-medium text-foreground/80">
      {children}
      {hint && <span className="ml-1 font-normal text-muted-foreground">— {hint}</span>}
    </label>
  );
}

export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return <kbd className={cn("inline-flex h-5 min-w-5 items-center justify-center rounded border border-b-2 bg-muted/60 px-1 font-sans text-[10.5px] font-medium text-muted-foreground", className)}>{children}</kbd>;
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("skeleton h-4", className)} />;
}

export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-2.5 p-4">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-6" />
      ))}
    </div>
  );
}

/** Jauge horizontale (CPU, mémoire, disque…). `value` en pourcentage. */
export function Meter({ value, tone, className }: { value: number; tone?: "success" | "warning" | "danger" | "accent"; className?: string }) {
  const v = Math.max(0, Math.min(100, value));
  const t = tone ?? (v >= 90 ? "danger" : v >= 75 ? "warning" : "accent");
  const c = { success: "bg-success", warning: "bg-warning", danger: "bg-danger", accent: "bg-accent" }[t];
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-muted", className)} role="meter" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn("h-full rounded-full transition-[width] duration-500", c)} style={{ width: `${v}%` }} />
    </div>
  );
}

/** Pastille d'un projet : initiale sur sa couleur. */
export function Avatar({ name, color, size = "md", className }: { name: string; color?: string | null; size?: "sm" | "md" | "lg"; className?: string }) {
  const s = { sm: "size-5 rounded text-[10px]", md: "size-7 rounded-md text-[12px]", lg: "size-11 rounded-lg text-[17px]" }[size];
  return (
    <span
      className={cn("flex shrink-0 items-center justify-center font-semibold text-white shadow-raised", s, className)}
      style={{ background: `linear-gradient(140deg, ${color ?? "hsl(var(--accent))"}, color-mix(in srgb, ${color ?? "hsl(var(--accent))"} 70%, black))` }}
      aria-hidden
    >
      {name.trim().slice(0, 1).toUpperCase() || "?"}
    </span>
  );
}

export function Empty({ icon, title, description, action }: { icon?: React.ReactNode; title: string; description?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
      {icon && <div className="mb-2 flex size-12 items-center justify-center rounded-xl border bg-muted/50 text-muted-foreground shadow-sm [&_svg]:size-5">{icon}</div>}
      <div className="text-[14px] font-semibold">{title}</div>
      {description && <div className="max-w-md text-[12.5px] leading-relaxed text-muted-foreground">{description}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const [open, setOpen] = React.useState(false);
  const e = error as { message?: string; hint?: string; details?: string };
  return (
    <div className="m-4 flex gap-3 rounded-lg border border-danger/25 bg-danger/[0.06] p-3.5 text-[12.5px]">
      <AlertCircle className="mt-px size-4 shrink-0 text-danger" />
      <div className="min-w-0 flex-1">
        <div className="font-medium text-danger">{e?.message ?? String(error)}</div>
        {e?.hint && <div className="mt-1 text-muted-foreground">Piste : {e.hint}</div>}
        {(onRetry || e?.details) && (
          <div className="mt-2.5 flex gap-2">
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
        )}
        {open && e?.details && <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap text-muted-foreground">{e.details}</pre>}
      </div>
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs, className }: { value: T; onChange: (v: T) => void; tabs: { id: T; label: React.ReactNode; count?: number }[]; className?: string }) {
  return (
    <div className={cn("flex items-center gap-0.5 overflow-x-auto border-b px-4", className)} role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn(
            "relative -mb-px whitespace-nowrap px-3 py-2.5 text-[13px] transition-colors after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:transition-colors",
            value === t.id ? "font-medium text-foreground after:bg-accent" : "text-muted-foreground after:bg-transparent hover:text-foreground",
          )}
        >
          {t.label}
          {t.count != null && <span className={cn("ml-1.5 rounded-full px-1.5 py-px text-[10.5px] tabular-nums", value === t.id ? "bg-accent/15 text-accent" : "bg-muted text-muted-foreground")}>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Ferme un élément flottant au clic extérieur ou sur Échap. */
export function useDismiss(open: boolean, close: () => void) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", out);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", out);
      window.removeEventListener("keydown", esc);
    };
  }, [open, close]);
  return ref;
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6 backdrop-blur-[2px] animate-fade-in" onMouseDown={onClose}>
      <div role="dialog" aria-modal className={cn("flex max-h-full w-full flex-col overflow-hidden rounded-xl border bg-elevated shadow-pop animate-zoom-in", wide ? "max-w-4xl" : "max-w-lg")} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 px-5 pb-3 pt-4">
          <div className="min-w-0">
            <div className="text-[15px] font-semibold tracking-tight">{title}</div>
            {description && <div className="mt-0.5 text-[12.5px] text-muted-foreground">{description}</div>}
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Fermer" className="-mr-1.5 -mt-0.5">
            <X />
          </Button>
        </div>
        <div className="min-h-0 overflow-auto px-5 pb-5">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t bg-card/50 px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function PageHeader({ title, description, actions, icon }: { title: string; description?: React.ReactNode; actions?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-6 pb-5 pt-6">
      <div className="flex min-w-0 items-center gap-3">
        {icon && <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-card text-accent shadow-card [&_svg]:size-[18px]">{icon}</span>}
        <div className="min-w-0">
          <h1 className="text-[19px] font-semibold leading-tight tracking-tight">{title}</h1>
          {description && <div className="mt-0.5 truncate text-[12.5px] text-muted-foreground">{description}</div>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Pre({ children, className }: { children: React.ReactNode; className?: string }) {
  return <pre className={cn("overflow-auto whitespace-pre-wrap break-all rounded-lg border bg-background/70 p-3 font-mono text-[12px] leading-relaxed", className)}>{children}</pre>;
}

/** Panneau flottant (menus, listes déroulantes). */
export function Popover({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("absolute z-40 overflow-hidden rounded-lg border bg-elevated p-1 text-[13px] shadow-pop animate-zoom-in", className)} {...p} />;
}

export function MenuItem({ icon, children, danger, className, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon?: React.ReactNode; danger?: boolean }) {
  return (
    <button
      role="menuitem"
      className={cn("flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-muted [&_svg]:size-3.5 [&_svg]:shrink-0", danger ? "text-danger hover:bg-danger/10" : "[&_svg]:text-muted-foreground", className)}
      {...p}
    >
      {icon}
      {children}
    </button>
  );
}

/** Menu « ⋯ » : range les actions secondaires d'une ligne. */
export function MoreMenu({ items, label = "Plus d'actions", variant = "ghost" }: { items: ({ label: string; icon?: React.ReactNode; onClick: () => void; danger?: boolean } | false | null | undefined)[]; label?: string; variant?: "ghost" | "secondary" }) {
  const [open, setOpen] = React.useState(false);
  const close = React.useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const list = items.filter((i): i is Exclude<typeof i, false | null | undefined> => !!i);
  return (
    <div ref={ref} className="relative inline-block">
      <Button size="icon" variant={variant} className={variant === "secondary" ? "h-8 w-8" : undefined} aria-label={label} title={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        <MoreHorizontal />
      </Button>
      {open && (
        <Popover role="menu" className="right-0 top-full mt-1 min-w-[200px] text-left">
          {list.map((i, idx) => (
            <React.Fragment key={i.label}>
              {i.danger && idx > 0 && !list[idx - 1]?.danger && <div className="mx-1 my-1 h-px bg-border" />}
              <MenuItem
                icon={i.icon}
                danger={i.danger}
                onClick={() => {
                  setOpen(false);
                  i.onClick();
                }}
              >
                {i.label}
              </MenuItem>
            </React.Fragment>
          ))}
        </Popover>
      )}
    </div>
  );
}

/** Interrupteur on/off (case à cocher accessible, rôle « switch »). */
export function Switch({ checked, onChange, disabled, label, className }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string; className?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "border-accent bg-accent" : "border-input bg-muted",
        className,
      )}
    >
      <span className={cn("inline-block size-3.5 rounded-full bg-white shadow transition-transform", checked ? "translate-x-[14px]" : "translate-x-[1px]")} />
    </button>
  );
}

/** Choix exclusif compact (filtres, vues). */
export function Segmented<T extends string>({ value, onChange, options, className }: { value: T; onChange: (v: T) => void; options: { id: T; label: React.ReactNode }[]; className?: string }) {
  return (
    <div className={cn("inline-flex rounded-lg border bg-card/60 p-0.5 shadow-sm", className)} role="radiogroup">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn("whitespace-nowrap rounded-md px-2.5 py-1 text-[12px] transition-colors", value === o.id ? "bg-muted font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Mini-courbe (valeurs 0–100), sans axes : tendance récente d'une mesure. */
export function Sparkline({ values, className, tone = "accent" }: { values: number[]; className?: string; tone?: "accent" | "success" | "warning" | "danger" }) {
  const id = React.useId();
  const w = 120;
  const h = 32;
  const color = `hsl(var(--${tone}))`;
  if (values.length < 2) return <div className={cn("h-8", className)} />;
  const step = w / (values.length - 1);
  const pts = values.map((v, i) => [i * step, h - (Math.max(0, Math.min(100, v)) / 100) * (h - 2) - 1] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={cn("h-8 w-full", className)} aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.28" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L${w},${h} L0,${h} Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}
