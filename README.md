# Lura Backend

API REST para la biblioteca digital Lura: gestión de manga, libros EPUB, sesiones de lectura con gamificación (XP), perfiles de usuario y entrega de archivos multimedia a través de Cloudflare R2.

Desarrollado con Fastify v5, Prisma v7 + PostgreSQL, JWT para autenticación, Cloudflare R2 para almacenamiento de objetos y Pino para logging estructurado y adaptativo.

---

## Módulos y Rutas Principales

| Prefijo / Ruta | Descripción | Acceso |
|---|---|---|
| `/auth` | Registro, login con JWT y promoción de administradores | Público / Admin |
| `/users` | Perfil del usuario autenticado, actualización y avatar | Autenticado |
| `/tags` | Listado y creación de etiquetas (géneros/temáticas) para manga y libros | Autenticado / Admin |
| `/manga` | Catálogo de mangas y light novels (`kind`), volúmenes, páginas, portadas y rankings. `DELETE /manga/:mangaId` (Admin) borra el manga y revierte el XP, nivel y tiempo de lectura que generó | Autenticado / Admin |
| `/books` | Catálogo de libros EPUB, subida de archivos, portadas y progreso | Autenticado / Admin |
| `/reading` | Sesiones de lectura, progreso de manga y completitud de volúmenes | Autenticado |
| `/users/me/reading-stats` | Estadísticas unificadas de lectura (manga + light novels + libros) y nivel de XP | Autenticado |
| `/users/me/continue-reading` | Elementos actualmente en lectura con última posición | Autenticado |

---

## Stack Técnico

- **Runtime**: Node.js 20+ (ESM)
- **Framework**: Fastify v5
- **Base de Datos**: PostgreSQL + Prisma v7 ORM con `@prisma/adapter-pg`
- **Almacenamiento**: Cloudflare R2 vía `@aws-sdk/client-s3` y `@aws-sdk/lib-storage`
- **Autenticación**: JWT (`@fastify/jwt`) con bcrypt para hashing de contraseñas
- **Validación**: Zod
- **Logging**: Pino con registro adaptativo en desarrollo y JSON estructurado en producción
- **Rate Limiting**: `@fastify/rate-limit`
- **Testing**: Vitest

---

## Requisitos Previos

- Node.js 22+ (CI and hosting platforms read the version from `.node-version`)
- pnpm 10 (la versión exacta está fijada en `packageManager` de `package.json`)
- Docker (para la base de datos de pruebas local, ver abajo)
- PostgreSQL disponible (local o en la nube, ej. Neon)
- Cuenta o bucket de Cloudflare R2 (compatible con API S3)

---

## Variables de Entorno

Crear un archivo `.env` en la raíz del proyecto tomando como referencia `.env.example`:

```env
NODE_ENV=development
PORT=3001

# PostgreSQL Database
DATABASE_URL=postgresql://usuario:password@localhost:5432/lura
# Opcional: conexión directa (sin "-pooler" en Neon) para los comandos de Prisma como migrate.
# Si no se define, Prisma usa DATABASE_URL.
# DIRECT_DATABASE_URL=postgresql://usuario:password@localhost:5432/lura
DATABASE_URL_TEST=postgresql://usuario:password@localhost:5432/lura_test
# Orígenes del navegador permitidos para llamar a la API (separados por coma).
CORS_ORIGINS=http://localhost:5173

# JWT Authentication
JWT_SECRET=tu_secreto_super_seguro_con_mas_de_10_caracteres
JWT_EXPIRES_IN=15m
# Cuánto puede renovarse una sesión con POST /auth/refresh desde el login, en segundos (12 h).
SESSION_MAX_AGE_SECONDS=43200
# Optional: accept new accounts. When unset: open, except with NODE_ENV=production.
# REGISTRATION_ENABLED=false
# Optional: reverse proxies in front of the app (default 0).
# TRUST_PROXY_HOPS=1
# Optional: memory for the EPUB cache, in MB (default 200; 0 disables it).
# EPUB_CACHE_MAX_MB=50

# Cloudflare R2 Storage (S3 API)
S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
S3_ACCESS_KEY=tu_access_key
S3_SECRET_KEY=tu_secret_key
S3_BUCKET_NAME=lura-storage
S3_PUBLIC_URL=https://pub-<id>.r2.dev

# Reading XP Configuration
READING_XP_PER_MINUTE=2
READING_XP_SESSION_CAP_SECONDS=1800
READING_XP_WEEKEND_MULTIPLIER=2
```

---

## Primer administrador

El registro siempre crea usuarios `USER`. El primer administrador (y cualquiera en producción, donde `/auth/promote` está deshabilitado) se asigna directamente en la base de datos, después de registrar la cuenta (in production, registration is closed unless `REGISTRATION_ENABLED=true`):

```sql
UPDATE "User" SET role = 'ADMIN' WHERE email = 'tu@correo.com';
```

El rol viaja en el token: hay que volver a iniciar sesión para que se aplique.

---

## Instalación y Arranque

1. **Instalar dependencias** (el proyecto usa pnpm, ver `packageManager` en `package.json`):

```bash
pnpm install
```

2. **Generar cliente de Prisma**:

```bash
pnpm run prisma:generate
```

3. **Ejecutar migraciones de base de datos**:

```bash
pnpm run prisma:migrate
```

4. **Iniciar servidor en modo desarrollo**:

```bash
pnpm run dev
```

El servidor iniciará por defecto en `http://localhost:3001`.

---

## Production

The API runs on Render (free plan) and deploys `main` after its checks pass. The web app runs on Cloudflare Pages. These are the commands and settings the host needs:

- **Build:** `pnpm install --frozen-lockfile --prod=false && pnpm run prisma:generate && pnpm run build`. `--prod=false` is needed because `NODE_ENV=production` makes pnpm skip TypeScript.
- **Migrations:** `pnpm run prisma:deploy`, at the end of the build command, with `DIRECT_DATABASE_URL` set to the Neon host without `-pooler`.
- **Start:** `pnpm start`, which runs `dist/server.js`.
- **Health check:** `/health`. Do not poll `/health/ready`: each call queries the database and keeps Neon from suspending.
- **Variables:** everything in `.env.example`, with `NODE_ENV=production` and its own `JWT_SECRET`. On a 512 MB host set `EPUB_CACHE_MAX_MB=50`.
- **Registration:** closed by default. Existing accounts can still log in.
- **`TRUST_PROXY_HOPS`:** check it after the first deployment. Send a request and look at `remoteAddress` in the logs: it must be your public IP. If it is a proxy address, raise the value by one. Do not go higher than needed, because a client could then fake its IP and skip the login rate limit. On Render the right value is 3.

### Database backups

`.github/workflows/backup.yml` runs `scripts/backup-database.sh` every day at 07:17 UTC. It dumps the database, restores the dump into a scratch database to prove that it works, and uploads it to a private R2 bucket. GitHub emails you when a run fails. To run it by hand: `gh workflow run backup.yml`.

- **What is kept:** `daily/` for 30 days and `monthly/` (the last backup of each month) for 365 days. The lifecycle rules of the bucket delete the old files.
- **What is not covered:** the images and EPUB files in R2. The dump only has the database.
- **Secrets of the GitHub repository:** `BACKUP_DATABASE_URL` (direct host, without `-pooler`, with a read-only role), `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY` and `BACKUP_S3_SECRET_KEY` (a token limited to the backup bucket).
- **Pauses:** GitHub disables scheduled workflows in a public repository after 60 days without activity. Turn it on again with `gh workflow enable backup.yml`.

To restore, download a `.dump` file from the bucket and load it into a **new, empty** database first. Check it there before you point the app at it:

```bash
pg_restore --clean --if-exists --exit-on-error --no-owner --no-privileges --dbname="<direct URL of the new database>" lura.dump
```

---

## Scripts Disponibles

| Comando | Descripción |
|---|---|
| `pnpm run dev` | Inicia el servidor con hot-reload (`tsx watch`) |
| `pnpm test` | Ejecuta la suite de pruebas automatizadas con Vitest |
| `pnpm run test:watch` | Ejecuta tests en modo interactivo/watch |
| `pnpm run test:coverage` | Genera reporte de cobertura de código |
| `pnpm run typecheck` | Verifica tipos con TypeScript (`tsc --noEmit`) |
| `pnpm run build` | Compila el código TypeScript a JavaScript (`dist/`) |
| `pnpm start` | Ejecuta la aplicación compilada en producción |
| `pnpm run prisma:generate` | Regenera el cliente de Prisma |
| `pnpm run prisma:migrate` | Creates and applies migrations. Development only: it can ask to reset the database |
| `pnpm run prisma:deploy` | Applies the existing migrations. The one to use in production |
| `pnpm run images:volume-covers:thumbnails` | Reduce las portadas de volumen guardadas a tamaño completo (simulacro por defecto; con `--apply` escribe en R2) |
| `pnpm run images:cache-control` | Añade la cabecera `Cache-Control` a las páginas y portadas ya subidas a R2 (simulacro por defecto; con `--apply` escribe; admite `--prefix` y `--limit`) |

### Pruebas con base de datos local

Los tests usan un Postgres local (`localhost:5432/lura_test`), nunca la base de Neon. Antes de correrlos, levanta la base:

```bash
docker compose up -d
pnpm test
docker compose down
```

`docker-compose.yml` usa la misma imagen y credenciales que el CI. Si quieres usar otra base de pruebas, define `DATABASE_URL_TEST`; debe terminar en `_test`.

---

## Contrato de Errores

Todas las respuestas de error siguen estrictamente el contrato:

```json
{
  "code": "ERROR_CODE",
  "message": "Mensaje legible para el usuario",
  "details": null
}
```

El campo `code` es estable y machine-readable para que las aplicaciones cliente reaccionen de forma determinista (`UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `INVALID_PARAMS`, etc.).