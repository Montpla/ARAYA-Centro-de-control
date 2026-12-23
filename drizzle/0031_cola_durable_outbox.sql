CREATE TABLE `file_processing_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`file_id` text NOT NULL,
	`kind` text DEFAULT 'procesar_archivo' NOT NULL,
	`status` text DEFAULT 'pendiente' NOT NULL,
	`idempotency_key` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_retry_at` text DEFAULT '' NOT NULL,
	`lease_owner` text DEFAULT '' NOT NULL,
	`lease_expires_at` text DEFAULT '' NOT NULL,
	`heartbeat_at` text DEFAULT '' NOT NULL,
	`last_error` text DEFAULT '' NOT NULL,
	`enqueued_by` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`completed_at` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `file_processing_jobs_status_retry_idx` ON `file_processing_jobs` (`status`,`next_retry_at`);
--> statement-breakpoint
CREATE INDEX `file_processing_jobs_file_idx` ON `file_processing_jobs` (`file_id`);
--> statement-breakpoint
CREATE INDEX `file_processing_jobs_lease_idx` ON `file_processing_jobs` (`status`,`lease_expires_at`);
--> statement-breakpoint
CREATE UNIQUE INDEX `file_processing_jobs_vivo_idx` ON `file_processing_jobs` (`idempotency_key`) WHERE `status` IN ('pendiente','en_curso','reintentando');
