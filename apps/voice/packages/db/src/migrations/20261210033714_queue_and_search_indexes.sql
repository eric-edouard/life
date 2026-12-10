CREATE TABLE `search_clusters` (
	`centroid` blob NOT NULL,
	`id` integer NOT NULL,
	`model` text NOT NULL,
	`passages` integer NOT NULL,
	PRIMARY KEY(`model`, `id`)
);
--> statement-breakpoint
DROP INDEX `transcription_jobs_state`;--> statement-breakpoint
CREATE INDEX `transcription_jobs_state_created` ON `transcription_jobs` (`state`,`created_at`);--> statement-breakpoint
ALTER TABLE `search_passages` ADD `cluster` integer;--> statement-breakpoint
CREATE INDEX `search_passages_cluster` ON `search_passages` (`model`,`cluster`);--> statement-breakpoint
CREATE INDEX `conversations_live_started` ON `conversations` (`capture_started_at`) WHERE "conversations"."retired_at" is null;--> statement-breakpoint
CREATE INDEX `events_name_at` ON `events` (`name`,`at`);--> statement-breakpoint
CREATE INDEX `transcripts_excerpts_due` ON `transcripts` (`excerpts_attempted_at`,`created_at`,`job_id`) WHERE "transcripts"."excerpts_at" is null;