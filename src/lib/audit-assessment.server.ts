import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { aiObject } from "@/lib/ai/gateway.server";

const auditResult = z.object({
  atendimento_tipo: z.enum(["ROBO_AUTOATENDIMENTO", "HUMANO", "MENSAGEM_AUSENCIA"]),
  nota_qualidade: z.number().int().min(1).max(10),
  parecer_ia: z.string().trim().min(1).max(700),
});

const AUDIT_KEY = "zappilot_audit";
function object(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
}
function phoneKey(value: string): string {
  const phone = value.replace(/\D/g, "");
  return /^55\d{2}9[6-9]\d{7}$/.test(phone) ? phone.slice(0, 4) + phone.slice(5) : phone;
}

/** Associates an inbound WhatsApp reply to previously sent hidden-customer campaigns and assesses it. */
export async function assessAuditReply(params: {
  workspaceId: string;
  phone: string;
  contactId: string;
  replyAt: string;
  replyText: string;
}): Promise<void> {
  const { workspaceId, phone, contactId, replyAt, replyText } = params;
  const { data: contact, error: contactError } = await supabaseAdmin
    .from("contacts").select("custom_fields").eq("workspace_id", workspaceId).eq("id", contactId).maybeSingle();
  if (contactError || !contact) return;

  const fields = object(contact.custom_fields);
  const auditMap = object(fields[AUDIT_KEY]);
  const auditCampaignIds = Object.entries(auditMap)
    .filter(([, value]) => object(value)["campaign_type"] === "CLIENTE_OCULTO")
    .map(([campaignId]) => campaignId);
  if (!auditCampaignIds.length) return;

  const { data: replies, error: replyError } = await supabaseAdmin.rpc("campaign_reply_contacts", { _ws: workspaceId });
  if (replyError || !replies?.length) return;

  for (const reply of replies) {
    if (!auditCampaignIds.includes(reply.campaign_id) || reply.contact_id !== contactId) continue;
    const existing = object(auditMap[reply.campaign_id]);
    if (existing["nota_qualidade"] && existing["parecer_ia"]) continue;

    const { data: sent, error: sentError } = await supabaseAdmin.from("campaign_messages")
      .select("sent_at,phone")
      .eq("workspace_id", workspaceId).eq("campaign_id", reply.campaign_id)
      .eq("contact_id", contactId).eq("status", "sent").not("sent_at", "is", null);
    if (sentError || !sent?.length) continue;
    const message = sent.find((row) => phoneKey(row.phone) === phoneKey(phone));
    if (!message?.sent_at) continue;

    const firstReplyAt = reply.first_reply_at ?? replyAt;
    const responseSeconds = Math.max(0, Math.round((Date.parse(firstReplyAt) - Date.parse(message.sent_at)) / 1000));
    const { data: firstInbound } = await supabaseAdmin.from("wa_messages").select("body")
      .eq("workspace_id", workspaceId).eq("contact_id", contactId).eq("direction", "in")
      .gte("created_at", message.sent_at).lte("created_at", firstReplyAt)
      .order("created_at", { ascending: true }).limit(1).maybeSingle();
    const { data: evaluation, error: aiError } = await aiObject(auditResult,
      "Você avalia atendimento comercial recebido por uma empresa em auditoria de cliente oculto. Classifique como ROBO_AUTOATENDIMENTO se houver sinais claros de bot/menu/resposta automatizada; MENSAGEM_AUSENCIA para aviso de fechado/indisponível/retorno posterior; HUMANO para atendimento conversacional. Nota inteira 1–10 considerando cordialidade, clareza, condução e rapidez: <1 min excelente, até 5 min bom, até 1 h mediano, acima disso penalize progressivamente sem deixar o tempo ser o único fator. Parecer em português brasileiro, no máximo 3 frases, citando pontos fortes e melhoria quando aplicável.",
      `Tempo até primeira resposta: ${responseSeconds} segundos.\nMensagem recebida: """${(firstInbound?.body ?? replyText).slice(0, 4000)}"""`)
      .then((value) => ({ data: value, error: null }))
      .catch((error: unknown) => ({ data: null, error }));
    if (aiError || !evaluation) {
      console.error("Audit AI assessment failed:", aiError);
      continue;
    }
    const opinion = evaluation.parecer_ia.split(/(?<=[.!?])\s+/).slice(0, 3).join(" ").slice(0, 700);

    const nextAudit = {
      ...existing,
      campaign_type: "CLIENTE_OCULTO",
      response_time_seconds: responseSeconds,
      atendimento_tipo: evaluation.atendimento_tipo,
      nota_qualidade: evaluation.nota_qualidade,
      parecer_ia: opinion,
      assessed_at: new Date().toISOString(),
    };
    const { error: saveError } = await supabaseAdmin.from("contacts").update({ custom_fields: { ...fields, [AUDIT_KEY]: { ...auditMap, [reply.campaign_id]: nextAudit } } })
      .eq("workspace_id", workspaceId).eq("id", contactId);
    if (saveError) throw saveError;
    auditMap[reply.campaign_id] = nextAudit;
  }
}
