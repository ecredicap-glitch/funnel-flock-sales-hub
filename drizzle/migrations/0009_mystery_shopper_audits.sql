ALTER TABLE public.campaigns ADD COLUMN kind text NOT NULL DEFAULT 'prospeccao';
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_kind_check CHECK (kind IN ('prospeccao','cliente_oculto'));

CREATE TABLE public.audit_evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  campaign_message_id uuid NOT NULL UNIQUE REFERENCES public.campaign_messages(id) ON DELETE CASCADE,
  attendance_type text NOT NULL CHECK (attendance_type IN ('robo','humano','misto')),
  score integer NOT NULL CHECK (score BETWEEN 0 AND 10),
  summary text NOT NULL,
  improvements text,
  evaluated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.audit_evaluations TO authenticated;
GRANT ALL ON public.audit_evaluations TO service_role;
ALTER TABLE public.audit_evaluations ENABLE ROW LEVEL SECURITY;
CREATE INDEX audit_evaluations_ws_campaign_idx ON public.audit_evaluations (workspace_id, campaign_id);
CREATE INDEX audit_evaluations_campaign_idx ON public.audit_evaluations (campaign_id);

CREATE POLICY "Members read audit evaluations" ON public.audit_evaluations FOR SELECT TO authenticated
  USING ((select public.is_workspace_member(workspace_id)));
CREATE POLICY "Members create audit evaluations" ON public.audit_evaluations FOR INSERT TO authenticated
  WITH CHECK ((select public.is_workspace_member(workspace_id)));
CREATE POLICY "Members update audit evaluations" ON public.audit_evaluations FOR UPDATE TO authenticated
  USING ((select public.is_workspace_member(workspace_id))) WITH CHECK ((select public.is_workspace_member(workspace_id)));
CREATE POLICY "Members delete audit evaluations" ON public.audit_evaluations FOR DELETE TO authenticated
  USING ((select public.is_workspace_member(workspace_id)));

CREATE OR REPLACE FUNCTION public.audit_results(_campaign uuid)
RETURNS TABLE(
  message_id uuid, contact_id uuid, contact_name text, phone text, details jsonb, status public.message_status,
  body text, sent_at timestamptz, first_reply_at timestamptz, last_reply_at timestamptz, reply_count integer,
  response_seconds integer, transcript text, attendance_type text, score integer, summary text, improvements text, evaluated_at timestamptz)
LANGUAGE sql STABLE SET search_path = public AS $$
WITH msgs AS (SELECT m.* FROM public.campaign_messages m WHERE m.campaign_id = _campaign),
keys AS (SELECT DISTINCT public.campaign_phone_key(phone) k, workspace_id FROM msgs),
sent AS (
  SELECT m.id, m.workspace_id, m.phone, m.sent_at,
    lead(m.sent_at) OVER (PARTITION BY public.campaign_phone_key(m.phone) ORDER BY m.sent_at, m.id) next_sent_at
  FROM public.campaign_messages m JOIN keys ON keys.workspace_id = m.workspace_id AND keys.k = public.campaign_phone_key(m.phone)
  WHERE m.status = 'sent' AND m.sent_at IS NOT NULL
)
SELECT m.id, m.contact_id, ct.name, m.phone, COALESCE(ct.custom_fields, '{}'::jsonb), m.status, m.body, s.sent_at,
  r.first_at, r.last_at, COALESCE(r.n, 0)::int,
  CASE WHEN r.first_at IS NULL THEN NULL ELSE GREATEST(0, EXTRACT(EPOCH FROM r.first_at - s.sent_at))::int END,
  r.transcript, e.attendance_type, e.score, e.summary, e.improvements, e.created_at
FROM msgs m
LEFT JOIN sent s ON s.id = m.id
LEFT JOIN public.contacts ct ON ct.id = m.contact_id
LEFT JOIN LATERAL (
  SELECT min(w.created_at) first_at, max(w.created_at) last_at, count(*) n,
    string_agg(to_char(w.created_at AT TIME ZONE 'America/Belem', 'DD/MM HH24:MI') || ' — ' || left(w.body, 600), E'\n' ORDER BY w.created_at) transcript
  FROM public.wa_messages w
  WHERE s.id IS NOT NULL AND w.workspace_id = s.workspace_id AND w.direction = 'in'
    AND public.campaign_phone_key(w.phone) = public.campaign_phone_key(s.phone)
    AND public.is_campaign_reply(s.sent_at, s.next_sent_at, w.created_at)
) r ON true
LEFT JOIN public.audit_evaluations e ON e.campaign_message_id = m.id
ORDER BY m.created_at;
$$;
REVOKE EXECUTE ON FUNCTION public.audit_results(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.audit_results(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_audit_phone(_ws uuid, _phone text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((
    SELECT c.kind = 'cliente_oculto'
    FROM public.campaign_messages m JOIN public.campaigns c ON c.id = m.campaign_id
    WHERE m.workspace_id = _ws AND m.status = 'sent'
      AND public.campaign_phone_key(m.phone) = public.campaign_phone_key(_phone)
    ORDER BY m.sent_at DESC NULLS LAST LIMIT 1), false);
$$;
REVOKE EXECUTE ON FUNCTION public.is_audit_phone(uuid, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_audit_phone(uuid, text) TO service_role;