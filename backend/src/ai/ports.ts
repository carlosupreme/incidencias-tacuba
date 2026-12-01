/**
 * Puertos de IA: lo único que el resto de la app sabe de un modelo.
 *
 * Aquí no aparece OpenAI ni DeepSeek. Un proveedor nuevo implementa estas
 * interfaces en `ai/infra/` y se elige con AI_PROVIDER.
 */
export interface NamedOption {
    id: number;
    name: string;
}

export interface ReportImage {
    mime: string;
    base64: string;
}

export interface ReportMessage {
    sender: string;
    /** Hora local legible, para distinguir turnos. */
    time: string;
    kind: string;
    text: string;
    image?: ReportImage;
}

export interface PastIncident {
    description: string;
    clients: string[];
    departments: string[];
    category: string | null;
    priority: string;
    tasks: { action: string; topic: string; assignee: string }[];
}

// --- Generación de incidencias ---

export interface IncidentGenerationInput {
    areaName: string;
    groupName: string;
    otherGroups: string[];
    reportedAt: string;
    messages: ReportMessage[];
    clients: NamedOption[];
    departments: NamedOption[];
    categories: NamedOption[];
    examples: PastIncident[];
}

export interface GeneratedIncident {
    isIncident: boolean;
    notIncidentReason: string;
    description: string;
    reporter: string;
    clientIds: number[];
    departmentIds: number[];
    categoryId: number | null;
    priority: "alta" | "media" | "baja";
    correctChat: boolean;
    rationale: string;
}

export interface IncidentGenerator {
    generateIncident(input: IncidentGenerationInput): Promise<GeneratedIncident>;
}

// --- Generación de tareas ---

export interface TaskGenerationInput {
    areaName: string;
    reportedAt: string;
    incident: {
        description: string;
        clients: string[];
        departments: string[];
        category: string | null;
        priority: string;
    };
    actionTypes: NamedOption[];
    assignees: (NamedOption & { title: string; pendingTasks: number })[];
    defaultDueDays: number;
    examples: PastIncident[];
}

export interface GeneratedTask {
    actionTypeId: number;
    topic: string;
    assigneeId: number | null;
    dueInDays: number;
    rationale: string;
}

export interface TaskGenerator {
    generateTasks(input: TaskGenerationInput): Promise<GeneratedTask[]>;
}

// --- Asistente con herramientas ---

export interface ToolSpec {
    name: string;
    description: string;
    /** JSON Schema de los argumentos. */
    parameters: Record<string, unknown>;
}

export interface ToolCall {
    id: string;
    name: string;
    arguments: string;
}

export type AssistantMessage =
    | { role: "user"; content: string }
    | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
    | { role: "tool"; toolCallId: string; content: string };

export interface AssistantRequest {
    system: string;
    messages: AssistantMessage[];
    tools: ToolSpec[];
    signal?: AbortSignal;
}

export interface AssistantTurn {
    text: string;
    toolCalls: ToolCall[];
}

export interface AssistantModel {
    /** Un turno del modelo; `onText` recibe la respuesta conforme se escribe. */
    respond(request: AssistantRequest, onText: (delta: string) => void): Promise<AssistantTurn>;
}

// --- Siguiente pregunta sugerida ---

export interface FollowUpInput {
    userName: string;
    role: "admin" | "supervisor";
    /** Área o "todas las áreas". */
    scopeLabel: string;
    today: string;
    question: string;
    answer: string;
    /** Lo que las herramientas acaban de devolver. */
    seen: string[];
    /** Lo que ya se preguntó en esta conversación: no se vuelve a sugerir. */
    recentQuestions: string[];
    /** Hechos actuales de la operación que podrían merecer atención. */
    signals: string[];
    /** Por qué se descartó el intento anterior, para no repetir el error. */
    rejected?: string;
}

export interface GeneratedFollowUp {
    shouldSuggest: boolean;
    /** El hallazgo concreto que motiva la sugerencia. */
    hook: string;
    /** Lo que ve la persona: "¿Te gustaría ver…?". */
    question: string;
    /** La consulta exacta que se ejecuta si acepta. */
    query: string;
}

export interface FollowUpGenerator {
    suggestFollowUp(input: FollowUpInput, signal?: AbortSignal): Promise<GeneratedFollowUp>;
}

// --- Voz a texto ---

export interface AudioClip {
    data: Uint8Array;
    /** Tipo sin parámetros, por ejemplo `audio/webm`. */
    mime: string;
}

export interface TranscriptionHints {
    /** Idioma esperado, ISO-639-1. */
    language: string;
    /** Palabras propias de la operación que el modelo debe reconocer: hoteles, personas, áreas. */
    vocabulary: string[];
}

export interface SpeechTranscriber {
    transcribe(clip: AudioClip, hints: TranscriptionHints, signal?: AbortSignal): Promise<string>;
}

export interface AiProvider {
    readonly name: string;
    readonly model: string;
    /** Si el proveedor acepta fotos; si no, se le manda sólo el texto. */
    readonly supportsImages: boolean;
    readonly incidents: IncidentGenerator;
    readonly tasks: TaskGenerator;
    readonly assistant: AssistantModel;
    readonly followUps: FollowUpGenerator;
    /** Nulo si el proveedor no transcribe audio; la app entonces oculta el micrófono. */
    readonly speech: SpeechTranscriber | null;
}
