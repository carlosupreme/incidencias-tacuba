/**
 * Flujo completo por HTTP, con base en memoria: WhatsApp → bandeja → aprobación
 * → tarea → seguimiento → indicadores. Sin Evolution: se simula su webhook.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "bitacora-test-"));
process.env.WEBHOOK_TOKEN = "secreto-de-prueba";
process.env.EVOLUTION_API_URL = "";

const { createApp } = await import("../src/app.ts");
const { openDb } = await import("../src/db/database.ts");
const { hashPassword } = await import("../src/auth.ts");
const { handleEvolutionEvent } = await import("../src/routes/whatsapp.ts");
const { notifyOverdueTasks } = await import("../src/notifications.ts");
const { backfillSubjects } = await import("../src/subjects.ts");
const { localDate, addDays, nowIso } = await import("../src/time.ts");

const db = openDb(":memory:");
const server = createApp().listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

const GROUP_A = "120363000000000001@g.us";
const GROUP_B = "120363000000000002@g.us";
const PAULINA = "5219511112222@s.whatsapp.net";
const MIGUEL = "5219513334444@s.whatsapp.net";
const T0 = 1_763_000_000;
const PHOTO = Buffer.from("foto-de-la-toalla-rota").toString("base64");

/** Cliente HTTP con su propia cookie de sesión. */
function client() {
    let cookie = "";
    return async (method: string, url: string, body?: unknown) => {
        const response = await fetch(base + url, {
            method,
            headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        });
        const setCookie = response.headers.get("set-cookie");
        if (setCookie) cookie = setCookie.split(";")[0]!;
        const text = await response.text();
        return { status: response.status, body: (text && response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text) as any };
    };
}

const admin = client();
const laura = client();

let seq = 0;
const message = (chat: string, sender: string, name: string, at: number, content: Record<string, unknown>) => ({
    event: "messages.upsert",
    instance: "incidencias",
    data: {
        key: { remoteJid: chat, fromMe: false, id: `MSG${++seq}`, participant: sender },
        pushName: name,
        message: content,
        messageTimestamp: at,
    },
});

let ids: { laura: number; sol: number; hotelAbu: number; empaque: number; retro: number; chatA: number; chatB: number };

before(() => {
    const now = nowIso();
    const user = (name: string, username: string, role: string) => {
        const id = db.run("INSERT INTO users (name, username, password_hash, role, title, is_super_admin, created_at) VALUES (?, ?, ?, ?, '', ?, ?)", name, username, hashPassword("secreto1"), role, role === "admin", now).id;
        db.run("INSERT INTO user_areas (user_id, area_id) VALUES (?, 1)", id);
        return id;
    };
    user("Admin", "admin", "admin");
    ids = {
        laura: user("Laura", "laura", "supervisor"),
        sol: user("Sra. Sol", "sol", "supervisor"),
        hotelAbu: db.run("INSERT INTO clients (name, created_at) VALUES ('Hotel ABU', ?)", now).id,
        empaque: db.run("INSERT INTO departments (area_id, name, created_at) VALUES (1, 'Empaque', ?)", now).id,
        retro: db.run("INSERT INTO action_types (area_id, name, created_at) VALUES (1, 'Retroalimentación', ?)", now).id,
        chatA: db.run("INSERT INTO chats (area_id, name, jid, monitored, created_at) VALUES (1, 'Incidencias Producción LavIns', ?, 1, ?)", GROUP_A, now).id,
        chatB: db.run("INSERT INTO chats (area_id, name, jid, monitored, created_at) VALUES (1, 'Retro Producción LavIns', ?, 1, ?)", GROUP_B, now).id,
    };
    db.run("INSERT INTO chats (name, jid, monitored, created_at) VALUES ('Grupo de la familia', '120363000000000009@g.us', 0, ?)", now);
});

after(() => {
    server.close();
    server.closeAllConnections();
    db.close();
    fs.rmSync(process.env.DATA_DIR!, { recursive: true, force: true });
});

test("sin sesión no se entra, y el webhook exige su token", async () => {
    assert.equal((await client()("GET", "/incidents")).status, 401);
    assert.equal((await admin("POST", "/auth/login", { username: "admin", password: "incorrecta" })).status, 401);
    const bad = await fetch(`${base}/webhook/evolution?token=otro`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(bad.status, 401);

    assert.equal((await admin("POST", "/auth/login", { username: "ADMIN", password: "secreto1" })).status, 200);
    assert.equal((await laura("POST", "/auth/login", { username: "laura", password: "secreto1" })).status, 200);
    assert.equal((await laura("GET", "/reports")).status, 403);
    });

test("fotos y texto seguidos de la misma persona forman un solo reporte", async () => {
    // Como en el video: dos fotos, y un minuto después el texto.
    await handleEvolutionEvent(message(GROUP_A, PAULINA, "Paulina ✿", T0, { imageMessage: { mimetype: "image/jpeg" }, base64: PHOTO }));
    await handleEvolutionEvent(message(GROUP_A, PAULINA, "Paulina ✿", T0 + 2, { imageMessage: { mimetype: "image/jpeg", caption: "Paquete de abu mal amarrado" }, base64: Buffer.from("otra").toString("base64") }));
    await handleEvolutionEvent(message(GROUP_A, PAULINA, "Paulina ✿", T0 + 70, { conversation: "Y todo flojo\nAtte Paulina" }));
    // Otra persona en el mismo grupo: reporte aparte.
    await handleEvolutionEvent(message(GROUP_A, MIGUEL, "Miguel Angel Chófer", T0 + 80, { conversation: "Manchas en servilletas de becino" }));
    // Paulina, veinte minutos después: ya es otro reporte.
    await handleEvolutionEvent(message(GROUP_A, PAULINA, "Paulina ✿", T0 + 1200, { conversation: "Falta un duvet a rosa mate" }));
    // Grupo no monitoreado y mensaje repetido: no entran.
    assert.equal(await handleEvolutionEvent(message("120363000000000009@g.us", PAULINA, "P", T0, { conversation: "¿Qué hay de comer?" })), "grupo no monitoreado");
    const repeated = message(GROUP_A, MIGUEL, "Miguel", T0 + 81, { conversation: "x" });
    repeated.data.key.id = "MSG4";
    assert.equal(await handleEvolutionEvent(repeated), "mensaje repetido");

    const { body: reports } = await admin("GET", "/reports");
    assert.equal(reports.length, 3);
    const [first] = reports;
    assert.equal(first.messages.length, 3);
    assert.equal(first.messages.filter((m: any) => m.hasMedia).length, 2);
    assert.equal(first.suggestion.description, "Paquete de abu mal amarrado\nY todo flojo\nAtte Paulina");
    assert.equal(first.suggestion.reporter, "Paulina");
    assert.deepEqual(first.suggestion.clientIds, [ids.hotelAbu]);
    assert.equal(reports[1].suggestion.reporter, "Miguel Angel Chófer");
});

test("la foto guardada se puede ver con sesión, y no sin ella", async () => {
    const { body: reports } = await admin("GET", "/reports");
    const photo = reports[0].messages.find((m: any) => m.hasMedia);
    const withSession = await admin("GET", `/media/${photo.id}`);
    assert.equal(withSession.status, 200);
    assert.equal(withSession.body, "foto-de-la-toalla-rota");
    assert.equal((await client()("GET", `/media/${photo.id}`)).status, 401);
    // Una supervisora no ve archivos de reportes que aún no son incidencia suya.
    assert.equal((await laura("GET", `/media/${photo.id}`)).status, 403);
});

test("separar, rechazar y recuperar reportes", async () => {
    const { body: reports } = await admin("GET", "/reports");
    const first = reports[0];
    const textId = first.messages[2].id;
    const split = await admin("POST", `/reports/${first.id}/split`, { messageIds: [textId] });
    assert.equal(split.status, 201);
    assert.equal((await admin("GET", "/reports")).body.length, 4);
    assert.equal((await admin("POST", `/reports/${first.id}/split`, { messageIds: first.messages.map((m: any) => m.id) })).status, 400);

    assert.equal((await admin("POST", `/reports/${split.body.id}/reject`, { reason: "Era parte del anterior" })).status, 200);
    assert.equal((await admin("GET", "/reports?status=rejected")).body.length, 1);
    assert.equal((await admin("POST", `/reports/${split.body.id}/restore`)).status, 200);
    assert.equal((await admin("POST", `/reports/${split.body.id}/reject`, {})).status, 200);
    assert.equal((await admin("GET", "/reports")).body.length, 3);
});

let incidentId = 0;
let taskId = 0;

test("aprobar crea la incidencia con folio consecutivo y sus tareas", async () => {
    const { body: reports } = await admin("GET", "/reports");
    const due = addDays(localDate(), 2);
    const approved = await admin("POST", `/reports/${reports[0].id}/approve`, {
        description: "Paquete de abu mal amarrado y todo flojo",
        reportedAt: reports[0].firstAt,
        correctChat: true,
        reporter: "Paulina",
        clientIds: [ids.hotelAbu],
        departmentIds: [ids.empaque],
        priority: "alta",
        tasks: [{ actionTypeId: ids.retro, topic: "Retroalimentar al equipo de empaque sobre el amarre", assigneeId: ids.laura, dueDate: due }],
    });
    assert.equal(approved.status, 201);
    assert.equal(approved.body.folio, 1);
    incidentId = approved.body.id;

    // Aprobar dos veces el mismo reporte no gasta otro folio.
    assert.equal((await admin("POST", `/reports/${reports[0].id}/approve`, { description: "x", reportedAt: reports[0].firstAt })).status, 409);

    const second = await admin("POST", `/reports/${reports[1].id}/approve`, { description: "Manchas en servilletas de becino", reportedAt: reports[1].firstAt });
    assert.equal(second.body.folio, 2);

    const { body: incident } = await admin("GET", `/incidents/${incidentId}`);
    assert.equal(incident.status, "abierta");
    assert.equal(incident.mediaCount, 2);
    assert.deepEqual(incident.chats.map((c: any) => c.id), [ids.chatA]);
    assert.equal(incident.tasks.length, 1);
    taskId = incident.tasks[0].id;

    // La validación habla en español y no deja pasar basura.
    const invalid = await admin("POST", `/reports/${reports[2].id}/approve`, { description: "  ", reportedAt: reports[2].firstAt });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error, "Escribe la descripción");
});

test("el mismo reporte en otro grupo se detecta como duplicado y se une al folio", async () => {
    // Miguel reenvía la misma foto al otro grupo, con el texto algo distinto.
    await handleEvolutionEvent(message(GROUP_B, MIGUEL, "Miguel Angel Chófer", T0 + 300, { imageMessage: { mimetype: "image/jpeg", caption: "Paquete de ABU mal amarrado" }, base64: PHOTO }));
    const { body: reports } = await admin("GET", "/reports");
    const duplicate = reports.find((r: any) => r.chat.id === ids.chatB);
    assert.equal(duplicate.duplicates.length, 1);
    assert.equal(duplicate.duplicates[0].folio, 1);
    assert.equal(duplicate.duplicates[0].reason, "misma foto");

    const merged = await admin("POST", `/reports/${duplicate.id}/merge`, { incidentId });
    assert.equal(merged.body.folio, "LAV-0001");
    const { body: incident } = await admin("GET", `/incidents/${incidentId}`);
    assert.deepEqual(incident.chats.map((c: any) => c.id).sort(), [ids.chatA, ids.chatB].sort());
    assert.equal(incident.mediaCount, 3);
    assert.equal(incident.reports.length, 2);
});

test("la supervisora sólo ve lo suyo y registra el seguimiento", async () => {
    const { body: tasks } = await laura("GET", "/tasks?status=pendiente");
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].folio, 1);
    assert.equal(tasks[0].overdue, false);
    // Pedir las tareas de otra persona no funciona para una supervisora.
    assert.equal((await laura("GET", `/tasks?assigneeId=${ids.sol}`)).body.length, 1);

    const { body: inbox } = await laura("GET", "/notifications");
    assert.equal(inbox.unread, 1);
    assert.match(inbox.items[0].title, /Nueva tarea en la incidencia LAV-0001/);

    // Ve la incidencia donde tiene tarea (y sus fotos), pero no las demás.
    assert.equal((await laura("GET", `/incidents/${incidentId}`)).status, 200);
    assert.equal((await laura("GET", `/incidents/${incidentId + 1}`)).status, 404);
    assert.equal((await laura("GET", "/incidents")).body.total, 1);
    const { body: incident } = await laura("GET", `/incidents/${incidentId}`);
    const photo = incident.reports[0].messages.find((m: any) => m.hasMedia);
    assert.equal((await laura("GET", `/media/${photo.id}`)).status, 200);

    // No puede administrar ni atender tareas ajenas.
    assert.equal((await laura("POST", `/incidents/${incidentId}/tasks`, { actionTypeId: ids.retro, topic: "x", assigneeId: ids.laura })).status, 403);
    const sol = client();
    await sol("POST", "/auth/login", { username: "sol", password: "secreto1" });
    assert.equal((await sol("POST", `/tasks/${taskId}/complete`, { subjectNames: ["x"], doneDate: localDate() })).status, 403);

    assert.equal((await laura("POST", `/tasks/${taskId}/complete`, { subjectNames: [], doneDate: localDate() })).status, 400);
    assert.equal((await laura("POST", `/tasks/${taskId}/complete`, { subjectNames: ["Yanet"], doneDate: addDays(localDate(), 1) })).status, 400);
    assert.equal((await laura("POST", `/tasks/${taskId}/complete`, { subjectNames: ["yanet", "Equipo de empaque", "Yanet "], doneDate: localDate() })).status, 200);
    assert.equal((await laura("POST", `/tasks/${taskId}/complete`, { subjectNames: ["Otra vez"], doneDate: localDate() })).status, 409);
    const done = (await laura("GET", "/tasks?status=realizada")).body.find((t: any) => t.id === taskId);
    assert.deepEqual(done.subjectNames, ["Equipo de empaque", "Yanet"], "sin repetir aunque cambien mayúsculas");
    assert.equal(done.subjects, "Yanet, Equipo de empaque");

    const after = await admin("GET", `/incidents/${incidentId}`);
    assert.equal(after.body.status, "atendida");
    assert.ok(after.body.events.some((e: any) => e.userName === "Laura" && e.detail.startsWith("Registró el seguimiento")));
    assert.equal((await admin("GET", "/notifications")).body.items.some((n: any) => n.kind === "task-done"), true);

    // Reabrir devuelve la incidencia a abierta.
    assert.equal((await admin("POST", `/tasks/${taskId}/reopen`)).status, 200);
    assert.equal((await admin("GET", `/incidents/${incidentId}`)).body.status, "abierta");
});

test("personas atendidas: se sugieren, se unen y se cuentan en indicadores", async () => {
    // Lo que escribió Laura ya aparece como sugerencia, también para otra supervisora.
    const sol = client();
    await sol("POST", "/auth/login", { username: "sol", password: "secreto1" });
    const suggested = (await sol("GET", "/subjects")).body.map((s: any) => s.name);
    assert.deepEqual(suggested.sort(), ["Equipo de empaque", "Yanet"]);
    assert.equal((await sol("PATCH", `/subjects/1`, { name: "x" })).status, 403, "sólo el admin corrige nombres");

    // Otra tarea, con la misma persona mal escrita.
    const other = (await admin("POST", `/incidents/${incidentId}/tasks`, { actionTypeId: ids.retro, topic: "Revisar acomodo", assigneeId: ids.laura })).body.id;
    assert.equal((await laura("POST", `/tasks/${other}/complete`, { subjectNames: ["Yaneth"], doneDate: localDate() })).status, 200);
    const list = (await admin("GET", "/subjects")).body;
    const yanet = list.find((s: any) => s.name === "Yanet");
    const typo = list.find((s: any) => s.name === "Yaneth");
    assert.equal((await admin("PATCH", `/subjects/${typo.id}`, { name: "yanet" })).status, 409, "no se renombra encima de otra");
    assert.equal((await admin("POST", `/subjects/${typo.id}/merge`, { intoId: yanet.id })).status, 200);

    // Al unirlas, Yanet suma las dos veces y quien vuelva a escribir "Yaneth" cae en Yanet.
    const today = localDate();
    const stats = (await admin("GET", `/stats?from=${addDays(today, -1)}&to=${today}`)).body;
    assert.deepEqual(stats.bySubject.find((s: any) => s.name === "Yanet"), { name: "Yanet", group: false, total: 1, previous: 0, actions: [{ name: "Retroalimentación", total: 1 }] });
    assert.equal((await admin("POST", `/tasks/${other}/complete`, { subjectNames: ["YANETH"], doneDate: today })).status, 200);
    assert.deepEqual((await laura("GET", "/tasks?status=realizada")).body.find((t: any) => t.id === other).subjectNames, ["Yanet"]);
    assert.equal((await admin("GET", "/subjects")).body.some((s: any) => s.name === "Yaneth"), false);

    // Ocultar a quien no es una persona lo saca de sugerencias e indicadores, no de las tareas.
    const team = (await admin("GET", "/subjects")).body.find((s: any) => s.name === "Equipo de empaque");
    assert.equal((await admin("PATCH", `/subjects/${team.id}`, { active: false })).status, 200);
    assert.equal((await laura("GET", "/subjects")).body.some((s: any) => s.name === "Equipo de empaque"), false);
    assert.equal((await admin("GET", "/subjects?all=1")).body.some((s: any) => s.name === "Equipo de empaque" && !s.active), true);
    assert.equal((await admin("GET", `/stats?from=${today}&to=${today}`)).body.bySubject.some((s: any) => s.name === "Equipo de empaque"), false);

    // La supervisora tiene sus propios indicadores.
    const own = (await laura("GET", `/stats?from=${today}&to=${today}`)).body;
    assert.equal(own.bySubject[0].name, "Yanet");
    assert.equal((await sol("GET", `/stats?from=${today}&to=${today}`)).body.bySubject.length, 0, "Sol no atendió a nadie");

    // Lo capturado antes como texto libre se enlaza si se reconocen nombres; una frase se queda como texto.
    db.run("UPDATE tasks SET subjects = 'Retroalimentación a Edgar y Geovanni' WHERE id = ?", other);
    db.run("DELETE FROM task_subjects WHERE task_id = ?", other);
    backfillSubjects(db.raw);
    assert.deepEqual((await laura("GET", "/tasks?status=realizada")).body.find((t: any) => t.id === other).subjectNames, ["Edgar", "Geovanni"]);
    assert.equal((await admin("DELETE", `/tasks/${other}`)).status, 200);
});

test("tareas atrasadas: un solo aviso por día", async () => {
    db.run("UPDATE tasks SET due_date = ? WHERE id = ?", addDays(localDate(), -1), taskId);
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    assert.equal(notifyOverdueTasks(noon), 1);
    assert.equal(notifyOverdueTasks(noon), 0);
    const night = new Date(noon);
    night.setHours(3);
    assert.equal(notifyOverdueTasks(night), 0);

    assert.deepEqual((await laura("GET", "/tasks/summary")).body, { pending: 1, inReview: 0, overdue: 1 });
    assert.equal((await laura("GET", "/tasks?status=atrasada")).body[0].overdue, true);
    assert.ok((await admin("GET", "/notifications")).body.items.some((n: any) => n.kind === "overdue-summary"));
});

test("búsqueda, filtros e indicadores", async () => {
    assert.equal((await admin("GET", "/incidents?search=ABU%20amarrado")).body.total, 1);
    assert.equal((await admin("GET", "/incidents?search=servilletas")).body.items[0].folio, 2);
    assert.equal((await admin("GET", `/incidents?clientId=${ids.hotelAbu}`)).body.total, 1);
    assert.equal((await admin("GET", "/incidents?status=sin-tareas")).body.total, 1);
    assert.equal((await admin("GET", "/incidents?priority=alta")).body.total, 1);

    const from = "2025-11-01";
    const { body: stats } = await admin("GET", `/stats?from=${from}&to=2025-11-30`);
    assert.equal(stats.current.incidents.total, 2);
    assert.equal(stats.current.incidents.open, 2);
    assert.equal(stats.current.incidents.withoutTasks, 1);
    assert.equal(stats.current.tasks.total, 1);
    assert.equal(stats.current.tasks.overdue, 1);
    assert.deepEqual(stats.byClient, [{ name: "Hotel ABU", total: 1, previous: 0 }]);
    assert.equal(stats.byChat.length, 2);
    assert.deepEqual(stats.byDay, [{ day: "2025-11-12", total: 2 }]);
    // El periodo anterior es, por defecto, el tramo del mismo largo justo antes.
    assert.deepEqual([stats.previousFrom, stats.previousTo], ["2025-10-02", "2025-10-31"]);
    assert.equal(stats.previous.incidents.total, 0);
    assert.equal(stats.byMonth.length, 6);
    assert.deepEqual(stats.overdueNow, [{ name: "Laura", total: 1 }]);

    // Comparado al revés (diciembre contra noviembre), lo de noviembre aparece como "antes".
    const { body: later } = await admin("GET", "/stats?from=2025-12-01&to=2025-12-31&prevFrom=2025-11-01&prevTo=2025-11-30");
    assert.equal(later.current.incidents.total, 0);
    assert.equal(later.previous.incidents.total, 2);
    assert.deepEqual(later.byClient, [{ name: "Hotel ABU", total: 0, previous: 1 }]);

    // Una incidencia cancelada conserva su folio pero sale de los indicadores.
    assert.equal((await admin("POST", `/incidents/${incidentId + 1}/cancel`, { reason: "Se aprobó por error" })).status, 200);
    assert.equal((await admin("GET", `/stats?from=${from}&to=2025-11-30`)).body.current.incidents.total, 1);
    const manual = await admin("POST", "/incidents", { description: "Reporte por teléfono de Hotel Uniko", reportedAt: new Date().toISOString(), chatIds: [] });
    assert.equal(manual.body.folio, 3);
});

test("catálogos y usuarios: alta, duplicados, unir y proteger lo que está en uso", async () => {
    const created = await admin("POST", "/catalogs/clients", { name: "ABU" });
    assert.equal(created.status, 201);
    assert.equal((await admin("POST", "/catalogs/clients", { name: "abu" })).status, 409);
    assert.equal((await admin("DELETE", `/catalogs/clients/${ids.hotelAbu}`)).status, 409);
    // "Hotel ABU" se une con "ABU": la incidencia ahora apunta al que queda.
    assert.equal((await admin("POST", `/catalogs/clients/${ids.hotelAbu}/merge`, { intoId: created.body.id })).status, 200);
    assert.deepEqual((await admin("GET", `/incidents/${incidentId}`)).body.clients, [{ id: created.body.id, name: "ABU" }]);

    assert.equal((await admin("POST", "/catalogs/categories", { name: "Empaque incorrecto" })).status, 201);
    assert.equal((await laura("POST", "/catalogs/categories", { name: "Otra" })).status, 403);
    assert.ok((await laura("GET", "/catalogs")).body.categories.length === 1);

    const user = await admin("POST", "/users", { name: "Jonathan", username: "jonathan", password: "secreto1", role: "supervisor", title: "Sup. Lav. Nocturno", areaIds: [1] });
    assert.equal(user.status, 201);
    assert.equal((await admin("POST", "/users", { name: "Otro", username: "JONATHAN", password: "secreto1", role: "supervisor", areaIds: [1] })).status, 409);
    assert.equal((await admin("DELETE", `/users/${user.body.id}`)).status, 200);
    assert.equal((await admin("DELETE", `/users/${ids.laura}`)).status, 409);
    assert.equal((await admin("PATCH", "/users/1", { active: false })).status, 400);

    // Desactivar a alguien cierra su sesión, y no le borra el resto de sus datos.
    assert.equal((await admin("PATCH", `/users/${ids.laura}`, { title: "Sup. Lav. Diurno" })).status, 200);
    assert.equal((await admin("PATCH", `/users/${ids.laura}`, { active: false })).status, 200);
    assert.equal((await admin("GET", "/users")).body.find((u: any) => u.id === ids.laura).title, "Sup. Lav. Diurno");
    assert.equal((await laura("GET", "/tasks")).status, 401);
});
