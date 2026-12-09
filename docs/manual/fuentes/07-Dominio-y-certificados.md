# 07. Dominio y certificados

## Por qué un dominio

Por IP (`https://192.168.3.97:8443`) el certificado lo firma la autoridad local de Caddy, y cada dispositivo tendría que instalarla. Con un dominio y un certificado de **Let's Encrypt**:

- cualquier teléfono o computadora confía sin instalar nada;
- la dirección no lleva puerto;
- la app se puede instalar (PWA), recibir push y funcionar sin conexión (todo eso exige HTTPS de confianza).

**La app sigue siendo sólo de la red local.** El dominio apunta a la IP privada del servidor (`192.168.3.97`), así que desde internet no lleva a ningún lado. No se abrió ningún puerto a internet.

## Configuración de Tacuba

| Dato | Valor |
|---|---|
| Dominio | `bitacora.tintoreriatacuba.com.mx` |
| Registro A (en el DNS del dominio) | `bitacora` → `192.168.3.97` |
| Registro CNAME (en el DNS del dominio) | `_acme-challenge.bitacora` → el valor de `ACMEDNS_FULLDOMAIN` en `.env` |
| Validación | DNS-01 delegada a **acme-dns** (`https://auth.acme-dns.io`) |
| Certificado | Let's Encrypt, 90 días, renovación automática por Caddy (unos 30 días antes de vencer) |
| Imagen de Caddy | `bitacora-caddy:dns` |
| Configuración generada | `caddy.d/dominio.caddy` (no está en git) |
| Puerto de Windows | 443 → 8443 de WSL (`DOMAIN_PORT=443`) |

## Cómo funciona la validación por DNS con acme-dns

Let's Encrypt necesita comprobar que el dominio es nuestro. Hay dos formas de hacerlo:

- **Por HTTP (puerto 80 abierto a internet):** no sirve aquí, porque el servidor es local y el 80 es de Laravel.
- **Por DNS:** se publica un registro TXT temporal en `_acme-challenge.<dominio>`. Es la que se usa.

Para no darle a Caddy acceso a todo el DNS de la empresa, que lo administra el proveedor del dominio o un cPanel, se usa **acme-dns**:

1. `deploy/dominio.sh` se registra **una sola vez** en `auth.acme-dns.io` (`POST /register`). Recibe una cuenta que **sólo** puede escribir el TXT de un subdominio propio, y la guarda en `.env` como `ACMEDNS_USERNAME`, `ACMEDNS_PASSWORD`, `ACMEDNS_SUBDOMAIN`, `ACMEDNS_FULLDOMAIN` y `ACMEDNS_SERVER_URL`.
2. Quien administra el DNS del dominio agrega, también una sola vez, un **CNAME** de `_acme-challenge.bitacora` hacia `ACMEDNS_FULLDOMAIN`.
3. Cuando Caddy necesita un certificado o una renovación, escribe el TXT en acme-dns. Let's Encrypt lo lee siguiendo el CNAME, y emite el certificado.

Ventajas:

- no hay que mover el DNS a otro proveedor;
- no se entregan credenciales del DNS;
- la renovación es automática para siempre, mientras el CNAME exista y `auth.acme-dns.io` funcione.

## Qué hace `deploy/dominio.sh`

Se corre en el servidor, dentro de la carpeta de la instalación, **como el dueño** (sin sudo):

```bash
cd /home/administrador/incidencias
./deploy/dominio.sh --dominio bitacora.tintoreriatacuba.com.mx
```

1. Con `--token-cloudflare` usa Cloudflare; sin token, acme-dns.
2. **acme-dns:**
   - registra la cuenta si no existe;
   - revisa por DNS público (DoH de 1.1.1.1) que existan el A y el CNAME;
   - si faltan, imprime los registros exactos para el proveedor del DNS y termina sin cambiar nada.
3. Construye `bitacora-caddy:dns` si la imagen no tiene el módulo (`deploy/caddy/Dockerfile`).
4. Escribe `caddy.d/dominio.caddy` con dos sitios:
   - `https://<dominio>` → `app:3000`;
   - `https://<dominio>:8444` → `evolution:8080`.

   Ambos usan un fragmento `(certificado_dominio)` con `dns acmedns { username {$ACMEDNS_USERNAME} … }`.
5. **Valida** la configuración con un Caddy temporal antes de tocar el que está corriendo.
6. Pone `CADDY_IMAGE`, `DOMAIN`, `DOMAIN_DNS` y `DOMAIN_PORT` en `.env`, levanta Caddy y le pide recargar (`caddy reload`). Si no puede recargar, lo reinicia.
7. Espera a que responda con un certificado de confianza (`curl --connect-to`).
8. En WSL, ejecuta `bitacora-red.ps1 -Aplicar` en Windows para el reenvío 443 → 8443.
9. Revisa que la red local resuelva el dominio.

Otras opciones:

| Comando | Uso |
|---|---|
| `./deploy/dominio.sh --revisar` | A qué IP resuelve el dominio (en internet y en la red local), si el CNAME es correcto y si el certificado es de confianza |
| `./deploy/dominio.sh --quitar` | Vuelve a usar sólo la IP (borra `caddy.d/dominio.caddy` y las variables del dominio) |
| `--puerto 9443` | Otro puerto de Windows en lugar del 443 |
| `--acme-dns-url URL` | Otro servidor acme-dns (por ejemplo, uno propio) |
| `--metodo cloudflare --token-cloudflare TOKEN` | DNS en Cloudflare: el script crea el registro A solo. El token necesita *Zone → Zone → Read* y *Zone → DNS → Edit* |

> Detalle técnico: el módulo acmedns de Caddy sólo entiende variables con la sintaxis `{$VAR}`, que se sustituyen al leer la configuración. No entiende `{env.VAR}`.

## Renovación y vencimiento

- **Renovación:** Caddy renueva solo. No hace falta reiniciar nada.
- **Vencimiento:** para ver cuándo vence el certificado actual:

  ```bash
  ./deploy/dominio.sh --revisar
  # o directamente:
  echo | openssl s_client -connect 127.0.0.1:8443 -servername bitacora.tintoreriatacuba.com.mx 2>/dev/null | openssl x509 -noout -enddate
  ```

- **Qué puede romper la renovación:**
  - **Que se borre el CNAME `_acme-challenge.bitacora`:** por ejemplo, si se cambia de proveedor de DNS o de hosting y se migran los registros sin él. Hay que avisar a quien administre el DNS que ese registro es necesario.
  - **Que `auth.acme-dns.io` deje de funcionar:** es un servicio público y gratuito. Alternativas:
    - montar un acme-dns propio y volver a correr `dominio.sh` con `--acme-dns-url`;
    - pasar el DNS a Cloudflare y usar `--token-cloudflare`.
  - **Que el servidor no tenga salida a internet** el día de la renovación. Caddy reintenta solo.
- **Errores:** aparecen en `docker compose logs caddy` (buscar `acme`, `obtain` o `renew`).

## Si el dominio no abre dentro de la red

1. **Probar la resolución** en una computadora de la red: `nslookup bitacora.tintoreriatacuba.com.mx`. Debe dar `192.168.3.97`.
2. **Si no lo resuelve:**
   - **Propagación:** el DNS puede estar propagando; se esperan unos minutos.
   - **DNS rebinding:** el router o el DNS de la empresa bloquea nombres públicos que apuntan a IPs privadas (*protección contra DNS rebinding*). Se agrega una excepción para el dominio, o un registro local que lo resuelva a `192.168.3.97`.
3. **Si resuelve pero no abre,** se revisa el reenvío del 443 en Windows (`bitacora-red.ps1` sin opciones) y que `caddy` esté arriba.
4. **Si abre Laravel en lugar de la Bitácora,** se entró por `http://` y la redirección de nginx no está activa (documento 06).

## El certificado por IP sigue existiendo

`https://192.168.3.97:8443` sigue funcionando con la autoridad local (`http://192.168.3.97:8081/certificado.crt`). Sirve de respaldo si el DNS falla. Para el modo sin conexión, la instalación de la app y las notificaciones se recomienda usar siempre el dominio.

## Cambiar de dominio o de IP

- **Otro dominio:** se corre de nuevo `./deploy/dominio.sh --dominio <nuevo>`. Se piden los registros A y CNAME del nuevo nombre. La cuenta de acme-dns se puede reutilizar: el CNAME apunta al mismo `ACMEDNS_FULLDOMAIN`.
- **Otra IP del servidor:**
  1. `sudo ./deploy/instalar.sh --ip <nueva>`, que actualiza `SERVER_IP` y el certificado local.
  2. Cambiar el registro A en el DNS.
  3. Volver a correr `./deploy/dominio.sh --dominio …`.
  4. En Windows, `bitacora-red.ps1 -Aplicar`.

Las personas no tienen que hacer nada si siguen usando el dominio.
