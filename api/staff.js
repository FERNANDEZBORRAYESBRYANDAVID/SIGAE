/* ============================================================
   SIGAE · Rutas del personal (UI-11 a UI-22).
   Cada ruta exige el rol correcto. Las reglas duras (fechas, estados, conflicto de
   interés, puntajes, unicidad, inmutabilidad) están en la base (triggers TG-xx); aquí
   se valida el flujo de la solicitud y se devuelven mensajes claros.
   Flujo de la solicitud:
     ENVIADA/CON_INCIDENCIAS --(revisor concluye)--> EN_REVISION
     EN_REVISION --(responsable: expediente completo y elegible)--> EN_EVALUACION
     EN_EVALUACION --(resolución)--> BENEFICIADA / NO_BENEFICIADA / NO_ELEGIBLE / ELEGIBLE_SIN_APOYO
   ============================================================ */
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');

module.exports = function registrarPersonal(app, d) {
  const { auth, wrap, conUsuario, requiereRol, programasDe, httpError, UPLOAD_DIR, MAX_MB, SESION_MIN } = d;
  const ROLES_PERSONAL = ['RESPONSABLE_PROGRAMA', 'REVISOR', 'INTEGRANTE_COMITE', 'RESPONSABLE_ADMINISTRATIVO', 'COORDINADOR_INSTITUCIONAL', 'ADMINISTRADOR'];

  // Acceso a una solicitud: responsable de su programa, o personal asignado del tipo indicado.
  async function accesoSolicitud(conn, idSol, u, tipoAsig) {
    const [[s]] = await conn.query(
      `SELECT s.id_solicitud, s.folio, s.estado, s.expediente_completo, s.es_elegible, s.id_convocatoria,
              c.id_programa, c.nombre AS convocatoria, u2.nombre AS estudiante
         FROM SOLICITUD s JOIN CONVOCATORIA c ON c.id_convocatoria = s.id_convocatoria
         JOIN USUARIO u2 ON u2.id_usuario = s.id_estudiante
        WHERE s.id_solicitud = ?`, [idSol]);
    if (!s) throw httpError(404, 'Solicitud no encontrada.');
    if (u.roles.includes('RESPONSABLE_PROGRAMA') && (await programasDe(conn, u.id)).includes(s.id_programa)) return s;
    if (tipoAsig) {
      const [[a]] = await conn.query(
        'SELECT id_asignacion, conflicto_interes FROM ASIGNACION WHERE id_solicitud = ? AND id_usuario_evaluador = ? AND tipo_asignacion = ?',
        [idSol, u.id, tipoAsig]);
      if (a) return { ...s, asignacion: a };
    }
    throw httpError(403, 'No tienes acceso a esta solicitud.');
  }
  async function cambiarEstado(conn, idSol, desde, hacia) {
    const [r] = await conn.query('UPDATE SOLICITUD SET estado = ? WHERE id_solicitud = ? AND estado IN (?)', [hacia, idSol, desde]);
    if (!r.affectedRows) throw httpError(409, 'La solicitud cambió de estado. Vuelve a cargar la pantalla.');
  }
  const pdfOk = (f) => f && /\.pdf$/i.test(f.originalname);

  /* ---------- Responsable del programa: UI-11, UI-12, UI-13 ---------- */
  app.get('/api/staff/solicitudes', auth, requiereRol('RESPONSABLE_PROGRAMA'), wrap(async (req, res) => {
    const data = await conUsuario(req.user.id, async conn => {
      const progs = await programasDe(conn, req.user.id);
      if (!progs.length) return [];
      const [sols] = await conn.query(
        `SELECT s.id_solicitud, s.folio, s.estado, s.expediente_completo AS exp, s.es_elegible AS elig,
                c.nombre AS convocatoria, u.nombre AS estudiante,
                r.id_resolucion, r.resultado, r.decision_estudiante AS decision,
                DATE_FORMAT(r.fecha_limite_aceptacion,'%Y-%m-%d') AS limite,
                a.id_apoyo, a.tipo_apoyo, a.monto_o_equivalencia AS monto
           FROM SOLICITUD s JOIN CONVOCATORIA c ON c.id_convocatoria = s.id_convocatoria
           JOIN USUARIO u ON u.id_usuario = s.id_estudiante
           LEFT JOIN RESOLUCION r ON r.id_solicitud = s.id_solicitud
           LEFT JOIN APOYO a ON a.id_resolucion = r.id_resolucion
          WHERE c.id_programa IN (?) AND s.estado <> 'BORRADOR' ORDER BY s.id_solicitud`, [progs]);
      const ids = sols.map(s => s.id_solicitud);
      let asigs = [], comps = [];
      if (ids.length) {
        [asigs] = await conn.query(
          `SELECT a.id_asignacion, a.id_solicitud, a.tipo_asignacion AS tipo, a.estado, a.conflicto_interes AS conflicto,
                  a.motivo_conflicto, u.nombre AS evaluador
             FROM ASIGNACION a JOIN USUARIO u ON u.id_usuario = a.id_usuario_evaluador WHERE a.id_solicitud IN (?)
            ORDER BY a.id_asignacion`, [ids]);
        [comps] = await conn.query(
          `SELECT cr.id_comprobante_requerido AS id, a.id_apoyo, cr.nombre_comprobante AS nombre, cr.plazo_entrega_dias AS plazo
             FROM COMPROBANTE_REQUERIDO cr JOIN APOYO a ON a.id_apoyo = cr.id_apoyo WHERE a.id_apoyo IN (?)
            ORDER BY cr.id_comprobante_requerido`, [sols.filter(s => s.id_apoyo).map(s => s.id_apoyo).concat([0])]);
      }
      return sols.map(s => ({
        id: s.id_solicitud, folio: s.folio, estado: s.estado, exp: !!s.exp, elig: !!s.elig,
        convocatoria: s.convocatoria, estudiante: s.estudiante,
        resol: s.id_resolucion ? { id: s.id_resolucion, resultado: s.resultado, decision: s.decision, limite: s.limite } : null,
        apoyo: s.id_apoyo ? { id: s.id_apoyo, tipo: s.tipo_apoyo, monto: Number(s.monto),
          comprobantes: comps.filter(c => c.id_apoyo === s.id_apoyo).map(c => ({ id: c.id, nombre: c.nombre, plazo: c.plazo })) } : null,
        asignaciones: asigs.filter(a => a.id_solicitud === s.id_solicitud).map(a => ({
          id: a.id_asignacion, tipo: a.tipo, estado: a.estado, conflicto: !!a.conflicto,
          motivo: a.motivo_conflicto, evaluador: a.evaluador })),
      }));
    });
    res.json({ solicitudes: data });
  }));

  app.get('/api/staff/evaluadores', auth, requiereRol('RESPONSABLE_PROGRAMA'), wrap(async (req, res) => {
    const [rows] = await d.pool.query(
      `SELECT u.id_usuario AS id, u.nombre, GROUP_CONCAT(r.nombre_rol) AS roles
         FROM USUARIO u JOIN USUARIO_ROL ur ON ur.id_usuario = u.id_usuario JOIN ROL r ON r.id_rol = ur.id_rol
        WHERE u.activo = TRUE AND r.nombre_rol IN ('REVISOR','INTEGRANTE_COMITE')
        GROUP BY u.id_usuario, u.nombre ORDER BY u.nombre`);
    res.json({ evaluadores: rows.map(r => ({ id: r.id, nombre: r.nombre, roles: r.roles.split(',') })) });
  }));

  // UI-11: expediente completo y elegibilidad (solo en revisión)
  app.post('/api/staff/solicitudes/:id/elegibilidad', auth, requiereRol('RESPONSABLE_PROGRAMA'), wrap(async (req, res) => {
    const idSol = Number(req.params.id);
    await conUsuario(req.user.id, async conn => {
      const s = await accesoSolicitud(conn, idSol, req.user);
      if (s.estado !== 'EN_REVISION') throw httpError(409, 'La elegibilidad se registra cuando la solicitud está en revisión.');
      await conn.query('UPDATE SOLICITUD SET expediente_completo = ?, es_elegible = ? WHERE id_solicitud = ?',
        [!!req.body.expediente_completo, !!req.body.es_elegible, idSol]);
    });
    res.json({ ok: true });
  }));
  // UI-11: pasa a evaluación (requiere expediente completo y elegible)
  app.post('/api/staff/solicitudes/:id/evaluacion', auth, requiereRol('RESPONSABLE_PROGRAMA'), wrap(async (req, res) => {
    const idSol = Number(req.params.id);
    await conUsuario(req.user.id, async conn => {
      const s = await accesoSolicitud(conn, idSol, req.user);
      if (!s.expediente_completo || !s.es_elegible) throw httpError(422, 'Solo expedientes completos y elegibles pasan a evaluación.');
      await cambiarEstado(conn, idSol, ['EN_REVISION'], 'EN_EVALUACION');
    });
    res.json({ ok: true });
  }));
  // UI-12: asignación de revisor (fase de revisión) o de integrante de comité (fase de evaluación)
  app.post('/api/staff/solicitudes/:id/asignaciones', auth, requiereRol('RESPONSABLE_PROGRAMA'), wrap(async (req, res) => {
    const idSol = Number(req.params.id);
    const tipo = String(req.body.tipo || '');
    const idUsuario = Number(req.body.id_usuario);
    if (!['REVISION_DOCUMENTAL', 'EVALUACION_COMITE'].includes(tipo)) throw httpError(400, 'Tipo de asignación no válido.');
    if (!Number.isInteger(idUsuario)) throw httpError(400, 'Elige a la persona asignada.');
    await conUsuario(req.user.id, async conn => {
      const s = await accesoSolicitud(conn, idSol, req.user);
      if (tipo === 'REVISION_DOCUMENTAL' && !['ENVIADA', 'CON_INCIDENCIAS'].includes(s.estado)) throw httpError(409, 'La revisión documental se asigna antes de iniciar la revisión.');
      if (tipo === 'EVALUACION_COMITE' && s.estado !== 'EN_EVALUACION') throw httpError(409, 'Los integrantes de comité se asignan cuando la solicitud está en evaluación.');
      const rolReq = tipo === 'REVISION_DOCUMENTAL' ? 'REVISOR' : 'INTEGRANTE_COMITE';
      const [[tieneRol]] = await conn.query(
        `SELECT COUNT(*) AS n FROM USUARIO_ROL ur JOIN ROL r ON r.id_rol = ur.id_rol
          WHERE ur.id_usuario = ? AND r.nombre_rol = ?`, [idUsuario, rolReq]);
      if (!tieneRol.n) throw httpError(422, `Esa persona no tiene el rol ${rolReq === 'REVISOR' ? 'de revisor' : 'de integrante de comité'} para esta asignación.`);
      const [[ya]] = await conn.query('SELECT id_asignacion FROM ASIGNACION WHERE id_solicitud = ? AND id_usuario_evaluador = ?', [idSol, idUsuario]);
      if (ya) throw httpError(409, 'Esa persona ya está asignada a esta solicitud.');
      await conn.query('SET @id_usuario_app = ?', [req.user.id]);
      await conn.query(
        "INSERT INTO ASIGNACION (id_solicitud, id_usuario_evaluador, tipo_asignacion, fecha_asignacion, conflicto_interes, estado) VALUES (?, ?, ?, NOW(), FALSE, 'ASIGNADA')",
        [idSol, idUsuario, tipo]);
    });
    res.status(201).json({ ok: true });
  }));
  // UI-13: resolución del expediente; si es BENEFICIADA crea el apoyo (TG-13)
  app.post('/api/staff/solicitudes/:id/resolucion', auth, requiereRol('RESPONSABLE_PROGRAMA'), wrap(async (req, res) => {
    const idSol = Number(req.params.id);
    const b = req.body || {};
    const resultado = String(b.resultado || '');
    if (!['BENEFICIADA', 'NO_BENEFICIADA', 'NO_ELEGIBLE', 'ELEGIBLE_SIN_APOYO'].includes(resultado)) throw httpError(400, 'Resultado no válido.');
    const justificacion = String(b.justificacion || '').trim().slice(0, 2000) || null;
    const limite = /^\d{4}-\d{2}-\d{2}$/.test(String(b.fecha_limite || '')) ? b.fecha_limite : null;
    let apoyo = null;
    if (resultado === 'BENEFICIADA') {
      const a = b.apoyo || {};
      const monto = Number(a.monto);
      if (!String(a.tipo || '').trim()) throw httpError(400, 'Indica el tipo de apoyo.');
      if (!Number.isFinite(monto) || monto < 0) throw httpError(400, 'El monto o equivalencia no es válido.');
      if (!limite) throw httpError(400, 'Indica la fecha límite para aceptar el apoyo.');
      apoyo = { tipo: String(a.tipo).trim().slice(0, 50), monto, descripcion: String(a.descripcion || '').trim().slice(0, 2000) || null,
                periodicidad: String(a.periodicidad || '').trim().slice(0, 30) || null };
    }
    const id = await conUsuario(req.user.id, async conn => {
      const s = await accesoSolicitud(conn, idSol, req.user);
      const permitido = s.estado === 'EN_EVALUACION' || (s.estado === 'EN_REVISION' && resultado === 'NO_ELEGIBLE');
      if (!permitido) throw httpError(409, resultado === 'NO_ELEGIBLE'
        ? 'Una solicitud se declara no elegible en revisión.'
        : 'Solo se resuelve una solicitud en evaluación.');
      if (resultado !== 'NO_ELEGIBLE') {
        const [[op]] = await conn.query('SELECT COUNT(*) AS n FROM OPINION_COMITE WHERE id_solicitud = ?', [idSol]);
        if (!op.n) throw httpError(422, 'Falta la opinión del comité para resolver esta solicitud.');
      }
      await conn.beginTransaction();
      try {
        const [r] = await conn.query(
          `INSERT INTO RESOLUCION (id_solicitud, id_usuario_responsable, resultado, justificacion_resolucion, fecha_limite_aceptacion, fecha_emision)
           VALUES (?, ?, ?, ?, ?, NOW())`, [idSol, req.user.id, resultado, justificacion, limite]);
        if (apoyo) {
          await conn.query(
            'INSERT INTO APOYO (id_resolucion, tipo_apoyo, monto_o_equivalencia, descripcion, periodicidad) VALUES (?, ?, ?, ?, ?)',
            [r.insertId, apoyo.tipo, apoyo.monto, apoyo.descripcion, apoyo.periodicidad]);
        }
        await conn.commit();
        return r.insertId;
      } catch (e) { await conn.rollback(); throw e; }
    });
    res.status(201).json({ ok: true, id });
  }));
  // UI-13: comprobantes requeridos del apoyo (solo después de que el estudiante acepta, TG-14)
  app.post('/api/staff/apoyos/:id/comprobantes', auth, requiereRol('RESPONSABLE_PROGRAMA'), wrap(async (req, res) => {
    const idApoyo = Number(req.params.id);
    const nombre = String(req.body.nombre || '').trim().slice(0, 120);
    const plazo = Number(req.body.plazo);
    if (!nombre) throw httpError(400, 'El nombre del comprobante es obligatorio.');
    if (!Number.isInteger(plazo) || plazo < 1) throw httpError(400, 'El plazo debe ser de al menos 1 día.');
    await conUsuario(req.user.id, async conn => {
      const [[ap]] = await conn.query(
        `SELECT a.id_apoyo, s.id_solicitud, c.id_programa FROM APOYO a JOIN RESOLUCION r ON r.id_resolucion = a.id_resolucion
           JOIN SOLICITUD s ON s.id_solicitud = r.id_solicitud JOIN CONVOCATORIA c ON c.id_convocatoria = s.id_convocatoria
          WHERE a.id_apoyo = ?`, [idApoyo]);
      if (!ap || !(await programasDe(conn, req.user.id)).includes(ap.id_programa)) throw httpError(404, 'Apoyo no encontrado.');
      await conn.query(
        'INSERT INTO COMPROBANTE_REQUERIDO (id_apoyo, nombre_comprobante, descripcion, plazo_entrega_dias) VALUES (?, ?, ?, ?)',
        [idApoyo, nombre, String(req.body.descripcion || '').trim().slice(0, 500) || null, plazo]);
    });
    res.status(201).json({ ok: true });
  }));

  /* ---------- Revisor: UI-14 y UI-15 ---------- */
  app.get('/api/staff/bandeja', auth, requiereRol('REVISOR', 'INTEGRANTE_COMITE'), wrap(async (req, res) => {
    const [rows] = await d.pool.query(
      `SELECT a.id_asignacion AS id, a.id_solicitud AS sol, a.tipo_asignacion AS tipo, a.estado, a.conflicto_interes AS conflicto,
              s.folio, s.estado AS estado_solicitud, c.nombre AS convocatoria, u.nombre AS estudiante
         FROM ASIGNACION a JOIN SOLICITUD s ON s.id_solicitud = a.id_solicitud
         JOIN CONVOCATORIA c ON c.id_convocatoria = s.id_convocatoria JOIN USUARIO u ON u.id_usuario = s.id_estudiante
        WHERE a.id_usuario_evaluador = ? ORDER BY a.id_asignacion`, [req.user.id]);
    res.json({ asignaciones: rows.map(r => ({ ...r, conflicto: !!r.conflicto })) });
  }));
  app.get('/api/staff/solicitudes/:id/documentos', auth, requiereRol('REVISOR', 'RESPONSABLE_PROGRAMA'), wrap(async (req, res) => {
    const idSol = Number(req.params.id);
    const data = await conUsuario(req.user.id, async conn => {
      const s = await accesoSolicitud(conn, idSol, req.user, 'REVISION_DOCUMENTAL');
      const [reqs] = await conn.query('SELECT id_documento_requerido AS id, tipo_documento AS tipo, es_obligatorio FROM DOCUMENTO_REQUERIDO WHERE id_convocatoria = ? ORDER BY id_documento_requerido', [s.id_convocatoria]);
      const [docs] = await conn.query(
        `SELECT d.id_documento AS id, d.id_documento_requerido AS req, dr.tipo_documento AS tipo, d.nombre_archivo AS archivo, d.version, d.vigente,
                DATE_FORMAT(d.fecha_carga,'%Y-%m-%d %H:%i') AS fecha
           FROM DOCUMENTO d JOIN DOCUMENTO_REQUERIDO dr ON dr.id_documento_requerido = d.id_documento_requerido
          WHERE d.id_solicitud = ? ORDER BY d.id_documento`, [idSol]);
      const [inc] = await conn.query(
        `SELECT i.id_incidencia AS id, i.id_documento AS doc, i.tipo_incidencia AS tipo, i.motivo, DATE_FORMAT(i.fecha_registro,'%Y-%m-%d') AS fecha
           FROM INCIDENCIA i JOIN DOCUMENTO d ON d.id_documento = i.id_documento WHERE d.id_solicitud = ? ORDER BY i.id_incidencia`, [idSol]);
      return {
        folio: s.folio, estado: s.estado, convocatoria: s.convocatoria, estudiante: s.estudiante,
        requeridos: reqs.map(r => ({ id: r.id, tipo: r.tipo, obligatorio: !!r.es_obligatorio,
          vigente: docs.some(x => x.req === r.id && x.vigente) })),
        documentos: docs.map(x => ({ id: x.id, tipo: x.tipo, archivo: x.archivo, version: x.version, vigente: !!x.vigente, fecha: x.fecha,
          incidencias: inc.filter(i => i.doc === x.id).map(i => ({ id: i.id, tipo: i.tipo, motivo: i.motivo, fecha: i.fecha })) })),
      };
    });
    res.json(data);
  }));
  app.get('/api/staff/documentos/:id/archivo', auth, requiereRol('REVISOR', 'RESPONSABLE_PROGRAMA'), wrap(async (req, res) => {
    const ruta = await conUsuario(req.user.id, async conn => {
      const [[doc]] = await conn.query('SELECT id_solicitud, ruta_archivo, nombre_archivo FROM DOCUMENTO WHERE id_documento = ?', [Number(req.params.id)]);
      if (!doc) throw httpError(404, 'Documento no encontrado.');
      await accesoSolicitud(conn, doc.id_solicitud, req.user, 'REVISION_DOCUMENTAL');
      return doc;
    });
    const full = path.join(UPLOAD_DIR, ruta.ruta_archivo);
    if (!fs.existsSync(full)) throw httpError(404, 'El archivo no está disponible en el servidor.');
    res.download(full, ruta.nombre_archivo);
  }));
  // UI-15: registrar incidencia sobre un documento vigente
  app.post('/api/staff/solicitudes/:id/incidencias', auth, requiereRol('REVISOR'), wrap(async (req, res) => {
    const idSol = Number(req.params.id);
    const b = req.body || {};
    const tipos = ['FALTANTE', 'INCORRECTO', 'NO_CORRESPONDIENTE', 'VENCIDO', 'ILEGIBLE'];
    if (!tiposValidos(b.tipo, tipos)) throw httpError(400, 'Tipo de incidencia no válido.');
    const motivo = String(b.motivo || '').trim().slice(0, 500);
    if (!motivo) throw httpError(400, 'Describe la incidencia.');
    await conUsuario(req.user.id, async conn => {
      const s = await accesoSolicitud(conn, idSol, req.user, 'REVISION_DOCUMENTAL');
      if (!['ENVIADA', 'CON_INCIDENCIAS'].includes(s.estado)) throw httpError(409, 'Solo se registran incidencias antes de concluir la revisión.');
      const [[doc]] = await conn.query('SELECT id_documento FROM DOCUMENTO WHERE id_documento = ? AND id_solicitud = ? AND vigente = TRUE', [Number(b.id_documento), idSol]);
      if (!doc) throw httpError(400, 'Elige un documento vigente de esta solicitud.');
      await conn.query('SET @id_usuario_app = ?', [req.user.id]);
      await conn.query('INSERT INTO INCIDENCIA (id_documento, id_usuario_revisor, tipo_incidencia, motivo, fecha_registro) VALUES (?, ?, ?, ?, NOW())',
        [doc.id_documento, req.user.id, b.tipo, motivo]);
      if (s.estado === 'ENVIADA') await cambiarEstado(conn, idSol, ['ENVIADA'], 'CON_INCIDENCIAS');
    });
    res.status(201).json({ ok: true });
  }));
  // UI-15: concluir la revisión (sin incidencias abiertas y con los obligatorios entregados)
  app.post('/api/staff/solicitudes/:id/concluir-revision', auth, requiereRol('REVISOR'), wrap(async (req, res) => {
    const idSol = Number(req.params.id);
    await conUsuario(req.user.id, async conn => {
      const s = await accesoSolicitud(conn, idSol, req.user, 'REVISION_DOCUMENTAL');
      if (!['ENVIADA', 'CON_INCIDENCIAS'].includes(s.estado)) throw httpError(409, 'La revisión ya fue concluida.');
      const [faltan] = await conn.query(
        `SELECT dr.tipo_documento FROM DOCUMENTO_REQUERIDO dr
          WHERE dr.id_convocatoria = ? AND dr.es_obligatorio = TRUE
            AND NOT EXISTS (SELECT 1 FROM DOCUMENTO d WHERE d.id_solicitud = ? AND d.id_documento_requerido = dr.id_documento_requerido AND d.vigente = TRUE)`,
        [s.id_convocatoria, idSol]);
      if (faltan.length) throw httpError(422, `Faltan documentos obligatorios: ${faltan.map(f => f.tipo_documento).join(', ')}.`);
      const [abiertas] = await conn.query(
        `SELECT COUNT(*) AS n FROM INCIDENCIA i JOIN DOCUMENTO d ON d.id_documento = i.id_documento
          WHERE d.id_solicitud = ? AND d.vigente = TRUE`, [idSol]);
      if (abiertas[0].n) throw httpError(422, 'Hay incidencias abiertas en documentos vigentes. El estudiante debe corregirlas.');
      await cambiarEstado(conn, idSol, ['ENVIADA', 'CON_INCIDENCIAS'], 'EN_REVISION');
      await conn.query("UPDATE ASIGNACION SET estado = 'CONCLUIDA' WHERE id_solicitud = ? AND id_usuario_evaluador = ? AND tipo_asignacion = 'REVISION_DOCUMENTAL'",
        [idSol, req.user.id]);
    });
    res.json({ ok: true });
  }));

  /* ---------- Integrante de comité: UI-16 y UI-17 ---------- */
  app.get('/api/staff/solicitudes/:id/evaluacion', auth, requiereRol('INTEGRANTE_COMITE'), wrap(async (req, res) => {
    const idSol = Number(req.params.id);
    const data = await conUsuario(req.user.id, async conn => {
      const s = await accesoSolicitud(conn, idSol, req.user, 'EVALUACION_COMITE');
      const [crit] = await conn.query('SELECT id_criterio AS id, nombre, escala_minima AS min, escala_maxima AS max, ponderacion AS p FROM CRITERIO_EVALUACION WHERE id_convocatoria = ? ORDER BY id_criterio', [s.id_convocatoria]);
      const [vals] = await conn.query(
        'SELECT id_criterio, puntaje_otorgado AS puntaje, comentarios FROM VALORACION WHERE id_asignacion = ?', [s.asignacion.id_asignacion]);
      const [[op]] = await conn.query('SELECT decision, opinion FROM OPINION_COMITE WHERE id_solicitud = ? AND id_usuario = ?', [idSol, req.user.id]);
      return {
        folio: s.folio, estado: s.estado, convocatoria: s.convocatoria, estudiante: s.estudiante,
        conflicto: !!s.asignacion.conflicto_interes, criterios: crit.map(k => ({ ...k, min: Number(k.min), max: Number(k.max), p: Number(k.p),
          puntaje: (vals.find(v => v.id_criterio === k.id) || {}).puntaje ?? null,
          comentarios: (vals.find(v => v.id_criterio === k.id) || {}).comentarios || '' })),
        opinion: op ? { decision: op.decision, texto: op.opinion } : null,
      };
    });
    res.json(data);
  }));
  // UI-16: valoraciones individuales (TG-08 valida escala, estado y conflicto)
  app.post('/api/staff/solicitudes/:id/valoraciones', auth, requiereRol('INTEGRANTE_COMITE'), wrap(async (req, res) => {
    const idSol = Number(req.params.id);
    const valores = Array.isArray(req.body.valores) ? req.body.valores : [];
    if (!valores.length) throw httpError(400, 'Captura al menos un puntaje.');
    await conUsuario(req.user.id, async conn => {
      const s = await accesoSolicitud(conn, idSol, req.user, 'EVALUACION_COMITE');
      if (s.asignacion.conflicto_interes) throw httpError(409, 'Declaraste conflicto de interés en esta solicitud: no puedes calificarla.');
      if (s.estado !== 'EN_EVALUACION') throw httpError(409, 'La solicitud no está en evaluación.');
      await conn.beginTransaction();
      try {
        await conn.query('SET @id_usuario_app = ?', [req.user.id]);
        for (const v of valores) {
          const p = Number(v.puntaje);
          if (!Number.isFinite(p)) throw httpError(400, 'Todos los puntajes deben ser números.');
          await conn.query(
            `INSERT INTO VALORACION (id_asignacion, id_criterio, puntaje_otorgado, comentarios, fecha_valoracion)
             VALUES (?, ?, ?, ?, NOW())
             ON DUPLICATE KEY UPDATE puntaje_otorgado = VALUES(puntaje_otorgado), comentarios = VALUES(comentarios), fecha_valoracion = NOW()`,
            [s.asignacion.id_asignacion, Number(v.id_criterio), p, String(v.comentarios || '').slice(0, 1000) || null]);
        }
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; }
    });
    res.json({ ok: true });
  }));
  // UI-16: declarar conflicto de interés (TG-07 deja la asignación REASIGNADA)
  app.post('/api/staff/solicitudes/:id/conflicto', auth, requiereRol('INTEGRANTE_COMITE'), wrap(async (req, res) => {
    const idSol = Number(req.params.id);
    const motivo = String(req.body.motivo || '').trim().slice(0, 500);
    if (!motivo) throw httpError(400, 'Describe el conflicto de interés.');
    await conUsuario(req.user.id, async conn => {
      const s = await accesoSolicitud(conn, idSol, req.user, 'EVALUACION_COMITE');
      if (s.asignacion.conflicto_interes) throw httpError(409, 'Ya declaraste conflicto en esta solicitud.');
      await conn.query('SET @id_usuario_app = ?', [req.user.id]);
      await conn.query('UPDATE ASIGNACION SET conflicto_interes = TRUE, motivo_conflicto = ? WHERE id_asignacion = ?', [motivo, s.asignacion.id_asignacion]);
    });
    res.json({ ok: true });
  }));
  // UI-17: opinión del comité (TG-10 valida integrante, sin conflicto y estado)
  app.post('/api/staff/solicitudes/:id/opinion', auth, requiereRol('INTEGRANTE_COMITE'), wrap(async (req, res) => {
    const idSol = Number(req.params.id);
    const decision = String(req.body.decision || '');
    const texto = String(req.body.opinion || '').trim().slice(0, 2000);
    if (!['ACEPTA', 'NO_ACEPTA'].includes(decision)) throw httpError(400, 'Decisión no válida.');
    if (!texto) throw httpError(400, 'Escribe tu opinión.');
    await conUsuario(req.user.id, async conn => {
      await accesoSolicitud(conn, idSol, req.user, 'EVALUACION_COMITE');
      const [[ya]] = await conn.query('SELECT id_opinion FROM OPINION_COMITE WHERE id_solicitud = ? AND id_usuario = ?', [idSol, req.user.id]);
      if (ya) throw httpError(409, 'Ya registraste tu opinión para esta solicitud.');
      await conn.query('SET @id_usuario_app = ?', [req.user.id]);
      await conn.query('INSERT INTO OPINION_COMITE (id_solicitud, id_usuario, opinion, decision, fecha) VALUES (?, ?, ?, ?, NOW())',
        [idSol, req.user.id, texto, decision]);
    });
    res.status(201).json({ ok: true });
  }));
  // UI-17: sesión de comité: solicitudes en evaluación asignadas a la persona, con su avance
  app.get('/api/staff/sesion-comite', auth, requiereRol('INTEGRANTE_COMITE'), wrap(async (req, res) => {
    const data = await conUsuario(req.user.id, async conn => {
      const [rows] = await conn.query(
        `SELECT s.id_solicitud AS id, s.folio, s.estado, c.nombre AS convocatoria, c.id_convocatoria AS conv, u.nombre AS estudiante,
                a.id_asignacion AS asig, a.conflicto_interes AS conflicto,
                (SELECT COUNT(*) FROM CRITERIO_EVALUACION k WHERE k.id_convocatoria = c.id_convocatoria) AS criterios,
                (SELECT COUNT(*) FROM VALORACION v WHERE v.id_asignacion = a.id_asignacion) AS valorados,
                (SELECT decision FROM OPINION_COMITE o WHERE o.id_solicitud = s.id_solicitud AND o.id_usuario = ?) AS decision
           FROM ASIGNACION a JOIN SOLICITUD s ON s.id_solicitud = a.id_solicitud
           JOIN CONVOCATORIA c ON c.id_convocatoria = s.id_convocatoria JOIN USUARIO u ON u.id_usuario = s.id_estudiante
          WHERE a.id_usuario_evaluador = ? AND a.tipo_asignacion = 'EVALUACION_COMITE' ORDER BY s.id_solicitud`, [req.user.id, req.user.id]);
      const out = [];
      for (const r of rows) {
        let puntaje = null;
        if (!r.conflicto && Number(r.valorados) && Number(r.valorados) === Number(r.criterios)) {
          const [pond] = await conn.query(
            `SELECT k.ponderacion AS p, k.escala_minima AS min, k.escala_maxima AS max, v.puntaje_otorgado AS puntaje
               FROM VALORACION v JOIN CRITERIO_EVALUACION k ON k.id_criterio = v.id_criterio WHERE v.id_asignacion = ?`, [r.asig]);
          puntaje = Math.round(pond.reduce((a, x) => a + ((Number(x.puntaje) - Number(x.min)) / (Number(x.max) - Number(x.min))) * Number(x.p), 0) * 100) / 100;
        }
        out.push({ id: r.id, folio: r.folio, estado: r.estado, convocatoria: r.convocatoria, estudiante: r.estudiante,
          conflicto: !!r.conflicto, valorados: Number(r.valorados), criterios: Number(r.criterios), puntaje, decision: r.decision });
      }
      return out;
    });
    res.json({ solicitudes: data });
  }));

  /* ---------- Responsable administrativo: UI-18 y UI-19 ---------- */
  app.get('/api/staff/apoyos', auth, requiereRol('RESPONSABLE_ADMINISTRATIVO', 'COORDINADOR_INSTITUCIONAL'), wrap(async (req, res) => {
    const [apoyos] = await d.pool.query(
      `SELECT a.id_apoyo AS id, s.folio, u.nombre AS estudiante, c.nombre AS convocatoria, p.nombre AS programa,
              a.tipo_apoyo AS tipo, a.monto_o_equivalencia AS monto, a.periodicidad, r.decision_estudiante AS decision,
              (SELECT COUNT(*) FROM COMPROBANTE_REQUERIDO cr WHERE cr.id_apoyo = a.id_apoyo) AS comprobantes,
              (SELECT COUNT(*) FROM COMPROBANTE_REQUERIDO cr JOIN ENTREGA_COMPROBANTE e ON e.id_comprobante_requerido = cr.id_comprobante_requerido
                AND e.estado_validacion = 'VALIDADO' WHERE cr.id_apoyo = a.id_apoyo) AS validados
         FROM APOYO a JOIN RESOLUCION r ON r.id_resolucion = a.id_resolucion JOIN SOLICITUD s ON s.id_solicitud = r.id_solicitud
         JOIN CONVOCATORIA c ON c.id_convocatoria = s.id_convocatoria JOIN PROGRAMA p ON p.id_programa = c.id_programa
         JOIN USUARIO u ON u.id_usuario = s.id_estudiante
        ORDER BY a.id_apoyo`);
    res.json({ apoyos: apoyos.map(a => ({ ...a, monto: Number(a.monto), comprobantes: Number(a.comprobantes), validados: Number(a.validados) })) });
  }));
  app.get('/api/staff/comprobantes', auth, requiereRol('RESPONSABLE_ADMINISTRATIVO'), wrap(async (req, res) => {
    const [rows] = await d.pool.query(
      `SELECT cr.id_comprobante_requerido AS id, cr.nombre_comprobante AS nombre, s.folio, u.nombre AS estudiante,
              DATE_FORMAT(DATE_ADD(r.fecha_respuesta_estudiante, INTERVAL cr.plazo_entrega_dias DAY),'%Y-%m-%d') AS limite,
              (NOW() > DATE_ADD(r.fecha_respuesta_estudiante, INTERVAL cr.plazo_entrega_dias DAY)) AS vencido,
              e.id_entrega AS entrega, e.ruta_archivo, e.estado_validacion AS estado,
              DATE_FORMAT(e.fecha_entrega,'%Y-%m-%d %H:%i') AS fecha,
              (SELECT COUNT(*) FROM INCUMPLIMIENTO i WHERE i.id_comprobante_requerido = cr.id_comprobante_requerido) AS incumplimiento,
              (SELECT i.motivo FROM INCUMPLIMIENTO i WHERE i.id_comprobante_requerido = cr.id_comprobante_requerido) AS motivo_inc,
              (SELECT DATE_FORMAT(i.fecha_registro,'%Y-%m-%d') FROM INCUMPLIMIENTO i WHERE i.id_comprobante_requerido = cr.id_comprobante_requerido) AS fecha_inc,
              cr.plazo_entrega_dias AS plazo, cr.id_apoyo AS apoyo
         FROM COMPROBANTE_REQUERIDO cr JOIN APOYO a ON a.id_apoyo = cr.id_apoyo
         JOIN RESOLUCION r ON r.id_resolucion = a.id_resolucion AND r.decision_estudiante = 'ACEPTA'
         JOIN SOLICITUD s ON s.id_solicitud = r.id_solicitud JOIN USUARIO u ON u.id_usuario = s.id_estudiante
         LEFT JOIN ENTREGA_COMPROBANTE e ON e.id_entrega = (SELECT MAX(x.id_entrega) FROM ENTREGA_COMPROBANTE x WHERE x.id_comprobante_requerido = cr.id_comprobante_requerido)
        ORDER BY cr.id_comprobante_requerido`);
    res.json({ comprobantes: rows.map(r => ({ id: r.id, nombre: r.nombre, folio: r.folio, estudiante: r.estudiante, limite: r.limite,
      plazo: r.plazo, apoyo: r.apoyo, vencido: !!r.vencido, incumplimiento: !!r.incumplimiento,
      motivoIncumplimiento: r.motivo_inc, fechaIncumplimiento: r.fecha_inc,
      entrega: r.entrega ? { id: r.entrega, archivo: String(r.ruta_archivo).split(/[\\/]/).pop().replace(/^\d+_/, ''), estado: r.estado, fecha: r.fecha } : null })) });
  }));
  app.get('/api/staff/entregas/:id/archivo', auth, requiereRol('RESPONSABLE_ADMINISTRATIVO'), wrap(async (req, res) => {
    const [[e]] = await d.pool.query('SELECT ruta_archivo FROM ENTREGA_COMPROBANTE WHERE id_entrega = ?', [Number(req.params.id)]);
    if (!e) throw httpError(404, 'Entrega no encontrada.');
    const full = path.join(UPLOAD_DIR, e.ruta_archivo);
    if (!fs.existsSync(full)) throw httpError(404, 'El archivo no está disponible en el servidor.');
    res.download(full, String(e.ruta_archivo).split(/[\\/]/).pop().replace(/^\d+_/, ''));
  }));
  app.post('/api/staff/entregas/:id/validar', auth, requiereRol('RESPONSABLE_ADMINISTRATIVO'), wrap(async (req, res) => {
    const resultado = String(req.body.resultado || '');
    if (!['VALIDADO', 'NO_VALIDADO'].includes(resultado)) throw httpError(400, 'Resultado no válido.');
    await conUsuario(req.user.id, async conn => {
      const [r] = await conn.query(
        "UPDATE ENTREGA_COMPROBANTE SET estado_validacion = ?, id_usuario_validador = ?, fecha_validacion = NOW() WHERE id_entrega = ? AND estado_validacion = 'ENTREGADO_EN_REVISION'",
        [resultado, req.user.id, Number(req.params.id)]);
      if (!r.affectedRows) throw httpError(409, 'La entrega no está pendiente de validación.');
    });
    res.json({ ok: true });
  }));
  // UI-19: incumplimiento (TG-15 exige que el plazo haya vencido y no exista entrega)
  app.post('/api/staff/comprobantes/:id/incumplimiento', auth, requiereRol('RESPONSABLE_ADMINISTRATIVO'), wrap(async (req, res) => {
    const motivo = String(req.body.motivo || '').trim().slice(0, 300);
    if (!motivo) throw httpError(400, 'Describe el motivo del incumplimiento.');
    await conUsuario(req.user.id, async conn => {
      await conn.query('INSERT INTO INCUMPLIMIENTO (id_comprobante_requerido, motivo, fecha_registro) VALUES (?, ?, NOW())', [Number(req.params.id), motivo]);
    });
    res.status(201).json({ ok: true });
  }));

  /* ---------- Coordinador institucional: UI-20 y UI-21 ---------- */
  app.get('/api/staff/indicadores', auth, requiereRol('COORDINADOR_INSTITUCIONAL'), wrap(async (req, res) => {
    const [solEst] = await d.pool.query("SELECT estado, COUNT(*) AS n FROM SOLICITUD WHERE estado <> 'BORRADOR' GROUP BY estado ORDER BY estado");
    const [[ap]] = await d.pool.query('SELECT COUNT(*) AS n, COALESCE(SUM(monto_o_equivalencia),0) AS monto FROM APOYO');
    const [ent] = await d.pool.query('SELECT estado_validacion AS estado, COUNT(*) AS n FROM ENTREGA_COMPROBANTE GROUP BY estado_validacion');
    const [[inc]] = await d.pool.query('SELECT COUNT(*) AS n FROM INCUMPLIMIENTO');
    const [[conv]] = await d.pool.query("SELECT COUNT(*) AS n FROM CONVOCATORIA WHERE estado = 'PUBLICADA'");
    res.json({ solicitudesPorEstado: solEst.map(r => ({ estado: r.estado, n: Number(r.n) })), apoyos: Number(ap.n), montoApoyos: Number(ap.monto),
      entregas: ent.map(r => ({ estado: r.estado, n: Number(r.n) })), incumplimientos: Number(inc.n), convocatoriasPublicadas: Number(conv.n) });
  }));
  app.get('/api/staff/auditoria', auth, requiereRol('COORDINADOR_INSTITUCIONAL'), wrap(async (req, res) => {
    const entidad = String(req.query.entidad || '').trim();
    const limite = Math.min(Number(req.query.limite) || 200, 500);
    const [rows] = await d.pool.query(
      `SELECT DATE_FORMAT(a.fecha_hora,'%Y-%m-%d %H:%i:%s') AS fecha, u.correo AS usuario, a.accion, a.entidad_afectada AS entidad,
              a.id_registro_afectado AS registro, a.valor_previo AS previo, a.valor_nuevo AS nuevo
         FROM REGISTRO_AUDITORIA a JOIN USUARIO u ON u.id_usuario = a.id_usuario
        WHERE (? = '' OR a.entidad_afectada = ?) ORDER BY a.id_registro DESC LIMIT ?`, [entidad, entidad, limite]);
    res.json({ registros: rows });
  }));

  // UI-17: consolidado de puntajes y opiniones (integrantes asignados y responsable del programa)
  app.get('/api/staff/solicitudes/:id/consolidado', auth, requiereRol('RESPONSABLE_PROGRAMA', 'INTEGRANTE_COMITE'), wrap(async (req, res) => {
    const idSol = Number(req.params.id);
    const data = await conUsuario(req.user.id, async conn => {
      const s = await accesoSolicitud(conn, idSol, req.user, 'EVALUACION_COMITE');
      const [crit] = await conn.query('SELECT id_criterio AS id, nombre, escala_minima AS min, escala_maxima AS max, ponderacion AS p FROM CRITERIO_EVALUACION WHERE id_convocatoria = ? ORDER BY id_criterio', [s.id_convocatoria]);
      const [vals] = await conn.query(
        `SELECT v.id_criterio, v.puntaje_otorgado AS puntaje, u.nombre AS integrante
           FROM VALORACION v JOIN ASIGNACION a ON a.id_asignacion = v.id_asignacion JOIN USUARIO u ON u.id_usuario = a.id_usuario_evaluador
          WHERE a.id_solicitud = ? AND a.tipo_asignacion = 'EVALUACION_COMITE' AND a.conflicto_interes = FALSE`, [idSol]);
      const [ops] = await conn.query(
        `SELECT u.nombre AS integrante, o.decision, o.opinion AS texto FROM OPINION_COMITE o JOIN USUARIO u ON u.id_usuario = o.id_usuario
          WHERE o.id_solicitud = ? ORDER BY o.id_opinion`, [idSol]);
      const [[res]] = await conn.query('SELECT resultado FROM RESOLUCION WHERE id_solicitud = ?', [idSol]);
      const criterios = crit.map(k => {
        const ps = vals.filter(v => v.id_criterio === k.id);
        const avg = ps.length ? ps.reduce((a, b) => a + Number(b.puntaje), 0) / ps.length : null;
        return { nombre: k.nombre, p: Number(k.p), min: Number(k.min), max: Number(k.max),
          promedio: avg === null ? null : Math.round(avg * 100) / 100,
          puntajes: ps.map(x => ({ integrante: x.integrante, puntaje: Number(x.puntaje) })) };
      });
      const total = criterios.length && criterios.every(c => c.promedio !== null)
        ? Math.round(criterios.reduce((t, c) => t + ((c.promedio - c.min) / (c.max - c.min)) * c.p, 0) * 100) / 100 : null;
      return { folio: s.folio, estado: s.estado, convocatoria: s.convocatoria, estudiante: s.estudiante, criterios, total,
        resultado: res ? res.resultado : null,
        opiniones: ops.map(o => ({ integrante: o.integrante, decision: o.decision, texto: o.texto })) };
    });
    res.json(data);
  }));

  /* ---------- Administrador: UI-22 y UI-23 ---------- */
  app.get('/api/staff/usuarios', auth, requiereRol('ADMINISTRADOR'), wrap(async (req, res) => {
    const [rows] = await d.pool.query(
      `SELECT u.id_usuario AS id, u.nombre, u.correo, u.activo, GROUP_CONCAT(r.nombre_rol) AS roles
         FROM USUARIO u LEFT JOIN USUARIO_ROL ur ON ur.id_usuario = u.id_usuario LEFT JOIN ROL r ON r.id_rol = ur.id_rol
        GROUP BY u.id_usuario, u.nombre, u.correo, u.activo ORDER BY u.id_usuario`);
    const [prog] = await d.pool.query('SELECT id_usuario, id_programa FROM PROGRAMA_RESPONSABLE');
    res.json({ usuarios: rows.map(r => ({ id: r.id, nombre: r.nombre, correo: r.correo, activo: !!r.activo,
      roles: r.roles ? r.roles.split(',') : [], programas: prog.filter(x => x.id_usuario === r.id).map(x => x.id_programa) })) });
  }));
  app.post('/api/staff/usuarios', auth, requiereRol('ADMINISTRADOR'), wrap(async (req, res) => {
    const b = req.body || {};
    const nombre = String(b.nombre || '').trim().slice(0, 120);
    const correo = String(b.correo || '').trim().toLowerCase().slice(0, 120);
    const password = String(b.password || '');
    const roles = (Array.isArray(b.roles) ? b.roles : []).map(r => String(r).toUpperCase());
    if (!nombre || !correo) throw httpError(400, 'Nombre y correo son obligatorios.');
    if (password.length < 10) throw httpError(400, 'La contraseña debe tener al menos 10 caracteres.');
    if (!roles.length || roles.some(r => !ROLES_PERSONAL.includes(r))) throw httpError(400, 'Elige roles del personal válidos.');
    const hash = await bcrypt.hash(password, 12);
    await conUsuario(req.user.id, async conn => {
      const [[dup]] = await conn.query('SELECT COUNT(*) AS n FROM USUARIO WHERE correo = ?', [correo]);
      if (dup.n) throw httpError(409, 'Ya existe una cuenta con ese correo.');
      await conn.beginTransaction();
      try {
        const [ins] = await conn.query('INSERT INTO USUARIO (nombre, correo, password_hash, activo) VALUES (?, ?, ?, TRUE)', [nombre, correo, hash]);
        await conn.query('INSERT INTO USUARIO_ROL (id_usuario, id_rol) SELECT ?, id_rol FROM ROL WHERE nombre_rol IN (?)', [ins.insertId, roles]);
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; }
    });
    res.status(201).json({ ok: true });
  }));
  app.post('/api/staff/usuarios/:id/activo', auth, requiereRol('ADMINISTRADOR'), wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (id === req.user.id) throw httpError(400, 'No puedes desactivar tu propia cuenta.');
    await conUsuario(req.user.id, async conn => {
      const [r] = await conn.query('UPDATE USUARIO SET activo = ? WHERE id_usuario = ?', [!!req.body.activo, id]);
      if (!r.affectedRows) throw httpError(404, 'Usuario no encontrado.');
    });
    res.json({ ok: true });
  }));
  app.post('/api/staff/usuarios/:id/roles', auth, requiereRol('ADMINISTRADOR'), wrap(async (req, res) => {
    const id = Number(req.params.id);
    const roles = (Array.isArray(req.body.roles) ? req.body.roles : []).map(r => String(r).toUpperCase());
    if (!roles.length || roles.some(r => !ROLES_PERSONAL.includes(r))) throw httpError(400, 'Elige roles del personal válidos.');
    if (id === req.user.id && !roles.includes('ADMINISTRADOR')) throw httpError(400, 'No puedes quitarte tu propio rol de administrador.');
    await conUsuario(req.user.id, async conn => {
      const [[u]] = await conn.query("SELECT u.id_usuario FROM USUARIO u WHERE u.id_usuario = ? AND NOT EXISTS (SELECT 1 FROM USUARIO_ROL ur JOIN ROL r ON r.id_rol = ur.id_rol WHERE ur.id_usuario = u.id_usuario AND r.nombre_rol = 'ESTUDIANTE')", [id]);
      if (!u) throw httpError(404, 'Usuario del personal no encontrado.');
      await conn.beginTransaction();
      try {
        await conn.query('DELETE FROM USUARIO_ROL WHERE id_usuario = ?', [id]);
        await conn.query('INSERT INTO USUARIO_ROL (id_usuario, id_rol) SELECT ?, id_rol FROM ROL WHERE nombre_rol IN (?)', [id, roles]);
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; }
    });
    res.json({ ok: true });
  }));
  app.post('/api/staff/usuarios/:id/programas', auth, requiereRol('ADMINISTRADOR'), wrap(async (req, res) => {
    const id = Number(req.params.id);
    const progs = (Array.isArray(req.body.programas) ? req.body.programas : []).map(Number).filter(Number.isInteger);
    await conUsuario(req.user.id, async conn => {
      const [[u]] = await conn.query("SELECT u.id_usuario FROM USUARIO u JOIN USUARIO_ROL ur ON ur.id_usuario = u.id_usuario JOIN ROL r ON r.id_rol = ur.id_rol WHERE u.id_usuario = ? AND r.nombre_rol = 'RESPONSABLE_PROGRAMA'", [id]);
      if (!u) throw httpError(422, 'Solo se asignan programas a responsables de programa.');
      const [existentes] = await conn.query('SELECT id_programa FROM PROGRAMA WHERE id_programa IN (?)', [progs.length ? progs : [0]]);
      if (existentes.length !== progs.length) throw httpError(400, 'Hay programas que no existen.');
      await conn.beginTransaction();
      try {
        await conn.query('DELETE FROM PROGRAMA_RESPONSABLE WHERE id_usuario = ?', [id]);
        for (const p of progs) await conn.query('INSERT INTO PROGRAMA_RESPONSABLE (id_programa, id_usuario) VALUES (?, ?)', [p, id]);
        await conn.commit();
      } catch (e) { await conn.rollback(); throw e; }
    });
    res.json({ ok: true });
  }));
  app.post('/api/staff/usuarios/:id/password', auth, requiereRol('ADMINISTRADOR'), wrap(async (req, res) => {
    const id = Number(req.params.id);
    const password = String(req.body.password || '');
    if (password.length < 10) throw httpError(400, 'La contraseña debe tener al menos 10 caracteres.');
    const hash = await bcrypt.hash(password, 12);
    await conUsuario(req.user.id, async conn => {
      const [r] = await conn.query('UPDATE USUARIO SET password_hash = ? WHERE id_usuario = ?', [hash, id]);
      if (!r.affectedRows) throw httpError(404, 'Usuario no encontrado.');
    });
    res.json({ ok: true });
  }));
  app.get('/api/staff/parametros', auth, requiereRol('ADMINISTRADOR'), wrap(async (req, res) => {
    res.json({ sesionMinutos: SESION_MIN, maxMb: MAX_MB, programas: (await d.pool.query('SELECT id_programa AS id, nombre FROM PROGRAMA ORDER BY id_programa'))[0] });
  }));
};

function tiposValidos(v, lista) { return lista.includes(String(v || '')); }
