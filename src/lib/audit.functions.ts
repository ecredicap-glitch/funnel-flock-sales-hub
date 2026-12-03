import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const evalOut = z.object({
  attendance_type: z.enum(["robo", "humano", "misto"]),
  score: z.number(),
  summary: z.string(),
  improvements: z.string(),
});

const SYSTEM = `Você é um avaliador de "cliente oculto" que analisa o atendimento de empresas pelo WhatsApp, em português do Brasil.
Recebe a mensagem que um cliente enviou, o tempo até a primeira resposta e as respostas da empresa (com horário de Belém).
attendance_type: "robo" se só houve respostas automáticas (menu numerado, saudação padrão, mensagem de ausência, resposta em poucos segundos sem tratar o pedido); "humano" se uma pessoa tratou o pedido; "misto" se houve automático seguido de pessoa.
score: inteiro de 0 a 10 considerando agilidade (até 5 min é ótimo, mais de 1h é ruim), cordialidade, clareza, se respondeu de fato ao pedido e se conduziu para a venda/próximo passo.
summary: parecer objetivo de 1 a 2 frases. improvements: 1 a 2 frases com o principal ponto de melhoria. Seja justo e não invente fatos que não estão nas mensagens.`;

export const evaluateAuditCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ workspaceId: z.string().uuid(), campaignId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<{ evaluated: number; remaining: number; error?: string }> => {
    const sb = context.supabase;
    const { data: camp } = await sb.from("campaigns").select("id,name").eq("id", data.campaignId).eq("workspace_id", data.workspaceId).maybeSingle();
    if (!camp) throw new Error("Campanha não encontrada.");
    const { data: rows, error } = await sb.rpc("audit_results", { _campaign: camp.id });
    if (error) throw new Error("Não foi possível ler as respostas.");
    const pending = (rows ?? []).filter((r) => r.first_reply_at && !r.evaluated_at);
    const batch = pending.slice(0, 6);
    const { aiObject, AiError } = await import("./ai/gateway.server");
    let evaluated = 0;
    let lastError: string | undefined;
    await Promise.all(batch.map(async (r) => {
      try {
        const d = (r.details ?? {}) as Record<string, unknown>;
        const extra = Object.entries(d).filter(([, v]) => String(v ?? "").trim()).slice(0, 12).map(([k, v]) => `${k}: ${String(v).slice(0, 200)}`).join("\n");
        const out = await aiObject(evalOut, SYSTEM,
          `Empresa: ${r.contact_name ?? r.phone}\n${extra}\n\nMensagem enviada pelo cliente oculto:\n"""${r.body}"""\n\nTempo até a primeira resposta: ${r.response_seconds ?? "?"} segundos.\n\nRespostas da empresa:\n"""${(r.transcript ?? "").slice(0, 6000)}"""`);
        const { error: e } = await sb.from("audit_evaluations").upsert({
          workspace_id: data.workspaceId,
          campaign_id: camp.id,
          campaign_message_id: r.message_id,
          attendance_type: out.attendance_type,
          score: Math.max(0, Math.min(10, Math.round(out.score))),
          summary: out.summary.slice(0, 1000),
          improvements: out.improvements.slice(0, 1000),
          evaluated_by: context.userId,
        }, { onConflict: "campaign_message_id" });
        if (e) throw e;
        evaluated++;
      } catch (e) {
        console.error("audit evaluation failed", e);
        lastError = e instanceof AiError ? e.message : "Falha ao avaliar algumas respostas.";
      }
    }));
    return { evaluated, remaining: pending.length - evaluated, ...(lastError ? { error: lastError } : {}) };
  });
