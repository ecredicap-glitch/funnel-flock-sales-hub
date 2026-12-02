CREATE OR REPLACE FUNCTION public.is_campaign_reply(_sent timestamptz, _next timestamptz, _reply timestamptz) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT coalesce(_reply > _sent AND (_next IS NULL OR _reply < _next), false) $$;
GRANT EXECUTE ON FUNCTION public.is_campaign_reply(timestamptz,timestamptz,timestamptz) TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.campaign_reply_contacts(_ws uuid)
RETURNS TABLE(campaign_id uuid, phone text, contact_id uuid, first_reply_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
WITH sent AS (SELECT m.*,lead(m.sent_at) OVER (PARTITION BY m.workspace_id,m.phone ORDER BY m.sent_at,m.id) next_sent_at FROM public.campaign_messages m WHERE m.workspace_id=_ws AND m.status='sent' AND m.sent_at IS NOT NULL)
SELECT s.campaign_id,s.phone,(array_agg(s.contact_id ORDER BY s.sent_at) FILTER (WHERE s.contact_id IS NOT NULL))[1],min(w.created_at)
FROM sent s JOIN public.wa_messages w ON w.workspace_id=s.workspace_id AND w.phone=s.phone AND w.direction='in' AND public.is_campaign_reply(s.sent_at,s.next_sent_at,w.created_at)
GROUP BY s.campaign_id,s.phone;
$$;
REVOKE EXECUTE ON FUNCTION public.campaign_reply_contacts(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.campaign_reply_contacts(uuid) TO authenticated,service_role;
CREATE OR REPLACE FUNCTION public.campaign_metrics(_ws uuid)
RETURNS TABLE(c_id uuid,n_queued bigint,n_sent bigint,n_delivered bigint,n_read bigint,n_failed bigint,n_skipped bigint,n_replied bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public AS $$
SELECT m.campaign_id,count(*) FILTER (WHERE m.status='queued'),count(*) FILTER (WHERE m.status='sent'),count(*) FILTER (WHERE m.status='sent' AND (m.delivered_at IS NOT NULL OR m.read_at IS NOT NULL)),count(*) FILTER (WHERE m.status='sent' AND m.read_at IS NOT NULL),count(*) FILTER (WHERE m.status='failed'),count(*) FILTER (WHERE m.status='skipped'),(SELECT count(*) FROM public.campaign_reply_contacts(_ws) r WHERE r.campaign_id=m.campaign_id)
FROM public.campaign_messages m WHERE m.workspace_id=_ws GROUP BY m.campaign_id;
$$;
GRANT EXECUTE ON FUNCTION public.campaign_metrics(uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.campaign_report(_ws uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public AS $$
WITH replies AS (SELECT * FROM public.campaign_reply_contacts(_ws)),approaches AS (SELECT campaign_id,count(DISTINCT phone) n FROM public.campaign_messages WHERE workspace_id=_ws AND status='sent' AND sent_at IS NOT NULL GROUP BY campaign_id)
SELECT jsonb_build_object('contacted',(SELECT count(DISTINCT phone) FROM public.campaign_messages WHERE workspace_id=_ws AND status='sent' AND sent_at IS NOT NULL),'repliers',(SELECT count(DISTINCT phone) FROM replies),'campaigns',coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'list_id',c.list_id,'list_name',coalesce(l.name,'Lista removida / sem lista'),'status',c.status,'contacted',coalesce(a.n,0),'repliers',(SELECT count(*) FROM replies r WHERE r.campaign_id=c.id),'queued',coalesce(m.n_queued,0),'sent',coalesce(m.n_sent,0),'delivered',coalesce(m.n_delivered,0),'read',coalesce(m.n_read,0),'failed',coalesce(m.n_failed,0),'skipped',coalesce(m.n_skipped,0)) ORDER BY c.created_at DESC,c.id) FROM public.campaigns c LEFT JOIN public.contact_lists l ON l.id=c.list_id AND l.workspace_id=_ws LEFT JOIN approaches a ON a.campaign_id=c.id LEFT JOIN public.campaign_metrics(_ws) m ON m.c_id=c.id WHERE c.workspace_id=_ws),'[]'::jsonb));
$$;
REVOKE EXECUTE ON FUNCTION public.campaign_report(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.campaign_report(uuid) TO authenticated,service_role;
CREATE INDEX IF NOT EXISTS campaign_messages_reply_lookup ON public.campaign_messages(workspace_id,phone,sent_at) WHERE status='sent';
CREATE INDEX IF NOT EXISTS wa_messages_reply_lookup ON public.wa_messages(workspace_id,phone,created_at) WHERE direction='in';
DO $migration$
DECLARE def text; a int; b int;
BEGIN
SELECT pg_get_functiondef('public.workspace_metrics(uuid,integer)'::regprocedure) INTO def;
a:=strpos(def,'    ''contacted'','); b:=strpos(def,'    ''camp_sent'',');
IF a=0 OR b=0 THEN RAISE EXCEPTION 'Definição das métricas inesperada'; END IF;
def:=substring(def from 1 for a-1) || $new$    'contacted', (SELECT count(DISTINCT phone) FROM public.campaign_messages WHERE workspace_id=_ws AND status='sent' AND sent_at>=v_since),
    'repliers', (SELECT count(DISTINCT r.phone) FROM public.campaign_reply_contacts(_ws) r WHERE EXISTS (SELECT 1 FROM public.campaign_messages m WHERE m.workspace_id=_ws AND m.campaign_id=r.campaign_id AND m.phone=r.phone AND m.status='sent' AND m.sent_at>=v_since AND m.sent_at<r.first_reply_at)),
$new$ || substring(def from b);
def:=replace(def,'''sent'', (SELECT count(*) FROM public.wa_messages WHERE workspace_id = _ws AND direction = ''out'' AND created_at >= v_since)','''sent'', (SELECT count(*) FROM public.campaign_messages WHERE workspace_id = _ws AND status = ''sent'' AND sent_at >= v_since)');
def:=replace(def,'SELECT (created_at AT TIME ZONE tz)::date dd, count(*) n FROM public.wa_messages WHERE workspace_id = _ws AND direction = ''out'' AND created_at >= v_since GROUP BY 1','SELECT (sent_at AT TIME ZONE tz)::date dd, count(*) n FROM public.campaign_messages WHERE workspace_id = _ws AND status = ''sent'' AND sent_at >= v_since GROUP BY 1');
def:=replace(def,'SELECT (created_at AT TIME ZONE tz)::date dd, count(*) n FROM public.wa_messages WHERE workspace_id = _ws AND direction = ''in'' AND created_at >= v_since GROUP BY 1','SELECT (first_reply_at AT TIME ZONE tz)::date dd, count(*) n FROM public.campaign_reply_contacts(_ws) WHERE first_reply_at >= v_since GROUP BY 1');
def:=replace(def,'extract(dow FROM created_at AT TIME ZONE tz)','extract(dow FROM first_reply_at AT TIME ZONE tz)');
def:=replace(def,'extract(hour FROM created_at AT TIME ZONE tz)','extract(hour FROM first_reply_at AT TIME ZONE tz)');
def:=replace(def,'FROM public.wa_messages WHERE workspace_id = _ws AND direction = ''in'' AND created_at >= now() - interval ''30 days'' GROUP BY 1, 2','FROM public.campaign_reply_contacts(_ws) WHERE first_reply_at >= now() - interval ''30 days'' GROUP BY 1, 2');
EXECUTE def;
END $migration$;
CREATE OR REPLACE FUNCTION public.ring_campaign_metrics_insert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE ws uuid; BEGIN FOR ws IN SELECT DISTINCT workspace_id FROM new_rows LOOP PERFORM realtime.send('{}'::jsonb,'changed','campaign-metrics:'||ws::text,true); END LOOP; RETURN NULL; END $$;
CREATE OR REPLACE FUNCTION public.ring_campaign_metrics_update() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE ws uuid; BEGIN FOR ws IN SELECT workspace_id FROM new_rows UNION SELECT workspace_id FROM old_rows LOOP PERFORM realtime.send('{}'::jsonb,'changed','campaign-metrics:'||ws::text,true); END LOOP; RETURN NULL; END $$;
CREATE OR REPLACE FUNCTION public.ring_campaign_metrics_delete() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE ws uuid; BEGIN FOR ws IN SELECT DISTINCT workspace_id FROM old_rows LOOP PERFORM realtime.send('{}'::jsonb,'changed','campaign-metrics:'||ws::text,true); END LOOP; RETURN NULL; END $$;
REVOKE EXECUTE ON FUNCTION public.ring_campaign_metrics_insert(),public.ring_campaign_metrics_update(),public.ring_campaign_metrics_delete() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER campaigns_metrics_insert AFTER INSERT ON public.campaigns REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.ring_campaign_metrics_insert();
CREATE TRIGGER campaigns_metrics_update AFTER UPDATE ON public.campaigns REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.ring_campaign_metrics_update();
CREATE TRIGGER campaigns_metrics_delete AFTER DELETE ON public.campaigns REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.ring_campaign_metrics_delete();
CREATE TRIGGER campaign_messages_metrics_insert AFTER INSERT ON public.campaign_messages REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.ring_campaign_metrics_insert();
CREATE TRIGGER campaign_messages_metrics_update AFTER UPDATE ON public.campaign_messages REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.ring_campaign_metrics_update();
CREATE TRIGGER campaign_messages_metrics_delete AFTER DELETE ON public.campaign_messages REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.ring_campaign_metrics_delete();
CREATE TRIGGER wa_messages_metrics_insert AFTER INSERT ON public.wa_messages REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.ring_campaign_metrics_insert();
CREATE TRIGGER wa_messages_metrics_update AFTER UPDATE ON public.wa_messages REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.ring_campaign_metrics_update();
CREATE TRIGGER wa_messages_metrics_delete AFTER DELETE ON public.wa_messages REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.ring_campaign_metrics_delete();
CREATE TRIGGER contact_lists_metrics_insert AFTER INSERT ON public.contact_lists REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.ring_campaign_metrics_insert();
CREATE TRIGGER contact_lists_metrics_update AFTER UPDATE ON public.contact_lists REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.ring_campaign_metrics_update();
CREATE TRIGGER contact_lists_metrics_delete AFTER DELETE ON public.contact_lists REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.ring_campaign_metrics_delete();
CREATE POLICY "Workspace members receive campaign metrics" ON realtime.messages FOR SELECT TO authenticated USING (extension='broadcast' AND realtime.topic() LIKE 'campaign-metrics:%' AND EXISTS (SELECT 1 FROM public.members m WHERE m.user_id=(SELECT auth.uid()) AND m.workspace_id::text=split_part(realtime.topic(),':',2)));