# SIGAE · Sistema Integral de Gestión de Apoyos Estudiantiles

Proyecto de la asignatura Ingeniería de Software: interfaz web (diseño UI-01 a UI-23), base de datos MySQL (23 tablas, restricciones y triggers TG-01 a TG-19) y una API que conecta ambas.

## Qué incluye

| Carpeta / archivo | Contenido |
|---|---|
| `index.html` | Página web. El flujo del estudiante, las pantallas del personal (UI-09 a UI-23) y la recuperación de contraseña (UI-02) están conectados a la API. |
| `assets/logo-sigae.png` | Logotipo oficial. |
| `db/schema_sigae.sql` | Base de datos MySQL 8.0: tablas, llaves, CHECK, UNIQUE y triggers. **Borra y vuelve a crear la base `sigae`.** |
| `db/pruebas_sigae.sql` | Pruebas de la base. Las líneas "DEBE FALLAR" deben dar error. **Solo en una base de pruebas.** |
| `db/crear_usuario_app.sql` | Crea el usuario que usa la aplicación (sin permisos de administrador). |
| `.gitignore` | Evita subir `node_modules`, archivos de estudiantes, `.env` y registros a GitHub. |
| `api/` | API en Node.js (Express + MySQL). Incluye `server.js`, `staff.js` (personal), `recuperacion.js` (recuperación de contraseña), `db-config.js`, `scripts/seed-demo.js` y `scripts/crear-usuario.js`. |

## Qué está conectado y qué no

**Conectado a la base de datos (todas las pantallas, UI-01 a UI-23):**
- **Estudiante (UI-03 a UI-08):** inicio de sesión con contraseñas cifradas (bcrypt; la sesión dura 30 minutos), catálogo de convocatorias vigentes, registro y envío de la solicitud (el folio lo asigna la base), carga y sustitución de documentos PDF (máximo 5 MB, dos versiones por documento), seguimiento e incidencias, respuesta a la resolución (aceptar o rechazar) y entrega de comprobantes (UI-08). Una entrega fuera de plazo se acepta y queda sujeta a revisión.
- **Recuperación de contraseña (UI-02):** la pantalla de inicio de sesión tiene "¿Olvidaste tu contraseña?". La respuesta es igual exista o no el correo. El enlace vence en 30 minutos, solo se usa una vez y, al cambiar la contraseña, deja de servir. Ver la sección "Recuperación de contraseña".
- **Responsable del programa (UI-09 a UI-13):** convocatorias (borrador o publicada; las publicadas no se editan), completitud y elegibilidad, asignación de revisores e integrantes de comité, resoluciones (BENEFICIADA, NO_BENEFICIADA, ELEGIBLE_SIN_APOYO o NO_ELEGIBLE) y comprobantes requeridos del apoyo.
- **Revisor (UI-14, UI-15):** bandeja de expedientes asignados, revisión de documentos vigentes, incidencias y conclusión de la revisión documental.
- **Integrante de comité (UI-16, UI-17):** evaluación por criterio con escala, declaración de conflicto de interés, consolidado ponderado (sin valoraciones con conflicto) y opinión colegiada.
- **Responsable administrativo (UI-18, UI-19):** seguimiento de apoyos, validación de comprobantes entregados e incumplimientos (solo si el plazo venció sin entrega).
- **Coordinador institucional (UI-20, UI-21):** indicadores e historial de auditoría con filtro por entidad.
- **Administrador (UI-22, UI-23):** cuentas del personal (crear, activar o desactivar, roles, programas a cargo y restablecer contraseña) y parámetros generales.

**Reglas que aplica la base de datos (no solo la pantalla):** fechas y estados de convocatoria, versiones de documentos, asignaciones sin conflicto, valoraciones dentro de la escala, opinión antes de resolver, resolución solo por el responsable del programa, comprobantes solo después de aceptar, incumplimiento solo con plazo vencido y bitácora inmutable.

**Decisiones de esta versión:**
- Los comprobantes requeridos los define el responsable del programa en UI-13, después de que el estudiante acepta el apoyo. La base no los crea sola al aceptar.
- UI-23 muestra los parámetros en solo lectura. Se cambian con las variables `SESION_MINUTOS` y `MAX_MB` y reiniciando el servicio. El bloqueo por intentos fallidos no está implementado en esta versión; la pantalla lo indica.

**Pendiente:**
- Revisión visual en un navegador real de todas las pantallas. Las pruebas se hicieron con navegador simulado y contra la API y la base.
- Publicación en internet (hosting). La elige la persona responsable del proyecto.

## Instalación local (para probar)

Requisitos: MySQL 8.0 y Node.js 18 o superior.

1. **Crear la base.** En MySQL Workbench, con una cuenta administradora (por ejemplo `root`), ejecuta `db/schema_sigae.sql`.
2. **Crear el usuario de la aplicación.** Abre `db/crear_usuario_app.sql`, cambia `CAMBIA_ESTA_CONTRASENA` por una contraseña fuerte y ejecútalo.
3. **Instalar la API.** En una terminal, dentro de la carpeta `api`:
   ```
   npm install
   ```
4. **Datos iniciales** (solo en una base recién creada). Define una contraseña y ejecuta:
   ```
   SEED_PASSWORD="UnaClaveSegura#2026" DB_PASSWORD="la-del-usuario-app" npm run seed
   ```
   Si no defines `SEED_PASSWORD`, el script genera una contraseña y la muestra una sola vez.
5. **Iniciar el servidor:**
   ```
   DB_PASSWORD="la-del-usuario-app" JWT_SECRET="una-cadena-larga-y-aleatoria" npm start
   ```
6. Abre **http://localhost:3000** y entra con `ana.torres@institucion.edu.mx` y la contraseña que definiste.

### Variables de entorno

| Variable | Valor por defecto | Uso |
|---|---|---|
| `DB_HOST` | `127.0.0.1` | Servidor MySQL. |
| `DB_PORT` | `3306` | Puerto de MySQL. |
| `DB_USER` | `sigae_app` | Usuario de la aplicación. |
| `DB_PASSWORD` | (vacío) | Contraseña del usuario. **Obligatoria.** |
| `DB_NAME` | `sigae` | Nombre de la base. |
| `DB_SSL` | (no) | Pon `true` para conexión cifrada. **Obligatorio en servicios en la nube.** |
| `DB_SSL_INSECURE` | (no) | Solo para pruebas locales con certificado autofirmado. **No usar en producción.** |
| `JWT_SECRET` | aleatorio | Clave para firmar las sesiones. Pon una cadena larga y fija. |
| `PORT` | `3000` | Puerto del servidor. |
| `UPLOAD_DIR` | `api/uploads` | Carpeta donde se guardan los PDF. En la nube, apunta a un disco persistente. |
| `SESION_MINUTOS` | `30` | Duración de la sesión. |
| `MAX_MB` | `5` | Tamaño máximo de cada PDF. |
| `APP_URL` | (la del servidor) | Dirección pública de la página. Se usa en el enlace de recuperación. **Pon la dirección real en la nube.** |
| `SMTP_HOST` | (no) | Servidor de correo para enviar el enlace de recuperación. Si no se define, el enlace no se envía. |
| `SMTP_PORT` | `587` | Puerto del servidor de correo (`465` activa TLS directo). |
| `SMTP_USER` | (no) | Usuario del correo. |
| `SMTP_PASS` | (no) | Contraseña del correo. **Nunca en el repositorio.** |
| `SMTP_FROM` | `SMTP_USER` | Remitente que verán los usuarios. |
| `RECUPERACION_EN_LOG` | (no) | Pon `1` solo en pruebas locales: escribe el enlace de recuperación en el registro del servidor en lugar de enviarlo. **No usar en producción.** |

## Pruebas de la base de datos

Usa una base de pruebas, no la de producción:

1. Ejecuta `db/schema_sigae.sql`.
2. Ejecuta `db/pruebas_sigae.sql`. Cada línea marcada **"DEBE FALLAR"** debe dar error (por ejemplo, TG-16 o TG-03). El resto no debe dar error.
3. Al final, la verificación debe mostrar 23 tablas, 39 triggers, la bitácora de auditoría y la solicitud `BENEFICIADA`.

## Recuperación de contraseña

Flujo (UI-02):
1. En la pantalla de inicio, "¿Olvidaste tu contraseña?" → escribe el correo institucional.
2. La página responde siempre con el mismo mensaje: *"Si el correo está registrado, se envió un enlace de recuperación a tu correo institucional."*
3. Si la cuenta existe y está activa, se envía un correo con un enlace `APP_URL/#recuperar=...` que vence en 30 minutos.
4. Quien abre el enlace escribe la nueva contraseña dos veces (mínimo 10 caracteres). Al cambiarla, el enlace deja de servir.

Para que el correo llegue, configura `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` y `APP_URL`. Sin SMTP, el enlace no sale del servidor. Como respaldo, el administrador puede restablecer la contraseña de cualquier cuenta desde UI-22.

Para probar en el sandbox o en tu computadora sin correo, usa `RECUPERACION_EN_LOG=1`: el enlace aparece en el registro del servidor. **No lo uses en producción.**

## Crear cuentas del personal

Cada persona del personal necesita su propia cuenta con uno o más roles. Desde la carpeta `api`, con las variables de conexión configuradas:

```
NOMBRE="Laura Gómez" CORREO="revisor@institucion.edu.mx" PASSWORD="ClaveFuerte#2026" ROLES="REVISOR" npm run crear-usuario
```

- `ROLES` puede tener varios valores separados por coma: `RESPONSABLE_PROGRAMA`, `REVISOR`, `INTEGRANTE_COMITE`, `RESPONSABLE_ADMINISTRATIVO`, `COORDINADOR_INSTITUCIONAL`, `ADMINISTRADOR`.
- Si la cuenta tiene varios roles, al entrar la página pide elegir con cuál.
- Otra forma de crear o cambiar cuentas: el administrador lo hace desde UI-22 (sin usar la terminal).
- La contraseña debe tener al menos 10 caracteres y se guarda cifrada.
- Las cuentas de estudiante no se crean con este comando, porque requieren matrícula y datos académicos.
- El comando registra la cuenta a nombre del administrador activo más antiguo.

**Importante:** las cuentas de prueba del sandbox (`revisor@`, `comite@`, `administrativo@`, `coordinador@`, `multirol@`) solo existen en ese entorno. En tu base de datos, crea tus propias cuentas con este comando.

## Pruebas automáticas de la API y de la interfaz

Las pruebas de la carpeta de trabajo del sandbox no se incluyen en este repositorio. La verificación mínima antes de publicar es:

1. Ejecutar `db/schema_sigae.sql` en una base vacía y `db/pruebas_sigae.sql` en una base de pruebas (ver arriba).
2. Crear las cuentas del personal y entrar con cada rol: cada uno debe ver solo su menú.
3. Hacer una prueba completa: convocatoria → solicitud → revisión → comité → resolución → aceptación → comprobante → validación.

## Subir el proyecto a GitHub

1. En GitHub, crea un repositorio nuevo (por ejemplo `sigae`). Puede ser privado; los servicios de hosting pueden conectarse a repositorios privados.
2. Descomprime `sigae-web.zip`. Dentro de la carpeta `sigae-web` debe verse `index.html`, `api/`, `db/` y `.gitignore`.
3. Con Git instalado (en Windows, Git for Windows o GitHub Desktop), abre una terminal dentro de la carpeta `sigae-web` y ejecuta:
   ```
   git init
   git add .
   git commit -m "SIGAE: flujo del estudiante conectado a MySQL"
   git branch -M main
   git remote add origin https://github.com/TU_USUARIO/sigae.git
   git push -u origin main
   ```
4. Antes de `git add .`, revisa que no aparezcan `node_modules`, `api/uploads` ni archivos `.env`. El `.gitignore` ya los excluye.

## Publicar en internet

GitHub guarda el código, pero **GitHub Pages solo sirve archivos estáticos**: no puede ejecutar la API ni conectarse a MySQL. Para que cualquier persona use el sistema hacen falta tres cosas:

1. **Una base MySQL en la nube** (por ejemplo Aiven o Railway). Ejecuta ahí `db/schema_sigae.sql`, `db/crear_usuario_app.sql` y el script de datos iniciales. Usa `DB_SSL=true`.
2. **Un servicio que ejecute Node.js** (por ejemplo Render o Railway). Conecta el repositorio de GitHub, usa `api` como carpeta de trabajo, el comando `npm start` y configura las variables de entorno de la tabla anterior. **Nunca subas contraseñas ni archivos `.env` al repositorio.**
3. **Un disco persistente para los PDF.** Muchos servicios borran el disco al reiniciarse. Configura `UPLOAD_DIR` con un disco persistente o cambia el almacenamiento a un servicio de archivos.

Después de desplegar, el enlace público del servicio es la página de SIGAE.

## Seguridad

- Las contraseñas se guardan cifradas con bcrypt, nunca en texto plano.
- La aplicación usa un usuario de base de datos con permisos limitados; no usa `root`.
- Cada acción queda registrada en `REGISTRO_AUDITORIA` con el usuario que la hizo.
- La API no publica su código ni los scripts SQL.
