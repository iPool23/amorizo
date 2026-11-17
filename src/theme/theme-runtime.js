"use strict";

// Minimal, single-theme-load runtime — no runtime theme switcher, no hot
// reload, no fade sequencer. The erizo pet always loads one theme once at
// startup.

function requiredDependency(value, name) {
  if (!value) throw new Error(`createThemeRuntime requires ${name}`);
  return value;
}

function createThemeRuntime(options = {}) {
  const themeLoader = requiredDependency(options.themeLoader, "themeLoader");

  let activeTheme = null;
  let activeThemeContext = null;

  function buildThemeContext(theme) {
    return typeof themeLoader.createThemeContext === "function"
      ? themeLoader.createThemeContext(theme)
      : null;
  }

  function setActiveTheme(theme) {
    activeTheme = theme || null;
    activeThemeContext = activeTheme ? buildThemeContext(activeTheme) : null;
    return activeTheme;
  }

  function loadInitialTheme(themeId, opts = {}) {
    const theme = themeLoader.loadTheme(themeId, opts);
    theme._overrideSignature = JSON.stringify(opts.overrides || {});
    return setActiveTheme(theme);
  }

  function getActiveTheme() {
    return activeTheme;
  }

  function getActiveThemeContext() {
    return activeThemeContext;
  }

  function getActiveThemeId(fallback = "ericito") {
    return activeTheme ? activeTheme._id : fallback;
  }

  function getActiveThemeCapabilities() {
    return activeTheme ? activeTheme._capabilities : null;
  }

  function resolveHint(hookFilename) {
    if (!activeTheme || !activeTheme.displayHintMap) return null;
    return activeTheme.displayHintMap[hookFilename] || null;
  }

  function getAssetPath(filename) {
    if (activeThemeContext) return activeThemeContext.resolveAssetPath(filename);
    return null;
  }

  function getRendererAssetsPath() {
    return activeThemeContext ? activeThemeContext.getRendererAssetsPath() : "../assets/svg";
  }

  function getRendererSourceAssetsPath() {
    return activeThemeContext ? activeThemeContext.getRendererSourceAssetsPath() : null;
  }

  function getRendererConfig() {
    return activeThemeContext ? activeThemeContext.getRendererConfig() : null;
  }

  function getHitRendererConfig() {
    return activeThemeContext ? activeThemeContext.getHitRendererConfig() : null;
  }

  function getSoundUrl(soundName) {
    return activeThemeContext ? activeThemeContext.getSoundUrl(soundName) : null;
  }

  function getPreviewSoundUrl() {
    return activeThemeContext ? activeThemeContext.getPreviewSoundUrl() : null;
  }

  function cleanup() {
    // No hot-reload/fade state to tear down in the single-theme runtime.
  }

  return {
    loadInitialTheme,
    getActiveTheme,
    getActiveThemeContext,
    getActiveThemeId,
    getActiveThemeCapabilities,
    resolveHint,
    getAssetPath,
    getRendererAssetsPath,
    getRendererSourceAssetsPath,
    getRendererConfig,
    getHitRendererConfig,
    getSoundUrl,
    getPreviewSoundUrl,
    cleanup,
  };
}

module.exports = createThemeRuntime;
