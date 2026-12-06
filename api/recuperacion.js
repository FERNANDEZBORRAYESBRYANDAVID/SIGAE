/* ============================================================
   SIGAE · UI-02 Recuperación y restablecimiento de contraseña.
   - Solicitar: responde igual exista o no el correo (no revela cuentas).
   - El enlace lleva un token firmado que vence en 30 minutos.
   - El token queda invalidado al cambiar la contraseña (liga al hash actual),
     por eso no puede reutilizarse. No necesita tabla adicional.
   - Correo: si SMTP_HOST está configurado se envía el enlace. Si no, el
     administrador puede restablecer la contraseña desde UI-22.
   ============================================================ */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');

module.exports = function registrarRecuperacion(app, d) {
  const { wrap, conUsuario, httpError, pool, JWT_SECRET } = d;
  // Secreto distinto al de sesión: un token de recuperación no sirve para entrar al sistema.
  const SECRETO_REC = JWT_SECRET + '|recuperacion';
  const huella = h => crypto.createHash('sha256').update(String(h)).digest('hex').slice(0, 24);
  const transporte = process.env.SMTP_HOST ? nodemailer.createTransport({
    host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_PORT || '') === '465',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  }) : null;
  const MENSAJE_GENERICO = 'Si el correo está registrado, se envió un enlace de recuperación a tu correo institucional.';
  const ENLACE_INVALIDO = 'El enlace no es válido o expiró. Solicita uno nuevo.';

  app.post('/api/recuperacion/solicitar', wrap(async (req, res) => {
    const correo = String((req.body && req.body.correo) || '').trim().toLowerCase();
    if (!correo) throw httpError(400, 'Escribe tu correo institucional.');
    const [[u]] = await pool.query('SELECT id_usuario, nombre, correo, password_hash, activo FROM USUARIO WHERE correo = ?', [correo]);
    if (u && u.activo) {
      const token = jwt.sign({ uid: u.id_usuario, h: huella(u.password_hash), p: 'recuperacion' }, SECRETO_REC, { expiresIn: '30m' });
      const base = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
      const enlace = `${base}/#recuperar=${token}`;
      if (transporte) {
        try {
          await transporte.sendMail({
            from: process.env.SMTP_FROM || process.env.SMTP_USER, to: u.correo,
            subject: 'SIGAE: recuperación de contraseña',
            text: `Hola ${u.nombre}.\n\nPara registrar una nueva contraseña usa este enlace (vence en 30 minutos):\n${enlace}\n\nSi no lo solicitaste, ignora este mensaje.`,
          });
        } catch (e) { console.error('[recuperacion] no se pudo enviar el correo:', e.message); }
      } else if (process.env.RECUPERACION_EN_LOG === '1') {
        // Solo para pruebas locales: en producción el enlace no se escribe en la bitácora.
        console.log('[recuperacion] enlace para', u.correo, enlace);
      }
    }
    res.json({ ok: true, mensaje: MENSAJE_GENERICO });
  }));

  app.post('/api/recuperacion/restablecer', wrap(async (req, res) => {
    const token = String((req.body && req.body.token) || '').trim();
    const password = String((req.body && req.body.password) || '');
    if (password.length < 10) throw httpError(400, 'La contraseña debe tener al menos 10 caracteres.');
    let p;
    try { p = jwt.verify(token, SECRETO_REC); } catch (_) { throw httpError(400, ENLACE_INVALIDO); }
    if (!p || p.p !== 'recuperacion') throw httpError(400, ENLACE_INVALIDO);
    const [[u]] = await pool.query('SELECT password_hash, activo FROM USUARIO WHERE id_usuario = ?', [p.uid]);
    if (!u || !u.activo || huella(u.password_hash) !== p.h) throw httpError(400, 'El enlace ya fue usado o no es válido. Solicita uno nuevo.');
    const hash = await bcrypt.hash(password, 12);
    await conUsuario(p.uid, async conn => {
      await conn.query('UPDATE USUARIO SET password_hash = ? WHERE id_usuario = ?', [hash, p.uid]);
    });
    res.json({ ok: true });
  }));
};
