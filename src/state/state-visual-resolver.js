"use strict";

const { VISUAL_FALLBACK_STATES } = require("../theme/theme-loader");

function buildStateBindings(nextTheme) {
  const bindings = {};
  const sourceBindings = nextTheme && nextTheme._stateBindings;
  if (sourceBindings && typeof sourceBindings === "object") {
    for (const [stateKey, entry] of Object.entries(sourceBindings)) {
      bindings[stateKey] = {
        files: Array.isArray(entry && entry.files) ? [...entry.files] : [],
        fallbackTo: typeof (entry && entry.fallbackTo) === "string" && entry.fallbackTo ? entry.fallbackTo : null,
      };
    }
  }
  if (nextTheme && nextTheme.states) {
    for (const [stateKey, files] of Object.entries(nextTheme.states)) {
      const normalizedFiles = Array.isArray(files) ? [...files] : [];
      if (!bindings[stateKey]) {
        bindings[stateKey] = { files: normalizedFiles, fallbackTo: null };
      } else if (bindings[stateKey].files.length === 0) {
        bindings[stateKey].files = normalizedFiles;
      }
    }
  }
  return bindings;
}

function pickStateFile(files, randomFn = Math.random) {
  if (!Array.isArray(files) || files.length === 0) return null;
  const random = typeof randomFn === "function" ? randomFn : Math.random;
  return files[Math.floor(random() * files.length)];
}

function hasOwnVisualFiles(stateBindings, state) {
  const entry = stateBindings && stateBindings[state];
  return !!(entry && Array.isArray(entry.files) && entry.files.length > 0);
}

function resolveVisualBinding(state, stateBindings, options = {}) {
  const pickFile = typeof options.pickStateFile === "function" ? options.pickStateFile : pickStateFile;
  let cursor = state;
  let visited = null;
  for (let hops = 0; hops <= 3; hops += 1) {
    const entry = stateBindings && stateBindings[cursor];
    if (entry && Array.isArray(entry.files) && entry.files.length > 0) {
      return pickFile(entry.files);
    }
    if (!entry || !entry.fallbackTo || !VISUAL_FALLBACK_STATES.has(cursor)) break;
    if (!visited) visited = new Set([cursor]);
    if (visited.has(entry.fallbackTo)) break;
    visited.add(entry.fallbackTo);
    cursor = entry.fallbackTo;
  }
  const idleEntry = stateBindings && stateBindings.idle;
  if (idleEntry && Array.isArray(idleEntry.files) && idleEntry.files.length > 0) {
    return pickFile(idleEntry.files);
  }
  return null;
}

function getSvgOverride(state, options = {}) {
  if (state === "idle") return options.idleFollowSvg;
  return null;
}

module.exports = {
  buildStateBindings,
  pickStateFile,
  hasOwnVisualFiles,
  resolveVisualBinding,
  getSvgOverride,
};
