#!/usr/bin/env bash
# Respalda la Bitácora (base y archivos) y la sesión de WhatsApp de Evolution.
#
#   sudo ./deploy/respaldar.sh                 # a /var/backups/bitacora
#   sudo ./deploy/respaldar.sh /mnt/usb        # a otra carpeta
#
# El cron que instala instalar.sh lo corre cada noche y conserva los últimos 14.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"
DESTINO="${1:-/var/backups/bitacora}"
CONSERVAR="${CONSERVAR:-14}"
FECHA="$(date +%Y%m%d-%H%M)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"; rm -f data/.respaldo.db' EXIT

mkdir -p "$DESTINO"
chmod 700 "$DESTINO"

# Copia consistente aunque la app esté escribiendo.
docker compose exec -T app node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('/data/bitacora.db');d.exec(\"VACUUM INTO '/data/.respaldo.db'\");d.close()"
mv data/.respaldo.db "$TMP/bitacora.db"

# Sesión de WhatsApp: sin esto habría que volver a escanear el QR.
docker compose exec -T postgres pg_dump -U evolution evolution | gzip > "$TMP/evolution.sql.gz"
docker compose exec -T evolution tar -C /evolution/instances -czf - . > "$TMP/evolution-instancias.tgz"
cp .env "$TMP/env"

tar -C "$TMP" -czf "$DESTINO/bitacora-$FECHA.tgz" .
chmod 600 "$DESTINO/bitacora-$FECHA.tgz"

# Fotos y videos: una sola copia que sólo crece; no tiene caso repetirlas cada noche.
mkdir -p "$DESTINO/media"
if [ -d data/media ]; then
    if command -v rsync >/dev/null; then rsync -a data/media/ "$DESTINO/media/"; else cp -a data/media/. "$DESTINO/media/"; fi
fi

ls -1t "$DESTINO"/bitacora-*.tgz | tail -n +"$((CONSERVAR + 1))" | xargs -r rm -f
echo "$(date '+%F %T') respaldo $DESTINO/bitacora-$FECHA.tgz ($(du -h "$DESTINO/bitacora-$FECHA.tgz" | cut -f1))"
