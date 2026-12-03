import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

const q = z.object({ ws: z.string().uuid(), t: z.string().length(64) });

export const Route = createFileRoute("/api/public/whatsapp/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const url = new URL(request.url);
        const p = q.safeParse({ ws: url.searchParams.get("ws"), t: url.searchParams.get("t") });
        if (!p.success) return new Response("bad request", { status: 400 });
        const { webhookToken, OPT_OUT } = await import("@/lib/wa-token.server");
        const expected = await webhookToken(p.data.ws);
        let diff = expected.length ^ p.data.t.length;
        for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ (p.data.t.charCodeAt(i) || 0);
        if (diff !== 0) return new Response("unauthorized", { status: 401 });

        const payload = (await request.json().catch(() => null)) as any;
        const event = String(payload?.event ?? "").toLowerCase().replace("_", ".");
        if (event !== "messages.upsert") return new Response("ignored");
        const items: any[] = Array.isArray(payload?.data) ? payload.data : [payload?.data];
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        for (const m of items) {
          const jid = String(m?.key?.remoteJid ?? "");
          if (!jid.endsWith("@s.whatsapp.net")) continue; // ignora grupos/status
          const phone = jid.split("@")[0]!.replace(/\D/g, "").slice(0, 20);
          const body = String(m?.message?.conversation ?? m?.message?.extendedTextMessage?.text ?? m?.message?.imageMessage?.caption ?? (m?.message ? "[mídia]" : "")).slice(0, 4000);
          if (!phone || !body) continue;
          const fromMe = !!m?.key?.fromMe;
          const variants = [phone];
          if (/^55\d{2}9[6-9]\d{7}$/.test(phone)) variants.push(phone.slice(0, 4) + phone.slice(5));
          else if (/^55\d{2}[6-9]\d{7}$/.test(phone)) variants.push(phone.slice(0, 4) + "9" + phone.slice(4));
          const { data: contact } = await supabaseAdmin.from("contacts").select("id")
            .eq("workspace_id", p.data.ws).in("phone", variants).maybeSingle();
          await supabaseAdmin.from("wa_messages").upsert({
            workspace_id: p.data.ws, contact_id: contact?.id ?? null, phone, push_name: fromMe ? null : (m?.pushName ?? null),
            direction: fromMe ? "out" : "in", body, external_id: m?.key?.id ?? null, read: fromMe,
          }, { onConflict: "workspace_id,external_id", ignoreDuplicates: true });
          if (!fromMe && contact && OPT_OUT.test(body)) {
            await supabaseAdmin.from("contacts").update({ status: "unsubscribed", status_reason: "Pediu para sair pelo WhatsApp" }).eq("id", contact.id);
          } else if (!fromMe) {
            // Auditoria é um recurso opt-in por campanha salvo nos custom_fields do contato.
            // A avaliação é isolada por workspace e não altera o fluxo de envio/autopilot.
            if (contact) {
              const assessmentTask = (async () => {
                const { data: inbound } = await supabaseAdmin.from("wa_messages").select("created_at")
                  .eq("workspace_id", p.data.ws).eq("phone", phone).eq("direction", "in")
                  .order("created_at", { ascending: false }).limit(1).maybeSingle();
                const { assessAuditReply } = await import("@/lib/audit-assessment.server");
                await assessAuditReply({
                  workspaceId: p.data.ws,
                  phone,
                  contactId: contact.id,
                  replyAt: inbound?.created_at ?? new Date().toISOString(),
                  replyText: body,
                });
              })().catch((auditError) => console.error("Audit assessment error:", auditError));
              const requestWithLifetime = request as Request & { waitUntil?: (task: Promise<unknown>) => void };
              if (requestWithLifetime.waitUntil) requestWithLifetime.waitUntil(assessmentTask);
              else await assessmentTask;
            }
            // Se o Piloto Automático estiver ligado neste workspace, responde sozinho via IA
            try {
              const { processAutopilotReply } = await import("@/lib/autopilot.server");
              await processAutopilotReply({
                workspaceId: p.data.ws,
                phone,
                incomingText: body,
                contactId: contact?.id ?? null,
              });
            } catch (autoErr) {
              console.error("Autopilot execution error:", autoErr);
            }
          }
        }
        return new Response("ok");
      },
    },
  },
});
