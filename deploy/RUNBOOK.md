# Runbook: instalar la Bitácora en el servidor de Tacuba

Levanta en Docker la app, Evolution API (WhatsApp), Postgres, Redis y Caddy (HTTPS con certificado local). Todo se hace con un comando y se puede repetir para actualizar.

## 0. Antes de empezar

| Necesitas | Por qué |
|---|---|
| Ubuntu Server 22.04 o 24.04, con 2 GB de RAM y 20 GB libres | Docker y las fotos de los reportes |
| Acceso por SSH con un usuario que tenga `sudo` | El instalador corre como root |
| Salida a internet desde el servidor | Descargar Docker e imágenes; WhatsApp, OpenAI y push |
| **IP fija** para el servidor | El certificado y los accesos de los teléfonos van ligados a la IP |
| La llave de OpenAI (opcional) | Sin ella la app funciona con captura manual |

Para la IP fija, lo más simple es una **reserva DHCP** en el router (amarrar la MAC del servidor a una IP). Si la IP cambia, se corrige volviendo a correr el instalador (sección 6).

Comprueba el acceso desde tu computadora:

```bash
ssh usuario@IP-DEL-SERVIDOR 'lsb_release -ds && hostname -I'
```

## 1. Instalar (un comando, desde tu computadora)

En la carpeta del proyecto:

```bash
./deploy/publicar.sh usuario@IP-DEL-SERVIDOR
```

Esto empaqueta el código, lo copia por SSH a `/opt/bitacora` y corre `deploy/instalar.sh` en el servidor. Te pedirá la contraseña de `sudo`, la llave de OpenAI (Enter para omitir) y un correo de contacto para las notificaciones push.

El instalador hace, en orden:

1. Instala Docker desde el repositorio oficial, si no está.
2. Crea `/opt/bitacora/.env` con la IP detectada y contraseñas generadas al azar (permisos 600).
3. Pone el servidor en hora de México si estaba en UTC.
4. Abre los puertos 22, 80 y 443 si `ufw` está activo.
5. Construye la app y levanta los 5 servicios. La primera vez tarda de 3 a 6 minutos.
6. Comprueba que la app responda por HTTPS con el certificado local.
7. Crea el súper administrador `admin` (o el que pases con `--admin usuario "Nombre"`).
8. Programa el respaldo diario a las 2:30.

Al final muestra algo así. **Anota la contraseña**, no se vuelve a mostrar:

```
  App:              https://192.168.1.50
  Certificado:      http://192.168.1.50/certificado.crt
  Huella SHA-256:   5C:9C:CD:...:F3:8F
  Usuario:          admin
  Contraseña:       KCORuWazR2Gd
```

<details>
<summary>Sin <code>publicar.sh</code> (a mano)</summary>

```bash
# En tu computadora
tar -czf bitacora.tgz --exclude=./.env --exclude=./data --exclude=./data-demo --exclude=./demo \
    --exclude=node_modules --exclude=./frontend/dist --exclude=./backend/dist .
scp bitacora.tgz usuario@IP-DEL-SERVIDOR:/tmp/

# En el servidor
ssh usuario@IP-DEL-SERVIDOR
sudo mkdir -p /opt/bitacora && sudo tar -xzf /tmp/bitacora.tgz -C /opt/bitacora
sudo /opt/bitacora/deploy/instalar.sh
```
</details>

## 2. Certificado HTTPS en cada dispositivo (una sola vez)

Caddy firma, con su propia autoridad certificadora, un certificado para la IP del servidor. Para que el navegador confíe en él (y se pueda instalar la app y recibir notificaciones), cada dispositivo instala esa autoridad una vez:

1. Desde el dispositivo abre `http://IP-DEL-SERVIDOR/certificado.crt`. Si quieres, compara la huella SHA-256 con la que mostró el instalador.
2. Instálalo como autoridad de confianza:
   - **Android:** Ajustes > Seguridad > Cifrado y credenciales > Instalar un certificado > Certificado de CA.
   - **iPhone:** abre el perfil descargado en Ajustes, instálalo y luego actívalo en Ajustes > General > Información > Configuración de confianza de certificados.
   - **Windows:** doble clic > Instalar certificado > Equipo local > Entidades de certificación raíz de confianza.
   - **macOS:** doble clic, se abre Llaveros; en el certificado, Confiar > Siempre.
3. Abre `https://IP-DEL-SERVIDOR`. En iPhone, agrega la app a la pantalla de inicio antes de activar las notificaciones en **Mi cuenta**.

El certificado también queda en el servidor, por si prefieres copiarlo por SSH:

```bash
scp usuario@IP-DEL-SERVIDOR:/opt/bitacora/bitacora-ca.crt .
```

La autoridad dura 10 años y Caddy renueva solo el certificado del sitio. Reinstalar o cambiar de IP **no** cambia la autoridad: los dispositivos no tienen que volver a instalarla.

## 3. Primer ingreso y WhatsApp

1. Entra a `https://IP-DEL-SERVIDOR` con el usuario del paso 1 y cambia la contraseña en **Mi cuenta**.
2. **Configuración > WhatsApp > Enlazar teléfono** y escanea el QR desde el teléfono del sistema (WhatsApp > Dispositivos vinculados).
3. **Buscar grupos**, asigna cada grupo a su área y actívalo. El número debe estar dentro de cada grupo.
4. Crea a las supervisoras en **Configuración > Personas**.

## 4. Catálogos de arranque

En una base nueva, el instalador carga solo los catálogos de Lavandería con los que se armó la bitácora: 6 categorías, 8 acciones y 7 departamentos. La bandeja, las incidencias, las tareas y los usuarios quedan vacíos.

Los **clientes** no vienen en el código, porque el repositorio es público. Se leen de `data/clientes.json`, una lista de nombres (`["Hotel Uno", "Hotel Dos"]`) que no se sube a git. Para cargarlos, copia ese archivo a la carpeta `data/` del proyecto en el servidor y corre:

```bash
docker compose exec app node dist/scripts/seedCatalogs.js
```

Se puede correr las veces que haga falta: solo agrega lo que falta y nunca borra ni cambia nada. Todo se puede editar después en **Configuración, Catálogos**.

## 4b. Cargar la bitácora de Excel (opcional)

```bash
scp "Bitacora.xlsx" usuario@IP-DEL-SERVIDOR:/tmp/bitacora.xlsx
ssh usuario@IP-DEL-SERVIDOR
sudo mv /tmp/bitacora.xlsx /opt/bitacora/data/ && cd /opt/bitacora
sudo docker compose exec app node dist/scripts/importExcel.js /data/bitacora.xlsx LAV
```

Se puede repetir: los folios que ya existen se saltan. Las contraseñas temporales de las supervisoras creadas se muestran una sola vez.

## 5. Operación diaria

Todos los comandos se corren en el servidor, dentro de `/opt/bitacora`. Después de la primera instalación tu usuario puede omitir `sudo` en `docker compose` (al volver a entrar por SSH).

| Para | Comando |
|---|---|
| Ver estado | `docker compose ps` |
| Ver registros | `docker compose logs -f --tail 100 app` (o `evolution`, `caddy`) |
| Reiniciar todo | `docker compose restart` |
| Detener / levantar | `docker compose down` / `docker compose up -d` |
| Actualizar la app | Botón **Configuración → Sistema → Actualizar ahora**, o `./deploy/actualizar.sh --aplicar` (ver abajo) |
| Cambiar la llave de OpenAI | Edita `OPENAI_API_KEY` en `.env` y `docker compose up -d` |
| Restablecer la contraseña de un admin | `docker compose exec app node dist/scripts/createAdmin.js admin "Nombre"` |
| Respaldar ahora | `sudo ./deploy/respaldar.sh` |
| Ver respaldos | `ls -lh /var/backups/bitacora` y `cat /var/log/bitacora-respaldo.log` |

Los servicios arrancan solos al reiniciar el servidor.

**Panel de Evolution (WhatsApp)**: se abre desde la red en `https://IP-DEL-SERVIDOR:8444/manager`, por HTTPS y con el mismo certificado que la app. El puerto lo elige el instalador (`MANAGER_PORT` en `.env`). Al entrar pide dos datos:
- **Server URL:** esa misma dirección, sin `/manager`.
- **API Key:** el valor de `EVOLUTION_API_KEY` en `.env` (`grep EVOLUTION_API_KEY .env`).

Esa llave controla el WhatsApp del sistema: dásela solo a quien administre la conexión. Dentro del propio servidor también responde en `http://127.0.0.1:EVOLUTION_PORT`.

### Actualizar desde GitHub con un botón

Lo que se sube a GitHub se instala desde **Configuración → Sistema** (solo súper administradores). Ahí se ven la versión instalada y los cambios nuevos, y el botón **Actualizar ahora** se encarga de todo:
- Trae los cambios (`git pull`).
- Reconstruye, lo que instala las dependencias.
- Reinicia los servicios.
- Comprueba que la app arranque. Si la versión nueva no arranca, regresa sola a la anterior.

La app no toca git ni Docker: solo deja la solicitud en `data/actualizacion/`. Quien la atiende es `deploy/actualizar.sh`, que revisa cada minuto desde el crontab del dueño de la instalación. Para activarlo, una sola vez y sin sudo:

```bash
./deploy/actualizar.sh --instalar
```

A mano, en el servidor:
- `./deploy/actualizar.sh --revisar` muestra si hay cambios.
- `./deploy/actualizar.sh --aplicar` los instala.
- `./deploy/actualizar.sh --desinstalar` deja de revisar.

**Avisos:** cada 15 minutos el servidor pregunta a GitHub si hay cambios. GitHub no le puede avisar, porque el servidor solo es de la red local. Cuando encuentra cambios, los súper administradores reciben un aviso en la campana y como notificación push: "Hay N cambios nuevos para instalar". Al terminar cada actualización llega otro aviso con el resultado. El push llega al teléfono aunque no esté en la red, porque lo entregan Google o Apple, pero para instalar hay que entrar desde la red. Para recibirlo, activa las notificaciones en **Mi cuenta** con la dirección del dominio.

No actualiza si en el servidor hay archivos modificados a mano: primero hay que subirlos a GitHub o descartarlos. El registro de la última actualización queda en `data/actualizacion/registro.log`.

## 6. Respaldos, restauración y cambios

**Qué se respalda cada noche** en `/var/backups/bitacora` (se guardan 14): la base de la Bitácora, la sesión de WhatsApp (para no volver a escanear el QR) y una copia del `.env`. Las fotos y videos se copian a `media/` en la misma carpeta. Para tener una copia fuera del servidor:

```bash
rsync -a usuario@IP-DEL-SERVIDOR:/var/backups/bitacora/ ./respaldos-tacuba/
```

**Restaurar** (también sirve para mudarse a otro servidor: primero instala, luego restaura):

```bash
sudo ./deploy/restaurar.sh /var/backups/bitacora/bitacora-AAAAMMDD-HHMM.tgz
```

Pide escribir `RESTAURAR` y guarda lo que había en `data/antes-de-restaurar-*`.

**Si cambió la IP del servidor:** `sudo ./deploy/instalar.sh` la detecta, la corrige y renueva el certificado del sitio. Para forzar una: `sudo ./deploy/instalar.sh --ip 192.168.1.60`. Avisa a todos la nueva dirección.

## 7. Servidor Windows con WSL2 (y otra app en el mismo servidor)

Si el servidor es Windows y la Bitácora corre en Ubuntu dentro de WSL2, los usuarios entran por la IP de Windows. Además, el 80 y el 443 suelen ser de otra app (por ejemplo, el nginx con Laravel). El instalador lo detecta solo:

- Usa la IP de Windows para el certificado. Si no la puede averiguar, la pregunta o se pasa con `--ip`.
- En WSL usa los puertos **8081** (HTTP, para bajar el certificado), **8443** (HTTPS, la app) y **8444** (HTTPS, panel de Evolution). Si están ocupados, toma los siguientes libres. Evolution usa el 8080, o el 18080 si el 8080 está ocupado.
- Guarda los puertos en `.env`. Si una corrida falló, se vuelve a correr el mismo comando y retoma. Para elegirlos a mano: `--puerto-http N --puerto-https N`.
- Deja una copia de `deploy/windows/bitacora-red.ps1` en `C:\ProgramData\Bitacora`.

La app queda en `https://IP-DE-WINDOWS:8443` y el certificado en `http://IP-DE-WINDOWS:8081/certificado.crt`.

Luego, en Windows, en PowerShell **como administrador**:

```powershell
# 1. Revisa, sin cambiar nada: IP de Windows y de WSL, reenvíos de puertos (también los de otras apps),
#    firewall, si responde por la IP de Windows y si algo lo rehace al reiniciar.
powershell -ExecutionPolicy Bypass -File C:\ProgramData\Bitacora\bitacora-red.ps1

# 2. Reenvía los puertos de la Bitácora a WSL y los abre en el firewall. No toca los de otras apps;
#    si alguno de sus puertos ya es de otra app, se detiene y lo dice.
powershell -ExecutionPolicy Bypass -File C:\ProgramData\Bitacora\bitacora-red.ps1 -Aplicar

# 3. Para que sobreviva a reinicios: una tarea que al encender Windows levanta WSL, rehace el reenvío
#    (la IP de WSL cambia en cada reinicio) y mantiene WSL encendido. Pide tu contraseña de Windows.
powershell -ExecutionPolicy Bypass -File C:\ProgramData\Bitacora\bitacora-red.ps1 -ProgramarAlArranque
```

Si la instalación no está en `/opt/bitacora` o hay varias distribuciones, agrega `-Carpeta /ruta` y `-Distro Ubuntu`. Con `-Aplicar -IncluirOtrasApps` también se actualizan los reenvíos de otras apps que apunten a una IP vieja de WSL, con sus mismos puertos.

Para que Docker arranque solo con WSL, Ubuntu necesita systemd. En `/etc/wsl.conf` debe estar:

```ini
[boot]
systemd=true
```

Después hay que correr `wsl --shutdown` en Windows. El script de Windows avisa si falta.

Antes de dar la instalación por terminada, reinicia Windows una vez y vuelve a correr el paso 1: todo debe salir en verde.

## 8. Dominio propio con certificado de confianza (opcional)

Con un dominio (por ejemplo `bitacora.tuempresa.com`), los teléfonos y computadoras confían en el certificado sin instalar nada. La dirección queda sin puerto, y las notificaciones y la instalación de la app funcionan en cualquier dispositivo. La app **sigue siendo solo de la red local**: el dominio apunta a la IP local del servidor y no se abre nada a internet.

El certificado es de Let's Encrypt, validado por DNS en Cloudflare. Así no se usa el puerto 80, que puede ser de otra app.

**Si el DNS no está en Cloudflare** (por ejemplo, en el cPanel del hosting de la página web), no hay que mover nada. Corre el script sin token:

```bash
./deploy/dominio.sh --dominio bitacora.tuempresa.com
```

La primera vez se registra en un servicio llamado acme-dns y te dice los dos registros que debe agregar quien administra el DNS:
- Un **A** del nombre hacia la IP del servidor.
- Un **CNAME** de `_acme-challenge.` hacia el valor que da el script.

Cuando estén, se vuelve a correr el mismo comando y saca el certificado. Las renovaciones son automáticas y no hay que volver a pedir nada.

**Con Cloudflare, antes (desde cualquier lugar, una sola vez):**

1. El DNS del dominio debe estar en Cloudflare (el plan gratis basta). Si hoy está en otro proveedor, agrega el dominio en Cloudflare y cambia los nameservers donde lo compraste.
2. Crea un token: Cloudflare, My Profile, API Tokens, Create Token, plantilla **Edit zone DNS**. En permisos agrega también **Zone, Zone, Read**. En *Zone Resources* elige solo tu dominio.
3. Guarda el token en el `.env` del servidor, para que no pase por chats ni correos: `CF_API_TOKEN=...`

**En el servidor (Ubuntu o WSL, como el dueño de la instalación, sin sudo):**

```bash
cd ~/incidencias && git pull
./deploy/dominio.sh --dominio bitacora.tuempresa.com
```

El script:
- Valida el token.
- Crea o actualiza en Cloudflare el registro `A` del dominio hacia la IP del servidor, sin proxy.
- Construye Caddy con el módulo de Cloudflare.
- Valida la configuración antes de tocar lo que está corriendo.
- Espera el certificado.
- En WSL, hace que el 443 de Windows llegue a la Bitácora. Para otro puerto: `--puerto 9443`.

Se puede repetir, y si algo falla, retoma.

- `./deploy/dominio.sh --revisar` muestra a qué IP resuelve el dominio (público y en la red) y cuándo vence el certificado. Caddy lo renueva solo mientras el token siga vigente.
- `./deploy/dominio.sh --quitar` vuelve a dejarla solo por IP.

La dirección por IP sigue funcionando con el certificado local. Al pasar al dominio, cada persona tiene que:
- Entrar de nuevo con su usuario.
- Volver a activar las notificaciones en **Mi cuenta**.
- Si tenía la app instalada, reinstalarla desde la nueva dirección.

**Si el dominio no abre dentro de la red**, revisa en una computadora con `nslookup bitacora.tuempresa.com`. Si no devuelve la IP del servidor, puede ser una de dos cosas:
- El DNS aún no propaga. Espera unos minutos.
- El router (o el DNS de la empresa) bloquea nombres públicos que apuntan a IPs locales, lo que se llama *protección contra DNS rebinding*. Agrega una excepción para el dominio, o un registro local que lo resuelva a la IP del servidor.

## 9. Si algo falla

| Síntoma | Qué revisar |
|---|---|
| El instalador dice que la app no arrancó | Muestra los registros de la app; casi siempre es el `.env`. Corrige y vuelve a correrlo |
| El navegador marca "conexión no privada" | El dispositivo no tiene instalada la autoridad (paso 2) o se entra por otra IP |
| No carga desde los teléfonos, sí desde el servidor | Firewall: `sudo ufw status`; que estén en la misma red |
| WhatsApp desconectado | **Configuración > WhatsApp**; si pide QR, vuelve a enlazar. Registros: `docker compose logs evolution` |
| Disco lleno | `df -h`; `docker system prune` libera imágenes viejas (no toca datos) |
