-- What a Life.app swap waits on (tools/build-and-swap.sh; test: scripts/release/swap-wait.test.ts): turns really running
-- (begun, not ended, of an active agent, started within the hour: an older open one is a leftover of a killed run the
-- desk closes at its start). His Ask Life ask runs as a main session turn, so it is counted here.
select count(*) from turn t join agent a on a.id = t.agent_id
  where t.ended_at is null and t.begun_at is not null and a.status = 'active'
    and t.started_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hour');
