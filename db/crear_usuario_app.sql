-- ============================================================
-- SIGAE · Usuario de la aplicación (ejecutar con una cuenta administradora, p. ej. root)
-- Cambia 'CAMBIA_ESTA_CONTRASENA' por una contraseña fuerte y guárdala en la
-- variable DB_PASSWORD del servidor. NO la subas a GitHub.
-- Ejecutar después de schema_sigae.sql.
-- ============================================================
CREATE USER IF NOT EXISTS 'sigae_app'@'%' IDENTIFIED BY 'CAMBIA_ESTA_CONTRASENA';
GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE ON sigae.* TO 'sigae_app'@'%';
FLUSH PRIVILEGES;
