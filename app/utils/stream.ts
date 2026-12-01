/**
 * Stream Processing Utilities
 *
 * Handles Server-Sent Events (SSE) from streaming API endpoints.
 */

import { logger } from "../lib/logger";

/**
 * Process an SSE stream from a Response object
 *
 * @param response - Fetch Response with streaming body
 * @param onChunk - Callback for each text chunk received
 * @param signal - Optional AbortSignal to cancel the stream
 * @param onThinking - Optional callback for reasoning-summary chunks emitted
 *   while the model thinks, before any text arrives
 * @returns The full accumulated text
 */
export async function processStream(
  response: Response,
  onChunk: (text: string) => void,
  signal?: AbortSignal,
  onThinking?: (text: string) => void
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";

  const decoder = new TextDecoder();
  let buffer = "";
  let fullText = "";
  let streamError: string | null = null;
  let sawDone = false;

  // Handle abort signal
  if (signal) {
    signal.addEventListener("abort", () => {
      reader.cancel();
    });
  }

  try {
    while (true) {
      if (signal?.aborted) break;

      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (line.startsWith("data: ")) {
          const data = line.slice(6);
          if (data === "[DONE]") {
            sawDone = true;
            continue;
          }

          try {
            const parsed = JSON.parse(data);
            if (parsed.text) {
              fullText += parsed.text;
              onChunk(parsed.text);
            }
            if (parsed.thinking && onThinking) {
              onThinking(parsed.thinking);
            }
            // Server reports truncation/refusal/failure as an error event
            if (parsed.error) {
              streamError = String(parsed.error);
            }
          } catch {
            // Skip unparseable lines
          }
        }
      }
    }
  } catch (err) {
    if (signal?.aborted) {
      // Stream was intentionally cancelled
      return fullText;
    }
    logger.error("Stream processing error", { error: String(err) });
  }

  // The server always terminates with [DONE]; a stream that ends without it
  // was cut off mid-flight (function timeout, network drop) — never silently
  if (!sawDone && !streamError && !signal?.aborted) {
    streamError =
      "A conexão caiu ou o tempo limite foi atingido antes de a IA terminar. O texto na tela pode estar INCOMPLETO. Clique em gerar novamente; se repetir com exames muito grandes, envie menos conteúdo de uma vez.";
  }

  // Surface after draining so partial text stays visible in the editor
  if (streamError && !signal?.aborted) {
    throw new Error(streamError);
  }

  return fullText;
}

/**
 * Message for errors thrown in the browser. Server messages are already
 * plain Portuguese and pass through; raw browser errors ("Failed to fetch")
 * are replaced by something a non-technical person can act on.
 */
export function friendlyClientError(err: unknown): string {
  const msg = err instanceof Error ? err.message : "";
  if (!msg || /failed to fetch|networkerror|load failed|network request failed|fetch/i.test(msg)) {
    return "Sem conexão com o servidor. Verifique a internet e tente novamente; o que você digitou continua na tela.";
  }
  if (/^[\x00-\x7F]*$/.test(msg) && /\b(error|exception|undefined|null|status|unexpected|token|json)\b/i.test(msg)) {
    return "Algo inesperado aconteceu. Tente novamente; se repetir, avise o suporte técnico.";
  }
  return msg;
}
