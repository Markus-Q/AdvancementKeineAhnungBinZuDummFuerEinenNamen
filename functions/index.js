const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");

const GEMINI_API_KEY = defineSecret("GEMINI_API_KEY");

// Nur diese E-Mail darf die Function benutzen.
const ALLOWED_EMAIL = "zerenmax@gmail.com";

// Modellnamen hier anpassen, falls sich bei Google etwas ändert.
const TEXT_MODEL = "gemini-3.7-flash";
const IMAGE_MODEL = "gemini-3.1-flash-image";

const API = "https://generativelanguage.googleapis.com/v1beta/models";

async function gemini(model, key, body) {
  const res = await fetch(`${API}/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Gemini ${model} ${res.status}: ${t.slice(0, 300)}`);
  }
  return res.json();
}

exports.generateAdvancement = onCall(
  {
    region: "europe-west3",
    secrets: [GEMINI_API_KEY],
    maxInstances: 2,
    timeoutSeconds: 120,
  },
  async (request) => {
    const token = request.auth && request.auth.token;
    if (!token || token.email !== ALLOWED_EMAIL || token.email_verified !== true) {
      throw new HttpsError("permission-denied", "Nicht erlaubt.");
    }

    const keyword = String((request.data && request.data.keyword) || "").trim().slice(0, 200);
    if (!keyword) throw new HttpsError("invalid-argument", "Stichwort fehlt.");

    const key = GEMINI_API_KEY.value();

    // 1) Text: Titel, Beschreibung, Rahmenart, Bild-Prompt
    const prompt =
      `Erstelle ein Minecraft-Advancement für ein Erlebnis im echten Leben: "${keyword}".\n` +
      `Antworte als JSON mit den Feldern:\n` +
      `- title: kurzer deutscher Titel, max. 28 Zeichen, im Minecraft-Stil (z. B. "Zeit für Sushi")\n` +
      `- description: ein deutscher Satz, max. 90 Zeichen, trocken-witzig wie Minecraft\n` +
      `- frame: "task" (Alltägliches), "goal" (Besonderes) oder "challenge" (richtig schwer/selten)\n` +
      `- imagePrompt: englische Beschreibung EINES einzelnen Gegenstands als Icon (max. 20 Wörter)`;

    let meta;
    try {
      const out = await gemini(TEXT_MODEL, key, {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.9 },
      });
      const txt = out.candidates[0].content.parts.map((p) => p.text || "").join("");
      meta = JSON.parse(txt);
    } catch (e) {
      console.error(e);
      throw new HttpsError("internal", "Text-Erzeugung fehlgeschlagen.");
    }

    const frame = ["task", "goal", "challenge"].includes(meta.frame) ? meta.frame : "task";
    const result = {
      title: String(meta.title || keyword).slice(0, 40),
      description: String(meta.description || "").slice(0, 140),
      frame,
      image: null,
    };

    // 2) Bild (optional – bei Fehler kommt der Eintrag trotzdem ohne Bild zurück)
    try {
      const imgPrompt =
        `Minecraft-style pixel art inventory icon, 32x32 look, single object centered, ` +
        `clean pixel edges, solid dark background, no text: ${meta.imagePrompt || keyword}`;
      const out = await gemini(IMAGE_MODEL, key, {
        contents: [{ role: "user", parts: [{ text: imgPrompt }] }],
        generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
      });
      const part = out.candidates[0].content.parts.find((p) => p.inlineData || p.inline_data);
      const d = part && (part.inlineData || part.inline_data);
      if (d && d.data) result.image = `data:${d.mimeType || d.mime_type || "image/png"};base64,${d.data}`;
    } catch (e) {
      console.error("Bild fehlgeschlagen", e);
    }

    return result;
  }
);
