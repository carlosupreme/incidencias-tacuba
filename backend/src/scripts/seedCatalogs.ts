/**
 * Carga los catálogos de arranque sin tocar nada más: ni bandeja, ni
 * incidencias, ni tareas, ni usuarios. Se puede correr varias veces; lo que ya
 * existe se deja como está.
 *
 *   npm run seed:catalogs -- [CÓDIGO-DE-ÁREA] [clientes.json]
 *   docker compose exec app node dist/scripts/seedCatalogs.js
 *
 * El área por defecto es LAV. Los clientes se leen de un JSON con una lista de
 * nombres (por defecto DATA_DIR/clientes.json); si no existe, se omiten.
 */
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.ts";
import { openDb } from "../db/database.ts";
import { LAUNDRY_CATALOGS } from "../seed/catalogs.ts";
import { nowIso } from "../time.ts";

const [code = "LAV", clientsArg] = process.argv.slice(2);
const db = openDb(path.join(config.dataDir, "bitacora.db"));
const area = db.get<{ id: number; name: string }>("SELECT id, name FROM areas WHERE code = ? COLLATE NOCASE", code);
if (!area) {
    console.error(`No existe el área ${code}. Áreas: ${db.all<{ code: string }>("SELECT code FROM areas").map((row) => row.code).join(", ")}`);
    process.exit(1);
}

function addToArea(table: "categories" | "action_types" | "departments", names: string[]) {
    let added = 0;
    for (const name of names) {
        if (db.get(`SELECT 1 FROM ${table} WHERE area_id = ? AND name = ? COLLATE NOCASE`, area!.id, name)) continue;
        db.run(`INSERT INTO ${table} (area_id, name, created_at) VALUES (?, ?, ?)`, area!.id, name, nowIso());
        added++;
    }
    return added;
}

const now = db.tx(() => ({
    categories: addToArea("categories", LAUNDRY_CATALOGS.categories),
    actionTypes: addToArea("action_types", LAUNDRY_CATALOGS.actionTypes),
    departments: addToArea("departments", LAUNDRY_CATALOGS.departments),
}));
console.log(`Área ${area.name}: ${now.categories} categorías, ${now.actionTypes} acciones y ${now.departments} departamentos nuevos.`);

// Los clientes son de toda la app.
const clientsFile = clientsArg ?? path.join(config.dataDir, "clientes.json");
if (fs.existsSync(clientsFile)) {
    const list: unknown = JSON.parse(fs.readFileSync(clientsFile, "utf8"));
    if (!Array.isArray(list) || !list.every((item) => typeof item === "string")) {
        console.error(`${clientsFile} debe ser una lista de nombres: ["Hotel Uno", "Hotel Dos"]`);
        process.exit(1);
    }
    const added = db.tx(() => {
        let count = 0;
        for (const name of new Set(list.map((item: string) => item.replace(/\s+/g, " ").trim()).filter(Boolean))) {
            if (db.get("SELECT 1 FROM clients WHERE name = ? COLLATE NOCASE", name)) continue;
            db.run("INSERT INTO clients (name, created_at) VALUES (?, ?)", name, nowIso());
            count++;
        }
        return count;
    });
    console.log(`Clientes: ${added} nuevos de ${list.length} en ${clientsFile}.`);
} else {
    console.log(`Sin clientes: no existe ${clientsFile}. Se pueden agregar después en Configuración.`);
}
db.close();
