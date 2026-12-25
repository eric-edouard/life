CREATE TABLE `same_person_dismissed` (
	`created_at` integer NOT NULL,
	`from_person_id` text NOT NULL,
	`into_person_id` text NOT NULL,
	PRIMARY KEY(`into_person_id`, `from_person_id`),
	FOREIGN KEY (`from_person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`into_person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
