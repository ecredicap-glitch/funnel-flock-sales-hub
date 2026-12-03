import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Suspense, useState } from "react";
import { Download, Loader2, ScanSearch, Wand2, RefreshCw, Eye } from "lucide-react";
import { toast } from "sonner";
import { membershipsQuery, useWorkspace } from "@/lib/workspace";
import { auditCampaignsQuery, auditResultsQuery } from "@/lib/audit-queries";
import { auditOutcome, businessInfo, formatDuration, OUTCOME_LABEL, rankAudit, summarizeAudit, type AuditRow } from "@/lib/audit";
import { auditCsv } from "@/lib/audit-export";
import { evaluateAuditCampaign } from "@/lib/audit.functions";
import { useCampaignMetricsLive } from "@/lib/campaign-report";
import { PageHeader } from "@/components/app/PageHeader";
import { DisabledReason, InfoTip } from "@/components/app/InfoTip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";

export const Route = createFileRoute("/_authenticated/_app/auditoria")({
  head: () => ({ meta: [
    { title: "Cliente Oculto — ZapPilot" },
    { name: "description", content: "Auditoria de atendimento com tempo de resposta, ranking de empresas e avaliação com IA." },
    { property: "og:title", content: "Cliente Oculto — ZapPilot" },
    { property: "og:description", content: "Compare atendimento, respostas e qualidade das empresas auditadas." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary_large_image" },
  ] }),
  loader: async ({ context }) => {
    const memberships = await context.queryClient.ensureQueryData(membershipsQuery(context.user.id));
    const first = memberships[0];
    if (first) await context.queryClient.ensureQueryData(auditCampaignsQuery(first.workspace.id));
  },
  component: AuditPage,
});

function AuditPage() {
  const { current } = useWorkspace();
  return <><PageHeader eyebrow="Atendimento" title="Cliente Oculto" description="Resultados das campanhas de auditoria de atendimento." />
    {current ? <Suspense fallback={<Loading />}><CampaignPicker ws={current.workspace.id} /></Suspense> : <p className="text-muted-foreground">Nenhum espaço de trabalho disponível.</p>}
  </>;
}

function CampaignPicker({ ws }: { ws: string }) {
  const { data: campaigns } = useSuspenseQuery(auditCampaignsQuery(ws));
  const [chosen, setChosen] = useState("");
  const campaign = campaigns.find((c) => c.id === chosen) ?? campaigns[0];
  useCampaignMetricsLive(ws);
  if (!campaign) return <section className="py-12 text-center"><ScanSearch className="mx-auto mb-4 size-10 text-primary" /><h2 className="text-xl font-bold">Nenhuma auditoria ainda</h2><p className="mt-2 text-muted-foreground">Crie uma campanha do tipo Cliente Oculto com contatos autorizados.</p><Button asChild className="mt-5"><Link to="/campanhas">Ir para campanhas</Link></Button><Button asChild variant="outline" className="ml-2 mt-5"><Link to="/contatos">Importar empresas</Link></Button></section>;
  return <section className="space-y-6">
    <div className="flex flex-wrap items-center gap-3"><div className="w-full max-w-lg"><Select value={campaign.id} onValueChange={setChosen}><SelectTrigger aria-label="Campanha de auditoria"><SelectValue /></SelectTrigger><SelectContent>{campaigns.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent></Select></div><Button variant="outline" asChild><Link to="/campanhas">Campanhas</Link></Button></div>
    <Suspense fallback={<Loading />}><AuditResults key={`${ws}:${campaign.id}`} ws={ws} campaignId={campaign.id} name={campaign.name} /></Suspense>
  </section>;
}

function AuditResults({ ws, campaignId, name }: { ws: string; campaignId: string; name: string }) {
  const { data: rows } = useSuspenseQuery(auditResultsQuery(ws, campaignId));
  const qc = useQueryClient();
  const evaluate = useServerFn(evaluateAuditCampaign);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [outcome, setOutcome] = useState("todos");
  const [detail, setDetail] = useState<AuditRow | null>(null);
  const stats = summarizeAudit(rows);
  const ranked = rankAudit(rows).filter((r) => (outcome === "todos" || auditOutcome(r) === outcome) && `${r.contact_name ?? ""} ${r.phone}`.toLowerCase().includes(search.toLowerCase()));
  const evaluated = rows.filter((r) => r.evaluated_at);
  const humans = evaluated.filter((r) => r.attendance_type === "humano").length;
  const robots = evaluated.filter((r) => r.attendance_type === "robo").length;
  const mixed = evaluated.filter((r) => r.attendance_type === "misto").length;
  const refresh = () => qc.invalidateQueries({ queryKey: ["audit_results", ws, campaignId] });
  async function runEvaluation() {
    setBusy(true);
    try {
      const result = await evaluate({ data: { workspaceId: ws, campaignId } });
      if (result.error) toast.error(result.error);
      if (result.evaluated) toast.success(`${result.evaluated} avaliações salvas`, { description: result.remaining ? `${result.remaining} restantes; avalie o próximo lote.` : "Todas as respostas foram avaliadas." });
      await refresh();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Falha ao avaliar atendimento."); }
    finally { setBusy(false); }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([auditCsv(ranked)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = `auditoria-${name.replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 60)}.csv`; a.click(); URL.revokeObjectURL(url);
  }
  return <>
    <div className="grid grid-cols-2 gap-5 border-y py-5 lg:grid-cols-4">
      <Metric label="Empresas abordadas" value={String(stats.contacted)} />
      <Metric label="Taxa de resposta" value={stats.contacted ? `${Math.round(stats.replied / stats.contacted * 100)}%` : "—"} info="Só conta respostas posteriores às mensagens enviadas nesta campanha." />
      <Metric label="Tempo mediano" value={formatDuration(stats.medianSeconds)} info="Tempo até a primeira resposta, incluindo mensagens automáticas. A mediana reduz o impacto de casos muito lentos." />
      <Metric label="Nota média" value={stats.avgScore == null ? "—" : `${stats.avgScore.toFixed(1)} / 10`} info="Avaliação com IA de agilidade, cordialidade, clareza e encaminhamento. Revise o parecer antes de tomar decisões." />
    </div>
    <div className="flex flex-wrap justify-between gap-4"><p className="text-sm text-muted-foreground">Humano: {humans} · Robô: {robots} · Misto: {mixed} · Sem retorno: {stats.contacted - stats.replied}</p><div className="flex flex-wrap gap-2">
      <DisabledReason reason={busy ? "Avaliação em andamento." : !stats.pendingEvaluation ? "Não há respostas pendentes de avaliação." : null}><Button disabled={busy || !stats.pendingEvaluation} onClick={runEvaluation}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Wand2 className="size-4" />} Avaliar com IA {stats.pendingEvaluation > 0 ? `(${stats.pendingEvaluation})` : ""}</Button></DisabledReason>
      <DisabledReason reason={!ranked.length ? "Nenhum resultado para exportar." : null}><Button variant="outline" disabled={!ranked.length} onClick={download}><Download className="size-4" /> Exportar CSV</Button></DisabledReason>
      <Button variant="ghost" size="icon" aria-label="Atualizar resultados" title="Atualizar resultados" onClick={() => void refresh()}><RefreshCw className="size-4" /></Button>
    </div></div>
    <div className="flex flex-col gap-3 sm:flex-row"><Input aria-label="Buscar empresa" placeholder="Buscar empresa ou telefone" value={search} onChange={(e) => setSearch(e.target.value)} className="sm:max-w-sm" /><Select value={outcome} onValueChange={setOutcome}><SelectTrigger className="sm:w-60" aria-label="Filtrar situação"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="todos">Todas as situações</SelectItem>{Object.entries(OUTCOME_LABEL).map(([key, label]) => <SelectItem value={key} key={key}>{label}</SelectItem>)}</SelectContent></Select></div>
    <div className="overflow-x-auto rounded-xl border"><table className="w-full min-w-[760px] text-left text-sm"><thead className="bg-muted/40 text-muted-foreground"><tr>{["#", "Empresa", "1ª resposta", "Atendimento", "Nota", "Parecer", ""].map((h, i) => <th className="px-4 py-3 font-medium" key={i}>{h}</th>)}</tr></thead><tbody>{ranked.map((r, i) => <tr key={r.message_id} className="border-t"><td className="px-4 py-4 text-muted-foreground">{i + 1}</td><td className="px-4 py-4"><p className="font-semibold">{r.contact_name ?? r.phone}</p><p className="text-xs text-muted-foreground">{r.phone}</p></td><td className="px-4 py-4 font-mono">{formatDuration(r.response_seconds)}</td><td className="px-4 py-4">{OUTCOME_LABEL[auditOutcome(r)]}</td><td className="px-4 py-4 font-bold text-primary">{r.score == null ? "—" : `${r.score}/10`}</td><td className="max-w-xs px-4 py-4"><p className="line-clamp-2 text-muted-foreground">{r.summary ?? "—"}</p></td><td className="px-4 py-4"><Button variant="ghost" size="icon" title="Ver atendimento" aria-label={`Ver atendimento de ${r.contact_name ?? r.phone}`} onClick={() => setDetail(r)}><Eye className="size-4" /></Button></td></tr>)}</tbody></table>{!ranked.length && <p className="p-8 text-center text-muted-foreground">Nenhum resultado encontrado.</p>}</div>
    <Dialog open={!!detail} onOpenChange={(open) => { if (!open) setDetail(null); }}><DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto"><DialogHeader><DialogTitle>{detail?.contact_name ?? detail?.phone}</DialogTitle><DialogDescription>Histórico e avaliação de atendimento · horário de Belém</DialogDescription></DialogHeader>{detail && <Detail row={detail} />}</DialogContent></Dialog>
  </>;
}

function Detail({ row }: { row: AuditRow }) {
  const info = businessInfo(row.details);
  return <div className="space-y-5 text-sm"><dl className="grid grid-cols-2 gap-3"><div><dt className="text-muted-foreground">Telefone</dt><dd>{row.phone}</dd></div><div><dt className="text-muted-foreground">1ª resposta</dt><dd>{formatDuration(row.response_seconds)}</dd></div>{Object.entries({ Categoria: info.category, Endereço: info.address, "Nota Google": info.rating, Avaliações: info.reviews, Site: info.website }).filter(([, v]) => v).map(([k, v]) => <div key={k} className="col-span-2"><dt className="text-muted-foreground">{k}</dt><dd className="break-words">{v}</dd></div>)}</dl><div><h3 className="font-semibold">Mensagem enviada</h3><p className="mt-2 whitespace-pre-wrap break-words">{row.body}</p></div><div><h3 className="font-semibold">Respostas da empresa</h3><p className="mt-2 whitespace-pre-wrap break-words">{row.transcript ?? "Nenhuma resposta registrada."}</p></div><div><h3 className="font-semibold">Parecer · {row.score == null ? "Sem avaliação" : `${row.score}/10`}</h3><p className="mt-2 break-words">{row.summary ?? "Aguardando avaliação."}</p></div>{row.improvements && <div><h3 className="font-semibold">Pontos de melhoria</h3><p className="mt-2 break-words">{row.improvements}</p></div>}</div>;
}
function Metric({ label, value, info }: { label: string; value: string; info?: string }) { return <div><p className="flex items-center gap-1 text-xs text-muted-foreground">{label}{info && <InfoTip>{info}</InfoTip>}</p><p className="mt-2 text-2xl font-bold">{value}</p></div>; }
function Loading() { return <div className="flex items-center gap-2 py-8 text-muted-foreground"><Loader2 className="size-5 animate-spin" /> Carregando auditoria…</div>; }