import { isBusinessSheet } from "./audit";

export type ImportField = "phone" | "name" | "email" | "city" | "tags" | "address" | "category" | "rating" | "reviews_count" | "website" | "working_hours";
export function guessImportField(header: string): ImportField | null {
  const h = header.trim().toLowerCase();
  if (/(reviews?_count|review.?count|avaliacoes|avaliações|total.?reviews)/.test(h)) return "reviews_count";
  if (/(rating|nota|avaliacao.?media|avaliação.?média)/.test(h)) return "rating";
  if (/(address|endereco|endereço)/.test(h)) return "address";
  if (/(category|categoria|nicho)/.test(h)) return "category";
  if (/(website|site|url)/.test(h)) return "website";
  if (/(working.?hours|open.?hours|opening.?hours|horario|horário|funcionamento)/.test(h)) return "working_hours";
  if (/^(phone|phone_number|telefone|tel|celular|whatsapp|numero|número)$/.test(h)) return "phone";
  if (/^(title|empresa|razao_social|razão_social|business_name|nome|name)$/.test(h)) return "name";
  if (/mail/.test(h)) return "email";
  if (/^(cidade|city)$/.test(h)) return "city";
  if (/^(tags?|etiqueta|produto)$/.test(h)) return "tags";
  return null;
}

export function importTags(headers: string[], tags: string[]) {
  return Array.from(new Set([...tags, ...(isBusinessSheet(headers) ? ["Auditoria - Google Maps"] : [])]));
}

export function importConsent(confirmed: boolean, source: string, at: string) {
  const allowed = confirmed && source.trim().length > 0;
  return { opt_in: allowed, opt_in_source: allowed ? source.trim() : null, opt_in_at: allowed ? at : null };
}
