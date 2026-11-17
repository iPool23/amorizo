"use strict";

// src/state/dizzy.js — Too much love or too much shaking: he gets dizzy.
//
// Two ways, both counted here from what the input window tells main:
//   · pokes: six clicks on him within three seconds (lots of hearts at once);
//   · being moved a lot: while she drags him, every change of direction and
//     every 400 px of the way add one point to a meter that drains 0.6 per
//     second; letting go with 6 or more makes him land dizzy (crossing the
//     screen once doesn't; dragging him around for a while does).
// Then he's dizzy for DIZZY_MS: the renderer plays "mareado" (stars around
// his head, swaying, eyes spinning) and follow.js leaves the mouse alone.

const DIZZY_MS = 3800;
const POKES = 6;
const POKE_WINDOW_MS = 3000;
const SHAKE_POINTS = 6;
const PX_PER_POINT = 400;
const DRAIN_PER_S = 0.6;

function createDizzy({ now = Date.now, onDizzy = () => {}, isBlocked = () => false } = {}) {
  const pokes = [];
  let meter = 0;
  let meterAt = now();
  let lastDir = null;
  let lastPoint = null;
  let until = 0;

  function drain() {
    const t = now();
    meter = Math.max(0, meter - ((t - meterAt) / 1000) * DRAIN_PER_S);
    meterAt = t;
  }

  const isDizzy = () => now() < until;

  function trigger() {
    until = now() + DIZZY_MS;
    pokes.length = 0;
    meter = 0;
    onDizzy(DIZZY_MS);
  }

  // A click on him (not a drag).
  function poke() {
    if (isBlocked() || isDizzy()) return;
    const t = now();
    pokes.push(t);
    while (pokes.length && t - pokes[0] > POKE_WINDOW_MS) pokes.shift();
    if (pokes.length >= POKES) trigger();
  }

  function dragStart() {
    drain();
    lastDir = null;
    lastPoint = null;
  }

  // "left"/"right": the input window says it only when it changes.
  function dragDirection(dir) {
    if (dir !== "left" && dir !== "right") return;
    drain();
    if (lastDir && dir !== lastDir) meter += 1;
    lastDir = dir;
  }

  // The cursor while dragging (screen DIPs).
  function dragMove(point) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    if (lastPoint) {
      drain();
      meter += Math.hypot(point.x - lastPoint.x, point.y - lastPoint.y) / PX_PER_POINT;
    }
    lastPoint = { x: point.x, y: point.y };
  }

  function dragEnd() {
    drain();
    lastDir = null;
    lastPoint = null;
    if (meter >= SHAKE_POINTS && !isBlocked() && !isDizzy()) trigger();
  }

  return { poke, dragStart, dragDirection, dragMove, dragEnd, isDizzy, meter: () => (drain(), meter) };
}

module.exports = { createDizzy, DIZZY_MS };
