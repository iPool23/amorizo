#!/usr/bin/env node
// scripts/publicar-actualizacion.js — Publishes the current version as an
// update for the installed apps (src/updater.js picks it up by itself).
//
//   node scripts/publicar-actualizacion.js "Lo nuevo de esta versión"
//
// Bump "version" in package.json first; needs `gh` logged in as the repo's
// owner. Builds the Windows installer WITHOUT her keys or profile (the
// build's files minus perfil/) into dist/publico, checks that nothing secret
// got in (no perfil/ in the package, none of erizo.env's values, no Claude
// key, not her profile), then uploads the installer, its blockmap and
// latest.yml as a release of the public repo in package.json → build.publish.
// The installer handed over by hand (npm run build:win:x64) is the only one
// that carries those files; it copies them to her data folder on first run.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { build, Platform, Arch } = require("electron-builder");
const { checkClean: findSecrets } = require("./revisar-paquete");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "dist", "publico");
const pkg = require("../package.json");
const repo = pkg.build.publish.find((p) => p.provider === "github");
const notes = process.argv[2] || `Ericito ${pkg.version}`;
const tag = `v${pkg.version}`;

function fail(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
}

function checkClean(resources) {
  const updateYml = path.join(resources, "app-update.yml");
  let result;
  try { result = findSecrets(resources, { extraFiles: [updateYml] }); } catch (err) { fail(err.message); }
  if (!fs.existsSync(updateYml)) fail("Falta app-update.yml: no se actualizaría solo");
  console.log(`✔ Revisado: ${result.files} archivos, sin perfil/ ni claves (${result.values} valores privados buscados)`);
}

(async () => {
  if (!repo) fail("package.json no tiene build.publish de GitHub");
  try {
    execFileSync("gh", ["release", "view", tag, "--repo", `${repo.owner}/${repo.repo}`], { stdio: "ignore" });
    fail(`Ya existe la versión ${tag}: sube "version" en package.json`);
  } catch (err) {
    if (err.status === undefined) throw err;
  }

  fs.rmSync(OUT, { recursive: true, force: true });
  // Its own config file: an object would be merged with package.json's
  // "build" (arrays and all), and perfil/ would come back.
  const config = {
    ...pkg.build,
    files: pkg.build.files.filter((f) => !f.startsWith("perfil/")),
    directories: { output: path.relative(ROOT, OUT) },
  };
  const configPath = path.join(ROOT, "dist", "publico.config.json");
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  await build({ projectDir: ROOT, targets: Platform.WINDOWS.createTarget("nsis", Arch.x64), config: configPath, publish: "never" });

  checkClean(path.join(OUT, "win-unpacked", "resources"));

  const exe = `Erizo-on-Desk-Setup-${pkg.version}-x64.exe`;
  const assets = [exe, `${exe}.blockmap`, "latest.yml"].map((f) => path.join(OUT, f));
  for (const f of assets) if (!fs.existsSync(f)) fail(`Falta ${path.basename(f)}`);
  execFileSync("gh", ["release", "create", tag, ...assets, "--repo", `${repo.owner}/${repo.repo}`, "--title", `Ericito ${pkg.version}`, "--notes", notes], { stdio: "inherit" });
  console.log(`✔ Publicada ${tag}: las apps instaladas la bajan solas.`);
})().catch((err) => fail(err.stack || err.message));
