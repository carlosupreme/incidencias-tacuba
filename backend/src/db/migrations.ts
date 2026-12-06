import type { DatabaseSync } from "node:sqlite";
import { backfillSubjects } from "../subjects.ts";

/**
 * Migraciones, en orden. Cada entrada se aplica una sola vez (PRAGMA user_version).
 * Nunca se edita una ya publicada: se agrega otra al final.
 */
export const MIGRATIONS: (string | ((raw: DatabaseSync) => void))[] = [
    `
    CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'supervisor')),
        title TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
    );

    CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
    );

    -- Grupos de WhatsApp. jid es nulo en los que vienen del Excel y aún no se
    -- enlazan con un grupo real.
    CREATE TABLE chats (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        jid TEXT UNIQUE,
        monitored INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
    );

    CREATE TABLE clients (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
    );
    CREATE TABLE departments (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
    );
    CREATE TABLE categories (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
    );
    CREATE TABLE action_types (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
    );

    CREATE TABLE incidents (
        id INTEGER PRIMARY KEY,
        folio INTEGER NOT NULL UNIQUE,
        description TEXT NOT NULL,
        reported_at TEXT NOT NULL,
        correct_chat INTEGER,
        reporter TEXT NOT NULL DEFAULT 'N/A',
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        priority TEXT NOT NULL DEFAULT 'media' CHECK (priority IN ('alta', 'media', 'baja')),
        status TEXT NOT NULL DEFAULT 'abierta' CHECK (status IN ('abierta', 'atendida', 'cancelada')),
        source TEXT NOT NULL DEFAULT 'whatsapp' CHECK (source IN ('whatsapp', 'manual', 'excel')),
        position TEXT NOT NULL DEFAULT '',
        person TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        -- Texto sin acentos ni letras decorativas, sólo para buscar.
        search TEXT NOT NULL DEFAULT '',
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX incidents_reported_at ON incidents(reported_at);
    CREATE INDEX incidents_status ON incidents(status);

    CREATE TABLE incident_chats (
        incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
        chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        PRIMARY KEY (incident_id, chat_id)
    );
    CREATE TABLE incident_clients (
        incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
        client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        PRIMARY KEY (incident_id, client_id)
    );
    CREATE TABLE incident_departments (
        incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
        department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
        PRIMARY KEY (incident_id, department_id)
    );

    -- Un "reporte" es lo que una persona mandó de corrido a un grupo: sus fotos
    -- y su texto juntos. Es lo que el admin aprueba o rechaza.
    CREATE TABLE reports (
        id INTEGER PRIMARY KEY,
        chat_id INTEGER NOT NULL REFERENCES chats(id),
        sender_jid TEXT NOT NULL,
        sender_name TEXT NOT NULL DEFAULT '',
        sender_phone TEXT,
        first_at TEXT NOT NULL,
        last_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'merged')),
        incident_id INTEGER REFERENCES incidents(id) ON DELETE SET NULL,
        reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        reviewed_at TEXT,
        reject_reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
    );
    CREATE INDEX reports_status ON reports(status, first_at);
    CREATE INDEX reports_grouping ON reports(chat_id, sender_jid, status, last_at);
    CREATE INDEX reports_incident ON reports(incident_id);

    CREATE TABLE messages (
        id INTEGER PRIMARY KEY,
        wa_id TEXT NOT NULL UNIQUE,
        report_id INTEGER NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('text', 'image', 'video', 'audio', 'document')),
        text TEXT NOT NULL DEFAULT '',
        sent_at TEXT NOT NULL,
        quoted_wa_id TEXT,
        media_path TEXT,
        media_mime TEXT,
        media_name TEXT,
        media_size INTEGER,
        media_sha256 TEXT
    );
    CREATE INDEX messages_report ON messages(report_id, sent_at);
    CREATE INDEX messages_sha ON messages(media_sha256);

    CREATE TABLE tasks (
        id INTEGER PRIMARY KEY,
        incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
        action_type_id INTEGER NOT NULL REFERENCES action_types(id),
        topic TEXT NOT NULL,
        assignee_id INTEGER NOT NULL REFERENCES users(id),
        due_date TEXT,
        status TEXT NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'realizada')),
        subjects TEXT NOT NULL DEFAULT '',
        done_date TEXT,
        notes TEXT NOT NULL DEFAULT '',
        completed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        completed_at TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
    );
    CREATE INDEX tasks_assignee ON tasks(assignee_id, status);
    CREATE INDEX tasks_incident ON tasks(incident_id);

    -- Historial: quién hizo qué. La bitácora en Excel se podía alterar sin rastro.
    CREATE TABLE events (
        id INTEGER PRIMARY KEY,
        incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL
    );
    CREATE INDEX events_incident ON events(incident_id);

    CREATE TABLE notifications (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        link TEXT NOT NULL DEFAULT '',
        dedupe_key TEXT,
        read_at TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (user_id, dedupe_key)
    );
    CREATE INDEX notifications_user ON notifications(user_id, read_at, created_at);

    CREATE TABLE push_subscriptions (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at TEXT NOT NULL
    );

    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `,
    // 2. Áreas (tenants), apelaciones y correcciones, borradores de IA y asistente.
    `
    CREATE TABLE areas (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        code TEXT NOT NULL UNIQUE COLLATE NOCASE,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
    );
    INSERT INTO areas (id, name, code, created_at) VALUES (1, 'Lavandería', 'LAV', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

    -- Todo usuario pertenece a una o varias áreas. "Súper admin" es un permiso
    -- aparte (administrar la app), no un pase para ver áreas que no tiene.
    ALTER TABLE users ADD COLUMN is_super_admin INTEGER NOT NULL DEFAULT 0;
    UPDATE users SET is_super_admin = 1 WHERE role = 'admin';
    CREATE TABLE user_areas (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        area_id INTEGER NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
        PRIMARY KEY (user_id, area_id)
    );
    CREATE INDEX user_areas_area ON user_areas(area_id);
    INSERT INTO user_areas (user_id, area_id) SELECT id, 1 FROM users;

    CREATE TABLE area_settings (
        area_id INTEGER NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (area_id, key)
    );
    INSERT INTO area_settings (area_id, key, value)
        SELECT 1, key, value FROM settings WHERE key IN ('groupingMinutes', 'taskDueDays', 'duplicateHours');
    DELETE FROM settings WHERE key IN ('groupingMinutes', 'taskDueDays', 'duplicateHours');

    -- Catálogos por área: el mismo nombre puede existir en dos áreas.
    CREATE TABLE departments_new (
        id INTEGER PRIMARY KEY, area_id INTEGER NOT NULL REFERENCES areas(id),
        name TEXT NOT NULL COLLATE NOCASE, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
        UNIQUE (area_id, name)
    );
    INSERT INTO departments_new SELECT id, 1, name, active, created_at FROM departments;
    DROP TABLE departments;
    ALTER TABLE departments_new RENAME TO departments;

    CREATE TABLE categories_new (
        id INTEGER PRIMARY KEY, area_id INTEGER NOT NULL REFERENCES areas(id),
        name TEXT NOT NULL COLLATE NOCASE, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
        UNIQUE (area_id, name)
    );
    INSERT INTO categories_new SELECT id, 1, name, active, created_at FROM categories;
    DROP TABLE categories;
    ALTER TABLE categories_new RENAME TO categories;

    CREATE TABLE action_types_new (
        id INTEGER PRIMARY KEY, area_id INTEGER NOT NULL REFERENCES areas(id),
        name TEXT NOT NULL COLLATE NOCASE, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
        UNIQUE (area_id, name)
    );
    INSERT INTO action_types_new SELECT id, 1, name, active, created_at FROM action_types;
    DROP TABLE action_types;
    ALTER TABLE action_types_new RENAME TO action_types;

    -- Un grupo sin área no alimenta ninguna bandeja.
    ALTER TABLE chats ADD COLUMN area_id INTEGER REFERENCES areas(id);
    UPDATE chats SET area_id = 1;
    CREATE INDEX chats_area ON chats(area_id);

    CREATE TABLE incidents_new (
        id INTEGER PRIMARY KEY,
        area_id INTEGER NOT NULL REFERENCES areas(id),
        folio INTEGER NOT NULL,
        description TEXT NOT NULL,
        reported_at TEXT NOT NULL,
        correct_chat INTEGER,
        reporter TEXT NOT NULL DEFAULT 'N/A',
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        priority TEXT NOT NULL DEFAULT 'media' CHECK (priority IN ('alta', 'media', 'baja')),
        status TEXT NOT NULL DEFAULT 'abierta' CHECK (status IN ('abierta', 'atendida', 'cancelada')),
        source TEXT NOT NULL DEFAULT 'whatsapp' CHECK (source IN ('whatsapp', 'manual', 'excel')),
        position TEXT NOT NULL DEFAULT '',
        person TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        search TEXT NOT NULL DEFAULT '',
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (area_id, folio)
    );
    INSERT INTO incidents_new
        SELECT id, 1, folio, description, reported_at, correct_chat, reporter, category_id, priority, status, source,
               position, person, notes, search, created_by, created_at, updated_at
        FROM incidents;
    DROP TABLE incidents;
    ALTER TABLE incidents_new RENAME TO incidents;
    CREATE INDEX incidents_reported_at ON incidents(area_id, reported_at);
    CREATE INDEX incidents_status ON incidents(area_id, status);

    CREATE TABLE reports_new (
        id INTEGER PRIMARY KEY,
        area_id INTEGER NOT NULL REFERENCES areas(id),
        chat_id INTEGER NOT NULL REFERENCES chats(id),
        sender_jid TEXT NOT NULL,
        sender_name TEXT NOT NULL DEFAULT '',
        sender_phone TEXT,
        first_at TEXT NOT NULL,
        last_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'merged')),
        incident_id INTEGER REFERENCES incidents(id) ON DELETE SET NULL,
        reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        reviewed_at TEXT,
        reject_reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
    );
    INSERT INTO reports_new
        SELECT id, 1, chat_id, sender_jid, sender_name, sender_phone, first_at, last_at, status, incident_id,
               reviewed_by, reviewed_at, reject_reason, created_at
        FROM reports;
    DROP TABLE reports;
    ALTER TABLE reports_new RENAME TO reports;
    CREATE INDEX reports_status ON reports(area_id, status, first_at);
    CREATE INDEX reports_grouping ON reports(chat_id, sender_jid, status, last_at);
    CREATE INDEX reports_incident ON reports(incident_id);

    -- Al juntar reportes conviven mensajes de varias personas: cada mensaje recuerda quién lo mandó.
    ALTER TABLE messages ADD COLUMN sender_jid TEXT NOT NULL DEFAULT '';
    ALTER TABLE messages ADD COLUMN sender_name TEXT NOT NULL DEFAULT '';
    UPDATE messages SET
        sender_jid = (SELECT r.sender_jid FROM reports r WHERE r.id = messages.report_id),
        sender_name = (SELECT r.sender_name FROM reports r WHERE r.id = messages.report_id);

    CREATE TABLE tasks_new (
        id INTEGER PRIMARY KEY,
        area_id INTEGER NOT NULL REFERENCES areas(id),
        incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
        action_type_id INTEGER NOT NULL REFERENCES action_types(id),
        topic TEXT NOT NULL,
        assignee_id INTEGER NOT NULL REFERENCES users(id),
        due_date TEXT,
        status TEXT NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'en_revision', 'realizada')),
        subjects TEXT NOT NULL DEFAULT '',
        done_date TEXT,
        notes TEXT NOT NULL DEFAULT '',
        completed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        completed_at TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
    );
    INSERT INTO tasks_new
        SELECT id, 1, incident_id, action_type_id, topic, assignee_id, due_date, status, subjects, done_date, notes,
               completed_by, completed_at, created_by, created_at
        FROM tasks;
    DROP TABLE tasks;
    ALTER TABLE tasks_new RENAME TO tasks;
    CREATE INDEX tasks_assignee ON tasks(area_id, assignee_id, status);
    CREATE INDEX tasks_incident ON tasks(incident_id);

    -- Apelar ("no es de mi supervisión") y corregir ("este campo está mal").
    CREATE TABLE task_requests (
        id INTEGER PRIMARY KEY,
        area_id INTEGER NOT NULL REFERENCES areas(id),
        task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('appeal', 'correction')),
        field TEXT CHECK (field IN ('action_type', 'topic', 'assignee', 'due_date')),
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
        requested_by INTEGER NOT NULL REFERENCES users(id),
        resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        resolution_note TEXT NOT NULL DEFAULT '',
        resolved_at TEXT,
        created_at TEXT NOT NULL
    );
    CREATE INDEX task_requests_area ON task_requests(area_id, status, created_at);
    CREATE INDEX task_requests_task ON task_requests(task_id);
    -- Una tarea sólo puede tener una solicitud abierta a la vez.
    CREATE UNIQUE INDEX task_requests_open ON task_requests(task_id) WHERE status = 'pending';

    -- Lo que la IA propone para un reporte de la bandeja.
    CREATE TABLE report_drafts (
        report_id INTEGER PRIMARY KEY REFERENCES reports(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'ready', 'failed')),
        fingerprint TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        data TEXT,
        error TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
    );

    CREATE TABLE ai_conversations (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        -- Nulo: conversación en "Todas las áreas".
        area_id INTEGER REFERENCES areas(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX ai_conversations_user ON ai_conversations(user_id, updated_at);
    CREATE TABLE ai_messages (
        id INTEGER PRIMARY KEY,
        conversation_id INTEGER NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        tools TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
    );
    CREATE INDEX ai_messages_conversation ON ai_messages(conversation_id, id);
    `,
    // 3. Las gráficas y tablas del asistente se guardan con su mensaje.
    `
    ALTER TABLE ai_messages ADD COLUMN visuals TEXT NOT NULL DEFAULT '[]';
    `,
    // 4. La siguiente pregunta que el asistente sugiere al terminar de responder.
    `
    ALTER TABLE ai_messages ADD COLUMN suggestion TEXT;
    `,
    // 5. Personas atendidas: a quién se capacitó o retroalimentó, para saber quién recibe más seguimiento.
    `
    CREATE TABLE action_subjects (
        id INTEGER PRIMARY KEY,
        area_id INTEGER NOT NULL REFERENCES areas(id),
        name TEXT NOT NULL,
        name_key TEXT NOT NULL,
        -- 0: no se sugiere ni cuenta en indicadores (p. ej. no es una persona).
        active INTEGER NOT NULL DEFAULT 1,
        -- Si se unió con otra (dos formas de escribir el mismo nombre), cuál quedó.
        merged_into INTEGER REFERENCES action_subjects(id),
        created_at TEXT NOT NULL,
        UNIQUE (area_id, name_key)
    );
    CREATE TABLE task_subjects (
        task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        subject_id INTEGER NOT NULL REFERENCES action_subjects(id),
        PRIMARY KEY (task_id, subject_id)
    );
    CREATE INDEX task_subjects_subject ON task_subjects(subject_id);
    `,
    // 6. Los nombres que se reconocen en lo ya capturado como texto libre.
    backfillSubjects,
    // 7. Lo que el supervisor capturó sin conexión y llegó después. El id lo genera
    //    el teléfono: si la respuesta se pierde y lo reenvía, no se aplica dos veces.
    //    Los conflictos (la tarea cambió mientras no había red) también se quedan aquí.
    `
    CREATE TABLE sync_ops (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id),
        area_id INTEGER NOT NULL REFERENCES areas(id),
        kind TEXT NOT NULL CHECK (kind IN ('complete', 'appeal', 'correct')),
        task_id INTEGER NOT NULL,
        incident_id INTEGER,
        payload TEXT NOT NULL,
        recorded_at TEXT,
        received_at TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('applied', 'conflict')),
        message TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX sync_ops_received ON sync_ops(status, received_at);
    `,
];
