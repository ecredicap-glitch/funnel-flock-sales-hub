import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { AuditRow } from "./audit";

export const auditCampaignsQuery = (ws: string) => queryOptions({
  queryKey: ["campaigns", ws, "cliente_oculto"],
  queryFn: async () => {
    const { data, error } = await supabase.from("campaigns").select("id,name,status").eq("workspace_id", ws).eq("kind", "cliente_oculto").order("created_at", { ascending: false }).limit(200);
    if (error) throw error;
    return data ?? [];
  },
});

export const auditResultsQuery = (ws: string, campaignId: string) => queryOptions({
  queryKey: ["audit_results", ws, campaignId],
  refetchInterval: 15000,
  queryFn: async (): Promise<AuditRow[]> => {
    const { data, error } = await supabase.rpc("audit_results", { _campaign: campaignId });
    if (error) throw error;
    return (data ?? []).map((r) => ({ ...r, details: (r.details ?? {}) as Record<string, unknown>, attendance_type: r.attendance_type === "robo" || r.attendance_type === "humano" || r.attendance_type === "misto" ? r.attendance_type : null }));
  },
});