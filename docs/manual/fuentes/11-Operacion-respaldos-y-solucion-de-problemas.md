# 11. Operación, respaldos y solución de problemas

Todos los comandos se corren en el servidor, dentro de la carpeta de la instalación:

```bash
ssh -p 2223 administrador@192.168.3.97
cd /home/administrador/incidencias
```

## Revisión rápida (salud del sistema)

| Qué | Cómo | Esperado |
|---|---|---|
| Servicios | `docker compose ps` | 5 servicios `Up`; `app` en `(healthy)` |
| App | `curl -s https://bitacora.tintoreriatacuba.com.mx/api/health` | `{"ok":true}` |
| WhatsApp | Configuración → WhatsApp y grupos | **Conectado** |
| Actualizador | Configuración → Sistema | **Actualizador conectado** |
| Respaldos | `ls -lt /var/backups/bitacora \| head` | Un `.tgz` de la madrugada de hoy |
| Disco | `df -h / && du -sh data/media` | Más de 20 % libre |
| Certificado | `./deploy/dominio.sh --revisar` | Responde con un certificado de confianza |
| Red de Windows | `bitacora-red.ps1` sin opciones (PowerShell admin) | Todo en verde |

## Registros (logs)

| Servicio | Comando | Qué buscar |
|---|---|---|
| App | `docker compose logs -f --tail 200 app` | `[error]`, `[whatsapp]`, `[sync]`, `[actualizaciones]`, `IA:` |
| Caddy | `docker compose logs --tail 200 caddy` | `acme`, `obtain`, `renew`, `tls` |
| Evolution | `docker compose logs --tail 200 evolution` | `connection`, `QR`, errores de webhook |
| Actualizador | `cat data/actualizacion/registro.log` y `cat data/actualizacion/estado.json` | Última actualización |
| Respaldo | `cat /var/log/bitacora-respaldo.log` | Una línea por noche |

Docker conserva hasta 30 MB por servicio (3 archivos de 10 MB).

## Respaldos

**Automático** (`deploy/respaldar.sh`, cron `/etc/cron.d/bitacora` a las 2:30, como root). Guarda en `/var/backups/bitacora/` (permisos 700):

- **`bitacora-AAAAMMDD-HHMM.tgz`** (permisos 600) con:
  - `bitacora.db`: copia consistente con `VACUUM INTO`, aunque la app esté escribiendo;
  - `evolution.sql.gz`: `pg_dump` de la base de Evolution;
  - `evolution-instancias.tgz`: la sesión de WhatsApp, para no volver a escanear el QR;
  - `env`: copia del `.env`, **con secretos**.
- **`media/`:** fotos y videos. Es una sola copia que sólo crece (rsync), no un archivo por noche.
- **Rotación:** se conservan los últimos 14 `.tgz` (`CONSERVAR=14`).

**Manual**, antes de un cambio grande:

```bash
sudo ./deploy/respaldar.sh                 # a /var/backups/bitacora
sudo ./deploy/respaldar.sh /mnt/usb        # a otra carpeta o disco
```

**Copia fuera del servidor (muy recomendado).** Hoy los respaldos viven en el mismo disco que los datos: si el disco falla o se pierde el servidor, se pierden ambos. Opciones:

- **Desde otra computadora de la red:**

  ```bash
  rsync -a -e "ssh -p 2223" administrador@192.168.3.97:/var/backups/bitacora/ ./respaldos-bitacora/
  ```

- **Disco o carpeta de Windows:** desde WSL, `/mnt/c/...` o una unidad de red montada, programando `respaldar.sh /mnt/<destino>` en el cron.
- **Nube:** sincronizar `/var/backups/bitacora` con un servicio de almacenamiento cifrado. Los `.tgz` contienen secretos: cifrarlos antes, por ejemplo con `gpg -c`.

> Hay que probar la restauración al menos una vez cada seis meses, en una máquina aparte.

## Restaurar

```bash
sudo ./deploy/restaurar.sh /var/backups/bitacora/bitacora-20261206-0230.tgz
```

1. Pide escribir `RESTAURAR`.
2. Detiene la app, Evolution y Caddy.
3. Mueve la base actual a `data/antes-de-restaurar-<fecha>/`.
4. Restaura la base, las fotos (de `media/` junto al archivo), la base de Evolution y la sesión de WhatsApp.
5. Levanta todo.

No restaura el `.env`: se toma a mano de `env` dentro del `.tgz` si hiciera falta (documento 08).

**Restaurar sólo la base de la Bitácora,** por ejemplo para deshacer un error de datos sin tocar WhatsApp:

```bash
mkdir -p /tmp/r && tar -xzf /var/backups/bitacora/bitacora-AAAAMMDD-HHMM.tgz -C /tmp/r bitacora.db
docker compose stop app
mv data/bitacora.db data/bitacora.db.antes-$(date +%F) && rm -f data/bitacora.db-wal data/bitacora.db-shm
cp /tmp/r/bitacora.db data/ && sudo chown 1000:1000 data/bitacora.db
docker compose start app
```

Antes de cada migración, la app también deja una copia automática: `data/bitacora.db.antes-de-vN-<fecha>`.

## Tareas comunes

| Tarea | Cómo |
|---|---|
| Crear o editar usuarios, áreas, grupos | En la app: Configuración (súper admin) |
| Restablecer la contraseña de un admin | `docker compose exec app node dist/scripts/createAdmin.js usuario "Nombre"`. Muestra la nueva |
| Restablecer la de un supervisor | Configuración → Personas → editar → contraseña nueva |
| Cambiar la llave de OpenAI | Editar `OPENAI_API_KEY` en `.env` → `docker compose up -d app` |
| Reiniciar todo | `docker compose restart` |
| Reiniciar sólo la app | `docker compose restart app` |
| Liberar espacio de Docker | `docker image prune -f` (y `docker builder prune -f`). No toca datos |
| Apagar y encender el servidor | Nada especial: los servicios arrancan solos (Docker en systemd). En Windows, la tarea de arranque levanta WSL y rehace el reenvío |

## Problemas frecuentes

| Síntoma | Diagnóstico | Solución |
|---|---|---|
| No abre la app desde ningún lado | `docker compose ps`; `curl -k https://127.0.0.1:8443/api/health` dentro de WSL | Si responde dentro y no fuera: red de Windows (`bitacora-red.ps1 -Aplicar`). Si no responde: `docker compose up -d` y revisar registros |
| Después de reiniciar Windows no abre | Cambió la IP de WSL y no se rehízo el reenvío | `bitacora-red.ps1 -Aplicar`; revisar la tarea "Iniciar WSL Ubuntu" |
| Abre Laravel en lugar de la Bitácora | Se entró por `http://` y falta la redirección de nginx, o caché del navegador | Documento 06; borrar caché o ventana privada |
| La app Laravel dejó de abrir por IP | Un sitio de nginx nuevo se volvió el predeterminado | Revisar `ls /etc/nginx/sites-enabled/`. La redirección de la Bitácora debe llamarse `zz-…` |
| "Conexión no privada" | Se entró por IP sin la autoridad instalada, o por otra IP | Usar el dominio |
| WhatsApp desconectado | Teléfono desvinculado o sin conexión mucho tiempo | Volver a enlazar con el QR (documento 04) |
| No llegan reportes de un grupo | Grupo no monitoreado o sin área; el número ya no está en el grupo | Configuración → WhatsApp y grupos |
| La IA no propone nada | Sin llave, sin saldo o modelo inexistente | `docker compose logs app \| grep -i ia`; revisar `.env` y la cuenta del proveedor |
| No llegan notificaciones push | No están activadas en ese dispositivo, o el servidor no tiene salida a internet | Mi cuenta → activar y "probar". En iPhone: instalada en inicio |
| "El actualizador del servidor no responde" | Falta la línea en el crontab o cron está apagado | `crontab -l`; `./deploy/actualizar.sh --instalar`; `sudo systemctl enable --now cron` |
| La actualización falló | `cat data/actualizacion/registro.log` | Corregir en GitHub y publicar otra versión. Si quedó revertida, la anterior sigue funcionando |
| "Hay archivos modificados a mano" al actualizar | `git status` | Subirlos a GitHub desde una computadora de desarrollo, o descartarlos con `git checkout -- <archivo>` |
| git pide contraseña o se cuelga con GitHub | La llave no está o el puerto es 2222 | `ssh -T git@github-bitacora`; revisar `~/.ssh/config` (documento 08) |
| Archivos del repositorio con dueño root | Se corrió `sudo git …` | `sudo chown -R administrador:administrador /home/administrador/incidencias` |
| Disco lleno | `df -h`; `du -sh data/media /var/backups/bitacora`; `docker system df` | Limpiar imágenes; mover respaldos fuera; ampliar disco de WSL |
| El certificado del dominio venció | `./deploy/dominio.sh --revisar`; registros de Caddy | Revisar que exista el CNAME `_acme-challenge.bitacora`; volver a correr `dominio.sh --dominio …` |

## Optimización y crecimiento

- **Rendimiento:** la app está dimensionada para decenas de usuarios simultáneos. SQLite con WAL atiende miles de lecturas por segundo en este volumen. Si las consultas de indicadores se volvieran lentas con años de datos, el primer paso es agregar índices con una migración, por ejemplo sobre `incidents(area_id, reported_at)` o `tasks(area_id, status, due_date)`, verificando con `EXPLAIN QUERY PLAN`.
- **Disco:** las fotos y videos son lo que más crece. Se puede:
  - archivar en otro disco los meses viejos de `data/media/AAAA-MM/`, dejando enlaces simbólicos;
  - limitar los videos.

  Los reportes rechazados ya se borran solos a los 30 días.
- **Memoria de WSL:** si Windows queda corto de RAM, se limita WSL en `%UserProfile%\.wslconfig`:

  ```ini
  [wsl2]
  memory=4GB
  ```

  Luego, `wsl --shutdown`.
- **Separar servicios:** si se necesitara, Evolution, Postgres y Redis pueden moverse a otra máquina. Se cambia `EVOLUTION_API_URL` y `WEBHOOK_BASE_URL` para que se alcancen por la red.
- **Monitoreo externo:** un servicio de la red (Uptime Kuma, Zabbix) puede vigilar `https://bitacora.tintoreriatacuba.com.mx/api/health` y el estado de WhatsApp.
