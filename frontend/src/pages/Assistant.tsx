import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LazyMotion, animateValue, useReducedMotion, type AnimationPlaybackControls } from "motion/react";
import * as m from "motion/react-m";
import { Fragment, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import Markdown from "react-markdown";
import { Link } from "react-router";
import remarkGfm from "remark-gfm";
import { api, streamEvents } from "../api.ts";
import { VisualCard } from "../components/ChatVisuals.tsx";
import { EASE_OUT, loadMotionFeatures, useEnter } from "../components/chatMotion.ts";
import { DictationBar, useDictation } from "../components/Dictation.tsx";
import { Confirm, Icon, Modal, dismiss, toast, toastError } from "../components/ui.tsx";
import { fmtWhen } from "../format.ts";
import { useAction, useArea, useCatalogs, useUser } from "../hooks.ts";
import type { ChatMessage, Conversation, FollowUp, Visual } from "../types.ts";

type ServerEvent =
    | { type: "conversation"; id: number; title: string }
    | { type: "tool"; label: string }
    | { type: "delta"; text: string }
    | { type: "visual"; visual: Visual }
    | { type: "done"; messageId: number }
    | { type: "suggestion"; messageId: number; suggestion: FollowUp }
    | { type: "error"; message: string };

interface LocalMessage {
    key: string;
    role: "user" | "assistant";
    content: string;
    /** Qué está consultando mientras responde. */
    working?: string;
    failed?: boolean;
    visuals?: Visual[];
    suggestion?: FollowUp | null;
    /** La respuesta ya llegó y se está pensando qué ofrecer después. */
    suggesting?: boolean;
}

const ADMIN_STARTERS = [
    "Grafica los clientes con más incidencias este mes",
    "Compara este mes contra el pasado en una tabla",
    "¿Cómo va el seguimiento de cada responsable?",
    "Muéstrame la tendencia de incidencias de los últimos 3 meses",
];
const SUPERVISOR_STARTERS = [
    "¿Qué tareas tengo atrasadas?",
    "¿Qué tengo que atender hoy?",
    "Compara mis tareas de este mes contra el pasado",
    "Grafica los clientes que más aparecen en mis tareas",
];

/** Los enlaces de la respuesta sólo pueden llevar a pantallas de la app. */
function SafeLink({ href, children }: { href?: string; children?: React.ReactNode }) {
    if (href && href.startsWith("/") && !href.startsWith("//")) return <Link to={href}>{children}</Link>;
    return <>{children}</>;
}

/** Los mensajes creados aquí llevan prefijo; los que vienen del historial, su id numérico. */
const isFresh = (key: string) => /^[au]/.test(key);

function Answer({ text, hasVisual, fresh }: { text: string; hasVisual: boolean; fresh: boolean }) {
    const enter = useEnter();
    return (
        <m.div className="respuesta" {...enter("fade", fresh)}>
            <Markdown
                remarkPlugins={[remarkGfm]}
                components={{
                    a: ({ href, children }) => <SafeLink href={href}>{children}</SafeLink>,
                    img: () => null,
                    // Si ya hay una gráfica o tabla real, no se muestra otra copia escrita por el modelo.
                    table: ({ children }) => (hasVisual ? null : <div className="tabla-chat"><table>{children}</table></div>),
                }}
            >
                {text}
            </Markdown>
        </m.div>
    );
}

function History({ conversations, activeId, onOpen, onNew, onDelete }: {
    conversations: Conversation[];
    activeId: number | null;
    onOpen: (id: number) => void;
    onNew: () => void;
    onDelete: (conversation: Conversation) => void;
}) {
    return (
        <div className="historial-chat">
            <button className="boton chico ancho-chat" type="button" onClick={onNew}><Icon name="nuevo" /> Nueva conversación</button>
            {conversations.length === 0 ? <p className="chico suave" style={{ padding: "0.5rem" }}>Tus conversaciones aparecerán aquí.</p> : (
                <ul>
                    {conversations.map((conversation) => (
                        <li key={conversation.id} className={conversation.id === activeId ? "activa" : ""}>
                            <button type="button" onClick={() => onOpen(conversation.id)}>
                                <span className="titulo-chat">{conversation.title}</span>
                                <span className="chico suave">{fmtWhen(conversation.updatedAt)}</span>
                            </button>
                            <button className="quitar" type="button" aria-label={`Borrar ${conversation.title}`} onClick={() => onDelete(conversation)}><Icon name="borrar" /></button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

export function Assistant() {
    const user = useUser();
    const { current, isAll } = useArea();
    const client = useQueryClient();
    const [conversationId, setConversationId] = useState<number | null>(null);
    const [messages, setMessages] = useState<LocalMessage[]>([]);
    const [text, setText] = useState("");
    const [busy, setBusy] = useState(false);
    const [showHistory, setShowHistory] = useState(false);
    const [deleting, setDeleting] = useState<Conversation | null>(null);
    const abort = useRef<AbortController | null>(null);
    const scroller = useRef<HTMLDivElement>(null);
    const following = useRef<AnimationPlaybackControls | null>(null);
    const lastShape = useRef("");
    const [cameBack, setCameBack] = useState(false);
    const reduceMotion = useReducedMotion() ?? false;
    const enter = useEnter();
    const input = useRef<HTMLTextAreaElement>(null);

    const { data: catalogs } = useCatalogs();
    // Como en ChatGPT: lo dictado cae en la caja para revisarlo antes de enviar.
    const dictation = useDictation((spoken) => {
        setText((current) => (current.trim() ? `${current.trimEnd()} ${spoken}` : spoken));
        requestAnimationFrame(() => {
            const box = input.current;
            if (!box) return;
            box.focus();
            box.setSelectionRange(box.value.length, box.value.length);
        });
    });
    const dictating = dictation.state !== "idle";

    const { data: conversations = [] } = useQuery({ queryKey: ["assistant", "conversations"], queryFn: () => api.get<Conversation[]>("/assistant/conversations") });

    useEffect(() => () => abort.current?.abort(), []);
    useEffect(() => () => following.current?.stop(), []);
    useEffect(() => {
        const box = scroller.current;
        if (!box) return;
        const toBottom = () => { box.scrollTop = box.scrollHeight - box.clientHeight; };
        const last = messages.at(-1);
        // Cambia cuando aparece un bloque nuevo; el texto en streaming no lo altera.
        const shape = `${messages.length}:${last?.visuals?.length ?? 0}:${Boolean(last?.suggestion)}:${Boolean(last?.suggesting)}`;
        const appeared = shape !== lastShape.current;
        lastShape.current = shape;

        if (!last || !isFresh(last.key) || reduceMotion) {
            following.current?.stop();
            following.current = null;
            toBottom();
        } else if (appeared) {
            following.current?.stop();
            const from = box.scrollTop;
            // Sigue el fondo real en cada cuadro, aunque el texto crezca mientras se desplaza.
            following.current = animateValue({
                keyframes: [0, 1],
                duration: 260,
                ease: EASE_OUT,
                onUpdate: (progress: number) => { box.scrollTop = from + (box.scrollHeight - box.clientHeight - from) * progress; },
                onComplete: () => { following.current = null; toBottom(); },
            });
        } else if (!following.current) toBottom();
    }, [messages, reduceMotion]);
    useEffect(() => {
        const box = input.current;
        if (!box) return;
        box.style.height = "auto";
        box.style.height = `${Math.min(box.scrollHeight, 140)}px`;
    }, [text]);

    const remove = useAction((id: number) => api.delete(`/assistant/conversations/${id}`), [["assistant"]], (_result, id) => {
        toast("Conversación borrada");
        setDeleting(null);
        if (id === conversationId) startNew();
    });

    function startNew() {
        abort.current?.abort();
        setCameBack(true);
        setConversationId(null);
        setMessages([]);
        setBusy(false);
        input.current?.focus();
    }

    async function open(id: number) {
        abort.current?.abort();
        setBusy(false);
        try {
            const data = await api.get<{ id: number; messages: ChatMessage[] }>(`/assistant/conversations/${id}`);
            setConversationId(data.id);
            setMessages(data.messages.map((message) => ({ key: String(message.id), role: message.role, content: message.content, visuals: message.visuals, suggestion: message.suggestion })));
        } catch (error) {
            toastError(error);
        }
    }

    async function send(question: string) {
        const message = question.trim();
        if (!message || busy) return;
        setText("");
        setBusy(true);
        const answerKey = `a${Date.now()}`;
        setMessages((current) => [...current, { key: `u${Date.now()}`, role: "user", content: message }, { key: answerKey, role: "assistant", content: "", working: "Pensando" }]);
        const update = (patch: (item: LocalMessage) => LocalMessage) => setMessages((current) => current.map((item) => (item.key === answerKey ? patch(item) : item)));

        // Si aún se pensaba la sugerencia anterior, ya no hace falta.
        abort.current?.abort();
        const controller = new AbortController();
        abort.current = controller;
        try {
            await streamEvents<ServerEvent>(
                "/assistant/messages",
                { message, ...(conversationId ? { conversationId } : {}) },
                (event) => {
                    if (event.type === "conversation") setConversationId(event.id);
                    else if (event.type === "tool") update((item) => ({ ...item, working: event.label }));
                    else if (event.type === "visual") update((item) => ({ ...item, visuals: [...(item.visuals ?? []), event.visual] }));
                    else if (event.type === "delta") update((item) => ({ ...item, content: item.content + event.text, working: undefined }));
                    else if (event.type === "done") {
                        // Ya se puede seguir preguntando; la sugerencia llega después sin estorbar.
                        setBusy(false);
                        update((item) => ({ ...item, working: undefined, suggesting: !item.failed }));
                    } else if (event.type === "suggestion") update((item) => ({ ...item, suggestion: event.suggestion, suggesting: false }));
                    else if (event.type === "error") update((item) => ({ ...item, content: event.message, working: undefined, failed: true }));
                },
                controller.signal,
            );
        } catch (error) {
            update((item) => ({ ...item, content: (error as Error).message, working: undefined, failed: true }));
        } finally {
            if (abort.current === controller) {
                setBusy(false);
                update((item) => ({ ...item, working: undefined, suggesting: false }));
                client.invalidateQueries({ queryKey: ["assistant"] });
            }
        }
    }

    const submit = (event: FormEvent) => {
        event.preventDefault();
        void send(text);
    };
    const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send(text);
        }
    };

    const offered = !busy && Boolean(messages.at(-1)?.suggestion);
    const starters = user.role === "admin" ? ADMIN_STARTERS : SUPERVISOR_STARTERS;
    const reach = isAll ? "todas las áreas" : current?.name;
    const history = <History conversations={conversations} activeId={conversationId} onOpen={(id) => void open(id)} onNew={startNew} onDelete={setDeleting} />;

    return (
        <LazyMotion features={loadMotionFeatures} strict>
        <div className="chat">
            <aside className="chat-lado oculto-movil">{history}</aside>
            <section className="chat-principal">
                <div className="chat-barra solo-movil">
                    <button className="boton texto chico" type="button" onClick={() => setShowHistory(true)}>Conversaciones</button>
                    <button className="boton texto chico" type="button" aria-label="Nueva conversación" onClick={startNew}><Icon name="nuevo" /></button>
                </div>
                <div ref={scroller} className="chat-mensajes" aria-live="polite">
                    {messages.length === 0 ? (
                        <m.div className="chat-inicio" {...enter("card", cameBack)}>
                            <span className="chat-logo"><Icon name="chispa" /></span>
                            <h1>Pregúntame lo que sea</h1>
                            <p className="suave">Consulto incidencias, tareas y seguimiento de {reach}{user.role === "supervisor" ? ", sólo de lo que tienes asignado" : ""}.</p>
                            <div className="sugerencias">
                                {starters.map((starter) => <button key={starter} type="button" onClick={() => void send(starter)}>{starter}</button>)}
                            </div>
                        </m.div>
                    ) : messages.map((message, index) => (
                        message.role === "user"
                            ? <m.div key={message.key} className="msj yo" {...enter("bubble", isFresh(message.key))}><div className="pre">{message.content}</div></m.div>
                            : (
                                <Fragment key={message.key}>
                                    {(message.content || message.working) && (
                                        <m.div className={`msj ia${message.failed ? " fallo" : ""}`} {...enter("bubble", isFresh(message.key))}>
                                            {message.content && <Answer text={message.content} hasVisual={Boolean(message.visuals?.length)} fresh={isFresh(message.key)} />}
                                            {message.working && <div className="consultando"><span className="puntos" aria-hidden="true"><i /><i /><i /></span><m.span key={message.working} {...enter("fade")}>{message.working}…</m.span></div>}
                                        </m.div>
                                    )}
                                    {message.visuals?.map((visual, position) => <VisualCard key={position} visual={visual} fresh={isFresh(message.key)} />)}
                                    {index === messages.length - 1 && !busy && message.suggesting && (
                                        <m.div className="sugerencia pensando" aria-hidden="true" {...enter("wait")}><span className="puntos"><i /><i /><i /></span></m.div>
                                    )}
                                    {index === messages.length - 1 && !busy && message.suggestion && (
                                        <m.div className="sugerencia" {...enter("soft", isFresh(message.key))}>
                                            {message.suggestion.hook && <p>{message.suggestion.hook}</p>}
                                            <button type="button" onClick={() => void send(message.suggestion!.query)}>
                                                <Icon name="chispa" />
                                                <span className="crece">{message.suggestion.question}</span>
                                                <Icon name="adelante" />
                                            </button>
                                        </m.div>
                                    )}
                                </Fragment>
                            )
                    ))}
                </div>
                <form className={`chat-caja${dictating ? " dictando" : ""}`} onSubmit={submit}>
                    {/* Se oculta sin desmontar: si cancelas el dictado, lo que ya escribiste sigue ahí. */}
                    <textarea ref={input} hidden={dictating} rows={1} value={text} maxLength={2000} placeholder={offered ? "Responde “sí” o pregunta otra cosa" : catalogs?.voice ? "Escribe o dicta tu pregunta" : "Escribe tu pregunta"} aria-label="Tu pregunta" enterKeyHint="send" onChange={(event) => setText(event.target.value)} onKeyDown={onKey} />
                    {dictating ? (
                        <DictationBar state={dictation.state} seconds={dictation.seconds} canvas={dictation.canvas} onCancel={dictation.cancel} onFinish={dictation.finish} />
                    ) : (
                        <>
                            {catalogs?.voice && <button className="mic" type="button" aria-label="Dictar con voz" title="Dictar con voz" onClick={() => void dictation.start()}><Icon name="microfono" /></button>}
                            <button type="submit" aria-label="Enviar" disabled={busy || !text.trim()}><Icon name="enviar" /></button>
                        </>
                    )}
                    <input ref={dictation.file} type="file" accept="audio/*" capture hidden tabIndex={-1} aria-hidden="true" onChange={(event) => dictation.onFile(event.target.files?.[0])} />
                </form>
            </section>

            {showHistory && (
                <Modal title="Conversaciones" onClose={() => setShowHistory(false)}>
                    <History
                        conversations={conversations}
                        activeId={conversationId}
                        onOpen={(id) => dismiss(() => { setShowHistory(false); void open(id); })}
                        onNew={() => dismiss(() => { setShowHistory(false); startNew(); })}
                        onDelete={(conversation) => dismiss(() => { setShowHistory(false); setDeleting(conversation); })}
                    />
                </Modal>
            )}
            {deleting && (
                <Confirm title="Borrar conversación" action="Borrar" danger busy={remove.isPending} onClose={() => setDeleting(null)} onConfirm={() => remove.mutate(deleting.id)}>
                    <p>Se borrará “{deleting.title}”. Esto no se puede deshacer.</p>
                </Confirm>
            )}
        </div>
        </LazyMotion>
    );
}
