CREATE TABLE `hey_life_ask` (
	`ask_id` text PRIMARY KEY NOT NULL,
	`latest` text,
	`latest_seq` integer DEFAULT 0 NOT NULL,
	`sent_seq` integer DEFAULT 0 NOT NULL,
	`token` text,
	`updated_at` integer NOT NULL,
	`wake_end` integer NOT NULL,
	`wake_start` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `hey_life_wake` (
	`ask_id` text NOT NULL,
	`wake_start` integer PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE INDEX `hey_life_wake_ask` ON `hey_life_wake` (`ask_id`);--> statement-breakpoint
CREATE TABLE `live_activity_start_token` (
	`token` text PRIMARY KEY NOT NULL,
	`updated_at` integer NOT NULL
);
