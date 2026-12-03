import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock3, Download, Loader2, MessageSquareText, Pencil, Star } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";

const AUDIT_KEY = "zappilot_audit";
const TYPES = ["ROBO_AUTOATENDIMENTO", "HUMANO", "MENSAGEM_AUSENCIA"] as const;
type AtendimentoTipo = (typeof TYPES)[number];
type AuditAssessment = {
  campaign_type?: "CLIENTE_OCULTO";
  response_time_seconds?: number | null;
  atendimento_tipo?: AtendimentoTipo;
  nota_qualidade?: number;
  parecer_ia?: string;
  assessed_at?: string;
};
type ContactSummary = { id: string; name: string | null; custom_fields: unknown };
type CampaignMessage = {
  contact_id: string | null;
  phone: string;
  status: string;
  sent_at: string | null;
  contacts: ContactSummary | null;
};
type Reply = { campaign_id: string; phone: string; contact_id: string | null; first_reply_at: string };
type AuditRow = CampaignMessage & { replyAt: string | null; responseSeconds: number | null; assessment: AuditAssessment | null };

const TYPE_LABEL: Record<AtendimentoTipo, string> = {
  ROBO_AUTOATENDIMENTO: "Robô / autoatendimento",
  HUMANO: "Humano",
  MENSAGEM_AUSENCIA: "Mensagem de ausência",
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function assessmentFor(customFields: unknown, campaignId: string): AuditAssessment | null {
  const root = record(record(customFields)[AUDIT_KEY]);
  const value = root[campaignId];
  return value && typeof value === "object" ? value as AuditAssessment : null;
}

function elapsedLabel(seconds: number | null) {
  if (seconds === null) return "—";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes ? `${hours}h ${remainingMinutes}min` : `${hours}h`;
}

function csvCell(value: unknown) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

export function CampaignAuditPanel({ workspaceId, campaignId, campaignName }: {
  workspaceId: string; campaignId: string; campaignName: string;
}) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<AuditRow | null>(null);
  const [tipo, setTipo] = useState<AtendimentoTipo>("HUMANO");
  const [nota, setNota] = useState("");
  const [parecer, setParecer] = useState("");
  const [saving, setSaving] = useState(false);
  const messages = useQuery({
    queryKey: ["campaign_audit_messages", workspaceId, campaignId],
    enabled: Boolean(workspaceId && campaignId),
    refetchInterval: 15000,
    queryFn: async (): Promise<CampaignMessage[]> => {
      const { data, error } = await supabase.from("campaign_messages")
        .select("contact_id,phone,status,sent_at,contacts(id,name,custom_fields)")
        .eq("workspace_id", workspaceId).eq("campaign_id", campaignId).order("created_at");
      if (error) throw error;
      return (data ?? []) as unknown as CampaignMessage[];
    },
  });
  const replies = useQuery({
    queryKey: ["campaign_audit_replies", workspaceId, campaignId],
    enabled: Boolean(workspaceId && campaignId),
    refetchInterval: 15000,
    queryFn: async (): Promise<Reply[]> => {
      const { data, error } = await supabase.rpc("campaign_reply_contacts", { _ws: workspaceId });
      if (error) throw error;
      return ((data ?? []) as Reply[]).filter((reply) => reply.campaign_id === campaignId);
    },
  });

  const rows = useMemo<AuditRow[]>(() => {
    const replyByContact = new Map<string, Reply>();
    const replyByPhone = new Map<string, Reply>();
    for (const reply of replies.data ?? []) {
      if (reply.contact_id) replyByContact.set(reply.contact_id, reply);
      replyByPhone.set(reply.phone, reply);
    }
    return (messages.data ?? []).map((message) => {
      const reply = (message.contact_id && replyByContact.get(message.contact_id)) || replyByPhone.get(message.phone);
      const computed = message.sent_at && reply?.first_reply_at
        ? Math.max(0, Math.round((Date.parse(reply.first_reply_at) - Date.parse(message.sent_at)) / 1000))
        : null;
      const assessment = assessmentFor(message.contacts?.custom_fields, campaignId);
      return {
        ...message,
        replyAt: reply?.first_reply_at ?? null,
        responseSeconds: assessment?.response_time_seconds ?? computed,
        assessment,
      };
    });
  }, [messages.data, replies.data, campaignId]);

  const repliedRows = rows.filter((row) => row.replyAt || row.assessment?.response_time_seconds !== undefined && row.assessment?.response_time_seconds !== null);
  const avgSeconds = repliedRows.length
    ? Math.round(repliedRows.reduce((sum, row) => sum + (row.responseSeconds ?? 0), 0) / repliedRows.length)
    : null;
  const ratedRows = rows.filter((row) => typeof row.assessment?.nota_qualidade === "number");
  const avgScore = ratedRows.length
    ? (ratedRows.reduce((sum, row) => sum + (row.assessment?.nota_qualidade ?? 0), 0) / ratedRows.length).toFixed(1)
    : "—";

  function edit(row: AuditRow) {
    setEditing(row);
    setTipo(row.assessment?.atendimento_tipo ?? "HUMANO");
    setNota(row.assessment?.nota_qualidade?.toString() ?? "");
    setParecer(row.assessment?.parecer_ia ?? "");
  }

  async function saveAssessment() {
    if (!editing?.contact_id || !editing.contacts || !workspaceId) return;
    const score = Number(nota);
    if (!Number.isInteger(score) || score < 1 || score > 10) {
      toast.error("A nota deve ser um número inteiro de 1 a 10.");
      return;
    }
    const sentenceCount = parecer.split(/[.!?]+/).map((sentence) => sentence.trim()).filter(Boolean).length;
    if (!parecer.trim() || sentenceCount > 3) {
      toast.error("Informe um parecer de até 3 frases.");
      return;
    }
    setSaving(true);
    try {
      const fields = record(editing.contacts.custom_fields);
      const audit = record(fields[AUDIT_KEY]);
      const current = assessmentFor(fields, campaignId) ?? {};
      const next = {
        ...fields,
        [AUDIT_KEY]: {
          ...audit,
          [campaignId]: {
            ...current,
            campaign_type: "CLIENTE_OCULTO",
            response_time_seconds: editing.responseSeconds,
            atendimento_tipo: tipo,
            nota_qualidade: score,
            parecer_ia: parecer.trim(),
            assessed_at: new Date().toISOString(),
          },
        },
      };
      const { error } = await supabase.from("contacts").update({ custom_fields: next as never })
        .eq("workspace_id", workspaceId).eq("id", editing.contact_id);
      if (error) throw error;
      toast.success("Avaliação salva nos campos personalizados do contato.");
      setEditing(null);
      await qc.invalidateQueries({ queryKey: ["campaign_audit_messages", workspaceId, campaignId] });
    } catch (error) {
      toast.error("Não foi possível salvar a avaliação.", { description: (error as Error).message });
    } finally {
      setSaving(false);
    }
  }

  function exportCsv() {
    const header = ["empresa", "telefone", "status_resposta", "tempo_primeira_resposta_segundos", "tipo_atendimento", "nota_qualidade", "parecer"];
    const data = rows.map((row) => [
      row.contacts?.name ?? "", row.phone, row.replyAt ? "Respondida" : row.status === "sent" ? "Aguardando resposta" : row.status,
      row.responseSeconds ?? "", row.assessment?.atendimento_tipo ? TYPE_LABEL[row.assessment.atendimento_tipo] : "",
      row.assessment?.nota_qualidade ?? "", row.assessment?.parecer_ia ?? "",
    ]);
    const csv = [header, ...data].map((line) => line.map(csvCell).join(";")).join("\r\n");
    const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `auditoria-${campaignName.trim().replace(/[^\p{L}\p{N}-]+/gu, "-").toLowerCase() || campaignId}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="space-y-4 rounded-2xl border border-primary/20 bg-primary/5 p-4" aria-label="Auditoria de atendimento">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="flex items-center gap-2 font-bold"><MessageSquareText className="size-4 text-primary" /> Auditoria de Atendimento</h4>
          <p className="mt-1 text-xs text-muted-foreground">SLA calculado com o primeiro retorno atribuído à campanha. Avaliações são salvas em contacts.custom_fields.</p>
        </div>
        <Button size="sm" variant="outline" onClick={exportCsv} disabled={!rows.length}><Download className="mr-1.5 size-3.5" /> Exportar CSV</Button>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Metric label="Empresas" value={rows.length} />
        <Metric label="Responderam" value={`${repliedRows.length}/${rows.length}`} />
        <Metric label="SLA médio" value={elapsedLabel(avgSeconds)} icon={<Clock3 className="size-3.5" />} />
        <Metric label="Nota média" value={avgScore} icon={<Star className="size-3.5" />} />
      </div>

      {messages.isLoading || replies.isLoading ? (
        <p className="flex items-center gap-2 py-4 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Carregando respostas da campanha…</p>
      ) : messages.error || replies.error ? (
        <p className="rounded-xl border border-destructive/30 p-3 text-sm text-destructive">Não foi possível carregar os dados desta auditoria.</p>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">Esta campanha ainda não tem contatos na fila.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border/60">
          <table className="w-full min-w-[820px] text-left text-xs">
            <thead className="bg-muted/50 text-muted-foreground"><tr>
              <th className="p-3">Empresa</th><th className="p-3">Resposta</th><th className="p-3">SLA</th><th className="p-3">Nota IA</th><th className="p-3">Atendimento</th><th className="p-3">Parecer</th><th className="p-3">Ação</th>
            </tr></thead>
            <tbody>
              {rows.map((row, index) => {
                const responseStatus = row.replyAt ? "Respondida" : row.status === "sent" ? "Aguardando" : row.status === "failed" ? "Falha no envio" : "Na fila";
                return <tr key={`${row.phone}-${index}`} className="border-t border-border/50 align-top">
                  <td className="p-3"><b>{row.contacts?.name || row.phone}</b><div className="mt-0.5 text-muted-foreground">{row.phone}</div></td>
                  <td className="p-3">{responseStatus}</td>
                  <td className="p-3 font-mono">{elapsedLabel(row.responseSeconds)}</td>
                  <td className="p-3">{row.assessment?.nota_qualidade ?? "—"}</td>
                  <td className="p-3">{row.assessment?.atendimento_tipo ? TYPE_LABEL[row.assessment.atendimento_tipo] : "—"}</td>
                  <td className="max-w-[240px] whitespace-normal p-3 text-muted-foreground">{row.assessment?.parecer_ia ?? "Pendente"}</td>
                  <td className="p-3"><Button size="sm" variant="ghost" disabled={!row.contacts || !row.contact_id || !row.replyAt} onClick={() => edit(row)}><Pencil className="mr-1 size-3" /> Avaliar</Button></td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-[11px] text-muted-foreground">A resposta recebida pelo webhook é avaliada automaticamente pelo gateway de IA e salva em contacts.custom_fields. Se a IA estiver indisponível, use Avaliar para registrar o parecer manualmente.</p>

      <Dialog open={!!editing} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Avaliar atendimento</DialogTitle>
            <DialogDescription>{editing?.contacts?.name || editing?.phone} · primeira resposta em {elapsedLabel(editing?.responseSeconds ?? null)}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-2"><Label>Tipo de atendimento</Label><select className="h-10 w-full rounded-xl border bg-background px-3 text-sm" value={tipo} onChange={(event) => setTipo(event.target.value as AtendimentoTipo)}>{TYPES.map((value) => <option key={value} value={value}>{TYPE_LABEL[value]}</option>)}</select></div>
              <div className="space-y-2"><Label htmlFor="audit-score">Nota de qualidade (1–10)</Label><Input id="audit-score" type="number" min={1} max={10} step={1} value={nota} onChange={(event) => setNota(event.target.value)} /></div>
            </div>
            <div className="space-y-2"><Label htmlFor="audit-opinion">Parecer IA (até 3 frases)</Label><Textarea id="audit-opinion" rows={4} maxLength={700} value={parecer} onChange={(event) => setParecer(event.target.value)} placeholder="Registre cordialidade, clareza, condução e pontos de melhoria…" /><p className="text-right text-[11px] text-muted-foreground">{parecer.split(/[.!?]+/).map((sentence) => sentence.trim()).filter(Boolean).length}/3 frases</p></div>
          </div>
          <DialogFooter><Button variant="outline" onClick={() => setEditing(null)}>Cancelar</Button><Button onClick={saveAssessment} disabled={saving || !nota || !parecer.trim()}>{saving && <Loader2 className="mr-2 size-4 animate-spin" />}Salvar avaliação</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function Metric({ label, value, icon }: { label: string; value: string | number; icon?: React.ReactNode }) {
  return <div className="rounded-xl border border-border/60 bg-card/60 p-3"><span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">{icon}{label}</span><b className="mt-1 block font-mono text-lg">{value}</b></div>;
}
