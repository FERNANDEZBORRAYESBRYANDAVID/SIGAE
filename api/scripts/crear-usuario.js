/* ============================================================
   SIGAE · Crear una cuenta del personal con uno o más roles.
   Ejecutar dentro de la carpeta api (con las variables de conexión a MySQL):
     NOMBRE="Laura Gómez" CORREO="revisor@institucion.edu.mx" \
     PASSWORD="ClaveFuerte#2026" ROLES="REVISOR" npm run crear-usuario
   ROLES (separados por coma): RESPONSABLE_PROGRAMA, REVISOR, INTEGRANTE_COMITE,
     RESPONSABLE_ADMINISTRATIVO, COORDINADOR_INSTITUCIONAL, ADMINISTRADOR.
   Las cuentas de estudiante no se crean aquí: requieren matrícula y datos académicos.
   El administrador activo más antiguo queda registrado como quien crea la cuenta (TG-19).
   ============================================================ */
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');

(async () => {
  const nombre = (process.env.NOMBRE || '').trim();
  const correo = (process.env.CORREO || '').trim().toLowerCase();
  const password = process.env.PASSWORD || '';
  const roles = (process.env.ROLES || '').split(',').map(r => r.trim().toUpperCase()).filter(Boolean);
  if (!nombre || !correo || password.length < 10 || !roles.length) {
    console.error('Faltan datos. Define NOMBRE, CORREO, PASSWORD (mínimo 10 caracteres) y ROLES.');
    process.exit(1);
  }
  if (roles.includes('ESTUDIANTE')) {
    console.error('Las cuentas de estudiante no se crean aquí: requieren matrícula y datos académicos.');
    process.exit(1);
  }
  const conn = await mysql.createConnection(require('../db-config'));
  try {
    await conn.query("SET time_zone = '+00:00'");
    const [rolesDb] = await conn.query('SELECT id_rol, nombre_rol FROM ROL');
    const ids = roles.map(r => {
      const x = rolesDb.find(y => y.nombre_rol === r);
      if (!x) throw new Error(`Rol desconocido: ${r}`);
      return x.id_rol;
    });
    const [[admin]] = await conn.query(
      `SELECT u.id_usuario FROM USUARIO u
         JOIN USUARIO_ROL ur ON ur.id_usuario = u.id_usuario
         JOIN ROL r ON r.id_rol = ur.id_rol
        WHERE r.nombre_rol = 'ADMINISTRADOR' AND u.activo = TRUE
        ORDER BY u.id_usuario LIMIT 1`);
    if (!admin) throw new Error('No hay un administrador activo que registre esta cuenta.');
    const [[dup]] = await conn.query('SELECT COUNT(*) AS n FROM USUARIO WHERE correo = ?', [correo]);
    if (dup.n) throw new Error('Ya existe una cuenta con ese correo.');

    await conn.query('SET @id_usuario_app = ?', [admin.id_usuario]);
    const hash = await bcrypt.hash(password, 12);
    await conn.beginTransaction();
    try {
      const [ins] = await conn.query(
        'INSERT INTO USUARIO (nombre, correo, password_hash, activo) VALUES (?, ?, ?, TRUE)', [nombre, correo, hash]);
      for (const id of ids) {
        await conn.query('INSERT INTO USUARIO_ROL (id_usuario, id_rol) VALUES (?, ?)', [ins.insertId, id]);
      }
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    }
    console.log(`Cuenta creada: ${correo} con rol(es): ${roles.join(', ')}`);
  } catch (e) {
    console.error('Error:', e.message);
    process.exitCode = 1;
  } finally {
    await conn.end();
  }
})();
