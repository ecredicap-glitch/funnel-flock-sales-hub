import { describe, it, expect } from "vitest";
import { auditOutcome, formatDuration, isBusinessSheet, rankAudit, summarizeAudit, type AuditRow } from "@/lib/audit";

const row = (p: Partial<AuditRow>): AuditRow => ({
  message_id: Math.random().toString(), contact_id: null, contact_name: null, phone: "5591988887777", details: {},
  status: "sent", body: "", sent_at: "2026-12-01T13:00:00Z", first_reply_at: null, last_reply_at: null, reply_count: 0,
  response_seconds: null, transcript: null, attendance_type: null, score: null, summary: null, improvements: null, evaluated_at: null, ...p,
});

describe("Cliente oculto", () => {
  it("classifica quem não respondeu e quem ainda não recebeu", () => {
    expect(auditOutcome(row({}))).toBe("sem_retorno");
    expect(auditOutcome(row({ sent_at: null }))).toBe("aguardando");
    expect(auditOutcome(row({ first_reply_at: "2026-12-01T13:05:00Z" }))).toBe("pendente");
    expect(auditOutcome(row({ first_reply_at: "2026-12-01T13:05:00Z", attendance_type: "robo" }))).toBe("robo");
  });

  it("ranqueia por nota, depois pela resposta mais rápida, e deixa quem não respondeu por último", () => {
    const a = row({ message_id: "a", first_reply_at: "x", score: 7, response_seconds: 60 });
    const b = row({ message_id: "b", first_reply_at: "x", score: 9, response_seconds: 600 });
    const c = row({ message_id: "c", first_reply_at: "x", score: 7, response_seconds: 30 });
    const d = row({ message_id: "d" });
    const e = row({ message_id: "e", first_reply_at: "x", response_seconds: 5 });
    expect(rankAudit([d, a, e, b, c]).map((r) => r.message_id)).toEqual(["b", "c", "a", "e", "d"]);
  });

  it("formata o tempo de resposta", () => {
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(725)).toBe("12 min");
    expect(formatDuration(8100)).toBe("2h 15min");
    expect(formatDuration(97200)).toBe("1d 3h");
    expect(formatDuration(null)).toBe("—");
  });

  it("resume tempo mediano, nota média e o horário mais tarde de atendimento (Belém)", () => {
    const s = summarizeAudit([
      row({ first_reply_at: "2026-12-01T13:01:00Z", response_seconds: 60, score: 8, evaluated_at: "x" }),
      row({ first_reply_at: "2026-12-01T13:05:00Z", last_reply_at: "2026-12-01T22:40:00Z", response_seconds: 300, score: 6, evaluated_at: "x" }),
      row({ first_reply_at: "2026-12-01T14:00:00Z", response_seconds: 3600 }),
      row({}),
      row({ sent_at: null }),
    ]);
    expect(s).toMatchObject({ contacted: 4, replied: 3, medianSeconds: 300, avgScore: 7, latestReplyTime: "19:40", pendingEvaluation: 1 });
  });

  it("reconhece a planilha do Google Maps Scraper", () => {
    expect(isBusinessSheet(["title", "phone", "address", "rating", "reviews_count", "category"])).toBe(true);
    expect(isBusinessSheet(["nome", "telefone", "cidade"])).toBe(false);
  });
  it("não converte um tempo ausente em resposta instantânea na mediana", () => {
    const s = summarizeAudit([
      row({ first_reply_at: "2026-12-01T13:01:00Z", response_seconds: 60 }),
      row({ first_reply_at: "2026-12-01T13:05:00Z", response_seconds: 300 }),
      row({ first_reply_at: "2026-12-01T13:10:00Z", response_seconds: null }),
    ]);
    expect(s.medianSeconds).toBe(180);
  });
});
