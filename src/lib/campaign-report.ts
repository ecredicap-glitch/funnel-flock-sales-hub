import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

export type CampaignPerformanceRow = {
  id: string;
  name: string;
  list_id: string | null;
  list_name: string;
  status: string;
  contacted: number;
  repliers: number;
  queued: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  skipped: number;
};
export type CampaignReport = {
  contacted: number;
  repliers: number;
  campaigns: CampaignPerformanceRow[];
};

export const campaignReportQuery = (workspaceId: string) => queryOptions({
  queryKey: ["campaign_report", workspaceId],
  enabled: Boolean(workspaceId),
  refetchInterval: 15000,
  queryFn: async (): Promise<CampaignReport> => {
    const { data, error } = await supabase.rpc("campaign_report", { _ws: workspaceId });
    if (error) throw error;
    return data as unknown as CampaignReport;
  },
});

/** One private, data-free doorbell per workspace; periodic reads cover missed events. */
export function useCampaignMetricsLive(workspaceId: string) {
  const client = useQueryClient();
  const [live, setLive] = useState(false);
  useEffect(() => {
    setLive(false);
    if (!workspaceId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let subscribed = false;
    let cancelled = false;
    const invalidate = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        for (const key of ["campaign_report", "campaign_metrics", "campaigns", "workspace_metrics", "lists-simple", "audit_results"]) {
          void client.invalidateQueries({ queryKey: [key, workspaceId] });
        }
      }, 500);
    };
    const channel = supabase.channel(`campaign-metrics:${workspaceId}`, { config: { private: true } });
    channel.on("broadcast", { event: "changed" }, invalidate);
    void supabase.auth.getSession().then(async ({ data }) => {
      if (cancelled || !data.session) return;
      await supabase.realtime.setAuth(data.session.access_token);
      if (cancelled) return;
      channel.subscribe((status) => {
        setLive(status === "SUBSCRIBED");
        if (status !== "SUBSCRIBED") return;
        const state = client.getQueryState(["campaign_report", workspaceId]);
        if (subscribed || (state && Date.now() - state.dataUpdatedAt > 10000 && state.fetchStatus !== "fetching")) invalidate();
        subscribed = true;
      });
    }).catch(() => { if (!cancelled) setLive(false); });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [client, workspaceId]);
  return live;
}