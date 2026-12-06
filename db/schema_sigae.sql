-- ============================================================================
-- SIGAE - Sistema Integral de Gestión de Apoyos Estudiantiles
-- Esquema físico para MySQL 8.0 (InnoDB, utf8mb4)
-- Basado en "Diseño de la Base de Datos del Caso de estudio SIGAE" (23 tablas,
-- llaves foráneas ON DELETE/UPDATE RESTRICT, restricciones CHECK/UNIQUE y triggers TG-01..TG-19).
--
-- Notas de implementación (MySQL no permite algunas reglas del diseño dentro de triggers):
--  * TG-04 (dejar vigente = FALSE en versiones anteriores) lo ejecuta la capa de servicio
--    en la MISMA transacción después de insertar la nueva versión:
--      UPDATE DOCUMENTO SET vigente = FALSE
--       WHERE id_solicitud = ? AND id_documento_requerido = ?
--         AND id_documento <> ? AND vigente = TRUE;
--    (MySQL error 1442 impide modificar DOCUMENTO dentro de un trigger sobre DOCUMENTO.)
--  * TG-17 (cada PROGRAMA con convocatoria/responsable, cada USUARIO con rol) es una
--    validación de la capa de servicio, al confirmar la transacción de alta.
--  * Antes de ejecutar: el usuario de la aplicación debe fijar @id_usuario_app en cada
--    conexión (SET @id_usuario_app = <id>;) para que la auditoría (TG-19) funcione.
--  * Si el servidor tiene binlog activo, ejecutar antes:
--      SET GLOBAL log_bin_trust_function_creators = 1;
-- ============================================================================

DROP DATABASE IF EXISTS sigae;
CREATE DATABASE sigae CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE sigae;

SET time_zone = '+00:00';  -- Todas las fechas con hora se guardan en la zona del servidor (ver diseño)

-- ----------------------------------------------------------------------------
-- 1. USUARIO
-- ----------------------------------------------------------------------------
CREATE TABLE USUARIO (
  id_usuario     INT          NOT NULL AUTO_INCREMENT,
  nombre         VARCHAR(120) NOT NULL,
  correo         VARCHAR(120) NOT NULL,
  password_hash  VARCHAR(255) NOT NULL,                 -- hash con sal (bcrypt/argon2); nunca texto plano
  activo         BOOLEAN      NOT NULL DEFAULT TRUE,    -- las cuentas se desactivan, no se eliminan
  PRIMARY KEY (id_usuario),
  CONSTRAINT uq_usuario_correo UNIQUE (correo)
) ENGINE=InnoDB;

-- 2. ROL
CREATE TABLE ROL (
  id_rol      INT         NOT NULL AUTO_INCREMENT,
  nombre_rol  VARCHAR(40) NOT NULL,
  PRIMARY KEY (id_rol),
  CONSTRAINT uq_rol_nombre UNIQUE (nombre_rol)
) ENGINE=InnoDB;

-- 3. USUARIO_ROL (N:M)
CREATE TABLE USUARIO_ROL (
  id_usuario  INT NOT NULL,
  id_rol      INT NOT NULL,
  PRIMARY KEY (id_usuario, id_rol),
  CONSTRAINT fk_usuario_rol_id_usuario FOREIGN KEY (id_usuario) REFERENCES USUARIO(id_usuario) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_usuario_rol_id_rol     FOREIGN KEY (id_rol)     REFERENCES ROL(id_rol)         ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 4. ESTUDIANTE (isa de USUARIO)
CREATE TABLE ESTUDIANTE (
  id_usuario         INT          NOT NULL,
  matricula          VARCHAR(20)  NOT NULL,
  semestre           SMALLINT     NOT NULL,
  programa_educativo VARCHAR(120) NOT NULL,
  promedio           DECIMAL(4,2) NULL,                 -- agregado desde la especificación de UI-04/UI-11
  estatus_academico  VARCHAR(15)  NOT NULL DEFAULT 'ACTIVO',  -- agregado desde UI-04 ('ACTIVO')
  PRIMARY KEY (id_usuario),
  CONSTRAINT uq_estudiante_matricula UNIQUE (matricula),
  CONSTRAINT ck_estudiante_semestre CHECK (semestre >= 1),
  CONSTRAINT ck_estudiante_promedio CHECK (promedio IS NULL OR promedio BETWEEN 0 AND 10),
  CONSTRAINT ck_estudiante_estatus  CHECK (estatus_academico IN ('ACTIVO','INACTIVO')),
  CONSTRAINT fk_estudiante_usuario  FOREIGN KEY (id_usuario) REFERENCES USUARIO(id_usuario) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 5. PROGRAMA
CREATE TABLE PROGRAMA (
  id_programa  INT          NOT NULL AUTO_INCREMENT,
  nombre       VARCHAR(150) NOT NULL,
  descripcion  TEXT         NULL,
  PRIMARY KEY (id_programa),
  CONSTRAINT uq_programa_nombre UNIQUE (nombre)
) ENGINE=InnoDB;

-- 6. PROGRAMA_RESPONSABLE (N:M programa - usuario responsable)
CREATE TABLE PROGRAMA_RESPONSABLE (
  id_programa  INT NOT NULL,
  id_usuario   INT NOT NULL,
  PRIMARY KEY (id_programa, id_usuario),
  CONSTRAINT fk_prog_resp_programa FOREIGN KEY (id_programa) REFERENCES PROGRAMA(id_programa) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_prog_resp_usuario  FOREIGN KEY (id_usuario)  REFERENCES USUARIO(id_usuario)  ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 7. CONVOCATORIA
CREATE TABLE CONVOCATORIA (
  id_convocatoria          INT           NOT NULL AUTO_INCREMENT,
  id_programa              INT           NOT NULL,
  nombre                   VARCHAR(150)  NOT NULL,
  objetivo                 TEXT          NOT NULL,
  poblacion_objetivo       VARCHAR(255)  NOT NULL,
  fecha_apertura           DATETIME      NOT NULL,
  fecha_cierre             DATETIME      NOT NULL,
  fecha_resultados         DATETIME      NULL,          -- agregado desde UI-10
  cupo                     INT           NULL,          -- agregado desde UI-10
  recursos_presupuestales  DECIMAL(14,2) NOT NULL,
  estado                   VARCHAR(15)   NOT NULL DEFAULT 'BORRADOR',
  PRIMARY KEY (id_convocatoria),
  CONSTRAINT uq_convocatoria_programa_nombre UNIQUE (id_programa, nombre),
  CONSTRAINT ck_convocatoria_fechas   CHECK (fecha_cierre > fecha_apertura),
  CONSTRAINT ck_convocatoria_resultados CHECK (fecha_resultados IS NULL OR fecha_resultados >= fecha_apertura),
  CONSTRAINT ck_convocatoria_recursos CHECK (recursos_presupuestales >= 0),
  CONSTRAINT ck_convocatoria_estado   CHECK (estado IN ('BORRADOR','PUBLICADA')),
  CONSTRAINT fk_convocatoria_programa FOREIGN KEY (id_programa) REFERENCES PROGRAMA(id_programa) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 8. REQUISITO
CREATE TABLE REQUISITO (
  id_requisito     INT          NOT NULL AUTO_INCREMENT,
  id_convocatoria  INT          NOT NULL,
  descripcion      VARCHAR(500) NOT NULL,
  es_obligatorio   BOOLEAN      NOT NULL DEFAULT TRUE,
  PRIMARY KEY (id_requisito),
  CONSTRAINT fk_requisito_convocatoria FOREIGN KEY (id_convocatoria) REFERENCES CONVOCATORIA(id_convocatoria) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 9. DOCUMENTO_REQUERIDO
CREATE TABLE DOCUMENTO_REQUERIDO (
  id_documento_requerido  INT          NOT NULL AUTO_INCREMENT,
  id_convocatoria         INT          NOT NULL,
  tipo_documento          VARCHAR(100) NOT NULL,
  es_obligatorio          BOOLEAN      NOT NULL,
  formatos_permitidos     VARCHAR(100) NOT NULL DEFAULT 'PDF',   -- agregado desde UI-05
  tamano_max_mb           DECIMAL(5,2) NOT NULL DEFAULT 5,       -- agregado desde UI-05
  PRIMARY KEY (id_documento_requerido),
  CONSTRAINT uq_docreq_conv_tipo UNIQUE (id_convocatoria, tipo_documento),
  CONSTRAINT ck_docreq_tamano CHECK (tamano_max_mb > 0),
  CONSTRAINT fk_docreq_convocatoria FOREIGN KEY (id_convocatoria) REFERENCES CONVOCATORIA(id_convocatoria) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 10. CRITERIO_EVALUACION
CREATE TABLE CRITERIO_EVALUACION (
  id_criterio      INT           NOT NULL AUTO_INCREMENT,
  id_convocatoria  INT           NOT NULL,
  nombre           VARCHAR(100)  NOT NULL,
  descripcion      VARCHAR(500)  NULL,
  escala_minima    DECIMAL(6,2)  NOT NULL,
  escala_maxima    DECIMAL(6,2)  NOT NULL,
  ponderacion      DECIMAL(5,2)  NOT NULL,
  PRIMARY KEY (id_criterio),
  CONSTRAINT uq_criterio_conv_nombre UNIQUE (id_convocatoria, nombre),
  CONSTRAINT ck_criterio_escala      CHECK (escala_maxima > escala_minima),
  CONSTRAINT ck_criterio_ponderacion CHECK (ponderacion BETWEEN 0 AND 100),
  CONSTRAINT fk_criterio_convocatoria FOREIGN KEY (id_convocatoria) REFERENCES CONVOCATORIA(id_convocatoria) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 11. SOLICITUD_CAMBIO
CREATE TABLE SOLICITUD_CAMBIO (
  id_solicitud_cambio  INT          NOT NULL AUTO_INCREMENT,
  id_convocatoria      INT          NOT NULL,
  id_usuario           INT          NOT NULL,
  descripcion          TEXT         NOT NULL,
  fecha_solicitud      DATETIME     NOT NULL,
  estado               VARCHAR(15)  NOT NULL DEFAULT 'REGISTRADA',
  PRIMARY KEY (id_solicitud_cambio),
  CONSTRAINT ck_sol_cambio_estado CHECK (estado IN ('REGISTRADA','APLICADA','RECHAZADA')),
  CONSTRAINT fk_sol_cambio_convocatoria FOREIGN KEY (id_convocatoria) REFERENCES CONVOCATORIA(id_convocatoria) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_sol_cambio_usuario      FOREIGN KEY (id_usuario)      REFERENCES USUARIO(id_usuario)          ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 12. SOLICITUD
CREATE TABLE SOLICITUD (
  id_solicitud          INT          NOT NULL AUTO_INCREMENT,
  folio                 VARCHAR(30)  NULL,                 -- se asigna al enviar (TG-02)
  id_estudiante         INT          NOT NULL,
  id_convocatoria       INT          NOT NULL,
  fecha_presentacion    DATETIME     NULL,
  estado                VARCHAR(20)  NOT NULL DEFAULT 'BORRADOR',
  expediente_completo   BOOLEAN      NOT NULL DEFAULT FALSE,
  es_elegible           BOOLEAN      NOT NULL DEFAULT FALSE,
  informacion_capturada TEXT         NULL,              -- datos del formulario (JSON)
  fecha_modificacion    DATETIME     NULL,              -- agregado desde UI-05
  PRIMARY KEY (id_solicitud),
  CONSTRAINT uq_solicitud_folio          UNIQUE (folio),
  CONSTRAINT uq_solicitud_est_conv       UNIQUE (id_estudiante, id_convocatoria),  -- UQ_SOLICITUD_EST_CONV (UI-04)
  CONSTRAINT ck_solicitud_estado CHECK (estado IN ('BORRADOR','ENVIADA','CON_INCIDENCIAS','EN_REVISION','VALIDADA',
        'EN_EVALUACION','BENEFICIADA','NO_BENEFICIADA','NO_ELEGIBLE','ELEGIBLE_SIN_APOYO','CANCELADA')),
  CONSTRAINT ck_solicitud_folio_fecha CHECK ((folio IS NULL AND fecha_presentacion IS NULL)
                                          OR (folio IS NOT NULL AND fecha_presentacion IS NOT NULL)),
  CONSTRAINT fk_solicitud_estudiante   FOREIGN KEY (id_estudiante)   REFERENCES ESTUDIANTE(id_usuario)      ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_solicitud_convocatoria FOREIGN KEY (id_convocatoria) REFERENCES CONVOCATORIA(id_convocatoria) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 13. DOCUMENTO (cada fila es una versión del archivo)
CREATE TABLE DOCUMENTO (
  id_documento            INT          NOT NULL AUTO_INCREMENT,
  id_solicitud            INT          NOT NULL,
  id_documento_requerido  INT          NOT NULL,
  nombre_archivo          VARCHAR(255) NOT NULL,
  ruta_archivo            VARCHAR(500) NOT NULL,          -- ruta en el servidor (INT-05); la BD no guarda el binario
  fecha_carga             DATETIME     NOT NULL,
  vigente                 BOOLEAN      NOT NULL DEFAULT TRUE,
  version                 INT          NOT NULL DEFAULT 1,
  PRIMARY KEY (id_documento),
  CONSTRAINT uq_documento_version UNIQUE (id_solicitud, id_documento_requerido, version),
  CONSTRAINT ck_documento_version CHECK (version >= 1),
  CONSTRAINT fk_documento_solicitud FOREIGN KEY (id_solicitud)           REFERENCES SOLICITUD(id_solicitud)                 ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_documento_docreq    FOREIGN KEY (id_documento_requerido) REFERENCES DOCUMENTO_REQUERIDO(id_documento_requerido) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 14. INCIDENCIA
CREATE TABLE INCIDENCIA (
  id_incidencia     INT          NOT NULL AUTO_INCREMENT,
  id_documento      INT          NOT NULL,
  id_usuario_revisor INT         NOT NULL,
  tipo_incidencia   VARCHAR(20)  NOT NULL,
  motivo            VARCHAR(500) NOT NULL,
  fecha_registro    DATETIME     NOT NULL,
  PRIMARY KEY (id_incidencia),
  CONSTRAINT ck_incidencia_tipo CHECK (tipo_incidencia IN ('FALTANTE','INCORRECTO','NO_CORRESPONDIENTE','VENCIDO','ILEGIBLE')),
  CONSTRAINT fk_incidencia_documento FOREIGN KEY (id_documento)       REFERENCES DOCUMENTO(id_documento) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_incidencia_revisor   FOREIGN KEY (id_usuario_revisor) REFERENCES USUARIO(id_usuario)     ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 15. ASIGNACION
CREATE TABLE ASIGNACION (
  id_asignacion        INT          NOT NULL AUTO_INCREMENT,
  id_solicitud         INT          NOT NULL,
  id_usuario_evaluador INT          NOT NULL,
  tipo_asignacion      VARCHAR(20)  NOT NULL,              -- agregado desde UI-12
  fecha_asignacion     DATETIME     NOT NULL,
  conflicto_interes    BOOLEAN      NOT NULL DEFAULT FALSE,
  motivo_conflicto     VARCHAR(500) NULL,                  -- agregado desde UI-16
  estado               VARCHAR(15)  NOT NULL DEFAULT 'ASIGNADA',
  PRIMARY KEY (id_asignacion),
  CONSTRAINT uq_asignacion_sol_eval UNIQUE (id_solicitud, id_usuario_evaluador),
  CONSTRAINT ck_asignacion_tipo   CHECK (tipo_asignacion IN ('REVISION_DOCUMENTAL','EVALUACION_COMITE')),
  CONSTRAINT ck_asignacion_estado CHECK (estado IN ('ASIGNADA','CONCLUIDA','REASIGNADA')),
  CONSTRAINT fk_asignacion_solicitud FOREIGN KEY (id_solicitud)         REFERENCES SOLICITUD(id_solicitud) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_asignacion_evaluador FOREIGN KEY (id_usuario_evaluador) REFERENCES USUARIO(id_usuario)     ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 16. VALORACION
CREATE TABLE VALORACION (
  id_valoracion     INT           NOT NULL AUTO_INCREMENT,
  id_asignacion     INT           NOT NULL,
  id_criterio       INT           NOT NULL,
  puntaje_otorgado  DECIMAL(6,2)  NOT NULL,              -- rango validado en TG-08
  comentarios       TEXT          NULL,
  fecha_valoracion  DATETIME      NOT NULL,
  PRIMARY KEY (id_valoracion),
  CONSTRAINT uq_valoracion_asig_criterio UNIQUE (id_asignacion, id_criterio),
  CONSTRAINT fk_valoracion_asignacion FOREIGN KEY (id_asignacion) REFERENCES ASIGNACION(id_asignacion)         ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_valoracion_criterio   FOREIGN KEY (id_criterio)   REFERENCES CRITERIO_EVALUACION(id_criterio)  ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 17. OPINION_COMITE
CREATE TABLE OPINION_COMITE (
  id_opinion     INT      NOT NULL AUTO_INCREMENT,
  id_solicitud   INT      NOT NULL,
  id_usuario     INT      NOT NULL,
  opinion        TEXT     NOT NULL,
  decision       VARCHAR(10) NOT NULL,
  fecha          DATETIME NOT NULL,
  PRIMARY KEY (id_opinion),
  CONSTRAINT uq_opinion_sol_usuario UNIQUE (id_solicitud, id_usuario),
  CONSTRAINT ck_opinion_decision CHECK (decision IN ('ACEPTA','NO_ACEPTA')),
  CONSTRAINT fk_opinion_solicitud FOREIGN KEY (id_solicitud) REFERENCES SOLICITUD(id_solicitud) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_opinion_usuario   FOREIGN KEY (id_usuario)   REFERENCES USUARIO(id_usuario)     ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 18. RESOLUCION (una por solicitud)
CREATE TABLE RESOLUCION (
  id_resolucion              INT          NOT NULL AUTO_INCREMENT,
  id_solicitud               INT          NOT NULL,
  id_usuario_responsable     INT          NOT NULL,
  resultado                  VARCHAR(20)  NOT NULL,
  justificacion_resolucion   TEXT         NULL,            -- agregado desde UI-13
  fecha_limite_aceptacion    DATE         NULL,            -- agregado desde UI-13
  fecha_emision              DATETIME     NOT NULL,
  decision_estudiante        VARCHAR(10)  NULL,
  motivo_rechazo_estudiante  VARCHAR(500) NULL,            -- agregado desde UI-07
  fecha_respuesta_estudiante DATETIME     NULL,
  PRIMARY KEY (id_resolucion),
  CONSTRAINT uq_resolucion_solicitud UNIQUE (id_solicitud),
  CONSTRAINT ck_resolucion_resultado CHECK (resultado IN ('BENEFICIADA','NO_BENEFICIADA','NO_ELEGIBLE','ELEGIBLE_SIN_APOYO','CANCELADA')),
  CONSTRAINT ck_resolucion_decision  CHECK (decision_estudiante IS NULL OR decision_estudiante IN ('ACEPTA','RECHAZA')),
  CONSTRAINT ck_resolucion_respuesta CHECK ((decision_estudiante IS NULL AND fecha_respuesta_estudiante IS NULL)
        OR (decision_estudiante IS NOT NULL AND fecha_respuesta_estudiante IS NOT NULL AND resultado = 'BENEFICIADA')),
  CONSTRAINT fk_resolucion_solicitud FOREIGN KEY (id_solicitud)           REFERENCES SOLICITUD(id_solicitud) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_resolucion_responsable FOREIGN KEY (id_usuario_responsable) REFERENCES USUARIO(id_usuario)  ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 19. APOYO (solo si la resolución es BENEFICIADA)
CREATE TABLE APOYO (
  id_apoyo              INT           NOT NULL AUTO_INCREMENT,
  id_resolucion         INT           NOT NULL,
  tipo_apoyo            VARCHAR(50)   NOT NULL,            -- económico o en especie
  monto_o_equivalencia  DECIMAL(12,2) NOT NULL,
  descripcion           TEXT          NULL,
  periodicidad          VARCHAR(30)   NULL,                -- agregado desde UI-13
  PRIMARY KEY (id_apoyo),
  CONSTRAINT uq_apoyo_resolucion UNIQUE (id_resolucion),
  CONSTRAINT ck_apoyo_monto CHECK (monto_o_equivalencia >= 0),
  CONSTRAINT fk_apoyo_resolucion FOREIGN KEY (id_resolucion) REFERENCES RESOLUCION(id_resolucion) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 20. COMPROBANTE_REQUERIDO
CREATE TABLE COMPROBANTE_REQUERIDO (
  id_comprobante_requerido INT          NOT NULL AUTO_INCREMENT,
  id_apoyo                 INT          NOT NULL,
  nombre_comprobante       VARCHAR(120) NOT NULL,
  descripcion              VARCHAR(500) NULL,
  plazo_entrega_dias       INT          NOT NULL,          -- días desde la aceptación del apoyo
  PRIMARY KEY (id_comprobante_requerido),
  CONSTRAINT ck_comprobante_plazo CHECK (plazo_entrega_dias > 0),
  CONSTRAINT fk_comprobante_apoyo FOREIGN KEY (id_apoyo) REFERENCES APOYO(id_apoyo) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 21. ENTREGA_COMPROBANTE
CREATE TABLE ENTREGA_COMPROBANTE (
  id_entrega                INT          NOT NULL AUTO_INCREMENT,
  id_comprobante_requerido  INT          NOT NULL,
  ruta_archivo              VARCHAR(500) NOT NULL,
  fecha_entrega             DATETIME     NOT NULL,
  estado_validacion         VARCHAR(25)  NOT NULL DEFAULT 'ENTREGADO_EN_REVISION',
  id_usuario_validador      INT          NULL,
  fecha_validacion          DATETIME     NULL,
  PRIMARY KEY (id_entrega),
  CONSTRAINT ck_entrega_estado CHECK (estado_validacion IN ('ENTREGADO_EN_REVISION','VALIDADO','NO_VALIDADO')),
  CONSTRAINT ck_entrega_validacion CHECK (
        (estado_validacion = 'ENTREGADO_EN_REVISION' AND id_usuario_validador IS NULL AND fecha_validacion IS NULL)
     OR (estado_validacion <> 'ENTREGADO_EN_REVISION' AND id_usuario_validador IS NOT NULL AND fecha_validacion IS NOT NULL)),
  CONSTRAINT fk_entrega_comprobante FOREIGN KEY (id_comprobante_requerido) REFERENCES COMPROBANTE_REQUERIDO(id_comprobante_requerido) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_entrega_validador   FOREIGN KEY (id_usuario_validador)     REFERENCES USUARIO(id_usuario)  ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 22. INCUMPLIMIENTO (1 a 1 con COMPROBANTE_REQUERIDO)
CREATE TABLE INCUMPLIMIENTO (
  id_comprobante_requerido INT          NOT NULL,
  motivo                   VARCHAR(300) NOT NULL,
  fecha_registro           DATETIME     NOT NULL,
  PRIMARY KEY (id_comprobante_requerido),
  CONSTRAINT fk_incumplimiento_comprobante FOREIGN KEY (id_comprobante_requerido) REFERENCES COMPROBANTE_REQUERIDO(id_comprobante_requerido) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- 23. REGISTRO_AUDITORIA (bitácora inalterable)
CREATE TABLE REGISTRO_AUDITORIA (
  id_registro           BIGINT      NOT NULL AUTO_INCREMENT,
  id_usuario            INT         NOT NULL,
  fecha_hora            DATETIME    NOT NULL,
  accion                VARCHAR(40) NOT NULL,
  entidad_afectada      VARCHAR(60) NOT NULL,
  id_registro_afectado  BIGINT      NOT NULL,
  valor_previo          TEXT        NULL,
  valor_nuevo           TEXT        NULL,
  PRIMARY KEY (id_registro),
  CONSTRAINT fk_auditoria_usuario FOREIGN KEY (id_usuario) REFERENCES USUARIO(id_usuario) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB;

-- ----------------------------------------------------------------------------
-- Catálogo inicial de roles (los valores coinciden con los usados por los triggers)
-- ----------------------------------------------------------------------------
INSERT INTO ROL (nombre_rol) VALUES
  ('ESTUDIANTE'),
  ('RESPONSABLE_PROGRAMA'),
  ('REVISOR'),
  ('INTEGRANTE_COMITE'),
  ('RESPONSABLE_ADMINISTRATIVO'),
  ('COORDINADOR_INSTITUCIONAL'),
  ('ADMINISTRADOR');

INSERT INTO PROGRAMA (nombre, descripcion) VALUES
  ('Bienestar estudiantil', 'Apoyos de alimentación y transporte.'),
  ('Becas académicas', 'Apoyos para material y desempeño académico.');

-- Los usuarios se crean desde la aplicación con password_hash generado por el backend (nunca texto plano).

-- ============================================================================
-- TRIGGERS DE REGLAS DE NEGOCIO
-- ============================================================================
DELIMITER $$

-- Función auxiliar: usuario de la sesión (TG-19). Sin usuario no se permite ninguna operación auditada.
CREATE FUNCTION fn_usuario_app() RETURNS INT NOT DETERMINISTIC READS SQL DATA
BEGIN
  IF @id_usuario_app IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Operación sin usuario en sesión (TG-19).';
  END IF;
  RETURN @id_usuario_app;
END$$

-- ---------- TG-01: SOLICITUD BEFORE INSERT ----------
CREATE TRIGGER trg_solicitud_bi BEFORE INSERT ON SOLICITUD FOR EACH ROW
BEGIN
  DECLARE v_estado VARCHAR(15);
  DECLARE v_ap DATETIME;
  DECLARE v_ci DATETIME;
  DECLARE v_est VARCHAR(15);
  SELECT estado, fecha_apertura, fecha_cierre INTO v_estado, v_ap, v_ci
    FROM CONVOCATORIA WHERE id_convocatoria = NEW.id_convocatoria;
  IF v_estado IS NULL OR v_estado <> 'PUBLICADA' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-01: la convocatoria no está publicada.';
  END IF;
  IF NOW() < v_ap OR NOW() >= v_ci THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-01: la convocatoria no está vigente.';
  END IF;
  SELECT estatus_academico INTO v_est FROM ESTUDIANTE WHERE id_usuario = NEW.id_estudiante;
  IF v_est IS NULL OR v_est <> 'ACTIVO' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-01: el estudiante no tiene estatus ACTIVO.';
  END IF;
END$$

-- ---------- TG-02: SOLICITUD BEFORE UPDATE ----------
CREATE TRIGGER trg_solicitud_bu BEFORE UPDATE ON SOLICITUD FOR EACH ROW
BEGIN
  DECLARE v_ci DATETIME;
  IF OLD.estado = 'BORRADOR' AND NEW.estado = 'ENVIADA' THEN
    SELECT fecha_cierre INTO v_ci FROM CONVOCATORIA WHERE id_convocatoria = NEW.id_convocatoria;
    IF NOW() >= v_ci THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-02: el envío es posterior a la fecha de cierre.';
    END IF;
    SET NEW.fecha_presentacion = NOW();
    IF NEW.folio IS NULL THEN
      SET NEW.folio = CONCAT('SIG-', YEAR(NOW()), '-', LPAD(NEW.id_solicitud, 4, '0'));
    END IF;
  END IF;
  IF OLD.estado NOT IN ('BORRADOR','ENVIADA','CON_INCIDENCIAS')
     AND NOT (NEW.informacion_capturada <=> OLD.informacion_capturada) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-02: no se pueden editar los datos de la solicitud en esta etapa.';
  END IF;
  SET NEW.fecha_modificacion = NOW();
END$$

-- ---------- TG-03: DOCUMENTO BEFORE INSERT (versionado, máximo 2 versiones) ----------
CREATE TRIGGER trg_documento_bi BEFORE INSERT ON DOCUMENTO FOR EACH ROW
BEGIN
  DECLARE v_estado VARCHAR(20);
  DECLARE v_conv_s INT;
  DECLARE v_conv_r INT;
  DECLARE v_ver INT;
  SELECT estado, id_convocatoria INTO v_estado, v_conv_s FROM SOLICITUD WHERE id_solicitud = NEW.id_solicitud;
  IF v_estado NOT IN ('BORRADOR','ENVIADA','CON_INCIDENCIAS') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-03: no es posible modificar documentos porque la solicitud está en revisión.';
  END IF;
  SELECT id_convocatoria INTO v_conv_r FROM DOCUMENTO_REQUERIDO WHERE id_documento_requerido = NEW.id_documento_requerido;
  IF v_conv_r <> v_conv_s THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-03: el documento requerido no pertenece a la convocatoria.';
  END IF;
  SELECT COALESCE(MAX(version), 0) + 1 INTO v_ver FROM DOCUMENTO
   WHERE id_solicitud = NEW.id_solicitud AND id_documento_requerido = NEW.id_documento_requerido;
  IF v_ver > 2 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-03: ya utilizaste tu único intento de corrección.';
  END IF;
  SET NEW.version = v_ver;
  SET NEW.vigente = TRUE;
END$$

-- ---------- TG-05: DOCUMENTO BEFORE UPDATE / DELETE (inmutable salvo vigente TRUE -> FALSE) ----------
CREATE TRIGGER trg_documento_bu BEFORE UPDATE ON DOCUMENTO FOR EACH ROW
BEGIN
  IF NOT (OLD.vigente = TRUE AND NEW.vigente = FALSE
          AND NEW.id_solicitud <=> OLD.id_solicitud
          AND NEW.id_documento_requerido <=> OLD.id_documento_requerido
          AND NEW.nombre_archivo <=> OLD.nombre_archivo
          AND NEW.ruta_archivo <=> OLD.ruta_archivo
          AND NEW.fecha_carga <=> OLD.fecha_carga
          AND NEW.version <=> OLD.version) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-05: los documentos son inmutables; solo puede marcarse como no vigente.';
  END IF;
END$$

CREATE TRIGGER trg_documento_bd BEFORE DELETE ON DOCUMENTO FOR EACH ROW
BEGIN
  DECLARE v_estado VARCHAR(20);
  SELECT estado INTO v_estado FROM SOLICITUD WHERE id_solicitud = OLD.id_solicitud;
  IF v_estado <> 'BORRADOR' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-05: solo se pueden borrar documentos de solicitudes en BORRADOR.';
  END IF;
END$$

-- ---------- TG-06: ASIGNACION BEFORE INSERT ----------
CREATE TRIGGER trg_asignacion_bi BEFORE INSERT ON ASIGNACION FOR EACH ROW
BEGIN
  DECLARE v_roles INT DEFAULT 0;
  SELECT COUNT(*) INTO v_roles
    FROM USUARIO_ROL ur JOIN ROL r ON r.id_rol = ur.id_rol
   WHERE ur.id_usuario = NEW.id_usuario_evaluador
     AND r.nombre_rol IN ('REVISOR','INTEGRANTE_COMITE');
  IF v_roles = 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-06: el usuario no tiene rol REVISOR ni INTEGRANTE_COMITE.';
  END IF;
  IF EXISTS (SELECT 1 FROM RESOLUCION WHERE id_solicitud = NEW.id_solicitud) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-06: la solicitud ya tiene resolución.';
  END IF;
  IF NEW.id_usuario_evaluador = (SELECT id_estudiante FROM SOLICITUD WHERE id_solicitud = NEW.id_solicitud) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-06: el evaluador no puede ser el solicitante.';
  END IF;
END$$

-- ---------- TG-07: ASIGNACION BEFORE UPDATE ----------
CREATE TRIGGER trg_asignacion_bu BEFORE UPDATE ON ASIGNACION FOR EACH ROW
BEGIN
  IF OLD.conflicto_interes = TRUE AND NEW.conflicto_interes = FALSE THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-07: no se puede retirar un conflicto de interés declarado.';
  END IF;
  IF OLD.estado = 'CONCLUIDA' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-07: la asignación ya está concluida.';
  END IF;
  IF NEW.conflicto_interes = TRUE AND OLD.conflicto_interes = FALSE THEN
    SET NEW.estado = 'REASIGNADA';
  END IF;
END$$

-- ---------- TG-08: VALORACION BEFORE INSERT ----------
CREATE TRIGGER trg_valoracion_bi BEFORE INSERT ON VALORACION FOR EACH ROW
BEGIN
  DECLARE v_conf BOOLEAN;
  DECLARE v_est_asig VARCHAR(15);
  DECLARE v_sol INT;
  DECLARE v_estado_sol VARCHAR(20);
  DECLARE v_exp BOOLEAN;
  DECLARE v_elig BOOLEAN;
  DECLARE v_conv_s INT;
  DECLARE v_conv_c INT;
  DECLARE v_min DECIMAL(6,2);
  DECLARE v_max DECIMAL(6,2);
  SELECT conflicto_interes, estado, id_solicitud INTO v_conf, v_est_asig, v_sol
    FROM ASIGNACION WHERE id_asignacion = NEW.id_asignacion;
  IF v_conf THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-08: conflicto de interés declarado; no se puede calificar.';
  END IF;
  IF v_est_asig <> 'ASIGNADA' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-08: la asignación no está activa.';
  END IF;
  SELECT estado, expediente_completo, es_elegible, id_convocatoria
    INTO v_estado_sol, v_exp, v_elig, v_conv_s
    FROM SOLICITUD WHERE id_solicitud = v_sol;
  IF v_estado_sol <> 'EN_EVALUACION' OR v_exp = FALSE OR v_elig = FALSE THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-08: la solicitud no está en evaluación con expediente completo y elegible.';
  END IF;
  SELECT id_convocatoria, escala_minima, escala_maxima INTO v_conv_c, v_min, v_max
    FROM CRITERIO_EVALUACION WHERE id_criterio = NEW.id_criterio;
  IF v_conv_c <> v_conv_s THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-08: el criterio no pertenece a la convocatoria de la solicitud.';
  END IF;
  IF NEW.puntaje_otorgado < v_min OR NEW.puntaje_otorgado > v_max THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-08: el puntaje está fuera de la escala del criterio.';
  END IF;
END$$

-- ---------- TG-09: VALORACION BEFORE UPDATE / DELETE (bloqueadas tras la resolución) ----------
CREATE TRIGGER trg_valoracion_bu BEFORE UPDATE ON VALORACION FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM ASIGNACION a JOIN RESOLUCION r ON r.id_solicitud = a.id_solicitud
              WHERE a.id_asignacion = OLD.id_asignacion) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-09: las valoraciones no pueden modificarse después de la resolución.';
  END IF;
END$$

CREATE TRIGGER trg_valoracion_bd BEFORE DELETE ON VALORACION FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM ASIGNACION a JOIN RESOLUCION r ON r.id_solicitud = a.id_solicitud
              WHERE a.id_asignacion = OLD.id_asignacion) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-09: las valoraciones no pueden borrarse después de la resolución.';
  END IF;
END$$

-- ---------- TG-10: OPINION_COMITE BEFORE INSERT ----------
CREATE TRIGGER trg_opinion_bi BEFORE INSERT ON OPINION_COMITE FOR EACH ROW
BEGIN
  DECLARE v_rol INT DEFAULT 0;
  DECLARE v_asig INT DEFAULT 0;
  DECLARE v_estado VARCHAR(20);
  SELECT COUNT(*) INTO v_rol FROM USUARIO_ROL ur JOIN ROL r ON r.id_rol = ur.id_rol
   WHERE ur.id_usuario = NEW.id_usuario AND r.nombre_rol = 'INTEGRANTE_COMITE';
  SELECT COUNT(*) INTO v_asig FROM ASIGNACION
   WHERE id_solicitud = NEW.id_solicitud AND id_usuario_evaluador = NEW.id_usuario AND conflicto_interes = FALSE;
  SELECT estado INTO v_estado FROM SOLICITUD WHERE id_solicitud = NEW.id_solicitud;
  IF v_rol = 0 OR v_asig = 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-10: el usuario no es integrante de comité asignado sin conflicto.';
  END IF;
  IF v_estado <> 'EN_EVALUACION' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-10: la solicitud no está en evaluación.';
  END IF;
  IF EXISTS (SELECT 1 FROM RESOLUCION WHERE id_solicitud = NEW.id_solicitud) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-10: la solicitud ya tiene resolución.';
  END IF;
END$$

-- ---------- TG-11: RESOLUCION BEFORE INSERT ----------
CREATE TRIGGER trg_resolucion_bi BEFORE INSERT ON RESOLUCION FOR EACH ROW
BEGIN
  DECLARE v_rol INT DEFAULT 0;
  DECLARE v_prog INT;
  DECLARE v_exp BOOLEAN;
  DECLARE v_elig BOOLEAN;
  SELECT COUNT(*) INTO v_rol FROM USUARIO_ROL ur JOIN ROL r ON r.id_rol = ur.id_rol
   WHERE ur.id_usuario = NEW.id_usuario_responsable AND r.nombre_rol = 'RESPONSABLE_PROGRAMA';
  SELECT c.id_programa, s.expediente_completo, s.es_elegible INTO v_prog, v_exp, v_elig
    FROM SOLICITUD s JOIN CONVOCATORIA c ON c.id_convocatoria = s.id_convocatoria
   WHERE s.id_solicitud = NEW.id_solicitud;
  IF v_rol = 0 OR NOT EXISTS (SELECT 1 FROM PROGRAMA_RESPONSABLE
        WHERE id_programa = v_prog AND id_usuario = NEW.id_usuario_responsable) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-11: el emisor no es responsable del programa.';
  END IF;
  IF NEW.resultado IN ('BENEFICIADA','NO_BENEFICIADA','ELEGIBLE_SIN_APOYO') AND NOT (v_exp AND v_elig) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-11: solo expedientes completos y elegibles pueden resolverse así.';
  END IF;
  IF NEW.resultado = 'NO_ELEGIBLE' AND v_elig = TRUE THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-11: una solicitud elegible no puede resolverse como NO_ELEGIBLE.';
  END IF;
  IF NEW.decision_estudiante IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-11: la respuesta del estudiante se registra después de la resolución.';
  END IF;
END$$

-- ---------- TG-12: RESOLUCION BEFORE UPDATE / DELETE ----------
CREATE TRIGGER trg_resolucion_bu BEFORE UPDATE ON RESOLUCION FOR EACH ROW
BEGIN
  IF OLD.decision_estudiante IS NOT NULL
     AND (NEW.resultado <> OLD.resultado OR NEW.id_solicitud <> OLD.id_solicitud
          OR NOT (NEW.decision_estudiante <=> OLD.decision_estudiante)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-12: con respuesta del estudiante registrada no se puede cambiar la resolución.';
  END IF;
END$$

CREATE TRIGGER trg_resolucion_bd BEFORE DELETE ON RESOLUCION FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-12: las resoluciones no se eliminan.';
END$$

-- ---------- TG-13: APOYO BEFORE INSERT ----------
CREATE TRIGGER trg_apoyo_bi BEFORE INSERT ON APOYO FOR EACH ROW
BEGIN
  DECLARE v_res VARCHAR(20);
  SELECT resultado INTO v_res FROM RESOLUCION WHERE id_resolucion = NEW.id_resolucion;
  IF v_res <> 'BENEFICIADA' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-13: solo una resolución BENEFICIADA genera apoyo.';
  END IF;
END$$

-- ---------- TG-14: COMPROBANTE_REQUERIDO BEFORE INSERT ----------
CREATE TRIGGER trg_comprobante_bi BEFORE INSERT ON COMPROBANTE_REQUERIDO FOR EACH ROW
BEGIN
  DECLARE v_dec VARCHAR(10);
  SELECT r.decision_estudiante INTO v_dec
    FROM APOYO a JOIN RESOLUCION r ON r.id_resolucion = a.id_resolucion
   WHERE a.id_apoyo = NEW.id_apoyo;
  IF v_dec IS NULL OR v_dec <> 'ACEPTA' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-14: solo se da seguimiento a apoyos aceptados.';
  END IF;
END$$

-- ---------- TG-15: INCUMPLIMIENTO BEFORE INSERT ----------
CREATE TRIGGER trg_incumplimiento_bi BEFORE INSERT ON INCUMPLIMIENTO FOR EACH ROW
BEGIN
  DECLARE v_resp DATETIME;
  DECLARE v_plazo INT;
  IF EXISTS (SELECT 1 FROM ENTREGA_COMPROBANTE WHERE id_comprobante_requerido = NEW.id_comprobante_requerido) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-15: existe una entrega; no procede el incumplimiento.';
  END IF;
  SELECT r.fecha_respuesta_estudiante, cr.plazo_entrega_dias INTO v_resp, v_plazo
    FROM COMPROBANTE_REQUERIDO cr
    JOIN APOYO a ON a.id_apoyo = cr.id_apoyo
    JOIN RESOLUCION r ON r.id_resolucion = a.id_resolucion
   WHERE cr.id_comprobante_requerido = NEW.id_comprobante_requerido;
  IF NOW() <= DATE_ADD(v_resp, INTERVAL v_plazo DAY) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-15: el plazo de entrega aún no vence.';
  END IF;
END$$

-- ---------- TG-16: CONVOCATORIA BEFORE UPDATE ----------
CREATE TRIGGER trg_convocatoria_bu BEFORE UPDATE ON CONVOCATORIA FOR EACH ROW
BEGIN
  DECLARE v_sum DECIMAL(7,2);
  IF NOW() >= OLD.fecha_cierre THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-16: la convocatoria ya cerró y no puede modificarse.';
  END IF;
  IF NEW.estado = 'PUBLICADA' THEN
    IF NOT EXISTS (SELECT 1 FROM PROGRAMA_RESPONSABLE WHERE id_programa = NEW.id_programa) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-16: el programa debe tener al menos un responsable.';
    END IF;
    SELECT COALESCE(SUM(ponderacion), 0) INTO v_sum FROM CRITERIO_EVALUACION WHERE id_convocatoria = NEW.id_convocatoria;
    IF v_sum <> 100 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-16: las ponderaciones de los criterios deben sumar 100 %.';
    END IF;
  END IF;
END$$

-- ---------- TG-18: REGISTRO_AUDITORIA inalterable ----------
CREATE TRIGGER trg_auditoria_bu BEFORE UPDATE ON REGISTRO_AUDITORIA FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-18: la bitácora no puede modificarse.';
END$$

CREATE TRIGGER trg_auditoria_bd BEFORE DELETE ON REGISTRO_AUDITORIA FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TG-18: la bitácora no puede borrarse.';
END$$

-- ============================================================================
-- TG-19: AUDITORÍA (AFTER INSERT/UPDATE/DELETE) - se incluyen las tablas principales
-- ============================================================================
CREATE TRIGGER trg_solicitud_ai_aud AFTER INSERT ON SOLICITUD FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'INSERT', 'SOLICITUD', NEW.id_solicitud, NULL, NEW.estado)$$

CREATE TRIGGER trg_solicitud_au_aud AFTER UPDATE ON SOLICITUD FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'CAMBIO_ESTADO', 'SOLICITUD', NEW.id_solicitud, OLD.estado, NEW.estado)$$

CREATE TRIGGER trg_documento_ai_aud AFTER INSERT ON DOCUMENTO FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'INSERT', 'DOCUMENTO', NEW.id_documento, NULL, NEW.nombre_archivo)$$

CREATE TRIGGER trg_incidencia_ai_aud AFTER INSERT ON INCIDENCIA FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'INSERT', 'INCIDENCIA', NEW.id_incidencia, NULL, NEW.tipo_incidencia)$$

CREATE TRIGGER trg_asignacion_ai_aud AFTER INSERT ON ASIGNACION FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'INSERT', 'ASIGNACION', NEW.id_asignacion, NULL, NEW.tipo_asignacion)$$

CREATE TRIGGER trg_asignacion_au_aud AFTER UPDATE ON ASIGNACION FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'CAMBIO_ESTADO', 'ASIGNACION', NEW.id_asignacion, OLD.estado, NEW.estado)$$

CREATE TRIGGER trg_valoracion_ai_aud AFTER INSERT ON VALORACION FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'INSERT', 'VALORACION', NEW.id_valoracion, NULL, NEW.puntaje_otorgado)$$

CREATE TRIGGER trg_opinion_ai_aud AFTER INSERT ON OPINION_COMITE FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'INSERT', 'OPINION_COMITE', NEW.id_opinion, NULL, NEW.decision)$$

CREATE TRIGGER trg_resolucion_ai_aud AFTER INSERT ON RESOLUCION FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'INSERT', 'RESOLUCION', NEW.id_resolucion, NULL, NEW.resultado)$$

-- ---------- Ciclo de la solicitud: el resultado de la resolución pasa a SOLICITUD.estado ----------
CREATE TRIGGER trg_resolucion_ai_estado AFTER INSERT ON RESOLUCION FOR EACH ROW
  UPDATE SOLICITUD SET estado = NEW.resultado WHERE id_solicitud = NEW.id_solicitud$$

CREATE TRIGGER trg_resolucion_au_aud AFTER UPDATE ON RESOLUCION FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'UPDATE', 'RESOLUCION', NEW.id_resolucion, OLD.decision_estudiante, NEW.decision_estudiante)$$

CREATE TRIGGER trg_apoyo_ai_aud AFTER INSERT ON APOYO FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'INSERT', 'APOYO', NEW.id_apoyo, NULL, NEW.monto_o_equivalencia)$$

CREATE TRIGGER trg_convocatoria_ai_aud AFTER INSERT ON CONVOCATORIA FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'INSERT', 'CONVOCATORIA', NEW.id_convocatoria, NULL, NEW.estado)$$

CREATE TRIGGER trg_convocatoria_au_aud AFTER UPDATE ON CONVOCATORIA FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'UPDATE', 'CONVOCATORIA', NEW.id_convocatoria, OLD.estado, NEW.estado)$$

CREATE TRIGGER trg_entrega_ai_aud AFTER INSERT ON ENTREGA_COMPROBANTE FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'INSERT', 'ENTREGA_COMPROBANTE', NEW.id_entrega, NULL, NEW.estado_validacion)$$

CREATE TRIGGER trg_entrega_au_aud AFTER UPDATE ON ENTREGA_COMPROBANTE FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'CAMBIO_ESTADO', 'ENTREGA_COMPROBANTE', NEW.id_entrega, OLD.estado_validacion, NEW.estado_validacion)$$

CREATE TRIGGER trg_incumplimiento_ai_aud AFTER INSERT ON INCUMPLIMIENTO FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'INSERT', 'INCUMPLIMIENTO', NEW.id_comprobante_requerido, NULL, NEW.motivo)$$

CREATE TRIGGER trg_usuario_ai_aud AFTER INSERT ON USUARIO FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'INSERT', 'USUARIO', NEW.id_usuario, NULL, NEW.correo)$$

CREATE TRIGGER trg_usuario_au_aud AFTER UPDATE ON USUARIO FOR EACH ROW
  INSERT INTO REGISTRO_AUDITORIA (id_usuario, fecha_hora, accion, entidad_afectada, id_registro_afectado, valor_previo, valor_nuevo)
  VALUES (fn_usuario_app(), NOW(), 'UPDATE', 'USUARIO', NEW.id_usuario, OLD.activo, NEW.activo)$$

DELIMITER ;

-- ============================================================================
-- Permisos: la aplicación no debe poder alterar la bitácora (C19 / TG-18).
-- Ejecutar con un usuario administrador, reemplazando 'sigae_app'@'%' por el usuario real:
--   CREATE USER 'sigae_app'@'%' IDENTIFIED BY 'cambiar_esta_clave';
--   GRANT SELECT, INSERT, UPDATE, DELETE ON sigae.* TO 'sigae_app'@'%';
--   REVOKE UPDATE, DELETE ON sigae.REGISTRO_AUDITORIA FROM 'sigae_app'@'%';
-- ============================================================================
