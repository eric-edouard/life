CREATE TABLE `hey_life_activity_token` (
	`ask_id` text NOT NULL,
	`sent_seq` integer DEFAULT 0 NOT NULL,
	`token` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`ask_id`, `token`)
);
--> statement-breakpoint
CREATE TABLE `hey_life_ask` (
	`ask_id` text PRIMARY KEY NOT NULL,
	`is_over` integer DEFAULT false NOT NULL,
	`latest` text,
	`latest_seq` integer DEFAULT 0 NOT NULL,
	`sent_seq` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	`wake_end` integer NOT NULL,
	`wake_start` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `hey_life_wake` (
	`ask_id` text NOT NULL,
	`source_id` text NOT NULL,
	`wake_start` integer NOT NULL,
	PRIMARY KEY(`source_id`, `wake_start`)
);
--> statement-breakpoint
CREATE INDEX `hey_life_wake_ask` ON `hey_life_wake` (`ask_id`);--> statement-breakpoint
CREATE INDEX `hey_life_wake_start` ON `hey_life_wake` (`wake_start`);--> statement-breakpoint
CREATE TABLE `live_activity_start_token` (
	`token` text PRIMARY KEY NOT NULL,
	`updated_at` integer NOT NULL
);
