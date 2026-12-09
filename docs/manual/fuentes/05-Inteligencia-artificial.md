# 05. Inteligencia artificial

La IA es **opcional**. Sin llave (`OPENAI_API_KEY` vacío) la app funciona completa con captura manual y el asistente no aparece. La IA nunca aprueba, rechaza ni crea nada por su cuenta.

## Qué hace

| Función | Dónde | Qué recibe el proveedor |
|---|---|---|
| **Propuesta de incidencia y tareas** | Bandeja | Los textos del reporte, hasta 4 fotos, el catálogo del área (categorías, acciones, departamentos, clientes, responsables) y hasta 6 incidencias pasadas parecidas como ejemplo |
| **Asistente** | Pantalla Asistente | La pregunta, el historial de la conversación y los resultados de las herramientas de consulta |
| **Siguiente pregunta** | Al terminar cada respuesta | Lo que se acaba de mostrar, lo ya preguntado y señales de la operación |
| **Dictado** | Micrófono del asistente | El audio grabado (no se guarda) y una lista de términos del catálogo para mejorar la transcripción |

**Nunca se envían** los números de teléfono. Los datos van al proveedor configurado (hoy OpenAI) bajo sus términos de API, que no usan los datos para entrenar modelos por defecto.

## Propuesta de incidencia (`backend/src/ai/drafts.ts`)

1. Cada mensaje nuevo de un reporte reinicia una espera de `AI_QUIET_SECONDS` (30 s). La propuesta se genera cuando el reporte "se calmó", para no gastar en algo que sigue llegando.
2. La propuesta se encola en `report_drafts`:
   - **Estados:** `queued` → `running` → `ready` o `failed`.
   - **Al reiniciar:** si la app se reinicia, la cola se retoma.
   - **Sin repetir trabajo:** `fingerprint` evita regenerar si el reporte no cambió.
3. El modelo devuelve JSON con esquema estricto (`json_schema`): descripción, categoría, prioridad, clientes, departamentos y tareas.
4. `sanitizeTasks` valida todo contra el catálogo del área. Una acción o responsable que no existe se descarta, y se dejan a lo más 4 tareas.
5. El admin ve la propuesta en la bandeja, la corrige y aprueba. **Regenerar** la pide de nuevo.

## Asistente (`backend/src/ai/assistant/`)

- **`service.ts`:** ciclo de conversación con herramientas, de hasta 6 rondas por pregunta y hasta 3 gráficas por respuesta. Responde en streaming (SSE) para que el texto aparezca mientras se escribe.
- **`tools.ts`:** herramientas de **sólo lectura**. El modelo nunca escribe SQL. El alcance sale de la sesión: no puede consultar otra área ni las tareas de otra persona aunque se lo pidan. Las herramientas son:
  - `indicadores` y `ranking`;
  - `buscarIncidencias` y `detalleIncidencia`;
  - `buscarTareas` y `seguimiento`;
  - `serieTiempo`, `apelaciones` y `catalogos`;
  - `grafica` y `tablaComparativa`.
- **`visuals.ts`:**
  - **Tipos:** gráficas de barras, líneas, apiladas y tablas.
  - **Cifras:** el modelo sólo elige qué mostrar; los números los calcula el servidor con las mismas consultas de Indicadores.
  - **Guardado:** quedan guardadas con la conversación como foto de ese momento.
- **`followUps.ts`:** propone la siguiente pregunta. El servidor valida que no repita, no proponga acciones y no invente cifras. Se acepta tocándola o respondiendo "sí".
- **Conversaciones:** son por usuario (`ai_conversations`, `ai_messages`) y se pueden borrar.
- **Límites:**
  - preguntas de 2,000 caracteres como máximo;
  - hasta 40 preguntas y 40 dictados cada 10 minutos por persona; después responde 429 "Espera unos minutos".

## Dictado (`ai/assistant/dictation.ts`)

- **Grabación:** el micrófono graba en el navegador y sube el audio (`POST /api/assistant/transcribe`, hasta 25 MB). Grabar en vivo requiere HTTPS. Por `http://IP`, el botón abre la grabadora o el selector de archivos.
- **Transcripción:** se pasan hasta 150 términos del catálogo (clientes, departamentos, personas) para que se transcriban bien.
- **Revisión:** el texto queda en la caja para revisarlo antes de enviar. El audio no se guarda.

## Configuración (`.env`)

| Variable | Por defecto | Uso |
|---|---|---|
| `AI_PROVIDER` | `openai` | Proveedor |
| `OPENAI_API_KEY` | vacío | Llave. Vacía = sin IA |
| `AI_MODEL` | `gpt-5.4-mini` | Propuestas de incidencia y tareas |
| `AI_CHAT_MODEL` | `gpt-5.4-mini` | Asistente |
| `AI_TRANSCRIBE_MODEL` | `gpt-transcribe` | Dictado |
| `AI_QUIET_SECONDS` | `30` | Silencio del reporte antes de generar la propuesta |

**Cambiar la llave o el modelo:**

1. Editar `.env` en el servidor.
2. Aplicar con `docker compose up -d app`. Recrea sólo la app; lo demás sigue corriendo.

Al arrancar, el registro de la app dice qué proveedor y modelo usa (`docker compose logs app | grep IA`).

## Cambiar de proveedor

La app sólo conoce las interfaces de `ai/ports.ts`: `IncidentGenerator`, `TaskGenerator`, `AssistantModel`, `FollowUpGenerator` y `SpeechTranscriber`. Los proveedores viven en `ai/infra/`. Cualquier servicio compatible con la API de Chat Completions de OpenAI sirve con `ChatCompletionsProvider`, por ejemplo DeepSeek, Mistral o un servidor local tipo Ollama o vLLM.

1. **Crear el proveedor:** `ai/infra/<proveedor>.ts`, siguiendo el ejemplo de `openai.ts`, con:
   - `baseURL`, llave y modelos;
   - `supportsImages`: si acepta fotos;
   - `structuredOutput`: `json_schema` o `json_object`.
2. **Registrarlo:** agregar su `case` en `ai/infra/index.ts` y sus variables en `config.ts`.
3. **Activarlo:** poner `AI_PROVIDER=<proveedor>` en `.env`.

Nada fuera de `infra/` cambia. Si el proveedor no transcribe audio, el micrófono no aparece.

## Costos

- **Modelo de cobro:** el proveedor cobra por tokens. Un reporte típico con 1 a 4 fotos y el catálogo cuesta fracciones de centavo de dólar con un modelo *mini*. El asistente cuesta más por pregunta, porque consulta varias herramientas.
- **Control de gasto:** se recomienda poner un límite mensual de gasto en la cuenta del proveedor (OpenAI: Settings → Limits).
- **Sin crédito:** si la llave se queda sin saldo, la propuesta queda `failed` con el error visible en la bandeja. El admin captura a mano; nada se detiene.

## Pruebas

Las pruebas del backend usan un proveedor falso (`setAiProvider`), así que no gastan ni tocan la red (`backend/test/areas.test.ts`).
