DROP VIEW `conversation_jobs`;--> statement-breakpoint
CREATE VIEW `conversation_jobs` AS 
  select distinct c.id as conversation_id, t.job_id
  from conversations c
  join turns t on t.start_at >= c.capture_started_at and t.start_at < c.capture_ended_at
      and (case when c.source_id >= 'computer:' and c.source_id < 'computer;' then c.source_id end) is (select case when held_by.source_id >= 'computer:' and held_by.source_id < 'computer;' then held_by.source_id end
        from transcription_jobs held_by where held_by.id = t.job_id)
  where c.retired_at is null;