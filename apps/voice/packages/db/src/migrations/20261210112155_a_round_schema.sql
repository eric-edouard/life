CREATE TABLE `search_passage_people` (
	`passage_id` text NOT NULL,
	`person_id` text NOT NULL,
	PRIMARY KEY(`person_id`, `passage_id`),
	FOREIGN KEY (`passage_id`) REFERENCES `search_passages`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `search_passage_people_passage` ON `search_passage_people` (`passage_id`);--> statement-breakpoint
DROP INDEX `transcription_jobs_state_created`;--> statement-breakpoint
ALTER TABLE `transcription_jobs` ADD `last_attempt_at` integer;--> statement-breakpoint
CREATE INDEX `transcription_jobs_claim_due` ON `transcription_jobs` (`last_attempt_at`,`created_at`,`id`) WHERE "transcription_jobs"."state" = 'queued';--> statement-breakpoint
CREATE INDEX `transcription_jobs_submitted_sent` ON `transcription_jobs` (`request_sent_at`,`id`) WHERE "transcription_jobs"."state" = 'submitted';--> statement-breakpoint
CREATE INDEX `transcription_jobs_audio_object` ON `transcription_jobs` (`object_key`);--> statement-breakpoint
DROP INDEX `search_passages_cluster`;--> statement-breakpoint
CREATE INDEX `search_passages_model_captured` ON `search_passages` (`model`,"captured_from" desc,`id`);--> statement-breakpoint
CREATE INDEX `search_passages_cluster` ON `search_passages` (`model`,`cluster`,"captured_from" desc,`id`);--> statement-breakpoint
CREATE INDEX `speaker_assignments_split_candidates` ON `speaker_assignments` (`job_id`,`turn_index`) WHERE "speaker_assignments"."source" = 'recognized' and "speaker_assignments"."turn_index" is not null and "speaker_assignments"."candidate_id" is not null and "speaker_assignments"."person_id" is null;--> statement-breakpoint
CREATE INDEX `speech_fragments_audio_object` ON `speech_fragments` (`object_key`);
--> statement-breakpoint
INSERT OR IGNORE INTO search_passage_people (passage_id, person_id)
SELECT p.id, person.value FROM search_passages p, json_each(p.person_ids) person;

--> statement-breakpoint
UPDATE transcription_jobs SET last_attempt_at = coalesce(request_sent_at,created_at)
WHERE attempts > 0 OR next_attempt_at IS NOT NULL OR state <> 'queued';
