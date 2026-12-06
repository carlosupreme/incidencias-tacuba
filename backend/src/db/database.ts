import { DatabaseSync, type StatementSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { MIGRATIONS } from "./migrations.ts";

export type Param = string | number | bigint | boolean | null | undefined | Uint8Array;

/** node:sqlite no acepta `undefined` ni booleanos; se traducen aquí una sola vez. */
const clean = (params: Param[]) =>
    params.map((p) => (p === undefined ? null : typeof p === "boolean" ? (p ? 1 : 0) : p));

/**
 * SQLite embebido (node:sqlite, sin dependencias nativas).
 *
 * Es síncrono a propósito: una transacción no puede intercalarse con otra
 * petición, y eso es lo que garantiza que el folio consecutivo no se repita.
 */
export class Db {
    readonly raw: DatabaseSync;
    private statements = new Map<string, StatementSync>();
    private depth = 0;

    constructor(file: string) {
        if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
        this.raw = new DatabaseSync(file);
        this.raw.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
        this.migrate(file);
    }

    /**
     * Aplica las migraciones pendientes. Reconstruir una tabla en SQLite implica
     * borrarla, y con las llaves foráneas activas eso dispararía los ON DELETE
     * en cascada; por eso van apagadas y se verifican antes de confirmar.
     */
    private migrate(file: string) {
        const current = (this.raw.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
        if (current >= MIGRATIONS.length) return;

        if (file !== ":memory:" && current > 0) {
            const stamp = new Date().toISOString().replace(/[:.]/g, "-");
            this.raw.exec(`VACUUM INTO '${`${file}.antes-de-v${current + 1}-${stamp}`.replace(/'/g, "''")}'`);
        }

        this.raw.exec("PRAGMA foreign_keys = OFF");
        try {
            for (let v = current; v < MIGRATIONS.length; v++) {
                this.raw.exec("BEGIN");
                try {
                    const step = MIGRATIONS[v]!;
                    if (typeof step === "string") this.raw.exec(step);
                    else step(this.raw);
                    const broken = this.raw.prepare("PRAGMA foreign_key_check").all();
                    if (broken.length > 0) throw new Error(`La migración ${v + 1} dejó ${broken.length} referencias rotas`);
                    this.raw.exec(`PRAGMA user_version = ${v + 1}`);
                    this.raw.exec("COMMIT");
                } catch (error) {
                    this.raw.exec("ROLLBACK");
                    throw error;
                }
            }
        } finally {
            this.raw.exec("PRAGMA foreign_keys = ON");
        }
    }

    private prepare(sql: string): StatementSync {
        let statement = this.statements.get(sql);
        if (!statement) {
            statement = this.raw.prepare(sql);
            this.statements.set(sql, statement);
        }
        return statement;
    }

    all<T = Record<string, unknown>>(sql: string, ...params: Param[]): T[] {
        return this.prepare(sql).all(...clean(params)) as T[];
    }

    get<T = Record<string, unknown>>(sql: string, ...params: Param[]): T | undefined {
        return this.prepare(sql).get(...clean(params)) as T | undefined;
    }

    run(sql: string, ...params: Param[]): { changes: number; id: number } {
        const result = this.prepare(sql).run(...clean(params));
        return { changes: Number(result.changes), id: Number(result.lastInsertRowid) };
    }

    /**
     * Transacción. Anidada es un SAVEPOINT: si la de adentro falla, se deshace
     * sólo lo suyo y la de afuera decide si sigue (así la sincronización puede
     * registrar un conflicto en lugar de la acción que no se pudo aplicar).
     */
    tx<T>(fn: () => T): T {
        const savepoint = this.depth > 0 ? `sp${this.depth}` : null;
        this.raw.exec(savepoint ? `SAVEPOINT ${savepoint}` : "BEGIN IMMEDIATE");
        this.depth++;
        try {
            const result = fn();
            this.raw.exec(savepoint ? `RELEASE ${savepoint}` : "COMMIT");
            return result;
        } catch (error) {
            this.raw.exec(savepoint ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : "ROLLBACK");
            throw error;
        } finally {
            this.depth--;
        }
    }

    close() {
        this.statements.clear();
        this.raw.close();
    }
}

/** Conexión de la aplicación. Los tests la reemplazan con una base en memoria. */
export let db: Db;

export function openDb(file: string): Db {
    db = new Db(file);
    return db;
}
