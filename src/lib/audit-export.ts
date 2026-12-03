import { auditOutcome, OUTCOME_LABEL, type AuditRow } from "./audit";

/** Neutralize spreadsheet formula injection and quote semicolon/newline cells. */
export function csvCell(value: unknown): string {
  const text = String(value ?? "");
  const safe = /^\s*[=+@-]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}
export function auditCsv(rows: AuditRow[]): string {
  const headers = ["Empresa", "Telefone", "Situação", "Envio", "Primeira resposta", "Tempo (segundos)", "Respostas", "Nota", "Parecer", "Melhorias", "Conversa"];
  const lines = rows.map((r) => [r.contact_name, r.phone, OUTCOME_LABEL[auditOutcome(r)], r.sent_at, r.first_reply_at, r.response_seconds, r.reply_count, r.score, r.summary, r.improvements, r.transcript]);
  return "\uFEFF" + [headers, ...lines].map((cells) => cells.map(csvCell).join(";")).join("\r\n");
}