# Candy: PostgreSQL y login con 2FA

## Desarrollo local en Ubuntu

El sistema no depende de servicios externos para el login: usuarios, contraseñas, 2FA y sesiones se guardan en el mismo PostgreSQL que los datos del salón.

PostgreSQL debe estar instalado. Si no tenés permisos de administrador para crear bases en el cluster del sistema, inicializá un cluster privado bajo tu usuario. En Ubuntu:

```bash
PG_BIN="$(pg_config --bindir)"
PG_ROOT="$HOME/.local/share/postgresql/candy-salon"
mkdir -p "$PG_ROOT/socket"
chmod 700 "$PG_ROOT" "$PG_ROOT/socket"
"$PG_BIN/initdb" -D "$PG_ROOT/data" -U "$USER" --no-locale --encoding=UTF8 --auth-local=peer --auth-host=scram-sha-256
"$PG_BIN/pg_ctl" -D "$PG_ROOT/data" -l "$PG_ROOT/postgres.log" -o "-h 127.0.0.1 -p 55432 -c unix_socket_directories=$PG_ROOT/socket" start
"$PG_BIN/psql" -h "$PG_ROOT/socket" -p 55432 -U "$USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "CREATE ROLE candy_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE" \
  -c "CREATE DATABASE candy_salon_eventos OWNER candy_app"
printf 'candy_app %s candy_app\n' "$USER" >> "$PG_ROOT/data/pg_ident.conf"
sed -i '/^local[[:space:]]\+all[[:space:]]\+all[[:space:]]\+peer/i local all candy_app peer map=candy_app' "$PG_ROOT/data/pg_hba.conf"
"$PG_BIN/pg_ctl" -D "$PG_ROOT/data" reload
```

El cluster escucha solo en la propia computadora. La aplicación usa el rol sin privilegios `candy_app` y se conecta por un socket protegido con permisos del usuario y autenticación *peer*; no guarda una contraseña de PostgreSQL. Si el directorio `data` ya existe, no repitas la inicialización.

Copiar `.env.example` a `.env`; reemplazar `tu-usuario` en `SQL_HOST` por el resultado de `whoami`. Mantener `SQL_USER=candy_app`, `SQL_DB_NAME=candy_salon_eventos`, `SQL_PORT=55432` y `DB_SSL=false`.

Al iniciar, la aplicación crea las tablas PostgreSQL, índices y restricciones necesarias. Iniciar PostgreSQL antes de la aplicación:

```bash
PG_BIN="$(pg_config --bindir)"
PG_ROOT="$HOME/.local/share/postgresql/candy-salon"
if ! "$PG_BIN/pg_ctl" -D "$PG_ROOT/data" status >/dev/null 2>&1; then
  "$PG_BIN/pg_ctl" -D "$PG_ROOT/data" -l "$PG_ROOT/postgres.log" -o "-h 127.0.0.1 -p 55432 -c unix_socket_directories=$PG_ROOT/socket" start
fi
npm install
npm run dev
```

## Login y verificación en dos pasos (2FA)

- **Registro:** email + contraseña (mínimo 8 caracteres). Después aparece un QR para vincular una app autenticadora (Google Authenticator, Microsoft Authenticator, Authy, etc.). La cuenta queda activa recién cuando se escribe el primer código de la app: ese paso reemplaza la verificación por correo.
- **Ingreso:** email + contraseña y luego el código de 6 dígitos de la app.
- **Olvidé mi contraseña:** email + código de la app + contraseña nueva. Cierra las sesiones abiertas en otros equipos.
- Las contraseñas se guardan con `scrypt`; la sesión es una cookie `httpOnly` de 30 días y en la base solo queda el hash del token. Hay límite de intentos por IP y email, y cada código de la app sirve una sola vez.

**Si alguien pierde el celular**, un administrador entra a la ruedita del menú → **Administrar usuarios** → **Reiniciar 2FA** en esa cuenta. Se desvincula su app y se cierran sus sesiones; en el próximo ingreso (con su contraseña) escanea un QR nuevo. Un administrador no puede reiniciar su propio 2FA: conviene tener al menos dos.

Los administradores se definen con la variable `ADMIN_EMAILS` (emails separados por coma). Como el registro no verifica el email, **cada administrador debe crear su cuenta apenas se configura la variable**, antes de compartir la dirección del sistema: si otra persona registra ese email primero, sería administradora.

Si el único administrador pierde el celular, se reinicia con `psql` contra la base (en Coolify: la base → **Terminal**, o con la URL pública si está habilitada):

```sql
UPDATE users SET totp_enabled = false, totp_secret = NULL WHERE lower(email) = 'persona@email.com';
DELETE FROM auth_tokens WHERE user_id = (SELECT uid FROM users WHERE lower(email) = 'persona@email.com');
```

## Despliegue en Coolify

El repositorio trae un `Dockerfile`: compila el frontend y el servidor, y la imagen final corre `node dist/server.cjs` sin root, en el puerto `3005`, con chequeo de salud en `/api/health`. Las tablas se crean solas en el primer arranque.

1. **Servidor:** en Coolify → **Servers**, agregar el VPS (IP + clave SSH). Conviene que tenga al menos 2 GB de RAM para el build.
2. **Base de datos:** **New Resource → PostgreSQL**, imagen **`postgres:17-alpine` o superior**. Copiar la **Postgres URL (internal)**. Activar **Backups** programados.
3. **Aplicación:** **New Resource** → el repositorio (GitHub App o repo público), rama `main`, **Build Pack: Dockerfile**, **Ports Exposes: `3005`**, health check `/api/health`.
4. **Variables de entorno** de la aplicación:
   - `DATABASE_URL`: la URL interna del paso 2. Dentro del mismo servidor no usa SSL.
   - `ADMIN_EMAILS`: email(s) de administradores, separados por coma.
   - `GEMINI_API_KEY`: opcional, para la IA de contratos.
   - `ALLOW_DEMO_RESET`: `false`.
5. **Dominio:** cargar `https://candy.tudominio.com` en **Domains** y apuntar un registro **A** del DNS a la IP del VPS. Coolify saca el certificado HTTPS solo. HTTPS es obligatorio: la cookie de sesión es `Secure`.
6. **Deploy.** Abrir `https://<dominio>/api/health`: debe responder `"database":"postgres"`.

Para probar la imagen en la propia computadora: `docker build -t candy .` y `docker run -p 3005:3005 -e DATABASE_URL=postgres://... candy`.

## Migrar los datos desde Render

Se copia toda la base: eventos, pagos, egresos, recordatorios, historial de Golondrina, usuarios con su contraseña y su 2FA, y la numeración de recibos. Los usuarios siguen entrando con la misma contraseña y la misma app; solo tienen que volver a iniciar sesión una vez porque cambia el dominio.

Hacerlo **antes de desplegar la app en Coolify** (o con la app detenida), sobre la base nueva vacía:

1. En Render, **Suspend** el servicio web para que nadie cargue datos durante la copia. La base sigue prendida.
2. Volcar la base de Render con su **External Database URL** (página de la base en Render → Connect):
   ```bash
   pg_dump "<render-external-url>?sslmode=require" --no-owner --no-acl -Fc -f candy-render.dump
   ```
3. En Coolify, en la base: activar **Make it publicly available** (anotar el puerto público) y restaurar:
   ```bash
   pg_restore --no-owner --no-acl -d "postgres://<usuario>:<clave>@<ip-del-vps>:<puerto-publico>/<base>" candy-render.dump
   ```
   Después **desactivar el acceso público** de la base.
4. Comparar en las dos bases que coincidan los números:
   ```sql
   SELECT (SELECT count(*) FROM events) eventos, (SELECT count(*) FROM payments) pagos,
          (SELECT count(*) FROM expenses) egresos, (SELECT count(*) FROM reminders) recordatorios,
          (SELECT count(*) FROM users) usuarios, (SELECT last_value FROM receipt_number_seq) ultimo_recibo;
   ```
5. Desplegar la app en Coolify y entrar con una cuenta existente.
6. Cuando todo esté bien: borrar `candy-render.dump` (tiene datos de clientes y contraseñas cifradas), y borrar en Render el servicio web y la base.

La imagen de PostgreSQL en Coolify tiene que ser **17 o superior**: los volcados de `pg_dump` 18 incluyen opciones que PostgreSQL 16 no reconoce.

Cada cuenta ve solo sus datos. Si una base previa tiene usuarios de la época de Supabase en la tabla `users`, al registrarse con el mismo email se conserva su id y, con él, sus datos.

## Golondrina

El servidor crea las tablas del historial al arrancar. Para conocer su funcionamiento, ver [GOLONDRINA.md](./GOLONDRINA.md).
