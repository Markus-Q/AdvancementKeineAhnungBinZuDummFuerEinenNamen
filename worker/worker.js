// Cloudflare Worker (Free-Plan). Hält den Gemini-Key und lässt nur den Besitzer durch.
// Einstellungen (Settings -> Variables):
//   GEMINI_API_KEY      (Secret)
//   FIREBASE_PROJECT_ID (Text)  z. B. mein-projekt-123
//   ALLOWED_EMAIL       (Text)  zerenmax@gmail.com,scherber.philipp1@gmail.com (Komma-getrennt)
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

async function geminiAny(models, key, body, hooks = {}) {
  let last = new Error("Kein passendes Modell gefunden");
  if (!models.length) throw last;
  for (const m of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (hooks.onTry) hooks.onTry(m, attempt);
      try { return await gemini(m, key, body); }
      catch (e) {
        last = e;
        if (hooks.errors) hooks.errors.push(e.message);
        if (hooks.onFail) hooks.onFail(m, e);
        if (e.status === 503 && attempt === 0) { await new Promise((r) => setTimeout(r, 800)); continue; }
        break;
      }
    }
  }
  throw last;
}

// ---------- Anweisungen an die KIs ----------
const APP_CONTEXT =
  `Du arbeitest für die private Webapp "Real Life Advancements". Die App überträgt das Fortschrittssystem von Minecraft ` +
  `(Advancements) auf das echte Leben: Der Besitzer trägt ein, was er im echten Leben erlebt oder geschafft hat, ` +
  `und bekommt dafür ein Advancement wie im Spiel: kurzer Titel, eine Zeile Bedingung, XP und ein Item-Icon. ` +
  `Die Einträge sind persönliche Erinnerungen, oft alltäglich oder lustig, manchmal groß. Mach nichts schlechter oder größer, als es ist.`;

function buildTextPrompt(keyword, history, challenge) {
  const ch = challenge
    ? "Das ist eine Selbst-Challenge: Der Besitzer will sie innerhalb der nächsten 24 Stunden erledigen. Formuliere die Beschreibung als klare, überprüfbare Aufgabe im Imperativ, die in 24 Stunden machbar ist. Vergib XP nach Schwierigkeit.\n\n"
    : "";
  const hist = history.length
    ? `\nBisherige Einträge des Besitzers (neueste zuerst, Titel mit XP). Vergib XP im Vergleich dazu stimmig ` +
      `und wiederhole keine Titel:\n` + history.map((h) => `- ${h.title} (${h.xp} XP)`).join("\n") + "\n"
    : "";
  return (
    APP_CONTEXT + `\n\n` +
    ch + `Aufgabe: Erstelle das Advancement für diesen Eintrag: "${keyword}"\n\n` +
    `Stil (wie die Texte im Spiel): trocken, knapp, leicht ironisch, ohne Ausrufezeichen-Flut und ohne Emojis. ` +
    `Der Titel ist ein kleines Wortspiel oder eine Anspielung, KEINE Wiederholung der Eingabe. ` +
    `Die Beschreibung nennt die Bedingung in einem Satz im Imperativ ("Mache ...", "Schaffe ...", "Finde ..."). ` +
    `Erfinde keine Details, die nicht in der Eingabe stehen.\n\n` +
    `Beispiele:\n` +
    `Eingabe: "Zum ersten Mal Sushi gemacht" -> title "Rollende Steine", description "Rolle Reis und Fisch zu etwas Essbarem.", xp 34, imagePrompt "a sushi roll with a slice of salmon"\n` +
    `Eingabe: "Marathon gelaufen" -> title "Langer Atem", description "Lege 42 Kilometer zu Fuß zurück.", xp 188, imagePrompt "a pair of worn running shoes"\n` +
    `Eingabe: "Socken sortiert" -> title "Paarweise glücklich", description "Finde zu jeder Socke ihr Gegenstück.", xp 11, imagePrompt "two matching socks"\n` +
    hist + `\n` +
    `Antworte als JSON mit genau diesen Feldern:\n` +
    `- title: deutscher Titel, max. 28 Zeichen\n` +
    `- description: deutscher Satz, max. 90 Zeichen\n` +
    `- xp: ganze Zahl von 10 bis 200 nach Aufwand, Seltenheit, Dauer und Mut. Nutze die ganze Skala und vermeide runde Standardwerte. ` +
    `Alltägliches 10-45 (z. B. 12, 17, 23, 38), Besonderes 50-115 (z. B. 55, 68, 82, 97), ` +
    `Seltenes oder Schweres 120-200 (z. B. 125, 148, 173, 200)\n` +
    `- imagePrompt: englische Beschreibung EINES einzelnen Gegenstands, der das Erlebnis symbolisiert, wie ein Minecraft-Item ` +
    `(max. 15 Wörter, keine Personen, kein Text)`
  );
}

const buildImagePrompt = (subject) =>
  `Pixel art game item icon of ${subject}. ` +
  `Single object, extreme close-up, fills 85 percent of the canvas, centered, bold chunky pixels, ` +
  `16-bit Minecraft inventory style, thick black outline, flat bright colors with simple shading, ` +
  `solid dark gray (#2b2b2b) background, no shadow, no text, no frame, no people, no hands.`;

function cleanHistory(h) {
  if (!Array.isArray(h)) return [];
  return h.slice(0, 20).map((x) => ({
    title: String((x && x.title) || "").slice(0, 60),
    xp: Math.min(200, Math.max(10, Math.round(Number(x && x.xp)) || 10)),
  })).filter((x) => x.title);
}

// ---------- Hauptablauf (sendet Statusmeldungen über emit) ----------
async function generateAll({ keyword, mode, imagePromptIn, history, challenge }, env, emit) {
  const key = env.GEMINI_API_KEY;
  const fail = (msg, status = 502) => { const e = new Error(msg); e.status = status; return e; };

  let models;
  try { models = await discoverModels(key); }
  catch (e) { throw fail("Modellliste fehlgeschlagen: " + e.message); }

  const result = { image: null };
  let subject = imagePromptIn || keyword;

  // 1) Text-KI
  if (mode !== "image") {
    const prompt = buildTextPrompt(keyword, history, challenge);
    const t0 = Date.now();
    emit({ type: "lane", lane: "text", state: "start", prompt, model: models.text[0] || "?" });
    let meta;
    try {
      const out = await geminiAny(models.text, key, {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 1.0 },
      }, {
        onTry: (m, attempt) => emit({ type: "lane", lane: "text", state: "try", model: m, attempt }),
        onFail: (m, e) => emit({ type: "lane", lane: "text", state: "retry", model: m, note: e.message }),
      });
      meta = JSON.parse(out.candidates[0].content.parts.map((p) => p.text || "").join(""));
    } catch (e) {
      emit({ type: "lane", lane: "text", state: "fail", note: e.message });
      throw fail("Text-Erzeugung fehlgeschlagen: " + e.message);
    }
    const xp = Math.min(200, Math.max(10, Math.round(Number(meta.xp)) || 10));
    result.title = String(meta.title || keyword).slice(0, 40);
    result.description = String(meta.description || "").slice(0, 140);
    result.xp = xp;
    result.frame = xp < 50 ? "task" : xp < 120 ? "goal" : "challenge";
    subject = String(meta.imagePrompt || keyword).slice(0, 300);
    emit({
      type: "lane", lane: "text", state: "done", ms: Date.now() - t0,
      output: { title: result.title, description: result.description, xp, imagePrompt: subject },
    });
  }
  result.imagePrompt = subject.slice(0, 300);
  if (mode === "text") return result;

  // 2) Bild-KI: erst Cloudflare Workers AI (kostenlos), dann Gemini
  const style = buildImagePrompt(result.imagePrompt);
  const imgErrors = [];
  const t1 = Date.now();
  if (env.AI) {
    const engines = [
      { name: "Cloudflare FLUX.2 klein (Workers AI)", model: "@cf/black-forest-labs/flux-2-klein-4b", multipart: true },
      { name: "Cloudflare FLUX.1 schnell (Workers AI)", model: "@cf/black-forest-labs/flux-1-schnell", multipart: false },
    ];
    for (const eng of engines) {
      if (result.image) break;
      emit({ type: "lane", lane: "image", state: imgErrors.length ? "retry" : "start", engine: eng.name, prompt: style, note: imgErrors[imgErrors.length - 1] || "" });
      try {
        let input;
        if (eng.multipart) {
          const form = new FormData();
          form.append("prompt", style);
          form.append("width", "512");
          form.append("height", "512");
          const fr = new Response(form);
          input = { multipart: { body: fr.body, contentType: fr.headers.get("content-type") } };
        } else {
          input = { prompt: style, steps: 6 };
        }
        const r = await env.AI.run(eng.model, input);
        if (r && r.image) result.image = `data:image/jpeg;base64,${r.image}`;
        else imgErrors.push(eng.model.split("/").pop() + ": kein Bild");
      } catch (e) { imgErrors.push(eng.model.split("/").pop() + ": " + e.message); }
    }
  } else {
    imgErrors.push("Workers AI nicht verbunden (Binding AI fehlt)");
  }
  if (!result.image) {
    emit({ type: "lane", lane: "image", state: "retry", engine: "Gemini", prompt: style, note: imgErrors[0] || "" });
    try {
      const out = await geminiAny(models.image, key, {
        contents: [{ role: "user", parts: [{ text: style }] }],
        generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
      }, {
        errors: imgErrors,
        onTry: (m) => emit({ type: "lane", lane: "image", state: "try", engine: "Gemini " + m }),
      });
      const part = out.candidates[0].content.parts.find((p) => p.inlineData || p.inline_data);
      const d = part && (part.inlineData || part.inline_data);
      if (d && d.data) result.image = `data:${d.mimeType || d.mime_type || "image/png"};base64,${d.data}`;
    } catch (e) { imgErrors.push(e.message); }
  }
  if (result.image) emit({ type: "lane", lane: "image", state: "done", ms: Date.now() - t1 });
  else {
    result.imageError = imgErrors.slice(0, 4).join(" | ");
    emit({ type: "lane", lane: "image", state: "fail", note: result.imageError });
  }
  return result;
}

export default {
  async fetch(request, env, ctx) {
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

    // Nur der Besitzer
    let user;
    try {
      const auth = request.headers.get("Authorization") || "";
      user = await verifyFirebaseToken(auth.replace(/^Bearer /, ""), env);
    } catch (e) {
      return json({ error: "unauthorized" }, 401);
    }
    const allowed = String(env.ALLOWED_EMAIL).split(",").map((x) => x.trim().toLowerCase());
    if (!allowed.includes(String(user.email || "").toLowerCase()) || user.email_verified !== true) return json({ error: "forbidden" }, 403);

    let body = {};
    try { body = await request.json(); } catch {}
    const keyword = String(body.keyword || "").trim().slice(0, 200);
    if (!keyword) return json({ error: "Stichwort fehlt" }, 400);
    const args = {
      keyword,
      // mode: "all" (Standard) | "text" (nur Text neu) | "image" (nur Bild neu)
      mode: ["text", "image"].includes(body.mode) ? body.mode : "all",
      imagePromptIn: String(body.imagePrompt || "").slice(0, 300),
      history: cleanHistory(body.history),
      challenge: body.challenge === true,
    };

    // Ohne Stream: ein einzelnes JSON am Ende
    if (body.stream !== true) {
      try { return json(await generateAll(args, env, () => {})); }
      catch (e) { return json({ error: e.message }, e.status || 502); }
    }

    // Mit Stream: jede Zeile ist ein JSON-Ereignis (Live-Status der KIs)
    const enc = new TextEncoder();
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const emit = (o) => { writer.write(enc.encode(JSON.stringify(o) + "\n")).catch(() => {}); };
    ctx.waitUntil((async () => {
      try { emit({ type: "result", data: await generateAll(args, env, emit) }); }
      catch (e) { emit({ type: "error", error: e.message }); }
      finally { await writer.close().catch(() => {}); }
    })());
    return new Response(readable, { headers: { ...cors, "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
  },
};
