/* Configuración de conexión a MySQL, leída de variables de entorno.
   DB_SSL=true            -> conexión cifrada (obligatoria en un servicio en la nube)
   DB_SSL_INSECURE=true   -> solo para pruebas locales con certificado autofirmado */
module.exports = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'sigae_app',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'sigae',
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: process.env.DB_SSL_INSECURE !== 'true' } : undefined,
};
