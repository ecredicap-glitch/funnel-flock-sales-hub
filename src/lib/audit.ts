/** Regras puras do módulo Cliente oculto (auditoria de atendimento). */

export type AttendanceType = "robo" | "humano" | "misto";
export type AuditOutcome = AttendanceType | "sem_retorno" | "aguardando" | "pendente";

export type AuditRow = {
  message_id: string;
  contact_id: string | null;
  contact_name: string | null;
  phone: string;
  details: Record<string, unknown>;
  status: string;
  body: string;
  sent_at: string | null;
  first_reply_at: string | null;
  last_reply_at: string | null;
  reply_count: number;
  response_seconds: number | null;
  transcript: string | null;
  attendance_type: AttendanceType | null;
  score: number | null;
  summary: string | null;
  improvements: string | null;
  evaluated_at: string | null;
};

export const OUTCOME_LABEL: Record<AuditOutcome, string> = {
  robo: "Robô / automático",
  humano: "Humano",
  misto: "Robô + humano",
  sem_retorno: "Sem retorno",
  aguardando: "Aguardando envio",
  pendente: "Aguardando avaliação",
};

export function auditOutcome(r: Pick<AuditRow, "sent_at" | "first_reply_at" | "attendance_type">): AuditOutcome {
  if (!r.sent_at) return "aguardando";
  if (!r.first_reply_at) return "sem_retorno";
  return r.attendance_type ?? "pendente";
}

/** Tempo legível: 45s, 12 min, 2h 15min, 1d 3h. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) {
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return m ? `${h}h ${m}min` : `${h}h`;
  }
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
  return h ? `${d}d ${h}h` : `${d}d`;
}

/** Hora local de Belém (HH:mm). */
export function belemTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Belem", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}

function minutesOfDay(iso: string): number {
  const [h, m] = belemTime(iso).split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/**
 * Ranking: quem respondeu vem antes de quem não respondeu; entre quem respondeu,
 * maior nota primeiro (sem nota fica depois das notas) e, empatando, a resposta mais rápida.
 */
export function rankAudit<T extends Pick<AuditRow, "sent_at" | "first_reply_at" | "score" | "response_seconds">>(rows: T[]): T[] {
  const tier = (r: T) => (r.first_reply_at ? 0 : r.sent_at ? 1 : 2);
  return [...rows].sort((a, b) =>
    tier(a) - tier(b) ||
    (b.score ?? -1) - (a.score ?? -1) ||
    (a.response_seconds ?? Infinity) - (b.response_seconds ?? Infinity));
}

export function summarizeAudit(rows: AuditRow[]) {
  const contacted = rows.filter((r) => r.sent_at);
  const replied = contacted.filter((r) => r.first_reply_at);
  const times = replied.flatMap((r) => r.response_seconds != null && r.response_seconds >= 0 ? [r.response_seconds] : []).sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  const center = times[mid];
  const previous = times[mid - 1];
  const median = center == null ? null : times.length % 2 ? center : ((previous ?? center) + center) / 2;
  const scored = replied.filter((r) => r.score != null);
  const avgScore = scored.length ? scored.reduce((s, r) => s + (r.score ?? 0), 0) / scored.length : null;
  const latest = replied.reduce<string | null>((acc, r) => {
    const t = r.last_reply_at ?? r.first_reply_at;
    if (!t) return acc;
    return !acc || minutesOfDay(t) > minutesOfDay(acc) ? t : acc;
  }, null);
  return {
    contacted: contacted.length,
    replied: replied.length,
    medianSeconds: median,
    avgScore,
    latestReplyTime: latest ? belemTime(latest) : null,
    pendingEvaluation: replied.filter((r) => !r.evaluated_at).length,
  };
}

const pick = (d: Record<string, unknown>, re: RegExp): string | null => {
  for (const [k, v] of Object.entries(d)) {
    const s = String(v ?? "").trim();
    if (s && re.test(k.trim().toLowerCase())) return s;
  }
  return null;
};

/** Dados da empresa vindos da planilha (Google Maps Scraper ou similar). */
export function businessInfo(details: Record<string, unknown> | null | undefined) {
  const d = details ?? {};
  return {
    category: pick(d, /^(category|categoria|main_category|categories|type|tipo|segmento|nicho)$/),
    rating: pick(d, /^(rating|nota|stars|estrelas|avalia[cç][aã]o)$/),
    reviews: pick(d, /^(reviews|reviews_count|review_count|total_reviews|user_ratings_total|qtd_avaliacoes|avalia[cç][oõ]es)$/),
    address: pick(d, /^(address|full_address|formatted_address|endereco|endereço)$/),
    hours: pick(d, /(working_hours|opening_hours|^hours$|hor[aá]rio)/),
    website: pick(d, /^(website|site|web)$/),
  };
}

/** Planilha com cara de lista de empresas (Google Maps). */
export function isBusinessSheet(headers: string[]): boolean {
  const h = headers.map((x) => x.trim().toLowerCase());
  const signals = [/^(rating|nota)$/, /review/, /^(category|categoria|main_category)$/, /^(address|full_address|endereco|endereço)$/, /place_id|google_maps|maps_url|^cid$/, /working_hours|opening_hours|hor[aá]rio/];
  return signals.filter((re) => h.some((x) => re.test(x))).length >= 2;
}
