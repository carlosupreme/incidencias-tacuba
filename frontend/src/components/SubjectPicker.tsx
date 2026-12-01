import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api.ts";
import { fold } from "../format.ts";
import type { Subject } from "../types.ts";

const key = (name: string) => fold(name).replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim();
const MAX_SUGGESTIONS = 6;
const rank = (name: string, typed: string) => (key(name).startsWith(typed) ? 0 : key(name).split(" ").some((word) => word.startsWith(typed)) ? 1 : 2);

export const useSubjects = (all = false) =>
    useQuery({ queryKey: ["catalogs", "subjects", all], queryFn: () => api.get<Subject[]>(`/subjects${all ? "?all=1" : ""}`), staleTime: 60_000 });

/**
 * A quién se atendió: un nombre por ficha. Sugiere a quienes ya se han
 * atendido en el área, los más frecuentes primero, para que "Yanet" no
 * termine escrita de tres formas y se pueda medir quién recibe más seguimiento.
 */
export function SubjectPicker({ label, hint, value, onChange }: { label: string; hint?: string; value: string[]; onChange: (names: string[]) => void }) {
    const { data: known = [] } = useSubjects();
    const [text, setText] = useState("");
    const [open, setOpen] = useState(false);
    const [cursor, setCursor] = useState(0);
    const root = useRef<HTMLDivElement>(null);
    const listId = useId();
    const hintId = useId();

    const chosen = new Set(value.map(key));
    const typed = key(text);
    const available = known.filter((subject) => !chosen.has(key(subject.name)));
    const matches = typed
        ? available
            .filter((subject) => key(subject.name).includes(typed))
            // Primero las que empiezan igual, luego las que tienen una palabra que empieza igual:
            // escribir "ya" da "Yanet" antes que "Soreya". Dentro de cada grupo, las más usadas.
            .sort((a, b) => rank(a.name, typed) - rank(b.name, typed))
        : available;
    const shown = matches.slice(0, MAX_SUGGESTIONS);
    const exact = typed !== "" && (known.some((subject) => key(subject.name) === typed) || chosen.has(typed));
    const options = [...shown.map((subject) => ({ name: subject.name, uses: subject.uses, isNew: false })), ...(typed && !exact ? [{ name: text.trim(), uses: 0, isNew: true }] : [])];

    useEffect(() => {
        if (!open) return;
        const close = (event: PointerEvent) => {
            if (!root.current?.contains(event.target as Node)) setOpen(false);
        };
        document.addEventListener("pointerdown", close);
        return () => document.removeEventListener("pointerdown", close);
    }, [open]);

    const add = (name: string) => {
        const clean = name.replace(/\s+/g, " ").trim();
        if (clean && !chosen.has(key(clean))) {
            // Si ya existe con otra forma de escribirse, se usa la guardada.
            const existing = known.find((subject) => key(subject.name) === key(clean));
            onChange([...value, existing?.name ?? clean]);
        }
        setText("");
        setCursor(0);
    };

    return (
        <div className="campo">
            <span>{label}</span>
            <div className="multi" ref={root}>
                <div className="fichas">
                    {value.map((name) => (
                        <span className="ficha" key={key(name)}>
                            {name}
                            <button type="button" aria-label={`Quitar a ${name}`} onClick={() => onChange(value.filter((item) => item !== name))}>×</button>
                        </span>
                    ))}
                    <input
                        role="combobox"
                        aria-label={label}
                        aria-expanded={open && options.length > 0}
                        aria-controls={listId}
                        aria-describedby={hint ? hintId : undefined}
                        aria-autocomplete="list"
                        autoComplete="off"
                        autoCapitalize="words"
                        enterKeyHint="enter"
                        maxLength={60}
                        value={text}
                        placeholder={value.length ? "Agregar otra persona" : "Escribe un nombre"}
                        onFocus={() => setOpen(true)}
                        onChange={(event) => {
                            // Una coma también separa nombres, como al escribir una lista.
                            const parts = event.target.value.split(",");
                            if (parts.length > 1) {
                                const names = parts.slice(0, -1).map((part) => part.trim()).filter(Boolean);
                                const next = [...value];
                                for (const name of names) if (!next.some((item) => key(item) === key(name))) next.push(known.find((s) => key(s.name) === key(name))?.name ?? name);
                                onChange(next);
                                setText(parts.at(-1)!.trimStart());
                            } else setText(event.target.value);
                            setOpen(true);
                            setCursor(0);
                        }}
                        onBlur={() => { if (text.trim()) add(text); }}
                        onKeyDown={(event) => {
                            if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); setCursor((c) => Math.min(c + 1, options.length - 1)); }
                            else if (event.key === "ArrowUp") { event.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
                            else if (event.key === "Enter") {
                                if (!text.trim() && !(open && options[cursor])) return;
                                event.preventDefault();
                                add(open && options[cursor] ? options[cursor].name : text);
                            } else if (event.key === "Escape") setOpen(false);
                            else if (event.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
                        }}
                    />
                </div>
                {open && options.length > 0 && (
                    <ul className="opciones" id={listId} role="listbox" aria-label="Personas atendidas antes">
                        {options.map((option, index) => (
                            <li key={`${option.isNew}-${option.name}`} role="option" aria-selected={index === cursor} onPointerDown={(event) => { event.preventDefault(); add(option.name); }}>
                                {option.isNew ? <>Agregar <strong>“{option.name}”</strong></> : option.name}
                                {!option.isNew && option.uses > 0 && <span className="veces">{option.uses === 1 ? "1 vez" : `${option.uses} veces`}</span>}
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            {hint && <small id={hintId}>{hint}</small>}
        </div>
    );
}
