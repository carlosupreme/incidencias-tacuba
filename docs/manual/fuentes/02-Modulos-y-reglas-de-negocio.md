# 02. Módulos y reglas de negocio

## Roles y áreas

| Rol | Qué puede hacer |
|---|---|
| **Supervisor** | Ve sus tareas y las incidencias donde tiene tareas, dentro de sus áreas. Registra seguimiento, apela, pide correcciones, ve sus indicadores y usa el asistente con su mismo alcance |
| **Administrador** | Administra las áreas que tiene asignadas: bandeja, incidencias, tareas, apelaciones, catálogos del área, ajustes del área e indicadores. Si tiene todas las áreas asignadas de forma explícita, ve además "Todas las áreas", que es sólo de consulta |
| **Súper administrador** (`users.is_super_admin = 1`) | Lo de un administrador, más personas, áreas, conexión de WhatsApp, clientes, grupos y actualizaciones del sistema (Configuración → Sistema) |

Reglas de las áreas (`backend/src/scope.ts`):

- **Pertenencia:** todo usuario tiene una o varias áreas (`user_areas`). Con una, entra directo; con varias, elige al entrar y cambia desde el encabezado. La elección se recuerda en el navegador (`localStorage`, `bitacora:area:<usuario>`).
- **Cabecera de área:** cada petición lleva `X-Area-Id`. Si el usuario no tiene esa área, se contesta 403. Las escrituras exigen un área concreta: no se puede escribir en "Todas".
- **Datos globales o por área:**
  - **Globales:** usuarios, conexión de WhatsApp y clientes.
  - **Por área:** categorías, acciones, departamentos, ajustes, grupos de WhatsApp, reportes, incidencias, tareas, apelaciones, personas atendidas y folios.
- **Folios:** corren por área y llevan su prefijo (`LAV-0301`, `TIN-0001`). El prefijo (`areas.code`) no se puede cambiar cuando ya hay folios emitidos.
- **Un área no se desactiva** si dejaría a alguien sin ninguna área.

## Bandeja de reportes (admin)

Pantalla **Bandeja** (`/bandeja`). Cada reporte muestra el grupo, quién lo mandó, la hora, las fotos, videos y audios, y la propuesta de la IA si la hay.

| Acción | Efecto | Ruta |
|---|---|---|
| **Aprobar** | Crea la incidencia con el siguiente folio del área y, en el mismo paso, sus tareas | `POST /reports/:id/approve` |
| **Rechazar** | No era una incidencia. Queda recuperable 30 días; después se borra con sus archivos | `POST /reports/:id/reject`, `/reject-many` |
| **Recuperar** | Deshace un rechazo | `POST /reports/:id/restore` |
| **Unir** | Es el mismo caso que ya llegó (por otro grupo o antes). Se agrega a la incidencia existente sin gastar folio | `POST /reports/:id/merge` |
| **Separar** | Eran dos incidencias que quedaron juntas porque se mandaron seguidas | `POST /reports/:id/split` |
| **Juntar** | Varios reportes del mismo grupo son una sola incidencia | `POST /reports/join` |
| **Regenerar** | Pide de nuevo la propuesta a la IA | `POST /reports/:id/regenerate` |

Lo que el sistema propone sin IA, y el admin corrige antes de aprobar:

| Dato | Origen |
|---|---|
| Descripción | Los textos del reporte, con las "letras bonitas" de WhatsApp convertidas a letras normales |
| Reportó | La firma del mensaje ("Atte Paulina"); si no hay, el nombre de WhatsApp sin emojis; si no, `N/A` |
| Cliente | Clientes del catálogo mencionados en el texto, con o sin "Hotel" |
| Posible duplicado | La misma foto (SHA-256 idéntico) o un texto parecido (similitud ≥ 0.6) dentro de ±48 horas (ajustable por área) |

## Incidencias

- **Campos:**
  - descripción, fecha y hora del reporte, si se reportó en el grupo correcto, quién reportó y notas;
  - categoría, prioridad (alta, media o baja) y origen (`whatsapp`, `manual` o `excel`);
  - clientes, departamentos y grupos.
- **Estados** (`incidents.status`):
  - `abierta`: tiene tareas pendientes, o todavía no tiene tareas.
  - `atendida`: todas sus tareas están realizadas. Se calcula solo (`recomputeStatus`).
  - `cancelada`: se canceló con motivo. Conserva el folio, sale de bandejas e indicadores y se puede reactivar.
- **Alta manual:** `/incidencias/nueva` (admin), para lo que no llegó por WhatsApp.
- **Historial:** cada cambio queda en `events`, con usuario y fecha. Se ve en el detalle de la incidencia.
- **Búsqueda:** la columna `incidents.search` guarda el texto sin acentos ni letras decorativas, para buscar sin importar cómo se escribió.

## Tareas y seguimiento

- **Campos:** acción (catálogo del área), qué debe hacer (`topic`), responsable, fecha límite y estado.
- **Fecha límite:** por defecto, 2 días después de aprobar (`taskDueDays`, ajustable por área).
- **Estados:**
  - `pendiente`;
  - `en_revision`: tiene una apelación o corrección abierta. El plazo se pausa y la tarea no cuenta como atrasada;
  - `realizada`.
- **Registrar seguimiento** (supervisor responsable, o admin):
  - a quién se atendió: nombres de **personas atendidas**, uno por ficha, hasta 20;
  - fecha en que se realizó, que no puede ser futura;
  - notas opcionales.

  Avisa a los admins del área (`task-done`).
- **Acciones del admin:** reabrir (`POST /tasks/:id/reopen`), editar o reasignar (`PATCH /tasks/:id`) y eliminar. Cada acción queda en el historial.
- **Atrasada:** `status = 'pendiente'` y `due_date < hoy`.

## Apelaciones y correcciones

Las hace el supervisor asignado, sobre una tarea pendiente (`backend/src/taskRequests.ts`):

- **Apelar:** "no es de mi supervisión", con motivo. Sólo se puede apelar una vez por tarea.
- **Corregir:** elige qué campo está mal (acción, qué debe hacer, responsable o fecha límite) y explica por qué. Si el admin ya rechazó la corrección de ese campo, no se puede volver a pedir.

Ambas pasan la tarea a `en_revision` y llegan a **Apelaciones** (`/apelaciones`) de los admins del área. El admin:

- **Acepta:** reasigna o aplica la corrección.
- **Rechaza:** con un motivo obligatorio, que ve el supervisor.

Al resolver, la fecha límite se recorre los días que estuvo en pausa, salvo que el admin elija otra. El supervisor recibe el aviso `task-request-resolved`.

## Personas atendidas

Catálogo por área de las personas o equipos que reciben capacitación o retroalimentación (`action_subjects`, ligado a tareas por `task_subjects`). Sirve para medir **a quién se le da seguimiento más seguido**.

- **Captura:** al registrar el seguimiento, el campo sugiere nombres conforme se escribe. Un nombre nuevo se agrega solo.
- **Nombres equivalentes:** se comparan sin acentos, mayúsculas ni espacios de más (`name_key`). "Yanet" y "yanet " son la misma persona.
- **Equipos:** nombres como "Personal de ruta" o "Equipo de empaque" se cuentan aparte de las personas (`isGroupName`).
- **Configuración → Catálogos → Personas atendidas:** corregir nombres, unir duplicados (`merged_into`) y ocultar lo que no es una persona (`active = 0`).
- **Lo capturado antes como texto libre** se enlazó solo cuando se reconocieron nombres (migración 6, `backfillSubjects`). Las frases quedaron como texto en `tasks.subjects`.

## Indicadores

Pantalla **Indicadores** (`/indicadores`). La ven admins y supervisores; un supervisor sólo ve sus tareas y las incidencias de ellas. Las consultas están en `backend/src/analytics.ts`.

- **Comparativo:** incidencias de este periodo contra el anterior.
- **Tendencia:** los últimos seis meses, con incidencias reportadas y tareas realizadas.
- **En resumen:** totales, atendidas, atrasadas y en apelación.
- **Avance:** seguimiento por responsable (o "Tu avance" para el supervisor).
- **A quién se le dio más seguimiento:** ranking de personas atendidas.
- **Desgloses:** áreas, clientes, qué está pasando (categorías), dónde ocurre (departamentos), grupos de WhatsApp, acciones asignadas, quién reporta más y calidad del reporte (si se reportó en el grupo correcto).

## Avisos y notificaciones

Cada aviso se guarda en `notifications`, aparece en la campana y se envía como **push** a los dispositivos suscritos. `dedupe_key` evita repetir el mismo aviso.

| Tipo (`kind`) | Para quién | Cuándo |
|---|---|---|
| `task-assigned` | Responsable | Se le asigna o reasigna una tarea |
| `overdue` | Responsable | Una vez al día, desde las 8:00, si tiene tareas atrasadas |
| `overdue-summary` | Admins del área | Resumen diario de atrasadas por persona |
| `task-done` | Admins del área | Un supervisor registró un seguimiento |
| `task-appeal`, `task-correction` | Admins del área | Llegó una apelación o corrección |
| `task-request-resolved` | Supervisor | Se resolvió su apelación o corrección |
| `task-reopened` | Responsable | El admin reabrió una tarea |
| `pending-reports` | Admins del área | Llegó un reporte nuevo a la bandeja (a lo más un aviso cada 10 min por área) |
| `whatsapp-down` | Súper admins | Se desconectó el WhatsApp del sistema (a lo más uno por hora) |
| `sync-conflict` | Admins del área y supervisor | Algo capturado sin conexión no se pudo aplicar (documento 10) |
| `update-available`, `update-done` | Súper admins | Hay una versión nueva, o terminó una actualización (documento 09) |
| `test` | Quien lo pide | Prueba de push desde Mi cuenta |

**Push:**

- **Requisitos:** necesita HTTPS y que la persona lo active en **Mi cuenta**. En iPhone, además, la app debe estar agregada a la pantalla de inicio.
- **Llaves VAPID:** se generan solas la primera vez y se guardan en `settings`.
- **Entrega:** los servicios de Google, Apple o Mozilla entregan el push sin costo. El servidor necesita salida a internet.

## Configuración (admin)

| Pestaña | Quién | Contenido |
|---|---|---|
| Catálogos | Admin | Categorías, acciones, departamentos, clientes (súper admin) y personas atendidas. Alta, edición, desactivar, unir duplicados. Lo que está en uso no se borra: se desactiva o se une |
| Ajustes del área | Admin | Minutos para agrupar mensajes (3), días de plazo de una tarea (2) y horas para buscar duplicados (48) |
| Áreas | Súper admin | Crear áreas (con opción de copiar catálogos de otra), renombrar, cambiar prefijo (sin folios emitidos), desactivar |
| Personas | Súper admin | Usuarios: nombre, usuario, contraseña, rol, puesto, áreas, súper admin. Un usuario con tareas no se borra: se le quita el acceso (`active = 0`) y su historial se conserva. No se puede eliminar el último súper admin |
| WhatsApp y grupos | Súper admin | Enlazar el teléfono (QR), estado de la conexión, buscar grupos, asignar cada grupo a su área y activarlo, unir grupos del Excel con el real |
| Sistema | Súper admin | Versión instalada, versiones disponibles con sus novedades, historial y botón **Actualizar ahora** (documento 09) |

## Mi cuenta

- Cambiar contraseña.
- Activar o desactivar notificaciones en ese dispositivo, con un push de prueba.
- Versión instalada del sistema.
- Cerrar sesión. Si hay registros capturados sin conexión pendientes, avisa antes; no se pierden.

## Asistente de IA

Chat para preguntar por incidencias, tareas, seguimiento e indicadores, con gráficas y tablas. Tiene dictado por voz. Sólo existe si hay llave de IA. Detalle en el documento 05.

## Modo demostración

`DEMO_MODE=true` (sólo en `data-demo/`, nunca en la base de operación):

- simula WhatsApp sin Evolution ni teléfono;
- agrega un botón **Simular reporte** en la bandeja.

Usuarios de la demo, todos con contraseña `demo1234`:

- `admin`: súper admin.
- `laura` y `sol`: supervisión en Lavandería.
- `admin.tin`: admin de Tintorería.
- `marisol`: supervisión en Tintorería.
