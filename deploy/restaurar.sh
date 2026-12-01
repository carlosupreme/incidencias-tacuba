#!/usr/bin/env bash
# Restaura un respaldo hecho con respaldar.sh. REEMPLAZA los datos actuales.
#
#   sudo ./deploy/restaurar.sh /var/backups/bitacora/bitacora-20261127-0230.tgz
#
# Sirve también para mudarse de servidor: instala primero con instalar.sh y luego restaura.
# Las fotos y videos se toman de la carpeta media/ que está junto al archivo, si existe.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"
[ "$(id -u)" -eq 0 ] || exec sudo bash "$0" "$@"

ARCHIVO="${1:-}"
[ -f "$ARCHIVO" ] || { sed -n '2,7p' "$0"; exit 1; }
ARCHIVO="$(realpath "$ARCHIVO")"
if [ "${2:-}" != "--si" ]; then
    read -r -p "Esto reemplaza la base, la sesión de WhatsApp y los archivos actuales con $(basename "$ARCHIVO"). Escribe RESTAURAR para seguir: " RESPUESTA
    [ "$RESPUESTA" = "RESTAURAR" ] || { echo "Cancelado."; exit 1; }
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
tar -xzf "$ARCHIVO" -C "$TMP"
[ -f "$TMP/bitacora.db" ] || { echo "El archivo no parece un respaldo de la Bitácora." >&2; exit 1; }

echo "==> Deteniendo la app y Evolution"
docker compose stop app evolution caddy
docker compose up -d postgres redis

# Copia de lo que había, por si acaso.
ANTES="data/antes-de-restaurar-$(date +%Y%m%d-%H%M)"
mkdir -p "$ANTES"
mv data/bitacora.db* "$ANTES"/ 2>/dev/null || true

echo "==> Base de la Bitácora"
cp "$TMP/bitacora.db" data/bitacora.db
MEDIA="$(dirname "$ARCHIVO")/media"
if [ -d "$MEDIA" ]; then
    echo "==> Fotos y videos"
    mkdir -p data/media
    if command -v rsync >/dev/null; then rsync -a "$MEDIA"/ data/media/; else cp -a "$MEDIA"/. data/media/; fi
fi
chown -R 1000:1000 data

echo "==> Sesión de WhatsApp (Evolution)"
for i in $(seq 1 30); do docker compose exec -T postgres pg_isready -U evolution >/dev/null 2>&1 && break; sleep 2; done
docker compose exec -T postgres psql -q -U evolution -d postgres -c "DROP DATABASE IF EXISTS evolution WITH (FORCE)" -c "CREATE DATABASE evolution OWNER evolution"
gunzip -c "$TMP/evolution.sql.gz" | docker compose exec -T postgres psql -q -U evolution -d evolution >/dev/null
docker compose run --rm --no-deps -T --entrypoint sh evolution -c 'rm -rf /evolution/instances/* && tar -xzf - -C /evolution/instances' < "$TMP/evolution-instancias.tgz"

echo "==> Levantando todo"
docker compose up -d
echo "Listo. Lo que había antes quedó en $DIR/$ANTES"
