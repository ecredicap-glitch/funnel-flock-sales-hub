import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { campaignReportQuery } from "@/lib/campaign-report";
import { formatReplyRate } from "@/lib/reply-rate";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/app/InfoTip";

export function CampaignPerformance({ workspaceId, live }: { workspaceId: string; live: boolean }) {
  const query = useQuery(campaignReportQuery(workspaceId));
  return (
    <section className="space-y-4 border-t py-5" aria-label="Histórico de campanhas por lista">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold">Resultados por campanha e lista
            <InfoTip>Histórico completo, sem o filtro de 7 ou 30 dias. Abordados são números únicos com disparo enviado. Respostas são números que responderam depois do disparo, antes de um novo disparo ao mesmo número. Cada número conta uma vez por campanha. O total geral não duplica números entre campanhas.</InfoTip>
          </h2>
          <p className="text-xs text-muted-foreground">Histórico geral · {live ? "Ao vivo" : "Atualização a cada 15 segundos"}</p>
        </div>
        <Button variant="ghost" size="icon" aria-label="Atualizar resultados" title="Atualizar resultados" onClick={() => void query.refetch()}>
          <RefreshCw className={query.isFetching ? "size-4 animate-spin" : "size-4"} />
        </Button>
      </div>
      {query.isPending ? <p className="text-sm text-muted-foreground">Carregando resultados…</p> : query.isError ? (
        <p role="alert" className="text-sm text-destructive">Não foi possível carregar os resultados. Tente atualizar.</p>
      ) : query.data.campaigns.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhuma campanha registrada.</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <p><strong className="tabular">{query.data.contacted.toLocaleString("pt-BR")}</strong> contatos abordados</p>
            <p><strong className="tabular">{query.data.repliers.toLocaleString("pt-BR")}</strong> respostas</p>
            <p><strong className="tabular text-primary-ink">{formatReplyRate(query.data.contacted, query.data.repliers)}</strong> taxa geral</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-left text-sm">
              <thead className="border-b text-xs text-muted-foreground"><tr>
                <th className="px-3 py-3 font-medium">Campanha</th><th className="px-3 py-3 font-medium">Lista</th>
                <th className="px-3 py-3 text-right font-medium">Abordados</th><th className="px-3 py-3 text-right font-medium">Respostas</th><th className="px-3 py-3 text-right font-medium">Taxa de resposta</th>
              </tr></thead>
              <tbody>{query.data.campaigns.map((row) => <tr key={row.id} className="border-b border-border/60">
                <td className="max-w-64 break-words px-3 py-3 font-semibold">{row.name}</td>
                <td className="max-w-64 break-words px-3 py-3 text-muted-foreground">{row.list_name}</td>
                <td className="tabular px-3 py-3 text-right">{row.contacted.toLocaleString("pt-BR")}</td>
                <td className="tabular px-3 py-3 text-right">{row.repliers.toLocaleString("pt-BR")}</td>
                <td className="tabular px-3 py-3 text-right font-bold text-primary-ink">{formatReplyRate(row.contacted, row.repliers)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}