DROP VIEW `conversation_jobs`;--> statement-breakpoint
CREATE VIEW `conversation_jobs` AS 
  select distinct c.id as conversation_id, t.job_id
  from conversations c
  join turns t on t.start_at >= c.capture_started_at and t.start_at < c.capture_ended_at
      and case when c.source_id >= 'computer:' and c.source_id < 'computer;'
        then (t.job_id, c.source_id) in (select id, source_id from transcription_jobs where source_id >= 'computer:' and source_id < 'computer;')
        else t.job_id not in (select id from transcription_jobs where source_id >= 'computer:' and source_id < 'computer;') end
  where c.retired_at is null;