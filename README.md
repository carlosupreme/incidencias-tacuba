# Bitácora de incidencias

Reemplaza la bitácora en Excel de incidencias reportadas por WhatsApp. Un número de WhatsApp dedicado escucha los grupos, cada reporte llega a una bandeja donde el administrador lo aprueba o lo rechaza, y al aprobarlo se crea la incidencia con folio consecutivo y las tareas para supervisión.

**Manual técnico completo** (arquitectura, base de datos, Docker, Caddy, dominio, WhatsApp, IA, sin conexión, instalación, actualizaciones, operación, API y seguridad): carpeta [`docs/manual/`](docs/manual/). Hay un DOCX y un PDF por tema, y `Manual técnico completo.pdf` con todo junto. Las fuentes editables están en `docs/manual/fuentes/*.md`; después de editarlas se regenera con `cd docs/manual && npm install && npm run generar` (requiere LibreOffice).

## Cómo funciona

1. **Entrada.** Evolution API (self-hosted) mantiene la sesión de WhatsApp del número del sistema y manda cada mensaje de grupo al backend por webhook. Sólo se registran los grupos marcados como monitoreados.
2. **Reportes.** Lo que una persona manda de corrido al mismo grupo (fotos y luego el texto, o varias fotos con texto) se junta en un solo reporte. La ventana es de 3 minutos y se cambia en los ajustes del área.
3. **Bandeja.** El administrador ve cada reporte con sus fotos, videos y audios, y decide:
   - **Aprobar:** se crea la incidencia con el siguiente folio y, en el mismo paso, sus tareas.
   - **Rechazar:** no era una incidencia. Se puede recuperar durante 30 días; después se borra con sus archivos.
   - **Unir:** es el mismo reporte que ya llegó a otro grupo. Se agrega a la incidencia existente sin gastar otro folio.
   - **Separar:** eran dos incidencias en mensajes seguidos.
   - **Juntar:** lo contrario, varios reportes del mismo grupo que son una sola incidencia.
4. **Tareas.** Cada supervisora ve sólo las suyas y registra a quién atendió y en qué fecha, igual que las dos últimas columnas del Excel. Cuando todas las tareas de una incidencia están realizadas, la incidencia queda atendida.
   - **Personas atendidas:** a quién se capacitó o retroalimentó se escribe un nombre por ficha, con sugerencias de quienes ya se han atendido en el área. Así Indicadores y el asistente pueden decir a quién se le da seguimiento más seguido. Los equipos ("Personal de ruta") se cuentan aparte de las personas. En **Configuración, Catálogos, Personas atendidas** se corrigen nombres, se unen duplicados y se oculta lo que no es una persona. Lo capturado antes como texto libre se enlaza solo cuando se reconocen nombres; las frases se quedan como texto (`backend/src/subjects.ts`).
   - **Indicadores:** las supervisoras también los ven, con sólo sus tareas y las incidencias de ellas.
5. **Avisos.** Tarea nueva, tareas atrasadas (un aviso al día, a partir de las 8:00), reportes por revisar y WhatsApp desconectado. Aparecen en la campana y, si el dispositivo lo permite, como notificación push.

Sin IA configurada, el sistema todavía propone lo siguiente, y el administrador lo corrige antes de aprobar:

| Dato | De dónde sale |
|---|---|
| Descripción | Los textos del reporte, con las "letras bonitas" de WhatsApp convertidas a letras normales |
| Reportó | La firma del mensaje ("Atte Paulina"); si no hay, el nombre del WhatsApp sin emojis; si no, N/A |
| Cliente | Clientes del catálogo mencionados en el texto, con o sin "Hotel" |
| Posible duplicado | Misma foto (byte por byte) o texto muy parecido en las últimas 48 horas |

## Áreas

Un área funciona como un tenant, parecido a un global scope de Laravel: cada consulta pasa por `backend/src/scope.ts`, que valida contra la sesión a qué áreas tiene acceso el usuario.

| De toda la app | De cada área |
|---|---|
| Usuarios, conexión de WhatsApp, clientes | Categorías, acciones, departamentos, ajustes, grupos de WhatsApp, bandeja, incidencias, tareas, apelaciones, folios |

- Todo usuario tiene una o varias áreas. Con una entra directo; con varias elige al entrar y cambia desde el encabezado.
- **Supervisor:** ve sus tareas y las incidencias de esas tareas, dentro de sus áreas.
- **Administrador:** administra las áreas que tiene asignadas. Si las tiene todas de forma explícita, también ve "Todas las áreas", que es sólo de consulta.
- **Súper administrador** (`is_super_admin`): además administra personas, áreas, WhatsApp, clientes y a qué área pertenece cada grupo. Un grupo sin área no entra a ninguna bandeja.
- El folio corre por área y lleva su prefijo (`LAV-0301`, `TIN-0001`).

## Inteligencia artificial

Cuando un reporte deja de recibir mensajes, la IA llena la incidencia y recomienda sus tareas. El administrador aprueba o edita; la IA nunca crea, aprueba ni rechaza nada sola. Lo que devuelve se valida contra el catálogo del área.

```
backend/src/ai/
  ports.ts        IncidentGenerator, TaskGenerator, AssistantModel: lo único que conoce la app
  prompts.ts      Instrucciones y formatos de salida, iguales para cualquier proveedor
  drafts.ts       Cuándo y con qué datos se genera la propuesta
  assistant/      El chat y sus herramientas
  infra/          Proveedores
```

**Para agregar DeepSeek:** crear `ai/infra/deepseek.ts` con un `ChatCompletionsProvider` (su `baseURL`, llave, modelos, `structuredOutput` y `supportsImages`), agregar su `case` en `ai/infra/index.ts` y poner `AI_PROVIDER=deepseek`. Nada fuera de `infra/` cambia.

Los mensajes y hasta 4 fotos por reporte se envían al proveedor configurado. Los teléfonos no.

**Asistente:** chat para preguntar por incidencias, tareas, seguimiento y cuentas. Sus herramientas (`ai/assistant/tools.ts`) son de sólo lectura, el modelo nunca escribe SQL, y el alcance sale de la sesión: no puede consultar otra área ni las tareas de otra persona aunque se lo pidan.

**Gráficas y tablas:** cuando ayuda a entender la respuesta, el asistente muestra rankings, comparaciones entre periodos, tendencias, avance por responsable y tablas comparativas (`ai/assistant/visuals.ts`). El modelo sólo elige qué mostrar; las cifras las calcula el servidor con las mismas consultas de la app y dentro del alcance de quien pregunta. Quedan guardadas con la conversación, como foto de los datos de ese momento.

**Siguiente pregunta:** al terminar de responder, el asistente ofrece una consulta para profundizar; se acepta tocándola o respondiendo "sí". La elige viendo lo que acaba de mostrar, lo ya preguntado y las señales actuales de la operación, y el servidor valida que no repita, no proponga acciones y no use cifras ajenas a los datos (`ai/assistant/followUps.ts`).

**Dictado:** el micrófono del asistente graba, transcribe y deja el texto en la caja para revisarlo antes de enviar. El audio no se guarda; pasa sólo por el proveedor (`SpeechTranscriber` en `ai/ports.ts`). Grabar en vivo requiere HTTPS o `localhost`; entrando por `http://IP`, el botón abre la grabadora o el selector de archivos del dispositivo. Si un proveedor no transcribe audio, el micrófono no aparece.

## Apelaciones y correcciones

En cada tarea pendiente el supervisor puede:

- **Apelar:** "no es de mi supervisión". El administrador reasigna o rechaza con motivo. No se puede volver a apelar.
- **Corregir:** elige qué campo está mal (acción, qué debe hacer, responsable o fecha) y explica por qué. El administrador aplica la corrección o la rechaza.

Ambas llegan a la bandeja **Apelaciones** de los administradores del área. Mientras esperan, el plazo se pausa: la tarea no cuenta como atrasada y no se puede cerrar.

## Estructura

```
backend/    API en TypeScript 7 sobre Node 24 (Express 5, SQLite integrado en Node)
frontend/   PWA en React 19 + Vite 8, con el lenguaje visual de iOS (hojas de Vaul, avisos de Sonner, iconos de Lucide, animaciones del chat con Motion)
docker-compose.yml   app + Caddy (HTTPS local) + Evolution API + Postgres + Redis
```

La base de datos y los archivos viven en `data/` (`bitacora.db` y `media/`). Respaldar esa carpeta respalda todo.

## Instalación en el servidor (Ubuntu)

**Paso a paso en [`deploy/RUNBOOK.md`](deploy/RUNBOOK.md).** En corto, desde tu computadora:

```bash
./deploy/publicar.sh usuario@IP-DEL-SERVIDOR
```

Copia el proyecto por SSH a `/opt/bitacora` y corre `deploy/instalar.sh`, que instala Docker si falta, genera el `.env`, levanta los servicios con HTTPS local, crea el primer súper administrador y programa el respaldo diario (`deploy/respaldar.sh`, `deploy/restaurar.sh`). Se puede volver a correr para actualizar.

Lo que sigue es el detalle manual de lo mismo.

Requiere Docker con el plugin de Compose.

```bash
cp .env.example .env        # editar SERVER_IP, EVOLUTION_API_KEY y POSTGRES_PASSWORD
mkdir -p data && sudo chown 1000:1000 data
docker compose up -d --build
```

Crear el primer súper administrador, con todas las áreas (sin contraseña al final, genera una y la muestra):

```bash
docker compose exec app node dist/scripts/createAdmin.js admin "Nombre de la persona"
```

Cargar la bitácora de Excel. Se puede repetir: los folios que ya existen se saltan, así que sirve para traer lo capturado hasta el día del arranque.

```bash
cp "/ruta/Bitacora.xlsx" data/bitacora.xlsx
docker compose exec app node dist/scripts/importExcel.js /data/bitacora.xlsx LAV
```

El último dato es el prefijo del área donde se carga; la primera área se llama Lavandería (`LAV`) y se puede renombrar.

El importador crea a las supervisoras que aparecen como responsables y muestra una sola vez sus contraseñas temporales.

### Enlazar WhatsApp

1. Entrar como administrador a **Configuración, WhatsApp** y pulsar **Enlazar teléfono**.
2. Escanear el QR con el teléfono del sistema (WhatsApp, Dispositivos vinculados).
3. Pulsar **Buscar grupos**, asignar cada grupo a su área y activarlo. El número debe estar dentro de cada grupo.

Los grupos que vienen del Excel se enlazan solos con el grupo real si se llaman igual (sin contar "LavIns"); los demás se unen a mano en esa misma pantalla.

### HTTPS, instalación como app y notificaciones push

Los navegadores sólo permiten instalar la app y recibir push sobre HTTPS. Caddy genera un certificado para la IP del servidor firmado por su propia autoridad, y cada dispositivo debe confiar en ella una vez:

1. Desde el dispositivo, abrir `http://IP-DEL-SERVIDOR/certificado.crt` y descargarlo.
2. Instalarlo como autoridad de confianza:
   - **Android:** Ajustes, Seguridad, Cifrado y credenciales, Instalar un certificado, Certificado de CA.
   - **iPhone:** instalar el perfil descargado y luego activarlo en Ajustes, General, Información, Configuración de confianza de certificados.
   - **Windows:** doble clic, Instalar certificado, Entidades de certificación raíz de confianza.
3. Abrir `https://IP-DEL-SERVIDOR`, entrar y, en **Mi cuenta**, activar las notificaciones. En iPhone hay que agregar primero la app a la pantalla de inicio.

Sin este paso la bitácora funciona igual por HTTPS (con la advertencia del navegador), pero sin instalación ni push; los avisos siguen apareciendo en la campana. El push lo entregan los servicios de Google, Mozilla y Apple sin costo: el servidor necesita salida a internet y el dispositivo también.

## Demostración

Levanta la bitácora con datos de ejemplo y WhatsApp simulado, sin Evolution ni teléfono:

```bash
npm run install:all
npm run demo:seed -- "/ruta/Bitacora.xlsx"   # el Excel es opcional; borra y recrea data-demo/
npm run demo                                  # compila y sirve en http://localhost:3000
```

Usuarios, todos con contraseña `demo1234`: `admin` (súper admin, todas las áreas), `laura` y `sol` (supervisión en Lavandería), `admin.tin` (admin de Tintorería) y `marisol` (supervisión en Tintorería).

En la bandeja aparece el botón **Simular reporte**: hace llegar un reporte de ejemplo por el mismo camino que un mensaje real (agrupado, sugerencias, duplicados y avisos en vivo). Las fotos están en `demo/fotos/`.

Las categorías y prioridades de las incidencias importadas se asignan en la demo con reglas de palabras clave, sólo para que los indicadores tengan qué mostrar. `DEMO_MODE` no debe usarse con la base de operación.

## Desarrollo

```bash
npm run install:all
cp .env.example .env                      # descomentar el bloque "Sólo para desarrollo"
npm --prefix backend run create:admin -- admin "Admin" una-contraseña
npm run dev:back                          # API en http://localhost:3000
npm run dev:front                         # app en http://localhost:5173
npm test                                  # pruebas del backend
```

Las pruebas simulan el webhook de Evolution y recorren el flujo completo con una base en memoria: agrupado de mensajes, aprobación, folios, duplicados, tareas, permisos e indicadores.

## Decisiones

- **SQLite en lugar de un servidor de base de datos.** Un solo servidor local y pocas personas usándolo. Es un archivo, el respaldo es copiar una carpeta, y al ser síncrono garantiza que dos aprobaciones simultáneas no obtengan el mismo folio.
- **Cancelar en lugar de borrar.** Una incidencia aprobada por error se cancela: conserva su folio y sale de indicadores y bandejas. Así el consecutivo no tiene huecos sin explicación.
- **Historial.** Cada incidencia guarda quién la aprobó, editó, asignó y atendió.
- **El webhook lleva un secreto en la URL.** Se genera solo la primera vez y se guarda en la base.
- **Sin conexión, sólo para lo del supervisor.** Hay zonas de la planta sin Wi-Fi. El teléfono del supervisor guarda sus tareas, el detalle de esas incidencias y sus fotos. Lo que captura sin red (seguimiento, apelación, corrección) se envía solo cuando vuelve la conexión. La bandeja, los indicadores y el asistente siguen necesitando al servidor. Detalles en [Sin conexión](#sin-conexión).

## Sin conexión

**Requisito:** entrar por `https://` (el dominio). Por `http://IP` el navegador no permite el service worker: la app no abre sin red, aunque lo capturado con la app ya abierta sí espera en la cola. En iPhone, además, hay que **agregar la app a la pantalla de inicio**: Safari borra los datos de los sitios no instalados que no se usan en 7 días.

Cómo funciona:

- **La app abre sin red.** El service worker (`frontend/src/sw.ts`, compilado con vite-plugin-pwa) guarda el HTML, JS, CSS e íconos al instalarse, y las fotos de los reportes que ya se vieron.
- **Los datos.**
  - **Qué se guarda:** TanStack Query guarda en IndexedDB la sesión, los catálogos, las tareas y el detalle de las incidencias (`frontend/src/offline/persist.ts`), hasta 7 días.
  - **Descarga anticipada:** con red, el teléfono del supervisor descarga de antemano el detalle y hasta 6 fotos de sus incidencias pendientes (`offline/prefetch.ts`). Lo hace cuando el navegador está desocupado, y sin fotos en modo de ahorro de datos.
- **La cola.**
  - **Primero al teléfono:** lo que captura el supervisor se guarda en IndexedDB y luego se intenta enviar (`offline/outbox.ts`). Cada registro lleva un id generado en el teléfono.
  - **Sin duplicados:** el servidor (`POST /api/sync`, tabla `sync_ops`) lo aplica una sola vez aunque llegue repetido.
  - **Con red,** un error se contesta como siempre.
  - **Sin red,** la tarjeta muestra "Realizada · por enviar".
- **Cuándo se envía.**
  - **Por eventos:** no hay un ciclo corriendo. Se envía al capturar, al volver la red, al regresar a la app y, en Android/Chrome, aunque la app esté cerrada (Background Sync).
  - **Detectar la red:** se decide con el resultado real de las peticiones, no con `navigator.onLine`. Sólo mientras no hay red, y con la app a la vista, se pregunta a `/api/health` cada 5 s → 1 min. En iPhone se envía al abrir la app con red.
- **Conflictos.** Si mientras no había red la tarea cambió (la reasignaron, la cancelaron, ya estaba realizada…), lo capturado no se aplica, pero tampoco se pierde:
  - queda en el historial de la incidencia;
  - se avisa al administrador del área y al supervisor.
- **Al cerrar sesión** se borra la copia de tareas, incidencias y fotos. Lo que no se ha enviado se queda a nombre de esa persona y se envía cuando vuelva a entrar; nunca con otra cuenta.
