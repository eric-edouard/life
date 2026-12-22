ALTER TABLE `processing_switches` ADD `voices_read_from` integer;--> statement-breakpoint
UPDATE `processing_switches` SET `voices_read_from` = unixepoch() * 1000 WHERE NOT EXISTS (SELECT 1 FROM `intelligence_runs` WHERE `state` = 'valid');
