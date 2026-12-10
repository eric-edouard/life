DROP INDEX `transcription_jobs_claim_due`;--> statement-breakpoint
DROP INDEX `transcription_jobs_submitted_sent`;--> statement-breakpoint
CREATE INDEX `transcription_jobs_state_created` ON `transcription_jobs` (`state`,`created_at`);--> statement-breakpoint
CREATE INDEX `transcription_jobs_claim_due` ON `transcription_jobs` (`state`,`last_attempt_at`,`created_at`,`id`) WHERE "transcription_jobs"."state" = 'queued';--> statement-breakpoint
CREATE INDEX `transcription_jobs_submitted_sent` ON `transcription_jobs` (`state`,`request_sent_at`,`id`) WHERE "transcription_jobs"."state" = 'submitted';