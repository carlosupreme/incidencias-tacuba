import { config } from "../../config.ts";
import type { AiProvider } from "../ports.ts";
import { createOpenAiProvider } from "./openai.ts";

/**
 * Elige el proveedor con AI_PROVIDER.
 *
 * Para agregar DeepSeek: crear `ai/infra/deepseek.ts` con su `ChatCompletionsProvider`
 * (baseURL, llave, modelos, `structuredOutput` y `supportsImages` que correspondan)
 * y agregar su `case` aquí. Nada fuera de esta carpeta cambia.
 */
function createProvider(): AiProvider | null {
    switch (config.ai.provider) {
        case "openai":
            return createOpenAiProvider();
        default:
            console.warn(`⚠ AI_PROVIDER "${config.ai.provider}" no está implementado; la IA queda apagada.`);
            return null;
    }
}

let provider: AiProvider | null | undefined;

export function getAiProvider(): AiProvider | null {
    if (provider === undefined) provider = createProvider();
    return provider;
}

/** Para pruebas: sustituye el proveedor sin tocar la red. */
export function setAiProvider(replacement: AiProvider | null) {
    provider = replacement;
}
