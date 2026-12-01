CREATE OR REPLACE FUNCTION public.workspace_metrics(_ws uuid, _days int DEFAULT 7)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public AS $$
DECLARE
  tz text := 'America/Belem';
  nd int := greatest(1, least(coalesce(_days, 7), 90));
  v_today date := (now() AT TIME ZONE tz)::date;
  v_since timestamptz := ((v_today - (nd - 1))::timestamp AT TIME ZONE tz);
  v_day_start timestamptz := (v_today::timestamp AT TIME ZONE tz);
  r jsonb;
BEGIN
  IF NOT public.is_workspace_member(_ws) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
  SELECT jsonb_build_object(
    'contacts', (SELECT count(*) FROM public.contacts WHERE workspace_id = _ws AND status = 'active' AND opt_in),
    'sent_today', (SELECT count(*) FROM public.wa_messages WHERE workspace_id = _ws AND direction = 'out' AND created_at >= v_day_start),
    'sent', (SELECT count(*) FROM public.wa_messages WHERE workspace_id = _ws AND direction = 'out' AND created_at >= v_since),
    'contacted', (SELECT count(DISTINCT phone) FROM public.wa_messages WHERE workspace_id = _ws AND direction = 'out' AND created_at >= v_since),
    'repliers', (
      SELECT count(DISTINCT o.phone)
      FROM public.wa_messages o
      WHERE o.workspace_id = _ws
        AND o.direction = 'out'
        AND o.created_at >= v_since
        AND EXISTS (
          SELECT 1
          FROM public.wa_messages i
          WHERE i.workspace_id = _ws
            AND i.phone = o.phone
            AND i.direction = 'in'
            AND i.created_at >= v_since
            AND i.created_at > o.created_at
        )
    ),
    'camp_sent', (SELECT count(*) FROM public.campaign_messages WHERE workspace_id = _ws AND status = 'sent' AND sent_at >= v_since),
    'camp_delivered', (SELECT count(*) FROM public.campaign_messages WHERE workspace_id = _ws AND status = 'sent' AND sent_at >= v_since AND (delivered_at IS NOT NULL OR read_at IS NOT NULL)),
    'camp_failed', (SELECT count(*) FROM public.campaign_messages WHERE workspace_id = _ws AND status = 'failed' AND created_at >= v_since),
    'optouts', (SELECT count(*) FROM public.contacts WHERE workspace_id = _ws AND status = 'unsubscribed' AND updated_at >= v_since),
    'daily', (SELECT coalesce(jsonb_agg(jsonb_build_object('day', g::date, 'sent', coalesce(s.n, 0), 'replies', coalesce(i.n, 0)) ORDER BY g), '[]'::jsonb)
      FROM generate_series((v_today - (nd - 1))::timestamp, v_today::timestamp, interval '1 day') g
      LEFT JOIN (SELECT (created_at AT TIME ZONE tz)::date dd, count(*) n FROM public.wa_messages WHERE workspace_id = _ws AND direction = 'out' AND created_at >= v_since GROUP BY 1) s ON s.dd = g::date
      LEFT JOIN (SELECT (created_at AT TIME ZONE tz)::date dd, count(*) n FROM public.wa_messages WHERE workspace_id = _ws AND direction = 'in' AND created_at >= v_since GROUP BY 1) i ON i.dd = g::date),
    'heatmap', (SELECT coalesce(jsonb_agg(jsonb_build_object('dow', h.dow, 'hour', h.hr, 'n', h.n)), '[]'::jsonb) FROM (
      SELECT extract(dow FROM created_at AT TIME ZONE tz)::int dow, extract(hour FROM created_at AT TIME ZONE tz)::int hr, count(*) n
      FROM public.wa_messages WHERE workspace_id = _ws AND direction = 'in' AND created_at >= now() - interval '30 days' GROUP BY 1, 2) h),
    'stages', (SELECT coalesce(jsonb_object_agg(s.stage, s.n), '{}'::jsonb) FROM (SELECT stage, count(*) n FROM public.contacts WHERE workspace_id = _ws GROUP BY 1) s),
    'daily_limit', (SELECT max(daily_limit) FROM public.campaigns WHERE workspace_id = _ws AND status IN ('running', 'paused')),
    'windows', (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', 'Campanha', 'name', name, 'start', window_start, 'end', window_end, 'days', window_days)), '[]'::jsonb) FROM public.campaigns WHERE workspace_id = _ws AND status = 'running')
      || (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', 'Cadência', 'name', name, 'start', window_start, 'end', window_end, 'days', window_days)), '[]'::jsonb) FROM public.cadences WHERE workspace_id = _ws AND active),
    'scheduled', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'status', status, 'start_at', start_at, 'remaining', greatest(total - sent - failed, 0)) ORDER BY created_at DESC), '[]'::jsonb)
      FROM public.campaigns WHERE workspace_id = _ws AND status IN ('running', 'paused', 'draft')),
    'followups_today', (SELECT count(*) FROM public.cadence_enrollments WHERE workspace_id = _ws AND status = 'active' AND next_run_at < v_day_start + interval '1 day'),
    'hot_leads', (SELECT coalesce(jsonb_agg(x), '[]'::jsonb) FROM (
      SELECT c.id, c.name, c.phone, c.stage, lm.created_at AS last_in
      FROM public.contacts c
      JOIN LATERAL (SELECT w.direction, w.created_at FROM public.wa_messages w WHERE w.workspace_id = c.workspace_id AND w.phone = c.phone ORDER BY w.created_at DESC LIMIT 1) lm ON true
      WHERE c.workspace_id = _ws AND c.status = 'active' AND c.stage IN ('respondeu', 'interessado', 'proposta')
        AND lm.direction = 'in' AND lm.created_at < now() - interval '24 hours'
      ORDER BY lm.created_at LIMIT 8) x)
  ) INTO r;
  RETURN r;
END;
$$;
GRANT EXECUTE ON FUNCTION public.workspace_metrics(uuid, int) TO authenticated;