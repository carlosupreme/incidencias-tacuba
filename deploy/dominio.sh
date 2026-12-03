#!/usr/bin/env bash
# Pone la Bitácora en un dominio propio con certificado de Let's Encrypt.
#
#   ./deploy/dominio.sh --dominio bitacora.ejemplo.com                           # DNS en cualquier lado (cPanel, etc.)
#   ./deploy/dominio.sh --dominio bitacora.ejemplo.com --token-cloudflare TOKEN   # DNS en Cloudflare
#   ./deploy/dominio.sh --revisar        # cómo está el dominio y su certificado
#   ./deploy/dominio.sh --quitar         # vuelve a entrar sólo por IP
#
# El certificado se valida por DNS: no hay que abrir el servidor a internet ni
# usar el puerto 80 (que puede ser de otra app). El dominio apunta a la IP local
# del servidor, así que sólo abre dentro de la red, igual que hoy, pero los
# teléfonos y computadoras confían en él sin instalar nada.
#
# Dos formas de validar:
#   - acme-dns (si no hay Cloudflare): quien administra el DNS agrega una sola vez
#     un registro A y un CNAME de _acme-challenge; el script dice cuáles.
#   - Cloudflare: con un token (Zone > Zone > Read y Zone > DNS > Edit) el script
#     crea el registro solo.
# Se corre como el dueño de la instalación (no necesita sudo) y se puede repetir.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"

DOMINIO="" TOKEN="${CF_API_TOKEN:-}" PUERTO="" ACCION="alta" METODO="" ACMEDNS_URL="https://auth.acme-dns.io"
while [ $# -gt 0 ]; do
    case "$1" in
        --dominio) DOMINIO="$2"; shift 2 ;;
        --token-cloudflare) TOKEN="$2"; shift 2 ;;
        --puerto) PUERTO="$2"; shift 2 ;;
        --metodo) METODO="$2"; shift 2 ;;
        --acme-dns-url) ACMEDNS_URL="$2"; shift 2 ;;
        --revisar) ACCION="revisar"; shift ;;
        --quitar) ACCION="quitar"; shift ;;
        -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
        *) echo "Opción desconocida: $1" >&2; exit 1 ;;
    esac
done

paso() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
ok() { printf '    \033[32m✓\033[0m %s\n' "$*"; }
aviso() { printf '    \033[33m!\033[0m %s\n' "$*"; }
falla() { printf '\n\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }
interactivo() { [ -t 0 ]; }

[ -f .env ] || falla "No hay .env: primero instala con deploy/instalar.sh."
[ -w .env ] || falla "No puedo escribir .env. Córrelo como el dueño de la instalación ($(stat -c %U .env)) o con sudo."
docker compose version >/dev/null 2>&1 || falla "No puedo usar docker. ¿Este usuario está en el grupo docker?"
command -v python3 >/dev/null || falla "Falta python3."
valor() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- || true; }
poner() {
    local valor_escapado
    valor_escapado="$(printf '%s' "$2" | sed 's/[|&\\]/\\&/g')"
    if grep -qE "^$1=" .env; then sed -i "s|^$1=.*|$1=$valor_escapado|" .env; else echo "$1=$2" >> .env; fi
}
borrar() { sed -i "/^$1=/d" .env; }

SERVER_IP="$(valor SERVER_IP)"
HTTPS_PORT="$(valor HTTPS_PORT)"; HTTPS_PORT="${HTTPS_PORT:-443}"
MANAGER_PORT="$(valor MANAGER_PORT)"; MANAGER_PORT="${MANAGER_PORT:-8444}"
IMAGEN="bitacora-caddy:dns"
SITIO="caddy.d/dominio.caddy"
WSL=""
grep -qi microsoft /proc/version 2>/dev/null && WSL=1

# PowerShell de Windows desde WSL, para el reenvío de puertos. Prueba los sockets de interop hasta dar con uno vivo.
POWERSHELL=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe
windows() {
    [ -n "$WSL" ] && [ -x "$POWERSHELL" ] || return 1
    if [ -z "${WSL_INTEROP:-}" ] || ! (cd /mnt/c && timeout 15 "$POWERSHELL" -NoProfile -Command "exit 0" >/dev/null 2>&1); then
        local socket
        for socket in $(ls -t /run/WSL/*_interop 2>/dev/null); do
            export WSL_INTEROP="$socket"
            (cd /mnt/c && timeout 15 "$POWERSHELL" -NoProfile -Command "exit 0" >/dev/null 2>&1) && break
            unset WSL_INTEROP
        done
        [ -n "${WSL_INTEROP:-}" ] || return 1
    fi
    (cd /mnt/c && timeout 240 "$POWERSHELL" -NoProfile -ExecutionPolicy Bypass "$@" 2>&1 | tr -d '\r')
}
reenvio_windows() {
    [ -n "$WSL" ] || return 0
    paso "Reenvío de puertos en Windows"
    if mkdir -p /mnt/c/ProgramData/Bitacora 2>/dev/null && cp deploy/windows/bitacora-red.ps1 /mnt/c/ProgramData/Bitacora/ 2>/dev/null \
        && windows -File 'C:\ProgramData\Bitacora\bitacora-red.ps1' -Aplicar -Carpeta "$DIR" | sed -n '/== Aplicando/,$p' | sed 's/^/  /'; then
        return 0
    fi
    aviso "No pude correr PowerShell de Windows desde aquí. En Windows, PowerShell como administrador:"
    printf '      powershell -ExecutionPolicy Bypass -File C:\\ProgramData\\Bitacora\\bitacora-red.ps1 -Carpeta %s -Aplicar\n' "$DIR"
}

# Cuál es la IP pública del registro (Cloudflare DoH) y cuál ve la red local.
ip_publica() { curl -fsS -m 10 -H 'accept: application/dns-json' "https://1.1.1.1/dns-query?name=$1&type=A" 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin); print(next((a["data"] for a in d.get("Answer", []) if a.get("type") == 1), ""))' 2>/dev/null || true; }
ip_local() { getent ahostsv4 "$1" 2>/dev/null | awk 'NR==1 {print $1}'; }
cname_publico() { curl -fsS -m 10 -H 'accept: application/dns-json' "https://1.1.1.1/dns-query?name=$1&type=CNAME" 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin); print(next((a["data"].rstrip(".") for a in d.get("Answer", []) if a.get("type") == 5), ""))' 2>/dev/null || true; }

# Llamadas a la API de Cloudflare. El token va por variable de entorno, nunca en la línea de comandos.
cloudflare() {
    CF_TOKEN="$TOKEN" python3 - "$@" <<'PY'
import json, os, sys, urllib.request, urllib.error

API = "https://api.cloudflare.com/client/v4"
HEADERS = {"Authorization": "Bearer " + os.environ["CF_TOKEN"], "Content-Type": "application/json"}

def call(method, path, body=None):
    request = urllib.request.Request(API + path, method=method, headers=HEADERS, data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        try:
            return json.load(error)
        except Exception:
            return {"success": False, "errors": [{"message": f"HTTP {error.code}"}]}
    except Exception as error:
        return {"success": False, "errors": [{"message": str(error)}]}

def errors(answer):
    return "; ".join(e.get("message", "") for e in answer.get("errors", [])) or "respuesta inesperada"

action = sys.argv[1]
if action == "verificar":
    answer = call("GET", "/user/tokens/verify")
    if answer.get("success") and answer.get("result", {}).get("status") == "active":
        print("ok")
    else:
        print("El token no sirve: " + errors(answer))
        sys.exit(1)
elif action == "registro":
    name, ip = sys.argv[2], sys.argv[3]
    labels = name.split(".")
    zone = None
    for i in range(len(labels) - 1):
        candidate = ".".join(labels[i:])
        answer = call("GET", f"/zones?name={candidate}")
        if answer.get("success") and answer.get("result"):
            zone = answer["result"][0]
            break
        if not answer.get("success"):
            print("No pude leer las zonas (¿el token tiene Zone > Zone > Read?): " + errors(answer))
            sys.exit(1)
    if not zone:
        print(f"Ninguna zona de esta cuenta de Cloudflare contiene {name}. ¿El DNS del dominio está en Cloudflare?")
        sys.exit(1)
    records = call("GET", f"/zones/{zone['id']}/dns_records?name={name}")
    if not records.get("success"):
        print("No pude leer los registros DNS (¿el token tiene Zone > DNS > Edit?): " + errors(records))
        sys.exit(1)
    others = [r for r in records["result"] if r["type"] in ("CNAME",)]
    if others:
        print(f"{name} ya es un CNAME hacia {others[0]['content']}. Bórralo en Cloudflare o usa otro nombre.")
        sys.exit(1)
    body = {"type": "A", "name": name, "content": ip, "ttl": 300, "proxied": False, "comment": "Bitácora (red local)"}
    current = [r for r in records["result"] if r["type"] == "A"]
    if current and current[0]["content"] == ip and not current[0].get("proxied"):
        print(f"ya estaba: {name} -> {ip} (zona {zone['name']})")
    elif current:
        answer = call("PUT", f"/zones/{zone['id']}/dns_records/{current[0]['id']}", body)
        if not answer.get("success"):
            print("No pude actualizar el registro: " + errors(answer)); sys.exit(1)
        print(f"actualizado: {name} -> {ip} (antes {current[0]['content']}, zona {zone['name']})")
    else:
        answer = call("POST", f"/zones/{zone['id']}/dns_records", body)
        if not answer.get("success"):
            print("No pude crear el registro: " + errors(answer)); sys.exit(1)
        print(f"creado: {name} -> {ip} (zona {zone['name']})")
    if any(r["type"] == "AAAA" for r in records["result"]):
        print(f"AVISO: {name} también tiene un registro AAAA (IPv6); algunos equipos podrían intentar por ahí.")
PY
}

# ---------------------------------------------------------------- Revisar
if [ "$ACCION" = "revisar" ]; then
    DOMINIO="$(valor DOMAIN)"
    [ -n "$DOMINIO" ] || { echo "Sin dominio: la Bitácora se usa por IP (https://$SERVER_IP:$HTTPS_PORT)."; exit 0; }
    paso "Dominio $DOMINIO"
    PUBLICA="$(ip_publica "$DOMINIO")"; LOCAL="$(ip_local "$DOMINIO")"
    [ "$PUBLICA" = "$SERVER_IP" ] && ok "DNS público: $DOMINIO -> $PUBLICA" || aviso "DNS público: $DOMINIO -> ${PUBLICA:-(nada)}; debería ser $SERVER_IP"
    [ "$LOCAL" = "$SERVER_IP" ] && ok "Desde la red local resuelve a $LOCAL" || aviso "Desde la red local resuelve a ${LOCAL:-(nada)}; ver 'Si no abre' en deploy/RUNBOOK.md"
    if [ "$(valor DOMAIN_DNS)" = "acme-dns" ]; then
        DELEGADO="$(cname_publico "_acme-challenge.$DOMINIO")"
        [ "$DELEGADO" = "$(valor ACMEDNS_FULLDOMAIN)" ] && ok "Renovación por acme-dns: _acme-challenge.$DOMINIO -> $DELEGADO" || aviso "_acme-challenge.$DOMINIO apunta a ${DELEGADO:-(nada)}; debería ser $(valor ACMEDNS_FULLDOMAIN). Sin eso no se renueva."
    fi
    if CERT="$(echo | timeout 10 openssl s_client -connect "127.0.0.1:$HTTPS_PORT" -servername "$DOMINIO" 2>/dev/null | openssl x509 -noout -issuer -enddate 2>/dev/null)"; then
        ok "Certificado: $(echo "$CERT" | sed -n 's/^issuer=.*O = \([^,]*\).*/\1/p') — vence $(echo "$CERT" | sed -n 's/^notAfter=//p') (Caddy lo renueva solo)"
    else
        aviso "No pude leer el certificado en el puerto $HTTPS_PORT."
    fi
    if curl -fsS -m 10 --connect-to "$DOMINIO:443:127.0.0.1:$HTTPS_PORT" "https://$DOMINIO/api/health" >/dev/null 2>&1; then ok "https://$DOMINIO responde con un certificado de confianza"; else aviso "https://$DOMINIO todavía no responde con un certificado de confianza"; fi
    exit 0
fi

# ---------------------------------------------------------------- Quitar
if [ "$ACCION" = "quitar" ]; then
    DOMINIO="$(valor DOMAIN)"
    paso "Quitando el dominio ${DOMINIO:-}"
    PUERTO_DOMINIO="$(valor DOMAIN_PORT)"
    rm -f "$SITIO"
    borrar DOMAIN; borrar DOMAIN_PORT; borrar CADDY_IMAGE; borrar CF_API_TOKEN
    docker compose up -d caddy
    ok "La Bitácora vuelve a usarse sólo por IP: https://$SERVER_IP:$HTTPS_PORT"
    if [ -n "$PUERTO_DOMINIO" ] && [ "$PUERTO_DOMINIO" != "$HTTPS_PORT" ] && [ -n "$WSL" ]; then
        windows -Command "netsh interface portproxy delete v4tov4 listenport=$PUERTO_DOMINIO listenaddress=0.0.0.0" >/dev/null 2>&1 \
            && ok "Windows dejó de reenviar el $PUERTO_DOMINIO" \
            || aviso "En Windows (como administrador): netsh interface portproxy delete v4tov4 listenport=$PUERTO_DOMINIO listenaddress=0.0.0.0"
        reenvio_windows
    fi
    [ -n "$DOMINIO" ] && aviso "Los registros DNS de $DOMINIO siguen donde se crearon; bórralos ahí si ya no se usan."
    exit 0
fi

# ---------------------------------------------------------------- Alta
DOMINIO="$(printf '%s' "${DOMINIO:-$(valor DOMAIN)}" | tr 'A-Z' 'a-z' | sed 's|^https\?://||; s|/.*$||')"
if [ -z "$DOMINIO" ] && interactivo; then read -r -p "Dominio para la Bitácora (por ejemplo bitacora.tuempresa.com): " DOMINIO; fi
[[ "$DOMINIO" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || falla "\"$DOMINIO\" no parece un dominio. Ejemplo: --dominio bitacora.tuempresa.com"
[ -n "$TOKEN" ] || TOKEN="$(valor CF_API_TOKEN)"
[ -n "$SERVER_IP" ] || falla "No hay SERVER_IP en .env."
# Con token de Cloudflare se usa Cloudflare; si no, acme-dns.
METODO="${METODO:-$([ -n "$TOKEN" ] && echo cloudflare || echo acme-dns)}"

if [ "$METODO" = "cloudflare" ]; then
    [ -n "$TOKEN" ] || falla "Falta el token de Cloudflare: --token-cloudflare TOKEN (permisos Zone > Zone > Read y Zone > DNS > Edit)."
    paso "Cloudflare"
    SALIDA="$(cloudflare verificar)" || falla "$SALIDA"
    ok "Token válido"
    SALIDA="$(cloudflare registro "$DOMINIO" "$SERVER_IP")" || falla "$SALIDA"
    while IFS= read -r linea; do
        case "$linea" in AVISO:*) aviso "${linea#AVISO: }" ;; *) ok "Registro DNS $linea" ;; esac
    done <<<"$SALIDA"
    VALIDA_TLS="dns cloudflare {env.CF_API_TOKEN}"
    VALIDA_ENV=(-e "CF_API_TOKEN=$TOKEN")
    VALIDA_TEXTO="Cloudflare"
elif [ "$METODO" = "acme-dns" ]; then
    paso "acme-dns"
    if [ -z "$(valor ACMEDNS_USERNAME)" ]; then
        # Una sola vez: una cuenta que sólo puede publicar el registro de validación.
        CUENTA="$(curl -fsS -m 30 -X POST "$ACMEDNS_URL/register" 2>&1)" || falla "No pude registrarme en $ACMEDNS_URL: $CUENTA"
        LEIDO="$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print(d["username"]); print(d["password"]); print(d["subdomain"]); print(d["fulldomain"])' "$CUENTA" 2>/dev/null)" \
            || falla "Respuesta inesperada de $ACMEDNS_URL."
        poner ACMEDNS_USERNAME "$(sed -n 1p <<<"$LEIDO")"
        poner ACMEDNS_PASSWORD "$(sed -n 2p <<<"$LEIDO")"
        poner ACMEDNS_SUBDOMAIN "$(sed -n 3p <<<"$LEIDO")"
        poner ACMEDNS_FULLDOMAIN "$(sed -n 4p <<<"$LEIDO")"
        poner ACMEDNS_SERVER_URL "$ACMEDNS_URL"
        chmod 600 .env
        ok "Cuenta creada en $ACMEDNS_URL (guardada en .env)"
    else
        ok "Cuenta de acme-dns ya creada ($(valor ACMEDNS_SERVER_URL))"
    fi
    DESTINO="$(valor ACMEDNS_FULLDOMAIN)"
    DELEGADO="$(cname_publico "_acme-challenge.$DOMINIO")"
    PUBLICA="$(ip_publica "$DOMINIO")"
    [ "$PUBLICA" = "$SERVER_IP" ] && ok "Registro A: $DOMINIO -> $SERVER_IP" || aviso "Registro A: $DOMINIO -> ${PUBLICA:-(no existe)}"
    if [ "$DELEGADO" != "$DESTINO" ]; then
        [ -n "$DELEGADO" ] && aviso "CNAME: _acme-challenge.$DOMINIO apunta a $DELEGADO, no a $DESTINO"
        ZONA_NOMBRE="${DOMINIO%%.*}"
        cat <<EOF

  $(printf '\033[1;33m')Falta que quien administra el DNS agregue estos registros$(printf '\033[0m') (una sola vez):

    Tipo    Nombre                           Valor
    A       $DOMINIO      $SERVER_IP
    CNAME   _acme-challenge.$DOMINIO      $DESTINO

  En cPanel (Zone Editor) el nombre se escribe sin el dominio: "$ZONA_NOMBRE" y "_acme-challenge.$ZONA_NOMBRE".
  TTL de 300 si se puede. Cuando estén, vuelve a correr este mismo comando.
EOF
        exit 0
    fi
    ok "CNAME: _acme-challenge.$DOMINIO -> $DESTINO"
    [ "$PUBLICA" = "$SERVER_IP" ] || aviso "Sin el registro A nadie podrá abrir $DOMINIO; el certificado sí se puede sacar ya."
    # {$VAR} se sustituye al leer la configuración; este módulo no entiende {env.VAR}.
    VALIDA_TLS="dns acmedns {
			username {\$ACMEDNS_USERNAME}
			password {\$ACMEDNS_PASSWORD}
			subdomain {\$ACMEDNS_SUBDOMAIN}
			server_url {\$ACMEDNS_SERVER_URL}
		}"
    VALIDA_ENV=(-e "ACMEDNS_USERNAME=$(valor ACMEDNS_USERNAME)" -e "ACMEDNS_PASSWORD=$(valor ACMEDNS_PASSWORD)" -e "ACMEDNS_SUBDOMAIN=$(valor ACMEDNS_SUBDOMAIN)" -e "ACMEDNS_SERVER_URL=$(valor ACMEDNS_SERVER_URL)")
    VALIDA_TEXTO="acme-dns"
else
    falla "--metodo: \"$METODO\" no existe; usa cloudflare o acme-dns."
fi

paso "Configuración"
poner DOMAIN "$DOMINIO"
poner DOMAIN_DNS "$METODO"
[ "$METODO" = "cloudflare" ] && poner CF_API_TOKEN "$TOKEN"
poner CADDY_IMAGE "$IMAGEN"
if [ -n "$WSL" ]; then
    # En WSL el 443 de Windows se reenvía al HTTPS de la Bitácora, para que la dirección no lleve puerto.
    PUERTO="${PUERTO:-$(valor DOMAIN_PORT)}"; PUERTO="${PUERTO:-443}"
    [[ "$PUERTO" =~ ^[0-9]+$ ]] || falla "--puerto: \"$PUERTO\" no es un puerto."
    poner DOMAIN_PORT "$PUERTO"
elif [ -n "$PUERTO" ]; then
    aviso "--puerto sólo aplica en WSL; aquí la app sigue en el puerto $HTTPS_PORT."
fi
ok "Guardado en .env (las credenciales quedan ahí, con permisos 600: Caddy las usa para renovar)"
chmod 600 .env

if ! docker run --rm "$IMAGEN" caddy list-modules 2>/dev/null | grep -q "dns.providers.$([ "$METODO" = cloudflare ] && echo cloudflare || echo acmedns)"; then
    echo "    Construyendo Caddy con los módulos de DNS (la primera vez tarda uno o dos minutos)…"
    docker build -q -t "$IMAGEN" deploy/caddy >/dev/null || falla "No se pudo construir la imagen de Caddy."
fi
ok "Imagen de Caddy con validación por $VALIDA_TEXTO lista"

mkdir -p caddy.d
TEMPORAL="$(mktemp)"
cat > "$TEMPORAL" <<EOF
# Generado por deploy/dominio.sh — no se sube a git. Para quitarlo: ./deploy/dominio.sh --quitar
# Certificado de Let's Encrypt validado por DNS ($VALIDA_TEXTO): no necesita abrir nada a internet.
(certificado_dominio) {
	tls {
		$VALIDA_TLS
		resolvers 1.1.1.1 1.0.0.1
	}
}

https://$DOMINIO {
	import certificado_dominio
	encode zstd gzip
	reverse_proxy app:3000 {
		flush_interval -1
	}
}

# Panel de Evolution (WhatsApp), con el mismo certificado.
https://$DOMINIO:8444 {
	import certificado_dominio
	encode zstd gzip
	reverse_proxy evolution:8080
}
EOF
# Se valida antes de tocar el Caddy que está corriendo.
if ! VALIDACION="$(docker run --rm -e "SERVER_IP=$SERVER_IP" -e "HTTPS_PORT=$HTTPS_PORT" "${VALIDA_ENV[@]}" \
        -v "$DIR/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$TEMPORAL:/etc/caddy/sites/dominio.caddy:ro" \
        "$IMAGEN" caddy validate --config /etc/caddy/Caddyfile 2>&1)"; then
    rm -f "$TEMPORAL"
    echo "$VALIDACION" | tail -5 >&2
    falla "La configuración del dominio no es válida; no se cambió nada en Caddy."
fi
mv "$TEMPORAL" "$SITIO"
chmod 644 "$SITIO"
ok "Sitio $DOMINIO configurado ($SITIO)"

paso "Aplicando y pidiendo el certificado"
docker compose up -d caddy 2>&1 | grep -vE '^ *$' | sed 's/^/    /' | tail -3
# Si Caddy ya corría, no se recrea: se le pide releer la configuración (o se reinicia si no puede).
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || docker compose restart caddy >/dev/null 2>&1
for i in $(seq 1 36); do
    curl -fsS -m 10 --connect-to "$DOMINIO:443:127.0.0.1:$HTTPS_PORT" "https://$DOMINIO/api/health" >/dev/null 2>&1 && { CERT_OK=1; break; }
    sleep 5
done
if [ -n "${CERT_OK:-}" ]; then
    ok "Certificado de Let's Encrypt obtenido: https://$DOMINIO responde con un certificado de confianza"
else
    docker compose logs --since 3m caddy 2>&1 | grep -iE "error|$DOMINIO" | tail -8 | sed 's/^/    /' >&2
    falla "Todavía no hay certificado para $DOMINIO (arriba, lo que dijo Caddy). Puedes volver a correr este script: retoma."
fi

reenvio_windows

paso "Resolución dentro de la red"
LOCAL="$(ip_local "$DOMINIO")"
if [ "$LOCAL" = "$SERVER_IP" ]; then
    ok "$DOMINIO resuelve a $SERVER_IP desde la red"
else
    aviso "Desde este servidor $DOMINIO resuelve a ${LOCAL:-(nada)}. Si es nada, puede ser que el DNS aún no propaga (unos minutos)"
    aviso "o que el router bloquea nombres públicos que apuntan a IPs locales (protección DNS rebinding). Ver deploy/RUNBOOK.md."
fi

SUFIJO=""
if [ -n "$WSL" ]; then [ "$(valor DOMAIN_PORT)" = 443 ] || SUFIJO=":$(valor DOMAIN_PORT)"; else [ "$HTTPS_PORT" = 443 ] || SUFIJO=":$HTTPS_PORT"; fi
cat <<EOF

$(printf '\033[1;32m')Listo.$(printf '\033[0m')

  App:              https://$DOMINIO$SUFIJO
  Panel WhatsApp:   https://$DOMINIO:$MANAGER_PORT/manager
  Por IP (sigue):   https://$SERVER_IP:$HTTPS_PORT

  Con el dominio ya no hace falta instalar el certificado en los dispositivos.
  Al cambiar de dirección, cada persona entra de nuevo con su usuario, vuelve a activar
  las notificaciones en Mi cuenta y, si la tenía instalada, reinstala la app desde la nueva dirección.
EOF
