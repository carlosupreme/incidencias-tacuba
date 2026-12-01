/**
 * Carga la bitácora de Excel (hojas "Incidencias" y "Acciones").
 *   npm run import:excel -- "/ruta/Bitacora.xlsx" [PREFIJO_DEL_AREA]
 *
 * Se puede repetir: los folios que ya existen se saltan, así que sirve para
 * traer lo capturado en Excel hasta el día del arranque y que la siguiente
 * incidencia tome el consecutivo.
 */
import { linkSubjectsFromText } from "../subjects.ts";
import crypto from "node:crypto";
import path from "node:path";
import ExcelJS from "exceljs";
import { hashPassword } from "../auth.ts";
import { config } from "../config.ts";
import { openDb } from "../db/database.ts";
import { createIncident, createTask, logEvent, recomputeStatus } from "../incidents.ts";
import { getAreaSettings } from "../settings.ts";
import { plain, readable } from "../text.ts";
import { addDays, localDate, localToIso, nowIso } from "../time.ts";

const file = process.argv[2];
if (!file) {
    console.error('Uso: npm run import:excel -- "/ruta/Bitacora.xlsx"');
    process.exit(1);
}

const db = openDb(path.join(config.dataDir, "bitacora.db"));
const area = process.argv[3]
    ? db.get<{ id: number; name: string }>("SELECT id, name FROM areas WHERE code = ?", process.argv[3])
    : db.get<{ id: number; name: string }>("SELECT id, name FROM areas ORDER BY id LIMIT 1");
if (!area) {
    console.error(`No existe un área con el prefijo "${process.argv[3]}".`);
    process.exit(1);
}
const areaId = area.id;
const warnings: string[] = [];
const pad = (n: number) => String(n).padStart(2, "0");

// --- Lectura de celdas ---

function cellValue(cell: ExcelJS.Cell): unknown {
    const value = cell.value as unknown;
    if (value && typeof value === "object" && !(value instanceof Date)) {
        const object = value as Record<string, any>;
        if ("result" in object) return object.result;
        if ("richText" in object) return object.richText.map((part: { text: string }) => part.text).join("");
        if ("text" in object) return object.text;
        if ("error" in object) return null;
        if ("formula" in object) return null;
    }
    return value;
}

const cellText = (cell: ExcelJS.Cell): string => {
    const value = cellValue(cell);
    return value === null || value === undefined || value instanceof Date ? "" : String(value).trim();
};

/** Excel guarda las fechas sin zona: los componentes UTC son la fecha "de pared". */
function parseDate(value: unknown): string | null {
    if (value instanceof Date && value.getUTCFullYear() >= 2020 && value.getUTCFullYear() <= 2100) {
        return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
    }
    return null;
}

function parseTime(value: unknown): string | null {
    if (value instanceof Date) return `${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}`;
    if (typeof value === "number" && value >= 0 && value < 1) {
        const minutes = Math.round(value * 1440);
        return `${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}`;
    }
    const match = String(value ?? "").match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
    if (!match) return null;
    let hour = Number(match[1]);
    if (match[3]?.toLowerCase() === "pm" && hour < 12) hour += 12;
    if (match[3]?.toLowerCase() === "am" && hour === 12) hour = 0;
    return hour < 24 && Number(match[2]) < 60 ? `${pad(hour)}:${match[2]}` : null;
}

/** Fechas tecleadas a mano en "Fecha en que se realizó": "2308/26", "30-0926"… */
function parseLooseDate(text: string): string | null {
    const digits = text.replace(/\D/g, "");
    if (digits.length !== 6) return null;
    const [day, month, year] = [Number(digits.slice(0, 2)), Number(digits.slice(2, 4)), 2000 + Number(digits.slice(4, 6))];
    if (day < 1 || day > 31 || month < 1 || month > 12) return null;
    return `${year}-${pad(month)}-${pad(day)}`;
}

function headerRow(sheet: ExcelJS.Worksheet, firstHeader: string): number {
    for (let row = 1; row <= 15; row++) if (plain(cellText(sheet.getRow(row).getCell(1))) === plain(firstHeader)) return row;
    throw new Error(`No se encontró el encabezado "${firstHeader}" en la hoja "${sheet.name}"`);
}

// --- Catálogos ---

function catalog(table: "clients" | "departments" | "action_types" | "chats") {
    // Los clientes son de toda la app; lo demás pertenece al área que se importa.
    const scoped = table !== "clients";
    const byKey = new Map<string, number>();
    const existing = scoped
        ? db.all<{ id: number; name: string }>(`SELECT id, name FROM ${table} WHERE area_id = ?`, areaId)
        : db.all<{ id: number; name: string }>(`SELECT id, name FROM ${table}`);
    for (const row of existing) byKey.set(plain(row.name), row.id);
    return (name: string): number => {
        const key = plain(name);
        let id = byKey.get(key);
        if (!id) {
            id = scoped
                ? db.run(`INSERT INTO ${table} (area_id, name, created_at) VALUES (?, ?, ?)`, areaId, name, nowIso()).id
                : db.run(`INSERT INTO ${table} (name, created_at) VALUES (?, ?)`, name, nowIso()).id;
            byKey.set(key, id);
        }
        return id;
    };
}

const NOT_A_CLIENT = new Set(["n/a", "na", "no identificado", ""]);
const splitList = (text: string, separator: RegExp) => text.split(separator).map((part) => part.replace(/\s+/g, " ").trim()).filter(Boolean);

/** Entre variantes del mismo nombre ("Corazon", "Corazón", "hotel corazon") gana la mejor escrita. */
function bestSpelling(variants: Map<string, Map<string, number>>, name: string): string {
    const options = [...(variants.get(plain(name))?.entries() ?? [])];
    options.sort(([a, countA], [b, countB]) => Number(/[^\x00-\x7f]/.test(b)) - Number(/[^\x00-\x7f]/.test(a)) || Number(/^\p{Lu}/u.test(b)) - Number(/^\p{Lu}/u.test(a)) || countB - countA);
    return options[0]?.[0] ?? name;
}

const createdUsers: { name: string; username: string; password: string }[] = [];

function assigneeResolver() {
    const byKey = new Map<string, number>();
    for (const row of db.all<{ id: number; name: string }>("SELECT id, name FROM users")) byKey.set(plain(row.name), row.id);
    return (label: string): number => {
        // "Sra. Sol. Sup. Lav. Diurno" → nombre "Sra. Sol", puesto "Sup. Lav. Diurno".
        const match = label.match(/^(.*?)[.\s]+((?:Sup|Asis)\b.*)$/i);
        const name = (match?.[1] ?? label).trim();
        const title = (match?.[2] ?? "").trim();
        const key = plain(name);
        let id = byKey.get(key);
        if (!id) {
            const baseUsername = key.replace(/^(sra|sr|lic)\b\.?/, "").replace(/[^a-z0-9]/g, "") || "supervisor";
            let username = baseUsername;
            for (let n = 2; db.get("SELECT 1 FROM users WHERE username = ?", username); n++) username = `${baseUsername}${n}`;
            const password = crypto.randomBytes(6).toString("base64url");
            id = db.run(
                "INSERT INTO users (name, username, password_hash, role, title, created_at) VALUES (?, ?, ?, 'supervisor', ?, ?)",
                name, username, hashPassword(password), title, nowIso(),
            ).id;
            byKey.set(key, id);
            createdUsers.push({ name, username, password });
        }
        db.run("INSERT OR IGNORE INTO user_areas (user_id, area_id) VALUES (?, ?)", id, areaId);
        return id;
    };
}

// --- Importación ---

const workbook = new ExcelJS.Workbook();
await workbook.xlsx.readFile(file);
const incidentsSheet = workbook.getWorksheet("Incidencias");
const actionsSheet = workbook.getWorksheet("Acciones");
if (!incidentsSheet || !actionsSheet) {
    console.error('El archivo debe tener las hojas "Incidencias" y "Acciones".');
    process.exit(1);
}

interface ExcelIncident {
    row: number;
    folio: number;
    description: string;
    date: unknown;
    time: unknown;
    chats: string[];
    correctChat: boolean | null;
    reporter: string;
    clients: string[];
    departments: string[];
    position: string;
    person: string;
}

const excelIncidents: ExcelIncident[] = [];
const clientVariants = new Map<string, Map<string, number>>();
const firstIncidentRow = headerRow(incidentsSheet, "ID") + 1;

for (let rowNumber = firstIncidentRow; rowNumber <= incidentsSheet.rowCount; rowNumber++) {
    const row = incidentsSheet.getRow(rowNumber);
    const folio = Number(cellValue(row.getCell(1)));
    // Las "letras bonitas" de WhatsApp se guardan como letras normales para poder buscarlas.
    const description = readable(cellText(row.getCell(2)));
    if (!Number.isInteger(folio) || folio <= 0 || !description) continue;

    const correct = plain(cellText(row.getCell(6)));
    // Una celda partida en dos renglones ("Hotel⏎Sin Nombre") es un solo cliente.
    const clients = splitList(cellText(row.getCell(8)).replace(/\b(hotel|casa)\s*\n\s*/gi, "$1 "), /\n/).filter((name) => !NOT_A_CLIENT.has(plain(name)));
    for (const name of clients) {
        const variants = clientVariants.get(plain(name)) ?? new Map<string, number>();
        variants.set(name, (variants.get(name) ?? 0) + 1);
        clientVariants.set(plain(name), variants);
    }
    excelIncidents.push({
        row: rowNumber,
        folio,
        description,
        date: cellValue(row.getCell(3)),
        time: cellValue(row.getCell(4)),
        chats: splitList(cellText(row.getCell(5)), /,/),
        correctChat: correct === "si" ? true : correct === "no" ? false : null,
        reporter: cellText(row.getCell(7)) || "N/A",
        clients,
        departments: splitList(cellText(row.getCell(9)), /,/).map((name) => (plain(name) === "todas la areas" ? "Todas las áreas" : name)),
        position: cellText(row.getCell(10)).replace(/\s*\n\s*/g, ", "),
        person: cellText(row.getCell(11)).replace(/\s*\n\s*/g, ", "),
    });
}

const summary = db.tx(() => {
    const clientId = catalog("clients");
    const departmentId = catalog("departments");
    const actionTypeId = catalog("action_types");
    const chatId = catalog("chats");
    const assigneeId = assigneeResolver();
    const dueDays = getAreaSettings(areaId).taskDueDays;

    // Catálogos que el Excel trae como listas desplegables, aunque aún no se hayan usado.
    for (const name of ["Empaque", "Lavado", "Planchado", "Doblado", "Ruta", "Tomboleado", "Todas las áreas"]) departmentId(name);
    for (const name of [
        "Capacitar al personal", "Dar seguimiento con cliente", "Protocolo de Servicio No Realizado", "Protocolo de Prenda con Cond. Defectuosa",
        "Retroalimentación", "Informar", "Revisar", "Protocolo de prenda dañada en proceso",
    ]) actionTypeId(name);
    for (const name of [
        "Incidencias producción LavIns", "Retro producción LavIns", "Control de calidad lavandería", "Condiciones defectuosas",
        "Conteo inicial", "Seguimiento a rezagos", "Cobranza lavanderia",
    ]) chatId(name);

    const existing = new Set(db.all<{ folio: number }>("SELECT folio FROM incidents WHERE area_id = ?", areaId).map((row) => row.folio));
    const seen = new Set<number>();
    let nextFree = Math.max(0, ...excelIncidents.map((incident) => incident.folio), ...existing) + 1;

    /** Fila de Excel → incidencia creada. Las acciones se enlazan por folio, como el VLOOKUP: gana la primera fila. */
    const incidentByFolio = new Map<number, { id: number; reportedDate: string }>();
    let imported = 0;
    let skipped = 0;
    let lastDate = localDate();

    for (const item of excelIncidents) {
        if (existing.has(item.folio) && !seen.has(item.folio)) {
            skipped++;
            seen.add(item.folio);
            continue;
        }
        let folio = item.folio;
        const notes: string[] = [];
        if (seen.has(folio)) {
            // Folio repetido en el Excel: la segunda fila recibe el siguiente número libre.
            if (existing.has(item.folio)) { skipped++; continue; }
            folio = nextFree++;
            notes.push(`En el Excel tenía el folio ${item.folio}, repetido con otra incidencia.`);
            warnings.push(`Fila ${item.row}: el folio ${item.folio} estaba repetido; se importó como #${folio}.`);
        }
        seen.add(item.folio);

        let date = parseDate(item.date);
        if (!date) {
            // "14/10/0206": el día y el mes se entienden; el año se toma de la fila anterior.
            const typed = String(item.date ?? "").match(/^(\d{1,2})\/(\d{1,2})\//);
            const guess = typed ? `${lastDate.slice(0, 4)}-${pad(Number(typed[2]))}-${pad(Number(typed[1]))}` : null;
            date = guess && !Number.isNaN(Date.parse(guess)) ? guess : lastDate;
            notes.push(`La fecha en el Excel no era válida (${item.date instanceof Date ? "fuera de rango" : String(item.date ?? "vacía")}); se interpretó como ${date}.`);
            warnings.push(`Fila ${item.row} (folio ${item.folio}): fecha inválida, se usó ${date}.`);
        }
        lastDate = date;
        let time = parseTime(item.time);
        if (!time) {
            time = "00:00";
            notes.push("El Excel no tenía una hora válida.");
            warnings.push(`Fila ${item.row} (folio ${item.folio}): hora inválida.`);
        }

        const created = createIncident(
            {
                description: item.description,
                reportedAt: localToIso(date, time),
                correctChat: item.correctChat,
                reporter: item.reporter,
                categoryId: null,
                priority: "media",
                chatIds: item.chats.map(chatId),
                clientIds: item.clients.map((name) => clientId(bestSpelling(clientVariants, name))),
                departmentIds: item.departments.map(departmentId),
                position: item.position,
                person: item.person,
                notes: notes.join(" "),
            },
            null,
            "excel",
            areaId,
            folio,
        );
        logEvent(created.id, null, "Importada de la bitácora en Excel");
        if (!incidentByFolio.has(item.folio)) incidentByFolio.set(item.folio, { id: created.id, reportedDate: date });
        imported++;
    }

    let tasks = 0;
    const firstActionRow = headerRow(actionsSheet, "Incidencia_ID") + 1;
    for (let rowNumber = firstActionRow; rowNumber <= actionsSheet.rowCount; rowNumber++) {
        const row = actionsSheet.getRow(rowNumber);
        const folio = Number(cellValue(row.getCell(1)));
        const incident = incidentByFolio.get(folio);
        if (!incident) continue;
        const action = cellText(row.getCell(6));
        const responsible = cellText(row.getCell(8));
        if (!action || !responsible) {
            warnings.push(`Acciones fila ${rowNumber}: sin acción o sin responsable; no se importó.`);
            continue;
        }
        const taskId = createTask(
            incident.id,
            {
                actionTypeId: actionTypeId(action),
                topic: cellText(row.getCell(7)) || action,
                assigneeId: assigneeId(responsible),
                dueDate: addDays(incident.reportedDate, dueDays),
            },
            null,
            false,
        );

        // En el Excel, tener fecha en la última columna es lo que significaba "atendida".
        const doneRaw = cellValue(row.getCell(10));
        const subjects = cellText(row.getCell(9));
        if (subjects) {
            db.run("UPDATE tasks SET subjects = ? WHERE id = ?", subjects, taskId);
            linkSubjectsFromText(taskId, areaId, subjects);
        }
        if (doneRaw !== null && doneRaw !== undefined && String(doneRaw).trim() !== "") {
            const doneDate = parseDate(doneRaw) ?? parseLooseDate(String(doneRaw));
            const note = doneDate ? "" : `En el Excel la fecha decía: "${String(doneRaw).trim()}"`;
            if (!doneDate) warnings.push(`Acciones fila ${rowNumber} (folio ${folio}): fecha "${String(doneRaw).trim()}" ilegible; se marcó realizada sin fecha.`);
            db.run(
                "UPDATE tasks SET status = 'realizada', done_date = ?, notes = ?, completed_at = ? WHERE id = ?",
                doneDate,
                note,
                doneDate ? localToIso(doneDate, "12:00") : nowIso(),
                taskId,
            );
        }
        tasks++;
    }
    for (const incident of incidentByFolio.values()) recomputeStatus(incident.id);
    return { imported, skipped, tasks };
});

console.log(`\nÁrea: ${area.name}`);
console.log(`Incidencias importadas: ${summary.imported}   (ya existían: ${summary.skipped})`);
console.log(`Tareas importadas:      ${summary.tasks}`);
const totals = db.get<{ folio: number; open: number; done: number; pending: number }>(
    `SELECT (SELECT MAX(folio) FROM incidents WHERE area_id = ?) AS folio,
            (SELECT COUNT(*) FROM incidents WHERE status = 'abierta' AND area_id = ?) AS open,
            (SELECT COUNT(*) FROM tasks WHERE status = 'realizada' AND area_id = ?) AS done,
            (SELECT COUNT(*) FROM tasks WHERE status = 'pendiente' AND area_id = ?) AS pending`,
    areaId, areaId, areaId, areaId,
)!;
console.log(`Último folio: ${totals.folio} → la siguiente incidencia será la #${totals.folio + 1}`);
console.log(`Tareas realizadas: ${totals.done} · pendientes: ${totals.pending} · incidencias abiertas: ${totals.open}`);

if (warnings.length) {
    console.log(`\nDatos del Excel que hubo que interpretar (${warnings.length}):`);
    for (const warning of warnings) console.log(`  - ${warning}`);
}
if (createdUsers.length) {
    console.log("\nSupervisoras creadas (contraseñas temporales; se muestran sólo esta vez):");
    for (const user of createdUsers) console.log(`  ${user.name.padEnd(12)} usuario: ${user.username.padEnd(12)} contraseña: ${user.password}`);
}
db.close();
