"use strict";

// src/chat/partner-link.js — Keeps the one shared chat in sync with the
// server (web/server.js), where the owner's partner reads it and writes.
//
// Her messages and Ericito's replies are uploaded (queued in <chat dir>/
// LINK_FILE while offline; idempotent by local id), and the partner's
// messages arrive live over SSE and go into the chat store as rol
// PARTNER_ROLE. The server also says who answers her right now: modo "ia"
// (Ericito) or PARTNER_ID (the partner, switched from the web), so main knows
// whether to call Claude, and which hat the shared web pet is wearing (drawn
// on this Ericito too, kept for offline). The ids are in roles.js.

const path = require("path");
const { OWNER_ID, PARTNER_ID, PARTNER_ROLE, LINK_FILE } = require("./roles");

const STALL_MS = 70000;      // server pings every 25 s
const SAFETY_SYNC_MS = 60000;
const MAX_BACKOFF_MS = 60000;
const MODES = ["ia", PARTNER_ID];

// store:             chat-store (messages get sid/leido once synced)
// onChange:          ({ status, changed }) — connection/mode/unread or synced
//                    local messages (sid, leido, reacciones, photo) changed
// onPartnerMessages: (added, quiet) — the partner's new messages, already
//                    stored; quiet for the first catch-up after install
// onModo:            (modo, live) — live only for a switch heard over SSE
// onPartnerReaction: (message, emoji) — the partner just reacted to one of hers
// onGorro:           (gorro) — the web pet put on another hat (or took it off)
// onApariencia:      (apariencia) — the web pet changed species or colors (or null)
// onEstado:          (estado, antes) — how the shared pet is doing changed: his
//                    meters and whether he sleeps or is sick (null: unknown)
function createPartnerLink({ dir, store, getConfig, onChange, onPartnerMessages, onModo, onPartnerReaction = () => {}, onGorro = () => {}, onApariencia = () => {}, onEricitoTyping = () => {}, onEstado = () => {} }) {
  const file = path.join(dir, LINK_FILE);
  // avisos: which needs she was already told about (main's notifications),
  // so a restart doesn't tell her again while he's still hungry.
  let state = { ultimoId: 0, leidoHasta: 0, modo: "ia", cola: [], gorro: null, apariencia: null, nombres: null, estado: null, avisos: {} };
  // Kept encrypted like the chat history (chat-store.js readPrivateJson), so
  // it's read by load(), once the store is open (after the app is ready:
  // Electron's safeStorage doesn't work before). Until then nothing is saved.
  let loaded = false;
  function load() {
    if (loaded) return;
    loaded = true;
    readSaved();
    firstSync = state.ultimoId === 0;
  }
  function readSaved() {
    try {
      const saved = store.readPrivateJson(file, null);
      if (!saved || typeof saved !== "object") throw new Error("sin estado");
      if (Number.isInteger(saved.ultimoId)) state.ultimoId = saved.ultimoId;
      if (Number.isInteger(saved.leidoHasta)) state.leidoHasta = saved.leidoHasta;
      if (MODES.includes(saved.modo)) state.modo = saved.modo;
      if (Array.isArray(saved.cola)) state.cola = saved.cola;
      state.gorro = cleanHat(saved.gorro);
      state.apariencia = cleanLook(saved.apariencia);
      state.nombres = cleanNames(saved.nombres);
      state.estado = cleanNeeds(saved.estado);
      if (saved.avisos && typeof saved.avisos === "object" && !Array.isArray(saved.avisos)) {
        for (const [k, v] of Object.entries(saved.avisos)) if (v === true) state.avisos[k] = true;
      }
    } catch {}
  }

  let stopped = true;
  let abort = null;
  let connected = false;
  let lastData = 0;
  let stallTimer = null;
  let syncTimer = null;
  let flushing = null;
  let firstSync = state.ultimoId === 0;
  let wake = null; // ends the wait before the next connection try

  const save = () => { if (loaded) store.writePrivateJson(file, state); };

  const config = () => {
    const cfg = getConfig();
    return cfg && cfg.url && cfg.token ? { url: cfg.url.replace(/\/+$/, ""), token: cfg.token } : null;
  };

  async function request(method, route, body) {
    const cfg = config();
    if (!cfg) throw new Error("sin_config");
    const res = await fetch(`${cfg.url}${route}`, {
      method,
      headers: { Authorization: `Bearer ${cfg.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    return res.json();
  }

  async function download(route) {
    const cfg = config();
    if (!cfg) throw new Error("sin_config");
    const res = await fetch(`${cfg.url}${route}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  // Photos that arrive from the server are cached locally under "s<id>".
  async function cachePhoto(msg) {
    if (!msg.foto || !msg.foto.sid || store.readPhoto(msg.foto.key, "mini")) return;
    try {
      store.savePhoto(msg.foto.key, "mini", await download(`/api/device/chat-fotos/${msg.foto.sid}/mini`));
      changedNow([msg]);
    } catch (err) {
      console.warn("Erizo chat compartido: no pude bajar una foto:", err && err.message);
    }
  }

  const remotePhoto = (m) => (m.foto && typeof m.foto.id === "string"
    ? { key: `s${m.foto.id}`, sid: m.foto.id, ancho: m.foto.ancho || 0, alto: m.foto.alto || 0 }
    : undefined);
  const sameReactions = (a, b) => JSON.stringify(a || {}) === JSON.stringify(b || {});

  const partnerMessages = () => store.getMessages().filter((m) => m.rol === PARTNER_ROLE);
  // Read here or on the web (the server's leido reaches us as a "leido" event).
  const unread = () => partnerMessages().filter((m) => m.sid > state.leidoHasta && !m.leido).length;

  function status() {
    return { enabled: !!config(), connected, modo: state.modo, unread: unread(), nombres: state.nombres };
  }

  const changedNow = (changed = []) => onChange({ status: status(), changed });

  function merge(incoming, quiet = false) {
    const added = [];
    const changed = [];
    for (const m of incoming) {
      if (!m || !Number.isInteger(m.id)) continue;
      if (m.id > state.ultimoId) state.ultimoId = m.id;
      const local = (m.cid && store.findMessage(m.cid)) || store.findBySid(m.id);
      if (local) {
        const patch = {};
        if (local.sid !== m.id) patch.sid = m.id;
        if ((local.leido || null) !== (m.leido || null)) patch.leido = m.leido || null;
        if (!sameReactions(local.reacciones, m.reacciones)) patch.reacciones = m.reacciones || {};
        if (local.foto && !local.foto.sid && m.foto) patch.foto = { ...local.foto, sid: m.foto.id };
        if (Object.keys(patch).length) changed.push(store.updateMessage(local.id, patch));
        continue;
      }
      const common = { texto: m.texto || "", fecha: m.fecha, sid: m.id, leido: m.leido || null, foto: remotePhoto(m), reacciones: m.reacciones };
      if (typeof m.texto !== "string") continue;
      if (m.de === PARTNER_ID) {
        added.push(store.addMessage({ rol: PARTNER_ROLE, ...common }));
      } else if (m.de === OWNER_ID && m.via === "web") {
        // She wrote from the web: it joins the chat here too, but this
        // Ericito doesn't answer it (the server's one does, on the web).
        added.push(store.addMessage({ rol: "ella", web: true, ...common }));
      } else if (m.de === "erizo" && m.via === "web") {
        // Ericito answered on the web (from the server): same conversation.
        added.push(store.addMessage({ rol: "erizo", web: true, raw: common.texto, ...common }));
      }
      // Her/Ericito's messages from another install stay on the server.
    }
    save();
    if (added.length) onPartnerMessages(added, quiet);
    if (added.length || changed.length) changedNow(changed);
    for (const msg of added) cachePhoto(msg);
  }

  // Someone reacted (or took a reaction back) on the web or here.
  function applyReaction({ id, reacciones }) {
    const local = store.findBySid(id);
    if (!local || sameReactions(local.reacciones, reacciones)) return;
    const before = (local.reacciones || {})[PARTNER_ID];
    const msg = store.updateMessage(local.id, { reacciones: reacciones || {} });
    changedNow([msg]);
    const emoji = reacciones && reacciones[PARTNER_ID];
    if (emoji && emoji !== before && msg.rol === "ella") onPartnerReaction(msg, emoji);
  }

  // `de` read up to `hasta`: the partner read hers (OWNER_ID), or she read
  // the partner's.
  function applyRead({ de, hasta, fecha }) {
    const rol = de === PARTNER_ID ? PARTNER_ROLE : de === OWNER_ID ? "ella" : null;
    if (!rol) return;
    const changed = store.getMessages()
      .filter((m) => m.rol === rol && m.sid && m.sid <= hasta && !m.leido)
      .map((m) => store.updateMessage(m.id, { leido: fecha }));
    if (changed.length) changedNow(changed);
  }

  function applyModo(modo, live) {
    if (!MODES.includes(modo) || modo === state.modo) return;
    state.modo = modo;
    save();
    onModo(modo, live);
    changedNow();
  }

  function applyHat(gorro) {
    if (JSON.stringify(gorro) === JSON.stringify(state.gorro)) return;
    state.gorro = gorro;
    save();
    onGorro(gorro);
  }

  async function syncHat() {
    const { gorro } = await request("GET", "/api/device/gorro");
    applyHat(cleanHat(gorro));
  }

  // The pet's look (species, colors): drawn by PixelArt, which checks it.
  function applyLook(apariencia) {
    if (JSON.stringify(apariencia) === JSON.stringify(state.apariencia)) return;
    state.apariencia = apariencia;
    save();
    onApariencia(apariencia);
  }

  async function syncLook() {
    const { apariencia, nombres } = await request("GET", "/api/device/apariencia");
    applyLook(cleanLook(apariencia));
    const names = cleanNames(nombres);
    if (names && JSON.stringify(names) !== JSON.stringify(state.nombres)) {
      state.nombres = names;
      save();
      changedNow();
    }
  }

  // How he's doing (hungry, dirty, sleepy, sick…): the desktop pet shows it.
  function applyNeeds(estado) {
    if (!estado || JSON.stringify(estado) === JSON.stringify(state.estado)) return;
    const before = state.estado;
    state.estado = estado;
    save();
    onEstado(estado, before);
  }

  async function syncNeeds() {
    const { estado } = await request("GET", "/api/device/estado");
    applyNeeds(cleanNeeds(estado));
  }

  // Re-reads the last 50 too, so reactions and "visto" missed while offline
  // catch up.
  async function catchUp() {
    const after = firstSync ? 0 : Math.max(0, state.ultimoId - 50);
    const { messages, modo } = await request("GET", `/api/device/messages?after=${after}`);
    merge(messages || [], firstSync);
    firstSync = false;
    applyModo(modo, false);
  }

  function uploadBody(entry) {
    if (!entry.foto) return { route: "/api/device/messages", body: entry };
    const msg = store.findMessage(entry.cid);
    const full = msg && msg.foto && store.readPhoto(msg.foto.key, "full");
    const mini = msg && msg.foto && store.readPhoto(msg.foto.key, "mini");
    if (!full || !mini) return null;
    return {
      route: "/api/device/messages/foto",
      body: {
        cid: entry.cid,
        texto: entry.texto,
        ...(entry.ericito ? { ericito: true } : {}),
        imagen: `data:image/jpeg;base64,${full.toString("base64")}`,
        mini: `data:image/jpeg;base64,${mini.toString("base64")}`,
        ancho: msg.foto.ancho,
        alto: msg.foto.alto,
      },
    };
  }

  function flush() {
    if (flushing) return flushing;
    flushing = (async () => {
      while (state.cola.length) {
        const upload = uploadBody(state.cola[0]);
        if (upload) {
          const { message } = await request("POST", upload.route, upload.body);
          merge([message]);
        }
        state.cola.shift();
        save();
      }
    })().finally(() => { flushing = null; });
    return flushing;
  }

  function handleEvent(raw) {
    let event = "message";
    let data = "";
    for (const line of raw.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data += line.slice(5).trim();
    }
    if (!data) return;
    try {
      const payload = JSON.parse(data);
      if (event === "mensaje") merge([payload]);
      else if (event === "leido") applyRead(payload);
      else if (event === "reaccion") applyReaction(payload);
      else if (event === "modo") applyModo(payload.modo, true);
      else if (event === "escribiendo") onEricitoTyping(!!payload.on);
      else if (event === "mascota") {
        if ((payload.puesto || null) !== (state.gorro ? state.gorro.id : null)) syncHat().catch(() => {});
        // His look, plus what the roulette put on him (a look, an effect).
        if (payload.apariencia !== undefined) {
          const look = payload.apariencia && typeof payload.apariencia === "object" ? { ...payload.apariencia } : payload.apariencia;
          if (look && typeof payload.piel === "string") look.piel = payload.piel;
          if (look && typeof payload.efecto === "string") look.efecto = payload.efecto;
          if (look && payload.viste && typeof payload.viste === "object") look.viste = payload.viste;
          applyLook(cleanLook(look));
        }
        if (payload.estado) applyNeeds(cleanNeeds(payload.estado));
      }
    } catch {}
  }

  async function streamLoop() {
    let backoff = 2000;
    while (!stopped) {
      const cfg = config();
      if (!cfg) { await pause(30000); continue; }
      try {
        abort = new AbortController();
        const res = await fetch(`${cfg.url}/api/device/events`, {
          headers: { Authorization: `Bearer ${cfg.token}`, Accept: "text/event-stream" },
          signal: abort.signal,
        });
        if (!res.ok || !res.body) throw new Error(`http_${res.status}`);
        connected = true;
        backoff = 2000;
        lastData = Date.now();
        await catchUp();
        flush().catch(() => {});
        syncHat().catch(() => {});
        syncLook().catch(() => {}); // (an older server has no look: it stays Ericito)
        syncNeeds().catch(() => {}); // (nor how he's doing: he just looks fine)
        changedNow();
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const chunk of res.body) {
          lastData = Date.now();
          buffer += decoder.decode(chunk, { stream: true }).replace(/\r/g, "");
          let cut;
          while ((cut = buffer.indexOf("\n\n")) >= 0) {
            handleEvent(buffer.slice(0, cut));
            buffer = buffer.slice(cut + 2);
          }
        }
      } catch (err) {
        if (!stopped && !(err && err.name === "AbortError")) console.warn("Erizo chat compartido:", err && err.message);
      }
      if (connected) { connected = false; changedNow(); }
      if (stopped) break;
      await pause(backoff);
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    }
  }

  function pause(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done() { clearTimeout(timer); wake = null; resolve(); }
      wake = done;
    });
  }

  // A new token (the app linked itself to whoever logged in on its web
  // window): start over from that account's chat and connect right away.
  function relink() {
    state.ultimoId = 0;
    state.leidoHasta = 0;
    state.cola = [];
    state.nombres = null;
    state.avisos = {};
    if (state.estado) { state.estado = null; onEstado(null, null); }
    firstSync = true;
    save();
    if (abort) abort.abort();
    if (wake) wake();
    changedNow();
  }

  function start() {
    load();
    if (!stopped) return;
    stopped = false;
    streamLoop();
    stallTimer = setInterval(() => {
      if (connected && Date.now() - lastData > STALL_MS && abort) abort.abort();
    }, 15000);
    syncTimer = setInterval(() => {
      if (connected) catchUp().then(flush).catch(() => {});
    }, SAFETY_SYNC_MS);
  }

  function stop() {
    stopped = true;
    if (abort) abort.abort();
    clearInterval(stallTimer);
    clearInterval(syncTimer);
  }

  // Uploads one of her messages or one of Ericito's replies (already stored).
  // `ericito`: no Claude key here, so the server's Ericito answers it.
  function enqueue(msg, { ericito = false } = {}) {
    if (!msg || !config() || (msg.rol !== "ella" && msg.rol !== "erizo")) return false;
    const entry = { cid: msg.id, de: msg.rol === "erizo" ? "erizo" : OWNER_ID, texto: msg.texto };
    if (ericito && msg.rol === "ella") entry.ericito = true;
    if (msg.foto) entry.foto = true; // files are read from the photo cache at upload time
    state.cola.push(entry);
    save();
    flush().catch(() => {});
    return true;
  }

  // Her reaction to a message already on the server ("" takes it back).
  async function react(localId, emoji) {
    const msg = store.findMessage(localId);
    if (!msg || !msg.sid) return { ok: false };
    const before = msg.reacciones || {};
    const reacciones = { ...before };
    if (emoji) reacciones[OWNER_ID] = emoji;
    else delete reacciones[OWNER_ID];
    changedNow([store.updateMessage(localId, { reacciones })]);
    try {
      const res = await request("POST", `/api/device/messages/${msg.sid}/reaccion`, { emoji });
      changedNow([store.updateMessage(localId, { reacciones: res.reacciones || {} })]);
      return { ok: true };
    } catch {
      changedNow([store.updateMessage(localId, { reacciones: before })]);
      return { ok: false };
    }
  }

  // The full-size photo for the viewer: cached, or fetched once.
  async function fullPhoto(localId) {
    const msg = store.findMessage(localId);
    if (!msg || !msg.foto) return null;
    let buf = store.readPhoto(msg.foto.key, "full");
    if (!buf && msg.foto.sid) {
      try {
        buf = await download(`/api/device/chat-fotos/${msg.foto.sid}/imagen`);
        store.savePhoto(msg.foto.key, "full", buf);
      } catch { buf = null; }
    }
    return buf || store.readPhoto(msg.foto.key, "mini");
  }

  function markRead() {
    const last = partnerMessages().filter((m) => m.sid).pop();
    if (!last || last.sid <= state.leidoHasta) return;
    state.leidoHasta = last.sid;
    save();
    changedNow();
    request("POST", "/api/device/read", { hasta: last.sid }).catch(() => {});
  }

  return {
    load, start, stop, relink, enqueue, react, fullPhoto, markRead, status, unread,
    modo: () => state.modo,
    gorro: () => state.gorro,
    apariencia: () => state.apariencia,
    estado: () => state.estado,
    // The needs she was already told about: { hambre: true, … }.
    avisos: () => ({ ...state.avisos }),
    setAvisos: (avisos) => { state.avisos = { ...avisos }; save(); },
    enabled: () => !!config(),
  };
}

// How he's doing, as the server sends it: five meters 0–100 and two flags.
function cleanNeeds(e) {
  if (!e || typeof e !== "object") return null;
  const n = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null);
  const out = { comida: n(e.comida), limpieza: n(e.limpieza), energia: n(e.energia), alegria: n(e.alegria), salud: n(e.salud) };
  if (Object.values(out).some((v) => v === null)) return null;
  return { ...out, dormido: e.dormido === true, enfermo: e.enfermo === true };
}

// The look as the server sends it: a plain object of short strings (and the
// two flags), or null; PixelArt.lookOf makes anything else Ericito. What he
// wears comes in it too (`viste`: one id per place; PixelArt.wearOf drops
// what it doesn't know).
const PLACES = ["cuerpo", "cuello", "pies", "espalda"];
function cleanLook(look) {
  if (!look || typeof look !== "object" || Array.isArray(look)) return null;
  const out = {};
  for (const [k, v] of Object.entries(look).slice(0, 16)) {
    if ((typeof v === "string" && v.length <= 24) || typeof v === "boolean") out[k] = v;
    else if (k === "viste" && v && typeof v === "object" && !Array.isArray(v)) {
      const viste = {};
      for (const l of PLACES) if (typeof v[l] === "string" && v[l].length <= 24) viste[l] = v[l];
      out.viste = viste;
    }
  }
  return out;
}

// The hat as the server sends it, checked before it's drawn: rows of one
// width ("." = transparent) and a "#rrggbb" per character (characters
// without one stay transparent).
function cleanHat(g) {
  if (!g || typeof g !== "object" || !Array.isArray(g.filas)) return null;
  const rows = g.filas;
  const w = typeof rows[0] === "string" ? rows[0].length : 0;
  if (!w || w > 40 || rows.length > 32 || rows.some((r) => typeof r !== "string" || r.length !== w)) return null;
  const colores = {};
  for (const ch of new Set(rows.join(""))) {
    const c = g.colores && g.colores[ch];
    if (ch !== "." && typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)) colores[ch] = c;
  }
  const offset = (v) => (Number.isInteger(v) && Math.abs(v) <= 20 ? v : 0);
  return { id: String(g.id || ""), filas: rows, colores, dx: offset(g.dx), dy: offset(g.dy), ojos: !!g.ojos };
}

// The names the chat shows: the shared pet's and the partner's (null: none yet).
// The espacio's names (GET /api/device/apariencia): the pet's name and kind,
// the owner's and the partner's names and how the pet calls each one. The
// chat shows them and the pet's personality is written with them
// (src/chat/persona.js). Older servers send only mascota and pareja.
function cleanNames(n) {
  if (!n || typeof n !== "object" || typeof n.mascota !== "string" || !n.mascota.trim()) return null;
  const text = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  return {
    mascota: n.mascota.trim().slice(0, 24),
    especie: text(n.especie, 20),
    yo: text(n.yo, 40),
    llamaYo: text(n.llamaYo, 20),
    pareja: text(n.pareja, 40),
    llamaPareja: text(n.llamaPareja, 20),
  };
}

module.exports = { createPartnerLink };
