DROP INDEX `turns_start_at`;--> statement-breakpoint
CREATE INDEX `turns_start_at` ON `turns` (`start_at`,`job_id`,`turn_index`);