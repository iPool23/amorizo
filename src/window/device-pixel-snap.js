// src/window/device-pixel-snap.js — Keep the pet window on whole device pixels.
//
// On Windows at 125 %/150 %/175 % a window moved to a DIP position that falls
// between two physical pixels comes back from Electron a pixel wider or taller
// (it rounds the edges, not the size). Moving him every 33 ms while he follows
// the mouse made the window grow without end — and the pet with it, since the
// renderer scales him to the window — and every one of those resizes blanked
// the canvas for a frame: the flicker. Snapping x/y (relative to the display's
// origin) to a step whose physical size is whole keeps both edges on real
// pixels, so the size stays what we asked for and no resize fires at all.

const { screen } = require("electron");

// Smallest DIP step q with q * scaleFactor whole: 1.25 → 4, 1.5 → 2, 1.75 → 4.
function wholePixelStep(scaleFactor) {
  for (let q = 1; q <= 8; q++) {
    const px = q * scaleFactor;
    if (Math.abs(px - Math.round(px)) < 1e-4) return q;
  }
  return 1;
}

function snapBoundsToDevicePixels(bounds) {
  if (process.platform !== "win32" || !bounds) return bounds;
  if (!Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) return bounds;
  let display = null;
  try {
    display = screen.getDisplayMatching({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.max(1, Math.round(bounds.width || 1)),
      height: Math.max(1, Math.round(bounds.height || 1)),
    });
  } catch {
    return bounds;
  }
  const sf = display && display.scaleFactor;
  if (!sf || !display.bounds) return bounds;
  const q = wholePixelStep(sf);
  if (q <= 1) return bounds;
  const ox = display.bounds.x;
  const oy = display.bounds.y;
  return {
    ...bounds,
    x: ox + Math.round((bounds.x - ox) / q) * q,
    y: oy + Math.round((bounds.y - oy) / q) * q,
  };
}

module.exports = { snapBoundsToDevicePixels, wholePixelStep };
