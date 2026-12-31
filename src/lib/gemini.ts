export type GeminiMessage = {
  role: "user" | "model";
  text: string;
};

type GenerateGeminiTextOptions = {
  systemInstruction: string;
  messages: GeminiMessage[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export async function generateGeminiText({
  systemInstruction,
  messages,
}: GenerateGeminiTextOptions): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is required to generate AI responses.");
  }

  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemInstruction }],
        },
        contents: messages.map((message) => ({
          role: message.role,
          parts: [{ text: message.text }],
        })),
      }),
    },
  );

  if (!response.ok) {
    const details = await response.text();
    throw new Error(
      `Gemini API request failed with status ${response.status}: ${details}`,
    );
  }

  const result: unknown = await response.json();
  if (!isRecord(result) || !Array.isArray(result.candidates)) {
    throw new Error("Gemini API returned an invalid response.");
  }

  const candidate = result.candidates[0];
  if (!isRecord(candidate) || !isRecord(candidate.content)) {
    throw new Error("Gemini API returned no text content.");
  }

  const parts = candidate.content.parts;
  if (!Array.isArray(parts)) {
    throw new Error("Gemini API returned no text content.");
  }

  const text = parts
    .filter(isRecord)
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("")
    .trim();

  if (!text) {
    throw new Error("Gemini API returned no text content.");
  }

  return text;
}
