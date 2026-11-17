// src/pixel-art.js — Procedural pixel-art pet: Ericito the hedgehog, or the
// couple's own pet (a dog, a cat, a bunny…, with its colors and markings).
//
// Everything is rasterized at art resolution (1 art pixel = 1 cell) into a
// palette-indexed buffer, so any pose (squash, hop, curl, walk cycle) stays
// crisp pixel art at every frame. The render window scales the result up with
// nearest-neighbour sampling. Loaded as a plain <script> in the render window
// and via require() from Node (scripts/pixel-preview.js, icon generation).

(function (root) {
  "use strict";

  // ── Palette ── index 0 is transparent.
  const PALETTE = [
    null,
    [61, 36, 22, 255],    // 1  OUT    outline
    [69, 40, 22, 255],    // 2  SP_D   spine marks
    [114, 70, 44, 255],   // 3  SP_M   spines
    [146, 96, 62, 255],   // 4  SP_L   spine highlights
    [244, 226, 190, 255], // 5  SP_T   spine tip
    [251, 217, 174, 255], // 6  FUR    face
    [240, 193, 145, 255], // 7  FUR_S  belly, hands, legs
    [238, 182, 126, 255], // 8  SKIN   hands
    [221, 166, 111, 255], // 9  SKIN_D inner ears
    [0, 0, 0, 255],       // 10 EYE
    [255, 255, 255, 255], // 11 WHITE
    [84, 49, 27, 255],    // 12 NOSE
    [255, 128, 150, 255], // 13 BLUSH
    [120, 48, 44, 255],   // 14 MOUTH
    [255, 120, 140, 255], // 15 TONGUE
    [40, 24, 18, 60],     // 16 SHADOW
    [255, 72, 112, 255],  // 17 HEART
    [255, 186, 204, 255], // 18 HEART_L
    [170, 196, 255, 255], // 19 ZZZ
    [255, 222, 92, 255],  // 20 SPARK
    [236, 226, 208, 220], // 21 DUST
    [140, 210, 255, 255], // 22 WATER (sweat, tears)
    [138, 112, 255, 255], // 23 NOTE
    [255, 255, 255, 235], // 24 BUBBLE
    [90, 70, 120, 255],   // 25 INK (thought dots, "?")
    [255, 170, 60, 255],  // 26 ORANGE (exclamation)
    [255, 217, 225, 255], // 27 ICON_BG (app icon tile)
    [255, 190, 206, 255], // 28 ICON_BG_D
    [255, 176, 184, 255], // 29 BLUSH_L soft everyday cheeks
    [85, 50, 30, 255],    // 30 SOLE    feet soles
    [255, 236, 242, 255], // 31 GLOSS   icon tile shine
    [150, 140, 130, 255], // 32 EDGE    soft outline of a light-coated pet (paletteFor)
  ];

  const C = {
    OUT: 1, SP_D: 2, SP_M: 3, SP_L: 4, SP_T: 5, FUR: 6, FUR_S: 7, SKIN: 8, SKIN_D: 9,
    EYE: 10, WHITE: 11, NOSE: 12, BLUSH: 13, MOUTH: 14, TONGUE: 15, SHADOW: 16,
    HEART: 17, HEART_L: 18, ZZZ: 19, SPARK: 20, DUST: 21, WATER: 22, NOTE: 23,
    BUBBLE: 24, INK: 25, ORANGE: 26, ICON_BG: 27, ICON_BG_D: 28,
    BLUSH_L: 29, SOLE: 30, GLOSS: 31, EDGE: 32,
  };

  // Colors beyond the palette (what he wears brings its own): indices from
  // 64 up, given the first time each color is used and shared by every
  // palette (toRGBA reads them when a palette has no such index). A few
  // dozen in all; were they ever more than 192, the nearest one is reused.
  const EXTRA = [];
  const extraAt = new Map();
  const EXTRA_FROM = 64;
  function ink(rgb) {
    const key = `${rgb[0]},${rgb[1]},${rgb[2]}`;
    let i = extraAt.get(key);
    if (i !== undefined) return i;
    if (EXTRA_FROM + extraAt.size > 255) {
      let best = C.OUT, far = Infinity;
      for (const [k, at] of extraAt) {
        const c = k.split(",").map(Number);
        const d = (c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2;
        if (d < far) { far = d; best = at; }
      }
      return best;
    }
    i = EXTRA_FROM + extraAt.size;
    EXTRA[i] = [rgb[0], rgb[1], rgb[2], 255];
    extraAt.set(key, i);
    return i;
  }

  // ── Small particle sprites (string art, one char per pixel) ──
  const SPRITE_KEYS = {
    ".": 0, "o": C.OUT, "h": C.HEART, "l": C.HEART_L, "w": C.WHITE, "z": C.ZZZ,
    "s": C.SPARK, "d": C.DUST, "b": C.WATER, "n": C.NOTE, "B": C.BUBBLE, "i": C.INK,
    "x": C.ORANGE,
  };

  function sprite(rows) {
    const h = rows.length;
    const w = rows.reduce((m, r) => Math.max(m, r.length), 0);
    const px = new Uint8Array(w * h);
    rows.forEach((r, y) => {
      for (let x = 0; x < r.length; x++) px[y * w + x] = SPRITE_KEYS[r[x]] || 0;
    });
    return { w, h, px };
  }

  const SPRITES = {
    heart: sprite([
      ".hh.hh.",
      "hlhhhhh",
      "hhhhhhh",
      ".hhhhh.",
      "..hhh..",
      "...h...",
    ]),
    heartSmall: sprite([
      "h.h",
      "hhh",
      ".h.",
    ]),
    z: sprite([
      "zzzz",
      "..z.",
      ".z..",
      "zzzz",
    ]),
    zSmall: sprite([
      "zzz",
      ".z.",
      "zzz",
    ]),
    spark: sprite([
      "..s..",
      "..s..",
      "sswss",
      "..s..",
      "..s..",
    ]),
    sparkSmall: sprite([
      ".s.",
      "sws",
      ".s.",
    ]),
    dust: sprite([
      ".dd.",
      "dddd",
      ".dd.",
    ]),
    dustSmall: sprite([
      "dd",
      "dd",
    ]),
    drop: sprite([
      ".b.",
      "bbb",
      "bwb",
      ".b.",
    ]),
    note: sprite([
      "..nnn",
      "..n.n",
      "..n.n",
      "nnn.n",
      "nnn..",
    ]),
    noteSingle: sprite([
      "..nn",
      "..n.",
      "..n.",
      "nnn.",
      "nnn.",
    ]),
    bang: sprite([
      "xx",
      "xx",
      "xx",
      "..",
      "xx",
    ]),
    question: sprite([
      ".iii.",
      "i...i",
      "...i.",
      "..i..",
      ".....",
      "..i..",
    ]),
    bubbleDot: sprite([
      "ii",
      "ii",
    ]),
    // Letter from the partner (sealed with a heart).
    letter: sprite([
      "ooooooooooo",
      "oowwwwwwwoo",
      "owowwwwwowo",
      "owwowhwowwo",
      "owwwohowwwo",
      "owwwwowwwwo",
      "owwwwwwwwwo",
      "ooooooooooo",
    ]),
    star: sprite([
      "...s...",
      "...s...",
      "..sss..",
      "sssssss",
      ".sssss.",
      ".ss.ss.",
      "s.....s",
    ]),
  };

  // ── Buffer helpers ──
  function createBuffer(w, h) {
    return { w, h, px: new Uint8Array(w * h) };
  }

  function clear(buf) { buf.px.fill(0); }

  function inside(buf, x, y) { return x >= 0 && y >= 0 && x < buf.w && y < buf.h; }

  function get(buf, x, y) { return inside(buf, x, y) ? buf.px[y * buf.w + x] : 0; }

  function set(buf, x, y, c) {
    x = Math.round(x); y = Math.round(y);
    if (inside(buf, x, y)) buf.px[y * buf.w + x] = c;
  }

  function fillEllipse(buf, cx, cy, rx, ry, colorFn) {
    const x0 = Math.floor(cx - rx - 1), x1 = Math.ceil(cx + rx + 1);
    const y0 = Math.floor(cy - ry - 1), y1 = Math.ceil(cy + ry + 1);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x + 0.5 - cx) / rx;
        const dy = (y + 0.5 - cy) / ry;
        if (dx * dx + dy * dy <= 1) {
          const c = typeof colorFn === "function" ? colorFn(x, y) : colorFn;
          if (c) set(buf, x, y, c);
        }
      }
    }
  }

  function fillRect(buf, x, y, w, h, c) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) set(buf, x + i, y + j, c);
  }

  function blitSprite(buf, spr, x, y, opts = {}) {
    const flip = !!opts.flip;
    const only = opts.color || 0;
    x = Math.round(x); y = Math.round(y);
    for (let j = 0; j < spr.h; j++) {
      for (let i = 0; i < spr.w; i++) {
        const c = spr.px[j * spr.w + (flip ? spr.w - 1 - i : i)];
        if (c) set(buf, x + i, y + j, only || c);
      }
    }
  }

  // 1-px outline around every filled pixel (4-neighbourhood), skipping the
  // shadow color so the ground shadow stays soft.
  function outline(buf, color = C.OUT) {
    const { w, h, px } = buf;
    const out = new Uint8Array(px);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (px[i] && px[i] !== C.SHADOW) continue;
        const n = (xx, yy) => {
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) return false;
          const c = px[yy * w + xx];
          return c && c !== C.SHADOW && c !== C.OUT;
        };
        if (n(x - 1, y) || n(x + 1, y) || n(x, y - 1) || n(x, y + 1)) out[i] = color;
      }
    }
    buf.px.set(out);
  }

  // ── The hedgehog ──
  //
  // Ericito's base sprite, copied cell by cell from the original drawing
  // (40×36 art pixels, front view). Eyes, hands and feet are drawn on top of
  // a feature-less copy so every pose keeps the exact original look.
  //   S spines · D spine marks · F face · B belly/hands/legs · E inner ear
  //   K eyes · N nose · L soles
  const ERICITO = [
    "..............SSSS....SSSS..............",
    "..............SSSS....SSSS..............",
    "..........SSSSSSSSSSSSSSSSSSSS..........",
    "..........SSSSSSSSSSSSSSSSSSSS..........",
    "......SSSSSSSSSSSDDSSSSSSSSSSSSSSS......",
    "......SSSSSSSSSSSDDSSSSSSSSSSSSSSS......",
    "......SSSSSSDDSSSDDSSSDDSSDDSSSSSS......",
    "......SSSSSSDDSSSDDSSSDDSSDDSSSSSS......",
    "....SSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS....",
    "....SSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS....",
    "....SSSFFFFFSSSSSSSSSSSSSSSSFFFFFSSS....",
    "....SSSFFEEFSSSSSSSSSSSSSSSSFEEFFSSS....",
    "....SSSFFEEFFFFFFFFFFFFFFFFFFEEFFSSS....",
    "..SSSSSFFFFFFFFFFFFFFFFFFFFFFFFFFSSSSS..",
    "..SSSSSFFFFFFFFFFFFFFFFFFFFFFFFFFSSSSS..",
    "..SSDDSSFFFFFFFFFFFFFFFFFFFFFFFFSSDDSS..",
    "..SSDDSSFFFFFFFFFFFFFFFFFFFFFFFFSSDDSS..",
    "..SSSSSSFFFFKKKFFFFFFFFFFKKKFFFFSSSSSS..",
    "..SSSSSSFFFFKKKFFFFFFFFFFKKKFFFFSSSSSS..",
    "SSSSSDDSFFFFKKKFFFFFFFFFFKKKFFFFSDDSSSSS",
    "SSSSSDDSFFFFKKKFFFFFFFFFFKKKFFFFSDDSSSSS",
    "SSSSSSSSFFFFFFFFFFNNNNFFFFFFFFFFSSSSSSSS",
    "..SDDSSSFFFFFFFFFFNNNNFFFFFFFFFFSSSDDS..",
    "..SDDSSSFFFFFFFFFFFFFFFFFFFFFFFFSSSDDS..",
    "..SSSSSSFFFFFFFFFFFFFFFFFFFFFFFFSSSSSS..",
    "..SSSSSSFFFFFFFFFFFFFFFFFFFFFFFFSSSSSS..",
    "....SSBBBBFFFFFFBBBBBBBBFFFFFFBBBBSS....",
    "....SSBBBBFFFFFFBBBBBBBBFFFFFFBBBBSS....",
    "....SSBBBBFFFFBBBBBBBBBBBBFFFFBBBBSS....",
    "....SSSSFFFFFFBBBBBBBBBBBBFFFFFFSSSS....",
    "....SSSSFFFFFFBBBBBBBBBBBBFFFFFFSSSS....",
    "......SSFFFFFFBBBBBBBBBBBBFFFFFFSS......",
    "......SSFFFFFFBBBBBBBBBBBBFFFFFFSS......",
    "............BBBB........BBBB............",
    "............BBBB........BBBB............",
    "............LLLL........LLLL............",
    "............LLLL........LLLL............",
  ];
  const SPRITE_W = 40;
  const BODY_H = 33;       // rows 0..32 are the body, 33..36 the legs
  const EYE_L = 12;        // left eye columns 12..14, right eye 25..27
  const EYE_R = 25;
  const EYE_TOP = 17;      // eye rows 17..20
  const NOSE_X = 18;       // nose columns 18..21, rows 21..22
  const NOSE_Y = 21;
  const LEG_L = 12;        // leg columns 12..15 and 24..27
  const LEG_R = 24;
  const SPRITE_KEYS_BODY = { S: C.SP_M, D: C.SP_D, F: C.FUR, B: C.FUR_S, E: C.SKIN_D, K: C.EYE, N: C.NOSE, L: C.SOLE, W: C.SP_T, G: C.SPARK };

  // Feature-less body: eyes painted over with face, hands with what's under
  // them (spines outside the face edge, face inside), legs removed.
  const BODY = (() => {
    const px = new Uint8Array(SPRITE_W * BODY_H);
    for (let y = 0; y < BODY_H; y++) {
      for (let x = 0; x < SPRITE_W; x++) {
        let ch = ERICITO[y][x];
        if (ch === "K") ch = "F";
        const isHand = y >= 26 && y <= 28 && ((x >= 6 && x <= 9) || (x >= 30 && x <= 33));
        if (isHand) ch = (x <= 7 || x >= 32) ? "S" : "F";
        px[y * SPRITE_W + x] = SPRITE_KEYS_BODY[ch] || 0;
      }
    }
    return px;
  })();

  // ── Other pets ──
  // Every species is drawn in Ericito's frame (40×33 body + legs) with the
  // same places for eyes (rows 17–20, columns 12–14 and 25–27), nose
  // (18–21 × 21–22), paws (the sides, rows 26–28) and legs (columns 12–15
  // and 24–27), so every pose, hat, game and sticker fits any of them. A
  // species is a module: a body outline, ears, muzzle, tail and markings
  // painted with letters — S coat, D accent (ears, spots, stripes), F face
  // and muzzle, B chest, E inner ear, W whiskers.
  const COAT_COLORS = {
    negro: [42, 40, 48], plomo: [93, 98, 114], gris: [154, 154, 166], blanco: [246, 243, 236],
    crema: [241, 220, 182], dorado: [226, 178, 92], caramelo: [196, 131, 74], naranja: [232, 135, 58],
    canela: [168, 103, 62], cafe: [114, 70, 44], chocolate: [91, 58, 43],
  };
  const FACE_COLORS = {
    blanco: [249, 246, 240], crema: [251, 217, 174], beige: [234, 210, 173], gris: [217, 217, 223],
    caramelo: [231, 176, 122], cafe: [138, 90, 58], negro: [51, 50, 58], rosado: [245, 182, 190],
  };
  const NOSE_COLORS = { cafe: [84, 49, 27], negra: [35, 31, 36], rosada: [242, 138, 160] };
  const PATTERN_NAMES = {
    liso: "Liso", franja: "Franja blanca", antifaz: "Antifaz", manchas: "Manchas", atigrado: "Atigrado", bicolor: "Bicolor",
  };
  const EAR_NAMES = { normales: "Normales", caidas: "Caídas", paradas: "Paradas", puntiagudas: "Puntiagudas", largas: "Largas" };
  const SPECIES = {
    erizo: {
      nombre: "Erizo", emoji: "🦔", un: "un erizito", patrones: ["liso"], orejas: ["normales"], pecas: false,
      defecto: { pelaje: "cafe", cara: "crema", patron: "liso", orejas: "normales", nariz: "cafe", acento: "auto", pecas: false },
    },
    perro: {
      nombre: "Perrito", emoji: "🐶", un: "un perrito", patrones: ["liso", "franja", "antifaz", "manchas"], orejas: ["caidas", "paradas"], pecas: true,
      defecto: { pelaje: "caramelo", cara: "blanco", patron: "liso", orejas: "caidas", nariz: "negra", acento: "auto", pecas: false },
    },
    gato: {
      nombre: "Gatito", emoji: "🐱", un: "un gatito", patrones: ["liso", "atigrado", "manchas", "bicolor"], orejas: ["puntiagudas"], pecas: true,
      defecto: { pelaje: "gris", cara: "blanco", patron: "atigrado", orejas: "puntiagudas", nariz: "rosada", acento: "auto", pecas: false },
    },
    conejo: {
      nombre: "Conejito", emoji: "🐰", un: "un conejito", patrones: ["liso", "manchas", "bicolor"], orejas: ["largas", "caidas"], pecas: false,
      defecto: { pelaje: "crema", cara: "blanco", patron: "liso", orejas: "largas", nariz: "rosada", acento: "auto", pecas: false },
    },
    vaca: {
      nombre: "Vaquita", emoji: "🐮", un: "una vaquita", patrones: ["manchas", "liso"], orejas: ["normales"], pecas: false,
      defecto: { pelaje: "blanco", cara: "rosado", patron: "manchas", orejas: "normales", nariz: "cafe", acento: "negro", pecas: false },
    },
    jirafa: {
      nombre: "Jirafita", emoji: "🦒", un: "una jirafita", patrones: ["manchas"], orejas: ["normales"], pecas: false,
      defecto: { pelaje: "dorado", cara: "crema", patron: "manchas", orejas: "normales", nariz: "cafe", acento: "canela", pecas: false },
    },
  };

  // Any value → a valid look (unknown species: Ericito; unknown options:
  // that species' default). `elegida`: chosen by them (new pets start false).
  function lookOf(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const especie = Object.prototype.hasOwnProperty.call(SPECIES, r.especie) ? r.especie : "erizo";
    const sp = SPECIES[especie];
    const d = sp.defecto;
    const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
    return {
      especie,
      pelaje: pick(r.pelaje, Object.keys(COAT_COLORS), d.pelaje),
      cara: pick(r.cara, Object.keys(FACE_COLORS), d.cara),
      patron: pick(r.patron, sp.patrones, d.patron),
      orejas: pick(r.orejas, sp.orejas, d.orejas),
      nariz: pick(r.nariz, Object.keys(NOSE_COLORS), d.nariz),
      acento: pick(r.acento, ["auto", ...Object.keys(COAT_COLORS)], d.acento),
      pecas: sp.pecas && r.pecas === true,
      elegida: r.elegida !== false,
    };
  }
  const isPlainEricito = (L) => L.especie === "erizo" && L.pelaje === "cafe" && L.cara === "crema" && L.nariz === "cafe" && L.acento === "auto";

  // The colors: the coat and its accent (darker, or lighter on a dark coat),
  // the face and the chest a touch darker, inner ears, whiskers, nose, pads.
  const mixRGB = (a, b, k) => a.map((v, i) => Math.round(v + (b[i] - v) * k));
  const luma = ([r, g, b]) => 0.3 * r + 0.59 * g + 0.11 * b;
  const BLACK = [0, 0, 0];
  const WHITE_RGB = [255, 255, 255];
  const paletteCache = new Map();
  // The looks from the roulette ("piel"): his colors swapped (the snowman,
  // the crystal one), whatever pet he is.
  const SKINS = {
    piel_nieve: { SP_M: [244, 248, 255], SP_D: [204, 216, 234], SP_L: [255, 255, 255], EDGE: [150, 170, 202], SP_T: [232, 240, 252], FUR: [255, 255, 255], FUR_S: [232, 238, 248], NOSE: [255, 140, 40], SKIN_D: [214, 225, 242], SOLE: [180, 192, 210] },
    piel_cristal: { OUT: [36, 66, 128], SP_M: [150, 214, 255], SP_D: [96, 170, 236], SP_L: [218, 246, 255], EDGE: [70, 128, 200], SP_T: [236, 250, 255], FUR: [206, 238, 255], FUR_S: [176, 222, 250], NOSE: [120, 160, 255], SKIN_D: [160, 210, 250], SOLE: [130, 180, 230] },
  };
  const skinCache = new Map();
  // A pet's colors (`piel`: with that look from the roulette on).
  function paletteFor(raw, piel = null) {
    const base = lookPalette(raw);
    const swap = piel && SKINS[piel];
    if (!swap) return base;
    let bySkin = skinCache.get(base);
    if (!bySkin) { bySkin = new Map(); skinCache.set(base, bySkin); }
    if (!bySkin.has(piel)) {
      const p = base.slice();
      for (const [k, rgb] of Object.entries(swap)) p[C[k]] = [rgb[0], rgb[1], rgb[2], 255];
      bySkin.set(piel, p);
    }
    return bySkin.get(piel);
  }
  function lookPalette(raw) {
    const L = lookOf(raw);
    if (isPlainEricito(L)) return PALETTE;
    const key = JSON.stringify([L.especie, L.pelaje, L.cara, L.nariz, L.acento]);
    if (paletteCache.has(key)) return paletteCache.get(key);
    const p = PALETTE.slice();
    const coat = COAT_COLORS[L.pelaje];
    const face = FACE_COLORS[L.cara];
    const dark = luma(coat) < 80;
    const rgba = (c) => [c[0], c[1], c[2], 255];
    p[C.SP_M] = rgba(coat);
    p[C.SP_D] = rgba(L.acento !== "auto" ? COAT_COLORS[L.acento] : dark ? mixRGB(coat, WHITE_RGB, 0.15) : mixRGB(coat, BLACK, 0.36));
    p[C.EDGE] = rgba(mixRGB(coat, [70, 50, 40], 0.42));
    p[C.SP_L] = rgba(mixRGB(coat, WHITE_RGB, dark ? 0.32 : 0.25));
    p[C.SP_T] = L.especie === "erizo" ? rgba(mixRGB(face, WHITE_RGB, 0.3))
      : L.especie === "vaca" ? rgba([236, 222, 196]) // horns
        : rgba(luma(coat) < 130 ? [232, 228, 220] : [90, 74, 66]); // whiskers
    p[C.FUR] = rgba(face);
    p[C.FUR_S] = rgba(mixRGB(face, [120, 80, 60], 0.08));
    p[C.SKIN] = rgba(dark ? [226, 222, 214] : [0, 0, 0]); // eye strokes (closed, happy…) on a dark coat
    p[C.SKIN_D] = L.especie === "erizo" ? rgba(mixRGB(face, coat, 0.25)) : rgba([242, 165, 180]);
    p[C.NOSE] = rgba(NOSE_COLORS[L.nariz]);
    p[C.SOLE] = L.especie === "erizo" ? PALETTE[C.SOLE] : rgba(mixRGB(NOSE_COLORS[L.nariz], BLACK, 0.15));
    paletteCache.set(key, p);
    return p;
  }

  // A species' body as letters (33 rows of 40), and where the head starts.
  // `view` "back": from behind (no face, the tail in the middle; Corre).
  function speciesArt(raw, view = "front") {
    const L = lookOf(raw);
    const front = view !== "back";
    if (L.especie === "erizo") return { rows: ERICITO.slice(0, BODY_H), headTop: 0 };
    const g = Array.from({ length: BODY_H }, () => Array(SPRITE_W).fill("."));
    const paint = (x, y, ch, on) => {
      if (x < 0 || y < 0 || x >= SPRITE_W || y >= BODY_H) return;
      if (on && !on.includes(g[y][x])) return;
      g[y][x] = ch;
    };
    const both = (x, y, ch, on) => { paint(x, y, ch, on); paint(SPRITE_W - 1 - x, y, ch, on); };
    const spans = (list, ch, on) => { for (const [y, x0, x1] of list) for (let x = x0; x <= x1; x++) both(x, y, ch, on); };
    const range = (y0, y1, x0, x1) => Array.from({ length: y1 - y0 + 1 }, (_, i) => [y0 + i, x0, x1]);
    const oval = (cx, cy, rx, ry, ch, on) => {
      for (let y = 0; y < BODY_H; y++) {
        for (let x = 0; x < SPRITE_W; x++) {
          const dx = (x + 0.5 - cx) / rx;
          const dy = (y + 0.5 - cy) / ry;
          if (dx * dx + dy * dy <= 1) paint(x, y, ch, on);
        }
      }
    };
    // Cats and bunnies: a round head wider than the body, fluffy cheeks, a
    // small body under it; painted back to front.
    function roundPet() {
      const cat = L.especie === "gato";
      const rows = () => ({ rows: g.map((row) => row.join("")), headTop: cat ? 4 : 8 });
      const body = cat ? [9, 10, 10, 10, 10, 10, 10, 9, 8] : [8, 9, 10, 10, 10, 10, 9, 8];
      const bodyTop = BODY_H - body.length;
      const S = ["S"];
      // Behind: the cat's tail curling up on one side (the bunny's shows from behind).
      if (cat && front) {
        for (const [y, x0, x1] of [[29, 29, 32], [30, 29, 32], [27, 31, 34], [28, 31, 34], ...range(21, 26, 33, 35), ...range(17, 20, 34, 36), [15, 33, 35], [16, 33, 36]]) for (let x = x0; x <= x1; x++) paint(x, y, "S");
      }
      // Ears behind the head: the cat's triangles, the bunny's long ears.
      if (cat) spans([[0, 8, 9], [1, 8, 10], [2, 7, 11], [3, 7, 12], [4, 7, 13], [5, 6, 14], [6, 6, 15], [7, 6, 15]], "S");
      else if (L.orejas !== "caidas") { oval(14, 6, 2.9, 7.2, "S"); oval(25, 6, 2.9, 7.2, "S"); }
      // Head, cheeks, body.
      if (cat) { oval(19.5, 15, 14.5, 10.6, "S"); oval(19.5, 20, 16.2, 4.4, "S"); }
      else { oval(19.5, 17.6, 12.6, 9.6, "S"); oval(19.5, 21.3, 13.6, 4.6, "S"); }
      body.forEach((hw, i) => { for (let x = 20 - hw; x < 20 + hw; x++) paint(x, bodyTop + i, "S"); });
      if (cat) for (const y of [16, 19, 22]) both(3, y, ".", ["S"]); // tufts on the cheeks
      if (!front) {
        // From behind: the coat, its markings, the tail in the middle.
        if (L.patron === "manchas") { oval(12, 11, 5, 4.2, "D", S); oval(27, 27.5, 3.5, 2.5, "D", S); }
        if (L.patron === "atigrado") for (const y of [7, 10, 13, 16, 19, 22, 26, 29]) for (let x = 6; x <= 33; x++) if ((x + y) % 6 < 2) paint(x, y, "D", S);
        if (cat) for (const [y, x0, x1] of [...range(15, 30, 19, 20), [13, 20, 22], [14, 20, 22]]) for (let x = x0; x <= x1; x++) paint(x, y, "D");
        else oval(19.5, 28.4, 3, 2.6, "F");
        if (!cat && L.orejas === "caidas") { oval(7.3, 17, 3.1, 7.6, "D"); oval(31.7, 17, 3.1, 7.6, "D"); }
        return rows();
      }
      // The face color: chin and muzzle, chest (and more of it, bicolor).
      if (L.patron === "bicolor") { oval(19.5, 29, 9, 6.5, "F", S); oval(19.5, 22, 7.5, 4, "F", S); }
      oval(19.5, 29.8, cat ? 5.2 : 5, cat ? 4 : 3.4, "B", S);
      if (cat) oval(19.5, 22.4, 6.2, 3.3, "F", S);
      else oval(19.5, 22.6, 4.4, 2.6, "F", S);
      // Markings.
      if (L.patron === "manchas") {
        oval(12, 10, 5, 4.2, "D", S);
        oval(27, 28.5, 3.5, 2.5, "D", S);
        if (cat) oval(26, 8, 2.5, 2, "D", S);
      }
      if (L.patron === "atigrado") {
        for (const [x, y0, y1] of [[16, 6, 9], [19, 5, 10], [20, 5, 10], [23, 6, 9]]) for (let y = y0; y <= y1; y++) paint(x, y, "D", S);
        for (const y of [14, 16]) for (let x = 5; x <= 8; x++) both(x, y, "D", S);
        for (const y of [26, 29]) for (let x = 10; x <= 12; x++) both(x, y, "D", S);
        for (const y of [18, 22, 26]) for (let x = 31; x <= 36; x++) paint(x, y, "D", S);
      }
      if (L.pecas) for (const [x, y] of [[15, 23], [17, 24], [16, 25], [24, 23], [22, 24], [23, 25]]) paint(x, y, "D", ["F"]);
      // Inner ears; the bunny's floppy ears hang over the head's sides.
      if (cat) spans([[2, 9, 9], [3, 9, 10], [4, 9, 11], [5, 9, 12], [6, 10, 12]], "E");
      else if (L.orejas === "caidas") { oval(7.3, 17, 3.1, 7.6, "D"); oval(31.7, 17, 3.1, 7.6, "D"); }
      else { oval(14, 6.6, 1.2, 5.2, "E"); oval(25, 6.6, 1.2, 5.2, "E"); }
      // Whiskers, out over the cheeks.
      if (cat) for (const [y, x0] of [[20, 1], [22, 0], [24, 1]]) for (let x = x0; x <= 5; x++) both(x, y, "W", [".", "S", "D"]);
      return rows();
    }

    // The cow and the giraffe: a round head with a big snout, ears out to
    // the sides, horns or ossicones on top, a small body; back to front.
    function hoofedPet() {
      const cow = L.especie === "vaca";
      const rows = () => ({ rows: g.map((row) => row.join("")), headTop: cow ? 6 : 7 });
      const S = ["S"];
      const body = cow ? [9, 10, 10, 10, 10, 10, 9, 8] : [8, 9, 9, 9, 9, 9, 8, 7];
      const bodyTop = BODY_H - body.length;
      // On top: the cow's little horns, the giraffe's ossicones with knobs.
      if (cow) spans([[2, 11, 11], [3, 11, 12], [4, 12, 12], [5, 12, 13], [6, 12, 13]], "W");
      else { spans(range(3, 8, 14, 15), "S"); spans([[0, 14, 15], [1, 13, 16], [2, 13, 16], [3, 14, 15]], "D"); }
      // Ears out to the sides, head, snout's place, body.
      oval(cow ? 5.6 : 6.4, 10.6, 3.7, 1.9, "S");
      oval(SPRITE_W - (cow ? 5.6 : 6.4), 10.6, 3.7, 1.9, "S");
      if (cow) oval(19.5, 16.5, 13, 10.2, "S");
      else oval(19.5, 16.8, 11.8, 9.8, "S");
      body.forEach((hw, i) => { for (let x = 20 - hw; x < 20 + hw; x++) paint(x, bodyTop + i, "S"); });
      const spots = cow
        ? [[11, 12, 5, 4.5], [27.5, 9.5, 3.5, 3], [13, 29.5, 3, 2.5], [26.5, 28, 3.5, 3]]
        : [[19.5, 10.5, 2.8, 2.6], [11.5, 13.5, 2.8, 2.6], [27.5, 13.5, 2.8, 2.6], [10, 20.5, 1.9, 2.2], [29, 20.5, 1.9, 2.2], [13.5, 28.5, 2.8, 2.4], [25.5, 28.5, 2.8, 2.4], [19.5, 7, 2, 1.4]];
      if (!front) {
        // From behind: no snout; the spots, and a thin tail with its tuft.
        if (L.patron === "manchas") for (const [x, y, rx, ry] of spots) oval(x, y, rx, ry, "D", S);
        spans(range(22, 29, 19, 19), "D");
        for (const [y, x0, x1] of [[30, 18, 21], [31, 18, 21]]) for (let x = x0; x <= x1; x++) paint(x, y, "D");
        return rows();
      }
      // The snout, a chest; then the spots; the inner ears; the cow's bell.
      oval(19.5, 30, cow ? 5 : 4.5, 3, "B", S);
      if (L.patron === "manchas") for (const [x, y, rx, ry] of spots) oval(x, y, rx, ry, "D", S);
      if (cow) oval(19.5, 23, 8.5, 4.3, "F");
      else oval(19.5, 23.2, 6.6, 3.8, "F");
      oval(cow ? 5.3 : 6.1, 10.7, 2.2, 0.9, "E");
      oval(SPRITE_W - (cow ? 5.3 : 6.1), 10.7, 2.2, 0.9, "E");
      if (cow) for (const [y, x0, x1] of [[27, 19, 20], [28, 18, 21], [29, 18, 21]]) for (let x = x0; x <= x1; x++) paint(x, y, "G");
      return rows();
    }

    // The round body (head and body in one, like Ericito), from `top`.
    const body = (top, widths) => widths.forEach((hw, i) => { for (let x = 20 - hw; x < 20 + hw; x++) paint(x, top + i, "S"); });
    const mid = (n) => Array(n).fill(14);
    let headTop = 2;
    const ears = [];   // drawn over the body edge
    const back = [];   // drawn before the body (behind it)
    if (L.especie === "gato" || L.especie === "conejo") return roundPet();
    if (L.especie === "vaca" || L.especie === "jirafa") return hoofedPet();
    if (L.especie === "perro") {
      headTop = 2;
      if (L.orejas === "paradas") {
        back.push(() => spans([[0, 9, 10], [1, 9, 11], [2, 9, 12], [3, 8, 12], [4, 8, 13], [5, 8, 13]], "S"));
        if (front) ears.push(() => spans([[2, 10, 10], [3, 10, 11], [4, 10, 11]], "E"));
      } else {
        ears.push(() => spans([[3, 8, 11], [4, 8, 11], [5, 5, 11], [6, 5, 11], ...range(7, 16, 3, 9), [17, 3, 8], [18, 3, 8], [19, 4, 7], [20, 4, 7]], "D"));
      }
      if (front) back.push(() => { for (const [y, x0, x1] of [[23, 33, 35], [24, 33, 35], [21, 35, 37], [22, 35, 37], [18, 36, 38], [19, 36, 38], [20, 36, 38]]) for (let x = x0; x <= x1; x++) paint(x, y, "S"); });
      body(2, [6, 6, 10, 10, 12, 12, 13, 13, ...mid(18), 13, 13, 12, 12, 10]);
    }
    // (the body was painted over its "back" parts: put those back first)
    const painted = g.map((row) => row.slice());
    for (const row of g) row.fill(".");
    back.forEach((f) => f());
    for (let y = 0; y < BODY_H; y++) for (let x = 0; x < SPRITE_W; x++) if (painted[y][x] !== ".") g[y][x] = painted[y][x];
    const coat = ["S", "D"];
    if (!front) {
      // From behind: only the coat, its spots or stripes, and the tail.
      if (L.patron === "manchas") { oval(11, 10, 4.5, 4, "D", ["S"]); oval(28.5, 22.5, 3.8, 3.4, "D", ["S"]); oval(14, 27.5, 2.6, 2.2, "D", ["S"]); }
      if (L.patron === "atigrado") for (const y of [8, 12, 16, 20, 24, 28]) for (let x = 6; x <= 33; x += 1) if ((x + y) % 7 < 3) paint(x, y, "D", ["S"]);
      if (L.especie === "perro") for (const [y, x0, x1] of [...range(20, 29, 19, 20), [18, 19, 20], [19, 18, 21]]) for (let x = x0; x <= x1; x++) paint(x, y, "D");
      if (L.especie === "gato") for (const [y, x0, x1] of [...range(15, 30, 19, 20), [13, 20, 22], [14, 20, 22], [15, 21, 22]]) for (let x = x0; x <= x1; x++) paint(x, y, "D");
      if (L.especie === "conejo") oval(19.5, 27, 3, 2.6, "F");
      ears.forEach((f) => f());
      return { rows: g.map((row) => row.join("")), headTop };
    }
    // Chest and muzzle in the face color.
    oval(19.5, 31, 7.5, 5, "B", ["S"]);
    if (L.patron === "bicolor") oval(19.5, 30, 11, 7.5, "F", ["S", "B"]);
    if (L.especie === "perro") oval(19.5, 24, 7, 4.6, "F", coat);
    else if (L.especie === "gato") oval(19.5, 23.5, 5.6, 3.6, "F", coat);
    else oval(19.5, 23.2, 4.8, 3.2, "F", coat);
    // Markings.
    if (L.patron === "franja") spans([...range(2, 9, 19, 19), ...range(10, 17, 18, 19), [18, 17, 19], [19, 17, 19]], "F", coat);
    if (L.patron === "antifaz") { oval(13, 18.5, 3.6, 3.2, "D", ["S"]); oval(26.5, 18.5, 3.6, 3.2, "D", ["S"]); }
    if (L.patron === "manchas") {
      oval(11, 10, 4.5, 4, "D", ["S"]);
      oval(28.5, 25.5, 3.8, 3.4, "D", ["S"]);
      oval(13, 29.5, 2.6, 2.2, "D", ["S"]);
      oval(27, 8.5, 2.2, 1.8, "D", ["S"]);
    }
    if (L.patron === "atigrado") {
      for (const [x, y0, y1] of [[16, 5, 8], [19, 4, 9], [20, 4, 9], [23, 5, 8]]) for (let y = y0; y <= y1; y++) paint(x, y, "D", ["S"]);
      for (const y of [14, 16, 22, 25, 28]) for (let x = 5; x <= 8; x++) both(x, y, "D", ["S"]);
      for (const y of [20, 25]) for (let x = 35; x <= 38; x++) paint(x, y, "D", ["S"]);
    }
    if (L.pecas) for (const [x, y] of [[14, 25], [16, 26], [15, 27], [25, 25], [23, 26], [24, 27]]) paint(x, y, "D", ["F"]);
    if (L.especie === "gato") for (const y of [22, 25]) for (let x = 4; x <= 9; x++) both(x, y, "W", [".", "S", "D"]);
    ears.forEach((f) => f());
    return { rows: g.map((row) => row.join("")), headTop };
  }

  // (the round pets' builder lives inside speciesArt: see roundPet there)

  // Paws and legs: the chest color, or the accent on a plain-coated dog.
  const limbIndex = (raw) => {
    const L = lookOf(raw);
    if (L.especie === "vaca" || L.especie === "jirafa") return C.SP_M;
    return L.especie === "perro" && ["liso", "atigrado"].includes(L.patron) ? C.SP_D : C.FUR_S;
  };

  // The body without features, ready to blit (cached per shape).
  const bodyCache = new Map();
  function bodyFor(raw) {
    const L = lookOf(raw);
    if (L.especie === "erizo") return { px: BODY, headTop: 0, L };
    const key = [L.especie, L.patron, L.orejas, L.pecas].join("|");
    let entry = bodyCache.get(key);
    if (!entry) {
      const { rows, headTop } = speciesArt(L);
      const px = new Uint8Array(SPRITE_W * BODY_H);
      rows.forEach((row, y) => { for (let x = 0; x < SPRITE_W; x++) px[y * SPRITE_W + x] = SPRITE_KEYS_BODY[row[x]] || 0; });
      entry = { px, headTop };
      bodyCache.set(key, entry);
    }
    return { ...entry, L };
  }

  // ── What he wears ──
  // Clothes are painted on his body as it's drawn, so they follow every
  // pose, squash and species: `cuerpo` (a polo, a chompa, overalls…) over
  // the lower body, `cuello` (a bow tie, a scarf…) under the chin, `pies`
  // (sneakers, boots…) on the feet, `espalda` (wings, a cape) behind him.
  // Each brings its colors (letters → RGB) and says, cell by cell in his
  // art's own frame (40 columns, rows 0–32 the body), which letter goes
  // where. The hat (`gorro`) is a picture the page registers (addHat).
  //
  // The lower body: from row 26 down, minus the muzzle of the pets whose
  // muzzle hangs lower (a dog's reaches row 28) and the cow's bell. The
  // neck: the row under the muzzle.
  const MUZZLE_BOTTOM = { erizo: 25, perro: 28, gato: 25, conejo: 25, vaca: 27, jirafa: 26 };
  const SHIRT_TOP = 26;
  const SHIRT_HALF = { gato: 10.5 }; // (the cat's tail curls up by its side)
  // A painter gets (x, y) in his art's frame and `e`: { dx: from the middle
  // column, row: from the top of the garment, edge: at its side or bottom,
  // top: its first row there } and answers a letter, or nothing to leave
  // that cell as it is.
  const HEART = ["XX..XX", "XXXXXX", ".XXXX.", "..XX.."];
  const heartAt = (x, y, x0, y0) => (HEART[y - y0] || "")[x - x0] === "X";
  const ROPA = {
    // ── Lower body ──
    polo_corazon: {
      lugar: "cuerpo", colores: { m: [255, 168, 196], s: [226, 118, 156], c: [255, 232, 240], h: [232, 50, 82] },
      pinta: (x, y, e) => (heartAt(x, y, 17, 29) ? "h" : e.top ? "c" : e.edge ? "s" : "m"),
    },
    polo_rayas: {
      lugar: "cuerpo", colores: { n: [52, 74, 140], w: [246, 246, 252], s: [36, 50, 100] },
      pinta: (x, y, e) => (e.top ? "n" : y % 2 ? (e.edge ? "s" : "n") : "w"),
    },
    polera: {
      lugar: "cuerpo", colores: { m: [178, 150, 232], s: [136, 106, 198], c: [252, 252, 255], p: [154, 124, 214] },
      pinta: (x, y, e) => ((x === 17 || x === 22) && y <= 28 ? "c" : e.top || e.edge ? "s" : y >= 30 && Math.abs(e.dx) <= 5 ? (y === 30 ? "s" : "p") : "m"),
    },
    chompa_navidad: {
      lugar: "cuerpo", colores: { m: [214, 52, 64], s: [160, 32, 46], w: [255, 255, 255], g: [70, 160, 92] },
      pinta: (x, y, e) => {
        if (e.top) return "w";
        if (y === 28) return x % 4 === 1 || x % 4 === 2 ? "w" : "g";
        if (y === 30 && x % 4 === 0) return "w";
        return e.edge ? "s" : "m";
      },
    },
    overol: {
      lugar: "cuerpo", colores: { d: [74, 112, 178], s: [50, 78, 132], y: [255, 210, 74], l: [112, 150, 212] },
      pinta: (x, y, e) => {
        const ad = Math.abs(e.dx);
        if (y <= 27) return ad >= 5 && ad <= 6 ? "d" : null; // the straps
        if (y <= 29 && ad > 6) return y === 28 && ad <= 7.5 ? "y" : null; // the buttons
        if (y === 29 && ad <= 2) return "l";
        return e.edge ? "s" : "d";
      },
    },
    tutu: {
      lugar: "cuerpo", colores: { p: [255, 186, 212], t: [255, 140, 186], s: [230, 104, 156], w: [255, 230, 240] },
      pinta: (x, y, e) => (y >= 30 && y <= 31 ? (e.edge || (y === 31 && x % 2) ? "s" : "t") : e.top ? "w" : "p"),
      vuelo: { filas: [30, 31], ancho: 3, letra: (x, y) => (y === 31 && x % 2 ? "s" : "t") }, // the skirt's frill, out past the body
    },
    camiseta_blanquirroja: {
      lugar: "cuerpo", colores: { w: [250, 250, 250], s: [210, 212, 222], r: [214, 38, 52], R: [168, 22, 36] },
      pinta: (x, y, e) => {
        const band = Math.abs(x - (9 + (y - 26) * 3.4)) <= 2.2;
        return band ? (e.edge ? "R" : "r") : e.top || e.edge ? "s" : "w";
      },
    },
    impermeable: {
      lugar: "cuerpo", colores: { y: [255, 206, 64], s: [214, 158, 28], b: [120, 80, 32] },
      pinta: (x, y, e) => (x === 19 || e.top || e.edge ? "s" : x === 21 && (y === 28 || y === 31) ? "b" : y === 30 && Math.abs(e.dx) >= 7 && Math.abs(e.dx) <= 10 ? "s" : "y"),
    },
    pijama: {
      lugar: "cuerpo", colores: { n: [74, 96, 176], s: [50, 66, 134], y: [255, 228, 112] },
      pinta: (x, y, e) => (e.top || e.edge ? "s" : (x * 7 + y * 13) % 11 === 0 ? "y" : "n"),
    },
    casaca: {
      lugar: "cuerpo", colores: { k: [62, 58, 72], s: [38, 36, 46], z: [204, 208, 220] },
      pinta: (x, y, e) => {
        const ad = Math.abs(e.dx);
        if (ad <= 2) return null; // open: the chest shows
        if (ad <= 3) return "z";
        return e.top || e.edge ? "s" : "k";
      },
    },
    chompa_copos: {
      lugar: "cuerpo", colores: { g: [52, 132, 84], s: [34, 96, 60], w: [255, 255, 255], r: [214, 52, 64] },
      pinta: (x, y, e) => {
        if (e.top) return "r";
        const k = (x + 2) % 6, r = y - 28; // little snowflakes: a plus every 6 columns
        if ((r === 1 && (k === 0 || k === 2)) || ((r === 0 || r === 2) && k === 1) || (r === 1 && k === 1)) return "w";
        return e.edge ? "s" : "g";
      },
    },
    sueter_feo: { // green, a red band with white dots, a white zigzag
      lugar: "cuerpo", colores: { g: [46, 128, 78], s: [30, 92, 54], r: [214, 52, 64], w: [255, 255, 255] },
      pinta: (x, y, e) => {
        const k = x % 4;
        if (e.top) return "r";
        if (y === 28) return k === 0 ? "w" : "r";
        if (y === 29 && k % 2) return "w";
        if (y === 30 && k === 2) return "w";
        return y === BODY_H - 1 ? "r" : e.edge ? "s" : "g";
      },
    },
    abrigo_noel: { // red, white fur at the collar, down the front and at the hem, a black belt with its buckle
      lugar: "cuerpo", colores: { r: [214, 40, 52], s: [160, 24, 36], w: [255, 255, 255], W: [222, 226, 236], k: [40, 36, 44], y: [255, 210, 74] },
      pinta: (x, y, e) => {
        const ad = Math.abs(e.dx);
        if (y === 29) return ad <= 0.5 ? "k" : ad <= 1.5 ? "y" : "k";
        if (e.top || y === BODY_H - 1) return e.edge && !e.top ? "W" : "w";
        if (ad <= 0.5) return "w";
        return e.edge ? "s" : "r";
      },
    },
    // ── Under the chin (rows from the neck; x from the middle) ──
    corbatin: {
      lugar: "cuello", colores: { r: [214, 48, 70], d: [150, 28, 48] },
      dibujo: ["dr....rd", "rrrddrrr", "dr....rd"],
    },
    collar_placa: {
      lugar: "cuello", colores: { r: [220, 60, 72], y: [255, 210, 74], Y: [214, 160, 40] },
      banda: { letra: "r", ancho: 9 },
      dibujo: ["........", "...yy...", "..yyYy..", "...YY..."],
    },
    bufanda: {
      lugar: "cuello", colores: { r: [230, 70, 82], w: [255, 240, 226] },
      banda: { letra: (x) => (Math.floor(x / 2) % 2 ? "w" : "r"), ancho: 10, alto: 2 },
      dibujo: ["..............", "..............", ".........rrr..", ".........www..", ".........rrr..", ".........w.w.."],
    },
    bufanda_navidad: {
      lugar: "cuello", colores: { r: [214, 52, 64], g: [62, 150, 90], w: [255, 255, 255] },
      banda: { letra: (x) => (Math.floor(x / 2) % 2 ? "g" : "r"), ancho: 10, alto: 2 },
      dibujo: ["..............", "..............", ".........rrr..", ".........ggg..", ".........rrr..", ".........w.w.."],
    },
    collar_perlas: {
      lugar: "cuello", colores: { w: [255, 255, 255], s: [168, 156, 186] },
      dibujo: ["w.s.............s.w", ".s.w.s.......s.w.s.", "......w.s.w.s......"],
    },
    panuelo: {
      lugar: "cuello", colores: { r: [210, 50, 62], w: [255, 255, 255], d: [158, 32, 44] },
      dibujo: ["drrrrrrrrrrrrd", ".drrwrrrrwrrd.", "..drrrrwrrrd..", "...drwrrrrd...", ".....drrd.....", "......dd......"],
    },
    medalla: {
      lugar: "cuello", colores: { b: [70, 122, 222], y: [255, 214, 80], Y: [214, 160, 40], w: [255, 250, 210] },
      dibujo: ["bb....bb", ".bb..bb.", "..bbbb..", "..yyyy..", ".yywyyy.", "..YYYY.."],
    },
    collar_flores: {
      lugar: "cuello", colores: { p: [255, 140, 186], y: [255, 214, 80], w: [255, 255, 255], g: [98, 184, 104] },
      dibujo: ["pgy..............wgp", ".wp.gy........pg.y.", "....pgwyg.pgy.w....", "........ypw........"],
    },
    collar_cascabel: {
      lugar: "cuello", colores: { r: [214, 48, 64], y: [255, 210, 74], Y: [204, 150, 36], w: [255, 248, 214], k: [96, 64, 30] },
      banda: { letra: "r", ancho: 9 },
      dibujo: ["........", "...yY...", "..ywyY..", "..yyyY..", ".yyyyYY.", "...kk..."],
    },
    collar_luces: { // a string of colored bulbs
      lugar: "cuello", colores: { g: [36, 96, 58], r: [244, 70, 86], y: [255, 214, 80], b: [96, 168, 252], p: [255, 128, 206] },
      dibujo: ["rg.............gy", ".gyg.........gbg.", "...gbgg...ggrg...", "......gpgrg......", "......r...b......"],
    },
    bufanda_aurora: { // the northern lights' colors, a long end with a fringe
      lugar: "cuello", colores: { g: [96, 232, 164], t: [64, 200, 214], v: [152, 112, 242], p: [244, 124, 222], w: [236, 255, 250] },
      banda: { letra: (x) => "gtvp"[Math.floor(x / 2) % 4], ancho: 10, alto: 2 },
      dibujo: ["..............", "..............", ".........ggg..", ".........ttt..", ".........vvv..", ".........ppp..", ".........w.w.."],
    },
    // ── On the feet (rows from the top of the shoe down to the ground; a
    // shoe one wider than the foot sticks out to the side) ──
    zapatillas_rojas: { lugar: "pies", colores: { r: [228, 60, 72], w: [252, 252, 252] }, zapato: ["rrrr", "rrwrr", "wwwww"] },
    zapatillas_azules: { lugar: "pies", colores: { a: [80, 140, 232], w: [252, 252, 252] }, zapato: ["aaaa", "aawaa", "wwwww"] },
    botas_lluvia: { lugar: "pies", colores: { y: [255, 206, 64], d: [176, 128, 30] }, zapato: ["yyyy", "yyyy", "yyyyy", "ddddd"] },
    botas_nieve: { lugar: "pies", colores: { b: [150, 98, 60], w: [250, 250, 250], d: [96, 60, 36] }, zapato: ["wwwww", "bbbb", "bbbbb", "ddddd"] },
    pantuflas: { lugar: "pies", colores: { p: [255, 168, 196], w: [255, 255, 255], k: [60, 40, 50] }, zapato: ["w...w", "pkppp", "pppppp"] },
    zapatos_charol: { lugar: "pies", colores: { k: [44, 42, 54], w: [226, 228, 240] }, zapato: ["kwkkk", "kkkkk"] },
    medias_rayas: { lugar: "pies", colores: { r: [232, 70, 90], w: [255, 255, 255] }, zapato: ["rrrr", "wwww", "rrrr"], suela: true },
    botas_duende: { lugar: "pies", colores: { g: [62, 150, 90], d: [36, 96, 58], y: [255, 214, 80] }, zapato: ["gggg", "gggg.y", "gggggg", "dddddd"] },
    patines: { lugar: "pies", colores: { w: [252, 252, 252], r: [232, 70, 90], g: [92, 96, 110] }, zapato: ["wwww", "wrrrw", "wwwww", "g...g"], ruedas: true },
    pantuflas_reno: { lugar: "pies", colores: { b: [150, 98, 60], d: [98, 62, 38], k: [44, 30, 26], r: [232, 52, 64] }, zapato: ["d...d", "bkbbb", "bbbbbr"] },
    patines_hielo: { lugar: "pies", colores: { w: [252, 252, 255], c: [190, 206, 232], r: [214, 52, 64], k: [104, 110, 126], s: [214, 226, 244] }, zapato: ["wwww", "wrwrw", "wwwwc", "k...k", "ssssss"], ruedas: true },
    // ── Behind him (only where nothing of him is; rows from row 12 down,
    // the left one, mirrored for the right) ──
    alas_angel: {
      lugar: "espalda", colores: { w: [255, 255, 255], s: [206, 218, 240] },
      ala: [".....ww", "...wwww", ".wwwwww", "wwwwwws", "wwwwwss", ".wwwwss", "..wwwss", "...wwss", "....ws."],
    },
    alas_mariposa: {
      lugar: "espalda", colores: { p: [255, 140, 196], m: [168, 122, 232], y: [255, 220, 96], k: [80, 50, 90] },
      ala: ["kkk.....", "kppkk...", "kpyppkk.", "kppppppk", ".kpppmmk", "..kkkkkk", "...kmmmk", "..kmyymk", "..kmmmk.", "...kkk.."],
    },
    alas_murcielago: {
      lugar: "espalda", colores: { k: [62, 44, 82], m: [104, 74, 132] },
      ala: ["k.......", "kk....kk", "kmk..kmk", "kmmkkmmk", "kmmmmmmk", "kmmmmmmk", ".kmmmmmk", "..k.k.kk"],
    },
    capa_heroe: { lugar: "espalda", colores: { r: [214, 48, 64], d: [156, 28, 44] }, capa: true },
    capa_terciopelo: { lugar: "espalda", colores: { r: [168, 24, 48], d: [255, 255, 255] }, capa: true }, // red velvet, white fur at its edges
    alas_doradas: {
      lugar: "espalda", colores: { w: [255, 250, 222], y: [255, 212, 76], Y: [218, 160, 36] },
      ala: ["yy......", "wyy.....", ".wyyy...", ".wyyyyY.", "..wyyyYY", "..wyyYYY", "..yyyYYY", ".yyYyYYY", ".Y.yY.YY", "...Y..Y."],
    },
    alas_escarcha: { // ice: pointed crystals
      lugar: "espalda", colores: { w: [255, 255, 255], c: [200, 238, 255], b: [124, 198, 246], B: [72, 140, 214] },
      ala: ["b.........", ".b........", "cwb.....wB", ".cwb...wcB", "..cbb.wccB", "w.cbbbbccB", ".wcbbbbcBB", "..cbbbcBB.", ".w.cbBcB..", "c...c..B.."],
    },
  };
  const LUGARES = ["cuerpo", "cuello", "pies", "espalda"];
  for (const r of Object.values(ROPA)) r.tinta = null;
  const inksOf = (r) => r.tinta || (r.tinta = Object.fromEntries(Object.entries(r.colores).map(([k, rgb]) => [k, ink(rgb)])));

  // The hats are pictures the page has (pet-sprites.js): it registers each
  // one's pixels and anchor here (addHat) so it's drawn with him anywhere.
  const HAT_ART = {};
  function addHat(id, { w, h, rgba, dx = 0, dy = 0, eyes = false, nose = false }) {
    const px = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) if (rgba[i * 4 + 3] >= 128) px[i] = ink([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
    HAT_ART[id] = { w, h, px, dx, dy, eyes, nose };
  }
  const hasHat = (id) => !!HAT_ART[id];

  // What a pet wears, from anything: { gorro, cuerpo, cuello, pies,
  // espalda, piel } (what isn't known is dropped).
  function wearOf(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const w = {};
    if (typeof r.gorro === "string" && r.gorro) w.gorro = r.gorro;
    for (const l of LUGARES) if (r[l] && ROPA[r[l]] && ROPA[r[l]].lugar === l) w[l] = r[l];
    if (r.piel && SKINS[r.piel]) w.piel = r.piel;
    return w;
  }

  // What the desktop app's look brings along (partner-link.js puts them in
  // it): his clothes (`viste`) and the roulette's look (`piel`).
  function wearInLook(look) {
    return look && typeof look === "object" ? { ...(look.viste && typeof look.viste === "object" ? look.viste : {}), piel: look.piel } : {};
  }

  // The pet everything draws by default (setLook): Ericito until told
  // otherwise, with what he wears (his clothes, hat and look: every game,
  // sticker and picture of him shows them).
  let current = lookOf(null);
  let currentWear = {};
  let currentPalette = PALETTE;
  function setLook(raw, wear) {
    current = lookOf(raw);
    if (wear !== undefined) currentWear = wearOf(wear);
    currentPalette = paletteFor(current, currentWear.piel);
    return current;
  }

  // Rows/columns that can be doubled or dropped for squash & stretch without
  // touching eyes, nose, mouth or hands.
  const STRETCH_ROWS = [24, 13, 25, 9, 15, 3];
  const STRETCH_COLS = [[10, 29], [16, 23], [5, 34]];

  //   x, y         feet anchor: horizontal center / ground row (soles end at y-1)
  //   squash       -0.35..0.35: >0 squashes (wider/shorter), <0 stretches
  //   lift         pixels the whole body floats above the ground (hop)
  //   curl         0..1 lying down asleep (legs tucked under)
  //   spike        >0.6 bristles the spines out
  //   eyes         "open" | "closed" | "happy" | "squint" | "wide" | "half" | "look-up"
  //                | "dizzy" | "dizzy2" (x and +: alternated, the eyes spin)
  //   look         -1..1 glances sideways
  //   mouth        "none" | "smile" | "open" | "o" | "flat" | "tongue"
  //   blush        boolean
  //   arms         "down" | "up" | "wave"
  //   legs         "stand" | "walk" | "flail" | "tuck", with legPhase (radians)
  //   nose         0|1 nose twitch,   ear  0|1 ear perk
  //   wink         true: his right eye winks (a happy ^), the left as `eyes`
  // `look`: which pet (see lookOf); drawHedgehog draws the current one.
  function drawHedgehog(buf, pose) { return drawPet(buf, pose, current, currentWear); }
  // `wear`: what this pet has on (see wearOf; its `piel` is the palette's
  // business: paletteFor).
  function drawPet(buf, pose, petLook, wear = null) {
    const { px: BODY_PX, headTop, L } = bodyFor(petLook);
    const hedgehog = L.especie === "erizo";
    const darkCoat = !hedgehog && luma(COAT_COLORS[L.pelaje]) < 80;
    const LIMB = limbIndex(L);
    const p = Object.assign({
      x: buf.w / 2, y: buf.h - 1, squash: 0, lift: 0, curl: 0, spike: 0,
      eyes: "open", look: 0, mouth: "none", blush: false, arms: "down",
      legs: "stand", legPhase: 0, nose: 0, ear: 0,
    }, pose);

    const tucked = p.curl > 0.5 || p.legs === "tuck";
    const sq = Math.max(-0.35, Math.min(0.35, p.squash));

    // Gentle squash (breathing) just sinks the body one pixel into the legs.
    const sink = sq > 0 && sq < 0.08 ? 1 : 0;
    const dRows = sink ? 0 : Math.max(-6, Math.min(6, Math.round(-sq * 18)));
    const dColPairs = sink ? 0 : Math.max(-3, Math.min(3, Math.round(sq * 8)));

    // Compose the body into a scratch grid (row/column lists → source rows).
    let rows = Array.from({ length: BODY_H }, (_, i) => i);
    if (dRows > 0) STRETCH_ROWS.slice(0, dRows).forEach((r) => rows.splice(rows.indexOf(r), 0, r));
    if (dRows < 0) STRETCH_ROWS.slice(0, -dRows).forEach((r) => rows.splice(rows.indexOf(r), 1));
    let cols = Array.from({ length: SPRITE_W }, (_, i) => i);
    const pairs = STRETCH_COLS.slice(0, Math.abs(dColPairs));
    for (const [a, b] of pairs) {
      if (dColPairs > 0) { cols.splice(cols.indexOf(a), 0, a); cols.splice(cols.lastIndexOf(b), 0, b); }
      else { cols.splice(cols.indexOf(a), 1); cols.splice(cols.indexOf(b), 1); }
    }
    const rowAt = new Map(); // source row → first destination row
    rows.forEach((src, i) => { if (!rowAt.has(src)) rowAt.set(src, i); });
    const colAt = new Map();
    cols.forEach((src, i) => { if (!colAt.has(src)) colAt.set(src, i); });

    const legRows = tucked ? 0 : 4;
    const groundTop = Math.round(p.y - legRows - p.lift);          // first leg row
    const top = groundTop - rows.length + sink + (tucked ? 0 : 0);  // body top row
    const left = Math.round(p.x) - Math.floor(cols.length / 2);
    const X = (srcCol) => left + colAt.get(srcCol);
    const Y = (srcRow) => top + rowAt.get(srcRow);

    for (let i = 0; i < rows.length; i++) {
      for (let j = 0; j < cols.length; j++) {
        const c = BODY_PX[rows[i] * SPRITE_W + cols[j]];
        if (c) set(buf, left + j, top + i, c);
      }
    }

    // Bristled spines: tufts grow and the widest band pokes out.
    if (hedgehog && p.spike > 0.6) {
      for (const tx of [14, 15, 16, 17, 22, 23, 24, 25]) set(buf, X(tx), Y(0) - 1, C.SP_M);
      for (const r of [19, 20, 21]) { set(buf, left - 1, Y(r), C.SP_M); set(buf, left + cols.length, Y(r), C.SP_M); }
      for (const r of [13, 14]) { set(buf, X(2) - 1, Y(r), C.SP_M); set(buf, X(37) + 1, Y(r), C.SP_M); }
    }

    // Ear perk: ears poke one row higher.
    if (hedgehog && p.ear && !tucked) {
      for (const ex of [8, 9, 10, 29, 30, 31]) set(buf, X(ex), Y(10) - 1, C.FUR);
    }

    // What he wears: behind him first (only where nothing of him is), then
    // on his lower body, then under his chin.
    const empty = (x, y) => { const c = get(buf, x, y); return !c || c === C.SHADOW; };
    const extents = (y) => { // his leftmost and rightmost cell on a row (or null)
      let a = null, b = null;
      for (let x = left - 1; x <= left + cols.length; x++) if (!empty(x, y)) { if (a === null) a = x; b = x; }
      return a === null ? null : [a, b];
    };
    const back = wear && wear.espalda && ROPA[wear.espalda];
    if (back) {
      const t = inksOf(back);
      if (back.capa) {
        // One piece hanging behind him, widening down to the ground: its
        // edge follows the widest he's been so far (whiskers aside), and
        // it fills in wherever he's narrower.
        const y0 = Y(14);
        const bodyAt = (y) => {
          let a = null, b = null;
          for (let x = left - 1; x <= left + cols.length; x++) {
            const c = get(buf, x, y);
            if (c && c !== C.SHADOW && c !== C.SP_T) { if (a === null) a = x; b = x; }
          }
          return a === null ? null : [a, b];
        };
        let lo = Infinity, hi = -Infinity, last = null;
        for (let y = y0; y <= (tucked ? Y(BODY_H - 1) : groundTop + 3); y++) {
          const ex = y <= Y(BODY_H - 1) ? bodyAt(y) : last;
          if (!ex) continue;
          last = ex;
          lo = Math.min(lo, ex[0]); hi = Math.max(hi, ex[1]);
          const k = Math.min(4, 1 + Math.floor((y - y0) / 5));
          for (let x = lo - k; x <= hi + k; x++) {
            if (x > ex[0] && x < ex[1]) continue;
            if (empty(x, y)) set(buf, x, y, x === lo - k || x === hi + k ? t.d : t.r);
          }
        }
      } else if (back.ala) {
        const y0 = Y(16);
        const h = back.ala.length;
        const w = Math.max(...back.ala.map((r) => r.length));
        let lo = Infinity, hi = -Infinity;
        for (let y = y0; y < y0 + h; y++) { const ex = extents(y); if (ex) { lo = Math.min(lo, ex[0]); hi = Math.max(hi, ex[1]); } }
        if (lo !== Infinity) {
          back.ala.forEach((row, j) => {
            for (let i = 0; i < row.length; i++) {
              const c = t[row[i]];
              if (!c) continue;
              const xl = lo + 1 - w + i;     // the left wing, its inner edge under him
              const xr = hi - 1 + w - i;     // the right one, mirrored
              if (empty(xl, y0 + j)) set(buf, xl, y0 + j, c);
              if (empty(xr, y0 + j)) set(buf, xr, y0 + j, c);
            }
          });
        }
      }
    }
    const shirt = wear && wear.cuerpo && ROPA[wear.cuerpo];
    if (shirt) {
      const t = inksOf(shirt);
      const muzzle = MUZZLE_BOTTOM[L.especie] || 25;
      const src = (sx, sy) => (sx >= 0 && sy >= 0 && sx < SPRITE_W && sy < BODY_H ? BODY_PX[sy * SPRITE_W + sx] : 0);
      const covers = (sx, sy) => {
        if (sy < SHIRT_TOP || sy >= BODY_H || Math.abs(sx - 19.5) > (SHIRT_HALF[L.especie] || 20)) return false;
        const c = src(sx, sy);
        return !!c && c !== C.SPARK && !(c === C.FUR && sy <= muzzle);
      };
      const flare = shirt.vuelo ? new Map() : null;
      for (let i = 0; i < rows.length; i++) {
        const sy = rows[i];
        if (sy < SHIRT_TOP) continue;
        for (let j = 0; j < cols.length; j++) {
          const sx = cols[j];
          if (!covers(sx, sy)) continue;
          const e = {
            dx: sx - 19.5, row: sy - SHIRT_TOP,
            edge: !covers(sx - 1, sy) || !covers(sx + 1, sy) || !covers(sx, sy + 1),
            top: !covers(sx, sy - 1),
          };
          const ch = shirt.pinta(sx, sy, e);
          if (!ch || !t[ch]) continue;
          set(buf, left + j, top + i, t[ch]);
          if (flare && shirt.vuelo.filas.includes(sy)) {
            const f = flare.get(top + i) || [Infinity, -Infinity, sy];
            flare.set(top + i, [Math.min(f[0], left + j), Math.max(f[1], left + j), sy]);
          }
        }
      }
      if (flare) {
        for (const [y, [a, b, sy]] of flare) {
          for (let k = 1; k <= shirt.vuelo.ancho; k++) {
            for (const x of [a - k, b + k]) if (empty(x, y)) set(buf, x, y, t[shirt.vuelo.letra(x, sy)]);
          }
        }
      }
    }
    const neck = wear && wear.cuello && ROPA[wear.cuello];
    if (neck) {
      const t = inksOf(neck);
      const ny0 = Y(Math.min(BODY_H - 1, (MUZZLE_BOTTOM[L.especie] || 25) + 1));
      const mid = left + cols.length / 2;
      if (neck.banda) {
        const b = neck.banda;
        for (let r = 0; r < (b.alto || 1); r++) {
          for (let x = Math.floor(mid - b.ancho); x < Math.ceil(mid + b.ancho); x++) {
            if (empty(x, ny0 + r)) continue;
            const ch = typeof b.letra === "function" ? b.letra(x - left) : b.letra;
            set(buf, x, ny0 + r, t[ch]);
          }
        }
      }
      if (neck.dibujo) {
        const w = Math.max(...neck.dibujo.map((r) => r.length));
        const x0 = Math.round(mid - w / 2);
        neck.dibujo.forEach((row, j) => { for (let i = 0; i < row.length; i++) if (t[row[i]]) set(buf, x0 + i, ny0 + j, t[row[i]]); });
      }
    }

    // Eyes (3 columns × 4 rows each in the original).
    const look = Math.max(-1, Math.min(1, Math.round(p.look)));
    const ey = Y(EYE_TOP);
    // On a dark coat, eye strokes are light and open eyes get a light rim;
    // the other pets' open eyes have a little shine.
    const STROKE = darkCoat ? C.SKIN : C.EYE;
    const rim = (x, y, w, h) => { if (darkCoat) fillRect(buf, x - 1, y - 1, w + 2, h + 2, C.SP_L); };
    const drawEye = (ex0, isLeft) => {
      const ex = X(ex0);
      switch (p.wink && !isLeft ? "happy" : p.eyes) { // a wink: his right eye a happy ^
        case "closed":
          fillRect(buf, ex, ey + 2, 3, 1, STROKE);
          break;
        case "happy": // ^
          set(buf, ex, ey + 2, STROKE); set(buf, ex + 1, ey + 1, STROKE); set(buf, ex + 2, ey + 2, STROKE);
          set(buf, ex, ey + 3, STROKE); set(buf, ex + 2, ey + 3, STROKE);
          break;
        case "squint": { // > <
          const pts = isLeft ? [0, 1, 2, 1, 0] : [2, 1, 0, 1, 2];
          pts.forEach((dx, i) => set(buf, ex + dx, ey - 1 + i, STROKE));
          break;
        }
        case "wide":
          rim(ex, ey - 1, 3, 5);
          fillRect(buf, ex, ey - 1, 3, 5, C.EYE);
          set(buf, ex, ey - 1, C.WHITE);
          break;
        case "half":
          rim(ex, ey + 2, 3, 2);
          fillRect(buf, ex, ey + 2, 3, 2, C.EYE);
          break;
        case "dizzy": // x  (alternated with "dizzy2" they spin: dizzy)
          set(buf, ex, ey, STROKE); set(buf, ex + 2, ey, STROKE); set(buf, ex + 1, ey + 1, STROKE);
          set(buf, ex, ey + 2, STROKE); set(buf, ex + 2, ey + 2, STROKE);
          break;
        case "dizzy2": // +
          set(buf, ex + 1, ey, STROKE); set(buf, ex, ey + 1, STROKE); set(buf, ex + 1, ey + 1, STROKE);
          set(buf, ex + 2, ey + 1, STROKE); set(buf, ex + 1, ey + 2, STROKE);
          break;
        case "look-up":
          rim(ex + look, ey - 1, 3, 4);
          fillRect(buf, ex + look, ey - 1, 3, 4, C.EYE);
          if (!hedgehog) set(buf, ex + look, ey - 1, C.WHITE);
          break;
        default:
          rim(ex + look, ey, 3, 4);
          fillRect(buf, ex + look, ey, 3, 4, C.EYE);
          if (!hedgehog) set(buf, ex + look, ey, C.WHITE);
      }
    };
    drawEye(EYE_L, true);
    drawEye(EYE_R, false);

    // Cheeks (only when blushing, the original has none).
    if (p.blush) {
      fillRect(buf, X(9), Y(21), 3, 2, C.BLUSH);
      fillRect(buf, X(28), Y(21), 3, 2, C.BLUSH);
    }

    // Nose and mouth.
    const nx = X(NOSE_X);
    const ny = Y(NOSE_Y) - p.nose;
    if (L.especie === "vaca" || L.especie === "jirafa") { // two nostrils on the snout
      const w = L.especie === "vaca" ? 2 : 1;
      fillRect(buf, nx - (L.especie === "vaca" ? 2 : 1), ny + 1, w, 1, C.NOSE);
      fillRect(buf, nx + 4, ny + 1, w, 1, C.NOSE);
    } else if (L.especie === "gato" || L.especie === "conejo") { // a little triangle
      fillRect(buf, nx, ny, 4, 1, C.NOSE);
      fillRect(buf, nx + 1, ny + 1, 2, 1, C.NOSE);
    } else {
      fillRect(buf, nx, ny, 4, 2, C.NOSE);
    }
    const my = Y(NOSE_Y) + 2;
    switch (p.mouth) {
      case "smile": // ω under the nose
        set(buf, nx, my, C.MOUTH); set(buf, nx + 1, my + 1, C.MOUTH);
        set(buf, nx + 2, my + 1, C.MOUTH); set(buf, nx + 3, my, C.MOUTH);
        break;
      case "open":
        fillRect(buf, nx, my, 4, 1, C.MOUTH);
        fillRect(buf, nx + 1, my + 1, 2, 1, C.TONGUE);
        set(buf, nx, my + 1, C.MOUTH); set(buf, nx + 3, my + 1, C.MOUTH);
        break;
      case "o":
        fillRect(buf, nx + 1, my, 2, 2, C.MOUTH);
        break;
      case "tongue":
        set(buf, nx, my, C.MOUTH); set(buf, nx + 1, my + 1, C.MOUTH);
        set(buf, nx + 2, my + 1, C.MOUTH); set(buf, nx + 3, my, C.MOUTH);
        set(buf, nx + 2, my + 2, C.TONGUE);
        break;
      case "flat":
        fillRect(buf, nx, my + 1, 4, 1, C.MOUTH);
        break;
      case "grin": // a big smile with his teeth (brushed)
        fillRect(buf, nx - 1, my, 6, 1, C.MOUTH);
        fillRect(buf, nx, my + 1, 4, 1, C.WHITE);
        set(buf, nx - 1, my + 1, C.MOUTH); set(buf, nx + 4, my + 1, C.MOUTH);
        fillRect(buf, nx, my + 2, 4, 1, C.MOUTH);
        break;
      default:
        break;
    }

    // Hands: 4×3 paws at the sides; "up" raises them by the face ("yay").
    const hand = (isLeft, raised) => {
      const hx = isLeft ? X(6) - (raised ? 2 : 0) : X(30) + (raised ? 2 : 0);
      const hy = raised ? Y(20) : Y(26);
      fillRect(buf, hx, hy, 4, 3, LIMB);
    };
    if (!tucked) {
      const wave = Math.sin(p.legPhase) > 0;
      hand(true, p.arms === "up" || (p.arms === "wave" && wave));
      hand(false, p.arms === "up" || (p.arms === "wave" && !wave));
    } else {
      hand(true, false);
      hand(false, false);
    }

    // Legs: cream legs with brown soles.
    if (!tucked) {
      const leg = (lx0, phaseOffset) => {
        let up = 0, dx = 0;
        if (p.legs === "walk") up = Math.sin(p.legPhase + phaseOffset) > 0.3 ? 1 : 0;
        else if (p.legs === "flail") {
          const s = Math.sin(p.legPhase * 2 + phaseOffset);
          up = s > 0 ? 1 : 0;
          dx = s > 0 ? (lx0 < 20 ? -1 : 1) : 0;
        }
        const lx = X(lx0) + dx;
        const ly = groundTop + sink;
        fillRect(buf, lx, ly, 4, 2 - up - sink, LIMB);
        fillRect(buf, lx, ly + 2 - up - sink, 4, 2, C.SOLE);
        // A shoe: its last row on the ground (socks: just above the sole;
        // skates: the wheels one row under), never above the leg's top. A
        // row wider than the foot sticks out to the outer side (the left
        // foot's shoe is the right one mirrored).
        const shoe = wear && wear.pies && ROPA[wear.pies];
        if (shoe) {
          const t = inksOf(shoe);
          const isLeft = lx0 < 20;
          const bottom = ly + 3 - up - sink + (shoe.ruedas ? 1 : 0) - (shoe.suela ? 1 : 0);
          shoe.zapato.forEach((row, j) => {
            const y = bottom - (shoe.zapato.length - 1 - j);
            if (y < ly) return;
            const extra = Math.max(0, row.length - 4); // one out, then one in
            const x0 = isLeft ? lx - Math.min(extra, 1) : lx - Math.max(0, extra - 1);
            for (let i = 0; i < row.length; i++) {
              const ch = isLeft ? row[row.length - 1 - i] : row[i];
              if (t[ch]) set(buf, x0 + i, y, t[ch]);
            }
          });
        }
      };
      leg(LEG_L, 0);
      leg(LEG_R, Math.PI);
    }

    // A light coat gets a soft outline, or it melts into light rooms.
    if (!hedgehog && luma(COAT_COLORS[L.pelaje]) > 190) {
      const edge = [];
      const pet = (x, y) => { const c = get(buf, x, y); return c && c !== C.SHADOW && c !== C.EDGE; };
      for (let y = top - 2; y <= groundTop + 5; y++) {
        for (let x = left - 2; x <= left + cols.length + 1; x++) {
          const c = get(buf, x, y);
          if (inside(buf, x, y) && (!c || c === C.SHADOW) && (pet(x - 1, y) || pet(x + 1, y) || pet(x, y - 1) || pet(x, y + 1))) edge.push([x, y]);
        }
      }
      for (const [x, y] of edge) set(buf, x, y, C.EDGE);
    }

    const cx = left + cols.length / 2;
    const headY = top + (headTop ? rowAt.get(headTop) : 0); // the head's top row (hats sit there)

    // The hat, last (over his ears); the reindeer suit's red nose on his.
    const hat = wear && wear.gorro && HAT_ART[wear.gorro];
    if (hat) {
      const hx = Math.round(cx - hat.w / 2 + hat.dx);
      const hy = hat.eyes ? ey - 1 : Math.round(headY + hat.dy);
      for (let j = 0; j < hat.h; j++) for (let i = 0; i < hat.w; i++) if (hat.px[j * hat.w + i]) set(buf, hx + i, hy + j, hat.px[j * hat.w + i]);
      if (hat.nose) {
        fillRect(buf, nx - 1, ny - 1, 6, 4, C.OUT);
        fillRect(buf, nx, ny, 4, 2, ink([239, 74, 90]));
        set(buf, nx, ny, ink([255, 179, 179]));
      }
    }
    // noseLeft: the nose's first column (it's 4 wide), for things put on it.
    // eyeL / eyeR: each eye's first column (they're 3 wide), for things put on them.
    return { cx, cy: top + rows.length / 2, top: headY, faceX: cx, faceY: ey, noseX: cx, noseY: ny, noseLeft: nx, eyeL: X(EYE_L), eyeR: X(EYE_R) };
  }

  // Soft ground shadow (drawn first, under everything).
  function drawShadow(buf, x, y, width) {
    const rx = Math.max(3, width / 2);
    fillEllipse(buf, x - 0.5, y + 0.5, rx, 1.6, C.SHADOW);
  }

  // Indexed buffer → RGBA bytes (Uint8ClampedArray, ImageData-compatible).
  function toRGBA(buf, out, palette = currentPalette) {
    const n = buf.w * buf.h;
    const data = out || new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      const c = palette[buf.px[i]] || EXTRA[buf.px[i]];
      const o = i * 4;
      if (!c) { data[o] = data[o + 1] = data[o + 2] = data[o + 3] = 0; continue; }
      data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = c[3];
    }
    return data;
  }

  const api = {
    PALETTE, C, SPRITES, ERICITO, // ERICITO: his art, for other views (the web's runner draws his back from it)
    createBuffer, clear, get, set, fillEllipse, fillRect, blitSprite, outline,
    drawHedgehog, drawPet, drawShadow, toRGBA,
    // Pets of other species and colors (see "Other pets").
    SPECIES, COAT_COLORS, FACE_COLORS, NOSE_COLORS, PATTERN_NAMES, EAR_NAMES,
    lookOf, paletteFor, speciesArt, limbIndex, setLook,
    look: () => current, palette: () => currentPalette,
    // What he wears (see "What he wears").
    SKINS, ROPA, LUGARES, EXTRA_FROM, wearOf, wearInLook, addHat, hasHat, ink,
    wear: () => currentWear,
  };

  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PixelArt = api;
})(typeof window !== "undefined" ? window : globalThis);
