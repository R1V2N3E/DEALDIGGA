PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_scores` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`company_id` integer NOT NULL,
	`thesis_id` integer NOT NULL,
	`fit` real,
	`sellability` real,
	`confidence` real,
	`composite` real,
	`signals_json` text,
	`aq` real,
	`cp` real,
	`so` real,
	`dc` real,
	`deal_score` real,
	`deal_score_raw` real,
	`tier` text,
	`status` text,
	`status_reason` text,
	`flags_json` text,
	`result_json` text,
	`framework_version` text,
	`thesis_version` text,
	`computed_at` text NOT NULL,
	FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`thesis_id`) REFERENCES `theses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_scores`("id", "company_id", "thesis_id", "fit", "sellability", "confidence", "composite", "signals_json", "aq", "cp", "so", "dc", "deal_score", "deal_score_raw", "tier", "status", "status_reason", "flags_json", "result_json", "framework_version", "thesis_version", "computed_at") SELECT "id", "company_id", "thesis_id", "fit", "sellability", "confidence", "composite", "signals_json", "aq", "cp", "so", "dc", "deal_score", "deal_score_raw", "tier", "status", "status_reason", "flags_json", "result_json", "framework_version", "thesis_version", "computed_at" FROM `scores`;--> statement-breakpoint
DROP TABLE `scores`;--> statement-breakpoint
ALTER TABLE `__new_scores` RENAME TO `scores`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `scores_company_thesis_idx` ON `scores` (`company_id`,`thesis_id`);--> statement-breakpoint
CREATE INDEX `scores_thesis_idx` ON `scores` (`thesis_id`);--> statement-breakpoint
CREATE INDEX `scores_composite_idx` ON `scores` (`composite`);--> statement-breakpoint
CREATE INDEX `scores_deal_score_idx` ON `scores` (`deal_score`);