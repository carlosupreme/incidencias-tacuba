import { useReducedMotion, type TargetAndTransition, type Transition } from "motion/react";

/** La misma curva que --ease-out en styles.css. */
export const EASE_OUT = [0.22, 1, 0.36, 1] as const;

type Kind = "bubble" | "card" | "soft" | "fade" | "wait";

interface Entrance {
    initial: TargetAndTransition | false;
    animate: TargetAndTransition;
    transition: Transition;
}

const START: Partial<Record<Kind, string>> = {
    bubble: "translateY(8px) scale(0.98)",
    card: "translateY(6px) scale(0.99)",
    soft: "translateY(3px) scale(1)",
};
const DURATION: Record<Kind, number> = { bubble: 0.2, card: 0.24, soft: 0.16, fade: 0.16, wait: 0.16 };

// Al terminar se quita el transform para no dejar capas ni afectar el texto.
const SHOWN_MOVING: TargetAndTransition = { opacity: 1, transform: "translateY(0px) scale(1)", transitionEnd: { transform: "none" } };
const SHOWN_STILL: TargetAndTransition = { opacity: 1 };

const entrance = (kind: Kind, reduce: boolean): Entrance => {
    const start = reduce ? undefined : START[kind];
    const moves = start !== undefined;
    return {
        initial: moves ? { opacity: 0, transform: start } : { opacity: 0 },
        animate: moves ? SHOWN_MOVING : SHOWN_STILL,
        // "wait": si lo que se espera llega rápido, el indicador ni se alcanza a ver.
        transition: { duration: reduce ? 0.12 : DURATION[kind], ease: EASE_OUT, delay: kind === "wait" ? 0.18 : 0 },
    };
};

const KINDS: Kind[] = ["bubble", "card", "soft", "fade", "wait"];
const table = (reduce: boolean) => Object.fromEntries(KINDS.map((kind) => [kind, entrance(kind, reduce)])) as Record<Kind, Entrance>;
const MOVING = table(false);
const REDUCED = table(true);
const STATIC: Entrance = { initial: false, animate: SHOWN_STILL, transition: { duration: 0 } };

let featuresReady = false;

/** Si la descarga falla, el chat sigue completo y visible, sólo que sin animación. */
export const loadMotionFeatures = () =>
    import("./motionFeatures.ts")
        .then((module) => {
            featuresReady = true;
            return module.default;
        })
        .catch(() => new Promise<never>(() => {}));

/** Lo que ya estaba en la conversación aparece quieto; sólo se anima lo que acaba de llegar. */
export function useEnter() {
    const reduce = useReducedMotion() ?? false;
    return (kind: Kind, fresh = true): Entrance => (fresh && featuresReady ? (reduce ? REDUCED : MOVING)[kind] : STATIC);
}
