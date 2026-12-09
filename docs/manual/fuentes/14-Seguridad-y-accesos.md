# 14. Seguridad y accesos

## Inventario de accesos

Este manual no contiene contraseñas ni llaves. Esta tabla dice **dónde** está cada una y quién debería tenerla.

| Acceso | Dónde vive | Quién lo necesita |
|---|---|---|
| Windows Server (Administrador) | Administración de TI de Tacuba | TI |
| SSH a WSL (`administrador`, puerto 2223) | Contraseña del usuario de Ubuntu y llaves en `~/.ssh/authorized_keys` | TI / desarrollo |
| `sudo` en WSL | Contraseña de `administrador` | TI / desarrollo |
| Súper administrador de la app | Lo crea el instalador o `createAdmin.js`; cada quien cambia su contraseña | Responsable del sistema |
| `EVOLUTION_API_KEY` | `.env` del servidor | Quien administre la conexión de WhatsApp (panel *manager*) |
| `POSTGRES_PASSWORD` | `.env` | Nadie en el día a día (sólo Evolution) |
| `OPENAI_API_KEY` | `.env`; la cuenta de OpenAI de la empresa | Quien pague o administre la IA |
| Cuenta de acme-dns (`ACMEDNS_*`) | `.env` | Nadie en el día a día (renovación del certificado) |
| Llave de despliegue de GitHub | `~/.ssh/github_tacuba` en el servidor | El servidor (sólo lectura) |
| Organización `sistemaTacuba` en GitHub | Cuentas de GitHub de los dueños | Dueños y desarrolladores |
| DNS de `tintoreriatacuba.com.mx` | Proveedor del dominio o hosting | Quien administre el dominio |
| Teléfono del sistema (WhatsApp) | Físico, en la empresa | Responsable del sistema |
| Secreto del webhook | Tabla `settings` (`webhookToken`) | Nadie: lo usa Evolution internamente |
| Llaves VAPID (push) | Tabla `settings` | Nadie: se generan solas |
| Respaldos `.tgz` (incluyen copia del `.env`) | `/var/backups/bitacora`, permisos 700/600 | TI |

Para ver un valor del `.env` en el servidor sin mostrar los demás: `grep ^NOMBRE= .env`.

## Cómo se protege la app

- **Contraseñas:**
  - se guardan con **scrypt** y sal aleatoria;
  - mínimo 6 caracteres;
  - **8 intentos** fallidos en 10 minutos bloquean temporalmente el inicio de sesión.
- **Sesiones:** token aleatorio en una cookie **httpOnly**, `SameSite=Lax` y `Secure` (sólo HTTPS). En la base sólo se guarda su hash. Duran 30 días y las vencidas se borran solas.
- **CSRF:** las escrituras sólo aceptan JSON, que un formulario de otro sitio no puede enviar sin permiso del navegador, junto con `SameSite=Lax`.
- **Permisos:** cada ruta valida el rol. Toda consulta de datos pasa por el alcance de áreas (`scope.ts`): un usuario no puede leer ni escribir datos de un área que no tiene, aunque conozca los ids.
- **Validación:** toda entrada se valida con Zod. El SQL usa parámetros, nunca texto del usuario concatenado.
- **Webhook de WhatsApp:** exige un secreto largo en la URL. Sólo Evolution, por la red interna de Docker, lo conoce.
- **IA:**
  - las herramientas del asistente son de sólo lectura y respetan el alcance del usuario; el modelo no escribe SQL;
  - lo que devuelve la IA se valida contra los catálogos antes de mostrarse.
- **Actualizaciones:** la app no ejecuta comandos del sistema. Sólo escribe una solicitud. El script del servidor la atiende y sólo acepta avanzar a lo que está en `main` del repositorio oficial (`--ff-only`).

## Exposición en la red

| Puerto (Windows) | Servicio | Alcance |
|---|---|---|
| 443 | Bitácora por dominio (HTTPS) | Red local |
| 8443 | Bitácora por IP (HTTPS) | Red local |
| 8081 | Descarga del certificado local y redirección | Red local |
| 8444 | Panel de Evolution (HTTPS, con llave) | Red local |
| 2223 | SSH a WSL | Red local |
| 80 | nginx / Laravel (otra app) | Red local |

- **Sin puertos a internet:** no se abrió ningún puerto hacia internet. El dominio apunta a una IP privada.
- **Servicios internos:** Postgres, Redis y la API de Evolution sólo existen en la red interna de Docker. Evolution, además, en `127.0.0.1:18080`.
- **Salidas a internet:** el servidor sólo se conecta hacia fuera, a WhatsApp, OpenAI, los servicios de push, GitHub, Let's Encrypt, acme-dns, Docker Hub y el registro de npm.

## Datos personales

- **Datos que maneja:** nombres de empleados (usuarios, personas atendidas, quién reportó), nombres de clientes, fotos de prendas e instalaciones y textos de los grupos.
- **Teléfonos:** se guardan los de los remitentes (`reports.sender_phone`), sólo visibles para admins. **No** se envían a la IA.
- **IA:** recibe textos, hasta 4 fotos por reporte y nombres de catálogo. Si se requiere que nada salga de la empresa, se desactiva la IA (llave vacía) o se configura un proveedor local (documento 05).
- **Rechazados:** los reportes rechazados y sus archivos se borran a los 30 días.
- **Teléfonos de los usuarios:** la copia sin conexión se borra al cerrar sesión.

## Buenas prácticas recomendadas

1. **Llave de GitHub como *Deploy key*** de sólo lectura en el repositorio, no como llave de una cuenta personal (documento 09).
2. **Respaldos fuera del servidor y cifrados**, con una prueba de restauración periódica (documento 11).
3. **Cambiar las contraseñas iniciales** que mostró el instalador o el importador de Excel.
4. **Quitar el acceso** (Configuración → Personas) a quien deje la empresa. Su historial se conserva.
5. **Pocos súper administradores.** La app impide quedarse sin ninguno.
6. **Límite de gasto** mensual en la cuenta de OpenAI.
7. **Rotar `EVOLUTION_API_KEY`** si se compartió de más:
   1. Cambiarla en `.env`.
   2. `docker compose up -d app evolution`.
   3. Volver a entrar al panel con la nueva. La sesión de WhatsApp se conserva.
8. **No cambiar `POSTGRES_PASSWORD`** sin migrar la base de Evolution. Con la base ya creada, Evolution dejaría de conectarse.
9. **Mantener al día Ubuntu** (`sudo apt update && sudo apt upgrade`), Docker y Windows Server. Hacer un respaldo antes.
10. **Si se sospecha un acceso indebido:**
    1. Cambiar las contraseñas de los súper admins.
    2. Cerrar todas las sesiones: `docker compose exec -T app node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/bitacora.db').exec('DELETE FROM sessions')"`.
    3. Rotar `EVOLUTION_API_KEY` y la llave de OpenAI.
    4. Revisar el historial de las incidencias (`events`).
