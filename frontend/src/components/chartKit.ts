import { useEffect, useRef, useState } from "react";

/** Escala con números redondos para el eje. */
export function niceScale(max: number): { top: number; ticks: number[] } {
    const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find((candidate) => max / candidate <= 5) ?? Math.ceil(max / 5);
    const top = Math.max(step, Math.ceil(max / step) * step);
    return { top, ticks: Array.from({ length: top / step + 1 }, (_, index) => index * step) };
}

/** Ancho real del contenedor, para dibujar el SVG sin deformarlo. */
export function useWidth<T extends HTMLElement>() {
    const ref = useRef<T>(null);
    const [width, setWidth] = useState(0);
    useEffect(() => {
        const element = ref.current!;
        const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry!.contentRect.width)));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    return [ref, width] as const;
}
