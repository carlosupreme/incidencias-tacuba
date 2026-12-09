# 08. Instalación y reinstalación

Este documento sirve para cuatro casos:

1. Instalar de cero en un servidor Ubuntu.
2. Instalar como en Tacuba: Windows Server con WSL2.
3. Reinstalar en el mismo servidor.
4. Mudarse a otro servidor sin perder datos.

## Requisitos

| Necesitas | Por qué |
|---|---|
| Ubuntu 22.04 o 24.04 (servidor físico, virtual o WSL2), 2 GB de RAM libres, 20 GB de disco | Docker, imágenes y fotos de los reportes |
| Usuario con `sudo` | El instalador instala Docker y configura el respaldo como root |
| IP fija para el servidor (reserva DHCP en el router) | Los accesos y el certificado van ligados a la IP |
| Salida a internet | Docker, imágenes, GitHub, WhatsApp, IA, push y Let's Encrypt |
| Acceso al repositorio de GitHub (llave de despliegue) | Para instalar y actualizar con `git` |
| Opcional: llave de OpenAI | Sin ella, captura manual |
| Opcional: acceso al DNS del dominio | Para el certificado de confianza (documento 07) |

## Instalación recomendada (con git, como en Tacuba)

Instalar desde un clon de git permite actualizar después con el botón de la app (documento 09).

### 1. Llave de despliegue para GitHub

En el servidor, como el usuario dueño de la instalación (en Tacuba, `administrador`):

```bash
ssh-keygen -t ed25519 -f ~/.ssh/github_tacuba -N "" -C "bitacora-servidor"
cat ~/.ssh/github_tacuba.pub
```

1. En GitHub: repositorio `sistemaTacuba/Tacuba-incidencias` → Settings → **Deploy keys** → Add deploy key.
2. Pegar la llave pública **sin** marcar "Allow write access". El servidor sólo necesita leer.
3. Configurar el cliente SSH en `~/.ssh/config`. El `Port 22` es necesario en Tacuba porque `/etc/ssh/ssh_config` de WSL tiene `Port 2222` y eso afectaría la conexión a GitHub:

   ```
   Host github-bitacora
       HostName github.com
       Port 22
       IdentityFile ~/.ssh/github_tacuba
       IdentitiesOnly yes
   ```

4. Probar: `ssh -T git@github-bitacora`. Debe saludar con el nombre del repositorio o de la cuenta.

### 2. Clonar

```bash
cd ~
git clone git@github-bitacora:sistemaTacuba/Tacuba-incidencias.git incidencias
cd incidencias
```

### 3. Instalar

```bash
sudo ./deploy/instalar.sh
# opciones: --ip 192.168.3.97   --admin usuario "Nombre"   --puerto-http 8081 --puerto-https 8443
```

El instalador (`deploy/instalar.sh`) hace, en orden:

1. **Docker:** lo instala desde el repositorio oficial si falta, quitando paquetes viejos que chocan. Agrega al usuario al grupo `docker`.
2. **`.env`:** lo crea con permisos 600 y lo completa:
   - **IP:** detecta la IP. En WSL pregunta a Windows su IP por PowerShell.
   - **Secretos:** genera `EVOLUTION_API_KEY` y `POSTGRES_PASSWORD` al azar, una sola vez.
   - **Datos que pregunta:** la llave de OpenAI y un correo para push.
3. **Zona horaria:** pone el servidor en hora de la planta si estaba en UTC.
4. **`data/`:** la crea con dueño uid 1000.
5. **Puertos:** si están ocupados por otro programa, elige los siguientes libres y los guarda en `.env`.
   - **En Ubuntu normal:** 80 y 443.
   - **En WSL:** 8081 y 8443.
   - **Panel de Evolution:** 8444.
   - **Evolution local:** 8080, o 18080 si el 8080 está ocupado.

   Si `ufw` está activo, abre esos puertos.
6. `docker compose up -d --build`. La primera vez tarda de 3 a 6 minutos.
7. Espera a que la app esté *healthy*, extrae la autoridad de Caddy a `bitacora-ca.crt` y prueba HTTPS.
8. **Súper administrador:** si no hay usuarios, crea `admin` (o el de `--admin`) y **muestra su contraseña una sola vez**.
9. **Catálogos:** si la base está vacía, carga los de arranque y los clientes de `data/clientes.json` si existe.
10. **Respaldo diario:** lo programa a las 2:30 en `/etc/cron.d/bitacora`.
11. **Resumen y Windows:** muestra direcciones, huella del certificado y credenciales. En WSL, copia `bitacora-red.ps1` a `C:\ProgramData\Bitacora\` y explica el paso de Windows.

**Se puede correr las veces que haga falta:** nunca borra datos ni cambia contraseñas, y retoma si una corrida falló.

### 4. Windows (sólo si es WSL2)

En PowerShell **como administrador**:

```powershell
# Revisar sin cambiar nada
powershell -ExecutionPolicy Bypass -File C:\ProgramData\Bitacora\bitacora-red.ps1 -Distro Ubuntu-24.04 -Carpeta /home/administrador/incidencias
# Reenviar los puertos de la Bitácora a WSL y abrirlos en el firewall
powershell -ExecutionPolicy Bypass -File C:\ProgramData\Bitacora\bitacora-red.ps1 -Aplicar -Distro Ubuntu-24.04 -Carpeta /home/administrador/incidencias
# Que se rehaga al reiniciar Windows (si no hay ya una tarea de arranque de WSL)
powershell -ExecutionPolicy Bypass -File C:\ProgramData\Bitacora\bitacora-red.ps1 -ProgramarAlArranque -Distro Ubuntu-24.04 -Carpeta /home/administrador/incidencias
```

En Tacuba no se usó `-ProgramarAlArranque`, porque ya existía la tarea "Iniciar WSL Ubuntu" y se le agregó la llamada con `-Aplicar` (documento 06).

WSL debe tener systemd (`/etc/wsl.conf` con `[boot] systemd=true`). Al final, reiniciar Windows una vez y volver a correr la revisión: todo debe salir en verde.

### 5. Actualizador

```bash
./deploy/actualizar.sh --instalar     # sin sudo, como el dueño de la instalación
```

Agrega una línea al crontab del usuario, que corre cada minuto. Con eso funciona el botón **Configuración → Sistema → Actualizar ahora** (documento 09).

### 6. Dominio

```bash
./deploy/dominio.sh --dominio bitacora.tintoreriatacuba.com.mx
```

La primera vez indica los registros DNS que hay que pedir. Cuando estén, se repite el mismo comando (documento 07).

### 7. Primer ingreso

1. Entrar a `https://bitacora.tintoreriatacuba.com.mx` con el súper admin y cambiar la contraseña en **Mi cuenta**.
2. **Configuración → WhatsApp y grupos → Enlazar teléfono**, escanear el QR y luego **Buscar grupos**. Asignar cada grupo a su área y activarlo.
3. **Configuración → Personas:** crear administradores y supervisores, con sus áreas.
4. **Configuración → Catálogos:** revisar categorías, acciones, departamentos y clientes.
5. En cada teléfono: abrir el dominio, **agregar a la pantalla de inicio** e iniciar sesión. Luego, en **Mi cuenta**, activar notificaciones.

## Instalación sin git (paquete por SSH)

Desde una computadora con el código: `./deploy/publicar.sh usuario@IP`.

- **Qué hace:** empaqueta el proyecto (sin `.env`, `data/` ni compilados), lo copia a `/opt/bitacora` y corre el instalador.
- **Limitación:** **no** permite usar el botón de actualizar, que necesita git. Conviene sólo para pruebas.

## Datos de arranque

- **Catálogos de Lavandería** (`backend/src/seed/catalogs.ts`): 6 categorías, 8 acciones y 7 departamentos. Se cargan solos en una base nueva.
- **Clientes:** no viven en el código. Se ponen en `data/clientes.json` (una lista: `["Hotel Uno", "Hotel Dos"]`) y se cargan con:

  ```bash
  docker compose exec app node dist/scripts/seedCatalogs.js
  ```

  Sólo agrega lo que falta; nunca borra ni cambia nada.
- **Bitácora de Excel** (opcional, se puede repetir: los folios existentes se saltan):

  ```bash
  cp "Bitacora.xlsx" data/bitacora.xlsx
  docker compose exec app node dist/scripts/importExcel.js /data/bitacora.xlsx LAV
  ```

  Crea a los responsables que aparecen y muestra **una sola vez** sus contraseñas temporales.
- **Restablecer la contraseña de un usuario administrador** (o crear otro súper admin):

  ```bash
  docker compose exec app node dist/scripts/createAdmin.js usuario "Nombre completo"   # genera y muestra una contraseña
  docker compose exec app node dist/scripts/createAdmin.js usuario "Nombre" contraseña  # con una contraseña dada
  ```

## Reinstalar en el mismo servidor

- **Reparar:** si los contenedores o la configuración se dañaron pero `data/` y `.env` están bien:

  ```bash
  cd /home/administrador/incidencias
  git status                      # no debe haber cambios locales
  sudo ./deploy/instalar.sh       # reconstruye y levanta; no toca datos ni contraseñas
  ```

- **Desde cero, conservando los datos:**
  1. Respaldar (`sudo ./deploy/respaldar.sh`).
  2. Clonar en otra carpeta.
  3. Instalar.
  4. Restaurar el respaldo (siguiente sección).

## Mudarse a otro servidor

1. **En el servidor viejo:** `sudo ./deploy/respaldar.sh` y copiar a la máquina nueva:
   - el `.tgz` más reciente de `/var/backups/bitacora/`;
   - la carpeta `media/` que está junto a él.
2. **En el nuevo:** instalar siguiendo los pasos 1 a 3 de arriba.
3. Restaurar. El comando pide escribir `RESTAURAR`:

   ```bash
   sudo ./deploy/restaurar.sh /ruta/bitacora-AAAAMMDD-HHMM.tgz
   ```

   Restaura la base de la Bitácora, las fotos y videos (de la carpeta `media/` junto al archivo), la base de Evolution y la sesión de WhatsApp. Así no hay que volver a escanear el QR, siempre que el servidor viejo ya esté apagado: dos servidores con la misma sesión se desconectan entre sí.
4. **Secretos:** el respaldo incluye una copia del `.env` viejo (`env` dentro del `.tgz`). Hay que copiar al `.env` nuevo `EVOLUTION_API_KEY`, `OPENAI_API_KEY` y, si se usa dominio, las variables `ACMEDNS_*`. **No** se copia `POSTGRES_PASSWORD`: el nuevo Postgres usa la contraseña que generó el instalador.
5. Correr `docker compose up -d`. Luego hacer los pasos 4 a 6 (Windows, actualizador y dominio) y actualizar el registro A del DNS si cambió la IP.
6. **Comprobar:**
   - entrar a la app;
   - WhatsApp **Conectado** en Configuración;
   - que llegue un mensaje de prueba;
   - que **Configuración → Sistema** diga "Actualizador conectado".

## Verificación de una instalación

```bash
docker compose ps                                   # 5 servicios "Up", app "healthy"
curl -s https://bitacora.tintoreriatacuba.com.mx/api/health   # {"ok":true}
crontab -l | grep actualizar                        # actualizador
cat /etc/cron.d/bitacora                            # respaldo diario
./deploy/dominio.sh --revisar                       # dominio y certificado
```
