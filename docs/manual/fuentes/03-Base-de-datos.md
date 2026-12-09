# 03. Base de datos

## Motor y ubicación

- **Motor:** SQLite, a través del módulo integrado `node:sqlite` de Node 24, sin dependencias nativas.
- **Archivo:**
  - en el contenedor: `/data/bitacora.db`;
  - en el servidor: `<instalación>/data/bitacora.db`, en Tacuba `/home/administrador/incidencias/data/bitacora.db`.
- **Archivos de WhatsApp:** fotos, videos, audios y documentos, en `data/media/AAAA-MM/<id-del-mensaje>.<ext>`. La base guarda la ruta relativa, el tipo, el tamaño y el SHA-256.
- **Modo:** `journal_mode = WAL` (lecturas y escrituras simultáneas), `foreign_keys = ON` y `busy_timeout = 5000`. Junto al archivo aparecen `bitacora.db-wal` y `bitacora.db-shm`: son parte de la base y no se borran.
- **Acceso síncrono:** una transacción no se intercala con otra petición. Esto garantiza que el folio consecutivo no se repita.
- **Base de Evolution:** Evolution tiene **otra** base, en Postgres (contenedor `postgres`, volumen `postgres_data`). Guarda la sesión de WhatsApp y los mensajes que necesita para volver a descargar archivos. La app nunca la lee.

## Clase `Db` (`backend/src/db/database.ts`)

| Método | Uso |
|---|---|
| `db.get(sql, ...params)` | Un renglón, o `undefined` |
| `db.all(sql, ...params)` | Todos los renglones |
| `db.run(sql, ...params)` | Escribe; devuelve `{ changes, id }` (`id` = último `rowid`) |
| `db.tx(fn)` | Transacción `BEGIN IMMEDIATE`. Anidada, se vuelve un `SAVEPOINT`: si la interna falla, se deshace sólo lo suyo |

- **Parámetros:** siempre con `?`. Los booleanos se guardan como 0 o 1 y `undefined` como `NULL`.
- **Fechas:**
  - con hora: ISO 8601 en UTC (`2026-12-06T08:34:44.144Z`);
  - sin hora: `AAAA-MM-DD` en hora de la planta (`APP_TZ`, por defecto `America/Mexico_City`). Por ejemplo, `due_date` y `done_date`.

## Migraciones

- **Lista:** `backend/src/db/migrations.ts` contiene una lista ordenada. Cada elemento es SQL o una función.
- **Versión:** la versión aplicada se guarda en `PRAGMA user_version`. Hoy son **7**.
- **Al arrancar,** la app:
  1. Si hay migraciones pendientes y la base no está vacía, hace una copia completa con `VACUUM INTO` a `data/bitacora.db.antes-de-vN-<fecha>`.
  2. Aplica cada migración en su propia transacción, con las llaves foráneas apagadas.
  3. Antes de confirmar cada una, verifica con `PRAGMA foreign_key_check`.
- **Regla:** una migración ya publicada **nunca se edita**. Los cambios se agregan al final. Para agregar una, ver el documento 12.

| # | Contenido |
|---|---|
| 1 | Esquema base: usuarios, sesiones, grupos, catálogos, incidencias, reportes, mensajes, tareas, historial, avisos, push, ajustes |
| 2 | Áreas (tenants), apelaciones y correcciones, borradores de IA, conversaciones del asistente |
| 3 | Gráficas y tablas guardadas con cada mensaje del asistente |
| 4 | Siguiente pregunta sugerida por el asistente |
| 5 | Personas atendidas (`action_subjects`, `task_subjects`) |
| 6 | Enlace automático de nombres en lo capturado como texto libre (función `backfillSubjects`) |
| 7 | `sync_ops`: idempotencia y conflictos de lo capturado sin conexión |

## Esquema (versión 7)

### Usuarios, sesiones y áreas

| Tabla | Columnas principales | Notas |
|---|---|---|
| `users` | `id`, `name`, `username` (único, sin distinguir mayúsculas), `password_hash`, `role` (`admin`/`supervisor`), `title`, `active`, `is_super_admin`, `created_at` | Contraseña con scrypt: `scrypt$<sal base64>$<hash base64>` |
| `sessions` | `token_hash` (PK), `user_id`, `expires_at`, `created_at` | El token vive sólo en la cookie `sid`. Dura 30 días (`SESSION_DAYS`). Las vencidas se borran cada 30 min |
| `areas` | `id`, `name`, `code` (prefijo del folio), `active`, `created_at` | El área 1 es Lavandería (`LAV`) |
| `user_areas` | `user_id`, `area_id` | Muchos a muchos |
| `settings` | `key`, `value` | Generales: llaves VAPID, secreto del webhook |
| `area_settings` | `area_id`, `key`, `value` | `groupingMinutes`, `taskDueDays`, `duplicateHours`. Sin renglón, se usa el valor por defecto |

### Catálogos (por área, salvo clientes)

| Tabla | Columnas | Notas |
|---|---|---|
| `categories` | `id`, `area_id`, `name`, `active`, `created_at` | "Qué está pasando" |
| `action_types` | igual | Acciones de las tareas (capacitar, retroalimentar…) |
| `departments` | igual | "Dónde ocurre" |
| `clients` | `id`, `name`, `active`, `created_at` | **Globales** (sin área) |
| `action_subjects` | `id`, `area_id`, `name`, `name_key`, `active`, `merged_into`, `created_at` | Personas atendidas. `UNIQUE(area_id, name_key)` |

### WhatsApp y bandeja

| Tabla | Columnas | Notas |
|---|---|---|
| `chats` | `id`, `name`, `jid` (id del grupo en WhatsApp), `monitored`, `area_id`, `created_at` | `jid` nulo = grupo que vino del Excel y no se ha enlazado |
| `reports` | `id`, `area_id`, `chat_id`, `sender_jid`, `sender_name`, `sender_phone`, `first_at`, `last_at`, `status` (`pending`/`approved`/`rejected`/`merged`), `incident_id`, `reviewed_by`, `reviewed_at`, `reject_reason` | Lo que llega a la bandeja |
| `messages` | `id`, `wa_id` (único), `report_id`, `kind` (`text`/`image`/`video`/`audio`/`document`), `text`, `sent_at`, `quoted_wa_id`, `media_path`, `media_mime`, `media_name`, `media_size`, `media_sha256`, `sender_jid`, `sender_name` | `wa_id` único evita guardar dos veces un mensaje reenviado por Evolution |
| `report_drafts` | `report_id`, `status` (`queued`/`running`/`ready`/`failed`), `fingerprint`, `provider`, `model`, `data` (JSON), `error`, `updated_at` | Propuesta de la IA para cada reporte |

### Incidencias y tareas

| Tabla | Columnas | Notas |
|---|---|---|
| `incidents` | `id`, `area_id`, `folio`, `description`, `reported_at`, `correct_chat`, `reporter`, `category_id`, `priority`, `status` (`abierta`/`atendida`/`cancelada`), `source` (`whatsapp`/`manual`/`excel`), `position`, `person`, `notes`, `search`, `created_by`, `created_at`, `updated_at` | El folio se muestra como `<código del área>-<folio con 4 dígitos>` |
| `incident_chats`, `incident_clients`, `incident_departments` | `incident_id` + id relacionado | Muchos a muchos |
| `tasks` | `id`, `area_id`, `incident_id`, `action_type_id`, `topic`, `assignee_id`, `due_date`, `status` (`pendiente`/`en_revision`/`realizada`), `subjects` (texto), `done_date`, `notes`, `completed_by`, `completed_at`, `created_by`, `created_at` | `subjects` guarda el texto; los enlaces a personas están en `task_subjects` |
| `task_subjects` | `task_id`, `subject_id` | A quién se atendió en cada tarea |
| `task_requests` | `id`, `area_id`, `task_id`, `kind` (`appeal`/`correction`), `field`, `reason`, `status` (`pending`/`accepted`/`rejected`), `requested_by`, `resolved_by`, `resolution_note`, `resolved_at`, `created_at` | Apelaciones y correcciones |
| `events` | `id`, `incident_id`, `user_id`, `detail`, `created_at` | Historial legible de cada incidencia |

### Avisos, asistente y sincronización

| Tabla | Columnas | Notas |
|---|---|---|
| `notifications` | `id`, `user_id`, `kind`, `title`, `body`, `link`, `dedupe_key`, `read_at`, `created_at` | `UNIQUE(user_id, dedupe_key)` |
| `push_subscriptions` | `id`, `user_id`, `endpoint` (único), `p256dh`, `auth`, `created_at` | Una por dispositivo |
| `ai_conversations` | `id`, `user_id`, `area_id`, `title`, `created_at`, `updated_at` | Conversaciones del asistente |
| `ai_messages` | `id`, `conversation_id`, `role` (`user`/`assistant`), `content`, `tools` (JSON), `visuals` (JSON), `suggestion`, `created_at` | Las gráficas quedan guardadas como foto de ese momento |
| `sync_ops` | `id` (generado por el teléfono), `user_id`, `area_id`, `kind` (`complete`/`appeal`/`correct`), `task_id`, `incident_id`, `payload` (JSON), `recorded_at`, `received_at`, `status` (`applied`/`conflict`), `message` | Ver documento 10 |

## Consultas útiles

Consultar la base sin detener nada (sólo lectura), desde la carpeta de la instalación:

```bash
docker compose exec -T app node -e '
const {DatabaseSync} = require("node:sqlite");
const db = new DatabaseSync("/data/bitacora.db", { readOnly: true });
console.table(db.prepare(process.argv[1]).all());
' "SELECT a.code, COUNT(*) AS incidencias FROM incidents i JOIN areas a ON a.id = i.area_id GROUP BY a.code"
```

Otras consultas frecuentes (se pasan como el último argumento del comando anterior):

```sql
-- Tareas atrasadas por responsable
SELECT u.name, COUNT(*) FROM tasks t JOIN users u ON u.id = t.assignee_id
WHERE t.status = 'pendiente' AND t.due_date < date('now','localtime') GROUP BY u.name;

-- Historial de una incidencia por folio
SELECT e.created_at, u.name, e.detail FROM events e LEFT JOIN users u ON u.id = e.user_id
WHERE e.incident_id = (SELECT id FROM incidents WHERE folio = 301 AND area_id = 1) ORDER BY e.id;

-- Conflictos de lo capturado sin conexión
SELECT received_at, user_id, kind, task_id, message FROM sync_ops WHERE status = 'conflict' ORDER BY received_at DESC;

-- Espacio que ocupan los archivos de WhatsApp por mes
SELECT substr(media_path,1,7) AS mes, ROUND(SUM(media_size)/1048576.0,1) AS MB FROM messages
WHERE media_path IS NOT NULL GROUP BY mes ORDER BY mes;

-- Usuarios y sus áreas
SELECT u.username, u.role, u.is_super_admin, u.active, group_concat(a.code) FROM users u
LEFT JOIN user_areas ua ON ua.user_id = u.id LEFT JOIN areas a ON a.id = ua.area_id GROUP BY u.id;
```

Para abrir la base con una herramienta gráfica (DB Browser for SQLite, DBeaver), lo seguro es trabajar sobre una **copia**. Se hace con el respaldo (documento 11) o con:

```bash
docker compose exec -T app node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/bitacora.db').exec(\"VACUUM INTO '/data/copia.db'\")"
# queda en data/copia.db
```

> No se debe editar la base en caliente con otra herramienta mientras la app corre. Si hace falta un cambio de datos, conviene hacerlo con una migración o un script (documento 12) y con un respaldo previo.

## Tamaño y mantenimiento

- **Tamaño:** la base crece poco. Los textos ocupan unos KB por incidencia. Lo que crece es `data/media/` (fotos y videos).
- **Rechazados:** los reportes rechazados se borran solos, con sus archivos, a los 30 días.
- **Compactar:** `VACUUM` recupera el espacio de lo borrado. Rara vez hace falta; se puede correr con la app detenida.
- **Integridad:** `PRAGMA integrity_check` y `PRAGMA foreign_key_check` verifican la base. Se corren igual que las consultas de arriba.
