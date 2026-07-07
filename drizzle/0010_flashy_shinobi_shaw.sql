CREATE TABLE `agent_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`status` text NOT NULL,
	`question` text NOT NULL,
	`provider` text NOT NULL,
	`model` text,
	`live` integer DEFAULT false NOT NULL,
	`input_hash` text,
	`transcript_json` text DEFAULT '[]' NOT NULL,
	`proposals_json` text DEFAULT '[]' NOT NULL,
	`error` text
);
--> statement-breakpoint
CREATE INDEX `agent_runs_started_idx` ON `agent_runs` (`started_at`);