# 06. Infraestructura: Docker, Caddy y red

## Docker Compose

Todo el sistema se define en `docker-compose.yml`, en la raíz del repositorio. Los comandos se corren **dentro de la carpeta de la instalación**, que en Tacuba es `/home/administrador/incidencias`.

| Servicio | Imagen | Puertos publicados | Datos persistentes |
|---|---|---|---|
| `app` | `bitacora-app`, que se construye con el `Dockerfile` | Ninguno: sólo la alcanza Caddy | `./data:/data` (base y archivos) |
| `caddy` | `${CADDY_IMAGE:-caddy:2}` | `${HTTP_PORT}:80`, `${HTTPS_PORT}:443`, `${MANAGER_PORT}:8444` | Volúmenes `caddy_data` (certificados y autoridad local) y `caddy_config` |
| `evolution` | `evoapicloud/evolution-api:v2.3.7` | `127.0.0.1:${EVOLUTION_PORT}:8080` (sólo desde el servidor) | Volumen `evolution_instances` (sesión) |
| `postgres` | `postgres:15` | Ninguno | Volumen `postgres_data` |
| `redis` | `redis:7` | Ninguno | Volumen `redis_data` |

- **Reinicio:** todos tienen `restart: unless-stopped`, así que arrancan solos con Docker.
- **Registros:** se rotan con un máximo de 3 archivos de 10 MB por servicio (bloque `x-logs`).
- **Red interna:** los contenedores se hablan por nombre (`app:3000`, `evolution:8080`, `postgres:5432`, `redis:6379`) en la red privada que crea Compose.

### Imagen de la app (`Dockerfile`)

Construcción en tres etapas:

1. **`web`** (`node:24-slim`): `npm ci` y `npm run build` del frontend. Corre el chequeo de tipos de la app y del service worker, compila con Vite y genera `sw.js` con la lista de archivos a guardar.
2. **`api`** (`node:24-slim`): `npm ci`, `npm run build` del backend (TypeScript → `backend/dist`) y `npm prune --omit=dev`.
3. **Final** (`node:24-slim`):
   - copia `backend/dist`, las dependencias de producción y la PWA compilada (en `/app/web`);
   - corre como el usuario `node` (uid 1000) con `NODE_ENV=production`, `DATA_DIR=/data`, `WEB_DIR=/app/web` y `PORT=3000`;
   - tiene **healthcheck** cada 30 s contra `http://127.0.0.1:3000/api/health`.

Por eso la carpeta `data/` del servidor pertenece al uid 1000 (`chown 1000:1000 data`).

### Comandos frecuentes

```bash
docker compose ps                         # estado y salud de cada servicio
docker compose logs -f --tail 100 app     # registros (también: caddy, evolution, postgres)
docker compose restart app                # reiniciar un servicio
docker compose up -d                      # levantar lo que falte o aplicar cambios del .env
docker compose up -d --build              # reconstruir la app (lo hace el actualizador)
docker compose down                       # detener todo (los datos se conservan)
docker compose exec app sh                # entrar al contenedor de la app
docker system df && docker image prune -f # espacio de Docker y limpieza de imágenes viejas
```

> `docker compose down -v` **borra los volúmenes**: la sesión de WhatsApp, la base de Evolution y los certificados. No se usa salvo que se quiera empezar de cero.

## Variables de entorno (`.env`)

Vive en la raíz de la instalación, con permisos 600, y **no está en git**. El instalador lo crea y lo completa. Las variables marcadas como secreto no deben compartirse (documento 14).

| Variable | Ejemplo (Tacuba) | Qué es |
|---|---|---|
| `SERVER_IP` | `192.168.3.97` | IP por la que entran los usuarios. En WSL es la de **Windows**. Se usa para el certificado local |
| `HTTP_PORT` | `8081` | HTTP de Caddy: sirve `/certificado.crt` y redirige a HTTPS |
| `HTTPS_PORT` | `8443` | HTTPS de la app por IP |
| `MANAGER_PORT` | `8444` | HTTPS del panel de Evolution |
| `EVOLUTION_PORT` | `18080` | Evolution sólo en `127.0.0.1` del servidor |
| `EVOLUTION_API_KEY` | (secreto) | Llave de Evolution; la comparten la app y el panel |
| `EVOLUTION_INSTANCE` | `incidencias` | Nombre de la instancia de WhatsApp |
| `POSTGRES_PASSWORD` | (secreto) | Base de Evolution. **No se cambia** después de instalar: rompería Evolution |
| `APP_TZ` | `America/Mexico_City` | Zona horaria de la planta |
| `AI_PROVIDER`, `OPENAI_API_KEY`, `AI_MODEL`, `AI_CHAT_MODEL`, `AI_TRANSCRIBE_MODEL`, `AI_QUIET_SECONDS` | (llave secreta) | IA (documento 05) |
| `VAPID_SUBJECT` | `mailto:…` | Contacto que exige el estándar de push |
| `DOMAIN` | `bitacora.tintoreriatacuba.com.mx` | Dominio (lo escribe `deploy/dominio.sh`) |
| `DOMAIN_DNS` | `acme-dns` | Cómo se valida el certificado: `acme-dns` o `cloudflare` |
| `DOMAIN_PORT` | `443` | Puerto de Windows que se reenvía al HTTPS de la Bitácora para entrar sin puerto |
| `CADDY_IMAGE` | `bitacora-caddy:dns` | Caddy con módulos de DNS (sólo con dominio) |
| `ACMEDNS_USERNAME`, `ACMEDNS_PASSWORD`, `ACMEDNS_SUBDOMAIN`, `ACMEDNS_FULLDOMAIN`, `ACMEDNS_SERVER_URL` | (secretos) | Cuenta de acme-dns para renovar el certificado |
| `CF_API_TOKEN` | (vacío en Tacuba) | Sólo si el DNS estuviera en Cloudflare |

Variables que fija `docker-compose.yml` para la app, sin pasar por `.env`:

- `SECURE_COOKIES=true`;
- `EVOLUTION_API_URL=http://evolution:8080`;
- `WEBHOOK_BASE_URL=http://app:3000`.

Otras que reconoce `backend/src/config.ts`:

- `SESSION_DAYS` (30);
- `WEBHOOK_TOKEN` (vacío = se genera);
- `DEMO_MODE`, `DATA_DIR`, `WEB_DIR`, `PORT` y `HOST`.

Después de editar `.env`: `docker compose up -d`. Compose recrea sólo los servicios afectados.

## Caddy

Caddy pone HTTPS delante de todo. Su configuración es el `Caddyfile` de la raíz, más lo que haya en `caddy.d/`, montado en `/etc/caddy/sites`.

### HTTPS por IP con autoridad local

```
https://{$SERVER_IP}        → tls internal → reverse_proxy app:3000 (flush_interval -1 para SSE)
https://{$SERVER_IP}:8444   → tls internal → reverse_proxy evolution:8080
http://{$SERVER_IP}         → /certificado.crt (autoridad raíz)
                              todo lo demás → https://IP:HTTPS_PORT
```

- **Autoridad local:** `tls internal` hace que Caddy cree su propia autoridad certificadora (dura 10 años) y firme un certificado para la IP, que renueva solo. Se guardan en el volumen `caddy_data` (`/data/caddy/pki/authorities/local/root.crt`).
- **Confianza:** para que un dispositivo confíe en `https://IP`, debe instalar esa autoridad una vez. Se descarga de `http://IP:HTTP_PORT/certificado.crt`, y el instalador deja una copia en `bitacora-ca.crt`. Con el dominio (documento 07) esto ya no hace falta.
- **`default_sni`:** el navegador no manda el nombre del sitio cuando se entra por IP; esta opción le dice a Caddy qué certificado presentar.
- **`http_redirect`:** en los servidores `:443` y `:8444`, quien escriba `http://IP:8443` es redirigido a `https://` en lugar de recibir un error.
- **`import sites/*`:** incluye los sitios del dominio que genera `deploy/dominio.sh` en `caddy.d/dominio.caddy`.

### Caddy con dominio

Con dominio se usa la imagen `bitacora-caddy:dns`, construida con `deploy/caddy/Dockerfile` (`xcaddy` con los módulos `caddy-dns/cloudflare` y `caddy-dns/acmedns`). Detalle en el documento 07.

Comprobar y recargar la configuración sin cortar el servicio:

```bash
docker compose exec caddy caddy validate --config /etc/caddy/Caddyfile
docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile
```

## Red en Tacuba: Windows Server + WSL2

En Tacuba, el servidor es **Windows Server**. La Bitácora corre en **Ubuntu 24.04 dentro de WSL2**, con Docker instalado en ese Ubuntu. En el mismo WSL corre otra aplicación de la empresa: **Laravel con nginx**, que usa el puerto **80**.

```
Red local ──► Windows 192.168.3.97
                 │  portproxy (netsh) + firewall "Bitacora (WSL)"
                 ├─ 443  ──► WSL:8443  (dominio, sin puerto)
                 ├─ 8081 ──► WSL:8081  (certificado local por HTTP)
                 ├─ 8443 ──► WSL:8443  (app por IP)
                 ├─ 8444 ──► WSL:8444  (panel de Evolution)
                 ├─ 2223 ──► WSL:2222  (SSH)
                 └─ 80   ──► WSL:80    (nginx / Laravel, de la otra app)
              WSL2 (Ubuntu-24.04, IP interna 172.x.x.x: CAMBIA al reiniciar)
                 ├─ Docker: caddy (8081, 8443, 8444), app, evolution,
                 │          postgres, redis  (Evolution local: 127.0.0.1:18080)
                 └─ nginx + Laravel (80)
```

WSL2 está en modo NAT: tiene una IP interna que Windows no publica. Por eso Windows reenvía cada puerto con `netsh interface portproxy`. Como la IP de WSL cambia al reiniciar, el reenvío se rehace al arrancar.

### `deploy/windows/bitacora-red.ps1`

Script de PowerShell, compatible con Windows PowerShell 5.1, que se corre **como administrador**. El instalador deja una copia en `C:\ProgramData\Bitacora\`, y el actualizador la mantiene al día.

| Uso | Qué hace |
|---|---|
| Sin opciones | Sólo revisa y explica: IP de Windows y de WSL, reenvíos (también los de otras apps), firewall, si responde por la IP de Windows y si algo lo rehace al reiniciar |
| `-Aplicar` | Lee los puertos del `.env` y reenvía `HTTP_PORT`, `HTTPS_PORT`, `MANAGER_PORT` y `DOMAIN_PORT`→`HTTPS_PORT` a la IP actual de WSL. Crea la regla de firewall "Bitacora (WSL)". **No toca** los reenvíos de otras apps; si un puerto ya es de otra, se detiene y lo dice |
| `-Aplicar -IncluirOtrasApps` | Además actualiza los reenvíos de otras apps (por ejemplo, el 80 de Laravel) que apunten a una IP vieja de WSL, con sus mismos puertos |
| `-ProgramarAlArranque` | Crea una tarea programada que al encender Windows levanta WSL, rehace el reenvío y lo mantiene encendido |
| `-Distro Ubuntu-24.04 -Carpeta /home/administrador/incidencias` | Si hay varias distribuciones o la instalación no está en `/opt/bitacora` |

**En Tacuba:**

- Ya existía una tarea programada, **"Iniciar WSL Ubuntu"**, que ejecuta `C:\Users\Administrador\iniciar-ubuntu.ps1`.
- A ese script se le agregó, al final, la llamada:

  ```powershell
  powershell -ExecutionPolicy Bypass -File C:\ProgramData\Bitacora\bitacora-red.ps1 -Aplicar -Distro Ubuntu-24.04 -Carpeta /home/administrador/incidencias
  ```

- La versión anterior del script quedó respaldada como `iniciar-ubuntu.ps1.antes-de-bitacora`.
- Al correrlo sin opciones, el script reconoce esa tarea como la que rehace el reenvío.

Revisar la red desde Windows (PowerShell como administrador):

```powershell
powershell -ExecutionPolicy Bypass -File C:\ProgramData\Bitacora\bitacora-red.ps1 -Distro Ubuntu-24.04 -Carpeta /home/administrador/incidencias
netsh interface portproxy show v4tov4      # reenvíos actuales
wsl -d Ubuntu-24.04 hostname -I            # IP actual de WSL
```

### Systemd en WSL

Para que Docker arranque solo con WSL, Ubuntu tiene systemd activo en `/etc/wsl.conf`:

```ini
[boot]
systemd=true
```

Después de cambiar ese archivo hay que correr `wsl --shutdown` en Windows.

### Convivencia con la app Laravel (nginx en el puerto 80)

- La Bitácora **no usa el puerto 80**: su HTTP está en el 8081.
- La app Laravel sigue entrando por `http://192.168.3.97` como siempre.
- **Redirección del dominio:** si alguien escribe `http://bitacora.tintoreriatacuba.com.mx` (sin `s`), la petición llega al nginx de Laravel. Para que no muestre Laravel, se agregó un bloque de nginx que sólo atiende ese nombre y redirige a HTTPS:

  ```nginx
  # /etc/nginx/sites-available/bitacora-redireccion
  # habilitado como /etc/nginx/sites-enabled/zz-bitacora-redireccion
  server {
      listen 80;
      listen [::]:80;
      server_name bitacora.tintoreriatacuba.com.mx;
      return 301 https://$host$request_uri;
  }
  ```

- **El prefijo `zz-` es importante.** nginx carga los sitios en orden alfabético. Si la configuración de Laravel no declara `default_server`, el primer sitio cargado se vuelve el predeterminado para cualquier nombre o IP. Con `zz-`, la redirección se carga al último y Laravel sigue siendo el predeterminado al entrar por IP.
- Para quitarla:

  ```bash
  sudo rm /etc/nginx/sites-enabled/zz-bitacora-redireccion && sudo nginx -t && sudo systemctl reload nginx
  ```

- Si un navegador se quedó con una redirección vieja guardada, se borra "Imágenes y archivos en caché" o se prueba en una ventana privada.

### SSH al servidor

- **Dónde escucha:** el `sshd` de WSL escucha en el **2222**. Windows reenvía su puerto **2223** al 2222 de WSL, con su regla de firewall.
- **Entrar:**

  ```bash
  ssh -p 2223 administrador@192.168.3.97
  ```

- **Configuración del cliente:** en WSL, `/etc/ssh/ssh_config` tiene `Port 2222`. Eso afecta también a las conexiones *salientes*, como git hacia GitHub. Por eso la conexión a GitHub tiene su propio bloque con `Port 22` en `~/.ssh/config` (documento 09).

## Recursos y capacidad

| Recurso | Consumo típico |
|---|---|
| RAM | App ~150 MB, Evolution ~300–500 MB, Postgres ~100 MB, Redis ~20 MB, Caddy ~30 MB |
| CPU | Casi nula en reposo. Picos al construir una versión nueva (1–3 min) y al recibir videos |
| Disco | Imágenes de Docker ~2 GB. La base, unos MB. `data/media/` crece con las fotos y videos (vigilar con `du -sh data/media`) |
| Red | Local. Salida a internet para WhatsApp, IA, push, GitHub y Let's Encrypt |

Mínimo recomendado para la máquina WSL: 2 GB de RAM libres y 20 GB de disco. WSL toma la memoria de Windows; su límite se ajusta en `%UserProfile%\.wslconfig` si hiciera falta.
