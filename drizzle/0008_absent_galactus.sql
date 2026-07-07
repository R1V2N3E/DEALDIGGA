CREATE TABLE `patents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`company_id` integer NOT NULL,
	`application_number` text NOT NULL,
	`publication_number` text,
	`filing_date` text,
	`granted` integer DEFAULT false NOT NULL,
	`title` text,
	`ipc_class` text,
	`applicant_name` text NOT NULL,
	`applicant_country` text,
	`match_method` text NOT NULL,
	`source` text NOT NULL,
	`ref` text NOT NULL,
	`fetched_at` text NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `patents_company_application_idx` ON `patents` (`company_id`,`application_number`);--> statement-breakpoint
CREATE INDEX `patents_company_idx` ON `patents` (`company_id`);--> statement-breakpoint
ALTER TABLE `companies` ADD `patents_scanned_at` text;--> statement-breakpoint
ALTER TABLE `companies` ADD `website_lookup_at` text;