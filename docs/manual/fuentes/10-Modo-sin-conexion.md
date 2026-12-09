# 10. Modo sin conexión

Hay zonas de la planta sin Wi-Fi. El supervisor puede abrir la app, consultar sus tareas y las incidencias de ellas con sus fotos, y **registrar seguimientos, apelaciones y correcciones sin red**. Lo capturado se envía solo cuando vuelve la conexión.

**Alcance:** sólo lo del supervisor. La bandeja, los indicadores, el asistente, la configuración y las acciones del admin necesitan al servidor.

## Requisitos

- **Entrar por `https://bitacora.tintoreriatacuba.com.mx`.**
  - **Por `http://IP`:** el navegador no permite el *service worker*, y la app no abre sin red. Lo capturado con la app ya abierta sí espera en la cola.
  - **Por `https://IP:8443`:** funciona si el dispositivo confía en la autoridad local, pero conviene el dominio.
- **iPhone:** **agregar la app a la pantalla de inicio**. Safari borra los datos de los sitios no instalados que no se usan en 7 días.
- **Antes de ir a la zona sin señal,** abrir la app con red para que descargue lo más reciente. Lo hace sola en segundo plano.

## Piezas

| Pieza | Archivo | Qué hace |
|---|---|---|
| Service worker | `frontend/src/sw.ts` (compilado a `/sw.js` por vite-plugin-pwa, estrategia *injectManifest*) | Guarda la app al instalarse (*precache* de HTML, JS, CSS, íconos y fuentes latinas, ~1.1 MB). Cualquier ruta abre el `index.html` guardado. Guarda fotos en el caché `fotos` (*CacheFirst*, 300 fotos, 30 días). Envía la cola con Background Sync y muestra los push |
| Caché de datos | `frontend/src/offline/persist.ts` | TanStack Query guarda en IndexedDB (`bitacora-consultas`) la sesión, los catálogos, las tareas y el detalle de las incidencias, hasta 7 días. Escribe a lo más una vez por segundo |
| Descarga anticipada | `frontend/src/offline/prefetch.ts` | Con red, y sólo en el teléfono de un supervisor, descarga una por una y cuando el navegador está desocupado: listas de tareas, personas atendidas, el detalle de hasta 40 incidencias pendientes y hasta 6 fotos de cada una. Sin fotos en modo de ahorro de datos. Sólo lo que no tiene o tiene más de 30 minutos |
| Estado de la red | `frontend/src/offline/network.ts` | Decide con el resultado real de las peticiones, no con `navigator.onLine`. Sin red, y con la app a la vista, pregunta a `/api/health` cada 5 s, 10 s, 20 s, 40 s y luego cada minuto. Con red no sondea. Pausa y retoma las consultas de TanStack Query (`onlineManager`) |
| Cola de envíos | `frontend/src/offline/outbox.ts` | IndexedDB `bitacora-cola`. Cada registro lleva un id generado en el teléfono, usuario, área, tarea, datos y hora de captura. La comparten la página y el service worker |
| Motor de envío | `frontend/src/offline/sync.ts` | Envía por eventos: al capturar, al volver la red, al regresar a la app y por Background Sync. Si el servidor falla (no la red), reintenta a los 5 s, 15 s, 30 s, 1, 2 y 5 min, sólo con la app a la vista |
| Interfaz | `frontend/src/components/Offline.tsx` | Barra "Sin conexión" y "N registros por enviar", botón **Enviar ahora**, sello "Realizada · por enviar" en la tarjeta, registros fallidos con **Descartar** |
| Servidor | `backend/src/offlineSync.ts`, `routes/sync.ts`, tabla `sync_ops` | Aplica cada registro una sola vez y resuelve conflictos |

## Cómo se captura

1. El supervisor pulsa **Registrar seguimiento**, **Apelar** o **Corregir**.
2. Lo capturado se guarda **primero en el teléfono** (IndexedDB) y luego se intenta enviar.
3. **Con red,** se envía de inmediato y se comporta igual que siempre: si el servidor no lo acepta, el error aparece en el formulario.
4. **Si no hay red o el servidor tarda más de 6 s,** se queda en la cola. Aparece el aviso "Guardado en el teléfono. Se enviará solo cuando haya conexión" y la tarjeta muestra el sello correspondiente.

Lo que captura el admin no pasa por la cola: va directo al servidor.

## Cómo se envía (sin afectar el rendimiento)

- **Sin sondeo constante:** no hay un ciclo corriendo todo el tiempo. Sin nada en la cola, el motor no hace nada.
- **Un envío a la vez** en todo el navegador (pestañas y service worker), con *Web Locks*. Si coinciden dos, el segundo espera y encuentra la cola vacía.
- **Lotes:** hasta 25 registros por petición (`POST /api/sync`, máximo 50 por lote en el servidor).
- **Background Sync:** en Android con Chrome, el sistema despierta al service worker cuando vuelve la red, **aunque la app esté cerrada**, y envía. Si la app no está a la vista, muestra la notificación "Se envió lo que capturaste sin conexión". iPhone y Firefox no tienen esta función: envían al abrir la app con red.
- **Sin trabas en pantalla:** IndexedDB es asíncrono, así que leer y escribir no traba la pantalla.

## Qué hace el servidor (`POST /api/sync`)

Cada registro trae `id`, `userId`, `areaId`, `kind` (`complete`, `appeal` o `correct`), `taskId`, `incidentId`, `recordedAt`, `offline` y `payload`.

1. **Otra cuenta:** si `userId` no es el de la sesión, contesta `other-user`. El registro espera en el teléfono hasta que esa persona vuelva a entrar; nunca se envía con otra cuenta.
2. **Ya visto:** si el `id` ya está en `sync_ops`, contesta lo mismo que la primera vez (**idempotencia**). Así, si la respuesta se perdió y el teléfono lo reenvía, no se duplica.
3. **Validación:** valida los datos con las mismas reglas que la captura normal.
4. **Aplicación:** aplica la acción en una transacción anidada (SAVEPOINT) y la registra en `sync_ops` como `applied`.
   - **Historial:** lleva la nota "capturado sin conexión el 5 dic, 10:12".
   - **Reloj del teléfono:** si `recordedAt` está más de 10 minutos en el futuro o tiene más de 60 días, se ignora la hora. Una fecha de realización "futura" por un reloj adelantado se ajusta a hoy.
5. **Si no procede porque la tarea cambió mientras no había red**, es un **conflicto**. Puede ser que:
   - la reasignaron;
   - la cancelaron;
   - ya estaba realizada;
   - estaba en revisión;
   - la borraron;
   - el usuario perdió el área.

   Entonces:
   - se deshace sólo esa acción, sin cambiar lo que decidió el admin;
   - lo capturado (nombres, fecha, notas o motivo) queda en el **historial de la incidencia** como "… capturado sin conexión el … que no se aplicó: <motivo>";
   - se avisa a los **admins del área** y al **supervisor** (`sync-conflict`);
   - se guarda en `sync_ops` como `conflict`.

   El admin decide qué hacer. Por ejemplo, registrar él mismo el seguimiento con esos datos.
6. **Con red** (`offline: false`), un error se contesta como `invalid` con el mensaje, igual que la captura normal, y no se guarda.
7. **Error inesperado:** contesta `retry` y el teléfono reintenta.

Los registros `applied` se borran de `sync_ops` a los 90 días. Los conflictos se conservan.

## Sesión, cierre de sesión y privacidad

- La sesión dura 30 días. Un error de red **no** cierra la sesión; sólo un 401 real.
- Si la sesión venció mientras había registros en la cola, se pide entrar otra vez y luego se envían.
- **Al cerrar sesión:**
  - se borran del teléfono la copia de tareas e incidencias y el caché de fotos;
  - los registros sin enviar **no se borran**: quedan a nombre de esa persona y se envían cuando vuelva a entrar;
  - **Mi cuenta** avisa antes de cerrar si hay pendientes.
- El navegador puede borrar datos si le falta espacio. Por eso, al quedar algo en la cola, la app pide almacenamiento persistente (`navigator.storage.persist()`).

## Actualizaciones de la app y el modo sin conexión

- **Instalación de la versión nueva:** al publicar una versión, el service worker nuevo se instala en segundo plano la siguiente vez que el teléfono abre la app con red, y toma el control solo (`skipWaiting`, `clientsClaim`).
- **Copia guardada:** la caché de datos tiene una versión (`VERSION` en `persist.ts`). Si cambia la forma de los datos guardados, se sube ese número y la copia vieja se descarta.
- **Compatibilidad:** un teléfono que capturó con una versión anterior puede enviar después de una actualización, porque el servidor acepta el mismo formato de registro. **Si se cambia el formato de `/api/sync`, hay que seguir aceptando el anterior** por un tiempo.

## Diagnóstico

En una computadora, Chrome → DevTools:

- **Application → Service workers:** si está activo. Hay casillas "Offline" y "Update on reload" para pruebas.
- **Application → Cache storage:** `workbox-precache-…` (la app) y `fotos`.
- **Application → IndexedDB:** `bitacora-consultas/cache` (datos) y `bitacora-cola/registros` (pendientes).

En el servidor:

```sql
SELECT received_at, user_id, kind, task_id, status, message, recorded_at FROM sync_ops ORDER BY received_at DESC LIMIT 20;
```

| Síntoma | Causa | Solución |
|---|---|---|
| Sin red, la app no abre | Se entró por `http://IP`, o nunca se abrió con red después de instalar | Usar el dominio y abrir una vez con red |
| "Esto no se había descargado en el teléfono" | La incidencia no estaba entre las descargadas | Abrirla una vez con red. Se descargan hasta 40 pendientes |
| Registros que no se envían | Sesión vencida (pide entrar), o un registro marcado "No se pudo enviar" | Entrar de nuevo, o descartar el registro fallido y capturarlo otra vez |
| iPhone perdió lo descargado | No estaba instalada en la pantalla de inicio | Instalarla |

## Pruebas

- **Backend:** la prueba "sin conexión" de `backend/test/areas.test.ts` cubre:
  - reenvío idempotente;
  - fecha ajustada;
  - conflicto por reasignación, con historial y avisos;
  - apelación sobre una tarea cerrada;
  - errores con red;
  - registros de otra cuenta.
- **Navegador:** el flujo completo (abrir sin red, capturar, reasignar desde el admin y volver la red) se probó con Playwright, con `context.setOffline()`.
