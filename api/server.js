/* ============================================================
   SIGAE · API del flujo del estudiante
   Conecta index.html con la base MySQL creada por db/schema_sigae.sql.
   Variables de entorno (ver README):
     DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME
     JWT_SECRET, PORT, UPLOAD_DIR, SESION_MINUTOS, MAX_MB
   ============================================================ */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');

const PORT = Number(process.env.PORT || 3000);
const SESION_MIN = Number(process.env.SESION_MINUTOS || 30);
const MAX_MB = Number(process.env.MAX_MB || 5);
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET) console.warn('AVISO: JWT_SECRET no definido; las sesiones se invalidan al reiniciar.');

const pool = mysql.createPool({ ...require('./db-config'), connectionLimit: 10, dateStrings: false });

/* Ejecuta fn con una conexión de la que se fija la sesión (TG-19 necesita @id_usuario_app). */
async function conUsuario(idUsuario, fn) {
  const conn = await pool.getConnection();
  try {
    await conn.query("SET time_zone = '+00:00'");
    await conn.query('SET @id_usuario_app = ?', [idUsuario]);
    return await fn(conn);
  } finally {
    conn.release();
  }
}

const app = express();
app.use(express.json({ limit: '100kb' }));
// Solo se publican la página y sus recursos; el código de la API y los scripts SQL no son públicos.
const RAIZ_WEB = path.join(__dirname, '..');
app.get('/', (req, res) => res.sendFile(path.join(RAIZ_WEB, 'index.html')));
app.use('/assets', express.static(path.join(RAIZ_WEB, 'assets')));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_MB * 1024 * 1024 } });

/* ---------- Utilidades ---------- */
const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => responderError(res, e));

function responderError(res, e) {
  // Errores lanzados por los triggers (SQLSTATE 45000 = SIGNAL) traen el mensaje TG-xx
  if (e && (e.sqlState === '45000' || e.errno === 1644)) {
    return res.status(422).json({ error: (e.sqlMessage || e.message).replace(/^TG-\d+:\s*/, '') });
  }
  if (e && e.errno === 1062) {
    return res.status(409).json({ error: 'Ya existe un registro igual (por ejemplo, una solicitud para esta convocatoria).' });
  }
  if (e && e.status) return res.status(e.status).json({ error: e.message });
  console.error(e);
  return res.status(500).json({ error: 'Error interno del servidor.' });
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Sesión no iniciada.' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    return next();
  } catch (_) {
    return res.status(401).json({ error: 'La sesión expiró. Vuelve a iniciar sesión.' });
  }
}

function soloEstudiante(req, res, next) {
  if (!req.user.roles.includes('ESTUDIANTE')) {
    return res.status(403).json({ error: 'Esta versión conectada solo incluye el flujo del estudiante.' });
  }
  return next();
}

/* Verifica que la solicitud exista y pertenezca al estudiante autenticado */
async function solicitudDeEstudiante(conn, idSolicitud, idUsuario) {
  const [rows] = await conn.query(
    'SELECT id_solicitud, estado, id_convocatoria FROM SOLICITUD WHERE id_solicitud = ? AND id_estudiante = ?',
    [idSolicitud, idUsuario]
  );
  if (!rows.length) throw httpError(404, 'Solicitud no encontrada.');
  return rows[0];
}

/* ---------- Acceso ---------- */
app.post('/api/login', wrap(async (req, res) => {
  const correo = String((req.body && req.body.correo) || '').trim().toLowerCase();
  const password = String((req.body && req.body.password) || '');
  const [usuarios] = await pool.query(
    'SELECT id_usuario, nombre, correo, password_hash, activo FROM USUARIO WHERE correo = ?', [correo]);
  const u = usuarios[0];
  // Mismo mensaje para correo inexistente y contraseña incorrecta
  const ok = u && (await bcrypt.compare(password, u.password_hash));
  if (!ok) return res.status(401).json({ error: 'Credenciales incorrectas.' });
  if (!u.activo) return res.status(403).json({ error: 'Cuenta inactiva. Contacta al administrador.' });
  const [roles] = await pool.query(
    'SELECT r.nombre_rol FROM USUARIO_ROL ur JOIN ROL r ON r.id_rol = ur.id_rol WHERE ur.id_usuario = ?', [u.id_usuario]);
  const user = { id: u.id_usuario, nombre: u.nombre, correo: u.correo, roles: roles.map(r => r.nombre_rol) };
  const token = jwt.sign(user, JWT_SECRET, { expiresIn: `${SESION_MIN}m` });
  res.json({ token, user, sesionMinutos: SESION_MIN, maxMb: MAX_MB });
}));

app.get('/api/me', auth, (req, res) => res.json({ user: req.user, sesionMinutos: SESION_MIN, maxMb: MAX_MB }));

/* ---------- Estado del estudiante (alimenta todas las pantallas del flujo) ---------- */
app.get('/api/estudiante/estado', auth, soloEstudiante, wrap(async (req, res) => {
  const idU = req.user.id;
  const data = await conUsuario(idU, async conn => {
    const [[est]] = await conn.query(
      `SELECT matricula, semestre, programa_educativo, promedio, estatus_academico
         FROM ESTUDIANTE WHERE id_usuario = ?`, [idU]);

    const [convs] = await conn.query(
      `SELECT c.id_convocatoria, c.nombre, c.objetivo, c.poblacion_objetivo,
              DATE_FORMAT(c.fecha_apertura,'%Y-%m-%d') AS apertura,
              DATE_FORMAT(c.fecha_cierre,'%Y-%m-%d') AS cierre,
              DATE_FORMAT(c.fecha_resultados,'%Y-%m-%d') AS resultados,
              c.cupo, c.recursos_presupuestales, c.estado, p.nombre AS programa
         FROM CONVOCATORIA c JOIN PROGRAMA p ON p.id_programa = c.id_programa
        WHERE c.estado = 'PUBLICADA' ORDER BY c.id_convocatoria`);
    const ids = convs.map(c => c.id_convocatoria);
    let reqs = [], docsReq = [], crits = [];
    if (ids.length) {
      [reqs] = await conn.query('SELECT id_convocatoria, descripcion FROM REQUISITO WHERE id_convocatoria IN (?)', [ids]);
      [docsReq] = await conn.query(
        'SELECT id_convocatoria, tipo_documento, es_obligatorio FROM DOCUMENTO_REQUERIDO WHERE id_convocatoria IN (?)', [ids]);
      [crits] = await conn.query(
        'SELECT id_convocatoria, nombre, escala_minima, escala_maxima, ponderacion FROM CRITERIO_EVALUACION WHERE id_convocatoria IN (?)', [ids]);
    }
    const convFront = convs.map(c => ({
      id: c.id_convocatoria,
      nombre: c.nombre,
      programa: c.programa,
      tipo: 'Apoyo',
      estado: c.estado,
      apertura: c.apertura,
      cierre: c.cierre,
      resultados: c.resultados,
      cupo: c.cupo,
      presupuesto: Number(c.recursos_presupuestales),
      objetivo: c.objetivo,
      poblacion: c.poblacion_objetivo,
      requisitos: reqs.filter(r => r.id_convocatoria === c.id_convocatoria).map(r => r.descripcion),
      docs: docsReq.filter(d => d.id_convocatoria === c.id_convocatoria)
        .map(d => `${d.tipo_documento} (PDF)`),
      criterios: crits.filter(k => k.id_convocatoria === c.id_convocatoria)
        .map(k => ({ n: k.nombre, p: Number(k.ponderacion), m: Number(k.escala_minima), M: Number(k.escala_maxima) })),
    }));

    const [sols] = await conn.query(
      `SELECT s.id_solicitud, s.folio, s.id_convocatoria, s.estado, s.expediente_completo, s.es_elegible, s.informacion_capturada,
              DATE_FORMAT(s.fecha_presentacion,'%Y-%m-%d') AS fecha
         FROM SOLICITUD s WHERE s.id_estudiante = ? ORDER BY s.id_solicitud`, [idU]);
    const solIds = sols.map(s => s.id_solicitud);

    let resols = [], docs = [], incid = [], apoyos = [], comps = [], entregas = [];
    if (solIds.length) {
      [resols] = await conn.query(
        `SELECT r.id_resolucion, r.id_solicitud, r.resultado, r.justificacion_resolucion,
                DATE_FORMAT(r.fecha_limite_aceptacion,'%Y-%m-%d') AS limite,
                r.decision_estudiante, DATE_FORMAT(r.fecha_respuesta_estudiante,'%Y-%m-%d') AS fechaResp
           FROM RESOLUCION r WHERE r.id_solicitud IN (?)`, [solIds]);
      [docs] = await conn.query(
        `SELECT d.id_documento, d.id_solicitud, dr.tipo_documento, d.nombre_archivo, d.version, d.vigente,
                DATE_FORMAT(d.fecha_carga,'%Y-%m-%dT%H:%i:%s') AS fecha
           FROM DOCUMENTO d JOIN DOCUMENTO_REQUERIDO dr ON dr.id_documento_requerido = d.id_documento_requerido
          WHERE d.id_solicitud IN (?) ORDER BY d.id_documento`, [solIds]);
      [incid] = await conn.query(
        `SELECT d.id_solicitud, i.tipo_incidencia, i.motivo, DATE_FORMAT(i.fecha_registro,'%Y-%m-%d') AS fecha
           FROM INCIDENCIA i JOIN DOCUMENTO d ON d.id_documento = i.id_documento
          WHERE d.id_solicitud IN (?)`, [solIds]);
      [apoyos] = await conn.query(
        `SELECT a.id_apoyo, r.id_solicitud, a.tipo_apoyo, a.monto_o_equivalencia, a.descripcion, a.periodicidad
           FROM APOYO a JOIN RESOLUCION r ON r.id_resolucion = a.id_resolucion
          WHERE r.id_solicitud IN (?)`, [solIds]);
      // Comprobantes solo de apoyos aceptados (TG-14). El límite cuenta desde la aceptación (TG-15).
      [comps] = await conn.query(
        `SELECT cr.id_comprobante_requerido, r.id_solicitud, cr.nombre_comprobante, cr.descripcion,
                DATE_FORMAT(DATE_ADD(r.fecha_respuesta_estudiante, INTERVAL cr.plazo_entrega_dias DAY),'%Y-%m-%d') AS limite,
                (NOW() > DATE_ADD(r.fecha_respuesta_estudiante, INTERVAL cr.plazo_entrega_dias DAY)) AS vencido
           FROM COMPROBANTE_REQUERIDO cr
           JOIN APOYO a ON a.id_apoyo = cr.id_apoyo
           JOIN RESOLUCION r ON r.id_resolucion = a.id_resolucion
          WHERE r.id_solicitud IN (?) AND r.decision_estudiante = 'ACEPTA'
          ORDER BY cr.id_comprobante_requerido`, [solIds]);
      const compIds = comps.map(c => c.id_comprobante_requerido);
      if (compIds.length) {
        [entregas] = await conn.query(
          `SELECT e.id_entrega, e.id_comprobante_requerido, e.ruta_archivo, e.estado_validacion,
                  DATE_FORMAT(e.fecha_entrega,'%Y-%m-%dT%H:%i:%s') AS fecha
             FROM ENTREGA_COMPROBANTE e WHERE e.id_comprobante_requerido IN (?) ORDER BY e.id_entrega`, [compIds]);
      }
    }
    const solFront = sols.map(s => {
      const r = resols.find(x => x.id_solicitud === s.id_solicitud);
      return {
        id: String(s.id_solicitud),
        dbId: s.id_solicitud,
        folio: s.folio,
        conv: s.id_convocatoria,
        est: req.user.nombre,
        estado: s.estado,
        exp: !!s.expediente_completo,
        elig: !!s.es_elegible,
        fecha: s.fecha,
        datos: datosDeSolicitud(s.informacion_capturada),
        resol: r ? {
          id: r.id_resolucion,
          resultado: r.resultado,
          justificacion: r.justificacion_resolucion,
          limite: r.limite,
          decision: r.decision_estudiante,
          fechaResp: r.fechaResp,
        } : null,
      };
    });
    return {
      est: est ? {
        matricula: est.matricula, programa: est.programa_educativo, semestre: est.semestre,
        promedio: Number(est.promedio), estatus: est.estatus_academico,
      } : null,
      convs: convFront,
      sols: solFront,
      docs: docs.map(d => ({ id: d.id_documento, sol: String(d.id_solicitud), req: d.tipo_documento,
        archivo: d.nombre_archivo, version: d.version, fecha: d.fecha, vigente: !!d.vigente })),
      incid: incid.map(i => ({ sol: String(i.id_solicitud), tipo: i.tipo_incidencia, motivo: i.motivo, fecha: i.fecha })),
      apoyos: apoyos.map(a => ({ id: a.id_apoyo, sol: String(a.id_solicitud), tipo: a.tipo_apoyo, monto: Number(a.monto_o_equivalencia),
        desc: a.descripcion, periodicidad: a.periodicidad })),
      comps: comps.map(c => ({ id: c.id_comprobante_requerido, sol: String(c.id_solicitud), nombre: c.nombre_comprobante,
        descripcion: c.descripcion, limite: c.limite, vencido: !!c.vencido })),
      entregas: entregas.map(e => ({ id: e.id_entrega, comp: e.id_comprobante_requerido,
        archivo: nombreDeRuta(e.ruta_archivo), fecha: e.fecha, estado: e.estado_validacion })),
    };
  });
  res.json(data);
}));

/* ---------- Solicitud ---------- */
// Crea la solicitud en BORRADOR. TG-01 (convocatoria vigente y estudiante ACTIVO) y la
// restricción UNIQUE (una solicitud por estudiante y convocatoria) se validan en la base.
app.post('/api/solicitudes', auth, soloEstudiante, wrap(async (req, res) => {
  const idConv = Number(req.body && req.body.id_convocatoria);
  if (!idConv) throw httpError(400, 'Selecciona una convocatoria.');
  const id = await conUsuario(req.user.id, async conn => {
    const [r] = await conn.query(
      'INSERT INTO SOLICITUD (id_estudiante, id_convocatoria, estado) VALUES (?, ?, ?)',
      [req.user.id, idConv, 'BORRADOR']);
    return r.insertId;
  });
  res.status(201).json({ id: String(id), dbId: id });
}));

// Envía la solicitud. El trigger TG-02 asigna folio y fecha de presentación.
app.post('/api/solicitudes/:id/enviar', auth, soloEstudiante, wrap(async (req, res) => {
  const idSol = Number(req.params.id);
  const folio = await conUsuario(req.user.id, async conn => {
    const s = await solicitudDeEstudiante(conn, idSol, req.user.id);
    if (s.estado !== 'BORRADOR') throw httpError(409, 'La solicitud ya fue enviada.');
    await conn.query("UPDATE SOLICITUD SET estado = 'ENVIADA' WHERE id_solicitud = ? AND estado = 'BORRADOR'", [idSol]);
    const [[row]] = await conn.query('SELECT folio FROM SOLICITUD WHERE id_solicitud = ?', [idSol]);
    return row.folio;
  });
  res.json({ folio });
}));

/* ---------- Datos complementarios (UI-04) ---------- */
// Se guardan en SOLICITUD.informacion_capturada (JSON). El trigger solo protege ese campo
// cuando la solicitud ya pasó de ENVIADA, así que se puede escribir en BORRADOR.
function datosDeSolicitud(texto) {
  try { return texto ? JSON.parse(texto) : null; } catch (_) { return null; }
}
app.post('/api/solicitudes/:id/datos', auth, soloEstudiante, wrap(async (req, res) => {
  const idSol = Number(req.params.id);
  const b = req.body || {};
  const integrantes = Number(b.integrantes);
  const ingreso = Number(b.ingreso);
  const motivo = String(b.motivo || '').trim();
  if (!Number.isInteger(integrantes) || integrantes < 1 || integrantes > 30) throw httpError(400, 'Indica de 1 a 30 integrantes del hogar.');
  if (!Number.isFinite(ingreso) || ingreso < 0) throw httpError(400, 'El ingreso mensual familiar no es válido.');
  if (!motivo) throw httpError(400, 'Escribe el motivo de la solicitud.');
  if (motivo.length > 500) throw httpError(400, 'El motivo no puede superar 500 caracteres.');
  const datos = { integrantes_hogar: integrantes, ingreso_mensual_familiar: Math.round(ingreso * 100) / 100, motivo };
  await conUsuario(req.user.id, async conn => {
    const s = await solicitudDeEstudiante(conn, idSol, req.user.id);
    if (s.estado !== 'BORRADOR') throw httpError(409, 'Solo puedes cambiar los datos mientras la solicitud está en borrador.');
    await conn.query('UPDATE SOLICITUD SET informacion_capturada = ? WHERE id_solicitud = ?', [JSON.stringify(datos), idSol]);
  });
  res.json({ ok: true, datos });
}));

/* ---------- Documentos ---------- */
const esPDF = buf => buf && buf.length > 4 && buf.slice(0, 4).toString() === '%PDF';
// La ruta guarda "<timestamp>_<nombre>.pdf"; para mostrarla quitamos el prefijo.
const nombreDeRuta = ruta => String(ruta).split(/[\\/]/).pop().replace(/^\d+_/, '');

// Carga un documento requerido. TG-03 valida el límite de versiones y el estado de la solicitud.
// TG-04 (versión anterior no vigente) se aplica aquí, en la misma transacción.
app.post('/api/solicitudes/:id/documentos', auth, soloEstudiante, upload.single('archivo'), wrap(async (req, res) => {
  const idSol = Number(req.params.id);
  const tipo = String((req.body && req.body.tipo_documento) || '');
  const f = req.file;
  if (!f) throw httpError(400, 'Selecciona un archivo PDF.');
  if (!/\.pdf$/i.test(f.originalname) || !esPDF(f.buffer)) throw httpError(400, 'El archivo debe ser un PDF válido.');
  if (f.size > MAX_MB * 1024 * 1024) throw httpError(400, `El archivo supera el máximo de ${MAX_MB} MB.`);

  const resultado = await conUsuario(req.user.id, async conn => {
    const s = await solicitudDeEstudiante(conn, idSol, req.user.id);
    const [[dr]] = await conn.query(
      'SELECT id_documento_requerido FROM DOCUMENTO_REQUERIDO WHERE id_convocatoria = ? AND tipo_documento = ?',
      [s.id_convocatoria, tipo]);
    if (!dr) throw httpError(400, 'El documento no pertenece a esta convocatoria.');

    const seguro = f.originalname.replace(/[^\w.-]+/g, '_').slice(-120);
    const dir = path.join(UPLOAD_DIR, String(idSol));
    fs.mkdirSync(dir, { recursive: true });
    const rutaRel = path.join(String(idSol), `${Date.now()}_${seguro}`);
    fs.writeFileSync(path.join(UPLOAD_DIR, rutaRel), f.buffer);

    await conn.beginTransaction();
    try {
      const [ins] = await conn.query(
        `INSERT INTO DOCUMENTO (id_solicitud, id_documento_requerido, nombre_archivo, ruta_archivo, fecha_carga)
         VALUES (?, ?, ?, ?, NOW())`, [idSol, dr.id_documento_requerido, f.originalname.slice(0, 255), rutaRel]);
      await conn.query(
        `UPDATE DOCUMENTO SET vigente = FALSE
          WHERE id_solicitud = ? AND id_documento_requerido = ? AND id_documento <> ? AND vigente = TRUE`,
        [idSol, dr.id_documento_requerido, ins.insertId]);
      await conn.commit();
      const [[d]] = await conn.query('SELECT version FROM DOCUMENTO WHERE id_documento = ?', [ins.insertId]);
      return { version: d.version };
    } catch (e) {
      await conn.rollback();
      fs.rm(path.join(UPLOAD_DIR, rutaRel), { force: true }, () => {});
      throw e;
    }
  });
  res.status(201).json(resultado);
}));

/* ---------- Respuesta del estudiante a la resolución ---------- */
// TG-12 valida que la resolución sea BENEFICIADA y que no se responda dos veces.
app.post('/api/resoluciones/:id/respuesta', auth, soloEstudiante, wrap(async (req, res) => {
  const idRes = Number(req.params.id);
  const decision = String((req.body && req.body.decision) || '');
  const motivo = req.body && req.body.motivo ? String(req.body.motivo).slice(0, 500) : null;
  if (!['ACEPTA', 'RECHAZA'].includes(decision)) throw httpError(400, 'Decisión no válida.');
  await conUsuario(req.user.id, async conn => {
    const [[r]] = await conn.query(
      `SELECT r.id_resolucion, r.decision_estudiante FROM RESOLUCION r
         JOIN SOLICITUD s ON s.id_solicitud = r.id_solicitud
        WHERE r.id_resolucion = ? AND s.id_estudiante = ?`, [idRes, req.user.id]);
    if (!r) throw httpError(404, 'Resolución no encontrada.');
    if (r.decision_estudiante) throw httpError(409, 'Ya registraste tu respuesta.');
    const [upd] = await conn.query(
      `UPDATE RESOLUCION SET decision_estudiante = ?, fecha_respuesta_estudiante = NOW(), motivo_rechazo_estudiante = ?
        WHERE id_resolucion = ? AND resultado = 'BENEFICIADA' AND decision_estudiante IS NULL
          AND (fecha_limite_aceptacion IS NULL OR CURDATE() <= fecha_limite_aceptacion)`,
      [decision, decision === 'RECHAZA' ? motivo : null, idRes]);
    if (!upd.affectedRows) throw httpError(422, 'Solo puedes responder a un apoyo BENEFICIADA dentro del plazo.');
  });
  res.json({ ok: true });
}));

/* ---------- Entrega de comprobantes (UI-08) ---------- */
// Solo el beneficiario de un apoyo ACEPTADO puede entregar. TG-14 garantiza que el comprobante
// pertenezca a un apoyo aceptado. Una entrega en revisión o validada no se reemplaza; si el
// administrativo la marcó NO_VALIDADO, el estudiante puede volver a entregar.
app.post('/api/comprobantes/:id/entrega', auth, soloEstudiante, upload.single('archivo'), wrap(async (req, res) => {
  const idComp = Number(req.params.id);
  const f = req.file;
  if (!f) throw httpError(400, 'Selecciona un archivo PDF.');
  if (!/\.pdf$/i.test(f.originalname) || !esPDF(f.buffer)) throw httpError(400, 'El archivo debe ser un PDF válido.');
  if (f.size > MAX_MB * 1024 * 1024) throw httpError(400, `El archivo supera el máximo de ${MAX_MB} MB.`);

  const resultado = await conUsuario(req.user.id, async conn => {
    const [[cr]] = await conn.query(
      `SELECT cr.id_comprobante_requerido, r.id_solicitud,
              (NOW() > DATE_ADD(r.fecha_respuesta_estudiante, INTERVAL cr.plazo_entrega_dias DAY)) AS vencido
         FROM COMPROBANTE_REQUERIDO cr
         JOIN APOYO a ON a.id_apoyo = cr.id_apoyo
         JOIN RESOLUCION r ON r.id_resolucion = a.id_resolucion
         JOIN SOLICITUD s ON s.id_solicitud = r.id_solicitud
        WHERE cr.id_comprobante_requerido = ? AND s.id_estudiante = ? AND r.decision_estudiante = 'ACEPTA'`,
      [idComp, req.user.id]);
    if (!cr) throw httpError(404, 'Comprobante no encontrado.');

    const [[ult]] = await conn.query(
      `SELECT estado_validacion FROM ENTREGA_COMPROBANTE
        WHERE id_comprobante_requerido = ? ORDER BY id_entrega DESC LIMIT 1`, [idComp]);
    if (ult && ult.estado_validacion !== 'NO_VALIDADO') {
      throw httpError(409, 'Este comprobante ya fue entregado y no requiere otra entrega.');
    }

    const seguro = f.originalname.replace(/[^\w.-]+/g, '_').slice(-120);
    const rutaRel = path.join('comprobantes', String(idComp), `${Date.now()}_${seguro}`);
    fs.mkdirSync(path.join(UPLOAD_DIR, 'comprobantes', String(idComp)), { recursive: true });
    fs.writeFileSync(path.join(UPLOAD_DIR, rutaRel), f.buffer);
    try {
      await conn.query(
        `INSERT INTO ENTREGA_COMPROBANTE (id_comprobante_requerido, ruta_archivo, fecha_entrega)
         VALUES (?, ?, NOW())`, [idComp, rutaRel]);
    } catch (e) {
      fs.rm(path.join(UPLOAD_DIR, rutaRel), { force: true }, () => {});
      throw e;
    }
    return { tarde: !!cr.vencido };
  });
  res.status(201).json({ ok: true, ...resultado });
}));

/* ---------- Personal: convocatorias (UI-09 y UI-10) ---------- */
// Solo el responsable de un programa opera sus convocatorias (PROGRAMA_RESPONSABLE).
function requiereRol(...roles) {
  return (req, res, next) => {
    if (!req.user || !(req.user.roles || []).some(r => roles.includes(r))) {
      return res.status(403).json({ error: 'No tienes permiso para esta acción.' });
    }
    next();
  };
}
async function programasDe(conn, idUsuario) {
  const [rows] = await conn.query('SELECT id_programa FROM PROGRAMA_RESPONSABLE WHERE id_usuario = ?', [idUsuario]);
  return rows.map(r => r.id_programa);
}
function leerConvocatoria(b) {
  const nombre = String((b && b.nombre) || '').trim();
  if (!nombre) throw httpError(400, 'El nombre de la convocatoria es obligatorio.');
  const apertura = String((b && b.apertura) || '');
  const cierre = String((b && b.cierre) || '');
  const resultados = b && b.resultados ? String(b.resultados) : null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(apertura) || !/^\d{4}-\d{2}-\d{2}$/.test(cierre)) throw httpError(400, 'Captura las fechas de apertura y cierre.');
  if (apertura >= cierre) throw httpError(400, 'La fecha de apertura debe ser anterior a la de cierre.');
  if (resultados && resultados < apertura) throw httpError(400, 'La fecha de resultados no puede ser anterior a la apertura.');
  const presupuesto = Number((b && b.presupuesto) || 0);
  if (!Number.isFinite(presupuesto) || presupuesto < 0) throw httpError(400, 'El presupuesto no es válido.');
  const cupo = b && b.cupo !== '' && b.cupo != null ? Number(b.cupo) : null;
  if (cupo !== null && (!Number.isInteger(cupo) || cupo < 0)) throw httpError(400, 'El cupo no es válido.');
  const lista = (x) => (Array.isArray(x) ? x : []).map(v => String(v).trim()).filter(Boolean);
  const requisitos = lista(b && b.requisitos).map(d => d.slice(0, 500));
  const docs = lista(b && b.docs).map(d => d.slice(0, 100));
  if (new Set(docs).size !== docs.length) throw httpError(400, 'Hay documentos exigidos repetidos.');
  const criterios = (Array.isArray(b && b.criterios) ? b.criterios : []).map(k => ({
    nombre: String((k && k.nombre) || '').trim().slice(0, 100),
    p: Number(k && k.p), min: Number(k && k.min), max: Number(k && k.max),
  }));
  for (const k of criterios) {
    if (!k.nombre) throw httpError(400, 'Cada criterio necesita un nombre.');
    if (!Number.isFinite(k.p) || k.p < 0 || k.p > 100) throw httpError(400, `La ponderación de "${k.nombre}" debe estar entre 0 y 100.`);
    if (!Number.isFinite(k.min) || !Number.isFinite(k.max) || !(k.max > k.min)) throw httpError(400, `En "${k.nombre}", la escala máxima debe ser mayor que la mínima.`);
  }
  if (new Set(criterios.map(k => k.nombre)).size !== criterios.length) throw httpError(400, 'Hay criterios con el mismo nombre.');
  const publicar = !!(b && b.publicar);
  if (publicar) {
    const suma = criterios.reduce((a, k) => a + k.p, 0);
    if (Math.abs(suma - 100) > 0.001) throw httpError(422, `Las ponderaciones deben sumar 100 % (actual: ${suma} %).`);
  }
  return {
    id_programa: Number(b && b.id_programa), nombre: nombre.slice(0, 150),
    objetivo: String((b && b.objetivo) || '').trim() || '—',
    poblacion: String((b && b.poblacion) || '').trim().slice(0, 255) || '—',
    apertura: `${apertura} 00:00:00`, cierre: `${cierre} 23:59:59`,
    resultados: resultados ? `${resultados} 00:00:00` : null,
    cupo, presupuesto, requisitos, docs, criterios, publicar,
  };
}
async function escribirHijos(conn, idConv, d) {
  for (const r of d.requisitos) await conn.query('INSERT INTO REQUISITO (id_convocatoria, descripcion, es_obligatorio) VALUES (?, ?, TRUE)', [idConv, r]);
  for (const t of d.docs) await conn.query(
    'INSERT INTO DOCUMENTO_REQUERIDO (id_convocatoria, tipo_documento, es_obligatorio, formatos_permitidos, tamano_max_mb) VALUES (?, ?, TRUE, ?, 5)', [idConv, t, 'PDF']);
  for (const k of d.criterios) await conn.query(
    'INSERT INTO CRITERIO_EVALUACION (id_convocatoria, nombre, escala_minima, escala_maxima, ponderacion) VALUES (?, ?, ?, ?, ?)', [idConv, k.nombre, k.min, k.max, k.p]);
}
app.get('/api/staff/convocatorias', auth, requiereRol('RESPONSABLE_PROGRAMA'), wrap(async (req, res) => {
  const data = await conUsuario(req.user.id, async conn => {
    const progs = await programasDe(conn, req.user.id);
    if (!progs.length) return { programas: [], convs: [] };
    const [programas] = await conn.query('SELECT id_programa, nombre FROM PROGRAMA WHERE id_programa IN (?) ORDER BY id_programa', [progs]);
    const [convs] = await conn.query(
      `SELECT c.id_convocatoria, c.id_programa, c.nombre, c.objetivo, c.poblacion_objetivo,
              DATE_FORMAT(c.fecha_apertura,'%Y-%m-%d') AS apertura, DATE_FORMAT(c.fecha_cierre,'%Y-%m-%d') AS cierre,
              DATE_FORMAT(c.fecha_resultados,'%Y-%m-%d') AS resultados, c.cupo, c.recursos_presupuestales, c.estado,
              (SELECT COUNT(*) FROM SOLICITUD s WHERE s.id_convocatoria = c.id_convocatoria) AS solicitudes
         FROM CONVOCATORIA c WHERE c.id_programa IN (?) ORDER BY c.id_convocatoria`, [progs]);
    const ids = convs.map(c => c.id_convocatoria);
    let reqs = [], docs = [], crits = [];
    if (ids.length) {
      [reqs] = await conn.query('SELECT id_convocatoria, descripcion FROM REQUISITO WHERE id_convocatoria IN (?) ORDER BY id_requisito', [ids]);
      [docs] = await conn.query('SELECT id_convocatoria, tipo_documento FROM DOCUMENTO_REQUERIDO WHERE id_convocatoria IN (?) ORDER BY id_documento_requerido', [ids]);
      [crits] = await conn.query('SELECT id_convocatoria, nombre, escala_minima, escala_maxima, ponderacion FROM CRITERIO_EVALUACION WHERE id_convocatoria IN (?) ORDER BY id_criterio', [ids]);
    }
    const programa = Object.fromEntries(programas.map(p => [p.id_programa, p.nombre]));
    return {
      programas,
      convs: convs.map(c => ({
        id: c.id_convocatoria, programa_id: c.id_programa, programa: programa[c.id_programa], nombre: c.nombre,
        objetivo: c.objetivo, poblacion: c.poblacion_objetivo, apertura: c.apertura, cierre: c.cierre,
        resultados: c.resultados, cupo: c.cupo, presupuesto: Number(c.recursos_presupuestales), estado: c.estado,
        solicitudes: Number(c.solicitudes),
        requisitos: reqs.filter(r => r.id_convocatoria === c.id_convocatoria).map(r => r.descripcion),
        docs: docs.filter(d => d.id_convocatoria === c.id_convocatoria).map(d => d.tipo_documento),
        criterios: crits.filter(k => k.id_convocatoria === c.id_convocatoria).map(k => ({
          n: k.nombre, p: Number(k.ponderacion), min: Number(k.escala_minima), max: Number(k.escala_maxima) })),
      })),
    };
  });
  res.json(data);
}));

// Crea (POST) o reemplaza (PUT) una convocatoria en BORRADOR. Con publicar=true intenta publicarla;
// TG-16 valida responsable del programa, ponderaciones y fecha de cierre.
async function guardarConvocatoria(req, res, idConv) {
  const d = leerConvocatoria(req.body);
  const resultado = await conUsuario(req.user.id, async conn => {
    const progs = await programasDe(conn, req.user.id);
    if (!progs.includes(d.id_programa)) throw httpError(403, 'Solo puedes operar convocatorias de tus programas.');
    await conn.beginTransaction();
    try {
      let id = idConv;
      if (!id) {
        const [ins] = await conn.query(
          `INSERT INTO CONVOCATORIA (id_programa, nombre, objetivo, poblacion_objetivo, fecha_apertura, fecha_cierre,
                                     fecha_resultados, cupo, recursos_presupuestales, estado)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'BORRADOR')`,
          [d.id_programa, d.nombre, d.objetivo, d.poblacion, d.apertura, d.cierre, d.resultados, d.cupo, d.presupuesto]);
        id = ins.insertId;
      } else {
        const [[c]] = await conn.query('SELECT c.id_programa, c.estado FROM CONVOCATORIA c WHERE c.id_convocatoria = ?', [id]);
        if (!c || !progs.includes(c.id_programa)) throw httpError(404, 'Convocatoria no encontrada.');
        if (c.estado !== 'BORRADOR') throw httpError(409, 'Solo se edita una convocatoria en borrador.');
        const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM SOLICITUD WHERE id_convocatoria = ?', [id]);
        if (n) throw httpError(409, 'La convocatoria ya tiene solicitudes registradas: no se puede editar.');
        await conn.query(
          `UPDATE CONVOCATORIA SET id_programa = ?, nombre = ?, objetivo = ?, poblacion_objetivo = ?, fecha_apertura = ?,
                  fecha_cierre = ?, fecha_resultados = ?, cupo = ?, recursos_presupuestales = ?
            WHERE id_convocatoria = ?`,
          [d.id_programa, d.nombre, d.objetivo, d.poblacion, d.apertura, d.cierre, d.resultados, d.cupo, d.presupuesto, id]);
        await conn.query('DELETE FROM CRITERIO_EVALUACION WHERE id_convocatoria = ?', [id]);
        await conn.query('DELETE FROM DOCUMENTO_REQUERIDO WHERE id_convocatoria = ?', [id]);
        await conn.query('DELETE FROM REQUISITO WHERE id_convocatoria = ?', [id]);
      }
      await escribirHijos(conn, id, d);
      if (d.publicar) await conn.query("UPDATE CONVOCATORIA SET estado = 'PUBLICADA' WHERE id_convocatoria = ?", [id]);
      await conn.commit();
      return { id, estado: d.publicar ? 'PUBLICADA' : 'BORRADOR' };
    } catch (e) {
      await conn.rollback();
      throw e;
    }
  });
  res.status(idConv ? 200 : 201).json(resultado);
}
app.post('/api/staff/convocatorias', auth, requiereRol('RESPONSABLE_PROGRAMA'), wrap((req, res) => guardarConvocatoria(req, res, null)));
app.put('/api/staff/convocatorias/:id', auth, requiereRol('RESPONSABLE_PROGRAMA'), wrap((req, res) => guardarConvocatoria(req, res, Number(req.params.id))));

/* ---------- UI-02: recuperación de contraseña ---------- */
require('./recuperacion')(app, { wrap, conUsuario, httpError, pool, JWT_SECRET });

/* ---------- Personal: resto de roles (UI-11 a UI-22) ---------- */
require('./staff')(app, { auth, wrap, conUsuario, requiereRol, programasDe, httpError, UPLOAD_DIR, MAX_MB, SESION_MIN, pool });

/* ---------- Errores y arranque ---------- */
app.use('/api', (req, res) => res.status(404).json({ error: 'Ruta no encontrada.' }));
app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: `El archivo supera el máximo de ${MAX_MB} MB.` });
  return responderError(res, err);
});

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => console.log(`SIGAE escuchando en http://0.0.0.0:${PORT}`));
}

module.exports = { app, pool };
