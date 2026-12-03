import { createFileRoute, Link } from "@tanstack/react-router";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Pause, Play, Plus, X, Loader2, Wand2, Filter, MessageSquareReply, CheckCheck, Eye, Clock } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { generateVariations } from "@/lib/ai.functions";
import { TemplatePreview } from "@/components/app/TemplatePreview";
import { InfoTip, DisabledReason } from "@/components/app/InfoTip";
import { supabase } from "@/integrations/supabase/client";
import { useWorkspace } from "@/lib/workspace";
import { render } from "@/lib/spintax";
import { extractFirstName } from "@/lib/contact-name";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import { campaignReportQuery, useCampaignMetricsLive } from "@/lib/campaign-report";
import { CampaignPerformance } from "@/components/app/CampaignPerformance";
import { formatReplyRate } from "@/lib/reply-rate";
import { CampaignAuditPanel } from "@/components/app/CampaignAuditPanel";

export const Route = createFileRoute("/_authenticated/_app/campanhas")({
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { title: "Campanhas — ZapPilot" },
      { name: "description", content: "Envios em massa com fila anti-banimento e acompanhamento em tempo real." },
      { property: "og:title", content: "Campanhas — ZapPilot" },
      { property: "og:description", content: "Envios em massa com fila anti-banimento e acompanhamento em tempo real." },
    ],
  }),
  component: CampanhasPage,
});

const ST: Record<string, string> = { draft: "Rascunho", running: "Enviando", paused: "Pausada", completed: "Concluída", cancelled: "Cancelada" };
const DAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const blank = { kind: "prospeccao" as "prospeccao" | "cliente_oculto", name: "", list_id: "", body: "", min_interval_s: 15, max_interval_s: 45, batch_size: 20, batch_pause_min: 3, batch_pause_max: 8, daily_limit: 20, window_start: 8, window_end: 19, window_days: [1, 2, 3, 4, 5, 6], dedupe_days: 7 };

function CampanhasPage() {
  const { current } = useWorkspace();
  const ws = current?.workspace.id ?? "";
  const qc = useQueryClient();
  const live = useCampaignMetricsLive(ws);
  const report = useQuery(campaignReportQuery(ws));
  const [form, setForm] = useState<typeof blank | null>(null);
  const [busy, setBusy] = useState(false);
  const camps = useQuery({ queryKey: ["campaigns", ws], enabled: !!ws, refetchInterval: 15000,
    queryFn: async () => (await supabase.from("campaigns").select("*").eq("workspace_id", ws).order("created_at", { ascending: false })).data ?? [] });
  const lists = useQuery({ queryKey: ["lists-simple", ws], enabled: !!ws, queryFn: async () => (await supabase.from("contact_lists").select("id,name").eq("workspace_id", ws)).data ?? [] });
  const tpls = useQuery({ queryKey: ["templates", ws], enabled: !!ws, queryFn: async () => ((await supabase.from("templates").select("*").eq("workspace_id", ws).neq("category", "autopilot")).data ?? []).filter((template) => template.category !== "maps_job") });
  const campaignTemplates = (tpls.data ?? []).filter((template) => form?.kind === "cliente_oculto"
    ? template.category === "cliente_oculto"
    : template.category !== "cliente_oculto");

  const [segmentingId, setSegmentingId] = useState<string | null>(null);

  async function segmentRepliers(camp: { id: string; name: string }) {
    if (!ws) return;
    setSegmentingId(camp.id);
    try {
      const { data: repliedMsgs, error: repliedError } = await supabase.rpc("campaign_reply_contacts", { _ws: ws });
      if (repliedError) throw repliedError;
      const contactIds = Array.from(
        new Set((repliedMsgs ?? []).filter((m) => m.campaign_id === camp.id).map((m) => m.contact_id))
      ).filter((id): id is string => typeof id === "string");

      if (contactIds.length === 0) {
        toast.info("Ainda não há respostas registradas para esta campanha.");
        return;
      }

      const listName = `Respondentes: ${camp.name.slice(0, 25)}`;
      const { data: newList, error: listErr } = await supabase
        .from("contact_lists")
        .insert({ workspace_id: ws, name: listName })
        .select("id")
        .single();

      if (listErr) throw listErr;
      if (!newList) throw new Error("Não foi possível criar a lista.");

      const members = contactIds.map((cid) => ({ workspace_id: ws, list_id: newList.id, contact_id: cid }));
      const { error: memErr } = await supabase.from("contact_list_members").insert(members);
      if (memErr) throw memErr;

      toast.success(`Lista "${listName}" criada com ${contactIds.length} contatos engajados!`);
      qc.invalidateQueries({ queryKey: ["lists-simple", ws] });
      qc.invalidateQueries({ queryKey: ["contact_lists", ws] });
    } catch (err: any) {
      toast.error(err?.message ?? "Falha ao segmentar contatos.");
    } finally {
      setSegmentingId(null);
    }
  }
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["campaigns", ws] });
    void qc.invalidateQueries({ queryKey: ["campaign_report", ws] });
  };
  const num = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement>) => form && setForm({ ...form, [k]: Number(e.target.value) });

  async function create() {
    if (!form || !form.name || !form.list_id || !form.body) { toast.error("Preencha nome, lista e mensagem."); return; }
    setBusy(true);
    try {
      const { data: mem } = await supabase.from("contact_list_members").select("contacts(id,name,phone,city,opt_in,status,custom_fields)").eq("list_id", form.list_id);
      const totalInList = mem?.length ?? 0;
      if (!totalInList) { toast.error("A lista selecionada está vazia."); return; }

      // 1. Deduplicação por dias (filtro temporal recente)
      const since = new Date(Date.now() - form.dedupe_days * 86400_000).toISOString();
      const { data: recent } = await supabase.from("campaign_messages").select("phone").eq("workspace_id", ws).eq("status", "sent").gte("sent_at", since);
      const recentPhones = new Set((recent ?? []).map((r) => r.phone));

      // 2. Anti-repetição da MESMA mensagem (Deduplicação de conteúdo histórico)
      // Normaliza o template base (sem spintax e pontuação excessiva) para comparar conteúdo essencial
      const normalizeText = (t: string) => t.toLowerCase().replace(/\{[^}]+\}/g, "").replace(/\s+/g, " ").trim();
      const currentNormBody = normalizeText(form.body);

      // Busca mensagens enviadas a esses contatos com o mesmo corpo base
      const { data: sameBodyMsgs } = await supabase
        .from("campaign_messages")
        .select("phone, body")
        .eq("workspace_id", ws)
        .eq("status", "sent");

      const sameBodyPhones = new Set(
        (sameBodyMsgs ?? [])
          .filter((m) => normalizeText(m.body) === currentNormBody)
          .map((m) => m.phone)
      );

      const seen = new Set<string>();
      let filteredByRecent = 0;
      let filteredBySameBody = 0;
      let filteredByOptIn = 0;

      const contacts = (mem ?? []).map((m) => m.contacts).filter((c): c is NonNullable<typeof c> => {
        if (!c || c.status !== "active") return false;
        if (!c.opt_in) { filteredByOptIn++; return false; }
        if (seen.has(c.phone)) return false;
        seen.add(c.phone);

        if (recentPhones.has(c.phone)) {
          filteredByRecent++;
          return false;
        }

        if (sameBodyPhones.has(c.phone)) {
          filteredBySameBody++;
          return false;
        }

        return true;
      });

      if (!contacts.length) {
        let msg = "Nenhum contato elegível para envio.";
        if (filteredBySameBody > 0) {
          msg = `${filteredBySameBody} contato(s) já receberam essa mesma mensagem anteriormente. Altere o texto ou use spintax.`;
        } else if (filteredByRecent > 0) {
          msg = `${filteredByRecent} contato(s) já receberam disparo nos últimos ${form.dedupe_days} dias.`;
        } else if (filteredByOptIn > 0) {
          msg = `${filteredByOptIn} contato(s) ignorados por falta de opt-in (LGPD).`;
        }
        toast.error(msg);
        return;
      }

      const { name, list_id, body, kind, ...rules } = form;
      const { data: camp, error } = await supabase.from("campaigns").insert({ workspace_id: ws, name, kind, list_id, body, ...rules, total: contacts.length, status: "draft" }).select("id").single();
      if (error || !camp) throw error;
      if (kind === "cliente_oculto") {
        // Persist the campaign marker and audit record in the existing contact JSONB field.
        for (let i = 0; i < contacts.length; i += 40) {
          const updates = await Promise.all(contacts.slice(i, i + 40).map(async (contact) => {
            const fields = contact.custom_fields && typeof contact.custom_fields === "object" && !Array.isArray(contact.custom_fields)
              ? contact.custom_fields as Record<string, unknown> : {};
            const audits = fields["zappilot_audit"] && typeof fields["zappilot_audit"] === "object" && !Array.isArray(fields["zappilot_audit"])
              ? fields["zappilot_audit"] as Record<string, unknown> : {};
            const { error: updateError } = await supabase.from("contacts")
              .update({ custom_fields: { ...fields, ["zappilot_audit"]: { ...audits, [camp.id]: { campaign_type: "CLIENTE_OCULTO" } } } as never })
              .eq("workspace_id", ws).eq("id", contact.id);
            return updateError;
          }));
          const failedUpdate = updates.find(Boolean);
          if (failedUpdate) throw failedUpdate;
        }
      }
      const rows = contacts.map((c) => ({
        workspace_id: ws,
        campaign_id: camp.id,
        contact_id: c.id,
        phone: c.phone,
        body: render(body, {
          ...((c.custom_fields ?? {}) as Record<string, string>),
          nome: extractFirstName(c.name),
          cidade: c.city,
        }),
      }));
      for (let i = 0; i < rows.length; i += 500) { const { error: e } = await supabase.from("campaign_messages").insert(rows.slice(i, i + 500)); if (e) throw e; }
      
      let feedback = `Campanha criada com ${contacts.length} contatos elegíveis!`;
      if (filteredByRecent > 0 || filteredBySameBody > 0) {
        feedback += ` (${filteredByRecent} ignorados por envio recente, ${filteredBySameBody} por mensagem idêntica).`;
      }
      toast.success(feedback);
      setForm(null);
      refresh();
    } catch (e: any) { toast.error(e?.message ?? "Erro ao criar campanha."); } finally { setBusy(false); }
  }
  async function setStatus(id: string, status: "running" | "paused" | "cancelled") {
    await supabase.from("campaigns").update({ status, pause_reason: null }).eq("id", id); refresh();
  }

  return (
    <>
      <PageHeader eyebrow="Disparos" title="Campanhas" description="Envio um a um, com intervalos aleatórios, pausas, limite diário e horário permitido (horário de Belém)." />
      {!form && <Button className="mb-4" onClick={() => setForm({ ...blank })}><Plus /> Nova campanha</Button>}
      {form && (
        <section className="glass mb-6 grid gap-6 rounded-3xl p-6 lg:grid-cols-2">
          <div className="space-y-3">
            <div className="flex items-center gap-1 text-sm font-semibold">Tipo de campanha<InfoTip>Cliente Oculto mede tempo de resposta e qualidade do atendimento. O piloto automático não responde às empresas auditadas. Consentimento e regras de envio continuam obrigatórios.</InfoTip></div>
            <Select value={form.kind} onValueChange={(kind) => setForm({ ...form, kind: kind as typeof blank.kind })}><SelectTrigger aria-label="Tipo de campanha"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="prospeccao">Prospecção</SelectItem><SelectItem value="cliente_oculto">Cliente Oculto / Auditoria</SelectItem></SelectContent></Select>
            <Input placeholder="Nome da campanha" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <select className="h-10 w-full rounded-xl border bg-background px-3 text-sm" value={form.list_id} onChange={(e) => setForm({ ...form, list_id: e.target.value })}>
              <option value="">Escolha a lista de contatos…</option>
              {lists.data?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
            <select className="h-10 w-full rounded-xl border bg-background px-3 text-sm" value="" onChange={(e) => { const t = tpls.data?.find((x) => x.id === e.target.value); if (t) setForm({ ...form, body: t.body }); }}>
              <option value="">Usar um template…</option>
              {campaignTemplates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            {form.kind === "cliente_oculto" && campaignTemplates.length === 0 && <p className="text-xs text-muted-foreground">Ainda não há modelos de auditoria. Adicione os modelos prontos em <Link to="/templates" className="font-semibold text-primary underline">Templates</Link>.</p>}
            <Textarea rows={6} placeholder="{Olá|Oi} {{nome}}…" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
            <AiWriter ws={ws} onPick={(body) => setForm({ ...form, body })} />
            {form.body && <TemplatePreview body={form.body} />}
          </div>
          <div className="space-y-3 text-sm">
            <p className="font-semibold">Regras de envio (anti-banimento)</p>
            <Row label="Intervalo entre mensagens (s)"><Input type="number" value={form.min_interval_s} onChange={num("min_interval_s")} /> a <Input type="number" value={form.max_interval_s} onChange={num("max_interval_s")} /></Row>
            <Row label="Pausa a cada (mensagens)"><Input type="number" value={form.batch_size} onChange={num("batch_size")} /></Row>
            <Row label="Duração da pausa (min)"><Input type="number" value={form.batch_pause_min} onChange={num("batch_pause_min")} /> a <Input type="number" value={form.batch_pause_max} onChange={num("batch_pause_max")} /></Row>
            <Row label="Limite diário do número"><Input type="number" value={form.daily_limit} onChange={num("daily_limit")} /></Row>
            <Row label="Horário permitido (h)"><Input type="number" value={form.window_start} onChange={num("window_start")} /> às <Input type="number" value={form.window_end} onChange={num("window_end")} /></Row>
            <div className="flex flex-wrap gap-1">{DAYS.map((d, i) => (
              <Button key={d} size="sm" variant={form.window_days.includes(i) ? "default" : "outline"} onClick={() => setForm({ ...form, window_days: form.window_days.includes(i) ? form.window_days.filter((x) => x !== i) : [...form.window_days, i] })}>{d}</Button>
            ))}</div>
            <Row label="Não repetir contato por (dias)"><Input type="number" value={form.dedupe_days} onChange={num("dedupe_days")} /></Row>
            <p className="text-xs text-muted-foreground">Número novo? Comece com 20/dia e aumente aos poucos. Só entram contatos com opt-in. A campanha pausa sozinha se as falhas passarem de 15% ou o número desconectar.</p>
            <div className="flex gap-2"><Button disabled={busy} onClick={create}>{busy && <Loader2 className="animate-spin" />} Criar campanha</Button><Button variant="ghost" onClick={() => setForm(null)}>Cancelar</Button></div>
          </div>
        </section>
      )}
      <CampaignPerformance workspaceId={ws} live={live} />
      <div className="grid gap-4">
        {camps.data?.length === 0 && !form && <p className="text-muted-foreground">Nenhuma campanha ainda.</p>}
        {camps.data?.map((c) => {
          const isAuditCampaign = c.kind === "cliente_oculto";
          const displayName = c.name;
          const m = report.data?.campaigns.find((row) => row.id === c.id);
          const queued = m?.queued ?? Math.max(0, c.total - (c.sent + c.failed));
          const sent = m?.sent ?? c.sent;
          const delivered = m?.delivered ?? "—";
          const read = m?.read ?? "—";
          const replied = m?.repliers ?? "—";
          const convRate = m ? formatReplyRate(m.contacted, m.repliers) : "—";
          const isSegmenting = segmentingId === c.id;

          return (
            <article key={c.id} className="glass rounded-3xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-bold text-base">{c.name}</h3>
                  {c.kind === "cliente_oculto" && <Link to="/auditoria" className="text-xs font-semibold text-primary hover:underline">Cliente Oculto · Ver auditoria</Link>}
                  <p className="text-xs text-muted-foreground">Lista: {m?.list_name ?? lists.data?.find((l) => l.id === c.list_id)?.name ?? "Sem lista"}</p>
                  <p className="text-xs text-muted-foreground">{ST[c.status]}{c.pause_reason ? ` — ${c.pause_reason}` : ""}</p>
                  {isAuditCampaign && <span className="mt-1 inline-flex rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">CLIENTE OCULTO</span>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <DisabledReason reason={isSegmenting ? "Criando a lista de respondentes…" : busy ? "Aguarde a operação atual." : !m || m.repliers === 0 ? "A lista fica disponível quando houver respostas após o disparo." : null}><Button
                    size="sm"
                    variant="outline"
                    className="rounded-xl text-xs"
                    disabled={isSegmenting || busy || !m || m.repliers === 0}
                    onClick={() => segmentRepliers(c)}
                  >
                    {isSegmenting ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Filter className="mr-1.5 size-3.5 text-primary" />}
                    Segmentar quem respondeu
                  </Button></DisabledReason>
                  {(c.status === "draft" || c.status === "paused") && (
                    <Button size="sm" className="rounded-xl text-xs" onClick={() => setStatus(c.id, "running")}>
                      <Play className="mr-1 size-3.5" /> {c.status === "draft" ? "Iniciar" : "Continuar"}
                    </Button>
                  )}
                  {c.status === "running" && (
                    <Button size="sm" variant="outline" className="rounded-xl text-xs" onClick={() => setStatus(c.id, "paused")}>
                      <Pause className="mr-1 size-3.5" /> Pausar
                    </Button>
                  )}
                  {["draft", "running", "paused"].includes(c.status) && (
                    <Button size="sm" variant="ghost" className="rounded-xl text-xs text-muted-foreground hover:text-destructive" onClick={() => setStatus(c.id, "cancelled")}>
                      <X className="mr-1 size-3.5" /> Cancelar
                    </Button>
                  )}
                </div>
              </div>

              <Progress value={c.total ? ((c.sent + c.failed) / c.total) * 100 : 0} className="h-2 rounded-full" />

              {/* Funil Resumido da Campanha */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7 rounded-2xl bg-muted/25 p-3 text-xs">
                <div className="space-y-0.5">
                  <span className="text-muted-foreground flex items-center gap-1 text-[11px]"><Clock className="size-3" /> Fila</span>
                  <p className="font-bold text-foreground font-mono">{queued}</p>
                </div>
                <div className="space-y-0.5">
                  <span className="text-muted-foreground text-[11px]">Enviadas</span>
                  <p className="font-bold text-foreground font-mono">{sent}</p>
                </div>
                <div className="space-y-0.5">
                  <span className="text-muted-foreground text-[11px]">Contatos abordados</span>
                  <p className="font-bold text-foreground font-mono">{m?.contacted ?? "—"}</p>
                </div>
                <div className="space-y-0.5">
                  <span className="text-muted-foreground flex items-center gap-1 text-[11px]"><CheckCheck className="size-3" /> Entregues</span>
                  <p className="font-bold text-foreground font-mono">{delivered}</p>
                </div>
                <div className="space-y-0.5">
                  <span className="text-muted-foreground flex items-center gap-1 text-[11px]"><Eye className="size-3" /> Lidas</span>
                  <p className="font-bold text-foreground font-mono">{read}</p>
                </div>
                <div className="space-y-0.5">
                  <span className="text-muted-foreground flex items-center gap-1 text-[11px]"><MessageSquareReply className="size-3" /> Respostas</span>
                  <p className="font-bold text-primary font-mono">{replied}</p>
                </div>
                <div className="space-y-0.5">
                  <span className="text-muted-foreground text-[11px]">Taxa de resposta</span>
                  <p className="font-bold text-success font-mono">{convRate}</p>
                </div>
              </div>

              <p className="text-[11px] text-muted-foreground">
                Total planejado: {c.total} contatos · Falhas: {c.failed}
              </p>
              {isAuditCampaign && <CampaignAuditPanel workspaceId={ws} campaignId={c.id} campaignName={displayName} />}
            </article>
          );
        })}
      </div>
    </>
  );
}
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="flex flex-col items-start gap-2 sm:flex-row sm:items-center"><span className="sm:w-56 sm:shrink-0">{label}</span><span className="flex min-w-0 w-full flex-1 items-center gap-2">{children}</span></label>;
}

function AiWriter({ ws, onPick }: { ws: string; onPick: (body: string) => void }) {
  const gen = useServerFn(generateVariations);
  const [open, setOpen] = useState(false);
  const [objective, setObjective] = useState("");
  const [audience, setAudience] = useState("");
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ title: string; body: string }[]>([]);
  const reason = objective.trim().length < 3 ? "Descreva o objetivo da campanha." : audience.trim().length < 3 ? "Descreva o público que autorizou receber mensagens." : null;
  async function go() {
    setBusy(true);
    try {
      const r = await gen({ data: { workspaceId: ws, objective, audience } });
      if (r.error) toast.error(r.error); else setOut(r.variations);
    } catch { toast.error("Falha ao falar com a IA."); }
    setBusy(false);
  }
  if (!open) return <Button variant="outline" size="sm" onClick={() => setOpen(true)}><Wand2 /> Escrever com IA</Button>;
  return (
    <div className="space-y-2 rounded-2xl border p-3">
      <p className="flex items-center gap-1 text-sm font-semibold">Gerar variações com IA
        <InfoTip>A IA cria 3 mensagens diferentes, já com {"{{nome}}"} e variações {"{a|b}"}, em tom consultivo e sem prometer aprovação. Revise antes de usar.</InfoTip>
      </p>
      <Textarea rows={2} placeholder="Objetivo (ex.: oferecer análise gratuita de crédito consignado)" value={objective} onChange={(e) => setObjective(e.target.value)} />
      <Textarea rows={2} placeholder="Público que consentiu (ex.: aposentados do INSS em Belém que pediram simulação no site)" value={audience} onChange={(e) => setAudience(e.target.value)} />
      <div className="flex gap-2">
        <DisabledReason reason={reason}><Button size="sm" disabled={!!reason || busy} onClick={go}>{busy ? <Loader2 className="animate-spin" /> : <Wand2 />} Gerar 3 variações</Button></DisabledReason>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Fechar</Button>
      </div>
      {out.map((v, i) => (
        <div key={i} className="rounded-xl bg-muted/40 p-3 text-sm">
          <p className="mb-1 text-xs font-semibold text-primary">{v.title}</p>
          <p className="whitespace-pre-wrap">{v.body}</p>
          <Button className="mt-2" size="sm" variant="outline" onClick={() => onPick(v.body)}>Usar esta mensagem</Button>
        </div>
      ))}
    </div>
  );
}
