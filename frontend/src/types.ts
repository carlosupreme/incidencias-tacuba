export type Role = "admin" | "supervisor";
export type Priority = "alta" | "media" | "baja";

export interface AreaRef { id: number; name: string; code: string }
export interface User {
    id: number;
    name: string;
    username: string;
    role: Role;
    title: string;
    isSuperAdmin: boolean;
    /** Áreas asignadas y activas. */
    areas: AreaRef[];
    /** Es admin y tiene todas las áreas asignadas. */
    canViewAll: boolean;
}
export interface ManagedUser extends Omit<User, "canViewAll"> { active: boolean; pendingTasks: number }
export interface ManagedArea extends AreaRef {
    active: boolean;
    incidents: number;
    groups: number;
    users: number;
    categories: number;
    actionTypes: number;
    departments: number;
}
export interface ManagedGroup {
    id: number;
    name: string;
    jid: string | null;
    monitored: boolean;
    areaId: number | null;
    areaName: string | null;
    pending: number;
    incidents: number;
}
export interface Named { id: number; name: string }
export interface CatalogItem extends Named { active: boolean }
export interface Chat extends Named { jid: string | null; monitored: boolean }
export interface Assignee extends Named { title: string; role: Role }

export interface Catalogs {
    clients: CatalogItem[];
    departments: CatalogItem[];
    categories: CatalogItem[];
    actionTypes: CatalogItem[];
    chats: Chat[];
    assignees: Assignee[];
    /** El servidor corre en modo demostración (WhatsApp simulado). */
    demo: boolean;
    /** Hay un proveedor de IA configurado. */
    ai: boolean;
    /** El proveedor puede transcribir audio. */
    voice: boolean;
}

export interface Message {
    id: number;
    kind: "text" | "image" | "video" | "audio" | "document";
    text: string;
    sentAt: string;
    isReply: boolean;
    hasMedia: boolean;
    mime: string | null;
    fileName: string | null;
    senderName: string;
}

export interface DuplicateHint {
    reportId: number;
    status: string;
    chatName: string;
    senderName: string;
    firstAt: string;
    incidentId: number | null;
    folio: number | null;
    folioLabel: string | null;
    reason: string;
    preview: string;
}

export interface DraftTask {
    actionTypeId: number | null;
    topic: string;
    assigneeId: number | null;
    dueDate: string;
    rationale: string;
}

export interface DraftData {
    isIncident: boolean;
    notIncidentReason: string;
    rationale: string;
    incident: {
        description: string;
        reporter: string;
        clientIds: number[];
        departmentIds: number[];
        categoryId: number | null;
        priority: Priority;
        correctChat: boolean;
    };
    tasks: DraftTask[];
}

export interface ReportDraft {
    status: "queued" | "running" | "ready" | "failed";
    data: DraftData | null;
    error: string;
    updatedAt: string;
}

export interface Report {
    id: number;
    chat: Named;
    senderName: string;
    senderPhone: string | null;
    firstAt: string;
    lastAt: string;
    status: string;
    rejectReason: string;
    reviewedAt: string | null;
    messages: Message[];
    suggestion?: { description: string; reporter: string; clientIds: number[]; reportedAt: string };
    draft?: ReportDraft | null;
    duplicates?: DuplicateHint[];
}

export interface Incident {
    id: number;
    area: AreaRef;
    folio: number;
    folioLabel: string;
    description: string;
    reportedAt: string;
    correctChat: boolean | null;
    reporter: string;
    category: Named | null;
    priority: Priority;
    status: "abierta" | "atendida" | "cancelada";
    source: "whatsapp" | "manual" | "excel";
    position: string;
    person: string;
    notes: string;
    chats: Named[];
    clients: Named[];
    departments: Named[];
    tasksTotal: number;
    tasksDone: number;
    tasksOverdue: number;
    tasksInReview: number;
    mediaCount: number;
}

export type TaskField = "action_type" | "topic" | "assignee" | "due_date";

export interface Task {
    id: number;
    area: AreaRef;
    incidentId: number;
    folio: number;
    folioLabel: string;
    incidentDescription: string;
    incidentPriority: Priority;
    incidentStatus: string;
    reportedAt: string;
    clients: Named[];
    actionType: Named;
    topic: string;
    assignee: Named;
    dueDate: string | null;
    status: "pendiente" | "en_revision" | "realizada";
    overdue: boolean;
    subjects: string;
    /** A quién se atendió, ya como personas del catálogo; vacío en lo capturado como frase. */
    subjectNames: string[];
    doneDate: string | null;
    notes: string;
    completedAt: string | null;
    openRequest: { id: number; kind: "appeal" | "correction"; field: TaskField | null; reason: string; createdAt: string } | null;
    lastRequest: { kind: "appeal" | "correction"; field: TaskField | null; status: string; note: string; resolvedAt: string | null } | null;
    canAppeal: boolean;
    rejectedFields: TaskField[];
}

export interface TaskRequest {
    id: number;
    area: AreaRef;
    kind: "appeal" | "correction";
    field: TaskField | null;
    fieldLabel: string | null;
    reason: string;
    status: "pending" | "accepted" | "rejected";
    requester: { id: number; name: string };
    resolverName: string | null;
    resolutionNote: string;
    resolvedAt: string | null;
    createdAt: string;
    pausedDays: number;
    suggestedDueDate: string | null;
    task: {
        id: number;
        incidentId: number;
        folioLabel: string;
        incidentDescription: string;
        actionType: Named;
        topic: string;
        assignee: Named;
        dueDate: string | null;
    };
}

export interface Conversation { id: number; title: string; updatedAt: string }
/** La siguiente pregunta que ofrece el asistente. */
export interface FollowUp { hook: string; question: string; query: string }
export interface ChatMessage { id: number; role: "user" | "assistant"; content: string; tools: string[]; visuals: Visual[]; suggestion: FollowUp | null; createdAt: string }

export interface DeltaCell { delta: number; text: string; tone: "bien" | "mal" | "igual" }
export type TableCell = string | DeltaCell;
interface VisualBase { title: string; subtitle: string; generatedAt: string }
export interface BarsVisual extends VisualBase {
    kind: "bars";
    dimensionLabel: string;
    unit: string;
    currentLabel: string;
    previousLabel: string | null;
    good: "up" | "down" | "neutral";
    rows: { label: string; value: number; previous: number | null }[];
    hidden: number;
}
export interface LineVisual extends VisualBase {
    kind: "line";
    unit: string;
    currentLabel: string;
    previousLabel: string | null;
    points: { label: string; value: number; previousLabel: string | null; previous: number | null }[];
    note: string | null;
}
export interface StackVisual extends VisualBase {
    kind: "stack";
    rows: { label: string; done: number; open: number; overdue: number; total: number }[];
}
export interface TableVisual extends VisualBase {
    kind: "table";
    columns: { key: string; label: string; numeric: boolean }[];
    rows: Record<string, TableCell>[];
    hidden: number;
}
export type Visual = BarsVisual | LineVisual | StackVisual | TableVisual;

export interface IncidentDetail extends Incident {
    tasks: Task[];
    reports: { id: number; status: string; chatName: string; senderName: string; firstAt: string; messages: Message[] }[];
    events: { id: number; detail: string; createdAt: string; userName: string | null }[];
}

export interface IncidentPage { total: number; page: number; pageSize: number; items: Incident[] }

export interface IncidentInput {
    description: string;
    reportedAt: string;
    correctChat: boolean | null;
    reporter: string;
    categoryId: number | null;
    priority: Priority;
    clientIds: number[];
    departmentIds: number[];
    chatIds: number[];
    notes: string;
}

export interface TaskInput { actionTypeId: number; topic: string; assigneeId: number; dueDate: string | null }

export interface Notice { id: number; kind: string; title: string; body: string; link: string; read: boolean; createdAt: string }

export interface AppSettings { groupingMinutes: number; taskDueDays: number; duplicateHours: number }

export interface Count { name: string; total: number }
/** Persona atendida: a quién se capacitó, retroalimentó o dio seguimiento. */
export interface Subject { id: number; name: string; active: boolean; uses: number; lastUsed: string | null }
export interface SubjectCount { name: string; group: boolean; total: number; previous: number; actions: Count[] }
/** Un valor con el del periodo anterior al lado. */
export interface Compared { name: string; total: number; previous: number }
export interface PeriodSummary {
    incidents: { total: number; attended: number; open: number; withoutTasks: number; wrongChat: number; unidentified: number };
    tasks: { total: number; done: number; pending: number; inReview: number; overdue: number; avgDays: number | null };
}
export interface Stats {
    from: string;
    to: string;
    previousFrom: string;
    previousTo: string;
    current: PeriodSummary;
    previous: PeriodSummary;
    byDay: { day: string; total: number }[];
    previousByDay: { day: string; total: number }[];
    byMonth: { month: string; total: number; attended: number; tasks: number; tasksDone: number }[];
    byCategory: Compared[];
    byClient: Compared[];
    byDepartment: Compared[];
    byChat: Compared[];
    byArea: Compared[];
    byReporter: Count[];
    byActionType: Count[];
    byAssignee: { name: string; total: number; done: number; pending: number; inReview: number; overdue: number }[];
    bySubject: SubjectCount[];
    overdueNow: Count[];
}

export interface WhatsAppStatus {
    demo: boolean;
    configured: boolean;
    state: "open" | "connecting" | "close" | "unknown" | "not_configured";
    instance: string;
    monitoredChats: number;
    lastMessageAt: string | null;
}

export interface SystemCommit {
    commit: string;
    fecha: string;
    autor?: string;
    mensaje: string;
    /** Versión (etiqueta vX.Y.Z) y cuántos commits trae después de ella. */
    nombre?: string;
    adicionales?: number;
}
/** Una versión publicada (etiqueta de GitHub) con sus notas en Markdown. */
export interface Release { name: string; date: string; notes: string; installed: boolean }
/** La versión instalada, para cualquier usuario. */
export interface InstalledRelease { name: string; extra: number; commit: string | null; date: string | null; notes: string }
/** Actualizaciones desde GitHub (deploy/actualizar.sh en el servidor). */
export interface SystemStatus {
    connected: boolean;
    running: boolean;
    request: { action: string; by: string; at: string } | null;
    repo: string | null;
    branch: string | null;
    version: SystemCommit | null;
    checkedAt: string | null;
    checkError: string | null;
    pending: SystemCommit[];
    pendingTotal: number;
    releases: Release[];
    update: {
        estado?: "en_curso" | "listo" | "revertido" | "fallo";
        paso?: string | null;
        detalle?: string | null;
        inicio?: string;
        fin?: string | null;
        por?: string;
        desde?: string;
        hacia?: string;
        registro?: string[];
    } | null;
}
