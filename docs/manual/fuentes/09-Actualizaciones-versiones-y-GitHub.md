# 09. Actualizaciones, versiones y GitHub

## Repositorios

| Repositorio | Uso |
|---|---|
| `github.com/sistemaTacuba/Tacuba-incidencias` (privado) | **Oficial.** De aquí se actualiza el servidor y aquí se numeran las versiones |
| `github.com/carlosupreme/incidencias-tacuba` | Copia del desarrollador. Se mantiene al día manualmente (`git push` a los dos) |

- **Rama de producción:** `main`.
- **Cómo lee el servidor:** con una **llave de despliegue de sólo lectura** (`~/.ssh/github_tacuba`, alias `github-bitacora`; documento 08). El remoto del servidor es `git@github-bitacora:sistemaTacuba/Tacuba-incidencias.git`.

> **Recomendación:** la llave del servidor debe estar registrada en **Settings → Deploy keys** del repositorio, sin permiso de escritura, y no como llave de una cuenta de usuario. Si se compromete el servidor, una llave de cuenta da acceso a todos los repositorios de esa cuenta.

## Flujo de un cambio

```
Desarrollador ── git push ──► GitHub (main)
                                 │  GitHub Actions: deploy/version.sh numera la versión (v1.2.0)
                                 │  y crea la etiqueta anotada con sus notas y un Release
                                 ▼
Servidor (cada 15 min) ── git fetch --tags ──► "Versión v1.2.0 disponible"
                                 (aviso y push a los súper admins)
                                 ▼
Súper admin: Configuración → Sistema → Actualizar ahora
                                 ▼
deploy/actualizar.sh: pull → build → up → health → (si falla, regresa a la anterior)
                                 ▼
"La Bitácora se actualizó a la versión v1.2.0" + ventana de Novedades para los admins
```

## Versiones automáticas y changelog

**Cada push a `main` es una versión.** El archivo `.github/workflows/version.yml` corre en GitHub Actions, sólo en el repositorio oficial, y ejecuta `deploy/version.sh --publicar`:

1. Busca la última etiqueta `vX.Y.Z` y toma los commits desde ahí. En la primera versión toma los del push.
2. Decide el número nuevo:

   | Situación | Sube | Ejemplo |
   |---|---|---|
   | `[mayor]` al final (o al inicio) del título de un commit | Mayor | `v1.4.2` → `v2.0.0` |
   | `[menor]` al final del título | Menor | `v1.4.2` → `v1.5.0` |
   | `[parche]` al final del título | Parche | `v1.4.2` → `v1.4.3` |
   | Sin marca y **todos** los títulos empiezan con "Corrige", "Arregla" o "Fix" | Parche | `v1.4.2` → `v1.4.3` |
   | Sin marca, en cualquier otro caso | Menor | `v1.4.2` → `v1.5.0` |

   Una marca mencionada a media frase o en el cuerpo del commit no cuenta.
3. **Arma las notas** con los commits, del más reciente al más antiguo. El **título** de cada commit es el renglón principal y el **cuerpo** es el detalle. Lo que va después de un renglón que sólo dice `---` es técnico y **no** se muestra al admin.
4. Crea la **etiqueta anotada** (`git tag -a vX.Y.Z`), con las notas como mensaje, y la sube.
5. Crea un **Release** en GitHub con las mismas notas, visible en la pestaña *Releases* del repositorio.

**Cómo escribir un commit** (lo verán los administradores):

```
Reporte mensual de incidencias por cliente [menor]

- Indicadores muestra un nuevo reporte por cliente con su tendencia.
- Se puede descargar en Excel.
---
- Nueva consulta monthlyByClient en analytics.ts y su prueba.
```

**A mano**, si Actions estuviera apagado o para revisar antes de subir:

```bash
./deploy/version.sh              # muestra qué versión sería y sus notas, sin cambiar nada
./deploy/version.sh --publicar   # crea y sube la etiqueta (y el Release si gh está autenticado)
```

Las etiquetas también se suben a la copia del desarrollador: `git fetch --tags origin && git push carlosupreme --tags`.

**Dónde se ve la versión:**

- **Configuración → Sistema** (súper admin):
  - versión instalada (por ejemplo `v1.1.2`, o `v1.1.2 + 3 cambios` si se instalaron commits posteriores a la última versión);
  - versiones disponibles con sus novedades;
  - historial de versiones.
- **Novedades:** los administradores ven una vez la ventana **"Novedades de la versión X"** al entrar después de una actualización. El navegador recuerda la última versión vista en `localStorage` (`bitacora:novedades:<usuario>`).
- **Mi cuenta:** muestra la versión a todos los usuarios.
- **API:** `GET /api/release` (cualquier usuario) y `GET /api/system` (súper admin).

## El actualizador del servidor (`deploy/actualizar.sh`)

La app **nunca** ejecuta git ni Docker; sólo escribe una solicitud. Quien la atiende es este script, que corre en el servidor como el dueño de la instalación.

### Protocolo por archivos (`data/actualizacion/`)

| Archivo | Quién lo escribe | Contenido |
|---|---|---|
| `solicitud.json` | La app (`POST /api/system/update` o `/check`) | `{ "accion": "aplicar"|"revisar", "por": "<nombre>", "en": "<fecha>" }` |
| `estado.json` | El script | Latido, versión instalada (commit y etiqueta), historial de versiones con notas, commits pendientes, última revisión, y el estado y pasos de la actualización en curso o la última |
| `registro.log` | El script | Bitácora detallada de la última actualización (build, errores) |
| `.candado` | El script | `flock`: una sola actualización a la vez |

La app considera el actualizador "conectado" si el latido tiene menos de 3 minutos. Si una actualización lleva más de 30 minutos "en curso", deja de bloquear.

### Modos

| Comando | Qué hace |
|---|---|
| `--instalar` | Verifica requisitos (cron, python3, flock, docker, acceso a GitHub) y agrega al crontab del usuario `* * * * * <carpeta>/deploy/actualizar.sh --cron`, sin borrar otras tareas del usuario |
| `--cron` | Cada minuto: deja el latido y atiende la solicitud si hay. Si no hay solicitud, revisa GitHub cada 15 min |
| `--revisar` | `git fetch --tags`: anota los commits pendientes, la versión instalada y el historial de versiones |
| `--aplicar` | Aplica la actualización (ver abajo) |
| `--desinstalar` | Quita la línea del crontab |

### Qué hace `--aplicar`

1. Se copia a sí mismo a `/tmp` y se ejecuta desde ahí, porque el `git pull` puede cambiar este mismo archivo a media ejecución.
2. Toma el candado. Si hay archivos del repositorio modificados a mano en el servidor, **no hace nada** y lo dice: primero hay que subirlos a GitHub o descartarlos.
3. `git fetch --tags` y `git merge --ff-only origin/main`. Si las ramas se separaron, no mezcla y lo dice.
4. **Construye:** `docker compose build --pull`, que instala dependencias. Si cambió `deploy/caddy/`, también reconstruye la imagen de Caddy con dominio.
5. **Levanta:** `docker compose up -d --remove-orphans`, y reinicia Caddy si cambió su configuración.
6. **Espera** a que la app esté *healthy*, hasta 3 minutos.
7. **Si arrancó:**
   - copia el script de Windows actualizado a `C:\ProgramData\Bitacora` si cambió;
   - limpia imágenes viejas;
   - registra "Actualizada de la versión vA a la vB".
8. **Si no arrancó:** guarda los registros de la app, regresa a la versión anterior (`git reset --hard`), reconstruye y levanta. El resultado es **revertido** (funciona la anterior) o **fallo** (hay que revisar a mano).

Durante 1 o 2 minutos la app no responde mientras se reinicia. La pantalla de Sistema espera y recarga sola al terminar.

### Avisos

`backend/src/updates.ts` lee `estado.json` cada minuto y avisa a los súper admins, en la campana y por push:

- **`update-available`:** "Versión vX.Y.Z disponible", con los títulos de sus novedades. Una sola vez por versión.
- **`update-done`:** "La Bitácora se actualizó a la versión vX.Y.Z", con las novedades. También avisa si la actualización se revirtió o falló.

El push llega aunque el teléfono no esté en la red de la planta, pero para instalar hay que entrar desde la red.

### Actualizar a mano en el servidor

```bash
cd /home/administrador/incidencias
./deploy/actualizar.sh --revisar
./deploy/actualizar.sh --aplicar
cat data/actualizacion/registro.log
```

### Volver a una versión anterior

```bash
cd /home/administrador/incidencias
git log --oneline -10                  # o: git tag --sort=-v:refname | head
git reset --hard v1.1.0                # la versión a la que se quiere volver
docker compose up -d --build
```

Ojo con las migraciones:

- si la versión nueva aplicó una migración, la base ya tiene el esquema nuevo;
- las versiones anteriores suelen tolerarlo, porque las migraciones sólo agregan;
- si no, se restaura la copia automática `data/bitacora.db.antes-de-vN-*` o el respaldo de la noche.

Lo correcto a largo plazo es corregir en GitHub y publicar una versión nueva. Mientras el servidor esté detrás de `origin/main`, el botón ofrecerá volver a actualizar.

## Buenas prácticas para publicar

- Probar en local o en una copia (`npm test`, documento 12) antes de subir a `main`.
- Un push = una versión. Agrupar cambios relacionados en un mismo push.
- Escribir los títulos de commit en español y pensando en el administrador. Los detalles técnicos van después de `---`.
- Nunca subir `.env`, `data/`, `data/clientes.json` ni respaldos. El `.gitignore` ya los excluye.
- Antes de un cambio grande (base de datos, Evolution, Docker), hacer un respaldo manual en el servidor.
