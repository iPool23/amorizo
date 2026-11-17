#!/usr/bin/env node
// scripts/exportar-codigo.js — Copies the desktop app's source into the public
// repository (AGPL-3.0: whoever gets Amorizo from the Microsoft Store has the
// right to its source). Run it for every version that gets published, then
// commit and push there with the same version number:
//
//   node scripts/exportar-codigo.js [folder]     (default ../amorizo-codigo)
//
// Only what builds the desktop app goes: src/, themes/, assets/, the build
// scripts and their resources, package.json and the license files, from the
// files git tracks (so never perfil/, dist/ or node_modules/). Not the web
// server (web/), the private docs, AGENTS.md or this repo's README: the public
// one has its own README and .gitignore (build/codigo-publico/). Files there
// that aren't in the list anymore are removed (its .git stays). Stops if a
// Claude key or one of perfil/'s private values would go out.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const DEST = path.resolve(process.argv[2] || path.join(ROOT, "..", "amorizo-codigo"));

const KEEP = [
  /^src\//, /^themes\//, /^assets\//,
  /^build\/installer\.nsh$/, /^build\/appx\//, /^build\/store\/identidad\.json$/,
  /^scripts\/(create-theme|validate-theme|generate-pixel-icons|png-encode|empaquetar-store|revisar-paquete|publicar-actualizacion|exportar-codigo)\.js$/,
  /^launch\.js$/, /^package(-lock)?\.json$/, /^LICENSE$/, /^NOTICE\.md$/, /^\.gitattributes$/,
];
const EXTRA = { "README.md": "build/codigo-publico/README.md", ".gitignore": "build/codigo-publico/gitignore" };

function fail(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
}

// The values that must never go out: erizo.env's and the start of perfil.md.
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

const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
const files = tracked.filter((f) => KEEP.some((re) => re.test(f)));
if (!files.includes("src/main.js") || !files.includes("LICENSE")) fail("La lista no trae la app (¿se movió algo?)");

const values = secrets();
for (const f of [...files, ...Object.values(EXTRA)]) {
  const bytes = fs.readFileSync(path.join(ROOT, f));
  if (/sk-ant-[a-z]+\d*-[A-Za-z0-9_-]{30,}/.test(bytes.toString("latin1"))) fail(`${f} trae una clave de Claude`);
  for (const value of values) if (bytes.includes(value)) fail(`${f} trae un dato privado de perfil/`);
}

fs.mkdirSync(DEST, { recursive: true });
const wanted = new Set([...files, ...Object.keys(EXTRA)]);
// Remove what isn't in the list anymore (never .git).
(function prune(dir, rel = "") {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (r === ".git") continue;
    const p = path.join(dir, d.name);
    if (d.isDirectory()) {
      prune(p, r);
      if (!fs.readdirSync(p).length) fs.rmdirSync(p);
    } else if (!wanted.has(r)) fs.rmSync(p);
  }
})(DEST);
for (const f of files) {
  fs.mkdirSync(path.dirname(path.join(DEST, f)), { recursive: true });
  fs.copyFileSync(path.join(ROOT, f), path.join(DEST, f));
}
for (const [to, from] of Object.entries(EXTRA)) fs.copyFileSync(path.join(ROOT, from), path.join(DEST, to));

const version = require("../package.json").version;
console.log(`✔ ${files.length + Object.keys(EXTRA).length} archivos en ${DEST} (versión ${version}; ${values.length} valores privados buscados, ninguno salió)`);
console.log(`  Allí: git add -A && git commit -m "Amorizo ${version}" && git push`);
