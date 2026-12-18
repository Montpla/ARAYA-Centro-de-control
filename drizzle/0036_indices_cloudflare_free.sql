-- Índices aditivos para los barridos del cron (plan gratuito de Cloudflare).
-- No se borra ninguna tabla: weekly_summary_snapshots existe en producción
-- aunque no esté en db/schema.ts, y esta migración no debe tocarla.
CREATE INDEX `file_activity_file_event_idx` ON `file_activity` (`file_id`,`event_type`);--> statement-breakpoint
CREATE INDEX `uploaded_files_stage_updated_idx` ON `uploaded_files` (`processing_stage`,`updated_at`,`id`) WHERE "uploaded_files"."deleted_at" = '';--> statement-breakpoint
CREATE INDEX `uploaded_files_storage_key_idx` ON `uploaded_files` (`storage_key`);--> statement-breakpoint
CREATE INDEX `file_processing_jobs_vivos_updated_idx` ON `file_processing_jobs` (`updated_at`,`id`) WHERE "file_processing_jobs"."status" IN ('pendiente', 'reintentando', 'en_curso');--> statement-breakpoint
CREATE INDEX `direct_upload_sessions_limpieza_idx` ON `direct_upload_sessions` (`expires_at`) WHERE "direct_upload_sessions"."cleaned_at" = '';