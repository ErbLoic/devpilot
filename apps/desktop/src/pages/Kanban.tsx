import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Badge, Card, CardHeader, Empty, ErrorBox, Select, SkeletonRows } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call } from "@/lib/api";

interface Card_ { id: number; title: string; url: string; labels: string[]; closed: boolean }

/**
 * Vue Kanban des tickets du projet actif, construite à partir des labels
 * existants sur la forge (labels « scoped » GitLab `statut::…` privilégiés).
 * Lecture seule : les changements de statut se font sur la forge.
 */
export function Kanban({ slug, forge }: { slug: string; forge: "github" | "gitlab" }) {
  const { data, error, isLoading } = useQuery<Card_[]>({
    queryKey: ["kanban", forge, slug],
    queryFn: async () => {
      if (forge === "github") {
        const rows = await call<{ issue: { number: number; title: string; html_url: string; state: string; labels: { name: string }[] } }[]>("github_issues", { slug, assignedToMe: false, state: "all" });
        return rows.map(({ issue }) => ({ id: issue.number, title: issue.title, url: issue.html_url, labels: issue.labels.map((l) => l.name), closed: issue.state === "closed" }));
      }
      const rows = await call<{ iid: number; title: string; web_url: string; state: string; labels: string[] }[]>("gitlab_issues", { slug, assignedToMe: false, state: "all", search: null });
      return rows.map((i) => ({ id: i.iid, title: i.title, url: i.web_url, labels: i.labels, closed: i.state === "closed" }));
    },
  });

  const prefixes = useMemo(() => {
    const p = new Set<string>();
    data?.forEach((c) => c.labels.forEach((l) => l.includes("::") && p.add(l.split("::")[0]!)));
    return [...p];
  }, [data]);
  const [group, setGroup] = useState<string>("");
  const scope = group || prefixes[0] || "";

  const columns = useMemo(() => {
    if (!data) return [];
    const open = data.filter((c) => !c.closed);
    const keyOf = (c: Card_) => (scope ? c.labels.find((l) => l.startsWith(`${scope}::`)) : c.labels[0]) ?? "Sans statut";
    const names = [...new Set(open.map(keyOf))].sort((a, b) => (a === "Sans statut" ? -1 : b === "Sans statut" ? 1 : a.localeCompare(b)));
    const cols = names.map((n) => ({ name: n.replace(`${scope}::`, ""), cards: open.filter((c) => keyOf(c) === n) }));
    cols.push({ name: "Fermés", cards: data.filter((c) => c.closed).slice(0, 20) });
    return cols;
  }, [data, scope]);

  if (error) return <Card><ErrorBox error={error} /></Card>;
  if (isLoading) return <SkeletonRows rows={6} />;
  if (!data?.length) return <Card><Empty title="Aucun ticket dans ce projet" /></Card>;
  return (
    <Card>
      <CardHeader
        title="Kanban des tickets"
        description={scope ? `Colonnes : labels « ${scope}::… »` : "Colonnes : premier label de chaque ticket"}
        actions={prefixes.length > 1 && <Select value={scope} onChange={(e) => setGroup(e.target.value)}>{prefixes.map((p) => <option key={p}>{p}</option>)}</Select>}
      />
      <div className="flex gap-3 overflow-x-auto p-4">
        {columns.map((col) => (
          <div key={col.name} className="w-64 shrink-0 rounded-md bg-muted/40 p-2">
            <div className="mb-2 flex items-center justify-between px-1 text-[12px] font-medium">{col.name}<Badge>{col.cards.length}</Badge></div>
            <div className="space-y-1.5">
              {col.cards.map((c) => (
                <button key={c.id} onClick={() => runAction(() => call("open_url", { url: c.url }))} className="w-full rounded-md border bg-card p-2 text-left hover:border-accent/50">
                  <div className="text-[11px] text-muted-foreground">{forge === "github" ? "#" : "#"}{c.id}</div>
                  <div className={c.closed ? "text-muted-foreground line-through" : ""}>{c.title}</div>
                  <div className="mt-1 flex flex-wrap gap-1">{c.labels.filter((l) => !scope || !l.startsWith(`${scope}::`)).map((l) => <Badge key={l}>{l}</Badge>)}</div>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
