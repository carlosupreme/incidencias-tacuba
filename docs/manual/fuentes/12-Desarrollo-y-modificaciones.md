# 12. Desarrollo y modificaciones

## Entorno local

Requisitos: **Node 24** (el backend usa `node:sqlite` y ejecuta TypeScript directamente), npm y git. Para el manual también se necesita LibreOffice. Docker es opcional en local.

```bash
git clone git@github.com:sistemaTacuba/Tacuba-incidencias.git
cd Tacuba-incidencias
npm run install:all                        # dependencias de backend y frontend
```

### Opción A: demostración (lo más rápido)

```bash
npm run demo:seed -- "/ruta/Bitacora.xlsx"   # opcional el Excel; crea data-demo/ desde cero
npm run demo                                  # compila el frontend y sirve todo en http://localhost:3000
```

- **WhatsApp simulado:** con el botón **Simular reporte** en la bandeja.
- **Usuarios:** `admin`, `laura`, `sol`, `admin.tin` y `marisol`, todos con contraseña `demo1234`.
- **Datos:** `data-demo/` es sólo para pruebas. Nunca se usa la base de operación en modo demo.

### Opción B: desarrollo con recarga en vivo

```bash
cp .env.example .env          # descomentar el bloque "Sólo para desarrollo"
npm --prefix backend run create:admin -- admin "Admin" una-contraseña
npm run dev:back              # API en http://localhost:3000 (node --watch)
npm run dev:front             # Vite en http://localhost:5173 (proxy de /api al 3000)
```

- **Service worker:** en desarrollo, vite-plugin-pwa sirve el service worker como módulo en `/dev-sw.js?dev-sw`. El *precache* sólo funciona en producción.
- **Probar el modo sin conexión:** hay que compilar (`npm --prefix frontend run build`) y servir con el backend (`WEB_DIR=../frontend/dist`).
- **WhatsApp real en desarrollo:** requiere una Evolution propia (`EVOLUTION_API_URL`) que alcance el webhook. Normalmente basta con el modo demo.

## Pruebas

```bash
npm test                                  # backend: node --test con base en memoria
npm --prefix backend run typecheck        # tipos del backend
npm --prefix frontend run typecheck       # tipos de la app y del service worker
npm run build                             # compila todo, como en Docker
```

- **Archivos de prueba:**
  - `backend/test/flow.test.ts`: flujo completo (webhook, agrupado, aprobación, folios, duplicados, tareas, permisos, indicadores);
  - `backend/test/areas.test.ts`: áreas, apelaciones, IA con proveedor falso, asistente, actualizaciones, versiones y sincronización sin conexión;
  - `parse.test.ts` y `text.test.ts`: interpretación de mensajes y textos.
- **Aislamiento:** las pruebas crean un `DATA_DIR` temporal y un servidor en un puerto libre. No tocan la red ni datos reales.
- **Regla:** un cambio no se sube si `npm test` falla. Agregar una prueba por cada regla de negocio nueva.

## Convenciones del código

- **Idioma:** la interfaz, los mensajes de error y los comentarios están en español. El código (variables, funciones, tablas) está en inglés, salvo los scripts de `deploy/`, que están en español.
- **TypeScript estricto**, con importaciones con extensión `.ts` (`allowImportingTsExtensions`) y `verbatimModuleSyntax`. En el backend, sólo sintaxis que Node puede ejecutar quitando tipos: sin `enum` ni `namespace` con código.
- **Validación:** toda entrada se valida con **Zod** en la ruta. Los errores de negocio se lanzan con `HttpError(status, "mensaje para la persona")`, `badRequest()` o `notFound()`. Express los convierte en `{ error }`.
- **Alcance por área:** toda consulta de datos por área usa `req.scope`:
  - `scope.on("t")`: condición de área;
  - `scope.tasks("t")`: tareas visibles para el usuario;
  - `scope.incidents("i")`: incidencias visibles.

  Nunca se lee el área del cuerpo de la petición.
- **Transacciones:** `db.tx(() => …)` alrededor de cualquier escritura de varios pasos. Los avisos (`notify`) se mandan después de la transacción.
- **Cambios en vivo:** después de escribir, se llama a `announceChange()` o a `emitTo…` del tema afectado, para que los navegadores refresquen.
- **Historial:** toda acción sobre una incidencia o tarea deja un `logEvent(incidentId, userId, "texto legible")`.
- **Frontend:**
  - **Datos:** se leen con `useQuery` y claves que empiezan con el tema (`["tasks", …]`, `["incidents", "detail", id]`). La clave de caché incluye el área automáticamente.
  - **Escrituras:** se hacen con `useAction(fn, [claves a refrescar], alTerminar)`.
  - **Componentes de interfaz:** los formularios usan `Modal` (hoja en el teléfono, diálogo en escritorio), `Field`, `toast` y `Confirm` de `components/ui.tsx`.
- **Estilos:** un solo `frontend/src/styles.css` con variables de color (`--tint`, `--label-2`…) y clases en español (`.panel`, `.fila`, `.sello`, `.aviso`).

## Cómo agregar algo

### Un campo o tabla nueva (migración)

1. Agregar **al final** de `MIGRATIONS` en `backend/src/db/migrations.ts`. Nunca se edita una migración existente.

   ```ts
   // 8. Turno en que ocurrió la incidencia.
   `
   ALTER TABLE incidents ADD COLUMN shift TEXT NOT NULL DEFAULT '';
   `,
   ```

   Si hace falta lógica (rellenar datos), la entrada puede ser una función `(raw: DatabaseSync) => void`.
2. Correr `npm test`: las pruebas aplican todas las migraciones sobre una base vacía.
3. Al desplegar, la app hace una copia de la base antes de migrar (`bitacora.db.antes-de-v8-…`).
4. Reconstruir una tabla en SQLite (`CREATE TABLE nueva…`, copiar, `DROP`, `ALTER TABLE … RENAME`) funciona dentro de la migración. Las llaves foráneas están apagadas y se verifican al final.

### Una ruta de la API

1. Crear o editar `backend/src/routes/<modulo>.ts` con `Router()`. Validar la entrada con Zod y usar `req.scope` y `req.user`.
2. Si es un módulo nuevo, montarlo en `backend/src/app.ts`:
   - `api.use("/x", withScope, xRouter)` si trabaja dentro de un área;
   - sin `withScope` si es global.

   Para permisos: `requireAreaAdmin`, `requireSuperAdmin` o `writesNeedArea`.
3. Escribir su prueba en `backend/test/`.

### Una pantalla

1. Crear `frontend/src/pages/<Pantalla>.tsx`.
2. Agregar la ruta en `App.tsx`, con la condición de rol si aplica, y el enlace en `components/Layout.tsx`.
3. Agregar los tipos de la respuesta en `frontend/src/types.ts`.

### Que algo funcione sin conexión

1. **Lectura:** agregar el prefijo de su clave a `OFFLINE_KEYS` en `offline/persist.ts`. Si debe descargarse de antemano, agregarlo en `offline/prefetch.ts`.
2. **Escritura:** agregar un `kind` nuevo en `offline/outbox.ts` (`OpKind`), en `backend/src/offlineSync.ts` (`opSchema`, `PAYLOADS`, `runOp`, `describe`) y en la migración `CHECK` de `sync_ops`. También agregar su manejo de conflictos y su prueba.
3. **Formato guardado:** si cambia la forma de lo guardado, subir `VERSION` en `persist.ts`.

### Otro proveedor de IA

Ver el documento 05, sección "Cambiar de proveedor".

## Publicar

1. `npm test` y `npm run build` sin errores.
2. Commit con título claro para el administrador. El detalle técnico va después de `---`, y opcionalmente una marca `[menor]`, `[mayor]` o `[parche]` (documento 09).
3. `git push origin main`. GitHub Actions numera la versión en segundos.
4. Mantener al día la copia personal: `git push carlosupreme main && git fetch --tags origin && git push carlosupreme --tags`.
5. En la app: Configuración → Sistema → **Actualizar ahora**, o esperar el aviso.

## Mantenimiento de dependencias

- **Versiones fijadas:** los `package-lock.json` fijan las versiones exactas, y Docker usa `npm ci`. Para actualizar:

  ```bash
  npm --prefix backend outdated && npm --prefix frontend outdated
  npm --prefix frontend install react@latest react-dom@latest   # por ejemplo
  npm test && npm run build
  ```

- **Imágenes de Docker:**
  - `node:24-slim`, la base de la app, se refresca en cada actualización (`docker compose build --pull`);
  - `caddy:2`, `postgres:15` y `redis:7` no se actualizan solas. Para traer sus parches dentro de la misma versión mayor: respaldar y luego `docker compose pull caddy postgres redis && docker compose up -d`;
  - Evolution está fija y se cambia a mano (documento 04).
- **Saltos de versión mayor** (Postgres 15 → 16, Node 24 → 26, React 19 → 20): requieren probar y, en el caso de Postgres, un volcado y restauración de la base de Evolution.
