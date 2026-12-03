import { useQuery } from "@tanstack/react-query";
import { Code2, Package, Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Pre, SkeletonRows, Tabs } from "@/components/ui";
import { runAction } from "@/lib/actions";
import { call } from "@/lib/api";

interface CiJob { name: string; stage: string; needs: string[]; when?: string; file?: string }
interface CiOverview { forge?: "github" | "gitlab"; files: [string, string][]; stages: string[]; jobs: CiJob[]; includes: string[]; variables: string[]; triggers: string[]; lint?: { valid?: boolean; errors?: string[]; warnings?: string[] }; lint_error?: string }

/** Éditeur CI en lecture seule : stages, jobs, dépendances, includes, variables. */
export function CiView({ slug }: { slug: string }) {
  const [lint, setLint] = useState(false);
  const { data, error, isFetching, refetch } = useQuery<CiOverview>({ queryKey: ["ci", slug, lint], queryFn: () => call("ci_overview", { slug, lint }) });
  const [file, setFile] = useState(0);
  if (error) return <Card><ErrorBox error={error} /></Card>;
  if (!data) return <SkeletonRows rows={6} />;
  const gitlab = data.files.some(([f]) => f === ".gitlab-ci.yml");
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title={gitlab ? "GitLab CI" : "GitHub Actions"}
          description="Lecture seule : DevPilot ne modifie jamais la configuration CI/CD et ne lit aucune valeur secrète."
          actions={
            <>
              {gitlab && <Button size="sm" variant="secondary" loading={isFetching && lint} onClick={() => { setLint(true); refetch(); }}>Valider (CI Lint)</Button>}
              <Button size="sm" variant="ghost" onClick={() => runAction(() => call("open_project", { slug, target: "ide" }))}><Code2 /> Ouvrir dans l'IDE</Button>
            </>
          }
        />
        <div className="space-y-2 p-4 text-[12px]">
          {data.lint && (
            <div className={data.lint.valid ? "text-success" : "text-danger"}>
              CI Lint : {data.lint.valid ? "configuration valide" : "configuration invalide"}
              {data.lint.errors?.map((e, i) => <div key={i} className="text-danger">• {e}</div>)}
              {data.lint.warnings?.map((w, i) => <div key={i} className="text-warning">• {w}</div>)}
            </div>
          )}
          {data.lint_error && <div className="text-warning">CI Lint indisponible : {data.lint_error}</div>}
          {!!data.triggers.length && <div><span className="text-muted-foreground">Déclencheurs : </span>{data.triggers.map((t) => <Badge key={t} className="mr-1">{t}</Badge>)}</div>}
          {!!data.includes.length && <div><span className="text-muted-foreground">Includes : </span>{data.includes.map((t) => <Badge key={t} tone="accent" className="mr-1">{t}</Badge>)}</div>}
          {!!data.variables.length && <div><span className="text-muted-foreground">Variables référencées (noms) : </span>{data.variables.map((v) => <code key={v} className="mr-2">{v}</code>)}</div>}
        </div>
        <div className="flex gap-3 overflow-x-auto border-t p-4">
          {data.stages.map((st) => {
            const jobs = data.jobs.filter((j) => j.stage === st);
            return (
              <div key={st} className="w-56 shrink-0">
                <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{st}</div>
                <div className="space-y-1.5">
                  {jobs.map((j) => (
                    <div key={`${j.file}-${j.name}`} className="rounded-md border bg-background p-2">
                      <div className="font-medium">{j.name}</div>
                      {!!j.needs.length && <div className="text-[11px] text-muted-foreground">← {j.needs.join(", ")}</div>}
                      {j.when && <Badge tone={/deploy|production|manual/i.test(j.when + j.name) ? "warning" : "neutral"} className="mt-1">{j.when}</Badge>}
                    </div>
                  ))}
                  {!jobs.length && <div className="text-[11px] text-muted-foreground">aucun job</div>}
                </div>
              </div>
            );
          })}
        </div>
      </Card>
      <Card>
        <Tabs value={String(file)} onChange={(v) => setFile(Number(v))} tabs={data.files.map(([f], i) => ({ id: String(i), label: f }))} />
        <div className="p-3"><Pre className="max-h-[50vh]">{data.files[file]?.[1]}</Pre></div>
      </Card>
    </div>
  );
}

interface RegistryRow { repository: { id: number; location: string; path: string; created_at?: string; tags_count?: number }; tags: { name: string; location: string; created_at?: string; total_size?: number }[] }

/** Container Registry GitLab : consultation et commandes Docker à copier. */
export function RegistryView({ slug }: { slug: string }) {
  const { data, error, isLoading } = useQuery<RegistryRow[]>({ queryKey: ["registry", slug], queryFn: () => call("gitlab_registry", { slug }) });
  if (error) return <Card><ErrorBox error={error} /></Card>;
  if (isLoading) return <SkeletonRows />;
  if (!data?.length) return <Card><Empty icon={<Package />} title="Aucune image dans le Container Registry" /></Card>;
  const copy = (t: string) => { void navigator.clipboard.writeText(t); toast.success("Commande copiée"); };
  return (
    <div className="space-y-4">
      {data.map((r) => (
        <Card key={r.repository.id}>
          <CardHeader title={r.repository.location} description={`${r.tags.length} tag(s)`} icon={<Package />} />
          <table className="table-base">
            <thead><tr><th>Tag</th><th>Taille</th><th>Créé</th><th /></tr></thead>
            <tbody>
              {r.tags.map((t) => (
                <tr key={t.name}>
                  <td className="mono">{t.name}</td>
                  <td>{t.total_size ? `${(t.total_size / 1048576).toFixed(1)} Mo` : "—"}</td>
                  <td className="text-muted-foreground">{t.created_at?.slice(0, 10) ?? "—"}</td>
                  <td className="text-right"><Button size="sm" variant="ghost" onClick={() => copy(`docker pull ${t.location}`)}><Copy /> docker pull</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ))}
      <p className="text-[11px] text-muted-foreground">L'authentification au registre reste celle de Docker (docker login). DevPilot ne supprime jamais d'image distante.</p>
    </div>
  );
}
