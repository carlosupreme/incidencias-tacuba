#!/usr/bin/env bash
# Actualizaciones desde GitHub: las pide la app (Configuración > Sistema) o se corren a mano.
#
#   ./deploy/actualizar.sh --instalar      # revisa cada minuto si la app pidió algo (crontab del usuario, sin sudo)
#   ./deploy/actualizar.sh --revisar       # ¿hay cambios nuevos en GitHub?
#   ./deploy/actualizar.sh --aplicar       # trae los cambios, reconstruye (instala dependencias) y reinicia
#   ./deploy/actualizar.sh --desinstalar   # deja de revisar
#
# La app nunca toca Docker ni git: sólo deja una solicitud en data/actualizacion/,
# y este script, que corre en el servidor, la atiende y escribe ahí cómo va.
# Si la versión nueva no arranca, regresa sola a la anterior.
set -euo pipefail
export PATH="${PATH:-}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
# Sin preguntas: si git necesitara contraseña, mejor que falle y lo diga.
export GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=20"

DIR="${BITACORA_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$DIR"
ACCION="${1:-}"
POR="${3:-}"
[ "${2:-}" = "--por" ] || POR=""

CARPETA="$DIR/data/actualizacion"
ESTADO="$CARPETA/estado.json"
SOLICITUD="$CARPETA/solicitud.json"
REGISTRO="$CARPETA/registro.log"
CANDADO="$CARPETA/.candado"
mkdir -p "$CARPETA"

ahora() { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() { printf '%s %s\n' "$(date '+%F %T')" "$*" >> "$REGISTRO"; }
json() { python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$1"; }

# Cambia claves de estado.json sin perder las demás: guardar clave=JSON ...
guardar() {
    python3 - "$ESTADO" "$@" <<'PY'
import json, os, sys
path = sys.argv[1]
try:
    with open(path) as f:
        data = json.load(f)
except Exception:
    data = {}
for item in sys.argv[2:]:
    key, _, raw = item.partition("=")
    target = data
    parts = key.split(".")
    for part in parts[:-1]:
        if not isinstance(target.get(part), dict):
            target[part] = {}
        target = target[part]
    target[parts[-1]] = json.loads(raw)
tmp = path + ".tmp"
with open(tmp, "w") as f:
    json.dump(data, f, ensure_ascii=False, indent=1)
os.chmod(tmp, 0o644)
os.replace(tmp, path)
PY
}

# Commits como JSON: commits RANGO [máximo]
commits() {
    git log --format='%h%x1f%cI%x1f%an%x1f%s' -n "${2:-30}" "$1" -- 2>/dev/null | python3 -c '
import json, sys
rows = []
for line in sys.stdin.read().splitlines():
    parts = line.split("\x1f")
    if len(parts) == 4:
        rows.append({"commit": parts[0], "fecha": parts[1], "autor": parts[2], "mensaje": parts[3]})
print(json.dumps(rows, ensure_ascii=False))'
}
# El commit instalado y su número de versión (vX.Y.Z; con "+N" si trae N commits después de la etiqueta).
version_actual() {
    local nombre
    nombre="$(git describe --tags --match 'v[0-9]*' HEAD 2>/dev/null || true)"
    commits HEAD 1 | python3 -c '
import json, re, sys
d = json.load(sys.stdin)
v = d[0] if d else None
m = re.match(r"^(v\d+\.\d+\.\d+)(?:-(\d+)-g[0-9a-f]+)?$", sys.argv[1])
if v is not None and m:
    v["nombre"] = m.group(1)
    v["adicionales"] = int(m.group(2) or 0)
print(json.dumps(v, ensure_ascii=False))' "$nombre"
}

# Historial de versiones (etiquetas vX.Y.Z de GitHub, las de deploy/version.sh) con sus notas,
# y si ya están instaladas. Lo más reciente primero.
versiones() {
    python3 - "origin/$RAMA" <<'PY2'
import json, subprocess, sys
def git(*args):
    return subprocess.run(["git", *args], capture_output=True, text=True)
salida = git("for-each-ref", "--merged", sys.argv[1], "--sort=-v:refname", "--count=30",
             "--format=%(refname:short)%1f%(creatordate:iso-strict)%1f%(contents)%00", "refs/tags/v*").stdout
lista = []
for registro in salida.split("\0"):
    partes = registro.strip("\n").split("\x1f")
    if len(partes) != 3:
        continue
    nombre, fecha, contenido = partes
    # El primer renglón es "Bitácora vX.Y.Z"; lo demás son las notas.
    notas = contenido.split("\n", 1)[1].strip() if "\n" in contenido else ""
    instalada = git("merge-base", "--is-ancestor", nombre, "HEAD").returncode == 0
    lista.append({"nombre": nombre, "fecha": fecha, "notas": notas, "instalada": instalada})
print(json.dumps(lista, ensure_ascii=False))
PY2
}
# "v1.2.0", "v1.2.0+3 (abc1234)" o, sin versiones todavía, el commit corto.
nombre_de() {
    local d
    d="$(git describe --tags --match 'v[0-9]*' "$1" 2>/dev/null || true)"
    if [[ "$d" =~ ^(v[0-9]+\.[0-9]+\.[0-9]+)-([0-9]+)-g ]]; then echo "${BASH_REMATCH[1]}+${BASH_REMATCH[2]} (${1:0:7})"
    elif [ -n "$d" ]; then echo "$d"
    else echo "${1:0:7}"; fi
}
registro_reciente() { tail -n 40 "$REGISTRO" 2>/dev/null | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read().splitlines(), ensure_ascii=False))'; }

RAMA="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)"
REPO="$(git remote get-url origin 2>/dev/null | sed -E 's#://[^/@]+@#://#' || echo "")"

revisar() {
    local error pendientes total
    # --tags: también las versiones (etiquetas) y sus notas.
    if ! error="$(git fetch --quiet --tags --force origin "$RAMA" 2>&1)"; then
        log "No se pudo consultar GitHub: $error"
        guardar revisado="\"$(ahora)\"" revisionError="$(json "No se pudo consultar GitHub: $(echo "$error" | tail -1)")"
        return 1
    fi
    pendientes="$(commits "HEAD..origin/$RAMA" 30)"
    total="$(git rev-list --count "HEAD..origin/$RAMA" 2>/dev/null || echo 0)"
    guardar repo="$(json "$REPO")" rama="$(json "$RAMA")" version="$(version_actual)" versiones="$(versiones)" \
        pendientes="$pendientes" pendientesTotal="$total" revisado="\"$(ahora)\"" revisionError=null
}

sano() {
    local id estado
    for _ in $(seq 1 60); do
        id="$(docker compose ps -q app 2>/dev/null || true)"
        estado="$([ -n "$id" ] && docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null || true)"
        [ "$estado" = "healthy" ] && return 0
        sleep 3
    done
    return 1
}

paso() { log "$1"; guardar actualizacion.paso="$(json "$1")" actualizacion.registro="$(registro_reciente)"; }
termina() {  # termina estado detalle
    log "$2"
    guardar actualizacion.estado="$(json "$1")" actualizacion.detalle="$(json "$2")" actualizacion.fin="\"$(ahora)\"" \
        actualizacion.paso=null actualizacion.registro="$(registro_reciente)" version="$(version_actual)"
    revisar >/dev/null 2>&1 || true
}

reconstruir() {
    docker compose build --pull 2>&1 | grep -vE '^\s*$' | tail -n 200 >> "$REGISTRO" || return 1
    # La imagen de Caddy con dominio se reconstruye sólo si cambió su receta.
    local imagen
    imagen="$(grep -E '^CADDY_IMAGE=' .env 2>/dev/null | cut -d= -f2- || true)"
    if [ -n "$imagen" ] && [ -n "${CAMBIADOS:-}" ] && grep -q '^deploy/caddy/' <<<"$CAMBIADOS"; then
        docker build -q -t "$imagen" deploy/caddy >> "$REGISTRO" 2>&1 || return 1
    fi
}

levantar() {
    docker compose up -d --remove-orphans >> "$REGISTRO" 2>&1 || return 1
    # Caddy lee su configuración al arrancar: si cambió, se reinicia.
    if [ -n "${CAMBIADOS:-}" ] && grep -qE '^(Caddyfile|caddy\.d/)' <<<"$CAMBIADOS"; then docker compose restart caddy >> "$REGISTRO" 2>&1 || return 1; fi
}

aplicar() {
    exec 9>"$CANDADO"
    flock -n 9 || { echo "Ya hay una actualización en curso."; exit 1; }
    rm -f "$SOLICITUD"
    : > "$REGISTRO"
    local antes despues
    antes="$(git rev-parse HEAD)"
    guardar actualizacion="{}" actualizacion.estado='"en_curso"' actualizacion.inicio="\"$(ahora)\"" \
        actualizacion.por="$(json "${POR:-desde el servidor}")" actualizacion.desde="$(json "${antes:0:7}")" actualizacion.fin=null actualizacion.detalle=null
    paso "Descargando los cambios de GitHub"
    if ! git fetch --quiet --tags --force origin "$RAMA" >> "$REGISTRO" 2>&1; then termina fallo "No se pudo consultar GitHub. No se cambió nada."; return 1; fi
    if ! git diff --quiet || ! git diff --cached --quiet; then
        termina fallo "En el servidor hay archivos modificados a mano ($(git diff --name-only | head -5 | tr '\n' ' ')). No se cambió nada; súbelos a GitHub o descártalos."
        return 1
    fi
    despues="$(git rev-parse "origin/$RAMA")"
    if [ "$antes" = "$despues" ]; then termina listo "Ya estaba al día."; return 0; fi
    if ! git merge --ff-only --quiet "origin/$RAMA" >> "$REGISTRO" 2>&1; then
        termina fallo "La versión del servidor y la de GitHub se separaron; no se puede avanzar sin mezclar. No se cambió nada."
        return 1
    fi
    CAMBIADOS="$(git diff --name-only "$antes" "$despues")"
    guardar actualizacion.hacia="$(json "${despues:0:7}")"

    paso "Construyendo la versión nueva e instalando dependencias"
    if ! reconstruir; then
        git reset --hard --quiet "$antes"
        termina fallo "No se pudo construir la versión nueva; sigue funcionando la anterior. Detalle en el registro."
        return 1
    fi

    paso "Reiniciando los servicios"
    if levantar && { paso "Comprobando que la app arranque"; sano; }; then
        # En WSL, Windows usa una copia del script de red: se mantiene al día.
        if grep -qi microsoft /proc/version 2>/dev/null && [ -d /mnt/c/ProgramData/Bitacora ] && grep -q '^deploy/windows/' <<<"$CAMBIADOS"; then
            cp deploy/windows/bitacora-red.ps1 /mnt/c/ProgramData/Bitacora/ 2>/dev/null || true
        fi
        docker image prune -f >/dev/null 2>&1 || true
        termina listo "Actualizada de la versión $(nombre_de "$antes") a la $(nombre_de "$despues")."
        return 0
    fi

    # La versión nueva no arrancó: de vuelta a la anterior.
    paso "La versión nueva no arrancó; regresando a la anterior"
    docker compose logs --tail 30 app >> "$REGISTRO" 2>&1 || true
    git reset --hard --quiet "$antes"
    CAMBIADOS="$(git diff --name-only "$despues" "$antes")"
    if reconstruir && levantar && sano; then
        termina revertido "La versión ${despues:0:7} no arrancó y se regresó a ${antes:0:7}, que funciona. Detalle en el registro."
    else
        termina fallo "La versión ${despues:0:7} no arrancó y tampoco se pudo levantar la anterior. Revisa el servidor: cd $DIR && docker compose ps"
    fi
    return 1
}

case "$ACCION" in
    --instalar)
        command -v crontab >/dev/null || { echo "Falta cron (sudo apt install cron)."; exit 1; }
        command -v python3 >/dev/null || { echo "Falta python3."; exit 1; }
        command -v flock >/dev/null || { echo "Falta flock (paquete util-linux)."; exit 1; }
        docker compose version >/dev/null 2>&1 || { echo "Este usuario no puede usar docker (¿está en el grupo docker?)."; exit 1; }
        if ! git ls-remote --heads origin "$RAMA" >/dev/null 2>&1; then
            echo "Aviso: git no puede leer GitHub sin preguntar contraseña ($REPO)."
            echo "       Si el repositorio es privado, agrega una deploy key de sólo lectura, o usa la dirección https si es público."
        fi
        # Se lee completo antes de escribir, para no perder las demás tareas del usuario.
        actuales="$(crontab -l 2>/dev/null || true)"
        { printf '%s\n' "$actuales" | grep -v 'deploy/actualizar.sh' | grep -v '^$' || true
          echo "* * * * * $DIR/deploy/actualizar.sh --cron >/dev/null 2>&1"; } | crontab -
        pgrep -x cron >/dev/null || pgrep -x crond >/dev/null || echo "Aviso: el servicio cron no está corriendo (sudo systemctl enable --now cron)."
        guardar latido="\"$(ahora)\""
        revisar || true
        echo "Listo: cada minuto revisa si la app pidió actualizar ($CARPETA)."
        ;;
    --desinstalar)
        actuales="$(crontab -l 2>/dev/null || true)"
        { printf '%s\n' "$actuales" | grep -v 'deploy/actualizar.sh' | grep -v '^$' || true; } | crontab -
        echo "Ya no se revisan solicitudes de actualización."
        ;;
    --revisar)
        revisar && python3 - "$ESTADO" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
print(str(d.get("pendientesTotal", 0)) + " cambio(s) nuevo(s) en GitHub")
for c in d.get("pendientes", []):
    print("  ", c["commit"], c["mensaje"])
PY
        ;;
    --aplicar)
        # Se corre desde una copia: el git pull puede cambiar este mismo archivo a media ejecución.
        if [ -z "${BITACORA_COPIA:-}" ]; then
            copia="$(mktemp /tmp/bitacora-actualizar.XXXXXX)"
            cp "$0" "$copia"
            BITACORA_COPIA=1 BITACORA_DIR="$DIR" exec bash "$copia" "$@"
        fi
        trap 'rm -f "$0"' EXIT
        aplicar
        ;;
    --cron)
        exec 9>"$CANDADO"
        flock -n 9 || exit 0   # hay una actualización en curso
        guardar latido="\"$(ahora)\""
        if [ -f "$SOLICITUD" ]; then
            pedido="$(python3 -c 'import json,sys
try: d=json.load(open(sys.argv[1]))
except Exception: d={}
a=d.get("accion"); print(a if a in ("aplicar","revisar") else ""); print(str(d.get("por",""))[:80])' "$SOLICITUD")"
            accion="$(sed -n 1p <<<"$pedido")"; quien="$(sed -n 2p <<<"$pedido")"
            if [ "$accion" = "aplicar" ]; then
                flock -u 9
                exec "$DIR/deploy/actualizar.sh" --aplicar --por "$quien"
            fi
            rm -f "$SOLICITUD"
            revisar || true
            exit 0
        fi
        # Sin pedidos, revisa GitHub cada 15 minutos (la app avisa a los súper admins si hay algo nuevo).
        ultima="$(python3 -c 'import json,sys
try: print(json.load(open(sys.argv[1])).get("revisado") or "")
except Exception: print("")' "$ESTADO")"
        if [ -z "$ultima" ] || [ $(( $(date +%s) - $(date -d "$ultima" +%s 2>/dev/null || echo 0) )) -ge 900 ]; then revisar || true; fi
        ;;
    *)
        sed -n '2,12p' "$0"
        exit 1
        ;;
esac
