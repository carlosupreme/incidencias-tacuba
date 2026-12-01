/**
 * Reportes de ejemplo para la demostración. Los textos salen de la bitácora
 * real y las fotos del video del chat, para que se parezca a un día normal.
 */
export interface DemoMessage {
    photo?: string;
    text?: string;
    /** Segundos después del primer mensaje del reporte. */
    after?: number;
}

export interface DemoReport {
    /** Fragmento del nombre del grupo. */
    chat: string;
    phone: string;
    name: string;
    messages: DemoMessage[];
}

const JOSE = { phone: "5219511110001", name: "José Alberto Ruta" };
const PAULINA = { phone: "5219511110002", name: "Paulina 🌸" };
const LAURA = { phone: "5219511110003", name: "Laura Aguilera ✿(*‿*)" };
const MIGUEL = { phone: "5219511110004", name: "Miguel Angel Chófer" };
const HECTOR = { phone: "5219511110005", name: "Héctor" };
const SOL = { phone: "5219511110006", name: "Sra Soledad" };

export const SAMPLES = {
    tapetes: { chat: "Incidencias", ...JOSE, messages: [{ photo: "tapetes1" }, { photo: "tapetes2", after: 3 }, { text: "Nuevamente así llegan los tapetes de Marques del Valle", after: 35 }] },
    toalla: { chat: "Condiciones", ...PAULINA, messages: [{ photo: "toalla", text: "Toalla de baño de andaina de tratamiento especial muy manchada y con desgaste" }, { photo: "sabana", text: "Y deshilada\nAtte Paulina", after: 50 }] },
    carros: { chat: "Retro", ...LAURA, messages: [{ photo: "carro", text: "Así deja tintorería los carros y no tenemos para descargar máquinas" }, { text: "Y luego se molestan si uno mueve sus prendas", after: 60 }] },
    tapetesOtroGrupo: { chat: "Retro", ...JOSE, messages: [{ photo: "tapetes1", text: "Así llegan los tapetes de marques del valle nuevamente" }] },
    enterado: { chat: "Retro", ...SOL, messages: [{ text: "Enterado, gracias" }] },
    uniko: { chat: "Incidencias", ...HECTOR, messages: [{ photo: "etiqueta" }, { photo: "bolsa", after: 4 }, { text: "𝗣𝗮𝗾𝘂𝗲𝘁𝗲 𝗱𝗲 𝘂𝗻𝗶𝗸𝗼 𝗺𝗮𝗹 𝗲𝗺𝗽𝗮𝗰𝗮𝗱𝗼, 𝗳𝗮𝗹𝘁𝗮𝗻 𝟮 𝗳𝘂𝗻𝗱𝗮𝘀 𝗱𝗲 𝗮𝗹𝗺𝗼𝗵𝗮𝗱𝗮", after: 40 }] },
    rotas: { chat: "Incidencias", ...MIGUEL, messages: [{ photo: "rota1" }, { photo: "rota2", after: 2 }, { photo: "rota3", after: 4 }, { text: "Prendas rotas de Hotel Happy, el hotel pregunta por qué motivo se las mandan de esa manera", after: 45 }] },
    facial: { chat: "Condiciones", ...PAULINA, messages: [{ photo: "facial1" }, { photo: "facial2", text: "Facial de abu llega muy sucia y con un hoyo\nAtte Paulina", after: 5 }] },
    garrafas: { chat: "Retro", ...SOL, messages: [{ photo: "garrafas", text: "Turno nocturno comentó que este producto lo dejaron así el turno diurno" }] },
    botes: { chat: "Retro", ...LAURA, messages: [{ photo: "botes", text: "De quién serán todos estos botes, recuerden llevarse su basura compañeros" }] },
    almohada: { chat: "Incidencias", ...MIGUEL, messages: [{ photo: "almohada", text: "Almohada de Hotel Corazón llega manchada, el cliente la rechazó" }] },
} satisfies Record<string, DemoReport>;

/** Lo que "llega" cada vez que se pulsa "Simular reporte", en este orden y en ciclo. */
export const LIVE: DemoReport[] = [SAMPLES.almohada, SAMPLES.botes, SAMPLES.facial, SAMPLES.rotas, SAMPLES.garrafas, SAMPLES.enterado, SAMPLES.uniko];
