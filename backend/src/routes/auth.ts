import { Router } from "express";
import { z } from "zod";
import {
    type SessionUser,
    checkLoginAllowed, clearLoginFailures, createSession, destroySession, hashPassword,
    recordLoginFailure, requireAuth, verifyPassword,
} from "../auth.ts";
import { db } from "../db/database.ts";
import { HttpError, badRequest } from "../errors.ts";
import { canViewAllAreas, userAreas } from "../scope.ts";

export const authRouter = Router();

/** Lo que la app necesita al entrar: quién eres y a qué áreas puedes pasar. */
function sessionPayload(user: Omit<SessionUser, "isSuperAdmin"> & { isSuperAdmin: boolean | number }) {
    const areas = userAreas(user.id);
    const normalized = { ...user, isSuperAdmin: Boolean(user.isSuperAdmin) };
    return { ...normalized, areas, canViewAll: canViewAllAreas(normalized, areas) };
}

authRouter.post("/login", (req, res) => {
    const { username, password } = z.object({ username: z.string().trim().min(1), password: z.string().min(1) }).parse(req.body);
    const key = `${req.ip}|${username.toLowerCase()}`;
    checkLoginAllowed(key);

    const user = db.get<{ id: number; password_hash: string; active: number }>(
        "SELECT id, password_hash, active FROM users WHERE username = ?",
        username,
    );
    if (!user || !user.active || !verifyPassword(password, user.password_hash)) {
        recordLoginFailure(key);
        throw new HttpError(401, "Usuario o contraseña incorrectos");
    }
    clearLoginFailures(key);
    createSession(res, user.id);
    res.json(sessionPayload(db.get<SessionUser>("SELECT id, name, username, role, title, is_super_admin AS isSuperAdmin FROM users WHERE id = ?", user.id)!));
});

authRouter.post("/logout", (req, res) => {
    destroySession(req, res);
    res.json({ ok: true });
});

authRouter.get("/me", requireAuth, (req, res) => {
    res.json(sessionPayload(req.user!));
});

authRouter.post("/password", requireAuth, (req, res) => {
    const { current, next } = z
        .object({ current: z.string().min(1), next: z.string().min(6, "La contraseña nueva debe tener al menos 6 caracteres").max(200) })
        .parse(req.body);
    const row = db.get<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = ?", req.user!.id)!;
    if (!verifyPassword(current, row.password_hash)) throw badRequest("La contraseña actual no es correcta");
    db.run("UPDATE users SET password_hash = ? WHERE id = ?", hashPassword(next), req.user!.id);
    res.json({ ok: true });
});
