CREATE OR REPLACE FUNCTION public.campaign_phone_key(_phone text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT CASE WHEN _phone ~ '^55[0-9]{2}9[6-9][0-9]{7}$' THEN substring(_phone FROM 1 FOR 4)||substring(_phone FROM 6) ELSE _phone END $$;
GRANT EXECUTE ON FUNCTION public.campaign_phone_key(text) TO authenticated,service_role;
CREATE OR REPLACE FUNCTION public.campaign_reply_contacts(_ws uuid) RETURNS TABLE(campaign_id uuid,phone text,contact_id uuid,first_reply_at timestamptz) LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public AS $$
WITH sent AS (SELECT m.*,public.campaign_phone_key(m.phone) phone_key,lead(m.sent_at) OVER (PARTITION BY m.workspace_id,public.campaign_phone_key(m.phone) ORDER BY m.sent_at,m.id) next_sent_at FROM public.campaign_messages m WHERE m.workspace_id=_ws AND m.status='sent' AND m.sent_at IS NOT NULL)
SELECT s.campaign_id,min(s.phone),(array_agg(s.contact_id ORDER BY s.sent_at) FILTER (WHERE s.contact_id IS NOT NULL))[1],min(w.created_at) FROM sent s JOIN public.wa_messages w ON w.workspace_id=s.workspace_id AND public.campaign_phone_key(w.phone)=s.phone_key AND w.direction='in' AND public.is_campaign_reply(s.sent_at,s.next_sent_at,w.created_at) GROUP BY s.campaign_id,s.phone_key;
$$;
DO $migration$ DECLARE def text; BEGIN
SELECT pg_get_functiondef('public.campaign_report(uuid)'::regprocedure) INTO def;
def:=replace(def,'count(DISTINCT phone)','count(DISTINCT public.campaign_phone_key(phone))'); EXECUTE def;
SELECT pg_get_functiondef('public.workspace_metrics(uuid,integer)'::regprocedure) INTO def;
def:=replace(def,'count(DISTINCT phone)','count(DISTINCT public.campaign_phone_key(phone))');
def:=replace(def,'count(DISTINCT r.phone)','count(DISTINCT public.campaign_phone_key(r.phone))');
def:=replace(def,'m.phone=r.phone','public.campaign_phone_key(m.phone)=public.campaign_phone_key(r.phone)'); EXECUTE def;
END $migration$;
CREATE INDEX IF NOT EXISTS campaign_messages_normalized_reply_lookup ON public.campaign_messages(workspace_id,public.campaign_phone_key(phone),sent_at) WHERE status='sent';
CREATE INDEX IF NOT EXISTS wa_messages_normalized_reply_lookup ON public.wa_messages(workspace_id,public.campaign_phone_key(phone),created_at) WHERE direction='in';