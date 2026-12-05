-- What a Life.app swap waits on (tools/build-and-swap.sh; test: scripts/swap-wait.test.ts): turns really running
-- (begun, not ended, of an active agent, started within the hour: an older open one is a leftover of a killed run the
-- desk closes at its start), and his Ask Life asks still waiting on an answer from outside, by the same conditions as
-- the desk's `WAITING_ASKS` (apps/server/src/host/event-poll.ts), asked within 6 minutes: Life's 20 s pick-up and
-- 5 minute answer limit (desk/main-session-outside.ts). A restart would resume such an ask (desk/main-session-resume.ts)
-- but make him wait for it again; a native ask's entry has its main session turn, counted above. An ask of files alone
-- has no words: `follows is null` (not a reply) stands for `isAskSqlOf`, so a store from before the files table reads too.
select
  (select count(*) from turn t join agent a on a.id = t.agent_id
    where t.ended_at is null and t.begun_at is not null and a.status = 'active'
      and t.started_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hour'))
  + (select count(*) from thread_entry
    where follows is null and answer is null and error is null and turn_id is null and deleted_at is null
      and asked_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-6 minutes'));
