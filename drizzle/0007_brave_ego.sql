CREATE TABLE `web_signals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`company_id` integer NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`evidence_json` text NOT NULL,
	`fetched_at` text NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `web_signals_company_key_idx` ON `web_signals` (`company_id`,`key`);--> statement-breakpoint
CREATE INDEX `web_signals_company_idx` ON `web_signals` (`company_id`);--> statement-breakpoint
ALTER TABLE `companies` ADD `web_scanned_at` text;--> statement-breakpoint
ALTER TABLE `financials` ADD `equity_ratio_pct` real;--> statement-breakpoint
ALTER TABLE `financials` ADD `bfr_pct_revenue` real;--> statement-breakpoint
ALTER TABLE `financials` ADD `receivable_days` real;--> statement-breakpoint
ALTER TABLE `financials` ADD `inventory_days` real;--> statement-breakpoint
ALTER TABLE `financials` ADD `payable_days` real;--> statement-breakpoint
ALTER TABLE `financials` ADD `caf_pct_revenue` real;