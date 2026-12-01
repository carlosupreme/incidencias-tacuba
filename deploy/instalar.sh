#!/usr/bin/env bash
# Instala o actualiza la Bitácora y Evolution API en un servidor Ubuntu.
#
#   sudo ./deploy/instalar.sh                  # primera vez o actualización
#   sudo ./deploy/instalar.sh --ip 192.168.1.50
#   sudo ./deploy/instalar.sh --admin carlos "Carlos Sosa"
#
# Se puede correr las veces que haga falta: nunca borra datos ni cambia contraseñas.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"

if [ "$(id -u)" -ne 0 ]; then exec sudo --preserve-env=OPENAI_API_KEY bash "$0" "$@"; fi

IP_ARG="" ADMIN_USER="admin" ADMIN_NAME="Administrador"
while [ $# -gt 0 ]; do
    case "$1" in
        --ip) IP_ARG="$2"; shift 2 ;;
        --admin) ADMIN_USER="$2"; ADMIN_NAME="${3:-$2}"; shift 3 ;;
        -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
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
if [ -n "$IP_ARG" ]; then
    SERVER_IP="$IP_ARG"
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

# ---------------------------------------------------------------- Firewall
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
    paso "Firewall"
    ufw allow OpenSSH >/dev/null
    ufw allow 80/tcp >/dev/null
    ufw allow 443/tcp >/dev/null
    ok "Abiertos 22, 80 y 443"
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
if curl -fsS --cacert bitacora-ca.crt "https://$SERVER_IP/api/health" >/dev/null 2>&1; then
    ok "HTTPS verificado con el certificado local"
else
    aviso "No pude comprobar https://$SERVER_IP desde el propio servidor; revisa: docker compose logs caddy"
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

  App:              https://$SERVER_IP
  Certificado:      http://$SERVER_IP/certificado.crt   (instalarlo una vez en cada dispositivo)
  Huella SHA-256:   $HUELLA
EOF
if [ -n "${CLAVE:-}" ]; then
    cat <<EOF

  Usuario:          $ADMIN_USER
  Contraseña:       $CLAVE      <- anótala ahora, no se vuelve a mostrar
EOF
fi
cat <<EOF

  Siguiente paso: entra como administrador, ve a Configuración > WhatsApp > Enlazar teléfono
  y escanea el QR con el teléfono del sistema. Detalles en deploy/RUNBOOK.md.
EOF
