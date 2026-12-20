CREATE TABLE `owner_voice` (
	`created_at` integer NOT NULL,
	`duration_seconds` real NOT NULL,
	`embedding` text NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`model_id` text NOT NULL,
	`model_revision` text NOT NULL,
	`person_id` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `owner_voice_model` ON `owner_voice` (`person_id`,`model_id`,`model_revision`);