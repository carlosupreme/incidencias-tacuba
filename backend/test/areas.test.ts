/**
 * Áreas como tenants, apelaciones, correcciones, juntar reportes, borradores de
 * IA y herramientas del asistente, con un proveedor falso: no toca la red.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "bitacora-areas-"));
process.env.WEBHOOK_TOKEN = "secreto-de-prueba";
process.env.EVOLUTION_API_URL = "";
process.env.OPENAI_API_KEY = "";

const { createApp } = await import("../src/app.ts");
const { openDb } = await import("../src/db/database.ts");
const { hashPassword } = await import("../src/auth.ts");
const { handleEvolutionEvent } = await import("../src/routes/whatsapp.ts");
const { getAiProvider, setAiProvider } = await import("../src/ai/infra/index.ts");
const { generateDraft, sanitizeTasks } = await import("../src/ai/drafts.ts");
const { executeTool, runTool } = await import("../src/ai/assistant/tools.ts");
const { previousPeriod, rangeLabel } = await import("../src/ai/assistant/visuals.ts");
const { acceptedSuggestion, buildSignals } = await import("../src/ai/assistant/followUps.ts");
const { askAssistant, getConversation } = await import("../src/ai/assistant/service.ts");
const { resolveScope } = await import("../src/scope.ts");
const { addDays, localDate, nowIso } = await import("../src/time.ts");

const db = openDb(":memory:");
const server = createApp().listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

function client(area?: number | "all") {
    let cookie = "";
    let current = area;
    const call = async (method: string, url: string, body?: unknown) => {
        const response = await fetch(base + url, {
            method,
            headers: {
                ...(body ? { "content-type": "application/json" } : {}),
                ...(cookie ? { cookie } : {}),
                ...(current !== undefined ? { "x-area-id": String(current) } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
        });
        const setCookie = response.headers.get("set-cookie");
        if (setCookie) cookie = setCookie.split(";")[0]!;
        const text = await response.text();
        return { status: response.status, body: (text && response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text) as any };
    };
    /** Sube un cuerpo binario, como hace el micrófono. */
    const raw = async (url: string, data: Uint8Array, type: string) => {
        const response = await fetch(base + url, {
            method: "POST",
            headers: { "content-type": type, ...(cookie ? { cookie } : {}), ...(current !== undefined ? { "x-area-id": String(current) } : {}) },
            body: data,
        });
        return { status: response.status, body: (await response.json().catch(() => null)) as any };
    };
    return Object.assign(call, { raw, area: (next: number | "all" | undefined) => { current = next; } });
}

const GROUP_LAV = "120363000000000001@g.us";
const GROUP_LAV2 = "120363000000000002@g.us";
const GROUP_TIN = "120363000000000003@g.us";
const T0 = Math.floor(Date.now() / 1000) - 7200;
let seq = 0;
const message = (chat: string, sender: string, name: string, at: number, text: string) => ({
    event: "messages.upsert",
    instance: "x",
    data: { key: { remoteJid: chat, fromMe: false, id: `A${++seq}`, participant: `${sender}@s.whatsapp.net` }, pushName: name, message: { conversation: text }, messageTimestamp: at },
});

const ids = {} as Record<string, number>;
const superAdmin = client(1);
const lavAdmin = client();
const lavSup = client();
const tinSup = client();
const multiSup = client(1);

before(async () => {
    const now = nowIso();
    ids.lav = 1;
    ids.tin = db.run("INSERT INTO areas (name, code, created_at) VALUES ('Tintorería', 'TIN', ?)", now).id;
    const user = (name: string, role: string, areas: number[], isSuper = false) => {
        const id = db.run("INSERT INTO users (name, username, password_hash, role, title, is_super_admin, created_at) VALUES (?, ?, ?, ?, '', ?, ?)", name, name, hashPassword("secreto1"), role, isSuper, now).id;
        for (const area of areas) db.run("INSERT INTO user_areas (user_id, area_id) VALUES (?, ?)", id, area);
        return id;
    };
    ids.super = user("super", "admin", [ids.lav, ids.tin], true);
    ids.lavAdmin = user("lavadmin", "admin", [ids.lav]);
    ids.lavSup = user("lavsup", "supervisor", [ids.lav]);
    ids.lavSup2 = user("lavsup2", "supervisor", [ids.lav]);
    ids.tinSup = user("tinsup", "supervisor", [ids.tin]);
    ids.multiSup = user("multisup", "supervisor", [ids.lav, ids.tin]);

    const item = (table: string, area: number, name: string) => db.run(`INSERT INTO ${table} (area_id, name, created_at) VALUES (?, ?, ?)`, area, name, now).id;
    ids.catLav = item("categories", ids.lav, "Rota");
    ids.catTin = item("categories", ids.tin, "Rota");
    ids.actLav = item("action_types", ids.lav, "Revisar");
    ids.actLav2 = item("action_types", ids.lav, "Capacitar");
    ids.actTin = item("action_types", ids.tin, "Revisar");
    ids.depLav = item("departments", ids.lav, "Empaque");
    ids.depTin = item("departments", ids.tin, "Planchado");
    ids.client = db.run("INSERT INTO clients (name, created_at) VALUES ('Hotel Uniko', ?)", now).id;
    ids.chatLav = db.run("INSERT INTO chats (area_id, name, jid, monitored, created_at) VALUES (?, 'Grupo Lav', ?, 1, ?)", ids.lav, GROUP_LAV, now).id;
    ids.chatLav2 = db.run("INSERT INTO chats (area_id, name, jid, monitored, created_at) VALUES (?, 'Otro Lav', ?, 1, ?)", ids.lav, GROUP_LAV2, now).id;
    ids.chatTin = db.run("INSERT INTO chats (area_id, name, jid, monitored, created_at) VALUES (?, 'Grupo Tin', ?, 1, ?)", ids.tin, GROUP_TIN, now).id;

    for (const [session, username] of [[superAdmin, "super"], [lavAdmin, "lavadmin"], [lavSup, "lavsup"], [tinSup, "tinsup"], [multiSup, "multisup"]] as const) {
        assert.equal((await session("POST", "/auth/login", { username, password: "secreto1" })).status, 200);
    }
});

after(() => {
    server.close();
    server.closeAllConnections();
    setAiProvider(null);
    db.close();
    fs.rmSync(process.env.DATA_DIR!, { recursive: true, force: true });
});

const approve = (session: ReturnType<typeof client>, reportId: number, extra: Record<string, unknown> = {}) =>
    session("POST", `/reports/${reportId}/approve`, { description: "Prenda rota", reportedAt: new Date().toISOString(), ...extra });

let lavIncident = 0;
let lavTask = 0;

test("al entrar cada quien ve sus áreas; 'todas' es sólo para admins con todas asignadas", async () => {
    const me = (await superAdmin("GET", "/auth/me")).body;
    assert.equal(me.canViewAll, true);
    assert.equal(me.areas.length, 2);
    assert.equal((await lavAdmin("GET", "/auth/me")).body.canViewAll, false);
    assert.equal((await multiSup("GET", "/auth/me")).body.canViewAll, false, "un supervisor con todas las áreas no ve 'todas'");

    multiSup.area("all");
    assert.equal((await multiSup("GET", "/tasks")).status, 403);
    multiSup.area(undefined);
    assert.equal((await multiSup("GET", "/tasks")).status, 400, "con varias áreas hay que elegir una");
    multiSup.area(1);

    lavAdmin.area(ids.tin);
    assert.equal((await lavAdmin("GET", "/incidents")).status, 403, "no puede pedir un área que no tiene");
    lavAdmin.area(undefined);
    assert.equal((await lavAdmin("GET", "/incidents")).status, 200, "con una sola área entra directo");
});

test("cada grupo alimenta la bandeja de su área y el folio corre por área", async () => {
    await handleEvolutionEvent(message(GROUP_LAV, "5219510000001", "Ana", T0, "Toalla rota de uniko"));
    await handleEvolutionEvent(message(GROUP_TIN, "5219510000002", "Beto", T0, "Saco manchado"));

    const lav = (await lavAdmin("GET", "/reports")).body;
    assert.equal(lav.length, 1);
    assert.equal(lav[0].chat.id, ids.chatLav);
    superAdmin.area(ids.tin);
    const tin = (await superAdmin("GET", "/reports")).body;
    assert.equal(tin.length, 1);
    assert.equal(tin[0].chat.id, ids.chatTin);

    // Un admin de área no alcanza el reporte de otra aunque conozca su id.
    assert.equal((await approve(lavAdmin, tin[0].id)).status, 404);

    const a = await approve(lavAdmin, lav[0].id, {
        categoryId: ids.catLav,
        tasks: [{ actionTypeId: ids.actLav, topic: "Revisar la toalla", assigneeId: ids.lavSup, dueDate: addDays(localDate(), -1) }],
    });
    assert.equal(a.status, 201);
    assert.equal(a.body.folioLabel, "LAV-0001");
    lavIncident = a.body.id;
    const b = await approve(superAdmin, tin[0].id);
    assert.equal(b.body.folioLabel, "TIN-0001", "cada área empieza su propio consecutivo");

    lavTask = (await lavSup("GET", "/tasks")).body[0].id;
    superAdmin.area(1);
});

test("los catálogos no se cruzan entre áreas", async () => {
    await handleEvolutionEvent(message(GROUP_LAV, "5219510000001", "Ana", T0 + 900, "Otra cosa distinta"));
    const [report] = (await lavAdmin("GET", "/reports")).body;
    assert.equal((await approve(lavAdmin, report.id, { categoryId: ids.catTin })).status, 400);
    assert.equal((await approve(lavAdmin, report.id, { departmentIds: [ids.depTin] })).status, 400);
    assert.equal((await approve(lavAdmin, report.id, { tasks: [{ actionTypeId: ids.actTin, topic: "x", assigneeId: ids.lavSup, dueDate: null }] })).status, 400);
    assert.equal((await approve(lavAdmin, report.id, { tasks: [{ actionTypeId: ids.actLav, topic: "x", assigneeId: ids.tinSup, dueDate: null }] })).status, 400);
    assert.equal((await lavAdmin("GET", "/reports")).body.length, 1, "un intento fallido no consume el reporte ni el folio");

    const catalogs = (await lavAdmin("GET", "/catalogs")).body;
    assert.deepEqual(catalogs.categories.map((c: any) => c.id), [ids.catLav]);
    assert.ok(catalogs.clients.some((c: any) => c.id === ids.client), "los clientes son globales");
    assert.ok(!catalogs.assignees.some((a: any) => a.id === ids.tinSup));
    assert.equal((await lavAdmin("POST", "/catalogs/categories", { name: "Rota" })).status, 409);
    assert.equal((await lavAdmin("PATCH", `/catalogs/categories/${ids.catTin}`, { name: "Hack" })).status, 404);
    assert.equal((await lavAdmin("POST", "/catalogs/categories", { name: "Nueva de lavandería" })).status, 201);
});

test("sólo el súper admin administra usuarios, áreas y grupos", async () => {
    assert.equal((await lavAdmin("GET", "/users")).status, 403);
    assert.equal((await lavAdmin("POST", "/areas", { name: "X", code: "XX" })).status, 403);
    assert.equal((await lavAdmin("GET", "/whatsapp/groups")).status, 403);
    assert.equal((await superAdmin("POST", "/users", { name: "Sin", username: "sinarea", password: "secreto1", role: "supervisor", areaIds: [] })).status, 400);
    assert.equal((await superAdmin("POST", "/users", { name: "Sup", username: "supersup", password: "secreto1", role: "supervisor", isSuperAdmin: true, areaIds: [1] })).status, 400);

    const area = await superAdmin("POST", "/areas", { name: "Costura", code: "cos", copyFromAreaId: ids.tin });
    assert.equal(area.status, 201);
    assert.equal(area.body.code, "COS");
    assert.equal(area.body.categories, 1, "copia el catálogo de otra área");
    // Ahora el súper tiene las 3 asignadas; quien tenía 2 de 3 ya no ve "todas".
    assert.equal((await superAdmin("GET", "/auth/me")).body.canViewAll, true);
    assert.equal((await superAdmin("POST", "/areas", { name: "Otra", code: "COS" })).status, 409);
    assert.equal((await superAdmin("PATCH", `/areas/${ids.lav}`, { code: "NEW" })).status, 400, "con folios emitidos el prefijo no cambia");
    assert.equal((await superAdmin("PATCH", `/users/${ids.lavSup}`, { areaIds: [ids.tin] })).status, 409, "tiene tareas pendientes en esa área");
    assert.equal((await superAdmin("PATCH", `/areas/${ids.lav}`, { active: false })).status, 409, "dejaría gente sin área");

    assert.equal((await superAdmin("PATCH", `/areas/${area.body.id}`, { active: false })).status, 200);
    assert.equal((await superAdmin("GET", "/auth/me")).body.areas.length, 2);
});

test("un grupo sin área no entra a ninguna bandeja", async () => {
    const now = nowIso();
    const id = db.run("INSERT INTO chats (name, jid, monitored, created_at) VALUES ('Nuevo', '120363000000000009@g.us', 0, ?)", now).id;
    assert.equal((await superAdmin("PATCH", `/whatsapp/groups/${id}`, { monitored: true })).status, 400);
    db.run("UPDATE chats SET monitored = 1 WHERE id = ?", id);
    assert.equal(await handleEvolutionEvent(message("120363000000000009@g.us", "5219510000009", "X", T0, "hola")), "grupo sin área");
    db.run("UPDATE chats SET monitored = 0 WHERE id = ?", id);
    assert.equal((await superAdmin("PATCH", `/whatsapp/groups/${id}`, { areaId: ids.tin, monitored: true })).status, 200);
    assert.notEqual(await handleEvolutionEvent(message("120363000000000009@g.us", "5219510000009", "X", T0, "ya tengo área")), "grupo sin área");
});

test("juntar sólo reportes del mismo grupo, y separar los devuelve", async () => {
    await handleEvolutionEvent(message(GROUP_LAV2, "5219510000005", "Eva", T0 + 2000, "Foto del bulto"));
    await handleEvolutionEvent(message(GROUP_LAV2, "5219510000006", "Iván", T0 + 2030, "Es de Hotel Uniko"));
    await handleEvolutionEvent(message(GROUP_LAV, "5219510000006", "Iván", T0 + 2031, "De otro grupo"));
    const reports = (await lavAdmin("GET", "/reports")).body;
    const inGroup = reports.filter((r: any) => r.chat.id === ids.chatLav2);
    const other = reports.find((r: any) => r.chat.id === ids.chatLav);
    assert.equal(inGroup.length, 2);

    assert.equal((await lavAdmin("POST", "/reports/join", { ids: [inGroup[0].id, other.id] })).status, 400, "no se junta entre grupos");
    assert.equal((await lavAdmin("POST", "/reports/join", { ids: [inGroup[0].id] })).status, 400);
    const joined = await lavAdmin("POST", "/reports/join", { ids: inGroup.map((r: any) => r.id).reverse() });
    assert.equal(joined.status, 200);
    assert.equal(joined.body.id, inGroup[0].id, "queda el más antiguo");

    const after = (await lavAdmin("GET", "/reports")).body.find((r: any) => r.id === joined.body.id);
    assert.deepEqual(after.messages.map((m: any) => m.senderName), ["Eva", "Iván"], "cada mensaje conserva quién lo mandó");

    const split = await lavAdmin("POST", `/reports/${joined.body.id}/split`, { messageIds: [after.messages[1].id] });
    assert.equal(split.status, 201);
    const back = (await lavAdmin("GET", "/reports")).body.find((r: any) => r.id === split.body.id);
    assert.equal(back.senderName, "Iván");
});

test("apelar pausa el plazo y el admin reasigna o rechaza", async () => {
    assert.equal((await lavSup("GET", "/tasks?status=atrasada")).body.length, 1);
    assert.equal((await lavAdmin("POST", `/tasks/${lavTask}/appeal`, { reason: "No soy" })).status, 403, "sólo el supervisor asignado");
    assert.equal((await lavSup("POST", `/tasks/${lavTask}/appeal`, { reason: "" })).status, 400);
    assert.equal((await lavSup("POST", `/tasks/${lavTask}/appeal`, { reason: "Esta tarea es del turno nocturno" })).status, 201);

    assert.equal((await lavSup("GET", "/tasks?status=atrasada")).body.length, 0, "en apelación no cuenta como atrasada");
    assert.equal((await lavSup("POST", `/tasks/${lavTask}/complete`, { subjectNames: ["x"], doneDate: localDate() })).status, 409);
    assert.equal((await lavSup("POST", `/tasks/${lavTask}/correct`, { field: "topic", reason: "ya hay otra" })).status, 409);
    assert.equal((await lavAdmin("GET", "/notifications")).body.items.some((n: any) => n.kind === "task-appeal"), true);
    assert.equal((await lavAdmin("GET", "/requests/count")).body.pending, 1);
    superAdmin.area(ids.tin);
    assert.equal((await superAdmin("GET", "/requests")).body.length, 0, "la bandeja de apelaciones también es por área");
    superAdmin.area(1);

    const [request] = (await lavAdmin("GET", "/requests")).body;
    assert.equal(request.kind, "appeal");
    assert.equal((await lavSup("POST", `/requests/${request.id}/resolve`, { decision: "reject", note: "x" })).status, 403);
    assert.equal((await lavAdmin("POST", `/requests/${request.id}/resolve`, { decision: "reject" })).status, 400, "el rechazo exige motivo");
    const due = addDays(localDate(), 2);
    assert.equal((await lavAdmin("POST", `/requests/${request.id}/resolve`, { decision: "reject", note: "Sí es de tu turno", dueDate: due })).status, 200);

    const [task] = (await lavSup("GET", "/tasks?status=pendiente")).body;
    assert.equal(task.status, "pendiente");
    assert.equal(task.dueDate, due);
    assert.equal(task.canAppeal, false);
    assert.equal(task.lastRequest.note, "Sí es de tu turno");
    assert.equal((await lavSup("POST", `/tasks/${lavTask}/appeal`, { reason: "Insisto en esto" })).status, 409, "no se puede volver a apelar");
});

test("corregir: elige el campo, explica y el admin lo aplica", async () => {
    assert.equal((await lavSup("POST", `/tasks/${lavTask}/correct`, { field: "inventado", reason: "algo" })).status, 400);
    assert.equal((await lavSup("POST", `/tasks/${lavTask}/correct`, { field: "topic", reason: "Era empaque, no planchado" })).status, 201);
    let [request] = (await lavAdmin("GET", "/requests")).body;
    assert.equal(request.fieldLabel, "Qué debe hacer");
    assert.equal((await lavAdmin("POST", `/requests/${request.id}/resolve`, { decision: "accept" })).status, 400);
    assert.equal((await lavAdmin("POST", `/requests/${request.id}/resolve`, { decision: "accept", topic: "Supervisar al personal de empaque" })).status, 200);
    assert.equal((await lavSup("GET", "/tasks")).body[0].topic, "Supervisar al personal de empaque");

    // Un campo rechazado no se vuelve a pedir; otro sí.
    await lavSup("POST", `/tasks/${lavTask}/correct`, { field: "action_type", reason: "No es revisar" });
    [request] = (await lavAdmin("GET", "/requests")).body;
    await lavAdmin("POST", `/requests/${request.id}/resolve`, { decision: "reject", note: "Está bien así" });
    assert.equal((await lavSup("POST", `/tasks/${lavTask}/correct`, { field: "action_type", reason: "Sigue mal" })).status, 409);
    assert.equal((await lavSup("POST", `/tasks/${lavTask}/correct`, { field: "assignee", reason: "Es de otra persona" })).status, 201);
    [request] = (await lavAdmin("GET", "/requests")).body;
    assert.equal((await lavAdmin("POST", `/requests/${request.id}/resolve`, { decision: "accept", assigneeId: ids.tinSup })).status, 400, "no se reasigna fuera del área");
    assert.equal((await lavAdmin("POST", `/requests/${request.id}/resolve`, { decision: "accept", assigneeId: ids.lavSup2 })).status, 200);
    assert.equal((await lavSup("GET", "/tasks")).body.length, 0, "ya no es suya");

    const history = (await lavAdmin("GET", `/incidents/${lavIncident}`)).body.events.map((e: any) => e.detail).join("\n");
    assert.match(history, /Apeló una tarea/);
    assert.match(history, /Rechazó la apelación/);
    assert.match(history, /Aceptó la corrección de "Qué debe hacer"/);
});

test("un supervisor sólo ve lo suyo y sólo de sus áreas", async () => {
    assert.equal((await tinSup("GET", `/incidents/${lavIncident}`)).status, 404);
    assert.equal((await tinSup("GET", "/incidents")).body.total, 0);
    // Sus indicadores sólo cuentan sus tareas y las incidencias de ellas.
    const own = (await lavSup("GET", "/stats")).body;
    assert.ok(own.byAssignee.every((row: any) => row.name === "lavsup"));
    assert.equal((await lavAdmin("GET", "/stats")).body.byAssignee.some((row: any) => row.name !== "lavsup"), true, "el admin ve a todos");
    assert.equal(own.byArea.length, 0);
    assert.equal((await tinSup("GET", "/stats")).body.current.incidents.total, 0);
    superAdmin.area("all");
    assert.equal((await superAdmin("GET", "/incidents")).body.total >= 2, true);
    assert.equal((await superAdmin("POST", "/incidents", { description: "x", reportedAt: new Date().toISOString() })).status, 409, "para escribir hay que elegir un área");
    assert.equal((await superAdmin("GET", "/reports")).status, 409, "la bandeja exige un área");
    const stats = (await superAdmin("GET", "/stats")).body;
    assert.equal(stats.byArea.length, 2);
    superAdmin.area(1);
});

test("borrador de IA: llena todo, descarta ids ajenos y nunca aprueba solo", async () => {
    await handleEvolutionEvent(message(GROUP_TIN, "5219510000002", "Beto", T0 + 4000, "Falta un saco de Hotel Uniko\nAtte Beto"));
    superAdmin.area(ids.tin);
    const report = (await superAdmin("GET", "/reports")).body.at(-1);
    let captured: any;
    setAiProvider({
        name: "falso",
        model: "falso-1",
        supportsImages: false,
        incidents: {
            async generateIncident(input) {
                captured = input;
                return {
                    isIncident: true, notIncidentReason: "", description: "Falta un saco", reporter: "Beto",
                    clientIds: [ids.client!, 9999], departmentIds: [ids.depTin!, ids.depLav!], categoryId: ids.catLav!,
                    priority: "alta", correctChat: true, rationale: "Es un faltante",
                };
            },
        },
        tasks: {
            async generateTasks() {
                return [
                    { actionTypeId: ids.actTin!, topic: "Localizar el saco", assigneeId: ids.lavSup!, dueInDays: 99, rationale: "x" },
                    { actionTypeId: ids.actLav!, topic: "  ", assigneeId: null, dueInDays: 1, rationale: "x" },
                ];
            },
        },
        assistant: { async respond() { return { text: "", toolCalls: [] }; } },
        followUps: { async suggestFollowUp() { return { shouldSuggest: false, hook: "", question: "", query: "" }; } },
        speech: null,
    });
    await generateDraft(report.id);
    const draft = (await superAdmin("GET", "/reports")).body.find((r: any) => r.id === report.id).draft;
    setAiProvider(null);

    assert.equal(draft.status, "ready");
    assert.deepEqual(captured.categories.map((c: any) => c.id), [ids.catTin], "al modelo sólo le llega el catálogo del área");
    assert.deepEqual(draft.data.incident.clientIds, [ids.client]);
    assert.deepEqual(draft.data.incident.departmentIds, [ids.depTin]);
    assert.equal(draft.data.incident.categoryId, null, "una categoría de otra área se descarta");
    assert.equal(draft.data.tasks.length, 1, "una tarea vacía se descarta");
    assert.equal(draft.data.tasks[0].assigneeId, null, "un responsable de otra área se descarta");
    assert.equal(draft.data.tasks[0].dueDate, addDays(localDate(), 30));
    assert.equal((await superAdmin("GET", "/reports")).body.some((r: any) => r.id === report.id), true, "sigue pendiente hasta que el admin decida");
    assert.deepEqual(sanitizeTasks([{ actionTypeId: 1, topic: "a", assigneeId: 2, dueInDays: -3, rationale: "" }], [{ id: 1, name: "x" }], [{ id: 2, name: "y" }], "2026-01-10")[0]!.dueDate, "2026-01-10");
    superAdmin.area(1);
});

test("el asistente no puede salirse de su alcance", async () => {
    const scopeOf = (id: number, area: number | "all") => {
        const row = db.get<any>("SELECT id, name, username, role, title, is_super_admin FROM users WHERE id = ?", id);
        return resolveScope({ ...row, isSuperAdmin: Boolean(row.is_super_admin) }, area);
    };
    const tin = scopeOf(ids.tinSup!, ids.tin!);
    const lav = scopeOf(ids.lavAdmin!, ids.lav!);

    assert.match(runTool("detalle_incidencia", JSON.stringify({ folio: "LAV-0001" }), tin), /No hay una incidencia/);
    assert.match(runTool("detalle_incidencia", JSON.stringify({ folio: "LAV-0001" }), lav), /LAV-0001/);
    assert.equal(JSON.parse(runTool("buscar_incidencias", JSON.stringify({ texto: "rota" }), tin)).total, 0);
    assert.equal(JSON.parse(runTool("buscar_tareas", "{}", scopeOf(ids.lavSup!, ids.lav!))).total, 0, "el supervisor sólo cuenta sus tareas");
    assert.ok(JSON.parse(runTool("buscar_tareas", "{}", lav)).total >= 1);
    // "Atrasadas hoy" no se confunde con "reportadas hoy".
    db.run("UPDATE tasks SET due_date = ? WHERE area_id = ? AND status = 'pendiente'", addDays(localDate(), -5), ids.lav);
    const overdue = JSON.parse(runTool("buscar_tareas", JSON.stringify({ estado: "atrasada" }), lav)).total;
    assert.ok(overdue >= 1);
    assert.equal(JSON.parse(runTool("buscar_tareas", JSON.stringify({ estado: "atrasada", desde: localDate(), hasta: localDate() }), lav)).total, overdue);
    const byPerson = JSON.parse(runTool("ranking", JSON.stringify({ dimension: "responsable", desde: "2001-01-01", hasta: "2001-01-02" }), lav));
    assert.equal(byPerson.filas.length, 0, "el periodo sigue filtrando las filas");
    const allTime = JSON.parse(runTool("ranking", JSON.stringify({ dimension: "responsable", desde: "2020-01-01" }), lav));
    assert.equal(allTime.filas.reduce((sum: number, row: any) => sum + row.atrasadas_hoy_en_total, 0), overdue);
    // Un argumento extra como "area" se ignora; el alcance no es un parámetro.
    assert.equal(JSON.parse(runTool("buscar_incidencias", JSON.stringify({ texto: "rota", area: ids.lav, area_id: ids.lav }), tin)).total, 0);
    assert.match(runTool("no_existe", "{}", lav), /No existe la herramienta/);
    assert.match(runTool("ranking", JSON.stringify({ dimension: "sql; DROP TABLE users" }), lav), /Argumentos inválidos/);
    assert.ok(db.get("SELECT 1 FROM users LIMIT 1"));
    const ranking = JSON.parse(runTool("ranking", JSON.stringify({ dimension: "categoria", desde: addDays(localDate(), -5) }), lav));
    assert.ok(ranking.filas.length >= 1);
});

test("dictado: transcribe, valida el formato y sólo usa vocabulario del alcance", async () => {
    const audio = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
    const url = "/assistant/transcribe";

    // Sin un proveedor con voz, el micrófono no se ofrece y la ruta lo dice.
    assert.equal((await lavSup("GET", "/catalogs")).body.voice, false);
    assert.equal((await lavSup.raw(url, audio, "audio/webm")).status, 503);

    let received: { mime: string; bytes: number; language: string; vocabulary: string[] } | undefined;
    let fail = false;
    setAiProvider({
        name: "falso",
        model: "falso-1",
        supportsImages: false,
        incidents: { async generateIncident() { throw new Error("no aplica"); } },
        tasks: { async generateTasks() { return []; } },
        assistant: { async respond() { return { text: "", toolCalls: [] }; } },
        followUps: { async suggestFollowUp() { return { shouldSuggest: false, hook: "", question: "", query: "" }; } },
        speech: {
            async transcribe(clip, hints) {
                if (fail) throw Object.assign(new Error("audio inválido"), { status: 400 });
                received = { mime: clip.mime, bytes: clip.data.length, language: hints.language, vocabulary: hints.vocabulary };
                return "Qué cliente tiene más incidencias";
            },
        },
    });
    try {
        assert.equal((await lavSup("GET", "/catalogs")).body.voice, true);
        assert.equal((await client().raw(url, audio, "audio/webm")).status, 401, "sin sesión no se transcribe");

        const ok = await lavSup.raw(url, audio, "audio/webm;codecs=opus");
        assert.equal(ok.status, 200);
        assert.equal(ok.body.text, "Qué cliente tiene más incidencias");
        assert.equal(received!.mime, "audio/webm");
        assert.equal(received!.bytes, audio.length);
        assert.equal(received!.language, "es");
        assert.ok(received!.vocabulary.includes("Hotel Uniko"), "los clientes son globales");
        assert.ok(received!.vocabulary.includes("Empaque"), "catálogo del área");
        assert.ok(!received!.vocabulary.includes("Planchado"), "nada del catálogo de otra área");
        assert.ok(!received!.vocabulary.includes("tinsup"), "nadie de otra área");

        assert.equal((await lavSup.raw(url, audio, "audio/amr")).status, 415);
        assert.equal((await lavSup.raw(url, audio, "text/plain")).status, 415);
        assert.equal((await lavSup.raw(url, new Uint8Array(0), "audio/webm")).status, 400);
        // La excepción al "sólo JSON" es únicamente esta ruta.
        assert.equal((await lavSup.raw("/assistant/messages", audio, "audio/webm")).status, 415);
        assert.equal((await lavSup.raw(`/tasks/${lavTask}/appeal`, audio, "audio/webm")).status, 415);

        fail = true;
        const bad = await lavSup.raw(url, audio, "audio/webm");
        assert.equal(bad.status, 422);
        assert.match(bad.body.error, /No se pudo leer ese audio/);
    } finally {
        setAiProvider(null);
    }
});

test("gráficas y tablas: las cifras salen del servidor y respetan el alcance", async () => {
    const scopeOf = (id: number, area: number | "all") => {
        const row = db.get<any>("SELECT id, name, username, role, title, is_super_admin FROM users WHERE id = ?", id);
        return resolveScope({ ...row, isSuperAdmin: Boolean(row.is_super_admin) }, area);
    };
    const lav = scopeOf(ids.lavAdmin!, ids.lav!);
    const tin = scopeOf(ids.tinSup!, ids.tin!);
    const desde = addDays(localDate(), -3);
    const args = (extra: Record<string, unknown>) => JSON.stringify({ titulo: "Prueba", desde, ...extra });

    const ranking = executeTool("crear_grafica", args({ tipo: "ranking", dimension: "categoria" }), lav);
    assert.equal(ranking.visual?.kind, "bars");
    const incidentsInLav = db.get<{ total: number }>("SELECT COUNT(*) AS total FROM incidents WHERE area_id = ? AND status != 'cancelada' AND reported_at >= ?", ids.lav, new Date(`${desde}T00:00`).toISOString())!.total;
    const shown = (ranking.visual as any).rows.reduce((sum: number, row: any) => sum + row.value, 0);
    assert.equal(shown, incidentsInLav, "la gráfica suma lo mismo que la base");

    // Los valores que el modelo quiera meter no existen como argumento.
    const forged = executeTool("crear_grafica", args({ tipo: "ranking", dimension: "categoria", filas: [{ label: "Falso", value: 999 }], rows: [{ label: "Falso", value: 999 }] }), lav);
    assert.ok(!JSON.stringify(forged.visual).includes("999"));

    // Otra área no se cuela en la gráfica.
    const fromTin = executeTool("crear_grafica", args({ tipo: "ranking", dimension: "area" }), tin);
    assert.ok(!JSON.stringify(fromTin.visual ?? {}).includes("Lavandería"));
    const sup = scopeOf(ids.lavSup!, ids.lav!);
    const mine = JSON.parse(executeTool("crear_grafica", args({ tipo: "seguimiento" }), sup).content);
    assert.ok(mine.sin_datos || mine.filas.every((row: any) => row.label === "lavsup"), "un supervisor sólo se ve a sí mismo");

    const compare = executeTool("crear_grafica", args({ tipo: "comparacion", dimension: "departamento", comparar_desde: addDays(desde, -4), comparar_hasta: addDays(desde, -1) }), lav);
    if (compare.visual) assert.ok((compare.visual as any).rows.every((row: any) => row.previous !== null));

    const line = executeTool("crear_grafica", args({ tipo: "tendencia", agrupar: "dia" }), lav);
    if (line.visual) assert.equal((line.visual as any).points.length, 4, "los días sin datos también aparecen");

    assert.match(executeTool("crear_grafica", args({ tipo: "ranking" }), lav).content, /Falta la dimensión/);
    assert.match(executeTool("crear_grafica", args({ tipo: "ranking", dimension: "cliente", cliente: "NoExiste" }), lav).content, /No encontré/);
    assert.match(executeTool("crear_grafica", JSON.stringify({ titulo: "Vacía", tipo: "ranking", dimension: "cliente", desde: "2001-01-01", hasta: "2001-01-31" }), lav).content, /sin_datos/);
    assert.equal(executeTool("crear_grafica", JSON.stringify({ titulo: "Vacía", tipo: "ranking", dimension: "cliente", desde: "2001-01-01", hasta: "2001-01-31" }), lav).visual, null);

    const periodos = executeTool("crear_tabla_comparativa", args({ modo: "periodos", comparar_desde: addDays(desde, -4), comparar_hasta: addDays(desde, -1) }), lav);
    assert.equal(periodos.visual?.kind, "table");
    assert.equal((periodos.visual as any).rows[0].indicador, "Incidencias generadas");
    assert.equal((periodos.visual as any).rows[0].ahora, String(incidentsInLav));
    const detalle = executeTool("crear_tabla_comparativa", args({ modo: "detalle", dimension: "responsable" }), lav);
    assert.ok(detalle.visual, "compara responsables lado a lado");
    assert.ok((detalle.visual as any).rows.every((row: any) => !["tinsup", "multisup"].includes(row.nombre) || row.tareas === "0"));

    // Comparar un cliente suma sus variantes del catálogo sin contar dos veces.
    const variant = db.run("INSERT INTO clients (name, created_at) VALUES ('Uniko', ?)", nowIso()).id;
    const [incident] = db.all<{ id: number }>("SELECT id FROM incidents WHERE area_id = ? LIMIT 1", ids.lav);
    db.run("INSERT OR IGNORE INTO incident_clients (incident_id, client_id) VALUES (?, ?)", incident!.id, ids.client);
    db.run("INSERT OR IGNORE INTO incident_clients (incident_id, client_id) VALUES (?, ?)", incident!.id, variant);
    const merged = executeTool("crear_tabla_comparativa", JSON.stringify({ titulo: "Clientes", modo: "detalle", dimension: "cliente", solo: ["Hotel Uniko"], desde: "2020-01-01" }), lav);
    assert.equal((merged.visual as any).rows.length, 1);
    assert.equal((merged.visual as any).rows[0].incidencias, "1", "una incidencia con dos variantes cuenta una vez");
    assert.match(executeTool("crear_tabla_comparativa", JSON.stringify({ titulo: "Clientes", modo: "detalle", dimension: "cliente", solo: ["NoExiste"] }), lav).content, /No encontré/);

    // Un mes que no termina se avisa para no leerlo como caída.
    const trend = executeTool("crear_grafica", JSON.stringify({ titulo: "Tendencia", tipo: "tendencia", agrupar: "mes", desde: `${localDate().slice(0, 7)}-01`, hasta: localDate() }), lav);
    const lastDay = new Date(Number(localDate().slice(0, 4)), Number(localDate().slice(5, 7)), 0).getDate();
    if (trend.visual && Number(localDate().slice(8)) < lastDay) assert.match((trend.visual as any).note, /parcial/);
});

test("periodos de comparación: un mes en curso se mide contra los mismos días", () => {
    assert.deepEqual(previousPeriod("2026-11-01", "2026-11-21"), { from: "2026-10-01", to: "2026-10-21" });
    assert.deepEqual(previousPeriod("2026-03-01", "2026-03-31"), { from: "2026-02-01", to: "2026-02-28" });
    assert.deepEqual(previousPeriod("2026-11-10", "2026-11-14"), { from: "2026-11-05", to: "2026-11-09" });
    assert.equal(rangeLabel("2026-10-01", "2026-10-31"), "octubre de 2026");
    assert.equal(rangeLabel("2026-11-01", "2026-11-21"), "1 al 21 nov");
});

test("siguiente pregunta: se basa en datos reales, no repite y 'sí' la ejecuta", async () => {
    const row = db.get<any>("SELECT id, name, username, role, title, is_super_admin FROM users WHERE id = ?", ids.lavAdmin);
    const scope = resolveScope({ ...row, isSuperAdmin: Boolean(row.is_super_admin) }, ids.lav!);
    const fake = { hook: "Hotel Uniko subió de 1 a 2.", question: "¿Te gustaría ver qué categorías lo explican?", query: "Compara por categoría Hotel Uniko contra el mes pasado", shouldSuggest: true };
    let next: any = fake;
    let fails = false;
    let lastUserMessage = "";
    let lastSystem = "";
    setAiProvider({
        name: "falso",
        model: "falso-1",
        supportsImages: false,
        incidents: { async generateIncident() { throw new Error("no aplica"); } },
        tasks: { async generateTasks() { return []; } },
        assistant: {
            async respond(request, onText) {
                lastSystem = request.system;
                lastUserMessage = (request.messages.at(-1) as { content: string }).content;
                onText("Hotel Uniko tiene 2, antes 1.");
                return { text: "Hotel Uniko tiene 2, antes 1.", toolCalls: [] };
            },
        },
        followUps: { async suggestFollowUp() { if (fails) throw new Error("caído"); return next; } },
        speech: null,
    });
    const ask = async (message: string, conversationId?: number) => {
        const events: any[] = [];
        await askAssistant(scope, { message, ...(conversationId ? { conversationId } : {}) }, (event) => events.push(event));
        return { events, id: conversationId ?? events.find((event) => event.type === "conversation").id, suggestion: events.find((event) => event.type === "suggestion")?.suggestion };
    };
    try {
        const first = await ask("¿Qué cliente tiene más incidencias?");
        assert.equal(first.suggestion.query, fake.query);
        assert.ok(first.events.findIndex((event) => event.type === "done") < first.events.findIndex((event) => event.type === "suggestion"), "la respuesta no espera a la sugerencia");
        assert.equal(getConversation(scope, first.id).messages.at(-1)!.suggestion!.question, fake.question, "se guarda con el mensaje");

        // Decir "sí" ejecuta exactamente lo sugerido.
        next = { ...fake, query: "Muestra los departamentos de Hotel Uniko", question: "¿Te gustaría ver sus departamentos?", hook: "" };
        await ask("sí", first.id);
        assert.equal(lastUserMessage, fake.query);
        assert.match(lastSystem, /ejecuta exactamente esto/);
        assert.equal(acceptedSuggestion("¿sí hay más?", fake as any), null, "una pregunta nueva no cuenta como aceptar");
        assert.equal(acceptedSuggestion("Va, dale", fake as any), fake.query);
        assert.equal(acceptedSuggestion("sí", null), null);

        // Una cifra que no salió de los datos descarta la sugerencia.
        next = { ...fake, hook: "Hotel Uniko subió 847 incidencias.", query: "Algo totalmente distinto de lavado" };
        assert.equal((await ask("otra pregunta sobre clientes")).suggestion, undefined);
        // No repite lo ya preguntado.
        next = { ...fake, hook: "", question: "¿Te gustaría ver qué cliente tiene más incidencias?", query: "¿Qué cliente tiene más incidencias?" };
        assert.equal((await ask("¿Qué cliente tiene más incidencias?")).suggestion, undefined);
        // Nada sobre "Sin categoría", y si se equivoca tiene un segundo intento.
        let attempts = 0;
        const fixed = { shouldSuggest: true, hook: "", question: "¿Te gustaría ver las tareas por cliente?", query: "Agrupa por cliente las tareas pendientes del área" };
        const provider = getAiProvider()!;
        const original = provider.followUps.suggestFollowUp;
        (provider.followUps as any).suggestFollowUp = async (input: any) => {
            attempts++;
            return input.rejected ? fixed : { ...fixed, question: "¿Te gustaría ver qué clientes concentran Sin categoría?" };
        };
        assert.equal((await ask("ranking de categorías del área")).suggestion.query, fixed.query);
        assert.equal(attempts, 2);
        (provider.followUps as any).suggestFollowUp = async () => ({ ...fixed, query: "Muestra todo otra vez", question: "¿Te gustaría ver mis tareas por cliente?" });
        assert.equal((await ask("algo distinto de lavado y planchado")).suggestion, undefined, "se le habla de tú");

        // A un administrador no se le habla de "tus" tareas: son de otra persona.
        (provider.followUps as any).suggestFollowUp = async () => ({ ...fixed, query: "Tareas viejas de Laura en lavado", question: "¿Te gustaría ver tus tareas más viejas de Laura?" });
        assert.equal((await ask("quién tiene más atrasos en planchado")).suggestion, undefined);
        // Un dato suelto que no habla de lo que se ofrece no se muestra.
        (provider.followUps as any).suggestFollowUp = async () => ({ shouldSuggest: true, hook: "Empaque subió de 1 a 2.", question: "¿Te gustaría ver los clientes de Prenda manchada?", query: "Clientes con Prenda manchada este trimestre" });
        assert.equal((await ask("qué pasó con las manchas")).suggestion.hook, "");
        (provider.followUps as any).suggestFollowUp = original;

        // No propone acciones.
        next = { ...fake, hook: "", question: "¿Te gustaría ver a quién reasignar?", query: "Reasigna las tareas de Laura a otra persona" };
        assert.equal((await ask("revisa atrasos")).suggestion, undefined);
        next = { shouldSuggest: false, hook: "", question: "", query: "" };
        assert.equal((await ask("gracias")).suggestion, undefined);

        // Si la sugerencia falla, la respuesta sigue completa.
        fails = true;
        const failed = await ask("una consulta cualquiera");
        assert.ok(failed.events.some((event) => event.type === "done"));
        assert.equal(failed.suggestion, undefined);
    } finally {
        setAiProvider(null);
    }

    const supervisor = db.get<any>("SELECT id, name, username, role, title, is_super_admin FROM users WHERE id = ?", ids.lavSup);
    const signals = buildSignals(resolveScope({ ...supervisor, isSuperAdmin: false }, ids.lav!), localDate()).join(" ");
    assert.ok(!signals.includes("lavsup2"), "un supervisor no recibe señales de otras personas");
});

test("actualizar desde GitHub: sólo el súper admin, y sólo si el actualizador del servidor responde", async () => {
    const folder = path.join(process.env.DATA_DIR!, "actualizacion");
    assert.equal((await lavAdmin("GET", "/system")).status, 403);
    assert.equal((await lavSup("POST", "/system/update")).status, 403);

    // Sin actualizador instalado no se puede pedir nada.
    assert.equal((await superAdmin("GET", "/system")).body.connected, false);
    const offline = await superAdmin("POST", "/system/update");
    assert.equal(offline.status, 409);
    assert.match(offline.body.error, /actualizar.sh --instalar/);

    // Con latido reciente, la solicitud queda para el servidor.
    fs.mkdirSync(folder, { recursive: true });
    const state = { latido: new Date().toISOString(), version: { commit: "abc1234", mensaje: "versión instalada" }, pendientes: [{ commit: "def5678", mensaje: "cambio" }], pendientesTotal: 1 };
    fs.writeFileSync(path.join(folder, "estado.json"), JSON.stringify(state));
    const status = (await superAdmin("GET", "/system")).body;
    assert.equal(status.connected, true);
    assert.equal(status.pendingTotal, 1);
    assert.equal((await superAdmin("POST", "/system/update")).status, 202);
    const request = JSON.parse(fs.readFileSync(path.join(folder, "solicitud.json"), "utf8"));
    assert.equal(request.accion, "aplicar");
    assert.equal(request.por, "super");
    assert.equal((await superAdmin("POST", "/system/update")).status, 409, "no se pide dos veces");
    assert.equal((await superAdmin("POST", "/system/check")).status, 409, "ya hay una actualización pedida");

    // Mientras corre no se pide otra; si quedó colgada hace mucho, ya no bloquea.
    fs.rmSync(path.join(folder, "solicitud.json"));
    fs.writeFileSync(path.join(folder, "estado.json"), JSON.stringify({ ...state, actualizacion: { estado: "en_curso", inicio: new Date().toISOString() } }));
    assert.equal((await superAdmin("POST", "/system/update")).status, 409);
    fs.writeFileSync(path.join(folder, "estado.json"), JSON.stringify({ ...state, actualizacion: { estado: "en_curso", inicio: new Date(Date.now() - 3_600_000).toISOString() } }));
    assert.equal((await superAdmin("POST", "/system/check")).status, 202);
    assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "solicitud.json"), "utf8")).accion, "revisar");
    fs.rmSync(folder, { recursive: true });
});

test("avisa a los súper admins cuando hay cambios nuevos en GitHub y cuando termina una actualización", async () => {
    const { checkUpdateNews } = await import("../src/updates.ts");
    const folder = path.join(process.env.DATA_DIR!, "actualizacion");
    fs.mkdirSync(folder, { recursive: true });
    const write = (state: object) => fs.writeFileSync(path.join(folder, "estado.json"), JSON.stringify(state));
    const updates = async (session: typeof superAdmin) => (await session("GET", "/notifications")).body.items.filter((n: any) => n.kind.startsWith("update-"));

    write({ pendientesTotal: 2, pendientes: [{ commit: "bbb2222", mensaje: "Corrige indicadores" }, { commit: "aaa1111", mensaje: "Mejora la bandeja" }] });
    checkUpdateNews();
    checkUpdateNews();
    let mine = await updates(superAdmin);
    assert.equal(mine.length, 1, "una sola vez por versión, aunque se revise cada minuto");
    assert.equal(mine[0].title, "Hay 2 cambios nuevos para instalar");
    assert.match(mine[0].body, /Corrige indicadores/);
    assert.equal(mine[0].link, "/config/sistema");
    assert.equal((await updates(lavAdmin)).length, 0, "sólo los súper admins");

    // Un cambio más en GitHub: otro aviso. Al instalarse, el resultado.
    write({ pendientesTotal: 3, pendientes: [{ commit: "ccc3333", mensaje: "Otro cambio" }] });
    checkUpdateNews();
    write({ pendientesTotal: 0, pendientes: [], actualizacion: { estado: "listo", detalle: "Actualizada de aaa1111 a ccc3333.", fin: "2026-12-03T18:00:00Z" } });
    checkUpdateNews();
    checkUpdateNews();
    mine = await updates(superAdmin);
    assert.equal(mine.length, 3);
    assert.ok(mine.some((n: any) => n.title === "La Bitácora se actualizó"));

    // "Ya estaba al día" no avisa.
    write({ pendientesTotal: 0, actualizacion: { estado: "listo", detalle: "Ya estaba al día.", fin: "2026-12-03T19:00:00Z" } });
    checkUpdateNews();
    assert.equal((await updates(superAdmin)).length, 3);
    fs.rmSync(folder, { recursive: true });
});

test("sin conexión: cada registro se aplica una sola vez y si la tarea cambió queda como conflicto", async () => {
    const created = await lavAdmin("POST", "/incidents", {
        description: "Sábana manchada",
        reportedAt: nowIso(),
        tasks: ["Capacitar a empaque", "Revisar planchado", "Revisar doblado"].map((topic) => ({ actionTypeId: ids.actLav, topic, assigneeId: ids.lavSup, dueDate: null })),
    });
    assert.equal(created.status, 201);
    const incidentId = created.body.id;
    const mine = (await lavSup("GET", "/tasks")).body.filter((t: any) => t.incidentId === incidentId);
    const task = (topic: string) => mine.find((t: any) => t.topic === topic).id;
    const [first, reassigned, third] = [task("Capacitar a empaque"), task("Revisar planchado"), task("Revisar doblado")];
    const recordedAt = new Date(Date.now() - 3_600_000).toISOString();
    const op = (id: string, kind: string, taskId: number, payload: object, extra: object = {}) =>
        ({ id, userId: ids.lavSup, areaId: ids.lav, kind, taskId, incidentId, recordedAt, offline: true, payload, ...extra });
    const sync = async (...ops: object[]) => {
        const response = await lavSup("POST", "/sync", { ops });
        assert.equal(response.status, 200);
        return response.body.results as { id: string; status: string; message?: string }[];
    };
    const events = () => db.all<{ detail: string }>("SELECT detail FROM events WHERE incident_id = ? ORDER BY id", incidentId).map((e) => e.detail);
    const conflicts = async (session: typeof lavSup) => (await session("GET", "/notifications")).body.items.filter((n: any) => n.kind === "sync-conflict");

    // Se aplica, y si la respuesta se perdió y el teléfono lo reenvía, no se duplica.
    const complete = op("op-aaaa-0001", "complete", first, { subjectNames: ["Yanet"], doneDate: addDays(localDate(), 1), notes: "" });
    assert.deepEqual((await sync(complete))[0], { id: "op-aaaa-0001", status: "applied" });
    assert.equal((await sync(complete))[0]!.status, "applied");
    const done = db.get<{ status: string; done_date: string }>("SELECT status, done_date FROM tasks WHERE id = ?", first)!;
    assert.equal(done.status, "realizada");
    assert.equal(done.done_date, localDate(), "un reloj adelantado no hace que se pierda: la fecha se ajusta a hoy");
    const applied = events().filter((e) => e.startsWith("Registró el seguimiento"));
    assert.equal(applied.length, 1, "una sola vez aunque llegue dos veces");
    assert.match(applied[0]!, /capturado sin conexión el /);

    // Mientras no había red el admin la reasignó: no se aplica, pero no se pierde.
    assert.equal((await lavAdmin("PATCH", `/tasks/${reassigned}`, { actionTypeId: ids.actLav, topic: "Revisar planchado", assigneeId: ids.lavSup2, dueDate: null })).status, 200);
    const late = op("op-aaaa-0002", "complete", reassigned, { subjectNames: ["Rosa", "Equipo de planchado"], doneDate: localDate(), notes: "Se platicó con ellas" });
    const [conflict] = await sync(late);
    assert.equal(conflict!.status, "conflict");
    assert.equal(conflict!.message, "Esta tarea está asignada a otra persona");
    assert.equal(db.get<{ status: string }>("SELECT status FROM tasks WHERE id = ?", reassigned)!.status, "pendiente", "no se cambia lo que decidió el admin");
    assert.equal(db.get<{ total: number }>("SELECT COUNT(*) AS total FROM task_subjects WHERE task_id = ?", reassigned)!.total, 0, "la acción se deshizo completa");
    const history = events().find((e) => e.includes("que no se aplicó"));
    assert.ok(history, "queda en el historial");
    assert.match(history!, /Rosa, Equipo de planchado/);
    assert.match(history!, /Se platicó con ellas/);
    assert.equal((await conflicts(lavAdmin)).length, 1, "se avisa al admin");
    assert.equal((await conflicts(lavSup)).length, 1, "y al supervisor");
    assert.equal((await sync(late))[0]!.status, "conflict", "al reenviarlo contesta lo mismo");
    assert.equal((await conflicts(lavAdmin)).length, 1, "sin avisar dos veces");

    // Una apelación capturada sin red sobre una tarea que ya se cerró también queda registrada.
    assert.equal((await sync(op("op-aaaa-0003", "appeal", first, { reason: "No es de mi turno" })))[0]!.status, "conflict");

    // Con red, un error se contesta como siempre para que la persona lo corrija, y no se guarda.
    const online = await sync(op("op-aaaa-0004", "appeal", first, { reason: "No es de mi turno" }, { offline: false }));
    assert.deepEqual(online[0], { id: "op-aaaa-0004", status: "invalid", message: "Esta tarea ya está realizada" });
    assert.equal(db.get("SELECT 1 FROM sync_ops WHERE id = 'op-aaaa-0004'"), undefined);

    // Lo de otra cuenta espera a que esa persona entre; lo mal formado no se aplica.
    const results = await sync(
        { ...op("op-aaaa-0005", "correct", third, { field: "topic", reason: "Es de doblado" }), userId: ids.lavSup2 },
        op("op-aaaa-0006", "correct", third, { field: "color", reason: "x" }),
        op("op-aaaa-0007", "correct", third, { field: "topic", reason: "Dice planchado, es doblado" }),
    );
    assert.deepEqual(results.map((r) => r.status), ["other-user", "invalid", "applied"]);
    assert.equal(db.get<{ status: string }>("SELECT status FROM tasks WHERE id = ?", third)!.status, "en_revision");
    assert.equal((await lavSup("POST", "/sync", { ops: [] })).status, 400);
    assert.equal((await tinSup("POST", "/sync", { ops: [complete] })).body.results[0].status, "other-user");
});

test("versiones: el aviso dice el número y sus novedades, y cualquiera ve la versión instalada", async () => {
    const { checkUpdateNews } = await import("../src/updates.ts");
    const folder = path.join(process.env.DATA_DIR!, "actualizacion");
    fs.mkdirSync(folder, { recursive: true });
    const write = (state: object) => fs.writeFileSync(path.join(folder, "estado.json"), JSON.stringify(state));
    const notes = "- **Modo sin conexión**\n    - Detalle técnico\n- **Corrige la hoja del teléfono**";
    const versiones = [
        { nombre: "v1.2.0", fecha: "2026-12-06T10:00:00Z", notas: notes, instalada: false },
        { nombre: "v1.1.0", fecha: "2026-12-01T10:00:00Z", notas: "- **Visor de fotos**", instalada: true },
    ];
    write({ version: { commit: "aaa1111", mensaje: "x", nombre: "v1.1.0", adicionales: 0 }, versiones, pendientesTotal: 1, pendientes: [{ commit: "ddd4444", mensaje: "Modo sin conexión" }] });
    checkUpdateNews();
    const available = (await superAdmin("GET", "/notifications")).body.items.find((n: any) => n.title === "Versión v1.2.0 disponible");
    assert.ok(available, "el aviso lleva el número de versión");
    assert.equal(available.body, "• Modo sin conexión\n• Corrige la hoja del teléfono", "sólo los títulos, sin el detalle técnico");

    const system = (await superAdmin("GET", "/system")).body;
    assert.deepEqual(system.releases.map((r: any) => [r.name, r.installed]), [["v1.2.0", false], ["v1.1.0", true]]);
    assert.equal((await lavSup("GET", "/system")).status, 403);
    assert.deepEqual((await lavSup("GET", "/release")).body, { name: "v1.1.0", extra: 0, commit: "aaa1111", date: "2026-12-01T10:00:00Z", notes: "- **Visor de fotos**" });

    // Se instaló: el aviso dice a qué versión y qué trae.
    versiones[0]!.instalada = true;
    write({ version: { commit: "ddd4444", mensaje: "x", nombre: "v1.2.0", adicionales: 0 }, versiones, pendientesTotal: 0, pendientes: [],
        actualizacion: { estado: "listo", detalle: "Actualizada de la versión v1.1.0 a la v1.2.0.", fin: "2026-12-06T11:00:00Z" } });
    checkUpdateNews();
    const done = (await superAdmin("GET", "/notifications")).body.items.find((n: any) => n.title === "La Bitácora se actualizó a la versión v1.2.0");
    assert.ok(done);
    assert.match(done.body, /Novedades:\n• Modo sin conexión/);
    fs.rmSync(folder, { recursive: true });
});
