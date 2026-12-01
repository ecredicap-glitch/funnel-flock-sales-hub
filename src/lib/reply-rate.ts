/** Formata a taxa de resposta entre números abordados e números que responderam após o envio. */
export function formatReplyRate(contacted: number, repliers: number): string {
  if (contacted <= 0) return "—";
  return `${Math.min(100, Math.round((repliers / contacted) * 100))}%`;
}
