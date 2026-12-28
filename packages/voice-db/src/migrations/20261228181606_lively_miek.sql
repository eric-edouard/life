DROP TABLE `voice_approvals`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_voice_clips` (
	`audio` blob NOT NULL,
	`created_at` integer NOT NULL,
	`duration_seconds` real NOT NULL,
	`embeddings` text NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`model_id` text NOT NULL,
	`model_revision` text NOT NULL,
	`person_id` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `transcription_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_voice_clips`("audio", "created_at", "duration_seconds", "embeddings", "id", "job_id", "model_id", "model_revision", "person_id") SELECT "audio", "created_at", "duration_seconds", "embeddings", "id", "job_id", "model_id", "model_revision", "person_id" FROM `voice_clips`;--> statement-breakpoint
DROP TABLE `voice_clips`;--> statement-breakpoint
ALTER TABLE `__new_voice_clips` RENAME TO `voice_clips`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `voice_clips_person` ON `voice_clips` (`person_id`);--> statement-breakpoint
CREATE INDEX `voice_clips_job` ON `voice_clips` (`job_id`);--> statement-breakpoint
ALTER TABLE `speech_fragments` DROP COLUMN `approval_id`;--> statement-breakpoint
ALTER TABLE `transcription_jobs` DROP COLUMN `approval_id`;