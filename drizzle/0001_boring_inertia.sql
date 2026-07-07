CREATE TABLE `audit_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ts` text NOT NULL,
	`actor` text DEFAULT 'local-operator' NOT NULL,
	`action` text NOT NULL,
	`subject` text,
	`detail_json` text
);
--> statement-breakpoint
CREATE INDEX `audit_log_ts_idx` ON `audit_log` (`ts`);--> statement-breakpoint
ALTER TABLE `officers` ADD `birth_year` integer;