"use strict";

// ── Preferences (pure data layer) ──
//
// Minimal schema for the standalone erizo pet: window position/size, tray/dock
// visibility, sound, start-at-login, and the single "toggle pet" shortcut. No agent
// integrations, no session tracking, no remote/telegram/hardware-buddy, no
// theme switcher (the pet always loads the "ericito" theme), no updater.

const fs = require("fs");
const path = require("path");
const { normalizeShortcuts, getDefaultShortcuts } = require("../shortcut-actions");
const { isValidDisplaySnapshot } = require("../window/work-area");

const CURRENT_VERSION = 1;

const SCHEMA = {
  version: {
    type: "number",
    default: CURRENT_VERSION,
  },
  // Window state
  x: { type: "number", default: 0, validate: (v) => Number.isFinite(v) },
  y: { type: "number", default: 0, validate: (v) => Number.isFinite(v) },
  positionSaved: { type: "boolean", default: false },
  positionThemeId: { type: "string", default: "" },
  positionVariantId: { type: "string", default: "" },
  positionDisplay: {
    type: "object",
    defaultFactory: () => null,
    normalize: normalizePositionDisplay,
  },
  savedPixelWidth: { type: "number", default: 0, validate: (v) => Number.isFinite(v) && v >= 0 },
  savedPixelHeight: { type: "number", default: 0, validate: (v) => Number.isFinite(v) && v >= 0 },
  size: {
    type: "string",
    default: "P:9",
    validate: (v) =>
      typeof v === "string" &&
      (v === "S" || v === "M" || v === "L" || /^P:\d+(?:\.\d+)?$/.test(v)),
  },
  showTray: { type: "boolean", default: true },
  showDock: { type: "boolean", default: true },
  soundMuted: { type: "boolean", default: false },
  soundVolume: {
    type: "number",
    default: 1,
    validate: (v) => Number.isFinite(v) && v >= 0 && v <= 1,
  },
  lowPowerIdleMode: { type: "boolean", default: false },
  // Start with the OS login (packaged Windows/macOS builds only). On by
  // default so the partner's letters keep arriving after a reboot.
  openAtLogin: { type: "boolean", default: true },
  shortcuts: {
    type: "object",
    defaultFactory: () => getDefaultShortcuts(),
    normalize: normalizeShortcuts,
  },
};

const SCHEMA_KEYS = Object.freeze(Object.keys(SCHEMA));

function defaultFor(field) {
  if (typeof field.defaultFactory === "function") return field.defaultFactory();
  return field.default;
}

function getDefaults() {
  const out = {};
  for (const key of SCHEMA_KEYS) {
    out[key] = defaultFor(SCHEMA[key]);
  }
  return out;
}

function isValidValue(field, value) {
  if (value === undefined || value === null) return false;
  if (field.type === "object") {
    return typeof value === "object" && !Array.isArray(value);
  }
  if (typeof value !== field.type) return false;
  if (field.enum && !field.enum.includes(value)) return false;
  if (typeof field.validate === "function" && !field.validate(value)) return false;
  return true;
}

function validate(raw) {
  const out = getDefaults();
  if (!raw || typeof raw !== "object") return out;
  for (const key of SCHEMA_KEYS) {
    if (!(key in raw)) continue;
    const field = SCHEMA[key];
    let value = raw[key];
    if (field.type === "object" && typeof field.normalize === "function") {
      value = field.normalize(value, out[key]);
    }
    if (isValidValue(field, value)) {
      out[key] = value;
    }
  }
  return out;
}

function migrate(raw) {
  if (!raw || typeof raw !== "object") return raw;
  const out = { ...raw };
  if (out.version === undefined || out.version === null || out.version < CURRENT_VERSION) {
    out.version = CURRENT_VERSION;
  }
  return out;
}

function normalizePositionDisplay(value) {
  if (!isValidDisplaySnapshot(value)) return null;
  const b = value.bounds;
  const out = {
    bounds: { x: b.x, y: b.y, width: b.width, height: b.height },
  };
  const wa = value.workArea;
  if (wa && typeof wa === "object"
    && Number.isFinite(wa.x) && Number.isFinite(wa.y)
    && Number.isFinite(wa.width) && Number.isFinite(wa.height)) {
    out.workArea = { x: wa.x, y: wa.y, width: wa.width, height: wa.height };
  }
  if (typeof value.id === "number" && Number.isFinite(value.id)) out.id = value.id;
  if (typeof value.scaleFactor === "number" && Number.isFinite(value.scaleFactor)) {
    out.scaleFactor = value.scaleFactor;
  }
  return out;
}

// ── Disk I/O ──

function load(prefsPath) {
  let raw;
  try {
    const text = fs.readFileSync(prefsPath, "utf8");
    raw = JSON.parse(text);
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return { snapshot: getDefaults(), locked: false };
    }
    try {
      const bak = prefsPath + ".bak";
      fs.copyFileSync(prefsPath, bak);
      console.warn(`Clawd: prefs file unreadable, backed up to ${bak}:`, err.message);
    } catch (bakErr) {
      console.warn("Clawd: prefs file unreadable and backup failed:", err.message, bakErr.message);
    }
    return { snapshot: getDefaults(), locked: false };
  }
  if (!raw || typeof raw !== "object") {
    return { snapshot: getDefaults(), locked: false };
  }
  const incomingVersion = typeof raw.version === "number" ? raw.version : 0;
  if (incomingVersion > CURRENT_VERSION) {
    console.warn(
      `Clawd: prefs file version ${incomingVersion} is newer than supported (${CURRENT_VERSION}). ` +
      `Settings will be readable but not saved to avoid data loss.`
    );
    return { snapshot: validate(raw), locked: true };
  }
  const migrated = migrate(raw);
  return { snapshot: validate(migrated), locked: false };
}

function save(prefsPath, snapshot) {
  const validated = validate(snapshot);
  try {
    fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
  } catch {}
  fs.writeFileSync(prefsPath, JSON.stringify(validated, null, 2));
}

module.exports = {
  CURRENT_VERSION,
  SCHEMA,
  SCHEMA_KEYS,
  getDefaults,
  validate,
  migrate,
  load,
  save,
};
