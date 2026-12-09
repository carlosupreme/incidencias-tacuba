# Presentación e índice del manual

## Qué es este manual

Documentación técnica de la **Bitácora de incidencias**, software propiedad de **TACUBA DRY CLEAN S.A. de C.V.** Describe cómo está construido el sistema, cómo funciona cada parte, cómo se instaló en el servidor de la empresa y cómo se opera, actualiza, respalda, reinstala y modifica.

Está escrito para quien administre o desarrolle el sistema: personal de sistemas, un proveedor de TI o un programador que lo vaya a mantener. Supone conocimientos básicos de Linux, Docker, redes y desarrollo web.

## Qué hace el sistema, en un párrafo

Reemplaza la bitácora en Excel de incidencias de calidad que se reportaban por WhatsApp.

1. **Entrada:** un número de WhatsApp dedicado, conectado mediante **Evolution API**, escucha los grupos de la operación.
2. **Bandeja:** cada reporte (fotos, videos, audios y texto) llega a una bandeja. Ahí un administrador lo aprueba, lo une con otro, lo separa o lo rechaza. Con una llave de OpenAI, la inteligencia artificial propone la incidencia y sus tareas.
3. **Incidencia:** al aprobar, se crea la incidencia con folio consecutivo por área (por ejemplo `LAV-0301`) y se asignan tareas a supervisión.
4. **Seguimiento:** los supervisores registran desde su teléfono a quién capacitaron o retroalimentaron, aun sin señal de red. Los administradores siguen los indicadores, resuelven apelaciones y consultan a un asistente de IA.

## Mapa de documentos

| # | Documento | Contenido |
|---|---|---|
| 00 | Presentación e índice | Este documento, glosario y datos de la instalación |
| 01 | Arquitectura del sistema | Componentes, tecnologías, estructura del código, flujo de datos |
| 02 | Módulos y reglas de negocio | Bandeja, incidencias, tareas, apelaciones, personas atendidas, indicadores, avisos, áreas y permisos |
| 03 | Base de datos | SQLite, esquema completo, migraciones, consultas útiles |
| 04 | WhatsApp y Evolution API | Conexión, webhook, grupos, panel *manager*, sesión |
| 05 | Inteligencia artificial | Propuestas de incidencia, asistente, dictado, proveedores, costos y privacidad |
| 06 | Infraestructura: Docker, Caddy y red | Contenedores, puertos, variables `.env`, HTTPS local, WSL2 y Windows, convivencia con la app Laravel |
| 07 | Dominio y certificados | `bitacora.tintoreriatacuba.com.mx`, Let's Encrypt, acme-dns, renovación |
| 08 | Instalación y reinstalación | Instalar desde cero, la instalación de Tacuba paso a paso, mudanza a otro servidor |
| 09 | Actualizaciones, versiones y GitHub | Botón de actualizar, versiones automáticas, changelog, repositorios, llaves |
| 10 | Modo sin conexión | Service worker, caché, cola de envíos, sincronización y conflictos |
| 11 | Operación, respaldos y solución de problemas | Tareas diarias, respaldos, restauración, registros, fallas comunes, optimización |
| 12 | Desarrollo y modificaciones | Entorno local, pruebas, convenciones, cómo agregar funciones o migraciones |
| 13 | Referencia de la API | Todas las rutas HTTP con su permiso y propósito |
| 14 | Seguridad y accesos | Secretos, cuentas, permisos, puntos de exposición y buenas prácticas |

## Glosario

| Término | Significado |
|---|---|
| **Área** | Unidad de operación (Lavandería `LAV`, Tintorería `TIN`…). Funciona como *tenant*: cada área tiene sus catálogos, grupos, bandeja, incidencias y folios |
| **Reporte** | Lo que una persona manda de corrido a un grupo de WhatsApp (fotos y texto). Es lo que se aprueba o rechaza en la bandeja |
| **Incidencia** | Un reporte aprobado. Tiene folio, categoría, prioridad, clientes, departamentos y tareas |
| **Tarea** | Acción asignada a un responsable (supervisor) con fecha límite. Se cierra al registrar el seguimiento |
| **Seguimiento** | Lo que captura el supervisor al cerrar una tarea: a quién atendió, en qué fecha y notas |
| **Personas atendidas** | Catálogo de las personas o equipos a quienes se dio capacitación o retroalimentación |
| **Apelación / corrección** | Solicitudes del supervisor: "esta tarea no es mía" o "este dato de la tarea está mal" |
| **Súper administrador** | Usuario con permiso para administrar personas, áreas, WhatsApp, clientes y actualizaciones |
| **Evolution API** | Servidor de código abierto que mantiene la sesión de WhatsApp del número del sistema |
| **Caddy** | Servidor web que pone HTTPS delante de la app y del panel de Evolution |
| **PWA** | *Progressive Web App*: la app web se puede instalar en el teléfono como una app |
| **Service worker** | Programa del navegador que guarda la app para abrir sin red y entrega notificaciones |
| **WSL2** | *Windows Subsystem for Linux*: el Ubuntu que corre dentro del Windows Server de Tacuba |

## Datos de la instalación de Tacuba (resumen)

| Dato | Valor |
|---|---|
| Servidor | Windows Server con Ubuntu 24.04 en WSL2 (distribución `Ubuntu-24.04`) |
| IP del servidor en la red local | `192.168.3.97` |
| Carpeta de la instalación (en WSL) | `/home/administrador/incidencias` (usuario `administrador`) |
| Dirección principal | `https://bitacora.tintoreriatacuba.com.mx` |
| Por IP (respaldo) | `https://192.168.3.97:8443` |
| Panel de WhatsApp (Evolution) | `https://bitacora.tintoreriatacuba.com.mx:8444/manager` |
| SSH a WSL | Puerto `2223` de Windows, reenviado al `2222` de WSL |
| Repositorio oficial | `github.com/sistemaTacuba/Tacuba-incidencias` (privado) |
| Respaldos | Cada noche a las 2:30 en `/var/backups/bitacora` (dentro de WSL), se guardan 14 |
| Otra app en el mismo servidor | App Laravel con nginx en el puerto 80 (no se modificó, salvo un redireccionamiento del dominio) |

Las contraseñas y llaves **no están en este manual**. Viven en el archivo `.env` de la instalación (ver documento 14).

## Cómo regenerar este manual

Los capítulos se escriben en Markdown, en `docs/manual/fuentes/` del repositorio. Para producir los DOCX y PDF hacen falta Node y LibreOffice:

```bash
cd docs/manual
npm install
npm run generar
```

Deja un `.docx` y un `.pdf` por capítulo en `docx/` y `pdf/`, más `Manual técnico completo.docx` y `.pdf` con todo junto. Si se corrige el manual, conviene editar el `.md` y regenerar. Un cambio hecho directamente en el `.docx` se pierde la próxima vez que se genere.
