// Cloudflare Worker (Free-Plan). Hält den Gemini-Key und lässt nur den Besitzer durch.
// Einstellungen (Settings -> Variables):
//   GEMINI_API_KEY      (Secret)
//   FIREBASE_PROJECT_ID (Text)  z. B. mein-projekt-123
//   ALLOWED_EMAIL       (Text)  zerenmax@gmail.com
//   ALLOWED_ORIGIN      (Text)  https://markus-q.github.io

// Modelle werden dynamisch bei Google abgefragt (siehe discoverModels).
const API = "https://generativelanguage.googleapis.com/v1beta/models";
const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

const b64urlToBytes = (s) => {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
};
const b64urlToJson = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function verifyFirebaseToken(token, env) {
  const [h, p, sig] = token.split(".");
  if (!h || !p || !sig) throw new Error("bad token");
  const header = b64urlToJson(h);
  const payload = b64urlToJson(p);
  if (header.alg !== "RS256") throw new Error("alg");

  const jwks = await (await fetch(JWKS_URL, { cf: { cacheTtl: 3600, cacheEverything: true } })).json();
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("kid");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(sig), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error("signature");

  const now = Math.floor(Date.now() / 1000);
  if (payload.exp < now || payload.iat > now + 60) throw new Error("expired");
  if (payload.aud !== env.FIREBASE_PROJECT_ID) throw new Error("aud");
  if (payload.iss !== `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`) throw new Error("iss");
  if (!payload.sub) throw new Error("sub");
  return payload;
}

async function gemini(model, key, body) {
  const res = await fetch(`${API}/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(body),
  });
  if (!res.ok) { const err = new Error(`Gemini ${model} ${res.status}`); err.status = res.status; throw err; }
  return res.json();
}

let modelCache = null;
async function discoverModels(key) {
  if (modelCache && Date.now() - modelCache.t < 3600000) return modelCache;
  const res = await fetch(`${API}?pageSize=200`, { headers: { "x-goog-api-key": key } });
  if (!res.ok) throw new Error("Modellliste " + res.status);
  const all = (await res.json()).models || [];
  const ok = all.filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"));
  const ver = (n) => { const m = n.match(/gemini-(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; };
  const names = ok.map((m) => m.name.replace(/^models\//, ""));
  const byNewest = (a, b) => ver(b) - ver(a) || a.length - b.length;
  const text = names.filter((n) => /^gemini-[\d.]+-flash(-lite)?$/.test(n)).sort(byNewest);
  const textFallback = names
    .filter((n) => /flash/.test(n) && !/image|tts|live|audio|embed|thinking|preview|exp/.test(n))
    .sort(byNewest);
  const image = names.filter((n) => /image/.test(n) && !/imagen/.test(n)).sort(byNewest);
  modelCache = { t: Date.now(), text: [...new Set([...text, ...textFallback])], image };
  return modelCache;
}

async function geminiAny(models, key, body, errors) {
  let last = new Error("Kein passendes Modell gefunden");
  if (!models.length) throw last;
  for (const m of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return await gemini(m, key, body); }
      catch (e) {
        last = e;
        if (errors) errors.push(e.message);
        if (e.status === 503 && attempt === 0) { await new Promise((r) => setTimeout(r, 800)); continue; }
        break;
      }
    }
  }
  throw last;
}

const toB64 = (buf) => {
  let s = ""; const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

export default {
  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN,
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin",
    };
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json" } });

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "POST") return json({ error: "method" }, 405);
    if (request.headers.get("Origin") !== env.ALLOWED_ORIGIN) return json({ error: "origin" }, 403);

    // 1) Nur der Besitzer
    let user;
    try {
      const auth = request.headers.get("Authorization") || "";
      user = await verifyFirebaseToken(auth.replace(/^Bearer /, ""), env);
    } catch (e) {
      return json({ error: "unauthorized" }, 401);
    }
    if (user.email !== env.ALLOWED_EMAIL || user.email_verified !== true) return json({ error: "forbidden" }, 403);

    let keyword = "";
    try { keyword = String((await request.json()).keyword || "").trim().slice(0, 200); } catch {}
    if (!keyword) return json({ error: "Stichwort fehlt" }, 400);

    const key = env.GEMINI_API_KEY;

    let models;
    try { models = await discoverModels(key); }
    catch (e) { return json({ error: "Modellliste fehlgeschlagen: " + e.message }, 502); }

    // 2) Text
    const prompt =
      `Erstelle ein Minecraft-Advancement für ein Erlebnis im echten Leben: "${keyword}".\n` +
      `Antworte als JSON mit den Feldern:\n` +
      `- title: kurzer deutscher Titel, max. 28 Zeichen, im Minecraft-Stil\n` +
      `- description: ein deutscher Satz, max. 90 Zeichen, trocken-witzig wie Minecraft\n` +
      `- frame: "task" (Alltägliches), "goal" (Besonderes) oder "challenge" (richtig schwer/selten)\n` +
      `- imagePrompt: englische Beschreibung EINES einzelnen Gegenstands als Icon (max. 20 Wörter)`;
    let meta;
    try {
      const out = await geminiAny(models.text, key, {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.9 },
      });
      meta = JSON.parse(out.candidates[0].content.parts.map((p) => p.text || "").join(""));
    } catch (e) {
      return json({ error: "Text-Erzeugung fehlgeschlagen: " + e.message }, 502);
    }

    const result = {
      title: String(meta.title || keyword).slice(0, 40),
      description: String(meta.description || "").slice(0, 140),
      frame: ["task", "goal", "challenge"].includes(meta.frame) ? meta.frame : "task",
      image: null,
    };

    // 3) Bild: erst Gemini, sonst kostenloser Ersatz (Pollinations), sonst ohne Bild
    const style = `Minecraft-style pixel art inventory icon, single object centered, clean pixel edges, dark background, no text: ${meta.imagePrompt || keyword}`;
    const imgErrors = [];
    try {
      const out = await geminiAny(models.image, key, {
        contents: [{ role: "user", parts: [{ text: style }] }],
        generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
      }, imgErrors);
      const part = out.candidates[0].content.parts.find((p) => p.inlineData || p.inline_data);
      const d = part && (part.inlineData || part.inline_data);
      if (d && d.data) result.image = `data:${d.mimeType || d.mime_type || "image/png"};base64,${d.data}`;
      else imgErrors.push("Gemini lieferte kein Bild");
    } catch (e) { imgErrors.push(e.message); }
    if (!result.image) {
      try {
        const r = await fetch(`https://image.pollinations.ai/prompt/${encodeURIComponent(style)}?width=256&height=256&nologo=true`);
        const ct = r.headers.get("content-type") || "";
        if (r.ok && ct.startsWith("image/")) result.image = `data:${ct};base64,${toB64(await r.arrayBuffer())}`;
        else imgErrors.push(`Ersatzdienst ${r.status} ${ct}`);
      } catch (e) { imgErrors.push("Ersatzdienst: " + e.message); }
    }
    if (!result.image) result.imageError = `Bildmodelle: [${models.image.join(", ") || "keine"}] | ` + imgErrors.join(" | ");
    return json(result);
  },
};
