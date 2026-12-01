import { config } from "../../config.ts";
import { ChatCompletionsProvider } from "./chatCompletions.ts";

export function createOpenAiProvider(): ChatCompletionsProvider | null {
    if (!config.ai.openaiKey) return null;
    return new ChatCompletionsProvider({
        name: "openai",
        apiKey: config.ai.openaiKey,
        model: config.ai.model,
        chatModel: config.ai.chatModel,
        supportsImages: true,
        structuredOutput: "json_schema",
        reasoningEffort: "low",
        toolReasoningEffort: "none",
        transcriptionModel: config.ai.transcribeModel,
    });
}
