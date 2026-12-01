import { hashPassword } from "../auth.ts";
import { linkSubjectsFromText } from "../subjects.ts";
import { db } from "../db/database.ts";
import { createIncident, createTask, logEvent, recomputeStatus } from "../incidents.ts";
import { addDays, localDate, nowIso } from "../time.ts";
import type { DemoReport } from "./samples.ts";
import { simulateReport } from "./simulate.ts";

const PASSWORD = "demo1234";

const SAMPLE_INCIDENTS = [
    { text: "Saco de cliente Hotel Happy salió con brillo en las solapas después del planchado", client: "Hotel Happy", dept: "Planchado", category: "Prenda dañada", priority: "alta", action: "Dar seguimiento con cliente", topic: "Dar seguimiento con Hotel Happy por el saco con brillo y revisar temperatura de plancha", days: 18, done: "Equipo de planchado" },
    { text: "Falta una corbata en la orden de Marques del Valle", client: "Marques del Valle", dept: "Recepción", category: "Faltante", priority: "media", action: "Revisar", topic: "Revisar la orden de recepción y localizar la corbata faltante", days: 12, done: "Recepción turno matutino" },
    { text: "Mancha de grasa no salió en mantel de Hotel Corazón", client: "Hotel Corazón", dept: "Desmanchado", category: "Mancha sin retirar", priority: "media", action: "Reprocesar prenda", topic: "Reprocesar el mantel con desengrasante y confirmar el resultado", days: 7, done: "Operador de desmanchado" },
    { text: "Etiquetas de ropa de Hotel Uniko mezcladas en el rack de salida", client: "Hotel Uniko", dept: "Recepción", category: "Error de identificación", priority: "alta", action: "Capacitar al personal", topic: "Capacitar a recepción en el etiquetado de prendas de Hotel Uniko", days: 3, done: null },
    { text: "La máquina de seco tardó más del ciclo normal en el turno de la tarde", client: null, dept: "Lavado en seco", category: "Falla de equipo", priority: "baja", action: "Revisar", topic: "Revisar la máquina de seco con mantenimiento", days: 1, done: null },
];

const SAMPLE_REPORTS: { report: DemoReport; minutes: number }[] = [
    { report: { chat: "Tintorería", phone: "5219511120001", name: "Marisol Tintorería", messages: [{ photo: "almohada", text: "Vestido de Hotel Happy salió con marca de plancha, el cliente lo quiere para mañana" }] }, minutes: 40 },
    { report: { chat: "Tintorería", phone: "5219511120002", name: "Beto Recepción", messages: [{ text: "Falta un saco azul en la orden de Hotel Uniko" }] }, minutes: 15 },
];

/** Área de ejemplo. Se puede correr varias veces: si ya existe, no hace nada. */
export async function seedSecondArea(adminId: number) {
    if (db.get("SELECT 1 FROM areas WHERE code = 'TIN'")) return false;
    const now = nowIso();
    const areaId = db.run("INSERT INTO areas (name, code, created_at) VALUES ('Tintorería', 'TIN', ?)", now).id;
    db.run("INSERT OR IGNORE INTO user_areas (user_id, area_id) VALUES (?, ?)", adminId, areaId);

    const user = (name: string, username: string, role: string, title: string) => {
        const id = db.run("INSERT INTO users (name, username, password_hash, role, title, created_at) VALUES (?, ?, ?, ?, ?, ?)", name, username, hashPassword(PASSWORD), role, title, now).id;
        db.run("INSERT INTO user_areas (user_id, area_id) VALUES (?, ?)", id, areaId);
        return id;
    };
    user("Admin Tintorería", "admin.tin", "admin", "Coordinación de tintorería");
    const marisol = user("Marisol", "marisol", "supervisor", "Sup. Tintorería");

    const item = (table: string, name: string) =>
        db.get<{ id: number }>(`SELECT id FROM ${table} WHERE area_id = ? AND name = ?`, areaId, name)?.id ??
        db.run(`INSERT INTO ${table} (area_id, name, created_at) VALUES (?, ?, ?)`, areaId, name, now).id;
    for (const name of ["Recepción", "Desmanchado", "Lavado en seco", "Planchado"]) item("departments", name);
    for (const name of ["Prenda dañada", "Mancha sin retirar", "Faltante", "Error de identificación", "Falla de equipo"]) item("categories", name);
    for (const name of ["Revisar", "Capacitar al personal", "Dar seguimiento con cliente", "Reprocesar prenda"]) item("action_types", name);

    const chatId = db.run(
        "INSERT INTO chats (area_id, name, jid, monitored, created_at) VALUES (?, 'Tintorería Producción', '120363000000000101@g.us', 1, ?)",
        areaId,
        now,
    ).id;

    const client = (name: string) => db.get<{ id: number }>("SELECT id FROM clients WHERE name = ?", name)?.id ?? db.run("INSERT INTO clients (name, created_at) VALUES (?, ?)", name, now).id;
    const today = localDate();
    for (const sample of SAMPLE_INCIDENTS) {
        const reportedDay = addDays(today, -sample.days);
        const incident = createIncident(
            {
                description: sample.text,
                reportedAt: new Date(`${reportedDay}T10:30:00`).toISOString(),
                correctChat: true,
                reporter: "Marisol",
                categoryId: item("categories", sample.category),
                priority: sample.priority as "alta" | "media" | "baja",
                chatIds: [chatId],
                clientIds: sample.client ? [client(sample.client)] : [],
                departmentIds: [item("departments", sample.dept)],
            },
            adminId,
            "manual",
            areaId,
        );
        logEvent(incident.id, adminId, "Registró la incidencia");
        const taskId = createTask(
            incident.id,
            { actionTypeId: item("action_types", sample.action), topic: sample.topic, assigneeId: marisol, dueDate: addDays(reportedDay, sample.done ? 2 : sample.days + 2) },
            adminId,
            false,
        );
        if (sample.done) {
            db.run(
                "UPDATE tasks SET status = 'realizada', subjects = ?, done_date = ?, completed_by = ?, completed_at = ? WHERE id = ?",
                sample.done,
                addDays(reportedDay, 1),
                marisol,
                now,
                taskId,
            );
            linkSubjectsFromText(taskId, areaId, sample.done);
            recomputeStatus(incident.id);
        }
    }

    for (const { report, minutes } of SAMPLE_REPORTS) await simulateReport(report, new Date(Date.now() - minutes * 60_000), areaId);
    db.run("DELETE FROM notifications WHERE created_at >= ?", now);
    return true;
}
