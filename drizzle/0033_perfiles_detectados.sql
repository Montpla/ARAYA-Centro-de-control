-- Fase 3: huella de contenido. Tipos detectados por lo que trae el
-- documento (no por su nombre), para ficha y prioridad entre fuentes.
-- Columna aditiva con valor vacío: el histórico queda sin perfiles y la
-- prioridad sigue cayendo al nombre, como hasta ahora.
-- OJO: otro frente usa la 0032 (auto_publish); esta es la 0033 y al
-- integrar ambos frentes puede haber que renumerarla.
ALTER TABLE `uploaded_files` ADD `detected_profiles_json` text DEFAULT '' NOT NULL;
