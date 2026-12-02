-- Less background work for the small database (free Nano: about 0.4 GB of memory, already using swap).
--
-- keep-warm read about 225 MB of tables and indexes into memory every 5 minutes: more than the memory the database has
-- for them, so each run pushed out what the pages had just read and the machine swapped. On 2 Dec 2026 it averaged 19
-- seconds a run (up to 74 s), and a page opened while it ran had its queries cancelled at the 8-second limit
-- ("Could not load this screen"). It now runs twice an hour, away from the order syncs (:00 and :30) and the P&L cache
-- (:00, :20, :40).
--
-- pnl-cache stays every 20 minutes: its cached answers are valid for 30 minutes, so a longer gap would leave the P&L
-- page computing live.
--
-- Only the schedule changes; what the job runs is untouched. Undo:
--   select cron.alter_job((select jobid from cron.job where jobname = 'keep-warm'), schedule => '2-59/5 * * * *');

select cron.alter_job((select jobid from cron.job where jobname = 'keep-warm'), schedule => '12,47 * * * *');
