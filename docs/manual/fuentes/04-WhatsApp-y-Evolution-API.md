# 04. WhatsApp y Evolution API

## Qué es Evolution API y por qué se usa

**Evolution API** es un servidor de código abierto que mantiene abierta una sesión de WhatsApp, como si fuera WhatsApp Web, y la expone por una API REST. Usa la integración `WHATSAPP-BAILEYS` y corre en el mismo servidor, en Docker (imagen `evoapicloud/evolution-api:v2.3.7`).

Por qué esta opción:

- **No requiere la API oficial de Meta:** sin cuenta de empresa, sin plantillas y sin costo por mensaje.
- **Escucha grupos normales,** que es como reporta la operación.

**Riesgos que hay que conocer:**

- Es una sesión de WhatsApp Web no oficial. Si WhatsApp cambia su protocolo, puede romperse hasta que Evolution publique una versión nueva.
- WhatsApp puede limitar números que se comportan como bots. El sistema **sólo lee**: no manda mensajes ni marca como leído (`readMessages: false`), lo que reduce ese riesgo.
- El teléfono del sistema debe conectarse de vez en cuando. Si pasa unos 14 días sin conexión, WhatsApp cierra los dispositivos vinculados.

## Componentes

| Servicio | Papel |
|---|---|
| `evolution` | La API y la sesión. Puerto interno 8080 |
| `postgres` | Base de Evolution: instancia, contactos, chats y mensajes nuevos (`DATABASE_SAVE_DATA_NEW_MESSAGE=true`, necesario para volver a descargar un video que no cupo en el webhook) |
| `redis` | Caché de Evolution |
| Volumen `evolution_instances` | Archivos de la sesión de WhatsApp. **Si se pierde, hay que volver a escanear el QR** |

Variables relevantes en `docker-compose.yml`:

- `AUTHENTICATION_API_KEY` = `EVOLUTION_API_KEY` del `.env`.
- `DEL_INSTANCE=false`: nunca borra la instancia por inactividad.
- `CONFIG_SESSION_PHONE_CLIENT=Bitacora`: el nombre con el que aparece en "Dispositivos vinculados".
- `LANGUAGE=es`.

## Cómo llegan los mensajes

1. La app crea y configura la instancia (`backend/src/whatsapp/evolution.ts`):
   - nombre: `EVOLUTION_INSTANCE` (por defecto `incidencias`);
   - webhook hacia `http://app:3000/api/webhook/evolution?token=<secreto>`;
   - eventos: `QRCODE_UPDATED`, `MESSAGES_UPSERT` y `CONNECTION_UPDATE`;
   - archivos en base64 dentro del webhook (`webhookBase64: true`).

   La configuración del webhook se vuelve a aplicar en cada conexión: si el servidor cambió de dirección, los mensajes no se pierden.
2. **El secreto del webhook** se genera solo la primera vez y se guarda en `settings`, o se fija con `WEBHOOK_TOKEN`. Sin el secreto correcto el webhook responde 401.
3. `whatsapp/parse.ts` interpreta el evento: tipo (texto, imagen, video, audio o documento), remitente (incluye remitentes con LID y teléfono alterno), texto, mensaje citado y ediciones. Es tolerante a cambios de forma entre versiones de Evolution.
4. `whatsapp/ingest.ts` lo procesa en este orden:
   1. Ignora el mensaje si el grupo no está **monitoreado** o **no tiene área**.
   2. Guarda el archivo en `data/media/AAAA-MM/`. Si el archivo no vino en el webhook (videos grandes), lo pide a Evolution (`/chat/getBase64FromMediaMessage`).
   3. Lo agrupa en el reporte abierto de la misma persona en el mismo grupo, si llegó dentro de la ventana (3 min por defecto). Si no, abre un reporte nuevo.
   4. Busca duplicados (`whatsapp/duplicates.ts`) y programa la propuesta de la IA.
   5. Avisa en vivo a los admins del área (`pending-reports`).
5. El límite del cuerpo del webhook es de 200 MB, por los videos en base64.

## Enlazar el teléfono del sistema

En la app: **Configuración → WhatsApp y grupos → Enlazar teléfono** (súper admin).

1. Aparece un QR, que se actualiza solo.
2. En el teléfono del sistema: WhatsApp → Dispositivos vinculados → Vincular un dispositivo, y escanear.
3. El estado cambia a **Conectado**.
4. **Buscar grupos** trae los grupos donde está el número (`/group/fetchAllGroups`).
5. A cada grupo se le asigna su **área** y se **activa** (monitoreado). Un grupo sin área no entra a ninguna bandeja.
6. Los grupos que vinieron del Excel (sin `jid`) se enlazan solos con el grupo real si se llaman igual (sin contar "LavIns"). Si no, se unen a mano con **Unir**.

**Desenlazar** (`POST /api/whatsapp/logout`) cierra la sesión. Para volver, se repite el QR.

Si el teléfono se desvincula, el aviso `whatsapp-down` llega a los súper admins: es el aviso más importante del sistema, porque los reportes dejan de registrarse sin que nada falle a la vista.

## Panel de Evolution (*manager*)

Para administrar la conexión directamente, ver la instancia y diagnosticar:

| Dónde | Dirección |
|---|---|
| Por dominio (Tacuba) | `https://bitacora.tintoreriatacuba.com.mx:8444/manager` |
| Por IP | `https://192.168.3.97:8444/manager` |
| Desde el propio servidor | `http://127.0.0.1:18080/manager` (puerto `EVOLUTION_PORT`) |

Al entrar pide:

- **Server URL:** la misma dirección sin `/manager`.
- **API Key:** el valor de `EVOLUTION_API_KEY` del `.env`. Para leerlo, en el servidor: `grep EVOLUTION_API_KEY .env`.

**Esa llave controla el WhatsApp del sistema.** Sólo debe tenerla quien administre la conexión.

Caddy publica el panel por HTTPS en el puerto `MANAGER_PORT` (8444). Postgres, Redis y el puerto 8080 de Evolution no se publican a la red.

## Diagnóstico

```bash
cd /home/administrador/incidencias
docker compose ps evolution postgres redis           # deben estar "Up"
docker compose logs --tail 100 evolution             # registros de Evolution
docker compose logs --tail 100 app | grep -i whatsapp
# Estado de la instancia, desde el servidor:
curl -s -H "apikey: $(grep ^EVOLUTION_API_KEY .env | cut -d= -f2)" \
  http://127.0.0.1:$(grep ^EVOLUTION_PORT .env | cut -d= -f2)/instance/connectionState/incidencias
```

| Síntoma | Causa probable | Solución |
|---|---|---|
| Estado "Desconectado" o "Sin enlazar" | Se desvinculó el teléfono o expiró la sesión | Volver a enlazar con el QR |
| "Sin respuesta de Evolution" | El contenedor está caído o reiniciando | `docker compose up -d evolution`; revisar registros |
| Llegan mensajes pero no reportes | El grupo no está monitoreado o no tiene área | Configuración → WhatsApp y grupos |
| Fotos sin imagen | Falló la descarga del archivo | Revisar registros de `app`; Evolution debe tener el mensaje en Postgres |
| No llega nada de ningún grupo | Webhook mal configurado (por ejemplo, tras restaurar a otro servidor) | Pulsar **Enlazar teléfono** (reaplica el webhook) o reiniciar `app` |

## Actualizar Evolution

La versión está fija en `docker-compose.yml` (`evoapicloud/evolution-api:v2.3.7`) para que una actualización no llegue sin probarse. Para cambiarla:

1. Revisar las notas de versión de Evolution API, sobre todo cambios en el webhook y en las variables de entorno.
2. Respaldar (`sudo ./deploy/respaldar.sh`), que incluye Postgres y la sesión.
3. Cambiar la etiqueta de la imagen en `docker-compose.yml`, probar en una copia y publicar por GitHub como cualquier cambio (documento 09).
4. Después, comprobar que el estado siga **Conectado** y que lleguen mensajes de prueba.
