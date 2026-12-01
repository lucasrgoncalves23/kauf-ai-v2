import { buildPrescriptionPrompt } from "@/app/lib/prompts";
import { verifyClinicPin } from "@/app/lib/auth";
import { getAnthropicClient, friendlyAiError, MODEL, NO_THINKING, streamToSSE } from "@/app/lib/anthropic";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: Request) {
  const auth = verifyClinicPin(req);
  if (!auth.ok) return auth.response;

  const client = getAnthropicClient();
  if (!client) {
    return Response.json({ error: "Missing API Key" }, { status: 500 });
  }

  try {
    const { conduta, patientName } = await req.json();

    if (!conduta) {
      return Response.json({ error: "Conduta não fornecida" }, { status: 400 });
    }

    const stream = client.messages.stream(
      {
        model: MODEL,
        max_tokens: 8192,
        ...NO_THINKING,
        messages: [{ role: "user", content: buildPrescriptionPrompt(conduta, patientName) }],
      },
      { signal: req.signal }
    );

    return streamToSSE(stream);
  } catch (err: any) {
    return Response.json({ error: friendlyAiError(err) }, { status: 500 });
  }
}
