import * as m from "motion/react-m";
import { useEnter } from "./chatMotion.ts";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { transcribeAudio } from "../api.ts";
import { Icon, toast, toastError } from "./ui.tsx";

/** Tope de una grabación: dictar es para una pregunta, no para una junta. */
const MAX_SECONDS = 300;
const MAX_BYTES = 25 * 1024 * 1024;
const MIN_BYTES = 800;
const TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
const BY_EXTENSION: Record<string, string> = { webm: "audio/webm", ogg: "audio/ogg", oga: "audio/ogg", m4a: "audio/mp4", mp4: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac" };

export type DictationState = "idle" | "starting" | "recording" | "transcribing";

interface Take {
    stream: MediaStream;
    recorder: MediaRecorder;
    chunks: Blob[];
    context: AudioContext | null;
    analyser: AnalyserNode | null;
    startedAt: number;
    timer: number;
    frame: number;
}

/** Grabar requiere HTTPS o localhost; sin eso el navegador ni siquiera expone el micrófono. */
const canRecord = () => Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== "undefined";

const micError = (error: unknown) => {
    const name = (error as DOMException).name;
    if (name === "NotAllowedError" || name === "SecurityError") return "Permite el uso del micrófono en tu navegador para dictar.";
    if (name === "NotFoundError") return "No encontramos un micrófono en este dispositivo.";
    if (name === "NotReadableError") return "Otra aplicación está usando el micrófono.";
    return "No se pudo iniciar el micrófono.";
};

/** Dibuja la onda con el volumen real: la prueba de que te está escuchando. */
function drawWave(canvas: HTMLCanvasElement, levels: number[]) {
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.fillStyle = getComputedStyle(canvas).color;
    const step = 5;
    const count = Math.floor(width / step);
    const visible = levels.slice(-count);
    visible.forEach((level, index) => {
        const bar = Math.max(3, Math.min(height, level * height));
        const x = width - (visible.length - index) * step;
        context.beginPath();
        context.roundRect(x, (height - bar) / 2, 3, bar, 1.5);
        context.fill();
    });
}

export function useDictation(onText: (text: string) => void) {
    const [state, setState] = useState<DictationState>("idle");
    const [seconds, setSeconds] = useState(0);
    const canvas = useRef<HTMLCanvasElement>(null);
    const file = useRef<HTMLInputElement>(null);
    const take = useRef<Take | null>(null);
    const upload = useRef<AbortController | null>(null);
    const startToken = useRef(0);
    const deliver = useRef(onText);
    deliver.current = onText;

    const release = useCallback((current: Take) => {
        clearInterval(current.timer);
        cancelAnimationFrame(current.frame);
        current.stream.getTracks().forEach((track) => track.stop());
        void current.context?.close().catch(() => undefined);
    }, []);

    const send = useCallback(async (audio: Blob) => {
        if (audio.size > MAX_BYTES) {
            setState("idle");
            return toast("El audio pesa más de 25 MB. Graba uno más corto.", true);
        }
        setState("transcribing");
        const controller = new AbortController();
        upload.current = controller;
        try {
            const result = await transcribeAudio(audio, controller.signal);
            if (controller.signal.aborted || result === null) return;
            if (result.text) deliver.current(result.text);
            else toast("No se escuchó nada. Intenta de nuevo, más cerca del micrófono.", true);
        } catch (error) {
            if (!controller.signal.aborted) toastError(error);
        } finally {
            if (upload.current === controller) {
                upload.current = null;
                setState("idle");
            }
        }
    }, []);

    const finish = useCallback(() => {
        const current = take.current;
        if (!current) return;
        take.current = null;
        const { recorder, chunks } = current;
        const token = startToken.current;
        recorder.onstop = () => {
            release(current);
            // Cancelaste en el instante entre detener y subir: el audio se descarta.
            if (token !== startToken.current) return;
            const audio = new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type || "audio/webm" });
            if (audio.size < MIN_BYTES) {
                setState("idle");
                toast("La grabación fue muy corta. Mantén el micrófono un poco más.", true);
                return;
            }
            void send(audio);
        };
        setState("transcribing");
        if (recorder.state !== "inactive") recorder.stop();
        else recorder.onstop(new Event("stop"));
    }, [release, send]);

    const cancel = useCallback(() => {
        startToken.current++;
        upload.current?.abort();
        upload.current = null;
        const current = take.current;
        take.current = null;
        if (current) {
            current.recorder.onstop = null;
            if (current.recorder.state !== "inactive") current.recorder.stop();
            release(current);
        }
        setSeconds(0);
        setState("idle");
    }, [release]);

    const start = useCallback(async () => {
        if (!canRecord()) {
            // Por http://IP el navegador bloquea el micrófono: se usa la grabadora del teléfono.
            file.current?.click();
            return;
        }
        const token = ++startToken.current;
        setSeconds(0);
        setState("starting");
        let stream: MediaStream;
        try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        } catch (error) {
            if (token === startToken.current) {
                setState("idle");
                toast(micError(error), true);
            }
            return;
        }
        if (token !== startToken.current) {
            stream.getTracks().forEach((track) => track.stop());
            return;
        }

        try {
            const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type));
            const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 48_000 });
            const current: Take = { stream, recorder, chunks: [], context: null, analyser: null, startedAt: Date.now(), timer: 0, frame: 0 };
            recorder.ondataavailable = (event) => { if (event.data.size > 0) current.chunks.push(event.data); };

            // La onda es un extra: si el navegador no puede analizar el audio, se graba igual.
            try {
                current.context = new AudioContext();
                await current.context.resume();
                current.analyser = current.context.createAnalyser();
                current.analyser.fftSize = 512;
                current.context.createMediaStreamSource(stream).connect(current.analyser);
            } catch {
                current.analyser = null;
            }

            take.current = current;
            recorder.start(1000);
            setState("recording");

            current.timer = window.setInterval(() => {
                const elapsed = Math.floor((Date.now() - current.startedAt) / 1000);
                setSeconds(elapsed);
                if (elapsed >= MAX_SECONDS) finish();
            }, 250);
            stream.getTracks()[0]?.addEventListener("ended", finish);

            const levels: number[] = [];
            const samples = new Uint8Array(current.analyser?.fftSize ?? 0);
            let last = 0;
            const paint = (time: number) => {
                if (take.current !== current) return;
                if (current.analyser && time - last > 70) {
                    last = time;
                    current.analyser.getByteTimeDomainData(samples);
                    let sum = 0;
                    for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
                    levels.push(Math.min(1, Math.sqrt(sum / samples.length) * 4.5));
                    if (levels.length > 400) levels.shift();
                    if (canvas.current) drawWave(canvas.current, levels);
                }
                current.frame = requestAnimationFrame(paint);
            };
            current.frame = requestAnimationFrame(paint);
        } catch {
            stream.getTracks().forEach((track) => track.stop());
            take.current = null;
            setState("idle");
            toast("Este navegador no puede grabar audio.", true);
        }
    }, [finish]);

    const onFile = useCallback((picked: File | undefined) => {
        if (file.current) file.current.value = "";
        if (!picked) return;
        const type = picked.type || BY_EXTENSION[picked.name.split(".").pop()?.toLowerCase() ?? ""];
        if (!type) return toast("Ese formato de audio no es compatible. Usa webm, ogg, m4a, mp3, wav o flac.", true);
        void send(new Blob([picked], { type }));
    }, [send]);

    // Salir de la pantalla apaga el micrófono: nunca se queda grabando de fondo.
    useEffect(() => () => cancel(), [cancel]);
    useEffect(() => {
        if (state === "idle") return;
        const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") cancel(); };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [state, cancel]);

    return { state, seconds, canvas, file, start, finish, cancel, onFile };
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** La caja de texto mientras se dicta: cancelar, onda, tiempo y confirmar. */
export function DictationBar({ state, seconds, canvas, onCancel, onFinish }: {
    state: DictationState;
    seconds: number;
    canvas: RefObject<HTMLCanvasElement | null>;
    onCancel: () => void;
    onFinish: () => void;
}) {
    const transcribing = state === "transcribing";
    const nearLimit = MAX_SECONDS - seconds <= 15;
    const enter = useEnter();
    return (
        <m.div className="dictado" {...enter("soft")}>
            <button className="dictado-cancelar" type="button" aria-label={transcribing ? "Cancelar transcripción" : "Cancelar grabación"} onClick={onCancel}><Icon name="cerrar" /></button>
            {transcribing ? (
                <m.span className="dictado-estado" role="status" {...enter("fade")}><span className="giro" aria-hidden="true" />Transcribiendo…</m.span>
            ) : (
                <>
                    <span className="sr" role="status">{state === "recording" ? "Grabando" : "Activando el micrófono"}</span>
                    <canvas ref={canvas} className="onda" aria-hidden="true" />
                    <span className={`dictado-tiempo${nearLimit ? " limite" : ""}`}><i aria-hidden="true" />{clock(seconds)}</span>
                </>
            )}
            {!transcribing && <button type="button" aria-label="Terminar y transcribir" disabled={state !== "recording"} onClick={onFinish} autoFocus><Icon name="listo" /></button>}
        </m.div>
    );
}
