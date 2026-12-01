#!/usr/bin/env bash
# Instala o actualiza la Bitácora y Evolution API en un servidor Ubuntu.
#
#   sudo ./deploy/instalar.sh                  # primera vez o actualización
#   sudo ./deploy/instalar.sh --ip 192.168.1.50
#   sudo ./deploy/instalar.sh --admin carlos "Carlos Sosa"
#   sudo ./deploy/instalar.sh --puerto-http 8081 --puerto-https 8443
#
# Se puede correr las veces que haga falta: nunca borra datos ni cambia contraseñas,
# y si una corrida anterior falló, retoma desde donde se quedó.
#
# Si un puerto ya lo usa otro programa (otra app, un nginx), elige uno libre y lo
# guarda en .env. Dentro de WSL usa la IP de Windows y deja listo el script de
# Windows que reenvía los puertos (deploy/windows/bitacora-red.ps1).
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"

if [ "$(id -u)" -ne 0 ]; then exec sudo --preserve-env=OPENAI_API_KEY,WSL_DISTRO_NAME,WSL_INTEROP bash "$0" "$@"; fi

IP_ARG="" ADMIN_USER="admin" ADMIN_NAME="Administrador" HTTP_ARG="" HTTPS_ARG=""
while [ $# -gt 0 ]; do
    case "$1" in
        --ip) IP_ARG="$2"; shift 2 ;;
        --puerto-http) HTTP_ARG="$2"; shift 2 ;;
        --puerto-https) HTTPS_ARG="$2"; shift 2 ;;
        --admin) ADMIN_USER="$2"; ADMIN_NAME="${3:-$2}"; shift 3 ;;
        -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
        *) echo "Opción desconocida: $1" >&2; exit 1 ;;
    esac
done

paso() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
ok() { printf '    \033[32m✓\033[0m %s\n' "$*"; }
aviso() { printf '    \033[33m!\033[0m %s\n' "$*"; }
falla() { printf '\n\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }
interactivo() { [ -t 0 ]; }

# ---------------------------------------------------------------- Docker
paso "Docker"
if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
    ok "Ya instalado: $(docker --version | cut -d, -f1), Compose $(docker compose version --short)"
else
    . /etc/os-release
    [ "${ID:-}" = "ubuntu" ] || falla "Docker no está instalado y este script sólo sabe instalarlo en Ubuntu."
    export DEBIAN_FRONTEND=noninteractive
    # Paquetes viejos de la distribución que chocan con los oficiales.
    for pkg in docker.io docker-doc docker-compose docker-compose-v2 podman-docker containerd runc; do
        apt-get remove -y -qq "$pkg" >/dev/null 2>&1 || true
    done
    apt-get update -qq
    apt-get install -y -qq ca-certificates curl >/dev/null
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    cat > /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
    apt-get update -qq
    apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
    ok "Instalado: $(docker --version | cut -d, -f1)"
fi
systemctl enable --now docker >/dev/null 2>&1 || true
if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ] && ! id -nG "$SUDO_USER" | grep -qw docker; then
    usermod -aG docker "$SUDO_USER"
    ok "$SUDO_USER puede usar docker sin sudo (desde su próxima sesión)"
fi

# ---------------------------------------------------------------- Configuración
paso "Configuración (.env)"
[ -f .env ] || { touch .env; NUEVO=1; }
chmod 600 .env
# Quien instala puede correr "docker compose ..." en esta carpeta sin sudo.
if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ]; then chown "$SUDO_USER" .env; fi
valor() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- || true; }
poner() {
    if grep -qE "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi
}

IPS="$(hostname -I 2>/dev/null || true)"
DETECTADA="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}' | head -1)"
ACTUAL="$(valor SERVER_IP)"
es_ip() { [[ "$1" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; }

# Dentro de WSL los usuarios entran por la IP de la máquina Windows, no por la de WSL.
WSL="" WIN_IP="" MIRRORED=""
if [ -n "${BITACORA_WSL:-}" ] || grep -qi microsoft /proc/version 2>/dev/null; then
    WSL=1
    if [ -z "${WSL_INTEROP:-}" ]; then WSL_INTEROP="$(ls /run/WSL/*_interop 2>/dev/null | head -1 || true)"; export WSL_INTEROP; fi
    PS_EXE="$(command -v powershell.exe || ls /mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe 2>/dev/null || true)"
    if [ -n "$PS_EXE" ]; then
        WIN_IP="$(timeout 30 "$PS_EXE" -NoProfile -NonInteractive -Command \
            "(Get-NetIPConfiguration | Where-Object { \$_.IPv4DefaultGateway -and \$_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1).IPv4Address.IPAddress" \
            2>/dev/null | tr -d '\r' | head -1 || true)"
        es_ip "$WIN_IP" || WIN_IP=""
    fi
    [ -n "$WIN_IP" ] && [[ " $IPS " == *" $WIN_IP "* ]] && MIRRORED=1
    ok "WSL detectado$([ -n "$WIN_IP" ] && echo ", IP de Windows $WIN_IP")$([ -n "$MIRRORED" ] && echo " (red en modo mirrored)")"
fi

if [ -n "$IP_ARG" ]; then
    es_ip "$IP_ARG" || falla "\"$IP_ARG\" no es una IP."
    SERVER_IP="$IP_ARG"
elif [ -n "$WSL" ]; then
    if [ -n "$WIN_IP" ]; then
        [ -n "$ACTUAL" ] && [ "$ACTUAL" != "$WIN_IP" ] && aviso "La IP guardada ($ACTUAL) no es la de Windows; se usa $WIN_IP."
        SERVER_IP="$WIN_IP"
    elif [ -n "$ACTUAL" ] && ! [[ " $IPS " == *" $ACTUAL "* ]]; then
        aviso "No pude preguntarle a Windows su IP; se conserva la guardada ($ACTUAL)."
        SERVER_IP="$ACTUAL"
    elif interactivo; then
        read -r -p "    IP de la máquina Windows (la que escriben los usuarios en el navegador): " SERVER_IP
        es_ip "$SERVER_IP" || falla "\"$SERVER_IP\" no es una IP."
    else
        falla "No pude averiguar la IP de Windows. Pásala con --ip (en Windows: ipconfig)."
    fi
elif [ -n "$ACTUAL" ] && [[ " $IPS " == *" $ACTUAL "* ]]; then
    SERVER_IP="$ACTUAL"
else
    [ -n "$DETECTADA" ] || falla "No pude detectar la IP del servidor. Pásala con --ip."
    [ -n "$ACTUAL" ] && aviso "La IP guardada ($ACTUAL) ya no es de este servidor."
    SERVER_IP="$DETECTADA"
fi
poner SERVER_IP "$SERVER_IP"
ok "IP del servidor: $SERVER_IP"

# Los secretos se generan una sola vez. Cambiar POSTGRES_PASSWORD después rompería Evolution.
[ -n "$(valor EVOLUTION_API_KEY)" ] || { poner EVOLUTION_API_KEY "$(openssl rand -hex 24)"; ok "Llave de Evolution generada"; }
[ -n "$(valor POSTGRES_PASSWORD)" ] || { poner POSTGRES_PASSWORD "$(openssl rand -hex 16)"; ok "Contraseña de Postgres generada"; }
[ -n "$(valor EVOLUTION_INSTANCE)" ] || poner EVOLUTION_INSTANCE incidencias
[ -n "$(valor APP_TZ)" ] || poner APP_TZ America/Mexico_City
[ -n "$(valor AI_PROVIDER)" ] || poner AI_PROVIDER openai

if [ -z "$(valor OPENAI_API_KEY)" ]; then
    KEY="${OPENAI_API_KEY:-}"
    if [ -z "$KEY" ] && interactivo; then
        read -r -s -p "    Llave de OpenAI (Enter para dejarla sin IA): " KEY; echo
    fi
    if [ -n "$KEY" ]; then poner OPENAI_API_KEY "$KEY"; ok "Llave de OpenAI guardada"; else aviso "Sin llave de OpenAI: la app funciona con captura manual. Se agrega después en .env."; fi
fi
if [ -z "$(valor VAPID_SUBJECT)" ]; then
    CORREO=""
    if interactivo; then read -r -p "    Correo del responsable, para las notificaciones push (Enter para omitir): " CORREO; fi
    poner VAPID_SUBJECT "mailto:${CORREO:-sistemas@example.com}"
fi
[ -n "${NUEVO:-}" ] && ok ".env creado (permisos 600)" || ok ".env existente conservado"

# Ubuntu Server viene en UTC: el respaldo de las 2:30 caería en plena tarde.
if command -v timedatectl >/dev/null && [ "$(timedatectl show -p Timezone --value 2>/dev/null)" = "Etc/UTC" ]; then
    timedatectl set-timezone "$(valor APP_TZ)" && ok "Zona horaria del servidor: $(valor APP_TZ)"
fi

# La app corre como el usuario 1000 dentro del contenedor.
mkdir -p data
chown 1000:1000 data

# ---------------------------------------------------------------- Puertos
paso "Puertos"
# Ocupado = alguien escucha ahí y no es un contenedor de esta misma instalación.
usado() { ss -Hltn "( sport = :$1 )" 2>/dev/null | grep -q .; }
nuestro() { docker compose ps --format '{{.Ports}}' 2>/dev/null | grep -qE "[:\]]$1->"; }
ocupado() { usado "$1" && ! nuestro "$1"; }
TOMADOS=" "
# elegir VARIABLE forzado candidatos...: el que se pidió, el ya guardado o el primero libre.
elegir() {
    local var=$1 forzado=$2 puerto="" guardado candidato
    shift 2
    guardado="$(valor "$var")"
    if [ -n "$forzado" ]; then puerto="$forzado"
    elif [ -n "$guardado" ]; then puerto="$guardado"
    else
        for candidato in "$@"; do
            if ! ocupado "$candidato" && [[ "$TOMADOS" != *" $candidato "* ]]; then puerto="$candidato"; break; fi
        done
        [ -n "$puerto" ] || falla "No encontré un puerto libre para $var entre: $*"
    fi
    [[ "$puerto" =~ ^[0-9]+$ ]] || falla "$var: \"$puerto\" no es un puerto."
    if ocupado "$puerto"; then
        ss -Hltnp "( sport = :$puerto )" >&2 || true
        falla "El puerto $puerto ($var) ya lo usa otro programa (arriba). Elige otro con --puerto-http / --puerto-https."
    fi
    if [ -n "$guardado" ] && [ "$guardado" != "$puerto" ]; then aviso "$var cambia de $guardado a $puerto."; fi
    poner "$var" "$puerto"
    TOMADOS="$TOMADOS$puerto "
    printf -v "$var" '%s' "$puerto"
}
# En WSL, el 80 y el 443 de Windows suelen ser de otra app: se empieza por 8081 y 8443.
if [ -n "$WSL" ]; then
    elegir HTTP_PORT "$HTTP_ARG" 8081 8082 8083 8090 8091
    elegir HTTPS_PORT "$HTTPS_ARG" 8443 8444 8445 9443 9444
else
    elegir HTTP_PORT "$HTTP_ARG" 80 8081 8082 8083 8090
    elegir HTTPS_PORT "$HTTPS_ARG" 443 8443 8444 8445 9443
fi
elegir MANAGER_PORT "" 8444 8445 9444 9445 9446
elegir EVOLUTION_PORT "" 8080 18080 18081 18082 28080
ok "Para los usuarios: $HTTP_PORT (HTTP, sólo para bajar el certificado) y $HTTPS_PORT (HTTPS)"
ok "Panel de Evolution (WhatsApp) en la red: $MANAGER_PORT (HTTPS); sólo desde el servidor: $EVOLUTION_PORT"
SUFIJO=""
[ "$HTTPS_PORT" = 443 ] || SUFIJO=":$HTTPS_PORT"
SUFIJO_HTTP=""
[ "$HTTP_PORT" = 80 ] || SUFIJO_HTTP=":$HTTP_PORT"

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
    ufw allow OpenSSH >/dev/null
    ufw allow "$HTTP_PORT/tcp" >/dev/null
    ufw allow "$HTTPS_PORT/tcp" >/dev/null
    ufw allow "$MANAGER_PORT/tcp" >/dev/null
    ok "Firewall (ufw): abiertos 22, $HTTP_PORT, $HTTPS_PORT y $MANAGER_PORT"
fi

# ---------------------------------------------------------------- Servicios
paso "Construyendo y levantando los servicios (la primera vez tarda unos minutos)"
docker compose up -d --build --remove-orphans
docker image prune -f >/dev/null 2>&1 || true

paso "Esperando a que la app responda"
for i in $(seq 1 60); do
    estado="$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q app)" 2>/dev/null || true)"
    [ "$estado" = "healthy" ] && break
    sleep 3
done
[ "$estado" = "healthy" ] || { docker compose logs --tail 40 app; falla "La app no arrancó. Arriba están sus últimos registros."; }
ok "App en línea"

# Caddy crea su autoridad certificadora al arrancar.
for i in $(seq 1 30); do
    docker compose exec -T caddy test -f /data/caddy/pki/authorities/local/root.crt 2>/dev/null && break
    sleep 2
done
docker compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > bitacora-ca.crt \
    || falla "Caddy no generó el certificado. Revisa: docker compose logs caddy"
chmod 644 bitacora-ca.crt
HUELLA="$(openssl x509 -in bitacora-ca.crt -noout -fingerprint -sha256 | cut -d= -f2)"
# Se conecta directo al puerto local: en WSL, la IP de Windows no reenvía nada hasta correr el script de Windows.
if curl -fsS --cacert bitacora-ca.crt --connect-to "$SERVER_IP:$HTTPS_PORT:127.0.0.1:$HTTPS_PORT" "https://$SERVER_IP$SUFIJO/api/health" >/dev/null 2>&1; then
    ok "HTTPS verificado con el certificado local"
else
    aviso "No pude comprobar https://$SERVER_IP$SUFIJO desde el propio servidor; revisa: docker compose logs caddy"
fi

# ---------------------------------------------------------------- Primer administrador
paso "Administrador"
USUARIOS="$(docker compose exec -T app node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('/data/bitacora.db',{readOnly:true});console.log(d.prepare('SELECT count(*) n FROM users').get().n)" 2>/dev/null | tr -d '\r' || echo "?")"
if [ "$USUARIOS" = "0" ]; then
    SALIDA="$(docker compose exec -T app node dist/scripts/createAdmin.js "$ADMIN_USER" "$ADMIN_NAME")"
    CLAVE="$(echo "$SALIDA" | sed -n 's/^Contraseña: \([^ ]*\).*/\1/p')"
    ok "Súper administrador creado"
else
    ok "Ya hay $USUARIOS usuario(s); no se crea otro"
fi

# ---------------------------------------------------------------- Catálogos
paso "Catálogos"
CATEGORIAS="$(docker compose exec -T app node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('/data/bitacora.db',{readOnly:true});console.log(d.prepare('SELECT count(*) n FROM categories').get().n)" 2>/dev/null | tr -d '\r' || echo "?")"
if [ "$CATEGORIAS" = "0" ]; then
    # Base nueva: categorías, acciones y departamentos de Lavandería, y los clientes de data/clientes.json si está.
    docker compose exec -T app node dist/scripts/seedCatalogs.js | sed 's/^/    /'
    [ -f data/clientes.json ] || aviso "Sin data/clientes.json: los clientes se agregan en Configuración, o copia el archivo y corre: docker compose exec app node dist/scripts/seedCatalogs.js"
else
    ok "Ya hay catálogos; no se tocan. Para completar: docker compose exec app node dist/scripts/seedCatalogs.js"
fi

# ---------------------------------------------------------------- Respaldo diario
paso "Respaldo diario"
cat > /etc/cron.d/bitacora <<EOF
# Respaldo diario de la Bitácora y de la sesión de WhatsApp (instalado por deploy/instalar.sh).
30 2 * * * root $DIR/deploy/respaldar.sh >> /var/log/bitacora-respaldo.log 2>&1
EOF
chmod 644 /etc/cron.d/bitacora
ok "Todos los días a las 2:30 en /var/backups/bitacora (se guardan 14)"

# ---------------------------------------------------------------- Resumen
cat <<EOF

$(printf '\033[1;32m')Listo.$(printf '\033[0m')

  App:              https://$SERVER_IP$SUFIJO
  Certificado:      http://$SERVER_IP$SUFIJO_HTTP/certificado.crt   (instalarlo una vez en cada dispositivo)
  Huella SHA-256:   $HUELLA
  Panel WhatsApp:   https://$SERVER_IP:$MANAGER_PORT/manager   (llave: EVOLUTION_API_KEY en .env)
EOF
if [ -n "${CLAVE:-}" ]; then
    cat <<EOF

  Usuario:          $ADMIN_USER
  Contraseña:       $CLAVE      <- anótala ahora, no se vuelve a mostrar
EOF
fi
if [ -n "$WSL" ]; then
    # Una copia en C:\ProgramData\Bitacora: Windows la puede ejecutar aunque WSL esté apagado.
    PS_ARGS="-Carpeta $DIR"
    [ -n "${WSL_DISTRO_NAME:-}" ] && PS_ARGS="$PS_ARGS -Distro $WSL_DISTRO_NAME"
    if mkdir -p /mnt/c/ProgramData/Bitacora 2>/dev/null && cp deploy/windows/bitacora-red.ps1 /mnt/c/ProgramData/Bitacora/ 2>/dev/null; then
        PS_RUTA='C:\ProgramData\Bitacora\bitacora-red.ps1'
    else
        PS_RUTA="\\\\wsl.localhost\\${WSL_DISTRO_NAME:-Ubuntu}$(echo "$DIR" | tr '/' '\\')\\deploy\\windows\\bitacora-red.ps1"
    fi
    cat <<FIN

  $(printf '\033[1;33m')Falta un paso en Windows$(printf '\033[0m'), en PowerShell como administrador, para que la red local llegue a WSL:

    powershell -ExecutionPolicy Bypass -File $PS_RUTA $PS_ARGS
        revisa cómo está el reenvío de puertos, sin cambiar nada
    powershell -ExecutionPolicy Bypass -File $PS_RUTA $PS_ARGS -Aplicar
        reenvía $HTTP_PORT, $HTTPS_PORT y $MANAGER_PORT a WSL y los abre en el firewall (no toca los de otras apps)
FIN
fi
cat <<EOF

  Siguiente paso: entra como administrador, ve a Configuración > WhatsApp > Enlazar teléfono
  y escanea el QR con el teléfono del sistema. Detalles en deploy/RUNBOOK.md.
EOF
