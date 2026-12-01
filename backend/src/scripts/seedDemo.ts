/**
 * Prepara una base de DEMOSTRACIÓN desde cero.
 *   npm run demo:seed -- "/ruta/Bitacora.xlsx"     (el Excel es opcional)
 *
 * Borra la carpeta de datos de la demo y la vuelve a crear con: la bitácora de
 * Excel (si se indica), usuarios con contraseña conocida, los grupos como si
 * estuvieran monitoreados, reportes de WhatsApp simulados en la bandeja y
 * algunas incidencias recientes con fotos.
 *
 * Las categorías y prioridades de las incidencias importadas se asignan aquí
 * con reglas de palabras clave SÓLO para que los indicadores tengan qué
 * mostrar: en la operación real las captura el administrador.
 */
import { linkSubjectsFromText } from "../subjects.ts";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hashPassword } from "../auth.ts";
import { config } from "../config.ts";
import { openDb } from "../db/database.ts";
import { SAMPLES, type DemoReport } from "../demo/samples.ts";
import { seedSecondArea } from "../demo/secondArea.ts";
import { simulateReport } from "../demo/simulate.ts";
import { createIncident, createTask, logEvent, recomputeStatus } from "../incidents.ts";
import { plain } from "../text.ts";
import { addDays, localDate, nowIso } from "../time.ts";
import { suggestClients, suggestDescription, suggestReporter } from "../whatsapp/suggest.ts";

const PASSWORD = "demo1234";
const excel = process.argv[2];

if (!config.demo) {
    console.error("Este script sólo corre con DEMO_MODE=true (usa `npm run demo:seed`).");
    process.exit(1);
}
if (!/demo/i.test(path.basename(config.dataDir))) {
    console.error(`Por seguridad, la carpeta de datos de la demo debe llamarse algo como "data-demo" (es ${config.dataDir}).`);
    process.exit(1);
}

fs.rmSync(config.dataDir, { recursive: true, force: true });

if (excel) {
    const importer = fileURLToPath(new URL(`./importExcel${path.extname(fileURLToPath(import.meta.url))}`, import.meta.url));
    execFileSync(process.execPath, [importer, excel], { env: process.env, stdio: ["ignore", "ignore", "inherit"] });
    console.log("Bitácora de Excel importada.");
}

const db = openDb(path.join(config.dataDir, "bitacora.db"));
const now = nowIso();
const LAV = 1;
/** Los clientes son globales; lo demás pertenece al área Lavandería. */
const idOf = (table: string, name: string): number =>
    table === "clients"
        ? db.get<{ id: number }>("SELECT id FROM clients WHERE name = ?", name)?.id ?? db.run("INSERT INTO clients (name, created_at) VALUES (?, ?)", name, now).id
        : db.get<{ id: number }>(`SELECT id FROM ${table} WHERE name = ? AND area_id = ?`, name, LAV)?.id ??
          db.run(`INSERT INTO ${table} (area_id, name, created_at) VALUES (?, ?, ?)`, LAV, name, now).id;

// --- Personas ---
function user(name: string, username: string, role: "admin" | "supervisor", title: string): number {
    const existing = db.get<{ id: number }>("SELECT id FROM users WHERE username = ?", username);
    const id = existing?.id ?? db.run("INSERT INTO users (name, username, password_hash, role, title, created_at) VALUES (?, ?, ?, ?, ?, ?)", name, username, hashPassword(PASSWORD), role, title, now).id;
    if (existing) db.run("UPDATE users SET password_hash = ?, active = 1 WHERE id = ?", hashPassword(PASSWORD), id);
    db.run("INSERT OR IGNORE INTO user_areas (user_id, area_id) VALUES (?, ?)", id, LAV);
    return id;
}
const admin = user("Administración", "admin", "admin", "Coordinación de calidad");
db.run("UPDATE users SET is_super_admin = 1 WHERE id = ?", admin);
const laura = user("Laura", "laura", "supervisor", "Sup. Lav. Diurno");
const sol = user("Sra. Sol", "sol", "supervisor", "Asis. Operativo");
// Quien ya no supervisa conserva su historial pero no entra.
db.run("UPDATE users SET active = 0 WHERE username = 'jonathan'");

// --- Catálogos mínimos (si no hubo Excel) ---
for (const name of ["Empaque", "Lavado", "Planchado", "Doblado", "Ruta", "Tomboleado", "Todas las áreas"]) idOf("departments", name);
for (const name of ["Retroalimentación", "Capacitar al personal", "Revisar", "Dar seguimiento con cliente", "Protocolo de prenda dañada en proceso", "Informar"]) idOf("action_types", name);
for (const name of ["Marques del Valle", "Hotel ABU", "Hotel Uniko", "Hotel Happy", "Hotel Corazón", "Andaina"]) {
    if (!db.get("SELECT 1 FROM clients WHERE name = ?", name) && !excel) idOf("clients", name);
}

// --- Grupos: como si el número del sistema ya estuviera dentro ---
const GROUPS = ["Incidencias producción LavIns", "Retro producción LavIns", "Condiciones defectuosas", "Control de calidad lavandería", "Conteo inicial", "Seguimiento a rezagos", "Cobranza lavanderia"];
GROUPS.forEach((name, index) => {
    db.run("UPDATE chats SET jid = ?, monitored = 1 WHERE id = ?", `1203630000000000${String(index + 1).padStart(2, "0")}@g.us`, idOf("chats", name));
});

// --- Categorías y prioridades de muestra para lo importado ---
const CATEGORIES: [string, RegExp][] = [
    ["Prenda de otro cliente", /otro cliente|de otro hotel|revuelt|mezclad/],
    ["Prenda dañada", /\brot[ao]s?\b|rasg|razg|deshil|desil|hoyo|danad|quemad|desgarr/],
    ["Prenda manchada", /manch|percud|suci[ao]|decolor|cloro|oxido/],
    ["Faltante o sobrante", /falt[ao]|solo llegan|rezago|de mas|sobran|incomplet|extravi/],
    ["Empaque incorrecto", /mal empacad|mal amarrad|etiquet|empaque|bulto/],
    ["Orden y limpieza", /basura|limpieza|orden|carros?\b|producto|botes/],
];
const categoryIds = CATEGORIES.map(([name]) => idOf("categories", name));
for (const incident of db.all<{ id: number; description: string }>("SELECT id, description FROM incidents WHERE category_id IS NULL")) {
    const text = plain(incident.description);
    const index = CATEGORIES.findIndex(([, pattern]) => pattern.test(text));
    const priority = /rechaz|molest|cliente (pregunta|reporta|se quej)|cancel|urgent/.test(text) ? "alta" : index === 5 ? "baja" : "media";
    db.run("UPDATE incidents SET category_id = ?, priority = ? WHERE id = ?", index >= 0 ? categoryIds[index]! : null, priority, incident.id);
}

// --- Incidencias recientes ya aprobadas, con fotos ---
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const clients = db.all<{ id: number; name: string }>("SELECT id, name FROM clients WHERE active = 1");

async function approved(report: DemoReport, at: Date, options: { category: string; priority: "alta" | "media" | "baja"; department: string; action: string; topic: string; assignee: number; due: number; done?: string }) {
    await simulateReport(report, at);
    const row = db.get<{ id: number; chat_id: number; first_at: string; sender_name: string }>("SELECT id, chat_id, first_at, sender_name FROM reports WHERE status = 'pending' ORDER BY id DESC LIMIT 1")!;
    const texts = db.all<{ text: string }>("SELECT text FROM messages WHERE report_id = ? ORDER BY sent_at, id", row.id).map((m) => m.text).filter(Boolean);
    const incident = createIncident(
        {
            description: suggestDescription(texts),
            reportedAt: row.first_at,
            correctChat: true,
            reporter: suggestReporter(texts, row.sender_name),
            categoryId: idOf("categories", options.category),
            priority: options.priority,
            chatIds: [row.chat_id],
            clientIds: suggestClients(texts.join("\n"), clients),
            departmentIds: [idOf("departments", options.department)],
        },
        admin,
        "whatsapp",
        LAV,
    );
    db.run("UPDATE reports SET status = 'approved', incident_id = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?", incident.id, admin, nowIso(), row.id);
    logEvent(incident.id, admin, "Aprobó el reporte de WhatsApp");
    const taskId = createTask(incident.id, { actionTypeId: idOf("action_types", options.action), topic: options.topic, assigneeId: options.assignee, dueDate: addDays(localDate(), options.due) }, admin);
    if (options.done) {
        db.run("UPDATE tasks SET status = 'realizada', subjects = ?, done_date = ?, completed_by = ?, completed_at = ? WHERE id = ?", options.done, localDate(), options.assignee, nowIso(), taskId);
        linkSubjectsFromText(taskId, LAV, options.done);
        logEvent(incident.id, options.assignee, `Registró el seguimiento de una tarea (${options.done})`);
        recomputeStatus(incident.id);
    }
}

await approved(SAMPLES.rotas, minutesAgo(26 * 60), {
    category: "Prenda dañada", priority: "alta", department: "Planchado", action: "Protocolo de prenda dañada en proceso",
    topic: "Aplicar protocolo de prenda dañada y dar seguimiento con Hotel Happy", assignee: laura, due: 0, done: "Equipo de planchado del turno diurno",
});
await approved(SAMPLES.facial, minutesAgo(9 * 60), {
    category: "Prenda manchada", priority: "media", department: "Lavado", action: "Revisar",
    topic: "Revisar el proceso de lavado de faciales de Hotel ABU y separar las prendas con daño", assignee: sol, due: 1,
});
await approved(SAMPLES.garrafas, minutesAgo(5 * 60), {
    category: "Orden y limpieza", priority: "baja", department: "Lavado", action: "Retroalimentación",
    topic: "Retroalimentar al turno diurno sobre el resguardo de químicos al terminar la jornada", assignee: laura, due: 2,
});

// --- Bandeja: lo que el admin encuentra por revisar ---
await simulateReport(SAMPLES.tapetes, minutesAgo(95));
await simulateReport(SAMPLES.toalla, minutesAgo(70));
await simulateReport(SAMPLES.tapetesOtroGrupo, minutesAgo(52));
await simulateReport(SAMPLES.carros, minutesAgo(34));
await simulateReport(SAMPLES.enterado, minutesAgo(21));
await simulateReport(SAMPLES.uniko, minutesAgo(6));

// Una segunda área, para que se vea que cada una tiene sus propios catálogos, folios y bandeja.
await seedSecondArea(admin);

// Los avisos generados al sembrar no son de nadie: la demo empieza limpia, salvo uno de ejemplo.
db.run("DELETE FROM notifications");
const pendingTasks = db.get<{ total: number }>("SELECT COUNT(*) AS total FROM tasks WHERE assignee_id = ? AND status = 'pendiente'", laura)!.total;
db.run("INSERT INTO notifications (user_id, kind, title, body, link, created_at) VALUES (?, 'overdue', ?, 'Revisa tu bandeja y registra el seguimiento.', '/tareas', ?)", laura, `Tienes ${pendingTasks} tareas por atender`, now);

const totals = db.get<Record<string, number>>(
    `SELECT (SELECT COUNT(*) FROM incidents) AS incidents, (SELECT COUNT(*) FROM tasks) AS tasks,
            (SELECT COUNT(*) FROM reports WHERE status = 'pending') AS pending, (SELECT COUNT(*) FROM messages WHERE media_path IS NOT NULL) AS photos`,
)!;
console.log(`\nDemo lista en ${config.dataDir}`);
console.log(`  ${totals.incidents} incidencias, ${totals.tasks} tareas, ${totals.pending} reportes en la bandeja, ${totals.photos} fotos`);
console.log(`  Usuarios (contraseña "${PASSWORD}"): admin (súper admin, todas las áreas), laura y sol (Lavandería),`);
console.log("  admin.tin (admin de Tintorería) y marisol (supervisión en Tintorería)");
db.close();
