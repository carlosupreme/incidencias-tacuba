#!/usr/bin/env bash
# Desde tu computadora: empaqueta el proyecto, lo copia al servidor por SSH y corre el instalador.
#
#   ./deploy/publicar.sh usuario@192.168.1.50
#   ./deploy/publicar.sh usuario@192.168.1.50 /opt/bitacora
#
# No copia .env, data/ ni los datos de demostración: lo del servidor se queda como está.
set -euo pipefail

[ $# -ge 1 ] || { sed -n '2,7p' "$0"; exit 1; }
SERVIDOR="$1"
CARPETA="${2:-/opt/bitacora}"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PAQUETE="$(mktemp -d)/bitacora.tgz"

tar -C "$DIR" -czf "$PAQUETE" \
    --exclude='./.env' --exclude='./data' --exclude='./data-demo' --exclude='./demo' \
    --exclude='node_modules' --exclude='./frontend/dist' --exclude='./backend/dist' \
    --exclude='./bitacora-ca.crt' --exclude='*.antes-de-*' \
    .
echo "Paquete: $(du -h "$PAQUETE" | cut -f1)"

scp "$PAQUETE" "$SERVIDOR:/tmp/bitacora.tgz"
# -t para que el instalador pueda preguntar la llave de OpenAI y sudo su contraseña.
ssh -t "$SERVIDOR" "sudo mkdir -p '$CARPETA' && sudo tar -xzf /tmp/bitacora.tgz -C '$CARPETA' && rm -f /tmp/bitacora.tgz && sudo bash '$CARPETA/deploy/instalar.sh'"
rm -f "$PAQUETE"
