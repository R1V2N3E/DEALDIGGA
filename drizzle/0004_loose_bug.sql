ALTER TABLE `scores` ADD `aq` real;--> statement-breakpoint
ALTER TABLE `scores` ADD `cp` real;--> statement-breakpoint
ALTER TABLE `scores` ADD `so` real;--> statement-breakpoint
ALTER TABLE `scores` ADD `dc` real;--> statement-breakpoint
ALTER TABLE `scores` ADD `deal_score` real;--> statement-breakpoint
ALTER TABLE `scores` ADD `deal_score_raw` real;--> statement-breakpoint
ALTER TABLE `scores` ADD `tier` text;--> statement-breakpoint
ALTER TABLE `scores` ADD `status` text;--> statement-breakpoint
ALTER TABLE `scores` ADD `status_reason` text;--> statement-breakpoint
ALTER TABLE `scores` ADD `flags_json` text;--> statement-breakpoint
ALTER TABLE `scores` ADD `result_json` text;--> statement-breakpoint
ALTER TABLE `scores` ADD `framework_version` text;--> statement-breakpoint
ALTER TABLE `scores` ADD `thesis_version` text;--> statement-breakpoint
CREATE INDEX `scores_deal_score_idx` ON `scores` (`deal_score`);