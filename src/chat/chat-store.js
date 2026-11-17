"use strict";

// src/chat/chat-store.js — Persistent state of the one-and-only chat:
//
//   <dir>/historial.json   every message ever exchanged + the rolling summary
//   <dir>/recuerdos.json   long-term memories Ericito saved with his tool
//   <dir>/config.json      API key (encrypted with Electron safeStorage when
//                          available), model and effort overrides
//   <dir>/fotos/           the chat's photos
//
// <dir> lives under app.getPath("userData"), never inside the repo, so nothing
// personal can end up committed. Writes are atomic (tmp file + rename) and a
// copy of the history is kept as historial.bak.json at every launch.
//
// Encrypted at rest: the history (and its copy), the memories, the photos and
// the shared chat's state file (readPrivateJson / writePrivateJson, used by
// partner-link.js) are written sealed with AES-256-GCM. The key is random,
// this PC's own, and kept in config.json encrypted by Windows for this user
// (Electron safeStorage, DPAPI: llaveDatosCifrada). Files written before that
// are read as they are and sealed when saved (history, memories and photos
// right away). A sealed file that can't be opened (another Windows user, a
// broken file) is set aside as <name>.ilegible-<time>, never overwritten.
// Without safeStorage (some Linux desktops) everything stays as it was.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const HISTORY_VERSION = 1;
const SEALED = Buffer.from("ERZD1"); // a sealed file: SEALED iv(12) tag(16) data

const isSealed = (buf) => buf.length >= SEALED.length + 28 && buf.subarray(0, SEALED.length).equals(SEALED);

// The sealer for this PC's files, or null without safeStorage.
function createSealer(safeStorage, config, saveConfig) {
  if (!safeStorage || !safeStorage.isEncryptionAvailable()) return null;
  let key = null;
  if (config.llaveDatosCifrada) {
    try { key = Buffer.from(safeStorage.decryptString(Buffer.from(config.llaveDatosCifrada, "base64")), "base64"); } catch {}
    if (key && key.length !== 32) key = null;
  }
  if (!key) {
    // One this Windows user can't open stays aside, in case it's needed.
    if (config.llaveDatosCifrada) config.llaveDatosAnterior = config.llaveDatosCifrada;
    key = crypto.randomBytes(32);
    config.llaveDatosCifrada = safeStorage.encryptString(key.toString("base64")).toString("base64");
    saveConfig();
  }
  return {
    seal(buf) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([cipher.update(buf), cipher.final()]);
      return Buffer.concat([SEALED, iv, cipher.getAuthTag(), data]);
    },
    // Throws when the file was sealed with another key or changed.
    open(buf) {
      const at = SEALED.length;
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, buf.subarray(at, at + 12));
      decipher.setAuthTag(buf.subarray(at + 12, at + 28));
      return Buffer.concat([decipher.update(buf.subarray(at + 28)), decipher.final()]);
    },
  };
}

function setAside(file, err) {
  const aside = `${file}.ilegible-${Date.now()}`;
  try { fs.renameSync(file, aside); } catch {}
  console.warn(`Erizo chat: no pude abrir ${path.basename(file)} (lo dejé como ${path.basename(aside)}):`, err.message);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err && err.code !== "ENOENT") console.warn(`Erizo chat: no pude leer ${path.basename(file)}:`, err.message);
    return fallback;
  }
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

// Reads a key file: either "API_KEY_ERIZO=sk-ant-…" / "ANTHROPIC_API_KEY=…"
// lines (.env style) or just the bare key.
function readKeyFile(file) {
  try {
    const text = fs.readFileSync(file, "utf8");
    const match = /^\s*(?:API_KEY_ERIZO|ANTHROPIC_API_KEY)\s*=\s*["']?(sk-ant-[\w-]+)/m.exec(text)
      || /^\s*(sk-ant-[\w-]+)\s*$/m.exec(text);
    return match ? match[1] : "";
  } catch {
    return "";
  }
}

// Reads NAME=value from the first .env-style file that defines it.
function readEnvValue(files, name) {
  for (const file of files) {
    try {
      const match = new RegExp(`^\\s*${name}\\s*=\\s*["']?([^"'\\r\\n]+)`, "m").exec(fs.readFileSync(file, "utf8"));
      if (match) return match[1].trim();
    } catch {}
  }
  return "";
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
}

// keyFiles: fallback key files (perfil/erizo.env bundled with the app, or one
// dropped in the data folder), used only when no key was saved from the UI.
function createChatStore({ dir, safeStorage = null, keyFiles = [] }) {
  fs.mkdirSync(dir, { recursive: true });
  const historyPath = path.join(dir, "historial.json");
  const memoriesPath = path.join(dir, "recuerdos.json");
  const configPath = path.join(dir, "config.json");

  let config = readJson(configPath, {});
  if (!config || typeof config !== "object") config = {};
  const saveConfig = () => writeJsonAtomic(configPath, config);

  // The history, the memories and the other private files are read by open(),
  // once the app is ready: Electron's safeStorage (the key's keeper) doesn't
  // work before. Until then the history is empty and nothing private is read
  // or written, so a chat touched too early can't overwrite the real one.
  let sealer = null;
  let opened = false;
  let history = { version: HISTORY_VERSION, mensajes: [], resumen: "", resumidosHasta: 0 };
  let memories = [];

  // A private JSON file: sealed with this PC's key (plain without one).
  // → { value, plain } (plain: it was written before encryption).
  function readPrivate(file, fallback) {
    if (!opened) {
      console.warn(`Erizo chat: ${path.basename(file)} se pidió antes de abrir el chat`);
      return { value: fallback, plain: false };
    }
    let buf;
    try { buf = fs.readFileSync(file); } catch (err) {
      if (err.code !== "ENOENT") console.warn(`Erizo chat: no pude leer ${path.basename(file)}:`, err.message);
      return { value: fallback, plain: false };
    }
    try {
      if (isSealed(buf)) {
        if (!sealer) throw new Error("está cifrado y no hay llave");
        return { value: JSON.parse(sealer.open(buf).toString("utf8")), plain: false };
      }
      return { value: JSON.parse(buf.toString("utf8")), plain: true };
    } catch (err) {
      setAside(file, err);
      return { value: fallback, plain: false };
    }
  }
  function writePrivate(file, data) {
    if (!opened) return;
    const text = Buffer.from(JSON.stringify(data, null, 2), "utf8");
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, sealer ? sealer.seal(text) : text);
    fs.renameSync(tmp, file);
  }

  const saveHistory = () => writePrivate(historyPath, history);
  const saveMemories = () => writePrivate(memoriesPath, memories);

  // main.js calls it first thing once the app is ready.
  function open() {
    if (opened) return;
    opened = true;
    sealer = createSealer(safeStorage, config, saveConfig);
    const read = { history: readPrivate(historyPath, null), memories: readPrivate(memoriesPath, []) };
    if (read.history.value && Array.isArray(read.history.value.mensajes)) {
      history = read.history.value;
      // Written before encryption: sealed now, before the copy is made.
      if (read.history.plain && sealer) saveHistory();
      try { fs.copyFileSync(historyPath, path.join(dir, "historial.bak.json")); } catch {}
    }
    if (Array.isArray(read.memories.value)) memories = read.memories.value;
    if (read.memories.plain && sealer) saveMemories();
    if (sealer) sealOldPhotos();
  }

  // ── Messages ──
  // { id, rol: "ella" | "erizo" | PARTNER_ROLE (roles.js) | "evento", texto,
  //   fecha, animo?, sid?, leido? } — sid is the message's id on the
  // shared-chat server once uploaded (or received, for the partner's); leido
  // is when the other one read it.
  function getMessages() { return history.mensajes; }

  function addMessage(fields) {
    const msg = { id: newId("m"), fecha: new Date().toISOString(), ...fields };
    history.mensajes.push(msg);
    saveHistory();
    return msg;
  }

  function findMessage(id) {
    return history.mensajes.find((m) => m.id === id) || null;
  }

  function findBySid(sid) {
    return history.mensajes.find((m) => m.sid === sid) || null;
  }

  function updateMessage(id, patch) {
    const msg = findMessage(id);
    if (!msg) return null;
    Object.assign(msg, patch);
    saveHistory();
    return msg;
  }

  // ── Chat photos ── <dir>/fotos/<key>.jpg and <key>.mini.jpg; the message
  // says { foto: { key, sid?, ancho, alto } }.
  const photosDir = path.join(dir, "fotos");
  const photoFile = (key, size) => path.join(photosDir, `${key}${size === "mini" ? ".mini" : ""}.jpg`);
  const validKey = (key) => typeof key === "string" && /^[\w-]{1,64}$/.test(key);

  function savePhoto(key, size, buffer) {
    if (!validKey(key)) return;
    fs.mkdirSync(photosDir, { recursive: true });
    fs.writeFileSync(photoFile(key, size), sealer ? sealer.seal(buffer) : buffer);
  }

  function readPhoto(key, size) {
    if (!validKey(key)) return null;
    let buf;
    try { buf = fs.readFileSync(photoFile(key, size)); } catch { return null; }
    if (!isSealed(buf)) return buf;
    try { return sealer.open(buf); } catch { return null; }
  }

  // Photos saved before encryption: sealed in the background, one at a time.
  function sealOldPhotos() {
    setImmediate(async () => {
      const files = await fs.promises.readdir(photosDir).catch(() => []);
      for (const name of files.filter((f) => f.endsWith(".jpg"))) {
        const file = path.join(photosDir, name);
        try {
          const buf = await fs.promises.readFile(file);
          if (isSealed(buf)) continue;
          const tmp = `${file}.${process.pid}.tmp`;
          await fs.promises.writeFile(tmp, sealer.seal(buf));
          await fs.promises.rename(tmp, file);
        } catch (err) {
          console.warn(`Erizo chat: no pude cifrar ${name}:`, err.message);
        }
      }
    });
  }

  function getSummary() {
    return { resumen: history.resumen || "", resumidosHasta: history.resumidosHasta || 0 };
  }

  function setSummary(resumen, resumidosHasta) {
    history.resumen = resumen;
    history.resumidosHasta = resumidosHasta;
    saveHistory();
  }

  // ── Memories ──
  function getMemories() { return memories; }

  function addMemory(texto) {
    const mem = { id: newId("r"), texto, fecha: new Date().toISOString() };
    memories.push(mem);
    saveMemories();
    return mem;
  }

  // `numero` is the 1-based position shown to the model in the system prompt.
  function removeMemory(numero) {
    const index = numero - 1;
    if (!Number.isInteger(index) || index < 0 || index >= memories.length) return null;
    const [removed] = memories.splice(index, 1);
    saveMemories();
    return removed;
  }

  // ── Config / API key ──
  function getApiKey() {
    if (config.apiKeyCifrada && safeStorage && safeStorage.isEncryptionAvailable()) {
      try {
        return safeStorage.decryptString(Buffer.from(config.apiKeyCifrada, "base64"));
      } catch (err) {
        console.warn("Erizo chat: no pude descifrar la API key:", err.message);
      }
    }
    if (typeof config.apiKey === "string" && config.apiKey) return config.apiKey;
    if (process.env.API_KEY_ERIZO || process.env.ANTHROPIC_API_KEY) {
      return process.env.API_KEY_ERIZO || process.env.ANTHROPIC_API_KEY;
    }
    for (const file of keyFiles) {
      const key = readKeyFile(file);
      if (key) return key;
    }
    return "";
  }

  function setApiKey(key) {
    delete config.apiKey;
    delete config.apiKeyCifrada;
    if (key) {
      if (safeStorage && safeStorage.isEncryptionAvailable()) {
        config.apiKeyCifrada = safeStorage.encryptString(key).toString("base64");
      } else {
        config.apiKey = key;
      }
    }
    saveConfig();
  }

  // The desktop token the app got by linking itself (encrypted like the key).
  function getDeviceToken() {
    if (config.dispositivoCifrado && safeStorage && safeStorage.isEncryptionAvailable()) {
      try { return safeStorage.decryptString(Buffer.from(config.dispositivoCifrado, "base64")); } catch {}
    }
    return typeof config.dispositivo === "string" ? config.dispositivo : "";
  }

  function setDeviceToken(token) {
    delete config.dispositivo;
    delete config.dispositivoCifrado;
    if (token) {
      if (safeStorage && safeStorage.isEncryptionAvailable()) config.dispositivoCifrado = safeStorage.encryptString(token).toString("base64");
      else config.dispositivo = token;
    }
    saveConfig();
  }

  function getConfig() { return config; }

  function setConfig(patch) {
    config = { ...config, ...patch };
    saveConfig();
  }

  return {
    dir,
    getMessages, addMessage, findMessage, findBySid, updateMessage, savePhoto, readPhoto,
    getSummary, setSummary,
    getMemories, addMemory, removeMemory,
    getApiKey, setApiKey, getDeviceToken, setDeviceToken, getConfig, setConfig,
    // Other private JSON files of the chat folder (partner-link.js's state).
    readPrivateJson: (file, fallback) => readPrivate(file, fallback).value,
    writePrivateJson: writePrivate,
    open,
    get encrypted() { return !!sealer; },
  };
}

// Her keys (erizo.env) and profile (perfil.md) live in the data folder, where
// the app looks first. A build that carries them (the one handed over, never
// a public update) copies them there the first time and again when a build
// ships new ones; otherwise her copies stay as they are.
function seedPrivateFiles(dir, bundledDir) {
  const markPath = path.join(dir, "sembrado.json");
  const mark = readJson(markPath, {});
  let changed = false;
  for (const name of ["erizo.env", "perfil.md"]) {
    let text;
    try { text = fs.readFileSync(path.join(bundledDir, name), "utf8"); } catch { continue; }
    const hash = crypto.createHash("sha256").update(text).digest("hex");
    const target = path.join(dir, name);
    if (mark[name] === hash && fs.existsSync(target)) continue;
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, "utf8");
    fs.renameSync(tmp, target);
    mark[name] = hash;
    changed = true;
  }
  if (changed) writeJsonAtomic(markPath, mark);
}

module.exports = { createChatStore, readEnvValue, seedPrivateFiles };
