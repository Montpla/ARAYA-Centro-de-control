-- Fase 3: procedencia del corte del expediente (declarado | contenido |
-- nombre | descripcion | sin_corte). Migración aditiva: una columna nueva con
-- valor por defecto vacío; los expedientes anteriores quedan con "" porque su
-- procedencia no se conoce y no se inventa.
-- Numeración: en esta rama la última migración es la 0031, pero otros frentes
-- ya usan 0032 (auto_publish) y 0033 (perfiles); esta se numera 0034 para no
-- chocar al integrar. Al fusionar, renumerar archivo, snapshot y entrada del
-- diario (_journal.json) al siguiente número libre si el orden de llegada lo
-- exige, sin cambiar el SQL.
ALTER TABLE `uploaded_files` ADD `cutoff_source` text DEFAULT '' NOT NULL;
