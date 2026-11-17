"use strict";

// src/chat/chat-window.js — The chat bubble window that opens next to the pet.
//
// Owns the BrowserWindow (src/chat/chat.html), keeps it glued to the pet's
// hitbox (right side, or left when there's no room), relays Claude events to
// the chat UI, and turns them into pet moods/emotions for the render window
// (pet-mood / pet-action, consumed by src/pixel-renderer.js).
//
// The chat is shared with the owner's partner (src/chat/partner-link.js):
// every message is uploaded, the partner's arrive in the same list, and the
// partner's web toggle decides whether Ericito answers ("ia") or stays quiet
// while the partner does (PARTNER_ID in roles.js).

const path = require("path");
const Anthropic = require("@anthropic-ai/sdk").default;
const { people } = require("./persona");

const CHAT_W = 340;
const CHAT_H = 480;
const GAP = 2;
const PAGE = 80;
const TALK_SETTLE_MS = 700;
const KEEP_AWAKE_MS = 10000;
const PENDING_REPLY_MS = 6 * 60 * 60 * 1000; // answer her when the partner hands back, if recent

function localDayKey(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

const REACTIONS = ["❤️", "😂", "😍", "🥺", "😮", "👍", "🦔"];
const MAX_PHOTO = 6 * 1024 * 1024;

// "data:image/jpeg;base64,…" from the chat page → Buffer, only real JPEGs.
function jpegFromDataUrl(value, max) {
  const match = typeof value === "string" && /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(value);
  if (!match) return null;
  const buf = Buffer.from(match[1], "base64");
  return buf.length > 3 && buf.length <= max && buf[0] === 0xff && buf[1] === 0xd8 ? buf : null;
}

function createChatWindow(deps) {
  const {
    BrowserWindow, ipcMain, shell, isWin, topmostLevel,
    store, service, partnerLink,
    getPetWindowBounds, getHitRectScreen, getNearestWorkArea,
    sendToRenderer, onOpenChange, keepPetAwake, keepOutOfTaskbar,
  } = deps;

  // The chat page has no network access: photos travel as data URLs.
  function visibleMessage(m) {
    let foto = null;
    if (m.foto) {
      const mini = store.readPhoto(m.foto.key, "mini");
      foto = { ancho: m.foto.ancho || 0, alto: m.foto.alto || 0, src: mini ? `data:image/jpeg;base64,${mini.toString("base64")}` : null };
    }
    return {
      id: m.id, rol: m.rol, texto: m.texto, fecha: m.fecha, animo: m.animo || null,
      enviado: !!m.sid, leido: m.leido || null, web: !!m.web,
      foto, reacciones: m.reacciones || {},
    };
  }

  let win = null;
  let side = "right";
  let mood = null;
  let talkTimer = null;
  let keepAwakeTimer = null;
  let pendingSetup = false;
  let rendererReady = false; // chat.html called chat:init since its last load
  let greetPending = false;

  const isOpen = () => !!(win && !win.isDestroyed() && win.isVisible());
  const ericitoAnswers = () => !partnerLink || partnerLink.modo() === "ia";
  // With no Claude key here, this Ericito doesn't think: the message goes to
  // the web and the server's Ericito answers it (it comes back over the link).
  const localKey = () => !!store.getApiKey();
  function sendOut(message) {
    if (!partnerLink) return false;
    return partnerLink.enqueue(message, { ericito: ericitoAnswers() && !localKey() });
  }

  function sendToChat(channel, payload) {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  }

  function sendMood() {
    sendToRenderer("pet-mood", {
      open: isOpen(),
      side,
      mood: isOpen() ? mood || "listening" : null,
      unread: partnerLink ? partnerLink.unread() : 0, // letters from the partner the pet holds up
    });
  }

  function setMood(next) {
    if (mood === next) return;
    mood = next;
    sendMood();
  }

  // ── Placement ──
  function computeBounds() {
    const pet = getPetWindowBounds();
    if (!pet) return null;
    const hit = getHitRectScreen(pet) || {
      left: pet.x, right: pet.x + pet.width, top: pet.y, bottom: pet.y + pet.height,
    };
    const wa = getNearestWorkArea(pet.x + pet.width / 2, pet.y + pet.height / 2);
    let nextSide = "right";
    let x = Math.round(hit.right + GAP);
    if (x + CHAT_W > wa.x + wa.width) {
      nextSide = "left";
      x = Math.round(hit.left - GAP - CHAT_W);
    }
    x = Math.max(wa.x, Math.min(x, wa.x + wa.width - CHAT_W));
    let y = Math.round(hit.bottom - CHAT_H + 6);
    y = Math.max(wa.y, Math.min(y, wa.y + wa.height - CHAT_H));
    return { x, y, width: CHAT_W, height: CHAT_H, side: nextSide };
  }

  function reposition() {
    if (!isOpen()) return;
    const b = computeBounds();
    if (!b) return;
    win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
    if (b.side !== side) {
      side = b.side;
      sendToChat("chat:side", side);
      sendMood();
    }
  }

  function ensureWindow() {
    if (win && !win.isDestroyed()) return win;
    win = new BrowserWindow({
      width: CHAT_W,
      height: CHAT_H,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      backgroundColor: "#00000000",
      title: "Ericito",
      webPreferences: {
        preload: path.join(__dirname, "preload-chat.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: true,
      },
    });
    if (isWin) win.setAlwaysOnTop(true, topmostLevel);
    win.loadFile(path.join(__dirname, "chat.html"));
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.webContents.on("did-start-loading", () => { rendererReady = false; });
    win.on("close", (event) => {
      if (!deps.isQuitting()) {
        event.preventDefault();
        close();
      }
    });
    win.on("closed", () => { win = null; });
    return win;
  }

  function startKeepAwake() {
    if (keepAwakeTimer) return;
    keepPetAwake();
    keepAwakeTimer = setInterval(() => { if (isOpen()) keepPetAwake(); }, KEEP_AWAKE_MS);
  }

  function stopKeepAwake() {
    if (keepAwakeTimer) clearInterval(keepAwakeTimer);
    keepAwakeTimer = null;
  }

  function open({ setup = false } = {}) {
    // Not linked to an account and no Claude key here: nobody would answer.
    // Logging in comes first (main opens the web window on its login).
    if (!setup && deps.needsLogin && deps.needsLogin()) {
      if (deps.openLogin) deps.openLogin();
      return;
    }
    const w = ensureWindow();
    pendingSetup = pendingSetup || setup;
    const b = computeBounds();
    if (b) {
      side = b.side;
      w.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
    }
    const wasOpen = isOpen();
    w.show();
    w.focus();
    if (keepOutOfTaskbar) keepOutOfTaskbar(w);
    sendToChat("chat:side", side);
    // A window just made hasn't loaded chat.html yet and would miss it:
    // chat:init hands it over then (showSetup).
    if (pendingSetup && rendererReady) {
      sendToChat("chat:show-setup", true);
      pendingSetup = false;
    }
    startKeepAwake();
    if (!wasOpen) {
      onOpenChange(true);
      if (!service.isBusy()) mood = "listening";
      sendMood();
      // Greet once the chat page is listening, so the reply streams into it.
      if (rendererReady) maybeGreet();
      else greetPending = true;
    }
  }

  function close() {
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    win.hide();
    stopKeepAwake();
    onOpenChange(false);
    sendMood();
  }

  function toggle() {
    if (isOpen()) close();
    else open();
  }

  // Ericito says hi on the very first open and on the first open of each day
  // (not while the partner is the one answering).
  function maybeGreet() {
    if (service.isBusy() || !store.getApiKey() || !ericitoAnswers()) return;
    const cfg = store.getConfig();
    const today = localDayKey(Date.now());
    const talked = store.getMessages().some((m) => m.rol === "ella" || m.rol === "erizo");
    if (!talked && !cfg.primerSaludo) {
      store.setConfig({ primerSaludo: true, ultimoSaludo: today });
      const { partner } = people(partnerLink ? partnerLink.status().nombres : null);
      service.notify(`Acaba de abrir el chat contigo por primera vez. Saluda con ternura, preséntate en pocas palabras y cuéntale que puede escribirte cuando quiera${partner ? `, y que este chat es compartido con ${partner}: también lo lee y a veces responde aquí mismo` : ""}.`);
      return;
    }
    const msgs = store.getMessages();
    const last = msgs[msgs.length - 1];
    if (cfg.ultimoSaludo !== today && (!last || localDayKey(last.fecha) !== today)) {
      store.setConfig({ ultimoSaludo: today });
      service.notify("Acaba de abrir la ventana del chat; es la primera vez que hablan hoy.");
    }
  }

  // ── Claude events → chat UI + pet ──
  function handleServiceEvent(event) {
    switch (event.type) {
      case "start":
        setMood("thinking");
        break;
      case "delta":
        setMood("talking");
        if (talkTimer) clearTimeout(talkTimer);
        talkTimer = setTimeout(() => { talkTimer = null; if (service.isBusy()) setMood("thinking"); }, TALK_SETTLE_MS);
        keepPetAwake();
        break;
      case "emotion":
        sendToRenderer("pet-action", event.name);
        break;
      case "memory":
        sendToRenderer("pet-action", "recuerdo");
        break;
      case "done":
      case "error":
        if (talkTimer) { clearTimeout(talkTimer); talkTimer = null; }
        setMood("listening");
        if (event.type === "done") {
          if (partnerLink) partnerLink.enqueue(event.message);
          event = { type: "done", message: visibleMessage(event.message) };
        }
        break;
      default:
        break;
    }
    sendToChat("chat:event", event);
  }

  // ── IPC from the chat window ──
  function fromChat(event) {
    return win && !win.isDestroyed() && event.sender === win.webContents;
  }

  ipcMain.handle("chat:init", (event) => {
    if (!fromChat(event)) return null;
    rendererReady = true;
    if (greetPending) {
      greetPending = false;
      setTimeout(maybeGreet, 400);
    }
    const showSetup = pendingSetup;
    pendingSetup = false;
    const msgs = store.getMessages().filter((m) => m.rol !== "evento");
    const { model } = service.settings();
    return {
      messages: msgs.slice(-PAGE).map(visibleMessage),
      hasMore: msgs.length > PAGE,
      link: partnerLink ? partnerLink.status() : null,
      hasApiKey: !!store.getApiKey(),
      // Microsoft Store package: no key bundled, the setup asks for theirs.
      store: !!process.windowsStore,
      showSetup,
      busy: service.isBusy(),
      side,
      model,
      apariencia: partnerLink ? partnerLink.apariencia() : null,
    };
  });

  ipcMain.handle("chat:older", (event, beforeId) => {
    if (!fromChat(event)) return null;
    const msgs = store.getMessages().filter((m) => m.rol !== "evento");
    const index = msgs.findIndex((m) => m.id === beforeId);
    if (index <= 0) return { messages: [], hasMore: false };
    const start = Math.max(0, index - PAGE);
    return { messages: msgs.slice(start, index).map(visibleMessage), hasMore: start > 0 };
  });

  ipcMain.handle("chat:send", (event, text) => {
    if (!fromChat(event)) return { ok: false };
    keepPetAwake();
    const reply = ericitoAnswers() && localKey();
    const res = service.send(text, { reply });
    if (!res.ok) return res;
    const online = sendOut(res.message);
    return { ok: true, message: visibleMessage(res.message), replying: reply, sinRespuesta: !reply && ericitoAnswers() && !online };
  });

  // A photo she picked (already shrunk by the chat page), with an optional
  // caption. Ericito gets to see it when he's the one answering.
  ipcMain.handle("chat:send-photo", (event, payload) => {
    if (!fromChat(event) || !payload) return { ok: false };
    const full = jpegFromDataUrl(payload.imagen, MAX_PHOTO);
    const mini = jpegFromDataUrl(payload.mini, 800 * 1024);
    if (!full || !mini) return { ok: false, error: "foto" };
    keepPetAwake();
    const key = `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    store.savePhoto(key, "full", full);
    store.savePhoto(key, "mini", mini);
    const foto = { key, ancho: Number(payload.ancho) || 0, alto: Number(payload.alto) || 0 };
    const reply = ericitoAnswers() && localKey();
    const res = service.send(payload.texto, { reply, foto });
    if (!res.ok) return res;
    const online = sendOut(res.message);
    return { ok: true, message: visibleMessage(res.message), replying: reply, sinRespuesta: !reply && ericitoAnswers() && !online };
  });

  ipcMain.handle("chat:photo-full", async (event, id) => {
    if (!fromChat(event) || !partnerLink) return null;
    const buf = await partnerLink.fullPhoto(String(id));
    return buf ? `data:image/jpeg;base64,${buf.toString("base64")}` : null;
  });

  ipcMain.handle("chat:react", (event, id, emoji) => {
    if (!fromChat(event) || !partnerLink) return { ok: false };
    const value = REACTIONS.includes(emoji) ? emoji : "";
    return partnerLink.react(String(id), value);
  });

  ipcMain.handle("chat:retry", (event) => (fromChat(event) ? service.retry() : { ok: false }));

  ipcMain.handle("chat:set-api-key", async (event, key) => {
    if (!fromChat(event)) return { ok: false };
    const value = typeof key === "string" ? key.trim() : "";
    if (!/^sk-ant-[\w-]{20,}$/.test(value)) return { ok: false, error: "formato" };
    try {
      await new Anthropic({ apiKey: value, maxRetries: 1, timeout: 20000 }).models.list({ limit: 1 });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
        return { ok: false, error: "invalida" };
      }
      if (err instanceof Anthropic.APIConnectionError) return { ok: false, error: "sin_conexion" };
    }
    store.setApiKey(value);
    maybeGreet();
    return { ok: true };
  });

  ipcMain.handle("chat:memories", (event) => {
    if (!fromChat(event)) return [];
    return store.getMemories().map((m) => ({ texto: m.texto, fecha: m.fecha }));
  });

  ipcMain.handle("chat:delete-memory", (event, numero) => {
    if (!fromChat(event)) return { ok: false };
    return { ok: !!store.removeMemory(Number(numero)) };
  });

  // ── Shared chat with the partner (partner-link.js) ──
  // Connection, mode, unread count, or upload/read state of some messages.
  function handlePartnerChange({ status, changed }) {
    sendToChat("chat:event", { type: "link", status, changed: changed.map(visibleMessage) });
    sendMood();
  }

  function handlePartnerMessages(added) {
    sendToChat("chat:event", { type: "pareja", messages: added.map(visibleMessage) });
    sendMood();
  }

  // The partner flipped the toggle on the web. When the partner hands back to
  // Ericito with her last message still unanswered, Ericito picks it up.
  function handleModo(modo, live) {
    sendToChat("chat:event", { type: "modo", modo, live });
    if (!live || modo !== "ia" || service.isBusy() || !store.getApiKey()) return;
    const last = store.getMessages().filter((m) => m.rol !== "evento").pop();
    if (!last || last.rol !== "ella" || last.web || Date.now() - Date.parse(last.fecha) > PENDING_REPLY_MS) return;
    const { partner } = people(partnerLink ? partnerLink.status().nombres : null);
    service.notify(`${partner || "Su pareja"} dejó el chat y ahora vuelves a responder tú. Su último mensaje quedó sin respuesta: contesta con naturalidad.`);
  }

  // The server's Ericito writing (no local key, or an answer on the web).
  function handleEricitoTyping(on) {
    if (service.isBusy()) return;
    sendToChat("chat:event", { type: "escribiendo", on });
  }

  ipcMain.on("partner:read", (event) => { if (fromChat(event) && partnerLink) partnerLink.markRead(); });

  ipcMain.on("chat:typing", (event) => {
    if (!fromChat(event)) return;
    keepPetAwake();
  });

  ipcMain.on("chat:close", (event) => { if (fromChat(event)) close(); });
  ipcMain.on("chat:toggle", () => toggle());

  function openDataFolder() {
    shell.openPath(store.dir);
  }

  function destroy() {
    stopKeepAwake();
    service.cancel();
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }

  return {
    open, close, toggle, isOpen, reposition, openDataFolder,
    handleServiceEvent, destroy,
    openSetup: () => open({ setup: true }),
    handlePartnerChange, handlePartnerMessages, handleModo, handleEricitoTyping,
    setPetLook: (look) => sendToChat("chat:look", look),
    getSide: () => side,
  };
}

module.exports = { createChatWindow };
