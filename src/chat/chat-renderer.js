// src/chat/chat-renderer.js — Chat window UI: the one chat she shares with
// Ericito and her partner (history with day separators, the partner's
// messages in blue), live "typewriter" replies with chiptune blips,
// who-answers bar, memories sheet and the API key setup form. Talks to main
// only through window.chatAPI (preload-chat.js).

(function () {
  "use strict";

  const api = window.chatAPI;
  const PA = window.PixelArt;
  // The shared chat's ids (roles.js): reactions, modo and the partner's rol.
  const { OWNER_ID, PARTNER_ID, PARTNER_ROLE } = window.ChatRoles;
  const $ = (id) => document.getElementById(id);

  const els = {
    list: $("list"),
    messages: $("messages"),
    typing: $("typing"),
    older: $("btn-older"),
    composer: $("composer"),
    input: $("input"),
    send: $("btn-send"),
    status: $("status"),
    petName: $("pet-name"),
    sound: $("btn-sound"),
    memoriesBtn: $("btn-memories"),
    memories: $("memories"),
    memoryList: $("memory-list"),
    memoriesClose: $("btn-memories-close"),
    setup: $("setup"),
    setupForm: $("setup-form"),
    apiKey: $("api-key"),
    setupError: $("setup-error"),
    saveKey: $("btn-save-key"),
    setupCancel: $("btn-setup-cancel"),
    close: $("btn-close"),
    avatar: $("avatar"),
    shared: $("shared"),
    linkStatus: $("link-status"),
    photoInput: $("photo-input"),
    picker: $("picker"),
    viewer: $("viewer"),
    viewerImg: $("viewer-img"),
    viewerClose: $("btn-viewer-close"),
  };

  let messages = [];       // loaded messages, oldest first
  let hasMore = false;
  let hasApiKey = false;
  // The shared pet's and the partner's names, from the web (linked).
  let names = { mascota: "Ericito", pareja: "tu pareja" };
  let busy = false;
  let link = { enabled: false, connected: false, modo: "ia", unread: 0 };
  let streaming = null;    // { el, bubble, queue, shown, finalMessage }
  let revealTimer = null;
  let lastTypingPing = 0;
  let avatarMood = { emotionUntil: 0, talking: false, thinking: false };

  const STATUS_IDLE = "en tu escritorio";

  // ── Formatting ──
  const timeFmt = new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit" });
  const dayFmt = new Intl.DateTimeFormat("es", { weekday: "long", day: "numeric", month: "long" });
  const dayFmtYear = new Intl.DateTimeFormat("es", { day: "numeric", month: "long", year: "numeric" });

  const dayKey = (iso) => {
    const d = new Date(iso);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  };

  function dayLabel(iso) {
    const d = new Date(iso);
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (dayKey(d) === dayKey(today)) return "hoy";
    if (dayKey(d) === dayKey(yesterday)) return "ayer";
    return d.getFullYear() === today.getFullYear() ? dayFmt.format(d) : dayFmtYear.format(d);
  }

  // ── Sounds: tiny WebAudio chiptune, no audio files ──
  let audioCtx = null;
  let soundOn = true;
  try { soundOn = localStorage.getItem("erizo-sound") !== "off"; } catch {}

  function tone(freq, dur, { type = "square", vol = 0.035, when = 0 } = {}) {
    if (!soundOn) return;
    try {
      if (!audioCtx) audioCtx = new AudioContext();
      const t0 = audioCtx.currentTime + when;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(vol, t0);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch {}
  }

  const SFX = {
    send() { tone(660, 0.06); tone(990, 0.09, { when: 0.06 }); },
    blip() {
      const notes = [523, 587, 659, 784, 880, 988];
      tone(notes[Math.floor(Math.random() * notes.length)] * 1.5, 0.03, { vol: 0.018 });
    },
    memory() { [784, 988, 1175, 1568].forEach((f, i) => tone(f, 0.09, { type: "triangle", vol: 0.05, when: i * 0.07 })); },
    error() { tone(330, 0.1, { type: "triangle", vol: 0.05 }); tone(247, 0.16, { type: "triangle", vol: 0.05, when: 0.1 }); },
    pop() { tone(880, 0.05, { type: "triangle", vol: 0.05 }); },
  };

  function renderSoundButton() {
    els.sound.classList.toggle("muted", !soundOn);
    els.sound.title = soundOn ? "Silenciar sonidos" : "Activar sonidos";
  }

  els.sound.addEventListener("click", () => {
    soundOn = !soundOn;
    try { localStorage.setItem("erizo-sound", soundOn ? "on" : "off"); } catch {}
    renderSoundButton();
    SFX.pop();
  });
  renderSoundButton();

  // ── Avatar: the same pixel hedgehog, tiny, in the header ──
  const avatarCtx = els.avatar.getContext("2d");
  const avatarBuf = PA.createBuffer(els.avatar.width, els.avatar.height);
  const avatarImg = avatarCtx.createImageData(avatarBuf.w, avatarBuf.h);
  let avatarBlinkUntil = 0;
  let avatarNextBlink = performance.now() + 2000;

  function drawAvatar() {
    const now = performance.now();
    if (now > avatarNextBlink) {
      avatarBlinkUntil = now + 140;
      avatarNextBlink = now + 2200 + Math.random() * 3000;
    }
    const emotional = now < avatarMood.emotionUntil;
    // Only the top 28 rows fit: he peeks up from the bottom of the header.
    const pose = {
      x: avatarBuf.w / 2,
      y: avatarBuf.h + 10,
      eyes: now < avatarBlinkUntil ? "closed" : emotional ? "happy" : avatarMood.thinking ? "look-up" : "open",
      blush: emotional,
      arms: emotional ? "up" : "down",
      mouth: avatarMood.talking ? (Math.floor(now / 130) % 2 ? "open" : "smile") : emotional ? "smile" : "none",
      squash: Math.floor(now / 1200) % 2 ? 0.035 : 0,
    };
    PA.clear(avatarBuf);
    PA.drawHedgehog(avatarBuf, pose);
    PA.toRGBA(avatarBuf, avatarImg.data);
    avatarCtx.putImageData(avatarImg, 0, 0);
  }
  setInterval(drawAvatar, 110);
  if (api.onLook) api.onLook((look) => PA.setLook(look, PA.wearInLook(look))); // dressed, in his look
  drawAvatar();

  function setStatus(text) {
    els.status.textContent = text || (link.modo === PARTNER_ID ? `con ${names.pareja} 💌` : STATUS_IDLE);
  }

  // ── Rendering messages ──
  const nearBottom = () => els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 80;
  const scrollToBottom = () => { els.messages.scrollTop = els.messages.scrollHeight; };

  function messageEl(m, isNew) {
    const rol = m.rol === "ella" ? "ella" : m.rol === PARTNER_ROLE ? "pareja" : "erizo"; // its CSS class
    const wrap = document.createElement("div");
    wrap.className = `msg ${rol}${isNew ? " new" : ""}`;
    wrap.dataset.id = m.id || "";
    if (rol === "pareja") {
      const who = document.createElement("div");
      who.className = "who";
      who.textContent = `${names.pareja} 💌`;
      wrap.appendChild(who);
    }
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    if (m.foto) {
      bubble.classList.add("has-photo");
      const img = document.createElement("img");
      img.className = `chat-photo${m.foto.src ? "" : " loading"}`;
      img.alt = "Foto";
      if (m.foto.src) img.src = m.foto.src;
      if (m.foto.ancho && m.foto.alto) img.style.aspectRatio = `${m.foto.ancho} / ${m.foto.alto}`;
      img.addEventListener("click", (e) => { e.stopPropagation(); openViewer(m.id); });
      bubble.appendChild(img);
      if (m.texto) {
        const text = document.createElement("div");
        text.textContent = m.texto;
        bubble.appendChild(text);
      }
    } else {
      bubble.textContent = m.texto;
    }
    // Only messages already on the server can take a reaction.
    if (m.id && m.enviado) {
      bubble.dataset.reactable = "";
      bubble.addEventListener("click", () => togglePicker(m, bubble));
    }
    wrap.appendChild(bubble);
    const chips = reactionsEl(m);
    if (chips) wrap.appendChild(chips);
    if (m.fecha) wrap.appendChild(timeEl(m));
    return wrap;
  }

  function reactionsEl(m) {
    const r = m.reacciones || {};
    const who = [OWNER_ID, PARTNER_ID].filter((u) => r[u]);
    if (!who.length) return null;
    const box = document.createElement("div");
    box.className = "reactions";
    for (const u of who) {
      const chip = document.createElement("span");
      chip.className = `reaction${u === OWNER_ID ? " mine" : ""}`;
      chip.textContent = r[u];
      chip.title = u === OWNER_ID ? "Tú" : names.pareja;
      box.appendChild(chip);
    }
    return box;
  }

  // ── Reactions: click a message, pick an emoji (the same one again undoes) ──
  const REACTIONS = ["❤️", "😂", "😍", "🥺", "😮", "👍", "🦔"];
  let pickerFor = null;

  for (const emoji of REACTIONS) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = emoji;
    b.addEventListener("click", (e) => { e.stopPropagation(); react(emoji); });
    els.picker.appendChild(b);
  }

  function closePicker() {
    els.picker.hidden = true;
    pickerFor = null;
  }

  function togglePicker(m, bubble) {
    if (pickerFor === m.id) { closePicker(); return; }
    const current = (messages.find((x) => x.id === m.id) || m).reacciones || {};
    for (const b of els.picker.children) b.setAttribute("aria-pressed", String(b.textContent === current[OWNER_ID]));
    pickerFor = m.id;
    els.picker.hidden = false;
    const pane = els.messages;
    const box = pane.getBoundingClientRect();
    const r = bubble.getBoundingClientRect();
    let top = r.top - box.top + pane.scrollTop - els.picker.offsetHeight - 6;
    if (top < pane.scrollTop + 2) top = r.bottom - box.top + pane.scrollTop + 6;
    let left = m.rol === "ella" ? r.right - box.left - els.picker.offsetWidth : r.left - box.left;
    left = Math.max(4, Math.min(left, pane.clientWidth - els.picker.offsetWidth - 4));
    els.picker.style.top = `${Math.round(top)}px`;
    els.picker.style.left = `${Math.round(left)}px`;
  }

  async function react(emoji) {
    const id = pickerFor;
    const m = messages.find((x) => x.id === id);
    closePicker();
    if (!m) return;
    const next = (m.reacciones || {})[OWNER_ID] === emoji ? "" : emoji;
    SFX.pop();
    await api.react(id, next);
  }

  document.addEventListener("click", (e) => {
    if (!els.picker.hidden && !e.target.closest(".picker, .bubble")) closePicker();
  });

  // ── Full-size photo ──
  async function openViewer(id) {
    els.viewerImg.removeAttribute("src");
    els.viewer.hidden = false;
    const src = await api.photoFull(id);
    if (src) els.viewerImg.src = src;
  }

  els.viewerClose.addEventListener("click", () => { els.viewer.hidden = true; });
  els.viewer.addEventListener("click", (e) => { if (e.target === els.viewer) els.viewer.hidden = true; });

  function timeEl(m) {
    const time = document.createElement("div");
    time.className = "time";
    fillTime(time, m);
    return time;
  }

  // Her messages show whether they reached the server and if the partner saw them.
  function fillTime(el, m) {
    let text = timeFmt.format(new Date(m.fecha));
    if (m.web) text += " · desde la web";
    const seen = m.rol === "ella" && !!m.leido;
    if (m.rol === "ella" && link.enabled) text += seen ? " · visto ✓✓" : m.enviado ? " · ✓" : " · enviando…";
    el.textContent = text;
    el.classList.toggle("seen", seen);
  }

  // Upload/read state, reactions or a photo that just finished downloading:
  // the message is redrawn in place.
  function updateMeta(changed) {
    for (const m of changed || []) {
      const known = messages.find((x) => x.id === m.id);
      if (known) Object.assign(known, m);
      const el = els.list.querySelector(`.msg[data-id="${CSS.escape(m.id)}"]`);
      if (el) el.replaceWith(messageEl(known || m, false));
    }
  }

  function dayEl(iso) {
    const el = document.createElement("div");
    el.className = "day";
    el.dataset.day = dayKey(iso);
    el.textContent = dayLabel(iso);
    return el;
  }

  function renderEmpty() {
    const el = document.createElement("p");
    el.className = "empty";
    el.textContent = `${names.mascota} te está esperando 💕\nEscríbele lo que quieras.`;
    els.list.appendChild(el);
  }

  function renderAll() {
    els.list.textContent = "";
    let prevDay = null;
    for (const m of messages) {
      const key = dayKey(m.fecha);
      if (key !== prevDay) {
        els.list.appendChild(dayEl(m.fecha));
        prevDay = key;
      }
      els.list.appendChild(messageEl(m, false));
    }
    if (!messages.length) renderEmpty();
    els.older.hidden = !hasMore;
  }

  function lastRenderedDay() {
    const days = els.list.querySelectorAll(".day");
    return days.length ? days[days.length - 1].dataset.day : null;
  }

  function appendMessage(m) {
    const stick = nearBottom();
    const empty = els.list.querySelector(".empty");
    if (empty) empty.remove();
    if (lastRenderedDay() !== dayKey(m.fecha)) els.list.appendChild(dayEl(m.fecha));
    const el = messageEl(m, true);
    els.list.appendChild(el);
    messages.push(m);
    if (stick || m.rol === "ella") scrollToBottom();
    return el;
  }

  function appendNote(text, { error = false, action = null } = {}) {
    const note = document.createElement("div");
    note.className = `note${error ? " error" : ""}`;
    note.textContent = text;
    if (action) {
      note.appendChild(document.createElement("br"));
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = action.label;
      btn.addEventListener("click", () => { note.remove(); action.run(); });
      note.appendChild(btn);
    }
    els.list.appendChild(note);
    scrollToBottom();
    return note;
  }

  function showTyping(show) {
    els.typing.hidden = !show;
    if (show) scrollToBottom();
  }

  function setBusy(next) {
    busy = next;
    els.send.classList.toggle("busy", busy);
  }

  // ── Streaming reply (typewriter reveal) ──
  function startStreaming() {
    showTyping(false);
    const stick = nearBottom();
    const empty = els.list.querySelector(".empty");
    if (empty) empty.remove();
    const now = new Date().toISOString();
    if (lastRenderedDay() !== dayKey(now)) els.list.appendChild(dayEl(now));
    const el = messageEl({ rol: "erizo", texto: "" }, true);
    const bubble = el.querySelector(".bubble");
    bubble.classList.add("streaming");
    els.list.appendChild(el);
    if (stick) scrollToBottom();
    streaming = { el, bubble, queue: "", finalMessage: null, chars: 0 };
  }

  function revealTick() {
    if (!streaming) { stopReveal(); return; }
    if (streaming.queue.length) {
      const backlog = streaming.queue.length;
      const n = Math.max(1, Math.ceil(backlog / 14));
      const chunk = streaming.queue.slice(0, n);
      streaming.queue = streaming.queue.slice(n);
      const stick = nearBottom();
      streaming.bubble.textContent += chunk;
      streaming.chars += chunk.length;
      if (/\S/.test(chunk) && streaming.chars % 3 < n) SFX.blip();
      if (stick) scrollToBottom();
      return;
    }
    if (streaming.finalMessage) finishStreaming();
  }

  function ensureReveal() {
    if (!revealTimer) revealTimer = setInterval(revealTick, 28);
  }

  function stopReveal() {
    if (revealTimer) clearInterval(revealTimer);
    revealTimer = null;
  }

  function finishStreaming() {
    const s = streaming;
    streaming = null;
    stopReveal();
    const m = s.finalMessage;
    s.bubble.classList.remove("streaming");
    s.bubble.textContent = m.texto;
    s.el.dataset.id = m.id;
    s.el.appendChild(timeEl(m));
    messages.push(m);
    avatarMood.talking = false;
    if (nearBottom()) scrollToBottom();
  }

  function dropStreaming() {
    if (!streaming) return;
    streaming.el.remove();
    streaming = null;
    stopReveal();
  }

  // ── Events from main ──
  const ERRORS = {
    sin_conexion: "No me pude conectar 😿 ¿Hay internet?",
    saturado: "Estoy un poquito mareado, los servidores de Claude están ocupados. ¿Lo intentamos otra vez?",
    sin_saldo: "Se acabó el saldo de la cuenta de Claude 🥺 Recárgalo en console.anthropic.com (o pega otra API key).",
    error: "Algo salió mal mientras pensaba mi respuesta.",
  };

  // Events that arrive before init() resolved are replayed after the first
  // render, otherwise renderAll() would wipe a reply that already started.
  let initialized = false;
  const earlyEvents = [];

  api.onEvent((event) => {
    if (!initialized) earlyEvents.push(event);
    else handleEvent(event);
  });

  const alreadyShown = (m) => !!m && messages.some((x) => x.id === m.id);

  function handleEvent(event) {
    switch (event.type) {
      case "start":
        setBusy(true);
        setStatus("pensando…");
        avatarMood.thinking = true;
        if (!streaming) showTyping(true);
        break;
      case "delta":
        if (!streaming) startStreaming();
        avatarMood.thinking = false;
        avatarMood.talking = true;
        setStatus("escribiendo…");
        streaming.queue += event.text;
        ensureReveal();
        break;
      case "emotion":
        avatarMood.emotionUntil = performance.now() + 2200;
        break;
      case "memory":
        SFX.memory();
        appendNote(`✨ ${names.mascota} guardó un recuerdo: ${event.texto}`);
        break;
      case "done":
        setBusy(false);
        setStatus(STATUS_IDLE);
        showTyping(false);
        avatarMood.thinking = false;
        if (alreadyShown(event.message)) {
          dropStreaming();
          avatarMood.talking = false;
        } else if (streaming) {
          streaming.finalMessage = event.message;
          ensureReveal();
        } else {
          appendMessage(event.message);
          SFX.pop();
        }
        break;
      case "error":
        setBusy(false);
        setStatus(STATUS_IDLE);
        showTyping(false);
        dropStreaming();
        avatarMood.thinking = false;
        avatarMood.talking = false;
        SFX.error();
        if (event.code === "api_key") {
          // A key that stopped working: offered, never in the way.
          if (hasApiKey) showSetup(`La API key no funciona. Pega una nueva o cancela: ${names.mascota} te responde desde la web.`);
        } else {
          appendNote(ERRORS[event.code] || ERRORS.error, {
            error: true,
            action: event.code === "sin_saldo" ? null : { label: "reintentar", run: () => api.retry() },
          });
        }
        break;
      case "pareja":
        for (const m of event.messages) if (!alreadyShown(m)) appendMessage(m);
        SFX.memory();
        avatarMood.emotionUntil = performance.now() + 2500;
        break;
      case "link":
        applyLink(event.status);
        updateMeta(event.changed);
        break;
      case "escribiendo":
        // The server's Ericito writing an answer (this one isn't thinking).
        if (busy) break;
        showTyping(event.on);
        avatarMood.thinking = event.on;
        setStatus(event.on ? "escribiendo…" : STATUS_IDLE);
        break;
      case "modo":
        if (event.live) {
          appendNote(event.modo === PARTNER_ID
            ? `💌 ${names.pareja} entró al chat. Ahora te responde.`
            : `${names.mascota} vuelve a responderte.`);
        }
        break;
      default:
        break;
    }
  }

  // ── Shared chat with the partner: who answers, connection, unread messages ──
  function applyNames(n) {
    names = n ? { mascota: n.mascota, pareja: n.pareja || "tu pareja" } : { mascota: "Ericito", pareja: "tu pareja" };
    els.petName.textContent = names.mascota;
    document.title = names.mascota;
  }

  function applyLink(status) {
    if (!status) return;
    link = status;
    applyNames(link.nombres);
    els.shared.hidden = !link.enabled;
    els.shared.classList.toggle("pareja", link.modo === PARTNER_ID);
    els.shared.textContent = link.modo === PARTNER_ID
      ? `💌 ${names.pareja} está aquí: ahora te responde`
      : `💌 ${names.pareja} también lee este chat`;
    els.linkStatus.hidden = !link.enabled || link.connected;
    els.input.placeholder = `Escríbele a ${link.modo === PARTNER_ID ? names.pareja : names.mascota}…`;
    if (!busy) setStatus();
    markPartnerReadIfVisible();
  }

  function markPartnerReadIfVisible() {
    if (link.unread && document.hasFocus()) api.markPartnerRead();
  }

  api.onSide((side) => {
    document.body.classList.toggle("side-left", side === "left");
    document.body.classList.toggle("side-right", side !== "left");
  });

  api.onShowSetup(() => showSetup());

  // ── Sending ──
  async function sendCurrent() {
    const text = els.input.value.trim();
    if (!text) return;
    // While the partner answers, she can write anytime: Ericito isn't involved.
    const toEricito = link.modo !== PARTNER_ID;
    if (toEricito && busy) {
      els.send.classList.remove("shake");
      void els.send.offsetWidth;
      els.send.classList.add("shake");
      return;
    }
    const res = await api.send(text);
    if (!res || !res.ok) return;
    els.input.value = "";
    autoGrow();
    appendMessage(res.message);
    SFX.send();
    if (res.sinRespuesta) noAnswerNote();
  }

  els.composer.addEventListener("submit", (e) => {
    e.preventDefault();
    sendCurrent();
  });

  // ── Sending a photo (whatever she typed goes along as its caption) ──
  async function loadImage(file) {
    try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch {}
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("no_image"));
      img.src = URL.createObjectURL(file);
    });
  }

  function toJpeg(source, maxSide, quality) {
    const w0 = source.naturalWidth || source.width;
    const h0 = source.naturalHeight || source.height;
    const scale = Math.min(1, maxSide / Math.max(w0, h0));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w0 * scale));
    canvas.height = Math.max(1, Math.round(h0 * scale));
    canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
    return { data: canvas.toDataURL("image/jpeg", quality), w: canvas.width, h: canvas.height };
  }

  els.photoInput.addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const toEricito = link.modo !== PARTNER_ID;
    if (toEricito && busy) return;
    try {
      const source = await loadImage(file);
      const full = toJpeg(source, 1600, 0.86);
      const mini = toJpeg(source, 480, 0.8);
      const res = await api.sendPhoto({ imagen: full.data, mini: mini.data, ancho: full.w, alto: full.h, texto: els.input.value.trim() });
      if (!res || !res.ok) throw new Error("send");
      els.input.value = "";
      autoGrow();
      appendMessage(res.message);
      SFX.send();
    } catch {
      appendNote("No pude mandar esa foto 🥺 Prueba con otra (JPG o PNG).", { error: true });
    }
  });

  els.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendCurrent();
    }
  });

  function autoGrow() {
    els.input.style.height = "auto";
    els.input.style.height = `${Math.min(els.input.scrollHeight, 104)}px`;
  }

  els.input.addEventListener("input", () => {
    autoGrow();
    const now = Date.now();
    if (now - lastTypingPing > 4000) {
      lastTypingPing = now;
      api.typing();
    }
  });

  // ── History paging ──
  els.older.addEventListener("click", async () => {
    if (!messages.length) return;
    const res = await api.older(messages[0].id);
    if (!res) return;
    const before = els.messages.scrollHeight - els.messages.scrollTop;
    messages = res.messages.concat(messages);
    hasMore = res.hasMore;
    renderAll();
    els.messages.scrollTop = els.messages.scrollHeight - before;
  });

  // ── Memories sheet ──
  const memoryDate = new Intl.DateTimeFormat("es", { day: "numeric", month: "short", year: "numeric" });

  async function openMemories() {
    const list = await api.memories();
    els.memoryList.textContent = "";
    if (!list || !list.length) {
      const li = document.createElement("li");
      li.className = "none";
      li.textContent = "Todavía no guardó ninguno. ¡Cuéntale cosas!";
      els.memoryList.appendChild(li);
    } else {
      list.forEach((m, i) => {
        const li = document.createElement("li");
        const text = document.createElement("span");
        text.textContent = m.texto;
        const date = document.createElement("small");
        date.textContent = memoryDate.format(new Date(m.fecha));
        text.appendChild(date);
        const forget = document.createElement("button");
        forget.type = "button";
        forget.textContent = "olvidar";
        forget.addEventListener("click", async () => {
          if (!forget.classList.contains("confirm")) {
            forget.classList.add("confirm");
            forget.textContent = "¿seguro?";
            return;
          }
          await api.deleteMemory(i + 1);
          openMemories();
        });
        li.append(text, forget);
        els.memoryList.appendChild(li);
      });
    }
    els.memories.hidden = false;
  }

  els.memoriesBtn.addEventListener("click", openMemories);
  els.memoriesClose.addEventListener("click", () => {
    els.memories.hidden = true;
    els.input.focus();
  });

  // Not linked to the web and no key: nobody can answer yet (said once).
  let notedNoAnswer = false;
  function noAnswerNote() {
    if (notedNoAnswer) return;
    notedNoAnswer = true;
    appendNote(`${names.mascota} aún no puede responderte aquí: inicia sesión en su web desde esta app.`);
  }

  // ── API key setup (optional: without it, the web's Ericito answers) ──
  function showSetup(message) {
    els.setup.hidden = false;
    els.setupError.hidden = !message;
    els.setupError.textContent = message || "";
    els.setupCancel.hidden = false;
    els.apiKey.value = "";
    setTimeout(() => els.apiKey.focus(), 50);
  }

  const SETUP_ERRORS = {
    formato: "Eso no parece una API key de Claude (empieza con sk-ant-).",
    invalida: "Claude no aceptó esa key. Revisa que esté bien copiada.",
    sin_conexion: "No hay conexión para probarla. Intenta de nuevo en un ratito.",
  };

  els.setupForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    els.saveKey.disabled = true;
    els.saveKey.textContent = "probando…";
    const res = await api.setApiKey(els.apiKey.value);
    els.saveKey.disabled = false;
    els.saveKey.textContent = "guardar";
    els.apiKey.value = "";
    if (res && res.ok) {
      hasApiKey = true;
      els.setup.hidden = true;
      SFX.memory();
      els.input.focus();
      return;
    }
    els.setupError.hidden = false;
    els.setupError.textContent = SETUP_ERRORS[res && res.error] || "No se pudo guardar la key.";
  });

  els.setupCancel.addEventListener("click", () => {
    els.setup.hidden = true;
    els.input.focus();
  });

  // ── Window chrome ──
  els.close.addEventListener("click", () => api.close());
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!els.viewer.hidden) { els.viewer.hidden = true; return; }
    if (!els.picker.hidden) { closePicker(); return; }
    if (!els.memories.hidden) { els.memories.hidden = true; return; }
    if (!els.setup.hidden) { els.setup.hidden = true; els.input.focus(); return; }
    api.close();
  });
  window.addEventListener("focus", () => {
    markPartnerReadIfVisible();
    if (!els.setup.hidden || !els.memories.hidden) return;
    els.input.focus();
  });

  // ── Boot ──
  (async function init() {
    const state = await api.init();
    if (!state) return;
    PA.setLook(state.apariencia, PA.wearInLook(state.apariencia)); // the shared pet's look and clothes (the avatar redraws every 110 ms)
    messages = state.messages || [];
    hasMore = !!state.hasMore;
    hasApiKey = !!state.hasApiKey;
    // Microsoft Store package: no key comes with it, so the key isn't optional
    // for whoever has no account on the web.
    if (state.store) {
      document.getElementById("setup-hint").textContent =
        "Para conversar, Ericito usa Claude con tu propia API key (console.anthropic.com → API Keys). " +
        "Se guarda cifrada solo en esta computadora y el uso se cobra en tu cuenta de Anthropic. " +
        "Para compartirlo con tu pareja, crea tu cuenta desde su menú (clic derecho en él).";
    }
    document.body.classList.toggle("side-left", state.side === "left");
    document.body.classList.toggle("side-right", state.side !== "left");
    applyLink(state.link);
    renderAll();
    scrollToBottom();
    if (state.busy) {
      setBusy(true);
      showTyping(true);
      setStatus("pensando…");
    }
    initialized = true;
    earlyEvents.splice(0).forEach(handleEvent);
    els.input.focus();
    // Asked for before this page had loaded (the setup is focused after this).
    if (state.showSetup) showSetup();
  })();
})();
