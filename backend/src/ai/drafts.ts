import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.ts";
import { db } from "../db/database.ts";
import { getAreaSettings } from "../settings.ts";
import { emitToAdmins } from "../sse.ts";
import { similarity } from "../text.ts";
import { addDays, localDate, nowIso } from "../time.ts";
import { getAiProvider } from "./infra/index.ts";
import type { AiProvider, GeneratedTask, NamedOption, PastIncident, ReportMessage } from "./ports.ts";

/**
 * Borradores de IA para la bandeja: cuando un reporte deja de recibir mensajes,
 * la IA propone la incidencia y sus tareas. El admin aprueba o edita; la IA
 * nunca crea ni rechaza nada por su cuenta.
 */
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
        priority: "alta" | "media" | "baja";
        correctChat: boolean;
    };
    tasks: DraftTask[];
}

const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const MAX_PARALLEL = 2;

const timers = new Map<number, NodeJS.Timeout>();
const queue: number[] = [];
const active = new Set<number>();

const dateTime = new Intl.DateTimeFormat("es-MX", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
const timeOnly = new Intl.DateTimeFormat("es-MX", { hour: "numeric", minute: "2-digit" });

function setStatus(reportId: number, status: "queued" | "running" | "failed", error = "") {
    db.run(
        `INSERT INTO report_drafts (report_id, status, error, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (report_id) DO UPDATE SET status = excluded.status, error = excluded.error, updated_at = excluded.updated_at`,
        reportId,
        status,
        error,
        nowIso(),
    );
}

/** Programa la generación; cada mensaje nuevo reinicia la espera. */
export function scheduleDraft(reportId: number, delayMs = config.ai.quietMs) {
    if (!getAiProvider()) return;
    clearTimeout(timers.get(reportId));
    setStatus(reportId, "queued");
    const timer = setTimeout(() => {
        timers.delete(reportId);
        if (!queue.includes(reportId)) queue.push(reportId);
        pump();
    }, delayMs);
    timer.unref();
    timers.set(reportId, timer);
}

export function clearDraft(reportId: number) {
    clearTimeout(timers.get(reportId));
    timers.delete(reportId);
    const index = queue.indexOf(reportId);
    if (index >= 0) queue.splice(index, 1);
    db.run("DELETE FROM report_drafts WHERE report_id = ?", reportId);
}

function pump() {
    while (active.size < MAX_PARALLEL && queue.length > 0) {
        const reportId = queue.shift()!;
        if (active.has(reportId)) continue;
        active.add(reportId);
        generateDraft(reportId)
            .catch((error) => console.error(`[ia] reporte ${reportId}:`, (error as Error).message))
            .finally(() => {
                active.delete(reportId);
                pump();
            });
    }
}

const fingerprintOf = (reportId: number) =>
    crypto
        .createHash("sha256")
        .update(JSON.stringify(db.all("SELECT id, text, media_sha256 FROM messages WHERE report_id = ? ORDER BY id", reportId)))
        .digest("hex");

function examplesFor(areaId: number, text: string, limit = 6): PastIncident[] {
    const rows = db.all<{ id: number; description: string; priority: string; category: string | null }>(
        `SELECT i.id, i.description, i.priority, c.name AS category
         FROM incidents i LEFT JOIN categories c ON c.id = i.category_id
         WHERE i.area_id = ? AND i.status != 'cancelada' AND EXISTS (SELECT 1 FROM tasks t WHERE t.incident_id = i.id)
         ORDER BY i.id DESC LIMIT 600`,
        areaId,
    );
    const ranked = rows
        .map((row, index) => ({ row, index, score: similarity(text, row.description) }))
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .slice(0, limit);

    return ranked.map(({ row }) => ({
        description: row.description,
        priority: row.priority,
        category: row.category,
        clients: db.all<{ name: string }>("SELECT s.name FROM incident_clients l JOIN clients s ON s.id = l.client_id WHERE l.incident_id = ?", row.id).map((x) => x.name),
        departments: db.all<{ name: string }>("SELECT s.name FROM incident_departments l JOIN departments s ON s.id = l.department_id WHERE l.incident_id = ?", row.id).map((x) => x.name),
        tasks: db.all<{ action: string; topic: string; assignee: string }>(
            `SELECT a.name AS action, t.topic, u.name AS assignee FROM tasks t
             JOIN action_types a ON a.id = t.action_type_id JOIN users u ON u.id = t.assignee_id WHERE t.incident_id = ? LIMIT 3`,
            row.id,
        ),
    }));
}

function loadMessages(reportId: number, withImages: boolean): ReportMessage[] {
    const rows = db.all<{ kind: string; text: string; sent_at: string; sender_name: string; media_path: string | null; media_mime: string | null }>(
        "SELECT kind, text, sent_at, sender_name, media_path, media_mime FROM messages WHERE report_id = ? ORDER BY sent_at, id",
        reportId,
    );
    let images = 0;
    return rows.map((row) => {
        const message: ReportMessage = { sender: row.sender_name || "Sin nombre", time: timeOnly.format(new Date(row.sent_at)), kind: row.kind, text: row.text };
        const mime = row.media_mime?.split(";")[0]?.trim().toLowerCase();
        if (withImages && row.kind === "image" && row.media_path && mime && IMAGE_TYPES.has(mime) && images < MAX_IMAGES) {
            const file = path.join(config.dataDir, "media", row.media_path);
            try {
                if (fs.statSync(file).size <= MAX_IMAGE_BYTES) {
                    message.image = { mime, base64: fs.readFileSync(file).toString("base64") };
                    images++;
                }
            } catch {
                // Una foto que ya no está no impide generar con el resto.
            }
        }
        return message;
    });
}

const onlyKnown = (ids: number[], options: NamedOption[]) => [...new Set(ids)].filter((id) => options.some((option) => option.id === id));
const clampDays = (days: number) => Math.max(0, Math.min(30, Math.round(days)));

/**
 * Lo que devuelve un modelo no se confía: cualquier id fuera del catálogo del
 * área se descarta, para que una alucinación no cruce datos entre áreas.
 */
export function sanitizeTasks(tasks: GeneratedTask[], actionTypes: NamedOption[], assignees: NamedOption[], today: string): DraftTask[] {
    return tasks.slice(0, 4).flatMap((task) => {
        const topic = task.topic.trim();
        if (!topic) return [];
        return [{
            actionTypeId: actionTypes.some((type) => type.id === task.actionTypeId) ? task.actionTypeId : null,
            topic,
            assigneeId: task.assigneeId !== null && assignees.some((person) => person.id === task.assigneeId) ? task.assigneeId : null,
            dueDate: addDays(today, clampDays(task.dueInDays)),
            rationale: task.rationale.trim(),
        }];
    });
}

async function buildDraft(provider: AiProvider, reportId: number): Promise<DraftData | null> {
    const report = db.get<{ area_id: number; chat_id: number; first_at: string; status: string; area_name: string; chat_name: string }>(
        `SELECT r.area_id, r.chat_id, r.first_at, r.status, a.name AS area_name, c.name AS chat_name
         FROM reports r JOIN areas a ON a.id = r.area_id JOIN chats c ON c.id = r.chat_id WHERE r.id = ?`,
        reportId,
    );
    if (!report || report.status !== "pending") return null;
    const areaId = report.area_id;

    const clients = db.all<NamedOption>("SELECT id, name FROM clients WHERE active = 1 ORDER BY name");
    const departments = db.all<NamedOption>("SELECT id, name FROM departments WHERE area_id = ? AND active = 1 ORDER BY name", areaId);
    const categories = db.all<NamedOption>("SELECT id, name FROM categories WHERE area_id = ? AND active = 1 ORDER BY name", areaId);
    const actionTypes = db.all<NamedOption>("SELECT id, name FROM action_types WHERE area_id = ? AND active = 1 ORDER BY name", areaId);
    const assignees = db.all<NamedOption & { title: string; pendingTasks: number }>(
        `SELECT u.id, u.name, u.title,
                (SELECT COUNT(*) FROM tasks t WHERE t.assignee_id = u.id AND t.area_id = ? AND t.status != 'realizada') AS pendingTasks
         FROM users u JOIN user_areas ua ON ua.user_id = u.id WHERE ua.area_id = ? AND u.active = 1 AND u.role = 'supervisor' ORDER BY u.name`,
        areaId,
        areaId,
    );
    const otherGroups = db.all<{ name: string }>("SELECT name FROM chats WHERE area_id = ? AND id != ?", areaId, report.chat_id).map((row) => row.name);
    const messages = loadMessages(reportId, provider.supportsImages);
    const text = messages.map((message) => message.text).filter(Boolean).join("\n");
    const examples = examplesFor(areaId, text);
    const reportedAt = dateTime.format(new Date(report.first_at));

    const incident = await provider.incidents.generateIncident({
        areaName: report.area_name,
        groupName: report.chat_name,
        otherGroups,
        reportedAt,
        messages,
        clients,
        departments,
        categories,
        examples,
    });

    const clientIds = onlyKnown(incident.clientIds, clients);
    const departmentIds = onlyKnown(incident.departmentIds, departments);
    const categoryId = incident.categoryId !== null && categories.some((category) => category.id === incident.categoryId) ? incident.categoryId : null;
    const nameOf = (options: NamedOption[], ids: number[]) => ids.map((id) => options.find((option) => option.id === id)!.name);

    let tasks: DraftTask[] = [];
    if (incident.isIncident) {
        const generated = await provider.tasks.generateTasks({
            areaName: report.area_name,
            reportedAt,
            incident: {
                description: incident.description,
                clients: nameOf(clients, clientIds),
                departments: nameOf(departments, departmentIds),
                category: categoryId ? nameOf(categories, [categoryId])[0]! : null,
                priority: incident.priority,
            },
            actionTypes,
            assignees,
            defaultDueDays: getAreaSettings(areaId).taskDueDays,
            examples,
        });
        tasks = sanitizeTasks(generated, actionTypes, assignees, localDate());
    }

    return {
        isIncident: incident.isIncident,
        notIncidentReason: incident.notIncidentReason.trim(),
        rationale: incident.rationale.trim(),
        incident: {
            description: incident.description.trim(),
            reporter: incident.reporter.trim() || "N/A",
            clientIds,
            departmentIds,
            categoryId,
            priority: incident.priority,
            correctChat: incident.correctChat,
        },
        tasks,
    };
}

export async function generateDraft(reportId: number): Promise<void> {
    const provider = getAiProvider();
    if (!provider) return;
    const fingerprint = fingerprintOf(reportId);
    setStatus(reportId, "running");
    emitToAdmins("reports");

    try {
        const data = await buildDraft(provider, reportId);
        // Pudo aprobarse, juntarse o recibir otro mensaje mientras el modelo pensaba.
        const stillPending = db.get("SELECT 1 FROM reports WHERE id = ? AND status = 'pending'", reportId);
        if (!data || !stillPending) {
            db.run("DELETE FROM report_drafts WHERE report_id = ?", reportId);
            return;
        }
        if (fingerprintOf(reportId) !== fingerprint) {
            scheduleDraft(reportId);
            return;
        }
        db.run(
            `UPDATE report_drafts SET status = 'ready', fingerprint = ?, provider = ?, model = ?, data = ?, error = '', updated_at = ? WHERE report_id = ?`,
            fingerprint,
            provider.name,
            provider.model,
            JSON.stringify(data),
            nowIso(),
            reportId,
        );
    } catch (error) {
        console.error(`[ia] no se pudo generar el reporte ${reportId}:`, (error as Error).message);
        if (db.get("SELECT 1 FROM reports WHERE id = ?", reportId)) {
            setStatus(reportId, "failed", "No se pudo generar la propuesta. Puedes capturarla a mano o intentarlo de nuevo.");
        }
    } finally {
        emitToAdmins("reports");
    }
}

export interface DraftView {
    status: "queued" | "running" | "ready" | "failed";
    data: DraftData | null;
    error: string;
    updatedAt: string;
}

export function draftsFor(reportIds: number[]): Map<number, DraftView> {
    const result = new Map<number, DraftView>();
    if (reportIds.length === 0) return result;
    const rows = db.all<{ report_id: number; status: DraftView["status"]; data: string | null; error: string; updated_at: string }>(
        `SELECT report_id, status, data, error, updated_at FROM report_drafts WHERE report_id IN (${reportIds.map(() => "?").join(",")})`,
        ...reportIds,
    );
    for (const row of rows) {
        result.set(row.report_id, { status: row.status, data: row.data ? (JSON.parse(row.data) as DraftData) : null, error: row.error, updatedAt: row.updated_at });
    }
    return result;
}

/** Al arrancar, retoma lo pendiente: lo que se quedó a medias y lo que llegó sin propuesta. */
export function resumeDrafts() {
    if (!getAiProvider()) return;
    const pending = db.all<{ id: number }>(
        `SELECT r.id FROM reports r LEFT JOIN report_drafts d ON d.report_id = r.id
         WHERE r.status = 'pending' AND (d.report_id IS NULL OR d.status IN ('queued', 'running')) ORDER BY r.first_at`,
    );
    pending.forEach((report, index) => scheduleDraft(report.id, 1000 + index * 200));
}
