-- Execute this read-only regression suite against the project's database.
-- Every result must be true. These assertions call the production predicate.
SELECT
  NOT public.is_campaign_reply(NULL, NULL, '2026-12-02 10:00Z') AS no_campaign_send_excluded,
  NOT public.is_campaign_reply('2026-12-02 10:00Z', NULL, '2026-12-02 09:00Z') AS earlier_reply_excluded,
  NOT public.is_campaign_reply('2026-12-02 10:00Z', NULL, '2026-12-02 10:00Z') AS simultaneous_reply_excluded,
  public.is_campaign_reply('2026-12-02 10:00Z', NULL, '2026-12-02 11:00Z') AS later_reply_included,
  NOT public.is_campaign_reply('2026-12-02 10:00Z', '2026-12-02 11:00Z', '2026-12-02 12:00Z') AS next_campaign_not_duplicated,
  public.campaign_phone_key('5591988887777') = public.campaign_phone_key('559188887777') AS mobile_ninth_digit_matches,
  public.campaign_phone_key('559132227777') = '559132227777' AS landline_unchanged,
  public.campaign_phone_key('12125551234') = '12125551234' AS foreign_number_unchanged;

WITH actual AS (
  SELECT w.id, public.campaign_report(w.id) report FROM public.workspaces w
)
SELECT id,
  (report->>'contacted')::bigint = (SELECT count(DISTINCT public.campaign_phone_key(phone)) FROM public.campaign_messages m WHERE m.workspace_id=a.id AND m.status='sent' AND m.sent_at IS NOT NULL) AS only_sent_campaign_contacts,
  (report->>'repliers')::bigint <= (report->>'contacted')::bigint AS no_inflated_total,
  NOT EXISTS (SELECT 1 FROM jsonb_array_elements(report->'campaigns') row WHERE (row->>'repliers')::bigint > (row->>'contacted')::bigint) AS no_inflated_campaign,
  jsonb_array_length(report->'campaigns') = (SELECT count(*) FROM public.campaigns c WHERE c.workspace_id=a.id) AS includes_full_history
FROM actual a;