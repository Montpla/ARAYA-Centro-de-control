-- Fase 4: sesiones de subida directa a R2 (URL firmada + confirmación).
-- Migración aditiva: tabla nueva, no toca datos existentes. Una fila por
-- autorización firmada; su id es también el id del expediente que nace al
-- confirmar, y la clave del objeto vive bajo direct-uploads/<id>/ para que
-- el barrido de huérfanos solo pueda tocar subidas nunca confirmadas.
CREATE TABLE `direct_upload_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`uploader_email` text NOT NULL,
	`uploader_name` text DEFAULT '' NOT NULL,
	`original_name` text NOT NULL,
	`safe_name` text NOT NULL,
	`extension` text NOT NULL,
	`mime_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`storage_key` text NOT NULL,
	`status` text DEFAULT 'pendiente' NOT NULL,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`expires_at` text NOT NULL,
	`confirmed_at` text DEFAULT '' NOT NULL,
	`cleaned_at` text DEFAULT '' NOT NULL,
	`last_error` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `direct_upload_sessions_status_expires_idx` ON `direct_upload_sessions` (`status`,`expires_at`);
--> statement-breakpoint
CREATE INDEX `direct_upload_sessions_uploader_idx` ON `direct_upload_sessions` (`uploader_email`,`created_at`);
--> statement-breakpoint
CREATE UNIQUE INDEX `direct_upload_sessions_storage_key_idx` ON `direct_upload_sessions` (`storage_key`);
