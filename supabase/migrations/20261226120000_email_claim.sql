-- A queued email is handed to one sending run at a time (plan task 35).
--
-- The server read the unsent emails, sent them, then marked them sent. Two runs at once (possible only
-- if the site ever runs as two servers) would both read the same emails and send each twice.
--
-- Now a run takes its emails through email_claim, which marks each as taken in the same step. A second
-- run gets only what the first did not take. A claim lasts ten minutes, so a run that died while sending
-- does not hold its emails for ever; the server clears the claim itself when an email fails, so that it
-- is tried again on the next run. The previous release of the server does not know the new column and
-- carries on as before.
-- Run once, after 20261226110000_no_payout_during_dispute.sql.
begin;
alter table public.email_outbox add column if not exists claimed_at timestamptz;

create or replace function public.email_claim(p_limit integer default 50) returns setof public.email_outbox
language sql security definer set search_path = '' as $$
  update public.email_outbox as e set claimed_at = now()
  where e.id in (
    select q.id from public.email_outbox as q
    where q.sent_at is null and (q.claimed_at is null or q.claimed_at < now() - interval '10 minutes')
    order by q.id
    limit least(greatest(coalesce(p_limit, 50), 1), 200)
    for update skip locked
  )
  returning e.*;
$$;
revoke all on function public.email_claim(integer) from public, anon, authenticated;
grant execute on function public.email_claim(integer) to service_role;
commit;
