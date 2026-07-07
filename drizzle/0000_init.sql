CREATE TABLE `alerts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`body` text,
	`company_id` integer,
	`thesis_id` integer,
	`read` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`thesis_id`) REFERENCES `theses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `alerts_created_idx` ON `alerts` (`created_at`);--> statement-breakpoint
CREATE TABLE `companies` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`registry_key` text NOT NULL,
	`country` text NOT NULL,
	`name` text NOT NULL,
	`registry_id` text,
	`lei` text,
	`legal_form` text,
	`status` text,
	`address_line` text,
	`postal_code` text,
	`city` text,
	`region` text,
	`industry_code` text,
	`industry_system` text,
	`industry_label` text,
	`incorporated` text,
	`employees_count` integer,
	`employees_min` integer,
	`employees_max` integer,
	`employees_year` integer,
	`website` text,
	`email` text,
	`phone` text,
	`description` text,
	`in_group` integer,
	`owned_by_natural_persons` integer,
	`parent_name` text,
	`web_ok` integer,
	`web_http_status` integer,
	`web_title` text,
	`web_copyright_year` integer,
	`web_last_modified` text,
	`web_fetched_at` text,
	`registry_url` text,
	`prov_json` text DEFAULT '{}' NOT NULL,
	`first_seen_at` text NOT NULL,
	`last_synced_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `companies_registry_key_unique` ON `companies` (`registry_key`);--> statement-breakpoint
CREATE INDEX `companies_country_idx` ON `companies` (`country`);--> statement-breakpoint
CREATE INDEX `companies_industry_idx` ON `companies` (`industry_code`);--> statement-breakpoint
CREATE TABLE `documents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`company_id` integer NOT NULL,
	`kind` text NOT NULL,
	`content` text NOT NULL,
	`provider` text NOT NULL,
	`model` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `documents_company_idx` ON `documents` (`company_id`);--> statement-breakpoint
CREATE TABLE `financials` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`company_id` integer NOT NULL,
	`year` integer NOT NULL,
	`currency` text NOT NULL,
	`revenue` real,
	`ebitda` real,
	`ebit` real,
	`net_income` real,
	`equity` real,
	`total_assets` real,
	`debt` real,
	`source` text NOT NULL,
	`ref` text NOT NULL,
	`fetched_at` text NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `financials_company_year_source_idx` ON `financials` (`company_id`,`year`,`source`);--> statement-breakpoint
CREATE INDEX `financials_company_idx` ON `financials` (`company_id`);--> statement-breakpoint
CREATE TABLE `officers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`company_id` integer NOT NULL,
	`name` text NOT NULL,
	`role` text NOT NULL,
	`role_code` text,
	`birth_date` text,
	`active` integer DEFAULT true NOT NULL,
	`source` text NOT NULL,
	`ref` text NOT NULL,
	`fetched_at` text NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `officers_company_idx` ON `officers` (`company_id`);--> statement-breakpoint
CREATE TABLE `pipeline_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`company_id` integer NOT NULL,
	`thesis_id` integer,
	`stage` text DEFAULT 'identified' NOT NULL,
	`notes` text,
	`position` integer DEFAULT 0 NOT NULL,
	`valuation_json` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`thesis_id`) REFERENCES `theses`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pipeline_company_idx` ON `pipeline_items` (`company_id`);--> statement-breakpoint
CREATE TABLE `scores` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`company_id` integer NOT NULL,
	`thesis_id` integer NOT NULL,
	`fit` real NOT NULL,
	`sellability` real NOT NULL,
	`confidence` real NOT NULL,
	`composite` real NOT NULL,
	`signals_json` text NOT NULL,
	`computed_at` text NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`thesis_id`) REFERENCES `theses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scores_company_thesis_idx` ON `scores` (`company_id`,`thesis_id`);--> statement-breakpoint
CREATE INDEX `scores_thesis_idx` ON `scores` (`thesis_id`);--> statement-breakpoint
CREATE INDEX `scores_composite_idx` ON `scores` (`composite`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sync_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`thesis_id` integer,
	`status` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`stats_json` text,
	`error` text,
	FOREIGN KEY (`thesis_id`) REFERENCES `theses`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `theses` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`countries_json` text DEFAULT '[]' NOT NULL,
	`nace_codes_json` text DEFAULT '[]' NOT NULL,
	`keywords_json` text DEFAULT '[]' NOT NULL,
	`employees_min` integer,
	`employees_max` integer,
	`profit_min_eur` real,
	`profit_max_eur` real,
	`revenue_min_eur` real,
	`revenue_max_eur` real,
	`min_company_age_years` integer,
	`owner_age_min` integer,
	`max_multiple` real,
	`weights_json` text NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
