// src/pixel-renderer.js — Render window "view": draws Ericito as procedural
// pixel art on a <canvas> (see src/pixel-art.js) and animates him from the
// same IPC the old SVG renderer used (state-change, click/drag reactions,
// sounds) plus the chat moods sent by src/chat/chat-window.js (pet-mood,
// pet-action).
//
// Contract kept from the SVG renderer: a click reaction or drag reaction calls
// electronAPI.pauseCursorPolling() when it starts and resumeFromReaction()
// when it ends, so main's tick/state machine stays in sync.

(function () {
  "use strict";

  const PA = window.PixelArt;
  const { C, SPRITES } = PA;
  const api = window.electronAPI;

  const canvas = document.getElementById("pet-canvas");
  const ctx2d = canvas.getContext("2d");
  const offscreen = document.createElement("canvas");
  const offctx = offscreen.getContext("2d");

  let tc = window.themeConfig || {};
  let viewportOffsetY = 0;

  // ── Layout: integer device-pixel scale so every art pixel is a crisp square ──
  const TARGET_ART_WIDTH = 48;
  const LOCAL_W = 64; // hedgehog-local buffer (glancing right), mirrored on blit; room for wings
  let scale = 3;
  let GW = 48;
  let GH = 48;
  let originX = 0;
  let originY = 0;
  let frame = PA.createBuffer(GW, GH);
  let local = PA.createBuffer(LOCAL_W, GH);
  let imageData = null;

  let lastDrawAt = 0;
  let layoutKey = "";

  function computeLayout() {
    const dpr = window.devicePixelRatio || 1;
    const cssW = window.innerWidth;
    const cssH = window.innerHeight;
    // Setting canvas.width blanks it even to the same value, and a calm frame
    // can wait 50–125 ms: on Windows each spurious resize showed as a flicker.
    const key = [cssW, cssH, dpr, viewportOffsetY, JSON.stringify(tc.objectScale || null), JSON.stringify(tc.viewBox || null)].join("|");
    if (key === layoutKey) return;
    layoutKey = key;
    lastDrawAt = 0; // draw the next frame at once
    const cw = Math.max(1, Math.round(cssW * dpr));
    const ch = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== cw) canvas.width = cw;
    if (canvas.height !== ch) canvas.height = ch;

    const os = tc.objectScale || {};
    const vb = tc.viewBox || { width: 200, height: 200 };
    const widthRatio = os.imgWidthRatio || os.widthRatio || 0.9;
    const offsetRatio = os.imgOffsetX != null ? os.imgOffsetX : (os.offsetX != null ? os.offsetX : 0.05);
    const bottomRatio = os.imgBottom != null ? os.imgBottom : 0.05;

    const assetW = cssW * widthRatio * dpr;
    const assetH = assetW * (vb.height / vb.width);
    const assetX = cssW * offsetRatio * dpr;
    const assetBottom = (cssH - cssH * bottomRatio - viewportOffsetY) * dpr;

    scale = Math.max(2, Math.floor(assetW / TARGET_ART_WIDTH));
    GW = Math.max(TARGET_ART_WIDTH, Math.floor(assetW / scale));
    GH = Math.max(36, Math.floor(assetH / scale));
    originX = Math.round(assetX + (assetW - GW * scale) / 2);
    originY = Math.round(assetBottom - GH * scale);

    frame = PA.createBuffer(GW, GH);
    local = PA.createBuffer(LOCAL_W, GH);
    offscreen.width = GW;
    offscreen.height = GH;
    imageData = offctx.createImageData(GW, GH);
  }

  window.addEventListener("resize", computeLayout);
  computeLayout();

  // ── Inputs from main ──
  let mainState = "idle";
  let mainSvg = "";
  let dnd = false;
  let lowPowerIdleMode = false;
  let chat = { open: false, side: "right", mood: null, unread: 0 };

  let clickReaction = null; // { until, timer }
  let dragging = false;
  let dragDir = 0;
  let dragEndedAt = -Infinity;

  // ── Animation state ──
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  let facing = 1;
  let lastScreenX = window.screenX;
  let lastScreenY = window.screenY;
  let lastMoveAt = -Infinity;
  let moveDir = 1;
  let walkPhase = 0;
  let lastStepSign = 0;

  let nextBlinkAt = performance.now() + rand(1500, 4000);
  let blinkUntil = 0;
  let nextFidgetAt = performance.now() + rand(4000, 8000);
  let nextZzzAt = 0;
  let zzzToggle = false;
  let action = null;      // one-shot animation { name, start, dur, data }
  let wakeStart = -Infinity;
  let talkMouthOpen = false;
  let nextTalkFlipAt = 0;
  let idleSince = performance.now();

  const particles = [];

  // ── Particles ──
  function spawn(spr, x, y, opts = {}) {
    particles.push({
      spr, x, y,
      vx: opts.vx || 0, vy: opts.vy || 0, ay: opts.ay || 0,
      wobble: opts.wobble || 0, wobbleSpeed: opts.wobbleSpeed || 6,
      born: performance.now(), ttl: opts.ttl || 1200, delay: opts.delay || 0, soft: !!opts.soft,
      phase: Math.random() * Math.PI * 2,
    });
  }

  function updateParticles(now, dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      const age = now - p.born - p.delay;
      if (age < 0) continue;
      if (age > p.ttl) { particles.splice(i, 1); continue; }
      p.vy += p.ay * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  function drawParticles(now) {
    for (const p of particles) {
      const age = now - p.born - p.delay;
      if (age < 0) continue;
      const remaining = 1 - age / p.ttl;
      if (remaining < 0.25 && Math.floor(now / 90) % 2 === 0) continue; // fade by blinking
      const wx = p.wobble ? Math.sin(p.phase + (age / 1000) * p.wobbleSpeed) * p.wobble : 0;
      PA.blitSprite(frame, p.spr, Math.round(p.x + wx - p.spr.w / 2), Math.round(p.y - p.spr.h / 2));
    }
  }

  // ── One-shot actions ──
  // Each returns pose tweaks for progress u (0..1) / elapsed ms e and may spawn
  // particles once (guarded by data flags). `head` is the head-top anchor in
  // frame coordinates.
  function hopCurve(u, height) {
    if (u < 0.18) return { lift: 0, squash: 0.2 * (u / 0.18) };
    if (u < 0.78) {
      const k = (u - 0.18) / 0.6;
      return { lift: Math.round(height * Math.sin(Math.PI * k)), squash: -0.14 };
    }
    return { lift: 0, squash: 0.2 * (1 - (u - 0.78) / 0.22) };
  }

  function once(a, key) {
    if (a.data[key]) return false;
    a.data[key] = true;
    return true;
  }

  const ACTIONS = {
    // Click on Ericito: > < squeeze, little hop with paws up, hearts.
    heart: { dur: 2000, apply(st, a, u, e, head) {
      const h = hopCurve(Math.min(1, u / 0.5), 5);
      st.pose.lift = h.lift; st.pose.squash = h.squash;
      st.pose.eyes = "squint";
      st.pose.blush = true;
      st.pose.mouth = u > 0.15 ? "o" : "none";
      st.pose.arms = h.lift > 0 || u > 0.5 ? "up" : "down";
      if (u > 0.3 && once(a, "hearts")) {
        for (let i = 0; i < 4; i++) {
          spawn(i % 2 ? SPRITES.heartSmall : SPRITES.heart, head.x + rand(-9, 9), head.y + 2,
            { vy: rand(-11, -8), vx: rand(-3, 3), wobble: 1.5, ttl: 1200, delay: i * 170 });
        }
      }
    } },
    // Idle fidgets.
    sniff: { dur: 1500, apply(st, a, u, e) {
      st.pose.nose = Math.floor(e / 110) % 2;
      st.pose.ear = u > 0.2 && u < 0.8 ? 1 : 0;
      st.bob = Math.floor(e / 220) % 2 ? 1 : 0;
    } },
    hop: { dur: 650, apply(st, a, u) {
      const h = hopCurve(u, 4);
      st.pose.lift = h.lift; st.pose.squash = h.squash;
      if (h.lift > 0) { st.pose.eyes = "happy"; st.pose.arms = "up"; }
    } },
    ruffle: { dur: 800, apply(st, a, u, e) {
      st.pose.spike = Math.sin(e / 40) > 0 ? 1.4 : 0.3;
      st.pose.eyes = "squint";
      st.shiftX = Math.floor(e / 60) % 2 ? 1 : 0;
    } },
    look: { dur: 2400, apply(st, a, u) {
      st.pose.look = u < 0.4 ? -1 : (u < 0.8 ? 1 : 0);
    } },
    stretch: { dur: 1600, apply(st, a, u) {
      if (u > 0.15 && u < 0.8) {
        st.pose.arms = "up"; st.pose.squash = -0.1; st.pose.eyes = "closed"; st.pose.mouth = "o";
      }
    } },
    wave: { dur: 1600, apply(st, a, u, e) {
      st.pose.arms = "wave"; st.pose.legPhase = e / 120;
      st.pose.eyes = "happy"; st.pose.mouth = "smile";
    } },
    yawn: { dur: 1800, apply(st, a, u) {
      if (u > 0.1 && u < 0.85) { st.pose.mouth = "o"; st.pose.eyes = "closed"; st.pose.squash = -0.08; }
    } },
    cozy: { dur: 1800, apply(st) {
      st.pose.eyes = "happy"; st.pose.blush = true; st.pose.mouth = "smile";
    } },
    // Chat emotions (first tag of a reply, see src/chat/claude-service.js).
    feliz: { dur: 1800, apply(st, a, u, e, head) {
      const k = (u * 2) % 1;
      const h = hopCurve(k, 4);
      st.pose.lift = h.lift; st.pose.squash = h.squash;
      st.pose.eyes = "happy"; st.pose.mouth = "open"; st.pose.arms = "up";
      if (once(a, "spark")) {
        spawn(SPRITES.sparkSmall, head.x - 12, head.y + 4, { vy: -8, ttl: 900 });
        spawn(SPRITES.spark, head.x + 11, head.y + 1, { vy: -9, ttl: 1000, delay: 200 });
        spawn(SPRITES.sparkSmall, head.x, head.y - 3, { vy: -7, ttl: 900, delay: 420 });
      }
    } },
    enamorado: { dur: 2600, apply(st, a, u, e, head) {
      st.pose.eyes = "happy"; st.pose.blush = true; st.pose.mouth = "smile";
      st.bob = Math.floor(e / 300) % 2 ? 1 : 0;
      if (once(a, "hearts")) {
        for (let i = 0; i < 6; i++) {
          spawn(i % 3 ? SPRITES.heartSmall : SPRITES.heart, head.x + rand(-12, 12), head.y + rand(0, 4),
            { vy: rand(-11, -7), vx: rand(-4, 4), wobble: 2, ttl: 1400, delay: i * 210 });
        }
      }
    } },
    risa: { dur: 2000, apply(st, a, u, e) {
      st.pose.eyes = "squint"; st.pose.mouth = "open";
      st.pose.lift = Math.floor(e / 120) % 2 ? 2 : 0;
      st.pose.squash = st.pose.lift ? -0.06 : 0.08;
      st.shiftX = Math.floor(e / 90) % 2 ? 1 : -1;
    } },
    sorpresa: { dur: 1600, apply(st, a, u, e, head) {
      const h = hopCurve(Math.min(1, u / 0.45), 3);
      st.pose.lift = h.lift; st.pose.squash = h.squash;
      st.pose.eyes = "wide"; st.pose.mouth = "o"; st.pose.spike = 1.5; st.pose.arms = "up";
      if (once(a, "bang")) spawn(SPRITES.bang, head.x + 12, head.y - 1, { vy: -3, ttl: 1300 });
    } },
    ternura: { dur: 2800, apply(st, a, u, e, head) {
      st.pose.eyes = "happy"; st.pose.blush = true; st.pose.mouth = "smile";
      st.shiftX = Math.round(Math.sin(e / 380));
      if (once(a, "heart")) spawn(SPRITES.heart, head.x, head.y, { vy: -6, wobble: 1, ttl: 1800, delay: 300 });
    } },
    baile: { dur: 3200, apply(st, a, u, e, head) {
      const beat = Math.floor(e / 400);
      const k = (e % 400) / 400;
      const h = hopCurve(k, 3);
      st.pose.lift = h.lift; st.pose.squash = h.squash;
      st.pose.look = beat % 2 ? 1 : -1;
      st.shiftX = beat % 2 ? 1 : -1;
      st.pose.eyes = beat % 4 === 3 ? "squint" : "happy";
      st.pose.mouth = beat % 2 ? "open" : "smile";
      st.pose.arms = "wave"; st.pose.legs = "walk"; st.pose.legPhase = e / 70;
      if (!a.data["note" + beat] && beat < 8) {
        a.data["note" + beat] = true;
        spawn(beat % 2 ? SPRITES.note : SPRITES.noteSingle, head.x + rand(-13, 13), head.y + 2,
          { vy: -8, wobble: 2, ttl: 1100 });
      }
    } },
    pensativo: { dur: 2200, apply(st, a, u, e, head) {
      st.pose.eyes = "look-up"; st.pose.mouth = "flat"; st.pose.look = 1;
      st.pose.nose = Math.floor(e / 500) % 2;
      if (once(a, "q")) spawn(SPRITES.question, head.x + 11, head.y - 2, { vy: -2, ttl: 2000 });
    } },
    recuerdo: { dur: 1700, apply(st, a, u, e, head) {
      st.pose.eyes = u < 0.5 ? "wide" : "happy";
      st.pose.ear = 1; st.pose.spike = u < 0.4 ? 0.8 : 0; st.pose.arms = "up";
      if (once(a, "star")) {
        spawn(SPRITES.star, head.x, head.y - 2, { vy: -5, ttl: 1500 });
        spawn(SPRITES.sparkSmall, head.x - 11, head.y + 4, { vy: -8, ttl: 900, delay: 150 });
        spawn(SPRITES.sparkSmall, head.x + 11, head.y + 4, { vy: -8, ttl: 900, delay: 300 });
      }
    } },
    saludo: { dur: 1600, apply(st, a, u, e, head) {
      const h = hopCurve(Math.min(1, u / 0.5), 4);
      st.pose.lift = h.lift; st.pose.squash = h.squash;
      st.pose.eyes = "happy"; st.pose.mouth = "open"; st.pose.ear = 1;
      st.pose.arms = "wave"; st.pose.legPhase = e / 110;
      if (once(a, "s")) spawn(SPRITES.heartSmall, head.x + 10, head.y, { vy: -8, ttl: 1000, delay: 250 });
    } },
    // A letter from the partner arrives: it drops from the sky, he jumps with joy.
    carta: { dur: 2400, apply(st, a, u, e, head) {
      if (once(a, "drop")) spawn(SPRITES.letter, head.x, -4, { vy: (head.y + 2) / 0.7, ttl: 700 });
      if (u < 0.3) { st.pose.eyes = "wide"; st.pose.spike = 1.2; st.pose.arms = "up"; }
      else {
        const h = hopCurve(Math.min(1, (u - 0.3) / 0.35), 5);
        st.pose.lift = h.lift; st.pose.squash = h.squash;
        st.pose.eyes = "squint"; st.pose.blush = true; st.pose.mouth = "o"; st.pose.arms = "up";
        if (once(a, "hearts")) {
          for (let i = 0; i < 5; i++) {
            spawn(i % 2 ? SPRITES.heartSmall : SPRITES.heart, head.x + rand(-12, 12), head.y + 4,
              { vy: rand(-11, -7), vx: rand(-3, 3), wobble: 1.5, ttl: 1300, delay: i * 160 });
          }
        }
      }
    } },
    aterrizaje: { dur: 380, apply(st, a, u) {
      st.pose.squash = 0.22 * (1 - u);
      st.pose.eyes = u < 0.5 ? "squint" : "open";
    } },
    // Too much love or shaking (main's src/state/dizzy.js): eyes spinning,
    // tongue out, swaying on wobbly legs, stars around his head.
    mareado: { dur: 3800, apply(st, a, u, e) {
      st.pose.eyes = Math.floor(e / 170) % 2 ? "dizzy" : "dizzy2";
      st.pose.mouth = "tongue";
      st.pose.look = Math.round(Math.sin(e / 160));
      st.pose.legs = "walk"; st.pose.legPhase = e / 190;
      st.shiftX = Math.round(Math.sin(e / 140) * 2);
      st.pose.squash = u < 0.08 ? 0.18 : (Math.floor(e / 400) % 2 ? 0.05 : -0.04);
      if (u > 0.85) st.pose.eyes = "half"; // coming back to himself
      st.dizzy = u < 0.92;
    } },
    // Sick or dirty: a sneeze now and then (like on the web).
    estornudo: { dur: 1500, apply(st, a, u, e, head) {
      if (u < 0.5) {
        st.pose.eyes = "half"; st.pose.mouth = "o";
        st.pose.squash = -0.12 * (u / 0.5); // breathing in
        st.pose.nose = Math.floor(e / 90) % 2;
      } else if (u < 0.7) {
        st.pose.eyes = "squint"; st.pose.mouth = "open"; st.pose.squash = 0.2; st.pose.spike = 1.4;
        if (once(a, "achis")) {
          spawn(SPRITES.dustSmall, head.x + 9 * facing, head.y + 12, { vx: 14 * facing, vy: -2, ttl: 450 });
          spawn(SPRITES.drop, head.x + 7 * facing, head.y + 11, { vx: 9 * facing, vy: -4, ay: 40, ttl: 500 });
        }
      } else {
        st.pose.eyes = "half"; st.pose.mouth = "flat";
      }
    } },
  };
  const EMOTION_ALIASES = { triste: "ternura", amor: "enamorado", feliz: "feliz", sorprendido: "sorpresa" };
  const FIDGETS = ["sniff", "sniff", "hop", "ruffle", "look", "look", "stretch", "wave", "cozy"];
  // What he fidgets with depends on how he's doing: sick or dirty he sneezes,
  // sleepy he yawns, sad he doesn't hop, very happy he dances.
  function fidgets() {
    if (!needs) return FIDGETS;
    let list = FIDGETS.slice();
    if (needs.alegria < 50 || needs.enfermo) list = list.filter((f) => f !== "hop");
    if (needs.enfermo || needs.limpieza < 30) list.push("estornudo", "estornudo");
    if (needs.energia < 20) list.push("yawn", "yawn");
    if (needs.alegria >= 75 && !needs.enfermo) list.push("baile");
    return list;
  }

  function startAction(name) {
    const resolved = ACTIONS[name] ? name : EMOTION_ALIASES[name];
    if (!resolved || !ACTIONS[resolved]) return;
    action = { name: resolved, start: performance.now(), dur: ACTIONS[resolved].dur, data: {} };
  }

  // ── Main → renderer IPC ──
  function isSleepState(state) {
    return state === "sleeping" || state === "dozing" || state === "collapsing" || state === "yawning";
  }

  api.onThemeConfig((cfg) => { tc = cfg || {}; computeLayout(); });
  api.onViewportOffset((offsetY) => {
    viewportOffsetY = Number.isFinite(offsetY) ? Math.max(0, Math.round(offsetY)) : 0;
    computeLayout();
  });

  api.onStateChange((state, svg) => {
    cancelClickReaction();
    const wasSleeping = isSleepState(mainState);
    mainState = state;
    mainSvg = svg || "";
    if (state === "waking" || (wasSleeping && state === "idle")) {
      wakeStart = performance.now();
      particles.length = 0;
    }
    if (isSleepState(state)) {
      action = null;
      nextZzzAt = performance.now() + 900;
    }
    idleSince = performance.now();
  });

  api.onDndChange((enabled) => { dnd = !!enabled; });
  api.onLowPowerIdleModeChange((enabled) => { lowPowerIdleMode = !!enabled; });
  api.onWakeFromDoze(() => { wakeStart = performance.now(); });

  api.onPlayClickReaction((_svg, duration) => {
    cancelClickReaction();
    api.pauseCursorPolling();
    // Dizzy: more pokes don't stop it; asleep on the web: he just stirs.
    if (action && action.name === "mareado") { /* keeps spinning */ }
    else if (needs && needs.dormido) spawn(ZETA_SMALL, lastHead.x + 6 * facing, aboveHat() - 2, { vy: -5, vx: 2 * facing, wobble: 1, ttl: 1600 });
    else startAction("heart");
    const ms = Number.isFinite(duration) && duration > 0 ? duration : ACTIONS.heart.dur;
    clickReaction = { timer: setTimeout(endClickReaction, ms) };
  });

  function endClickReaction() {
    if (!clickReaction) return;
    clickReaction = null;
    api.resumeFromReaction();
  }

  function cancelClickReaction() {
    if (!clickReaction) return;
    clearTimeout(clickReaction.timer);
    clickReaction = null;
  }

  api.onStartDragReaction((direction) => {
    if (dnd) return;
    if (!dragging) {
      cancelClickReaction();
      api.pauseCursorPolling();
      action = null;
      const head = lastHead;
      spawn(SPRITES.drop, head.x + 11, head.y + 3, { vy: -12, ay: 60, vx: 5, ttl: 650 });
    }
    dragging = true;
    dragDir = direction === "left" ? -1 : direction === "right" ? 1 : dragDir;
  });

  api.onEndDragReaction(() => {
    if (!dragging) return;
    dragging = false;
    dragEndedAt = performance.now();
    startAction("aterrizaje");
    const ground = GH - 2;
    spawn(SPRITES.dust, GW / 2 - 12, ground - 2, { vx: -8, vy: -3, ttl: 420 });
    spawn(SPRITES.dust, GW / 2 + 12, ground - 2, { vx: 8, vy: -3, ttl: 420 });
    api.resumeFromReaction();
  });

  if (typeof api.onPetMood === "function") {
    api.onPetMood((payload) => {
      if (!payload || typeof payload !== "object") return;
      const wasOpen = chat.open;
      chat = {
        open: !!payload.open,
        side: payload.side === "left" ? "left" : "right",
        mood: payload.mood || null,
        unread: Number(payload.unread) || 0,
      };
      if (chat.open && !wasOpen && !isSleepState(mainState)) startAction("saludo");
      idleSince = performance.now();
    });
  }

  if (typeof api.onPetAction === "function") {
    api.onPetAction((name) => {
      if (typeof name !== "string" || isSleepState(mainState) || dragging) return;
      startAction(name);
      idleSince = performance.now();
    });
  }

  // ── The hat the shared web pet wears (src/chat/partner-link.js) ──
  // Its colors are PixelArt's extra colors (`PA.ink`, 64 and up, the same
  // ones his clothes use) so it blits like any sprite; a hat put on while
  // he's on screen drops onto his head.
  let hat = null; // { id, w, h, px, dx, dy, ojos }
  let hatDropAt = -Infinity;

  function setHat(gorro, opts = {}) {
    if (!gorro || !Array.isArray(gorro.filas) || !gorro.filas.length) { hat = null; return; }
    const slot = {};
    for (const ch of Object.keys(gorro.colores || {}).slice(0, 64)) {
      const n = parseInt(gorro.colores[ch].slice(1), 16);
      slot[ch] = PA.ink([n >> 16, (n >> 8) & 255, n & 255]);
    }
    const w = gorro.filas[0].length;
    const h = gorro.filas.length;
    const px = new Uint8Array(w * h);
    gorro.filas.forEach((row, y) => {
      for (let x = 0; x < w; x++) if (slot[row[x]]) px[y * w + x] = slot[row[x]];
    });
    if (!opts.initial && (!hat || hat.id !== gorro.id)) {
      hatDropAt = performance.now();
      if (!isSleepState(mainState) && !dragging) startAction("cozy");
    }
    hat = { id: gorro.id, w, h, px, dx: gorro.dx || 0, dy: gorro.dy || 0, ojos: !!gorro.ojos };
  }
  if (typeof api.onPetHat === "function") api.onPetHat(setHat);
  // The shared pet's look: a dog, a cat… (every frame draws the current one),
  // and what he wears and the web's roulette put on him (partner-link.js adds
  // them to the look): his clothes and `piel` (his colors) are PixelArt's,
  // as on the web (`PA.wearInLook`); `efecto` is soft snow over him, or a
  // sleigh crossing above now and then while he waves.
  let skin = null;
  let effect = null;
  if (typeof api.onPetLook === "function") {
    api.onPetLook((look) => {
      PA.setLook(look, PA.wearInLook(look));
      skin = look && typeof look.piel === "string" ? look.piel : null;
      effect = look && typeof look.efecto === "string" ? look.efecto : null;
    });
  }
  // How the shared pet is doing (src/chat/partner-link.js → main): his meters
  // 0–100 (comida, limpieza, energia, alegria, salud) and dormido/enfermo.
  // null: not linked / unknown, and he just looks fine.
  let needs = null;
  if (typeof api.onPetNeeds === "function") {
    api.onPetNeeds((estado) => { needs = estado && typeof estado === "object" ? estado : null; });
  }

  // The effects' colors get palette slots of their own: 48–63, the top of
  // the base palette that PixelArt leaves free (its own colors end at 32,
  // what he wears and the hat are 64 and up); `framePalette` puts them in.
  const FX_BASE = 48;
  // (14 "o": the reindeer nose's glow, set every frame by drawReindeerNose;
  // 15 "z": the Zzz)
  const FX_COLORS = ["#ffffff", "#c4e8ff", "#ef4a5a", "#b52a3b", "#ffd84a", "#d9a514", "#3b2416", "#b07a45", "#6e4627", "#000000", "#62c246", "#3a8a2c", "#5aa9e6", "#ffb3b3", "#ff6b6b", "#4b7bec"].map((hex) => {
    const v = parseInt(hex.slice(1), 16);
    return [v >> 16, (v >> 8) & 255, v & 255, 255];
  });
  if (Math.max(...Object.values(C)) >= FX_BASE) console.warn("pixel-renderer: PixelArt's colors reach the effects' slots");
  const FX_KEYS = { w: 0, c: 1, r: 2, R: 3, y: 4, Y: 5, k: 6, n: 7, N: 8, e: 9, g: 10, G: 11, b: 12, p: 13, o: 14, z: 15 };
  const fx = (key) => FX_BASE + FX_KEYS[key];
  function fxSprite(rows) {
    const w = rows[0].length;
    const px = new Uint8Array(w * rows.length);
    rows.forEach((row, y) => { for (let x = 0; x < w; x++) if (row[x] in FX_KEYS) px[y * w + x] = FX_BASE + FX_KEYS[row[x]]; });
    return { w, h: rows.length, px };
  }
  // His Zzz when he sleeps: the web's "zeta" shape in a vivid blue that
  // shows on a white window and on a dark wallpaper alike (the old light
  // blue looked gray on white; the web's dark ink vanishes on dark).
  const ZETA = fxSprite(["zzzzz", "...z.", "..z..", ".z...", "zzzzz"]);
  const ZETA_SMALL = fxSprite(["zzzz", "..z.", ".z..", "zzzz"]);
  const FLAKE = fxSprite([".c.", "cwc", ".c."]);
  const FLAKE_SMALL = fxSprite(["w"]);
  const SPARK_GOLD = fxSprite(["y"]);
  // A little sleigh with a gift sack, pulled by a reindeer with a red nose
  // (two frames: legs out, legs in).
  const SLEIGH_TOP = [
    "...................k.k..",
    "...................kNk..",
    "...ww.............knnnk.",
    "..wcww............knenkr",
    "..kkkkkk.........knnnk..",
    ".krrrrrrk..yyyy.knnnnk..",
    "krrrrrrrrk......knnnnk..",
  ];
  const SLEIGH = [
    fxSprite([...SLEIGH_TOP, "krryyyyrrk.......kN.Nk..", ".kkkkkkkkk.......N...N..", "YYYYYYYYYYYY............"]),
    fxSprite([...SLEIGH_TOP, "krryyyyrrk.......kNNNk..", ".kkkkkkkkk........NN....", "YYYYYYYYYYYY............"]),
  ];
  // What he needs, in his thought bubble (like the web's apple): medicine,
  // food, sleep, a bath, a game.
  const NEED_ICONS = {
    enfermo: fxSprite([
      ".kkkkkk.",
      "krrrwwwk",
      "kRrrwwck",
      ".kkkkkk.",
    ]),
    hambre: fxSprite([
      "....Gg.",
      "...G...",
      ".rrRrr.",
      "rrwrrrR",
      "rwrrrrR",
      "rrrrrrR",
      ".rrrrR.",
      "..RRR..",
    ]),
    sueno: ZETA,
    sucio: fxSprite([
      ".bb.....",
      "bwcb....",
      "bccb.bb.",
      ".bb.bwcb",
      "....bccb",
      ".....bb.",
    ]),
    aburrido: fxSprite([
      ".RRRR.",
      "RrwrrR",
      "RwrrrR",
      "RrrrrR",
      "RrrrrR",
      ".RRRR.",
    ]),
  };
  const FLY = fxSprite(["c.c", ".k."]); // two wings and a body
  // Dirt on him when he needs a bath (the web's DIRT spots, in mud colors).
  const DIRT = [[-10, -4], [9, 0], [-4, 6], [12, -8], [-13, 4], [3, -6], [6, 9], [-8, -10], [0, 3], [10, 6]];
  const MUD = FX_BASE + FX_KEYS.N;
  const MUD_L = FX_BASE + FX_KEYS.n;

  // The needs he has now, the most urgent first (the same thresholds as the
  // web's: what makes him look hungry there makes him look hungry here).
  function activeNeeds() {
    if (!needs || needs.dormido) return [];
    const list = [];
    if (needs.enfermo) list.push("enfermo");
    if (needs.comida < 25) list.push("hambre");
    if (needs.energia < 20) list.push("sueno");
    if (needs.limpieza < 20) list.push("sucio");
    if (needs.alegria < 25) list.push("aburrido");
    return list;
  }

  function drawDirt(buf, info) {
    if (!needs || needs.limpieza >= 55) return;
    const spots = Math.min(DIRT.length, Math.ceil((55 - needs.limpieza) / 5.5));
    const onHim = (x, y) => PA.get(buf, x, y) !== 0;
    for (const [dx, dy] of DIRT.slice(0, spots)) {
      const x = Math.round(info.cx + dx);
      const y = Math.round(info.cy + dy);
      if (onHim(x, y)) PA.set(buf, x, y, MUD);
      if (onHim(x + 1, y)) PA.set(buf, x + 1, y, MUD_L);
      if (onHim(x, y + 1)) PA.set(buf, x, y + 1, MUD_L);
    }
  }

  // Sweat when he's sick, flies when he's very dirty (every ~0.9 s).
  let nextAmbientAt = 0;
  function needAmbient(now) {
    if (!needs || needs.dormido || dragging || now < nextAmbientAt) return;
    nextAmbientAt = now + 900;
    if (needs.enfermo) {
      spawn(SPRITES.drop, lastHead.x + 11 * facing, lastHead.y + 5, { vy: 5, ay: 18, ttl: 900, soft: true });
    } else if (needs.limpieza < 20) {
      spawn(FLY, lastHead.x + rand(-16, 16), lastHead.y + rand(-4, 10), { vx: rand(-4, 4), vy: rand(-3, 3), wobble: 2, wobbleSpeed: 9, ttl: 900, soft: true });
    }
  }

  // Every 7.5 s, for 2.5 s, a thought bubble with what he needs (taking turns
  // when it's more than one).
  function drawNeedBubble(now, head) {
    const list = activeNeeds();
    if (!list.length || Math.floor(now / 2500) % 3 !== 0) return;
    const icon = NEED_ICONS[list[Math.floor(now / 7500) % list.length]];
    const w = icon.w + 4;
    const h = icon.h + 4;
    const bx = Math.round(facing > 0 ? head.x + 4 : head.x - 4 - w);
    const by = Math.max(0, Math.round(aboveHat() - h - 3));
    PA.fillRect(frame, bx, by, w, h, C.OUT);
    PA.fillRect(frame, bx + 1, by + 1, w - 2, h - 2, C.BUBBLE);
    for (const [cx, cy] of [[bx, by], [bx + w - 1, by], [bx, by + h - 1], [bx + w - 1, by + h - 1]]) PA.set(frame, cx, cy, 0);
    PA.blitSprite(frame, icon, bx + 2, by + 2);
    const tx = Math.round(facing > 0 ? bx + 1 : bx + w - 3);
    PA.fillRect(frame, tx, by + h + 1, 2, 2, C.OUT);
    PA.set(frame, tx + (facing > 0 ? 0 : 1), by + h + 1, C.BUBBLE);
  }

  // The top of what he wears on his head (his head's top without a hat):
  // the Zzz and the thought bubble start above it, not over the antlers.
  function aboveHat() {
    if (!hat || hat.ojos) return lastHead.y;
    return Math.min(lastHead.y, lastHead.y + hat.dy);
  }

  // The reindeer suit ("traje_reno") is antlers AND a red nose (like the
  // web's drawHatExtras): a dark rim, the red nose over his own, a shine; at
  // night or asleep it glows, softly pulsing. Drawn into his own buffer
  // (only over him) so it turns with him.
  function drawReindeerNose(buf, info, now) {
    if (!hat || hat.id !== "traje_reno" || !Number.isFinite(info.noseLeft)) return;
    const nx = Math.round(info.noseLeft);
    const ny = Math.round(info.noseY);
    const onHim = (x, y) => PA.get(buf, x, y) !== 0;
    const paint = (x, y, w, h, c) => {
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (onHim(x + i, y + j)) PA.set(buf, x + i, y + j, c);
    };
    const hour = new Date().getHours();
    const glowing = isSleepState(mainState) || (needs && needs.dormido) || hour >= 19 || hour < 6;
    if (glowing) {
      // The glow over his face: the face color mixed with red, breathing.
      const k = 0.3 + 0.15 * Math.sin(now / 200);
      const face = PA.palette()[C.FUR] || [251, 217, 174, 255];
      FX_COLORS[FX_KEYS.o] = [0, 1, 2].map((i) => Math.round(face[i] + ([255, 107, 107][i] - face[i]) * k)).concat(255);
      paint(nx - 2, ny - 2, 8, 6, fx("o"));
    }
    paint(nx - 1, ny - 1, 6, 4, fx("k"));
    paint(nx, ny, 4, 2, fx("r"));
    paint(nx, ny, 1, 1, fx("p"));
  }

  // Dizzy: three stars going round his head.
  function drawDizzyStars(now, head) {
    for (let i = 0; i < 3; i++) {
      const a = now / 170 + (i * Math.PI * 2) / 3;
      PA.blitSprite(frame, SPRITES.sparkSmall, Math.round(head.x + Math.cos(a) * 13 - 1), Math.round(head.y - 4 + Math.sin(a) * 3 - 1));
    }
  }

  let nextSnowAt = 0;
  let sleighAt = 0;
  let nextSleighAt = performance.now() + 20000;
  function drawEffects(now) {
    if (isSleepState(mainState)) { sleighAt = 0; return; }
    if ((effect === "nieve" || skin === "piel_cristal") && now > nextSnowAt) {
      nextSnowAt = now + 200;
      spawn(Math.random() < 0.65 ? FLAKE_SMALL : FLAKE, lastHead.x + rand(-20, 20), Math.max(0, lastHead.y - 14), { vy: rand(7, 12), ttl: 2600, wobble: 1.2, wobbleSpeed: 2, soft: true });
    }
    if (effect !== "trineo") { sleighAt = 0; return; }
    if (!sleighAt && now > nextSleighAt) {
      sleighAt = now;
      if (!dragging && !action) startAction("saludo");
    }
    if (!sleighAt) return;
    const k = (now - sleighAt) / 3600;
    if (k >= 1) { sleighAt = 0; nextSleighAt = now + 40000 + rand(0, 20000); return; }
    const spr = SLEIGH[Math.floor(now / 160) % 2];
    const x = Math.round(-spr.w + k * (GW + spr.w));
    const y = Math.max(0, Math.round(lastHead.y - 24 + Math.sin(k * Math.PI * 2) * 2));
    PA.blitSprite(frame, spr, x, y);
    if (Math.random() < 0.5) spawn(SPARK_GOLD, x + 1, y + 8, { vx: -8, ttl: 500, soft: true });
  }
  // This frame's colors: his look's (the roulette's look in it already),
  // sick or not, and the effects' slots; what he wears and the hat are
  // PixelArt's extra colors (64 and up), read by PA.toRGBA past the palette.
  const framePalettes = new Map();
  function framePalette() {
    const base = PA.palette();
    let p = framePalettes.get(base);
    if (!p) { p = base.slice(); framePalettes.set(base, p); }
    for (let i = 1; i < 64; i++) p[i] = base[i];
    // Sick: a little green, like on the web (his own colors only, not the
    // hat, the effects or the hearts).
    if (needs && needs.enfermo) {
      for (const i of SICK_TINTED) {
        const c = p[i];
        if (c) p[i] = [Math.round(c[0] * 0.78), Math.min(255, Math.round(c[1] * 0.95 + 28)), Math.round(c[2] * 0.7), c[3]];
      }
    }
    for (let k = 0; k < FX_COLORS.length; k++) p[FX_BASE + k] = FX_COLORS[k];
    p.length = Math.min(p.length, 64); // nothing stale past it: the extra colors show through
    return p;
  }
  const SICK_TINTED = [C.OUT, C.SP_D, C.SP_M, C.SP_L, C.SP_T, C.FUR, C.FUR_S, C.SKIN, C.SKIN_D, C.NOSE, C.SOLE, C.EDGE];

  // Fall from above, then one small bounce (like on the web).
  function hatDrop(now) {
    const k = (now - hatDropAt) / 480;
    if (k >= 1) return 0;
    const fall = k < 0.7 ? (k / 0.7) ** 2 : 1 - Math.sin(((k - 0.7) / 0.3) * Math.PI) * 0.12;
    return Math.round((1 - fall) * 30);
  }

  // ── Sounds (theme sounds from main: { url, volume }) ──
  const audioCache = {};
  function cacheAudio(url) {
    if (typeof url !== "string" || !url) return null;
    if (!audioCache[url]) {
      audioCache[url] = new Audio(url);
      audioCache[url].preload = "auto";
    }
    return audioCache[url];
  }
  api.onPreloadSounds((payload) => {
    const urls = Array.isArray(payload) ? payload : (payload && payload.urls) || [];
    urls.forEach(cacheAudio);
  });
  api.onPlaySound((payload) => {
    const url = typeof payload === "string" ? payload : payload && payload.url;
    const volume = payload && typeof payload.volume === "number" ? Math.max(0, Math.min(1, payload.volume)) : 1;
    const audio = cacheAudio(url);
    if (!audio) return;
    audio.volume = volume;
    audio.currentTime = 0;
    audio.play().catch((err) => api.reportSoundPlaybackError({ phase: "play", message: err && err.message }));
  });
  api.onInvalidateSoundCache((url) => { if (typeof url === "string") delete audioCache[url]; });

  // ── Frame ──
  let lastHead = { x: GW / 2, y: GH / 2 };
  let lastFrameAt = performance.now();

  function trackWindowMotion(now) {
    const sx = window.screenX;
    const sy = window.screenY;
    const dx = sx - lastScreenX;
    const dy = sy - lastScreenY;
    if (dx !== 0 || dy !== 0) {
      lastMoveAt = now;
      if (Math.abs(dx) >= 1 && Math.abs(dx) >= Math.abs(dy) * 0.35) moveDir = dx > 0 ? 1 : -1;
    }
    lastScreenX = sx;
    lastScreenY = sy;
  }

  function buildPose(now, dt) {
    const st = {
      pose: {
        x: LOCAL_W / 2, y: GH - 2, eyes: "open", mouth: "none", legs: "stand", arms: "down",
        squash: 0, lift: 0, curl: 0, spike: 0, look: 0, blush: false, nose: 0, ear: 0, legPhase: 0,
      },
      bob: 0, shiftX: 0, flip: false, shadow: true,
    };
    const p = st.pose;
    // Asleep here, or asleep on the web (the light off in his room there).
    const sleeping = isSleepState(mainState) || !!(needs && needs.dormido);
    const walking = !dragging && !sleeping && (now - lastMoveAt < 160 || /walk/i.test(mainSvg) && now - lastMoveAt < 400);

    // Facing: walking direction wins, then the open chat window, else keep.
    if (walking) facing = moveDir;
    else if (dragging && dragDir) facing = dragDir;
    else if (chat.open && !action) facing = chat.side === "left" ? -1 : 1;

    // Blink scheduler (shared by every awake pose).
    if (now >= nextBlinkAt) {
      blinkUntil = now + 130;
      nextBlinkAt = now + (Math.random() < 0.2 ? 260 : rand(2200, 5200));
    }
    const blinking = now < blinkUntil;

    if (sleeping) {
      p.curl = 1; p.eyes = "closed"; p.mouth = "none"; p.legs = "tuck";
      const breath = Math.floor(now / 1400) % 2;
      p.spike = breath ? 0.6 : 0; p.squash = breath ? 0.04 : 0;
      if (now >= nextZzzAt) {
        nextZzzAt = now + 1700;
        zzzToggle = !zzzToggle;
        spawn(zzzToggle ? ZETA : ZETA_SMALL, lastHead.x + 6 * facing, aboveHat() - 2,
          { vy: -5, vx: 2.5 * facing, wobble: 1, wobbleSpeed: 3, ttl: 2600 });
      }
      return st;
    }

    const wakeAge = now - wakeStart;
    if (wakeAge < 1500) {
      const u = wakeAge / 1500;
      p.curl = Math.max(0, 1 - u / 0.35);
      if (u < 0.35) { p.eyes = "closed"; p.legs = "tuck"; }
      else if (u < 0.75) { p.eyes = "closed"; p.mouth = "o"; p.squash = -0.18 * Math.sin(Math.PI * (u - 0.35) / 0.4); p.spike = 1; }
      else { p.eyes = blinking ? "closed" : "open"; p.ear = 1; }
      return st;
    }

    if (dragging) {
      p.legs = "flail"; p.legPhase = now / 60; p.eyes = "wide"; p.mouth = "o";
      p.lift = 2; p.spike = 0.8;
      st.shiftX = Math.round(Math.sin(now / 130));
      st.shadow = false;
      return st;
    }

    if (walking) {
      // Front-view waddle: feet alternate, body sways and bobs, eyes lead.
      walkPhase += dt * 15;
      p.legs = "walk"; p.legPhase = walkPhase;
      p.look = 1;
      st.bob = Math.sin(walkPhase * 2) > 0.4 ? -1 : 0;
      st.shiftX = Math.sin(walkPhase) > 0 ? 1 : 0;
      p.eyes = blinking ? "closed" : "open";
      const stepSign = Math.sign(Math.sin(walkPhase));
      if (stepSign !== lastStepSign) {
        lastStepSign = stepSign;
        spawn(SPRITES.dustSmall, GW / 2 - 9 * facing + stepSign * 3, GH - 3, { vx: -6 * facing, vy: -2, ttl: 380 });
      }
      idleSince = now;
      if (action && action.name === "aterrizaje") action = null;
    } else {
      // Idle breathing: two-frame breath like classic sprites.
      const breath = Math.floor(now / 1200) % 2;
      p.squash = breath ? 0.035 : 0;
      p.eyes = blinking ? "closed" : "open";
    }

    // How he's doing shows on his face (the web's mood baseline).
    if (needs) {
      const droopy = () => { if (p.eyes === "open") p.eyes = "half"; };
      if (needs.enfermo) { droopy(); p.mouth = "flat"; }
      else if (needs.comida < 25) p.mouth = "o";
      else if (needs.energia < 20) droopy();
      else if (needs.alegria < 25) { droopy(); p.mouth = "flat"; }
      else if (needs.alegria > 70 && !walking) p.mouth = "smile";
    }

    // Chat moods.
    if (chat.open && !walking) {
      if (chat.mood === "thinking") {
        p.eyes = blinking ? "closed" : "look-up";
        p.nose = Math.floor(now / 380) % 2;
        st.thinking = true;
      } else if (chat.mood === "talking") {
        if (now >= nextTalkFlipAt) {
          talkMouthOpen = !talkMouthOpen;
          nextTalkFlipAt = now + (talkMouthOpen ? rand(90, 160) : rand(70, 140));
        }
        p.mouth = talkMouthOpen ? "open" : "smile";
        p.look = 1;
        st.bob = talkMouthOpen ? -1 : 0;
      } else {
        p.look = 1; // listening: glances at the chat, ear perks now and then
        if (Math.floor(now / 3000) % 4 === 0) p.ear = 1;
      }
    }

    // Idle fidgets when nothing else is going on.
    if (!walking && !action && chat.mood !== "talking" && chat.mood !== "thinking" && now >= nextFidgetAt) {
      const longIdle = now - idleSince > 40000;
      startAction(longIdle && Math.random() < 0.4 ? "yawn" : pick(fidgets()));
      nextFidgetAt = now + rand(5000, 11000);
    }

    if (action) {
      const e = now - action.start;
      const u = e / action.dur;
      if (u >= 1) {
        action = null;
      } else if (!(walking && action.name !== "heart")) {
        ACTIONS[action.name].apply(st, action, u, e, lastHead);
        if (p.eyes === "open" && blinking) p.eyes = "closed";
      }
    }
    return st;
  }

  function drawThoughtBubble(now, head) {
    const w = 13, h = 7;
    const bx = Math.round(head.x + 4 * facing - w / 2 + 3 * facing);
    const by = Math.round(head.y - h - 4);
    PA.fillRect(frame, bx, by, w, h, C.OUT);
    PA.fillRect(frame, bx + 1, by + 1, w - 2, h - 2, C.BUBBLE);
    frame.px[by * frame.w + bx] = 0;
    frame.px[by * frame.w + bx + w - 1] = 0;
    frame.px[(by + h - 1) * frame.w + bx] = 0;
    frame.px[(by + h - 1) * frame.w + bx + w - 1] = 0;
    const dots = Math.floor(now / 350) % 4;
    for (let i = 0; i < dots && i < 3; i++) PA.fillRect(frame, bx + 3 + i * 3, by + 3, 1, 1, C.INK);
    PA.fillRect(frame, Math.round(head.x + 2 * facing), by + h + 1, 2, 2, C.OUT);
    PA.set(frame, Math.round(head.x + 2 * facing) + (facing > 0 ? 0 : 1), by + h + 1, C.BUBBLE);
  }

  function render(now) {
    const dt = Math.min(0.1, (now - lastFrameAt) / 1000);
    lastFrameAt = now;
    trackWindowMotion(now);

    // Calm idle frames don't need 30 fps; low-power mode drops to ~8 fps.
    const calm = !dragging && now - lastMoveAt > 500 && !action && !particles.some((p) => !p.soft) && !sleighAt && chat.mood !== "talking" && now - hatDropAt > 500;
    const minFrameMs = calm ? (lowPowerIdleMode ? 125 : 50) : 33;
    if (now - lastDrawAt < minFrameMs) {
      requestAnimationFrame(render);
      return;
    }
    lastDrawAt = now;

    const st = buildPose(now, dt);
    const face = st.flip ? -facing : facing;

    PA.clear(frame);
    PA.clear(local);

    const anchorX = Math.round(GW / 2 + st.shiftX);
    if (st.shadow) PA.drawShadow(frame, anchorX, GH - 2, Math.max(16, 34 - st.pose.lift * 2));

    const info = PA.drawHedgehog(local, st.pose); // no outline: the original sprite has none
    drawDirt(local, info); // needs a bath: mud on him (turns with him)
    drawReindeerNose(local, info, now); // the reindeer suit's red nose

    // Blit the local (right-facing) hedgehog into the frame, mirrored if needed.
    const left = anchorX - LOCAL_W / 2;
    for (let y = 0; y < local.h; y++) {
      const fy = y + st.bob;
      if (fy < 0 || fy >= GH) continue;
      for (let x = 0; x < LOCAL_W; x++) {
        const c = local.px[y * LOCAL_W + x];
        if (!c) continue;
        const fx = face > 0 ? left + x : left + LOCAL_W - 1 - x;
        if (fx >= 0 && fx < GW) frame.px[fy * GW + fx] = c;
      }
    }

    const headLocalX = info.faceX;
    lastHead = {
      x: face > 0 ? left + headLocalX : left + LOCAL_W - 1 - headLocalX,
      y: Math.round(info.top + st.bob),
    };

    // The hat rides on his head and turns with him.
    if (hat) {
      const hx = Math.round(info.cx - hat.w / 2 + hat.dx);
      const hy = (hat.ojos ? info.faceY - 1 : Math.round(info.top + hat.dy)) + st.bob - hatDrop(now);
      PA.blitSprite(frame, hat, face > 0 ? left + hx : left + LOCAL_W - hat.w - hx, hy, { flip: face < 0 });
    }

    drawEffects(now);
    needAmbient(now);
    updateParticles(now, dt);
    if (st.dizzy) drawDizzyStars(now, lastHead);
    if (st.thinking) drawThoughtBubble(now, lastHead);
    else if (!isSleepState(mainState) && !dragging && !st.dizzy && !(chat.unread > 0) && !(action && action.name !== "look" && action.name !== "sniff")) drawNeedBubble(now, lastHead);
    // Unread letters from the partner: an envelope bobs above his head until she reads it.
    if (chat.unread > 0 && !(action && action.name === "carta" && now - action.start < 700)) {
      const bob = Math.floor(now / 450) % 2;
      PA.blitSprite(frame, SPRITES.letter, Math.round(lastHead.x - SPRITES.letter.w / 2), Math.max(0, Math.round(lastHead.y - 11 - bob)));
    }
    drawParticles(now);

    PA.toRGBA(frame, imageData.data, framePalette());
    offctx.putImageData(imageData, 0, 0);
    ctx2d.clearRect(0, 0, canvas.width, canvas.height);
    ctx2d.imageSmoothingEnabled = false;
    ctx2d.drawImage(offscreen, originX, originY, GW * scale, GH * scale);

    requestAnimationFrame(render);
  }

  requestAnimationFrame(render);
})();
