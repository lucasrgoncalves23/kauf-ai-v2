import Anthropic from "@anthropic-ai/sdk";
import { logger } from "./logger";

/**
 * Shared Anthropic client + SSE streaming helper for the AI routes.
 * The SDK gives automatic retries on 429/5xx and typed errors.
 */

// Sonnet 5.5 (Dec 2026), replacing the discontinued Sonnet 4.5. It rejects
// temperature, forced tool_choice and `thinking: disabled`, and thinks by
// default (which burned the token budget on large inputs when claude-sonnet-5
// was tried in July 2026). So every call spreads NO_THINKING, the lowest
// thinking setting: text starts streaming immediately, like Sonnet 4.5 did.
export const MODEL = "claude-sonnet-5-5";

// `between_tools` is not in the SDK types yet, hence the cast at the spread.
// Valid only at effort "high" or below (the default is "high").
export const NO_THINKING = {
  thinking: { type: "between_tools" },
} as unknown as Record<string, never>;

// Fast/cheap model for the pre-generation exam condensation pass.
export const EXTRACT_MODEL = "claude-haiku-5-5";

export function getAnthropicClient(): Anthropic | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || apiKey.trim().length < 10) return null;
  return new Anthropic({ apiKey: apiKey.trim() });
}

/** Build a cacheable system param: static block (cached) + optional dynamic block. */
export function cachedSystem(
  staticText: string,
  dynamicText?: string
): Anthropic.Messages.TextBlockParam[] {
  const blocks: Anthropic.Messages.TextBlockParam[] = [
    { type: "text", text: staticText, cache_control: { type: "ephemeral" } },
  ];
  if (dynamicText) blocks.push({ type: "text", text: dynamicText });
  return blocks;
}

const STOP_REASON_MESSAGES: Record<string, string> = {
  max_tokens:
    "O texto gerado ficou longo demais e foi cortado no meio. O que aparece na tela está INCOMPLETO. Clique em gerar novamente; se acontecer de novo, reduza a quantidade de exames ou de texto enviados.",
  refusal:
    "A IA decidiu não gerar este conteúdo. Isso pode acontecer com alguns temas clínicos. Confira se os dados foram preenchidos corretamente e tente de novo; se continuar, escreva este trecho manualmente.",
};

export const EMPTY_OUTPUT_MESSAGE =
  "A IA terminou sem devolver nenhum texto. Nada foi perdido: clique em gerar novamente. Se repetir, avise o suporte técnico.";

/**
 * Turn any error from the AI call into a plain-Portuguese sentence a
 * non-technical user can act on. Never exposes status codes or SDK text
 * (the technical detail goes to the server log instead).
 */
export function friendlyAiError(err: unknown): string {
  if (err instanceof Anthropic.APIConnectionError) {
    return "Não foi possível falar com o serviço de IA, provavelmente por instabilidade na internet ou lentidão. Verifique a conexão e tente novamente.";
  }
  if (err instanceof Anthropic.APIError) {
    const detail = String(err.message ?? "").toLowerCase();
    logger.error("Anthropic API error", { status: err.status, error: String(err.message) });
    switch (err.status) {
      case 401:
      case 403:
        return "O sistema não conseguiu entrar na conta da IA (a chave de acesso está inválida ou foi desativada). Isso não tem relação com os dados do paciente. Avise o suporte técnico.";
      case 404:
        return "A versão da IA usada pelo sistema não está mais disponível. Avise o suporte técnico para atualizá-la.";
      case 413:
        return "O conteúdo enviado ficou grande demais para a IA. Reduza a quantidade de exames ou de texto e tente novamente.";
      case 429:
        return "Muitos pedidos foram feitos em pouco tempo. Aguarde cerca de um minuto e tente novamente.";
      case 529:
        return "Os servidores da IA estão sobrecarregados neste momento. Aguarde um ou dois minutos e tente novamente.";
      case 400:
        if (detail.includes("credit") || detail.includes("billing")) {
          return "O saldo da conta da IA acabou. Avise o suporte técnico para recarregar; os dados do paciente estão salvos.";
        }
        if (detail.includes("too long") || detail.includes("prompt is too long") || detail.includes("context")) {
          return "O conteúdo enviado ficou grande demais para a IA. Reduza a quantidade de exames ou de texto e tente novamente.";
        }
        return "A IA não aceitou este pedido. Tente novamente; se repetir, avise o suporte técnico informando o que estava fazendo.";
      default:
        if (typeof err.status === "number" && err.status >= 500) {
          return "O serviço de IA está com problema temporário do lado dele. Aguarde um minuto e tente novamente.";
        }
    }
  }
  if (err instanceof Error) logger.error("AI error", { error: err.message });
  return "Algo inesperado aconteceu ao usar a IA. Tente novamente; se repetir, avise o suporte técnico.";
}

type AnthropicMessageStream = AsyncIterable<Anthropic.Messages.RawMessageStreamEvent> & {
  controller: AbortController;
};

/**
 * Re-encode an SDK message stream as the app's SSE format:
 * `data: {"text": ...}` chunks, `data: {"thinking": ...}` reasoning-summary
 * chunks (shown as a preview while the model thinks), `data: {"error": ...}`
 * on truncation/refusal or failure, always terminated by `data: [DONE]`.
 */
export function streamToSSE(stream: AnthropicMessageStream): Response {
  const encoder = new TextEncoder();

  const readable = new ReadableStream({
    async start(controller) {
      const send = (payload: object) =>
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));

      let sawText = false;
      let sawError = false;
      try {
        for await (const event of stream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            sawText = true;
            send({ text: event.delta.text });
          } else if (event.type === "content_block_delta" && event.delta.type === "thinking_delta") {
            send({ thinking: event.delta.thinking });
          } else if (event.type === "message_delta" && event.delta.stop_reason) {
            const warning = STOP_REASON_MESSAGES[event.delta.stop_reason];
            if (warning) {
              sawError = true;
              send({ error: warning });
            }
          }
        }
      } catch (err) {
        if (!(err instanceof Error && err.name === "AbortError")) {
          logger.error("AI stream failed", { error: String(err) });
          sawError = true;
          send({ error: friendlyAiError(err) });
        }
      } finally {
        if (!sawText && !sawError && !stream.controller.signal.aborted) {
          send({ error: EMPTY_OUTPUT_MESSAGE });
        }
        try {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
    cancel() {
      // Client disconnected — stop the upstream API call so it isn't billed further
      stream.controller.abort();
    },
  });

  return new Response(readable, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}

/** Extract the text block from a non-streaming response (skips thinking blocks). */
export function messageText(message: Anthropic.Messages.Message): string {
  const block = message.content.find((b) => b.type === "text");
  return block && "text" in block ? block.text : "";
}
