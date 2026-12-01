/**
 * Agrega el área de ejemplo (Tintorería) a una demo que ya existe, sin tocar sus datos.
 *   npm run demo:area
 */
import path from "node:path";
import { config } from "../config.ts";
import { openDb } from "../db/database.ts";
import { seedSecondArea } from "../demo/secondArea.ts";

if (!config.demo || !/demo/i.test(path.basename(config.dataDir))) {
    console.error("Este script sólo corre sobre la carpeta de la demo (usa `npm run demo:area`).");
    process.exit(1);
}
const db = openDb(path.join(config.dataDir, "bitacora.db"));
const admin = db.get<{ id: number }>("SELECT id FROM users WHERE is_super_admin = 1 AND active = 1 ORDER BY id LIMIT 1");
if (!admin) {
    console.error("La demo no tiene un súper administrador.");
    process.exit(1);
}
console.log((await seedSecondArea(admin.id)) ? "Área Tintorería agregada." : "El área Tintorería ya existía.");
db.close();
