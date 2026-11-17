"use strict";

// Minimal update registry for the erizo pet's trimmed prefs schema — pure
// validators only (schema-level validation already lives in prefs.js; this
// registry just has to accept every key that flushRuntimeStateToPrefs /
// menu.js's ctx setters actually write, or settings-controller.applyUpdate
// rejects it as "unknown settings key").

function ok() {
  return { status: "ok" };
}

function passThrough() {
  return ok();
}

const updateRegistry = {
  x: passThrough,
  y: passThrough,
  positionSaved: passThrough,
  positionThemeId: passThrough,
  positionVariantId: passThrough,
  positionDisplay: passThrough,
  savedPixelWidth: passThrough,
  savedPixelHeight: passThrough,
  size: passThrough,
  showTray: passThrough,
  showDock: passThrough,
  soundMuted: passThrough,
  soundVolume: passThrough,
  lowPowerIdleMode: passThrough,
  openAtLogin: passThrough,
  shortcuts: passThrough,
};

const commandRegistry = {};

module.exports = { updateRegistry, commandRegistry };
