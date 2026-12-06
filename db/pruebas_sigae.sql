-- ============================================================================
-- PRUEBAS DE LA BASE DE DATOS SIGAE
-- Ejecutar DESPUÉS de db/schema_sigae.sql (la base debe estar recién creada).
--   mysql -u root -p --force sigae < db/pruebas_sigae.sql
-- En MySQL Workbench: abrir este archivo, conectarse y ejecutar todo.
-- Las líneas marcadas "DEBE FALLAR" son pruebas negativas: deben dar error.
-- Las demás deben ejecutarse sin error.
-- ============================================================================
USE sigae;

-- Usuario de sesión para la auditoría (TG-19)
SET @id_usuario_app = 1;

-- ---------------------------------------------------------------------------
-- 1. Datos de prueba: usuarios, roles y programa
-- ---------------------------------------------------------------------------
INSERT INTO USUARIO (id_usuario, nombre, correo, password_hash) VALUES
  (1, 'Administrador',    'admin@prueba.mx', 'hash_prueba'),
  (2, 'Luis Responsable', 'resp@prueba.mx',  'hash_prueba'),
  (3, 'Ana Estudiante',   'ana@prueba.mx',   'hash_prueba'),
  (4, 'Carla Revisora',   'rev@prueba.mx',   'hash_prueba'),
  (5, 'Jorge Comite',     'com@prueba.mx',   'hash_prueba');

-- Roles creados por el esquema: 1 ESTUDIANTE, 2 RESPONSABLE_PROGRAMA, 3 REVISOR, 4 INTEGRANTE_COMITE, 7 ADMINISTRADOR
INSERT INTO USUARIO_ROL (id_usuario, id_rol) VALUES (1,7), (2,2), (3,1), (4,3), (5,4);
INSERT INTO ESTUDIANTE (id_usuario, matricula, semestre, programa_educativo, promedio, estatus_academico)
VALUES (3, '20230001', 7, 'Ing. en Sistemas', 8.9, 'ACTIVO');
INSERT INTO PROGRAMA_RESPONSABLE (id_programa, id_usuario) VALUES (1, 2);   -- programa 1 = Bienestar estudiantil

-- ---------------------------------------------------------------------------
-- 2. Convocatoria y criterios (TG-16: no publicar si no suman 100 %)
-- ---------------------------------------------------------------------------
INSERT INTO CONVOCATORIA (id_programa, nombre, objetivo, poblacion_objetivo, fecha_apertura, fecha_cierre, recursos_presupuestales)
VALUES (1, 'Beca de prueba', 'Prueba', 'Estudiantes', '2020-01-01 00:00:00', '2099-12-31 23:59:59', 250000);   -- id 1

INSERT INTO CRITERIO_EVALUACION (id_convocatoria, nombre, escala_minima, escala_maxima, ponderacion) VALUES
  (1, 'Socioeconomico', 0, 10, 60),
  (1, 'Desempeno',      0, 10, 30);

-- DEBE FALLAR (TG-16): suma 90 %
UPDATE CONVOCATORIA SET estado = 'PUBLICADA' WHERE id_convocatoria = 1;

INSERT INTO CRITERIO_EVALUACION (id_convocatoria, nombre, escala_minima, escala_maxima, ponderacion)
VALUES (1, 'Participacion', 0, 10, 10);

-- Ahora sí: suma 100 %
UPDATE CONVOCATORIA SET estado = 'PUBLICADA' WHERE id_convocatoria = 1;

-- Documentos requeridos
INSERT INTO DOCUMENTO_REQUERIDO (id_convocatoria, tipo_documento, es_obligatorio) VALUES
  (1, 'Identificacion', TRUE),
  (1, 'Constancia',     TRUE);

-- DEBE FALLAR (UNIQUE): mismo tipo de documento dos veces en la misma convocatoria
INSERT INTO DOCUMENTO_REQUERIDO (id_convocatoria, tipo_documento, es_obligatorio) VALUES (1, 'Identificacion', TRUE);

-- ---------------------------------------------------------------------------
-- 3. Solicitud (TG-01) y documentos (TG-03, TG-05)
-- ---------------------------------------------------------------------------
INSERT INTO SOLICITUD (id_estudiante, id_convocatoria, estado) VALUES (3, 1, 'BORRADOR');   -- id 1

-- DEBE FALLAR (UNIQUE uq_solicitud_est_conv): segunda solicitud de la misma alumna en la misma convocatoria
INSERT INTO SOLICITUD (id_estudiante, id_convocatoria, estado) VALUES (3, 1, 'BORRADOR');

INSERT INTO DOCUMENTO (id_solicitud, id_documento_requerido, nombre_archivo, ruta_archivo, fecha_carga)
VALUES (1, 1, 'identificacion.pdf', '/archivos/1/identificacion.pdf', NOW());        -- version 1 (trigger)
INSERT INTO DOCUMENTO (id_solicitud, id_documento_requerido, nombre_archivo, ruta_archivo, fecha_carga)
VALUES (1, 1, 'identificacion_v2.pdf', '/archivos/1/identificacion_v2.pdf', NOW());  -- version 2 (trigger)

-- Marca la versión anterior como no vigente (TG-04, lo hace la capa de servicio)
UPDATE DOCUMENTO SET vigente = FALSE
 WHERE id_solicitud = 1 AND id_documento_requerido = 1 AND id_documento = 1 AND vigente = TRUE;

-- DEBE FALLAR (TG-03): ya hay dos versiones; no se permite una tercera
INSERT INTO DOCUMENTO (id_solicitud, id_documento_requerido, nombre_archivo, ruta_archivo, fecha_carga)
VALUES (1, 1, 'identificacion_v3.pdf', '/archivos/1/v3.pdf', NOW());

-- DEBE FALLAR (TG-05): un documento no puede cambiar de nombre
UPDATE DOCUMENTO SET nombre_archivo = 'otro.pdf' WHERE id_documento = 2;

-- ---------------------------------------------------------------------------
-- 4. Envío y evaluación (TG-02, TG-03, TG-06)
-- ---------------------------------------------------------------------------
UPDATE SOLICITUD SET estado = 'ENVIADA' WHERE id_solicitud = 1;   -- genera folio y fecha (TG-02)
SELECT id_solicitud, folio, fecha_presentacion, estado FROM SOLICITUD WHERE id_solicitud = 1;

UPDATE SOLICITUD SET estado = 'EN_REVISION' WHERE id_solicitud = 1;

-- DEBE FALLAR (TG-03): la solicitud ya está en revisión
INSERT INTO DOCUMENTO (id_solicitud, id_documento_requerido, nombre_archivo, ruta_archivo, fecha_carga)
VALUES (1, 2, 'constancia.pdf', '/archivos/1/constancia.pdf', NOW());

UPDATE SOLICITUD SET expediente_completo = TRUE, es_elegible = TRUE, estado = 'EN_EVALUACION' WHERE id_solicitud = 1;

-- DEBE FALLAR (TG-06): el solicitante no puede evaluar su propia solicitud
INSERT INTO ASIGNACION (id_solicitud, id_usuario_evaluador, tipo_asignacion, fecha_asignacion)
VALUES (1, 3, 'REVISION_DOCUMENTAL', NOW());

-- DEBE FALLAR (TG-06): el usuario 2 no tiene rol REVISOR ni INTEGRANTE_COMITE
INSERT INTO ASIGNACION (id_solicitud, id_usuario_evaluador, tipo_asignacion, fecha_asignacion)
VALUES (1, 2, 'REVISION_DOCUMENTAL', NOW());

INSERT INTO ASIGNACION (id_solicitud, id_usuario_evaluador, tipo_asignacion, fecha_asignacion)
VALUES (1, 4, 'REVISION_DOCUMENTAL', NOW());          -- asignación 1 (revisora)
INSERT INTO ASIGNACION (id_solicitud, id_usuario_evaluador, tipo_asignacion, fecha_asignacion)
VALUES (1, 5, 'EVALUACION_COMITE', NOW());            -- asignación 2 (comité)

-- ---------------------------------------------------------------------------
-- 5. Valoraciones (TG-08) y opinión del comité (TG-10)
-- ---------------------------------------------------------------------------
INSERT INTO VALORACION (id_asignacion, id_criterio, puntaje_otorgado, fecha_valoracion)
VALUES (2, 1, 8.5, NOW());                             -- válida: dentro de 0–10

-- DEBE FALLAR (TG-08): puntaje 11 fuera de la escala 0–10
INSERT INTO VALORACION (id_asignacion, id_criterio, puntaje_otorgado, fecha_valoracion)
VALUES (2, 2, 11, NOW());

INSERT INTO OPINION_COMITE (id_solicitud, id_usuario, opinion, decision, fecha)
VALUES (1, 5, 'Expediente solido.', 'ACEPTA', NOW());

-- ---------------------------------------------------------------------------
-- 6. Resolución (TG-11, TG-13), respuesta del estudiante (TG-12) y comprobantes (TG-14, TG-15)
-- ---------------------------------------------------------------------------
-- DEBE FALLAR (TG-11): el revisor no es responsable del programa
INSERT INTO RESOLUCION (id_solicitud, id_usuario_responsable, resultado, fecha_emision)
VALUES (1, 4, 'BENEFICIADA', NOW());

INSERT INTO RESOLUCION (id_solicitud, id_usuario_responsable, resultado, justificacion_resolucion, fecha_limite_aceptacion, fecha_emision)
VALUES (1, 2, 'BENEFICIADA', 'Cumple criterios', '2099-12-31', NOW());   -- id 1

INSERT INTO APOYO (id_resolucion, tipo_apoyo, monto_o_equivalencia, descripcion)
VALUES (1, 'Especie', 1200.00, 'Material academico');                    -- TG-13 ok

-- DEBE FALLAR (TG-14): el estudiante todavía no aceptó el apoyo
INSERT INTO COMPROBANTE_REQUERIDO (id_apoyo, nombre_comprobante, plazo_entrega_dias)
VALUES (1, 'Informe de uso', 30);

-- El estudiante acepta el apoyo
UPDATE RESOLUCION SET decision_estudiante = 'ACEPTA', fecha_respuesta_estudiante = NOW() WHERE id_resolucion = 1;

INSERT INTO COMPROBANTE_REQUERIDO (id_apoyo, nombre_comprobante, plazo_entrega_dias)
VALUES (1, 'Informe de uso', 30);                                         -- ahora sí

-- DEBE FALLAR (TG-15): el plazo de 30 días todavía no vence
INSERT INTO INCUMPLIMIENTO (id_comprobante_requerido, motivo, fecha_registro)
VALUES (1, 'No entregado', NOW());

-- DEBE FALLAR (TG-09): la valoración no puede cambiar después de la resolución
UPDATE VALORACION SET puntaje_otorgado = 5 WHERE id_valoracion = 1;

-- DEBE FALLAR (TG-18): la bitácora no se puede modificar
UPDATE REGISTRO_AUDITORIA SET accion = 'ALTERADO' WHERE id_registro = 1;

-- ---------------------------------------------------------------------------
-- 7. Verificación final
-- ---------------------------------------------------------------------------
-- Debe dar 23
SELECT COUNT(*) AS tablas FROM information_schema.tables
 WHERE table_schema = 'sigae' AND table_type = 'BASE TABLE';

-- Debe dar 39
SELECT COUNT(*) AS triggers FROM information_schema.triggers WHERE trigger_schema = 'sigae';

-- Registros de auditoría de las operaciones anteriores
SELECT id_registro, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo
  FROM REGISTRO_AUDITORIA ORDER BY id_registro;

-- Estado final del expediente
SELECT s.folio, s.estado, r.resultado, r.decision_estudiante, a.monto_o_equivalencia
  FROM SOLICITUD s
  JOIN RESOLUCION r ON r.id_solicitud = s.id_solicitud
  JOIN APOYO a ON a.id_resolucion = r.id_resolucion;
