import OpenAI, { toFile } from "openai";
import type {
    AiProvider, AssistantMessage, AssistantModel, AssistantRequest, AssistantTurn, AudioClip, FollowUpGenerator, FollowUpInput, GeneratedFollowUp, GeneratedIncident, GeneratedTask, IncidentGenerationInput,
    IncidentGenerator, SpeechTranscriber, TaskGenerationInput, TaskGenerator, ToolCall, TranscriptionHints,
} from "../ports.ts";
import { followUpPrompt, incidentPrompt, tasksPrompt, type PromptPart, type StructuredPrompt } from "../prompts.ts";

/**
 * Adaptador para APIs con el formato de Chat Completions.
 *
 * Se usa este formato y no uno exclusivo de OpenAI para que otro proveedor
 * compatible (DeepSeek) sea sólo otra configuración en `ai/infra/`.
 */
export interface ChatCompletionsConfig {
    name: string;
    apiKey: string;
    baseURL?: string;
    model: string;
    chatModel: string;
    supportsImages: boolean;
    /** `json_schema` exige el formato; `json_object` para proveedores que sólo garantizan JSON válido. */
    structuredOutput: "json_schema" | "json_object";
    /** Esfuerzo de razonamiento al generar; omitir en modelos que no lo aceptan. */
    reasoningEffort?: "low" | "medium";
    /** Esfuerzo con herramientas: algunos modelos sólo aceptan `none` en este formato. */
    toolReasoningEffort?: "none" | "low" | "medium";
    /** Modelo de voz a texto; sin él, el proveedor no ofrece dictado. */
    transcriptionModel?: string;
}

const AUDIO_EXTENSIONS: Record<string, string> = {
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/mp4": "m4a",
    "audio/m4a": "m4a",
    "audio/x-m4a": "m4a",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/wav": "wav",
    "audio/wave": "wav",
    "audio/x-wav": "wav",
    "audio/flac": "flac",
    "audio/x-flac": "flac",
};

type ApiMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;
type ApiPart = OpenAI.Chat.Completions.ChatCompletionContentPart;

function toApiParts(parts: PromptPart[], images: boolean): ApiPart[] {
    const out: ApiPart[] = [];
    for (const part of parts) {
        if (part.type === "text") out.push({ type: "text", text: part.text });
        else if (images) out.push({ type: "image_url", image_url: { url: `data:${part.image.mime};base64,${part.image.base64}`, detail: "low" } });
    }
    return out;
}

function toApiMessages(system: string, messages: AssistantMessage[]): ApiMessage[] {
    const out: ApiMessage[] = [{ role: "system", content: system }];
    for (const message of messages) {
        if (message.role === "user") out.push({ role: "user", content: message.content });
        else if (message.role === "tool") out.push({ role: "tool", tool_call_id: message.toolCallId, content: message.content });
        else {
            out.push({
                role: "assistant",
                content: message.content || null,
                ...(message.toolCalls?.length
                    ? { tool_calls: message.toolCalls.map((call) => ({ id: call.id, type: "function" as const, function: { name: call.name, arguments: call.arguments } })) }
                    : {}),
            });
        }
    }
    return out;
}

export class ChatCompletionsProvider implements AiProvider, IncidentGenerator, TaskGenerator, AssistantModel, FollowUpGenerator, SpeechTranscriber {
    readonly name: string;
    readonly model: string;
    readonly supportsImages: boolean;
    readonly incidents: IncidentGenerator = this;
    readonly tasks: TaskGenerator = this;
    readonly assistant: AssistantModel = this;
    readonly followUps: FollowUpGenerator = this;
    readonly speech: SpeechTranscriber | null;

    private readonly config: ChatCompletionsConfig;
    private readonly client: OpenAI;

    constructor(config: ChatCompletionsConfig) {
        this.config = config;
        this.name = config.name;
        this.model = config.model;
        this.supportsImages = config.supportsImages;
        this.speech = config.transcriptionModel ? this : null;
        this.client = new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL, timeout: 90_000, maxRetries: 2 });
    }

    private get effort() {
        return this.config.reasoningEffort ? { reasoning_effort: this.config.reasoningEffort } : {};
    }

    private async structured<T>(prompt: StructuredPrompt<T>, signal?: AbortSignal): Promise<T> {
        const strict = this.config.structuredOutput === "json_schema";
        const system = strict ? prompt.system : `${prompt.system}\n\nResponde sólo con un objeto JSON que cumpla este esquema:\n${JSON.stringify(prompt.schema)}`;
        const completion = await this.client.chat.completions.create({
            model: this.config.model,
            messages: [
                { role: "system", content: system },
                { role: "user", content: toApiParts(prompt.parts, this.supportsImages) },
            ],
            response_format: strict
                ? { type: "json_schema", json_schema: { name: prompt.name, strict: true, schema: prompt.schema } }
                : { type: "json_object" },
            max_completion_tokens: 4000,
            ...this.effort,
        }, { signal });
        const choice = completion.choices[0];
        if (choice?.message.refusal) throw new Error(`El modelo no quiso responder: ${choice.message.refusal}`);
        if (choice?.finish_reason === "length") throw new Error("La respuesta del modelo quedó incompleta");
        const content = choice?.message.content;
        if (!content) throw new Error("El modelo no devolvió contenido");
        return prompt.parse(JSON.parse(content));
    }

    generateIncident(input: IncidentGenerationInput): Promise<GeneratedIncident> {
        return this.structured(incidentPrompt(input));
    }

    generateTasks(input: TaskGenerationInput): Promise<GeneratedTask[]> {
        return this.structured(tasksPrompt(input));
    }

    suggestFollowUp(input: FollowUpInput, signal?: AbortSignal): Promise<GeneratedFollowUp> {
        return this.structured(followUpPrompt(input), signal);
    }

    async transcribe(clip: AudioClip, hints: TranscriptionHints, signal?: AbortSignal): Promise<string> {
        const model = this.config.transcriptionModel!;
        const extension = AUDIO_EXTENSIONS[clip.mime] ?? "webm";
        const file = await toFile(clip.data, `dictado.${extension}`, { type: clip.mime });
        // `gpt-transcribe` recibe el vocabulario como palabras clave; los anteriores, como contexto.
        const guidance = model === "gpt-transcribe"
            ? { languages: [hints.language], keywords: hints.vocabulary }
            : { language: hints.language, prompt: `Bitácora de incidencias de una lavandería. Nombres frecuentes: ${hints.vocabulary.join(", ")}.`.slice(0, 900) };
        const result = await this.client.audio.transcriptions.create({ file, model, response_format: "json", ...guidance }, { signal });
        return result.text.trim();
    }

    async respond(request: AssistantRequest, onText: (delta: string) => void): Promise<AssistantTurn> {
        const stream = await this.client.chat.completions.create(
            {
                model: this.config.chatModel,
                messages: toApiMessages(request.system, request.messages),
                tools: request.tools.map((tool) => ({
                    type: "function" as const,
                    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
                })),
                max_completion_tokens: 4000,
                stream: true,
                ...(this.config.toolReasoningEffort ? { reasoning_effort: this.config.toolReasoningEffort } : {}),
            },
            { signal: request.signal },
        );

        let text = "";
        const calls = new Map<number, ToolCall>();
        for await (const chunk of stream) {
            const delta = chunk.choices[0]?.delta;
            if (!delta) continue;
            if (delta.content) {
                text += delta.content;
                onText(delta.content);
            }
            // Los argumentos de cada herramienta llegan en pedazos, identificados por índice.
            for (const part of delta.tool_calls ?? []) {
                const call = calls.get(part.index) ?? { id: "", name: "", arguments: "" };
                if (part.id) call.id = part.id;
                if (part.function?.name) call.name += part.function.name;
                if (part.function?.arguments) call.arguments += part.function.arguments;
                calls.set(part.index, call);
            }
        }
        return { text, toolCalls: [...calls.values()] };
    }
}
