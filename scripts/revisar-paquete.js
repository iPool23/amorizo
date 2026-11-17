// scripts/revisar-paquete.js — Checks that a built app carries nothing
// secret: no perfil/ folder in app.asar, none of erizo.env's values, no Claude
// key and not her profile. Shared by the builds that go to other people:
// publicar-actualizacion.js (public updates) and empaquetar-store.js
// (Microsoft Store). Throws with the reason when something got in.

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");

// The secret values to look for: everything in erizo.env, the start of her
// profile.
function secrets() {
  const found = [];
  try {
    for (const line of fs.readFileSync(path.join(ROOT, "perfil", "erizo.env"), "utf8").split(/\r?\n/)) {
      const value = (/^\s*[A-Z_]+\s*=\s*["']?([^"'\r\n]+)/.exec(line) || [])[1];
      if (value && value.trim().length >= 12 && !/^https?:\/\//.test(value.trim())) found.push(value.trim());
    }
  } catch {}
  try {
    const profile = fs.readFileSync(path.join(ROOT, "perfil", "perfil.md"), "utf8").trim();
    if (profile.length >= 40) found.push(profile.slice(0, 120));
  } catch {}
  return found;
}

// resources: the built app's resources folder (…/win-unpacked/resources).
// extraFiles: other files that end up in the package (app-update.yml).
function checkClean(resources, { extraFiles = [] } = {}) {
  const asar = require("@electron/asar");
  const archive = path.join(resources, "app.asar");
  const entries = asar.listPackage(archive);
  if (entries.some((e) => /[\\/]perfil[\\/]/.test(e))) throw new Error("El paquete trae la carpeta perfil/");
  const values = secrets();
  const files = [archive, ...extraFiles.filter((f) => fs.existsSync(f))];
  const walk = (dir) => {
    for (const d of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p); else files.push(p);
    }
  };
  walk(path.join(resources, "app.asar.unpacked"));
  for (const file of files) {
    const bytes = fs.readFileSync(file);
    // A real key (sk-ant-api03-… and long), not the code that recognizes one.
    if (/sk-ant-[a-z]+\d*-[A-Za-z0-9_-]{30,}/.test(bytes.toString("latin1"))) throw new Error(`${path.basename(file)} trae una clave de Claude`);
    for (const value of values) if (bytes.includes(value)) throw new Error(`${path.basename(file)} trae un dato privado de perfil/`);
  }
  return { files: entries.length, values: values.length };
}

module.exports = { checkClean };
