/**
 * @fileOverview Server-side AI transport for the Xakcode IDE.
 *
 * SECURITY BOUNDARY
 *
 *  - The browser never holds a model API key. `src/ai/genkit.ts` is
 *    `server-only`, so this route is the only path from the IDE to the model.
 *  - The model is constrained to an allow-list. A client-supplied `model`
 *    string is accepted only if it is a member of `ALLOWED_MODELS`; anything
 *    else is rejected with 400 rather than passed through. Without that, a
 *    malicious workspace prompt could name an arbitrarily expensive model.
 *  - `stream: true` returns an SSE stream that forwards the model's real
 *    incremental output. It does not buffer-and-flush a completed response;
 *    the chunks below are the provider's chunks.
 *  - There is no retry-with-fake-fallback path. A provider error is a 502 with
 *    the provider's own message, because a silently substituted answer in an
 *    IDE is worse than a visible failure.
 *
 * The prompt content itself is untrusted (it includes workspace file text that
 * the AI may have written). It is passed as prompt data, never as
 * instructions, and the system prompt is kept separate from the user block.
 */

import { NextRequest } from "next/server";
import { ai } from "@/ai/genkit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Models this route will call. The keys are the client-facing names stored in
 * project preferences; the values are real Genkit model refs.
 */
const ALLOWED_MODELS: Record<string, string> = {
  "gemini-1.5-flash": "googleai/gemini-1.5-flash",
  "gemini-1.5-pro": "googleai/gemini-1.5-pro",
  "gemini-2.0-flash": "googleai/gemini-2.0-flash",
};

const DEFAULT_MODEL = "gemini-1.5-flash";

/** Hard ceiling on prompt size, in characters. Roughly 4 chars per token. */
const MAX_PROMPT_CHARS = 400_000;
const MAX_OUTPUT_TOKENS_CEILING = 8192;

interface AiRequestBody {
  systemPrompt?: string;
  userContent?: string;
  model?: string;
  temperature?: number;
  maxOutputTokens?: number;
  stream?: boolean;
}

function badRequest(message: string, status = 400): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export async function POST(request: NextRequest): Promise<Response> {
  let body: AiRequestBody;
  try {
    body = (await request.json()) as AiRequestBody;
  } catch (error) {
    return badRequest(`Request body is not valid JSON: ${(error as Error).message}`);
  }

  const systemPrompt = (body.systemPrompt ?? "").toString();
  const userContent = (body.userContent ?? "").toString();

  if (!userContent.trim()) {
    return badRequest("userContent is required and must not be empty.");
  }
  if (!systemPrompt.trim()) {
    return badRequest("systemPrompt is required; this route will not run with no instructions.");
  }

  const totalChars = systemPrompt.length + userContent.length;
  if (totalChars > MAX_PROMPT_CHARS) {
    return badRequest(
      `Prompt is ${totalChars} characters, above the ${MAX_PROMPT_CHARS} limit. ` +
        "Reduce the attached workspace context or use a narrower AI mode.",
      413,
    );
  }

  const requested = (body.model ?? DEFAULT_MODEL).toString();
  const model = ALLOWED_MODELS[requested];
  if (!model) {
    return badRequest(
      `Model "${requested}" is not allowed. Available: ${Object.keys(ALLOWED_MODELS).join(", ")}.`,
    );
  }

  const temperature = clamp(typeof body.temperature === "number" ? body.temperature : 0.2, 0, 2);
  const maxOutputTokens = clamp(
    typeof body.maxOutputTokens === "number" ? body.maxOutputTokens : 4096,
    64,
    MAX_OUTPUT_TOKENS_CEILING,
  );

  const started = Date.now();

  if (!body.stream) {
    try {
      const response = await ai.generate({
        model,
        system: systemPrompt,
        prompt: userContent,
        config: { temperature, maxOutputTokens },
      });
      const text = typeof response.text === "string" ? response.text : (response.text ?? "");
      const usage = response.usage as
        | { inputTokens?: number; outputTokens?: number }
        | undefined;
      return new Response(
        JSON.stringify({
          text,
          model: requested,
          usage: usage
            ? { inputTokens: usage.inputTokens ?? null, outputTokens: usage.outputTokens ?? null }
            : null,
          finishReason: (response.finishReason as string | undefined) ?? null,
          elapsedMs: Date.now() - started,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    } catch (error) {
      return new Response(
        JSON.stringify({
          error: `Model call failed: ${(error as Error).message}`,
          model: requested,
          elapsedMs: Date.now() - started,
        }),
        { status: 502, headers: { "Content-Type": "application/json" } },
      );
    }
  }

  // -------------------------------------------------------------------
  // Streaming mode
  // -------------------------------------------------------------------
  const encoder = new TextEncoder();
  const writerRef: { write: (chunk: string) => void; close: () => void } = {
    write: () => {},
    close: () => {},
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          // Client disconnected mid-stream; the abort handler below stops us.
        }
      };
      writerRef.write = write;
      writerRef.close = () => {
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      };

      const onAbort = () => {
        write(`event: error\ndata: ${JSON.stringify({ error: "Client aborted the stream." })}\n\n`);
        writerRef.close();
      };
      request.signal.addEventListener("abort", onAbort, { once: true });

      try {
        write(`event: start\ndata: ${JSON.stringify({ model: requested })}\n\n`);

        const generation = await ai.generateStream({
          model,
          system: systemPrompt,
          prompt: userContent,
          config: { temperature, maxOutputTokens },
        });

        let full = "";
        for await (const chunk of generation.stream) {
          const piece = typeof chunk.text === "string" ? chunk.text : "";
          if (!piece) continue;
          full += piece;
          write(`event: delta\ndata: ${JSON.stringify({ text: piece })}\n\n`);
        }

        const usage = generation.usage as { inputTokens?: number; outputTokens?: number } | undefined;
        write(
          `event: done\ndata: ${JSON.stringify({
            text: full,
            model: requested,
            usage: usage
              ? { inputTokens: usage.inputTokens ?? null, outputTokens: usage.outputTokens ?? null }
              : null,
            elapsedMs: Date.now() - started,
          })}\n\n`,
        );
      } catch (error) {
        write(
          `event: error\ndata: ${JSON.stringify({
            error: `Model stream failed: ${(error as Error).message}`,
            model: requested,
            elapsedMs: Date.now() - started,
          })}\n\n`,
        );
      } finally {
        request.signal.removeEventListener("abort", onAbort);
        writerRef.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // Tell nginx not to buffer, so deltas actually stream.
      "X-Accel-Buffering": "no",
    },
  });
}

export async function GET(): Promise<Response> {
  return new Response(
    JSON.stringify({
      route: "/api/code/ai",
      method: "POST",
      models: Object.keys(ALLOWED_MODELS),
      defaultModel: DEFAULT_MODEL,
      limits: { maxPromptChars: MAX_PROMPT_CHARS, maxOutputTokens: MAX_OUTPUT_TOKENS_CEILING },
      streaming: { protocol: "SSE", events: ["start", "delta", "done", "error"] },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.max(min, Math.min(max, value));
}
