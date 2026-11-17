#!/usr/bin/env node
// scripts/generate-pixel-icons.js — Regenerates every app/tray icon from the
// same pixel-art sprite the pet uses (src/pixel-art.js).
//
//   node scripts/generate-pixel-icons.js
//
// Writes assets/icon.png (512), assets/icon.ico, assets/icons/<n>x<n>.png,
// assets/dock-icon.png, assets/tray-icon.png, the macOS tray templates, the
// PWA icons and the Microsoft Store tiles (build/appx/, used by
// scripts/empaquetar-store.js).

const fs = require("fs");
const path = require("path");
const PA = require("../src/pixel-art");
const { encodePng, upscale } = require("./png-encode");

const ASSETS = path.join(__dirname, "..", "assets");
const { C } = PA;

// 64×64 app tile like the original icon: glossy pink rounded square with
// Ericito squeezing his eyes (> <), blushing.
function appTile() {
  const buf = PA.createBuffer(64, 64);
  const roundedSquare = (inset, r, color) => {
    for (let y = inset; y < 64 - inset; y++) {
      for (let x = inset; x < 64 - inset; x++) {
        const cx = Math.min(Math.max(x, inset + r), 63 - inset - r);
        const cy = Math.min(Math.max(y, inset + r), 63 - inset - r);
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) PA.set(buf, x, y, color);
      }
    }
  };
  roundedSquare(1, 9, C.ICON_BG_D);
  roundedSquare(3, 7, C.ICON_BG);
  PA.fillEllipse(buf, 10.5, 9.5, 3.2, 2.2, C.GLOSS);
  PA.set(buf, 15, 7, C.GLOSS);
  PA.drawHedgehog(buf, { x: 32, y: 56, eyes: "squint", blush: true, mouth: "o" });
  return buf;
}

// Tray: just Ericito, filling the square.
function trayArt() {
  const buf = PA.createBuffer(44, 44);
  PA.drawHedgehog(buf, { x: 22, y: 41 });
  return buf;
}

// Area-average downscale by an integer factor (premultiplied alpha).
function boxDown(width, height, rgba, factor) {
  const w = width / factor;
  const h = height / factor;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let j = 0; j < factor; j++) {
        for (let i = 0; i < factor; i++) {
          const s = (((y * factor + j) * width) + x * factor + i) * 4;
          const al = rgba[s + 3] / 255;
          r += rgba[s] * al; g += rgba[s + 1] * al; b += rgba[s + 2] * al; a += al;
        }
      }
      const d = (y * w + x) * 4;
      const n = factor * factor;
      out[d + 3] = Math.round((a / n) * 255);
      if (a > 0) { out[d] = r / a; out[d + 1] = g / a; out[d + 2] = b / a; }
    }
  }
  return { width: w, height: h, rgba: out };
}

// Scale a square buffer to `size`: nearest-neighbour up to a common multiple,
// then area-average down (exact for multiples, smooth for e.g. 48 from 64).
function sized(buf, size) {
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const g = gcd(buf.w, size);
  const up = upscale(buf.w, buf.h, PA.toRGBA(buf), size / g);
  const down = buf.w / g;
  return down === 1 ? up : boxDown(up.width, up.height, up.rgba, down);
}

// `img` centered on a transparent width×height canvas.
function centered(img, width, height) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const ox = Math.floor((width - img.width) / 2);
  const oy = Math.floor((height - img.height) / 2);
  for (let y = 0; y < img.height; y++) {
    const from = y * img.width * 4;
    rgba.set(img.rgba.subarray(from, from + img.width * 4), ((oy + y) * width + ox) * 4);
  }
  return { width, height, rgba };
}

function silhouette(img, value = 0) {
  const rgba = new Uint8ClampedArray(img.rgba);
  for (let i = 0; i < rgba.length; i += 4) { rgba[i] = value; rgba[i + 1] = value; rgba[i + 2] = value; }
  return { ...img, rgba };
}

function writePng(file, img) {
  fs.writeFileSync(file, encodePng(img.width, img.height, img.rgba));
  console.log("wrote", path.relative(path.join(__dirname, ".."), file), `${img.width}x${img.height}`);
}

// ICO with embedded PNG images (Windows Vista+).
function writeIco(file, images) {
  const pngs = images.map((img) => encodePng(img.width, img.height, img.rgba));
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  images.forEach((img, i) => {
    const e = 6 + i * 16;
    header[e] = img.width >= 256 ? 0 : img.width;
    header[e + 1] = img.height >= 256 ? 0 : img.height;
    header[e + 2] = 0;
    header[e + 3] = 0;
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(pngs[i].length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += pngs[i].length;
  });
  fs.writeFileSync(file, Buffer.concat([header, ...pngs]));
  console.log("wrote", path.relative(path.join(__dirname, ".."), file), images.map((i) => i.width).join("/"));
}

const tile = appTile();
const tray = trayArt();

writePng(path.join(ASSETS, "icon.png"), sized(tile, 512));
writePng(path.join(ASSETS, "dock-icon.png"), sized(tile, 512));
for (const n of [16, 32, 48, 64, 128, 256, 512]) {
  writePng(path.join(ASSETS, "icons", `${n}x${n}.png`), sized(tile, n));
}
writeIco(path.join(ASSETS, "icon.ico"), [256, 128, 64, 48, 32, 16].map((n) => sized(tile, n)));
writePng(path.join(ASSETS, "tray-icon.png"), sized(tray, 88));
// macOS menu bar templates: 22pt (@1x) and 44px (@2x) black silhouettes.
writePng(path.join(ASSETS, "tray-iconTemplate.png"), silhouette(sized(tray, 22)));
writePng(path.join(ASSETS, "tray-iconTemplate@2x.png"), silhouette(sized(tray, 44)));

// PWA (web/): app icons and the white Android notification badge.
const WEB_ICONS = path.join(__dirname, "..", "web", "public", "icons");
fs.mkdirSync(WEB_ICONS, { recursive: true });
writePng(path.join(WEB_ICONS, "icon-192.png"), sized(tile, 192));
writePng(path.join(WEB_ICONS, "icon-512.png"), sized(tile, 512));
writePng(path.join(WEB_ICONS, "badge-96.png"), silhouette(sized(tray, 96), 255));

// Microsoft Store (MSIX) tiles: the app tile at each size the taskbar and
// Start ask for (targetsize, at 100–400 % scaling), so Windows never scales
// the pixels itself. No .scale-200 files: electron-builder's makepri puts
// those in a resources.scale-200.pri of their own, which is only for bundles.
const APPX = path.join(__dirname, "..", "build", "appx");
fs.rmSync(APPX, { recursive: true, force: true });
fs.mkdirSync(APPX, { recursive: true });
writePng(path.join(APPX, "StoreLogo.png"), sized(tile, 50));
writePng(path.join(APPX, "Square150x150Logo.png"), sized(tile, 150));
writePng(path.join(APPX, "Wide310x150Logo.png"), centered(sized(tile, 150), 310, 150));
writePng(path.join(APPX, "Square44x44Logo.png"), sized(tile, 44));
for (const n of [16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256]) {
  const img = sized(tile, n);
  writePng(path.join(APPX, `Square44x44Logo.targetsize-${n}.png`), img);
  writePng(path.join(APPX, `Square44x44Logo.targetsize-${n}_altform-unplated.png`), img);
}
