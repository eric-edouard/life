DROP INDEX `button_presses_pending`;--> statement-breakpoint
CREATE INDEX `button_presses_pending` ON `button_presses` (`pressed_at`,`source_id`) WHERE "button_presses"."ready_at" is null;