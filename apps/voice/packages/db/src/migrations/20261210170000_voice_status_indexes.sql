CREATE INDEX `transcription_jobs_completed` ON `transcription_jobs` (`completed_at`) WHERE `completed_at` is not null;
--> statement-breakpoint
CREATE INDEX `transcription_jobs_failed_updated` ON `transcription_jobs` (`state`,`updated_at`) WHERE `state` = 'failed';
