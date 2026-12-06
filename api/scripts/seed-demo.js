/* ============================================================
   SIGAE · Datos iniciales para pruebas
   Ejecutar DESPUÉS de db/schema_sigae.sql (base recién creada).
     SEED_PASSWORD=unaClaveSegura node scripts/seed-demo.js
   Crea: administrador, responsable de programa, una estudiante ACTIVA
   y una convocatoria PUBLICADA con criterios que suman 100 %.
   Si no defines SEED_PASSWORD, se genera una contraseña aleatoria y se muestra una vez.
   ============================================================ */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');

(async () => {
  const conn = await mysql.createConnection(require('../db-config'));
  const password = process.env.SEED_PASSWORD || crypto.randomBytes(9).toString('base64url');
  const hash = await bcrypt.hash(password, 12);

  const [[yaHay]] = await conn.query("SELECT COUNT(*) AS n FROM USUARIO WHERE correo = 'admin@institucion.edu.mx'");
  if (yaHay.n) {
    console.log('Los datos iniciales ya existen. No se hizo ningún cambio.');
    await conn.end();
    return;
  }

  await conn.query("SET time_zone = '+00:00'");
  // Bootstrap: en una base recién creada el primer usuario (administrador) tiene id 1.
  await conn.query('SET @id_usuario_app = 1');
  const [usuarios] = await conn.query(
    'INSERT INTO USUARIO (nombre, correo, password_hash, activo) VALUES (?, ?, ?, TRUE), (?, ?, ?, TRUE), (?, ?, ?, TRUE)',
    ['Admin Sistema', 'admin@institucion.edu.mx', hash,
     'Luis Ramírez', 'responsable@institucion.edu.mx', hash,
     'Ana Torres', 'ana.torres@institucion.edu.mx', hash]);
  const idAdmin = usuarios.insertId, idResp = usuarios.insertId + 1, idAna = usuarios.insertId + 2;

  const [roles] = await conn.query('SELECT id_rol, nombre_rol FROM ROL');
  const rolId = n => roles.find(r => r.nombre_rol === n).id_rol;
  await conn.query('INSERT INTO USUARIO_ROL (id_usuario, id_rol) VALUES (?, ?), (?, ?), (?, ?)',
    [idAdmin, rolId('ADMINISTRADOR'), idResp, rolId('RESPONSABLE_PROGRAMA'), idAna, rolId('ESTUDIANTE')]);

  await conn.query('INSERT INTO PROGRAMA_RESPONSABLE (id_programa, id_usuario) VALUES (1, ?)', [idResp]);
  await conn.query(
    `INSERT INTO ESTUDIANTE (id_usuario, matricula, semestre, programa_educativo, promedio, estatus_academico)
     VALUES (?, '20230001', 7, 'Ing. en Sistemas', 8.9, 'ACTIVO')`, [idAna]);

  const hoy = new Date();
  const dia = (d, h) => {
    const x = new Date(hoy.getTime() + d * 86400000);
    return x.toISOString().slice(0, 10) + (h || '');
  };
  const [conv] = await conn.query(
    `INSERT INTO CONVOCATORIA (id_programa, nombre, objetivo, poblacion_objetivo, fecha_apertura, fecha_cierre,
                               fecha_resultados, cupo, recursos_presupuestales, estado)
     VALUES (1, 'Beca de alimentación', 'Apoyar la alimentación de estudiantes en situación de vulnerabilidad.',
             'Estudiantes activos con promedio mínimo de 8.0', ?, ?, ?, 50, 250000.00, 'BORRADOR')`,
    [dia(-1, ' 00:00:00'), dia(60, ' 23:59:59'), dia(90)]);
  const idConv = conv.insertId;
  await conn.query(
    `INSERT INTO CRITERIO_EVALUACION (id_convocatoria, nombre, escala_minima, escala_maxima, ponderacion) VALUES
     (?, 'Situación socioeconómica', 0, 10, 60), (?, 'Desempeño académico', 0, 10, 40)`, [idConv, idConv]);
  await conn.query('INSERT INTO REQUISITO (id_convocatoria, descripcion, es_obligatorio) VALUES (?, ?, TRUE)',
    [idConv, 'Ser estudiante activo']);
  await conn.query(
    `INSERT INTO DOCUMENTO_REQUERIDO (id_convocatoria, tipo_documento, es_obligatorio) VALUES
     (?, 'Identificación', TRUE), (?, 'Constancia de estudios', TRUE)`, [idConv, idConv]);
  await conn.query("UPDATE CONVOCATORIA SET estado = 'PUBLICADA' WHERE id_convocatoria = ?", [idConv]);

  console.log('Datos iniciales creados.');
  console.log('Cuenta de estudiante: ana.torres@institucion.edu.mx');
  console.log('Cuenta de administrador: admin@institucion.edu.mx');
  if (!process.env.SEED_PASSWORD) {
    console.log(`Contraseña generada (guárdala, no se mostrará otra vez): ${password}`);
  }
  await conn.end();
})().catch(e => {
  console.error('Error al crear los datos iniciales:', e.sqlMessage || e.message);
  process.exit(1);
});
