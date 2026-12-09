# 13. Referencia de la API

## Convenciones

- **Ruta base:** `/api`, por el mismo dominio de la app (`https://bitacora.tintoreriatacuba.com.mx/api/...`).
- **Sesión:** cookie `sid` (httpOnly, `SameSite=Lax`, `Secure` en producción). Se obtiene con `POST /api/auth/login`. No hay tokens de API: es una API interna de la app.
- **Área:** la cabecera `X-Area-Id: <id>` elige el área, o `X-Area-Id: all` para "Todas", que es de sólo consulta y sólo para admins con todas las áreas. Las rutas sin cabecera, como `/media/:id`, aceptan `?area=`.
- **Formato:**
  - las escrituras (`POST`, `PATCH`, `DELETE` con cuerpo) sólo aceptan `Content-Type: application/json`; la única excepción es el dictado (`audio/*`);
  - las respuestas son JSON.
- **Errores:** `{ "error": "mensaje en español", "field"?: "campo" }`.

  | Código | Significado |
  |---|---|
  | 400 | Datos inválidos |
  | 401 | Sin sesión |
  | 403 | Sin permiso o fuera del área |
  | 404 | No existe |
  | 409 | Conflicto de estado, por ejemplo una tarea ya realizada o en revisión |
  | 413 | Demasiado grande |
  | 415 | No es JSON |
  | 429 | Demasiados intentos |
  | 503 | Servicio no disponible |
- **Permisos** en las tablas:
  - **Público:** sin sesión.
  - **Sesión:** cualquier usuario.
  - **Admin:** administrador del área (`requireAreaAdmin`).
  - **Súper:** súper administrador.
  - **Área:** exige un área concreta, no "Todas".

## Sistema y sesión

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| GET | `/health` | Público | `{ "ok": true }`. Lo usan el healthcheck de Docker, la detección de red de la app y monitoreos |
| POST | `/auth/login` | Público | `{ username, password }`. Crea la sesión. 8 intentos fallidos en 10 min bloquean temporalmente |
| POST | `/auth/logout` | Sesión | Cierra la sesión |
| GET | `/auth/me` | Sesión | Usuario, rol, súper admin, áreas y si puede ver "Todas" |
| POST | `/auth/password` | Sesión | `{ current, next }`. Cambia la contraseña |
| GET | `/release` | Sesión | Versión instalada y sus notas |
| GET | `/system` | Súper | Estado del actualizador, versión, versiones disponibles e historial, última actualización |
| POST | `/system/update` | Súper | Pide aplicar la actualización (202) |
| POST | `/system/check` | Súper | Pide revisar GitHub (202) |

## WhatsApp

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| POST | `/webhook/evolution?token=…` | Secreto en la URL | Eventos de Evolution (mensajes, QR, conexión). Cuerpo de hasta 200 MB |
| GET | `/whatsapp/status` | Súper | Estado de la conexión |
| POST | `/whatsapp/connect` | Súper | Crea o configura la instancia y devuelve el QR |
| POST | `/whatsapp/logout` | Súper | Desenlaza el teléfono |
| POST | `/whatsapp/groups/sync` | Súper | Trae los grupos donde está el número |
| GET | `/whatsapp/groups` | Súper | Grupos con su área y si están monitoreados |
| PATCH | `/whatsapp/groups/:id` | Súper | Área, nombre y monitoreo de un grupo |
| POST | `/whatsapp/groups/:id/merge` | Súper | Une un grupo del Excel con el real |
| DELETE | `/whatsapp/groups/:id` | Súper | Quita un grupo de la app (no sale del grupo en WhatsApp) |
| GET | `/media/:id` | Sesión, con alcance | Archivo de un mensaje (foto, video, audio, documento) |

## Bandeja y apelaciones

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| GET | `/reports` | Admin | Reportes pendientes (o rechazados con `?status=rejected`), con propuesta de IA y posibles duplicados |
| GET | `/reports/count` | Admin | Cuántos hay por revisar |
| POST | `/reports/:id/approve` | Admin, área | Crea la incidencia y sus tareas |
| POST | `/reports/:id/reject` | Admin, área | Rechaza con motivo |
| POST | `/reports/reject-many` | Admin, área | Rechaza varios |
| POST | `/reports/:id/restore` | Admin, área | Deshace un rechazo |
| POST | `/reports/:id/merge` | Admin, área | Une a una incidencia existente |
| POST | `/reports/:id/split` | Admin, área | Separa mensajes en otro reporte |
| POST | `/reports/join` | Admin, área | Junta varios reportes en uno |
| POST | `/reports/:id/regenerate` | Admin, área | Pide otra propuesta a la IA |
| GET | `/requests` | Admin | Apelaciones y correcciones (pendientes o resueltas) |
| GET | `/requests/count` | Admin | Cuántas hay pendientes |
| POST | `/requests/:id/resolve` | Admin | `{ decision: "accept"|"reject", note, assigneeId?, actionTypeId?, topic?, dueDate? }` |

## Incidencias y tareas

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| GET | `/incidents` | Sesión | Lista: `?search=&status=&priority=&clientId=&departmentId=&categoryId=&chatId=&from=&to=&page=&pageSize=`. El supervisor sólo ve las suyas |
| GET | `/incidents/:id` | Sesión | Detalle: tareas, reportes con mensajes, historial |
| POST | `/incidents` | Admin, área | Alta manual |
| PATCH | `/incidents/:id` | Admin, área | Editar |
| POST | `/incidents/:id/cancel` | Admin, área | Cancelar con motivo |
| POST | `/incidents/:id/reactivate` | Admin, área | Reactivar |
| POST | `/incidents/:id/tasks` | Admin, área | Agregar una tarea |
| GET | `/tasks` | Sesión | `?status=pendiente|atrasada|en_revision|realizada&assigneeId=`. El supervisor sólo ve las suyas |
| GET | `/tasks/summary` | Sesión | Pendientes, en revisión y atrasadas |
| POST | `/tasks/:id/complete` | Responsable o admin, área | `{ subjectNames: string[], doneDate: "AAAA-MM-DD", notes }` |
| POST | `/tasks/:id/appeal` | Supervisor asignado, área | `{ reason }` |
| POST | `/tasks/:id/correct` | Supervisor asignado, área | `{ field: "action_type"|"topic"|"assignee"|"due_date", reason }` |
| POST | `/tasks/:id/reopen` | Admin, área | Reabrir una realizada |
| PATCH | `/tasks/:id` | Admin, área | `{ actionTypeId, topic, assigneeId, dueDate }` |
| DELETE | `/tasks/:id` | Admin, área | Eliminar |
| POST | `/sync` | Sesión | Lote de lo capturado sin conexión (documento 10). Respuesta: `{ results: [{ id, status: "applied"|"conflict"|"invalid"|"other-user"|"retry", message? }] }` |

## Catálogos, personas atendidas e indicadores

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| GET | `/catalogs` | Sesión | Catálogos del área, responsables, clientes y si hay IA |
| GET, PATCH | `/catalogs/settings` | Admin, área | Ajustes del área (`groupingMinutes`, `taskDueDays`, `duplicateHours`) |
| POST | `/catalogs/:kind` | Admin, área | `kind`: `categories`, `action-types` o `departments` (alta) |
| PATCH, DELETE | `/catalogs/:kind/:id` | Admin, área | Editar, desactivar, borrar (sólo si no está en uso) |
| POST | `/catalogs/:kind/:id/merge` | Admin, área | Unir duplicados |
| POST | `/catalogs/clients` | Admin | Alta de cliente |
| PATCH, DELETE | `/catalogs/clients/:id` | Súper | Editar o borrar un cliente |
| POST | `/catalogs/clients/:id/merge` | Súper | Unir clientes duplicados |
| GET | `/subjects` | Sesión, área | Personas atendidas activas (`?all=1`, sólo admin: todas, con usos) |
| PATCH | `/subjects/:id` | Admin, área | Renombrar u ocultar |
| POST | `/subjects/:id/merge` | Admin, área | Unir con otra |
| GET | `/stats` | Sesión | Indicadores: `?from=&to=` (por defecto, los últimos 30 días) y `?prevFrom=&prevTo=` para comparar. El supervisor sólo ve lo suyo |

## Usuarios, áreas, avisos y asistente

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| GET, POST | `/users` | Súper | Lista y alta de usuarios |
| PATCH, DELETE | `/users/:id` | Súper | Editar o quitar el acceso. Borrar sólo si no tiene historial |
| GET, POST | `/areas` | Súper | Lista y alta de áreas (con `copyFromAreaId`) |
| PATCH | `/areas/:id` | Súper | Editar o desactivar |
| GET | `/notifications` | Sesión | Avisos y no leídos |
| POST | `/notifications/read` | Sesión | Marcar como leídos |
| GET | `/notifications/stream` | Sesión | Canal en vivo (SSE). Eventos por tema: `reports`, `incidents`, `tasks`, `requests`, `notifications`, `catalogs`, `whatsapp`, `areas` |
| GET | `/notifications/push/key` | Sesión | Llave pública VAPID |
| POST | `/notifications/push/subscribe`, `/unsubscribe` | Sesión | Suscripción push del dispositivo |
| POST | `/notifications/push/test` | Sesión | Envía un push de prueba |
| GET | `/assistant/conversations` | Sesión | Conversaciones del usuario |
| GET, DELETE | `/assistant/conversations/:id` | Sesión (dueño) | Ver o borrar una conversación |
| POST | `/assistant/messages` | Sesión | Pregunta; responde por SSE (texto, gráficas, sugerencia) |
| POST | `/assistant/transcribe` | Sesión | Audio (`audio/*`, hasta 25 MB). Devuelve `{ text }` |
| (demo) | `/demo/*` | Sólo con `DEMO_MODE=true` | Simular reportes |

## Ejemplo con curl

```bash
B=https://bitacora.tintoreriatacuba.com.mx/api
curl -s -c /tmp/ck -H 'content-type: application/json' -d '{"username":"admin","password":"…"}' $B/auth/login
curl -s -b /tmp/ck -H 'X-Area-Id: 1' "$B/tasks/summary"
curl -s -b /tmp/ck -H 'X-Area-Id: 1' "$B/incidents?search=toalla"
```
