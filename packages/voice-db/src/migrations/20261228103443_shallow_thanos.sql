CREATE TABLE `held_pages` (
	`id` text PRIMARY KEY NOT NULL,
	`outcome` text,
	`pages` text NOT NULL,
	`first_page` integer GENERATED ALWAYS AS (pages ->> '$[0][0]') VIRTUAL,
	`last_page` integer GENERATED ALWAYS AS (pages ->> '$[#-1][1]') VIRTUAL,
	`received_at` integer NOT NULL,
	`settled_at` integer,
	`source_id` text NOT NULL,
	CONSTRAINT "held_pages_settled" CHECK(("held_pages"."settled_at" is null) = ("held_pages"."outcome" is null))
);
--> statement-breakpoint
CREATE INDEX `held_pages_source_last` ON `held_pages` (`source_id`,`last_page`);--> statement-breakpoint
CREATE INDEX `held_pages_waiting` ON `held_pages` (`source_id`,`received_at`) WHERE "held_pages"."settled_at" is null;--> statement-breakpoint
CREATE TABLE `recording_choices` (
	`at` integer NOT NULL,
	`audio` text NOT NULL,
	`revision` integer PRIMARY KEY NOT NULL,
	`voices` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `voice_approvals` (
	`approved_at` integer NOT NULL,
	`ended_at` integer,
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text,
	`scope` text NOT NULL,
	`source` text NOT NULL,
	`spans` text,
	`undone_at` integer,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "voice_approvals_spans" CHECK(("voice_approvals"."scope" = 'once') = ("voice_approvals"."spans" is not null))
);
--> statement-breakpoint
CREATE TABLE `voice_clips` (
	`approval_id` text,
	`audio` blob NOT NULL,
	`created_at` integer NOT NULL,
	`duration_seconds` real NOT NULL,
	`embeddings` text NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text,
	`model_id` text NOT NULL,
	`model_revision` text NOT NULL,
	`person_id` text,
	FOREIGN KEY (`approval_id`) REFERENCES `voice_approvals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`job_id`) REFERENCES `transcription_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "voice_clips_owner" CHECK(("voice_clips"."approval_id" is null) <> ("voice_clips"."person_id" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `voice_clips_approval` ON `voice_clips` (`approval_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `voice_clips_person` ON `voice_clips` (`person_id`);--> statement-breakpoint
CREATE INDEX `voice_clips_job` ON `voice_clips` (`job_id`);--> statement-breakpoint
ALTER TABLE `speech_fragments` ADD `approval_id` text;--> statement-breakpoint
ALTER TABLE `transcription_jobs` ADD `approval_id` text;