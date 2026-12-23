-- Contadores de versión del panel (plan gratuito de Cloudflare, 10 ms de CPU).
-- Cada escritura que cambia lo que se ve en un ámbito sube su contador, venga
-- del Worker, de un script o de una corrección a mano. Aditiva: no toca datos.
-- En usuarios se comparan los valores: anotar el último acceso reescribe el
-- nombre sin cambiarlo y no debe invalidar lo guardado para todos.
CREATE TABLE `panel_versions` (
	`scope` text PRIMARY KEY NOT NULL,
	`version` integer DEFAULT 0 NOT NULL
);--> statement-breakpoint
INSERT INTO `panel_versions` (`scope`,`version`) VALUES ('vivo',1),('archivos',1),('actividad',1),('acciones',1),('avisos',1),('tablero',1),('usuarios',1),('ia',1);--> statement-breakpoint
CREATE TRIGGER `version_eventos_alta` AFTER INSERT ON `live_data_events` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'vivo'; END;--> statement-breakpoint
CREATE TRIGGER `version_eventos_cambio` AFTER UPDATE ON `live_data_events` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'vivo'; END;--> statement-breakpoint
CREATE TRIGGER `version_eventos_baja` AFTER DELETE ON `live_data_events` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'vivo'; END;--> statement-breakpoint
CREATE TRIGGER `version_historial_alta` AFTER INSERT ON `live_data_history` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'vivo'; END;--> statement-breakpoint
CREATE TRIGGER `version_historial_cambio` AFTER UPDATE ON `live_data_history` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'vivo'; END;--> statement-breakpoint
CREATE TRIGGER `version_historial_baja` AFTER DELETE ON `live_data_history` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'vivo'; END;--> statement-breakpoint
CREATE TRIGGER `version_archivos_alta` AFTER INSERT ON `uploaded_files` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'archivos'; END;--> statement-breakpoint
CREATE TRIGGER `version_archivos_cambio` AFTER UPDATE ON `uploaded_files` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'archivos'; END;--> statement-breakpoint
CREATE TRIGGER `version_archivos_baja` AFTER DELETE ON `uploaded_files` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'archivos'; END;--> statement-breakpoint
CREATE TRIGGER `version_propuestas_cambio` AFTER UPDATE OF `status`, `discrepancy` ON `document_data_proposals` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'archivos'; END;--> statement-breakpoint
CREATE TRIGGER `version_propuestas_baja` AFTER DELETE ON `document_data_proposals` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'archivos'; END;--> statement-breakpoint
CREATE TRIGGER `version_actividad_alta` AFTER INSERT ON `file_activity` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'actividad'; END;--> statement-breakpoint
CREATE TRIGGER `version_acciones_alta` AFTER INSERT ON `control_actions` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'acciones'; END;--> statement-breakpoint
CREATE TRIGGER `version_acciones_cambio` AFTER UPDATE ON `control_actions` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'acciones'; END;--> statement-breakpoint
CREATE TRIGGER `version_acciones_baja` AFTER DELETE ON `control_actions` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'acciones'; END;--> statement-breakpoint
CREATE TRIGGER `version_acciones_actividad_alta` AFTER INSERT ON `control_action_activity` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'acciones'; END;--> statement-breakpoint
CREATE TRIGGER `version_informes_alta` AFTER INSERT ON `report_snapshots` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'acciones'; END;--> statement-breakpoint
CREATE TRIGGER `version_informes_cambio` AFTER UPDATE ON `report_snapshots` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'acciones'; END;--> statement-breakpoint
CREATE TRIGGER `version_informes_baja` AFTER DELETE ON `report_snapshots` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'acciones'; END;--> statement-breakpoint
CREATE TRIGGER `version_avisos_alta` AFTER INSERT ON `notification_events` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'avisos'; END;--> statement-breakpoint
CREATE TRIGGER `version_avisos_baja` AFTER DELETE ON `notification_events` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'avisos'; END;--> statement-breakpoint
CREATE TRIGGER `version_lecturas_alta` AFTER INSERT ON `notification_reads` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'avisos'; END;--> statement-breakpoint
CREATE TRIGGER `version_lecturas_cambio` AFTER UPDATE ON `notification_reads` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'avisos'; END;--> statement-breakpoint
CREATE TRIGGER `version_lecturas_baja` AFTER DELETE ON `notification_reads` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'avisos'; END;--> statement-breakpoint
CREATE TRIGGER `version_indicadores_alta` AFTER INSERT ON `custom_metrics` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'tablero'; END;--> statement-breakpoint
CREATE TRIGGER `version_indicadores_cambio` AFTER UPDATE ON `custom_metrics` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'tablero'; END;--> statement-breakpoint
CREATE TRIGGER `version_indicadores_baja` AFTER DELETE ON `custom_metrics` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'tablero'; END;--> statement-breakpoint
CREATE TRIGGER `version_proveedores_alta` AFTER INSERT ON `suppliers` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'tablero'; END;--> statement-breakpoint
CREATE TRIGGER `version_proveedores_cambio` AFTER UPDATE ON `suppliers` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'tablero'; END;--> statement-breakpoint
CREATE TRIGGER `version_proveedores_baja` AFTER DELETE ON `suppliers` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'tablero'; END;--> statement-breakpoint
CREATE TRIGGER `version_usuarios_alta` AFTER INSERT ON `app_users` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'usuarios'; END;--> statement-breakpoint
CREATE TRIGGER `version_usuarios_cambio` AFTER UPDATE ON `app_users` WHEN OLD.`email` IS NOT NEW.`email` OR OLD.`display_name` IS NOT NEW.`display_name` OR OLD.`role` IS NOT NEW.`role` OR OLD.`area` IS NOT NEW.`area` OR OLD.`finance_access` IS NOT NEW.`finance_access` OR OLD.`finance_upload_access` IS NOT NEW.`finance_upload_access` OR OLD.`finance_approve_access` IS NOT NEW.`finance_approve_access` OR OLD.`active` IS NOT NEW.`active` OR OLD.`deleted_at` IS NOT NEW.`deleted_at` OR OLD.`avatar_storage_key` IS NOT NEW.`avatar_storage_key` OR OLD.`avatar_updated_at` IS NOT NEW.`avatar_updated_at` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'usuarios'; END;--> statement-breakpoint
CREATE TRIGGER `version_usuarios_baja` AFTER DELETE ON `app_users` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'usuarios'; END;--> statement-breakpoint
CREATE TRIGGER `version_ia_ajustes_alta` AFTER INSERT ON `ai_usage_settings` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'ia'; END;--> statement-breakpoint
CREATE TRIGGER `version_ia_ajustes_cambio` AFTER UPDATE ON `ai_usage_settings` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'ia'; END;--> statement-breakpoint
CREATE TRIGGER `version_ia_ajustes_baja` AFTER DELETE ON `ai_usage_settings` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'ia'; END;--> statement-breakpoint
CREATE TRIGGER `version_ia_lecturas_alta` AFTER INSERT ON `ingestion_agent_runs` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'ia'; END;--> statement-breakpoint
CREATE TRIGGER `version_ia_lecturas_cambio` AFTER UPDATE ON `ingestion_agent_runs` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'ia'; END;--> statement-breakpoint
CREATE TRIGGER `version_ia_lecturas_baja` AFTER DELETE ON `ingestion_agent_runs` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'ia'; END;--> statement-breakpoint
CREATE TRIGGER `version_ia_asistente_alta` AFTER INSERT ON `assistant_ai_runs` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'ia'; END;--> statement-breakpoint
CREATE TRIGGER `version_ia_asistente_cambio` AFTER UPDATE ON `assistant_ai_runs` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'ia'; END;--> statement-breakpoint
CREATE TRIGGER `version_ia_asistente_baja` AFTER DELETE ON `assistant_ai_runs` BEGIN UPDATE `panel_versions` SET `version` = `version` + 1 WHERE `scope` = 'ia'; END;
