# 01. Arquitectura del sistema

## Vista general

```
 Teléfonos y computadoras (red local)
     │  https://bitacora.tintoreriatacuba.com.mx  (o https://IP:8443)
     ▼
 ┌──────────────── Servidor (Docker Compose) ────────────────┐
 │  Caddy  :443/:8443 (app)   :8444 (panel de Evolution)     │
 │    ├──► app (Node 24: API + PWA) ──► data/ (base y fotos) │
 │    └──► Evolution API ──► Postgres + Redis                │
 │  Evolution ── webhook ──► app        app ── API ──► Evolution
 └───────────────────────────────────────────────────────────┘
     │  salida a internet
     ▼
 WhatsApp · OpenAI (opcional) · Push (Google/Apple/Mozilla) · GitHub
```

| Componente | Imagen / tecnología | Qué hace |
|---|---|---|
| **app** | Imagen propia `bitacora-app` (Node 24) | API REST, canal en vivo (SSE), webhook de WhatsApp, tareas programadas y la PWA compilada |
| **caddy** | `caddy:2`, o `bitacora-caddy:dns` con dominio | HTTPS delante de la app y del panel de Evolution, certificado local o de Let's Encrypt |
| **evolution** | `evoapicloud/evolution-api:v2.3.7` | Mantiene la sesión de WhatsApp (Baileys), recibe los mensajes y los manda a la app por webhook |
| **postgres** | `postgres:15` | Base de datos interna de Evolution (instancia, contactos, mensajes) |
| **redis** | `redis:7` | Caché de Evolution |

La app **no depende de ningún servicio en internet para funcionar**. WhatsApp, OpenAI y el envío de notificaciones push sí necesitan salida a internet, pero si faltan, la app sigue operando con captura manual.

## Tecnologías

| Capa | Tecnología | Notas |
|---|---|---|
| Backend | Node.js 24, TypeScript 7, Express 5, Zod 4 | En desarrollo Node ejecuta el TypeScript directamente. En producción se compila a JavaScript (`backend/dist`) |
| Base de datos | SQLite con `node:sqlite` (integrado en Node) | Sin dependencias nativas. Un solo archivo: `data/bitacora.db` |
| Frontend | React 19, Vite 8, TanStack Query 5, React Router 8 | PWA instalable. Diseño con el lenguaje visual de iOS |
| UI | Vaul (hojas inferiores), Sonner (avisos), Lucide (íconos), Motion (animaciones del chat), react-markdown | |
| Sin conexión | vite-plugin-pwa + Workbox, IndexedDB (idb-keyval), persistencia de TanStack Query | Ver documento 10 |
| IA | SDK `openai` (API de Chat Completions) | Proveedor intercambiable (`AI_PROVIDER`) |
| Push | `web-push` con llaves VAPID | Las llaves se generan solas y se guardan en la base |
| Proxy / TLS | Caddy 2 | Certificado interno (`tls internal`) o Let's Encrypt por DNS |
| WhatsApp | Evolution API v2.3.7 | Integración `WHATSAPP-BAILEYS` |
| Contenedores | Docker Engine + Docker Compose v2 | Un archivo: `docker-compose.yml` |

## Estructura del repositorio

```
.
├── backend/                 API (TypeScript)
│   ├── src/
│   │   ├── index.ts         Arranque: abre la base, tareas programadas, servidor HTTP
│   │   ├── app.ts           Express: middlewares, rutas, archivos de la PWA, manejo de errores
│   │   ├── config.ts        Variables de entorno con sus valores por defecto
│   │   ├── db/              database.ts (clase Db, transacciones, migraciones) y migrations.ts
│   │   ├── auth.ts          Contraseñas (scrypt), sesiones, límite de intentos, permisos
│   │   ├── scope.ts         Áreas: qué puede ver y tocar cada usuario (el "global scope")
│   │   ├── routes/          Una ruta por módulo (reports, incidents, tasks, stats, system…)
│   │   ├── incidents.ts     Crear/editar incidencias y tareas, folios, historial, búsqueda
│   │   ├── taskActions.ts   Registrar seguimiento (lo usan la ruta normal y la sincronización)
│   │   ├── taskRequests.ts  Apelaciones y correcciones
│   │   ├── subjects.ts      Personas atendidas
│   │   ├── analytics.ts     Consultas de indicadores
│   │   ├── notifications.ts Avisos (campana, push) y aviso diario de atrasadas
│   │   ├── sse.ts           Canal en vivo con los navegadores
│   │   ├── offlineSync.ts   Sincronización de lo capturado sin conexión
│   │   ├── updates.ts       Avisos de actualización (lee lo que deja el actualizador)
│   │   ├── settings.ts      Ajustes generales y por área
│   │   ├── whatsapp/        Webhook de Evolution: interpretar, agrupar, archivos, duplicados
│   │   ├── ai/              Propuestas de la IA, asistente, dictado y proveedores
│   │   ├── scripts/         createAdmin, importExcel, seedCatalogs, seedDemo, addDemoArea
│   │   ├── seed/            Catálogos de arranque
│   │   └── demo/            Rutas del modo demostración
│   └── test/                Pruebas (node:test) con base en memoria y WhatsApp simulado
├── frontend/                PWA (React)
│   ├── src/
│   │   ├── main.tsx         QueryClient, persistencia sin conexión, registro del service worker
│   │   ├── App.tsx          Sesión y rutas según el rol
│   │   ├── api.ts           Cliente HTTP (cookie de sesión, cabecera de área, errores)
│   │   ├── hooks.ts         Usuario, área, catálogos y canal en vivo (SSE)
│   │   ├── sw.ts            Service worker (caché de la app y fotos, push, Background Sync)
│   │   ├── offline/         Cola, red, sincronización, persistencia y descarga anticipada
│   │   ├── pages/           Una por pantalla (Bandeja, Tareas, Indicadores, Configuración…)
│   │   └── components/      Formularios, hojas, visor de fotos, panel de sistema, novedades…
│   └── public/              Íconos y manifest.webmanifest
├── deploy/                  Scripts de instalación, dominio, actualización, respaldo y versión
│   ├── caddy/Dockerfile     Caddy con módulos de DNS (Cloudflare y acme-dns)
│   └── windows/             bitacora-red.ps1 (reenvío de puertos de Windows a WSL)
├── docs/manual/             Este manual
├── .github/workflows/       version.yml: numera cada versión en GitHub
├── docker-compose.yml       Los 5 servicios
├── Dockerfile               Imagen de la app (compila frontend y backend)
├── Caddyfile                HTTPS por IP; importa caddy.d/ (dominio)
└── .env.example             Plantilla de variables
```

Fuera de git quedan `.env` (secretos), `data/` (base y archivos), `caddy.d/*` (configuración del dominio, generada) y `bitacora-ca.crt`.

## Cómo viaja una petición

1. El navegador abre `https://bitacora.tintoreriatacuba.com.mx`. Caddy termina el TLS y reenvía a `app:3000` por la red interna de Docker.
2. Si la ruta no empieza con `/api`, la app responde con la PWA compilada (`/app/web`). Los archivos con *hash* en `assets/` se sirven con caché de un año. `index.html`, `sw.js` y el manifiesto se revalidan siempre.
3. Las rutas `/api/*`:
   - **Formato de escrituras:** sólo aceptan JSON. Es una protección contra CSRF junto con la cookie `SameSite=Lax`. La excepción es el dictado, que sube audio.
   - **Sesión:** se identifica con la cookie `sid` (httpOnly). En la base sólo se guarda el hash del token.
   - **Área:** se elige con la cabecera `X-Area-Id`. El servidor valida que el usuario la tenga asignada (`scope.ts`).
   - **Validación:** cada entrada se valida con Zod. Los errores se contestan como `{ "error": "mensaje en español" }` con el código HTTP correspondiente.
4. Si algo cambia, por ejemplo al aprobar un reporte, el servidor emite un evento por **SSE** (`/api/notifications/stream`) con el tema afectado (`reports`, `incidents`, `tasks`…). El navegador vuelve a pedir sólo esos datos con la API normal. Los datos nunca viajan por el canal en vivo.

## Flujo de un reporte de WhatsApp

```
Mensaje en el grupo ─► Evolution ─► POST /api/webhook/evolution?token=…
   ─► parse.ts (texto, archivo, remitente, cita)
   ─► ingest.ts: ¿grupo monitoreado y con área? ─► guarda archivo en data/media/AAAA-MM/
   ─► agrupa con el reporte abierto de la misma persona y grupo (ventana: 3 min por defecto)
   ─► duplicates.ts: misma foto (SHA-256) o texto parecido en 48 h
   ─► drafts.ts: tras 30 s de silencio, la IA propone incidencia y tareas (si hay llave)
   ─► aviso en vivo a los admins del área ─► Bandeja
Admin aprueba ─► incidencia con folio ─► tareas ─► aviso y push al responsable
Supervisor registra seguimiento ─► con todas las tareas realizadas, la incidencia queda "atendida"
```

## Procesos en segundo plano del servidor

| Proceso | Dónde | Frecuencia | Qué hace |
|---|---|---|---|
| Avisos de tareas atrasadas | `notifications.ts` → `startOverdueJob` | Cada 30 min, desde las 8:00 | Un aviso al día por responsable y un resumen al admin (con `dedupe_key`) |
| Avisos de actualización | `updates.ts` → `startUpdateWatch` | Cada 60 s | Lee `data/actualizacion/estado.json` y avisa a los súper admins de versiones nuevas y resultados |
| Propuestas de IA pendientes | `ai/drafts.ts` → `resumeDrafts` | Al arrancar | Retoma las propuestas que quedaron en cola |
| Limpieza de rechazados | `routes/reports.ts` → `purgeRejectedReports` | Cada 6 h | Borra los reportes rechazados hace más de 30 días, con sus archivos |
| Limpieza de sincronización | `offlineSync.ts` → `pruneSyncOps` | A lo más una vez por hora | Borra los registros de idempotencia aplicados hace más de 90 días |

Fuera de la app, en el sistema operativo del servidor, hay dos tareas programadas:

| Tarea | Programación | Archivo |
|---|---|---|
| Respaldo diario | 2:30, como root | `/etc/cron.d/bitacora` → `deploy/respaldar.sh` |
| Actualizador | Cada minuto, como el dueño de la instalación | crontab del usuario → `deploy/actualizar.sh --cron` |

## Decisiones de diseño

- **SQLite en lugar de un servidor de base de datos.** Hay un solo servidor y pocas decenas de usuarios.
  - **Respaldo sencillo:** es un archivo; respaldar es copiar la carpeta `data/`.
  - **Folios sin choques:** al ser síncrono, dos aprobaciones simultáneas no pueden tomar el mismo folio.
  - **Sin instalación aparte:** no requiere un servicio de base de datos que mantener.
- **Áreas como *tenants*.** Toda consulta pasa por `scope.ts`. Las rutas no leen el área del cuerpo de la petición, sino del scope ya validado. Los identificadores que se interpolan en SQL son enteros que salen de la base.
- **La IA propone, la persona decide.** La IA nunca aprueba, rechaza ni crea nada sola. Todo lo que devuelve se valida contra el catálogo del área.
- **Cancelar en lugar de borrar.** Una incidencia cancelada conserva su folio, para que el consecutivo no tenga huecos sin explicación.
- **Historial de todo.** La tabla `events` guarda quién aprobó, editó, asignó, atendió o canceló.
- **La app nunca toca Docker ni git.** Las actualizaciones las aplica un script del servidor que atiende solicitudes por archivo (ver documento 09).
- **Sin conexión sólo para el supervisor.** La bandeja, los indicadores y el asistente necesitan al servidor (ver documento 10).
