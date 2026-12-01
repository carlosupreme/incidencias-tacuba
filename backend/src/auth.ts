import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { config } from "./config.ts";
import { db } from "./db/database.ts";
import { HttpError } from "./errors.ts";
import { nowIso } from "./time.ts";

export interface SessionUser {
    id: number;
    name: string;
    username: string;
    role: "admin" | "supervisor";
    title: string;
    isSuperAdmin: boolean;
}

declare global {
    namespace Express {
        interface Request {
            user?: SessionUser;
        }
    }
}

const COOKIE = "sid";
const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");

// --- Contraseñas (scrypt, incluido en Node: sin dependencias nativas) ---

export function hashPassword(password: string): string {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(password, salt, 64);
    return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
    const [scheme, salt, hash] = stored.split("$");
    if (scheme !== "scrypt" || !salt || !hash) return false;
    const expected = Buffer.from(hash, "base64");
    const actual = crypto.scryptSync(password, Buffer.from(salt, "base64"), expected.length);
    return crypto.timingSafeEqual(expected, actual);
}

// --- Sesiones (token opaco en cookie httpOnly; en la base sólo vive su hash) ---

export function createSession(res: Response, userId: number) {
    const token = crypto.randomBytes(32).toString("base64url");
    const maxAgeMs = config.sessionDays * 86_400_000;
    db.run(
        "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
        sha256(token),
        userId,
        new Date(Date.now() + maxAgeMs).toISOString(),
        nowIso(),
    );
    res.cookie(COOKIE, token, {
        httpOnly: true,
        sameSite: "lax",
        secure: config.secureCookies,
        maxAge: maxAgeMs,
        path: "/",
    });
}

function readCookie(req: Request, name: string): string | undefined {
    for (const part of (req.headers.cookie ?? "").split(";")) {
        const index = part.indexOf("=");
        if (index > 0 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
    }
    return undefined;
}

export function destroySession(req: Request, res: Response) {
    const token = readCookie(req, COOKIE);
    if (token) db.run("DELETE FROM sessions WHERE token_hash = ?", sha256(token));
    res.clearCookie(COOKIE, { path: "/" });
}

export function destroyUserSessions(userId: number) {
    db.run("DELETE FROM sessions WHERE user_id = ?", userId);
}

export function userFromRequest(req: Request): SessionUser | undefined {
    const token = readCookie(req, COOKIE);
    if (!token) return undefined;
    const row = db.get<Omit<SessionUser, "isSuperAdmin"> & { is_super_admin: number }>(
        `SELECT u.id, u.name, u.username, u.role, u.title, u.is_super_admin
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`,
        sha256(token),
        nowIso(),
    );
    if (!row) return undefined;
    const { is_super_admin, ...user } = row;
    return { ...user, isSuperAdmin: Boolean(is_super_admin) };
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
    const user = userFromRequest(req);
    if (!user) throw new HttpError(401, "Inicia sesión para continuar");
    req.user = user;
    next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
    if (req.user?.role !== "admin") throw new HttpError(403, "Sólo el administrador puede hacer esto");
    next();
}

/** Lo que es de toda la app: usuarios, áreas, WhatsApp y a qué área pertenece cada grupo. */
export function requireSuperAdmin(req: Request, _res: Response, next: NextFunction) {
    if (!req.user?.isSuperAdmin) throw new HttpError(403, "Sólo un súper administrador puede hacer esto");
    next();
}

// --- Freno a intentos de contraseña ---

const attempts = new Map<string, { count: number; resetAt: number }>();
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 10 * 60_000;

export function checkLoginAllowed(key: string) {
    const entry = attempts.get(key);
    if (entry && entry.resetAt > Date.now() && entry.count >= MAX_ATTEMPTS) {
        throw new HttpError(429, "Demasiados intentos. Espera unos minutos e inténtalo de nuevo.");
    }
}

export function recordLoginFailure(key: string) {
    const entry = attempts.get(key);
    if (!entry || entry.resetAt <= Date.now()) attempts.set(key, { count: 1, resetAt: Date.now() + WINDOW_MS });
    else entry.count++;
}

export const clearLoginFailures = (key: string) => attempts.delete(key);
