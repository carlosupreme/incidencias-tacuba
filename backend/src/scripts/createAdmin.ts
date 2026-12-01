/**
 * Crea (o restablece) un súper administrador con todas las áreas.
 *   npm run create:admin -- <usuario> "<Nombre>" [contraseña]
 * Sin contraseña se genera una y se muestra una sola vez.
 */
import crypto from "node:crypto";
import path from "node:path";
import { hashPassword } from "../auth.ts";
import { config } from "../config.ts";
import { openDb } from "../db/database.ts";
import { nowIso } from "../time.ts";

const [username, name, givenPassword] = process.argv.slice(2);
if (!username || !name) {
    console.error('Uso: npm run create:admin -- <usuario> "<Nombre>" [contraseña]');
    process.exit(1);
}
if (givenPassword !== undefined && givenPassword.length < 6) {
    console.error("La contraseña debe tener al menos 6 caracteres.");
    process.exit(1);
}

const db = openDb(path.join(config.dataDir, "bitacora.db"));
const password = givenPassword ?? crypto.randomBytes(9).toString("base64url");
const existing = db.get<{ id: number }>("SELECT id FROM users WHERE username = ?", username);

const userId = existing?.id ?? db.run(
    "INSERT INTO users (name, username, password_hash, role, title, is_super_admin, created_at) VALUES (?, ?, ?, 'admin', 'Administrador', 1, ?)",
    name, username, hashPassword(password), nowIso(),
).id;
if (existing) {
    db.run("UPDATE users SET name = ?, password_hash = ?, role = 'admin', is_super_admin = 1, active = 1 WHERE id = ?", name, hashPassword(password), userId);
    db.run("DELETE FROM sessions WHERE user_id = ?", userId);
}
// Todo usuario tiene áreas de forma explícita; quien arranca el sistema entra a todas.
db.run("INSERT OR IGNORE INTO user_areas (user_id, area_id) SELECT ?, id FROM areas WHERE active = 1", userId);
console.log(`Súper administrador "${username}" ${existing ? "actualizado" : "creado"}.`);
if (givenPassword === undefined) console.log(`Contraseña: ${password}   (cámbiala al entrar)`);
db.close();
