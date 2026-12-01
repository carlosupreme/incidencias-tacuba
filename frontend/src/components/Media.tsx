import { useEffect, useRef, useState } from "react";
import { mediaUrl } from "../api.ts";
import { fmtTime } from "../format.ts";
import type { Message } from "../types.ts";
import { Icon } from "./ui.tsx";

const isVisual = (message: Message) => message.hasMedia && (message.kind === "image" || message.kind === "video");

/** Visor a pantalla completa: las fotos son la evidencia y hay que poder verlas bien, también en el teléfono. */
export function Lightbox({ items, start, onClose }: { items: Message[]; start: number; onClose: () => void }) {
    const [index, setIndex] = useState(start);
    const ref = useRef<HTMLDialogElement>(null);
    const item = items[index]!;

    useEffect(() => {
        const dialog = ref.current!;
        if (!dialog.open) dialog.showModal();
        return () => dialog.close();
    }, []);

    const move = (step: number) => setIndex((current) => (current + step + items.length) % items.length);

    return (
        <dialog
            ref={ref}
            className="visor"
            onCancel={(event) => { event.preventDefault(); onClose(); }}
            onKeyDown={(event) => { if (event.key === "ArrowRight") move(1); if (event.key === "ArrowLeft") move(-1); }}
        >
            <div className="lienzo">
                <div className="barra">
                    <span>{index + 1} de {items.length}</span>
                    <button className="boton chico" type="button" onClick={onClose}><Icon name="cerrar" /> Cerrar</button>
                </div>
                <div className="medio">
                    {item.kind === "video"
                        ? <video key={item.id} src={mediaUrl(item.id)} controls autoPlay playsInline />
                        : <img key={item.id} src={mediaUrl(item.id)} alt={item.text || "Foto del reporte"} />}
                </div>
                <div className="barra">
                    <button className="boton chico" type="button" onClick={() => move(-1)} disabled={items.length < 2}><Icon name="atras" /> Anterior</button>
                    <span className="chico corta">{item.text}</span>
                    <button className="boton chico" type="button" onClick={() => move(1)} disabled={items.length < 2}>Siguiente <Icon name="adelante" /></button>
                </div>
            </div>
        </dialog>
    );
}

function Thumb({ message, onOpen }: { message: Message; onOpen: () => void }) {
    return (
        <button className="foto" type="button" onClick={onOpen} aria-label={message.kind === "video" ? "Ver video" : "Ver foto"}>
            {message.kind === "video"
                ? <><video src={`${mediaUrl(message.id)}#t=0.1`} preload="metadata" muted playsInline /><span className="play"><Icon name="play" /></span></>
                : <img src={mediaUrl(message.id)} alt="" loading="lazy" />}
        </button>
    );
}

/** Cuadrícula de fotos y videos. */
export function Gallery({ messages }: { messages: Message[] }) {
    const visual = messages.filter(isVisual);
    const [open, setOpen] = useState<number | null>(null);
    if (visual.length === 0) return null;
    return (
        <>
            <div className="fotos">{visual.map((message, index) => <Thumb key={message.id} message={message} onOpen={() => setOpen(index)} />)}</div>
            {open !== null && <Lightbox items={visual} start={open} onClose={() => setOpen(null)} />}
        </>
    );
}

/** Los mensajes tal como llegaron al grupo, en orden. */
export function Thread({ messages, selecting, selected, onToggle }: { messages: Message[]; selecting?: boolean; selected?: number[]; onToggle?: (id: number) => void }) {
    const visual = messages.filter(isVisual);
    const [open, setOpen] = useState<number | null>(null);
    // Si se juntaron mensajes de varias personas, cada burbuja dice de quién es.
    const manySenders = new Set(messages.map((message) => message.senderName)).size > 1;
    return (
        <div className="hilo">
            {messages.map((message) => {
                const marked = selecting && selected?.includes(message.id);
                return (
                    <div key={message.id} className={`burbuja${marked ? " marcada" : ""}`}>
                        {selecting && (
                            <label className="separar">
                                <input type="checkbox" checked={Boolean(marked)} onChange={() => onToggle?.(message.id)} /> Separar este mensaje
                            </label>
                        )}
                        {manySenders && <div className="remitente">{message.senderName || "Sin nombre"}</div>}
                        {message.isReply && <div className="chico suave">Respuesta a otro mensaje</div>}
                        {isVisual(message) && <Thumb message={message} onOpen={() => setOpen(visual.indexOf(message))} />}
                        {message.hasMedia && message.kind === "audio" && <audio src={mediaUrl(message.id)} controls preload="none" />}
                        {message.hasMedia && message.kind === "document" && (
                            <a className="boton chico" href={mediaUrl(message.id)} target="_blank" rel="noreferrer"><Icon name="archivo" /> {message.fileName ?? "Documento"}</a>
                        )}
                        {!message.hasMedia && message.kind !== "text" && <div className="chico suave">El archivo no se pudo guardar</div>}
                        {message.text && <div className="pre">{message.text}</div>}
                        <div className="hora">{fmtTime(message.sentAt)}</div>
                    </div>
                );
            })}
            {open !== null && <Lightbox items={visual} start={open} onClose={() => setOpen(null)} />}
        </div>
    );
}
