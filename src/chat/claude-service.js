"use strict";

// src/chat/claude-service.js — Talks to the Claude API for Ericito's chat.
//
// One single, never-ending conversation, shared with the owner's partner when
// this desktop is linked to an account: the partner's messages (rol
// PARTNER_ROLE, roles.js) ride along on the owner's side wrapped in
// <pareja>…</pareja>. Each request carries:
//   system   persona (with the espacio's names, getNames) + perfil.md + saved
//            memories + summary of old messages
//   messages the most recent messages verbatim (older ones live in the summary)
//
// Only text is stored per turn (no thinking blocks), so the history is plain
// and rebuilding the system prompt when a memory changes is always valid.
// Within one turn, tool rounds (saving / deleting memories) replay the full
// assistant content unchanged.

const Anthropic = require("@anthropic-ai/sdk").default;
const { EMOTIONS, buildSystemPrompt, people } = require("./persona");
const { PARTNER_ROLE } = require("./roles");

const DEFAULT_MODEL = "claude-opus-5-5";
const DEFAULT_EFFORT = "low";       // chat replies; raise in config.json if wanted
const MAX_TOKENS = 8000;            // short chat bubbles + thinking headroom
const MAX_TOOL_ROUNDS = 4;
const WINDOW_MAX = 60;              // unsummarized messages before compacting
const WINDOW_KEEP = 30;             // messages kept verbatim after compacting
const MAX_MEMORY_CHARS = 400;

const TOOLS = [
  {
    name: "guardar_recuerdo",
    description:
      "Guarda un recuerdo a largo plazo sobre la persona con quien conversas para tenerlo presente en futuras conversaciones. " +
      "Llámala cuando te cuente algo nuevo e importante de su vida: su nombre, gustos, planes, fechas, personas " +
      "cercanas, cómo le fue en algo que te había contado. No guardes lo que ya está en su perfil o en tus recuerdos.",
    input_schema: {
      type: "object",
      properties: {
        recuerdo: {
          type: "string",
          description: "El recuerdo en una frase corta en tercera persona, por ejemplo: 'Le encantan los girasoles amarillos'.",
        },
      },
      required: ["recuerdo"],
      additionalProperties: false,
    },
    eager_input_streaming: true,
  },
  {
    name: "borrar_recuerdo",
    description:
      "Borra un recuerdo que ya no es cierto, usando su número de la lista <recuerdos>. " +
      "Llámala cuando te corrija o cambie algo que tenías guardado.",
    input_schema: {
      type: "object",
      properties: {
        numero: { type: "integer", description: "Número del recuerdo en la lista <recuerdos>." },
      },
      required: ["numero"],
      additionalProperties: false,
    },
    eager_input_streaming: true,
  },
];

const SUMMARY_SYSTEM =
  "Eres el cuaderno de memoria de una mascota virtual que conversa a diario con quien usa la computadora. " +
  "Recibes el resumen que ya existía y un tramo nuevo de la conversación, y escribes el resumen actualizado " +
  "en español, en prosa breve (máximo 350 palabras). Conserva lo que sirve para seguir conversando con cariño: " +
  "lo que le contaron de su vida, cómo se han sentido, planes y fechas, temas pendientes, bromas internas y " +
  "promesas que la mascota hizo. Prioriza lo reciente y omite saludos y charla trivial. Escribe solo el resumen.";

const stampFormat = new Intl.DateTimeFormat("es", {
  weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit",
});

function stamp(iso) {
  try { return stampFormat.format(new Date(iso)); } catch { return iso; }
}

function supportsServerFallbacks(model) {
  return /^claude-(opus-5|fable-5|sonnet-5-5)/.test(model);
}

// Leading "[emoción]" tag → { emotion, rest }. Unknown tags stay as text.
function splitEmotion(raw) {
  const match = /^\s*\[([a-záéíóúñ]+)\]\s*/i.exec(raw);
  if (match && EMOTIONS.includes(match[1].toLowerCase())) {
    return { emotion: match[1].toLowerCase(), rest: raw.slice(match[0].length) };
  }
  return { emotion: null, rest: raw };
}

// Photos sent in the chat go to Claude as images (the 480 px copy), but only
// the most recent ones from the last day; older ones become a "[foto]" note,
// so old photos don't ride along (and cost tokens) on every turn. Built once
// per turn, so the window never shifts between tool rounds.
const MAX_IMAGES = 6;
const IMAGE_WINDOW_MS = 24 * 60 * 60 * 1000;

function toApiMessages(stored, readPhoto = () => null, now = Date.now()) {
  const out = [];
  const push = (role, text, image = null) => {
    const blocks = image
      ? [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: image } }, { type: "text", text }]
      : [{ type: "text", text }];
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  const recent = (m) => now - Date.parse(m.fecha) < IMAGE_WINDOW_MS;
  const seen = new Set(stored.filter((m) => m.foto && recent(m)).slice(-MAX_IMAGES).map((m) => m.id));
  for (const m of stored) {
    const at = `[${stamp(m.fecha)}]`;
    const buf = m.foto && seen.has(m.id) ? readPhoto(m.foto.key) : null;
    const image = buf ? buf.toString("base64") : null;
    const text = m.foto ? `${image ? "(mandó esta foto)" : "[foto]"}${m.texto ? ` ${m.texto}` : ""}` : m.texto;
    if (m.rol === "ella" && m.web) push("user", `${at} <web>${text}</web>`, image);
    else if (m.rol === "ella") push("user", `${at} ${text}`, image);
    else if (m.rol === PARTNER_ROLE) push("user", `${at} <pareja>${text}</pareja>`, image);
    else if (m.rol === "evento") push("user", `${at} <evento>${m.texto}</evento>`);
    else if (m.rol === "erizo" && m.raw) push("assistant", m.raw);
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

// After a mid-output fallback, blocks of the declined attempt that precede the
// last `fallback` block are not echoed back (text blocks are kept).
function echoableContent(content) {
  let lastFallback = -1;
  content.forEach((b, i) => { if (b.type === "fallback") lastFallback = i; });
  if (lastFallback < 0) return content;
  return content.filter((b, i) => i >= lastFallback || b.type === "text");
}

function classifyError(err) {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return "api_key";
  if (err instanceof Anthropic.RateLimitError) return "saturado";
  if (err instanceof Anthropic.APIConnectionError) return "sin_conexion";
  if (err instanceof Anthropic.InternalServerError) return "saturado";
  if (err instanceof Anthropic.APIError && err.status === 529) return "saturado";
  if (err instanceof Anthropic.BadRequestError && /credit|balance|billing/i.test(err.message)) return "sin_saldo";
  return "error";
}

// getNames() → the espacio's names (partner-link's `nombres`), or null when not linked.
function createClaudeService({ store, loadProfile, onEvent, getNames = () => null }) {
  let busy = false;
  let abort = null;
  let compacting = null;

  const settings = () => {
    const cfg = store.getConfig();
    return {
      model: typeof cfg.modelo === "string" && cfg.modelo ? cfg.modelo : DEFAULT_MODEL,
      effort: typeof cfg.esfuerzo === "string" && cfg.esfuerzo ? cfg.esfuerzo : DEFAULT_EFFORT,
    };
  };

  function withFallbacks(params) {
    if (!supportsServerFallbacks(params.model)) return params;
    return { ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
  }

  function windowMessages() {
    const { resumidosHasta } = store.getSummary();
    return store.getMessages().slice(resumidosHasta);
  }

  function runTool(block) {
    const input = block.input && typeof block.input === "object" ? block.input : null;
    if (block.name === "guardar_recuerdo") {
      const text = input && typeof input.recuerdo === "string" ? input.recuerdo.trim() : "";
      if (!text || text.length > MAX_MEMORY_CHARS) {
        return { type: "tool_result", tool_use_id: block.id, is_error: true, content: JSON.stringify({ INVALID_JSON: JSON.stringify(block.input) }) };
      }
      store.addMemory(text);
      onEvent({ type: "memory", texto: text });
      return { type: "tool_result", tool_use_id: block.id, content: `Guardado como recuerdo #${store.getMemories().length}.` };
    }
    if (block.name === "borrar_recuerdo") {
      const numero = input && Number.isInteger(input.numero) ? input.numero : NaN;
      const removed = Number.isInteger(numero) ? store.removeMemory(numero) : null;
      if (!removed) {
        return { type: "tool_result", tool_use_id: block.id, is_error: true, content: "No existe un recuerdo con ese número." };
      }
      return { type: "tool_result", tool_use_id: block.id, content: `Borrado: "${removed.texto}".` };
    }
    return { type: "tool_result", tool_use_id: block.id, is_error: true, content: `Herramienta desconocida: ${block.name}` };
  }

  // Streams one reply. Emits: start, emotion, delta, memory, done | error.
  async function runTurn() {
    const apiKey = store.getApiKey();
    if (!apiKey) {
      onEvent({ type: "error", code: "api_key" });
      return;
    }
    if (compacting) await compacting;

    busy = true;
    abort = new AbortController();
    onEvent({ type: "start" });

    const { model, effort } = settings();
    const client = new Anthropic({ apiKey, maxRetries: 2, timeout: 120000 });
    const system = buildSystemPrompt({
      profile: loadProfile(),
      memories: store.getMemories(),
      summary: store.getSummary().resumen,
      names: getNames(),
    });
    const messages = toApiMessages(windowMessages(), (key) => store.readPhoto(key, "mini"));

    let raw = "";          // whole reply as the model wrote it (incl. mood tag)
    let shownLength = 0;   // chars of the visible text already sent to the UI
    let emotion = null;
    let emotionResolved = false;
    let refused = false;

    const flushVisible = (final) => {
      if (!emotionResolved) {
        const trimmed = raw.trimStart();
        const undecided = trimmed.startsWith("[") && !trimmed.includes("]") && trimmed.length < 16;
        if (undecided && !final) return;
        const split = splitEmotion(raw);
        emotion = split.emotion;
        emotionResolved = true;
        if (emotion) onEvent({ type: "emotion", name: emotion });
      }
      const visible = emotion ? splitEmotion(raw).rest : raw;
      if (visible.length > shownLength) {
        onEvent({ type: "delta", text: visible.slice(shownLength) });
        shownLength = visible.length;
      }
    };

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        let roundStarted = false;
        const stream = client.beta.messages.stream(withFallbacks({
          model,
          max_tokens: MAX_TOKENS,
          system,
          tools: TOOLS,
          messages,
          output_config: { effort },
          cache_control: { type: "ephemeral" },
        }), { signal: abort.signal });

        stream.on("text", (delta) => {
          if (!roundStarted && raw && !/\s$/.test(raw)) raw += " ";
          roundStarted = true;
          raw += delta;
          flushVisible(false);
        });

        const message = await stream.finalMessage();

        if (message.stop_reason === "refusal") {
          refused = true;
          break;
        }
        const toolUses = message.content.filter((b) => b.type === "tool_use");
        if (message.stop_reason !== "tool_use" || toolUses.length === 0) break;

        messages.push({ role: "assistant", content: echoableContent(message.content) });
        messages.push({ role: "user", content: toolUses.map(runTool) });
      }
    } catch (err) {
      busy = false;
      abort = null;
      if (err instanceof Anthropic.APIUserAbortError) return;
      const code = classifyError(err);
      console.warn("Erizo chat: error de la API:", code, err && err.message);
      onEvent({ type: "error", code, message: err && err.message });
      return;
    }

    flushVisible(true);
    let visible = (emotion ? splitEmotion(raw).rest : raw).trim();
    if (refused) {
      visible = "Mmm… de eso prefiero no hablar 🦔💭 ¿Me cuentas otra cosita?";
      raw = visible;
      emotion = "pensativo";
      onEvent({ type: "emotion", name: emotion });
    }
    if (!visible) visible = "🦔💕";

    const saved = store.addMessage({ rol: "erizo", texto: visible, raw: raw.trim() || visible, animo: emotion || undefined });
    busy = false;
    abort = null;
    onEvent({ type: "done", message: saved });
    maybeCompact(client, model);
  }

  // Summarize the oldest messages once the verbatim window gets long.
  function maybeCompact(client, model) {
    const all = store.getMessages();
    const { resumen, resumidosHasta } = store.getSummary();
    if (all.length - resumidosHasta <= WINDOW_MAX || compacting) return;

    let cut = all.length - WINDOW_KEEP;
    while (cut < all.length && all[cut].rol === "erizo") cut++;
    const chunk = all.slice(resumidosHasta, cut).filter((m) => m.texto && !m.error);
    if (!chunk.length) return;

    const { pet, me, partner } = people(getNames());
    const who = (m) => `${{ ella: me || "Quien usa la compu", erizo: pet, [PARTNER_ROLE]: partner || "Su pareja" }[m.rol] || "Aviso de la app"}${m.web ? " (por la web)" : ""}`;
    const transcript = chunk.map((m) => `${who(m)} (${stamp(m.fecha)}): ${m.foto ? "[foto] " : ""}${m.texto}`).join("\n");

    compacting = client.beta.messages.create(withFallbacks({
      model,
      max_tokens: 4000,
      system: SUMMARY_SYSTEM,
      output_config: { effort: "low" },
      messages: [{
        role: "user",
        content: `<resumen_anterior>\n${resumen || "(todavía no hay)"}\n</resumen_anterior>\n\n<conversacion_nueva>\n${transcript}\n</conversacion_nueva>`,
      }],
    }))
      .then((res) => {
        const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
        if (res.stop_reason !== "refusal" && text) store.setSummary(text, cut);
      })
      .catch((err) => console.warn("Erizo chat: no pude resumir la conversación:", err && err.message))
      .finally(() => { compacting = null; });
  }

  // reply: false while the partner answers her (web toggle): the message
  // joins the conversation and Ericito stays quiet. foto: a photo already in
  // the photo cache ({ key, ancho, alto }); the text is then optional.
  function send(texto, { reply = true, foto = null } = {}) {
    const text = typeof texto === "string" ? texto.trim() : "";
    if (!text && !foto) return { ok: false, error: "vacio" };
    if (busy && reply) return { ok: false, error: "ocupado" };
    const msg = store.addMessage({ rol: "ella", texto: text.slice(0, 8000), ...(foto ? { foto } : {}) });
    if (reply) runTurn();
    return { ok: true, message: msg };
  }

  // Re-run the last turn after an error (her message is already stored).
  function retry() {
    if (busy) return { ok: false, error: "ocupado" };
    runTurn();
    return { ok: true };
  }

  // App event (not shown in the chat), e.g. she opened the chat today.
  function notify(texto) {
    if (busy) return { ok: false, error: "ocupado" };
    store.addMessage({ rol: "evento", texto });
    runTurn();
    return { ok: true };
  }

  function cancel() {
    if (abort) abort.abort();
  }

  return { send, retry, notify, cancel, isBusy: () => busy, settings };
}

module.exports = { createClaudeService, splitEmotion, toApiMessages, DEFAULT_MODEL };
