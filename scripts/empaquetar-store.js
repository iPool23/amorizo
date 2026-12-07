#!/usr/bin/env node
// scripts/empaquetar-store.js — Builds the Microsoft Store package (MSIX).
//
//   npm run empaquetar-store             -> dist/store/Erizo-on-Desk-<ver>-x64.msix
//   npm run empaquetar-store -- --probar -> also installs it on this PC to try it
//                                           (Windows Developer Mode on)
//   npm run empaquetar-store -- --quitar -> removes that test install
//
// Like the public updates, it carries no keys or profile (the build's files
// minus perfil/) and is checked for them (scripts/revisar-paquete.js). It has
// no updater: the Store updates it (process.windowsStore turns src/updater.js
// off), and it starts with Windows through a StartupTask in its manifest.
// The Store signs it when it's published, so it isn't signed here.
//
// The package identity (name, publisher) comes from build/store/identidad.json,
// copied from Partner Center → Amorizo → Identidad del producto (a "provisional"
// one there would make a package only for trying here, not for uploading).
// The Store's tiles are build/appx/*.png (npm run icons draws them).

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "dist", "store");
const TRY_DIR = path.join(OUT, "probar");
const pkg = require("../package.json");
const identity = JSON.parse(fs.readFileSync(path.join(ROOT, "build", "store", "identidad.json"), "utf8"));
const APP_ID = "Ericito";
// electron-builder's toolset with the Windows 11 SDK's makeappx/makepri
// (10.0.26100); without it, it packs with a makeappx from 2013.
const WIN_TOOLS = "1.1.0";
const args = process.argv.slice(2);

function fail(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
}

function powershell(command) {
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8" });
}

const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
// For extensiones.xml, which goes into the manifest as it is: "IA Systems &
// Data" would break the XML. The appx options below go plain: electron-builder
// (26.18 and up) escapes them itself, and escaping them here too made "&amp;amp;",
// which Partner Center rejected as a publisher that isn't ours (0.19.2).
const xml =(s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function unregister() {
  powershell(`Get-AppxPackage -Name ${psQuote(identity.identityName)} | Remove-AppxPackage`);
}

if (args.includes("--quitar")) {
  unregister();
  console.log(`✔ Quitada la instalación de prueba (${identity.identityName})`);
  process.exit(0);
}

(async () => {
  if (process.platform !== "win32") fail("El paquete de la Store se arma en Windows");
  const { build, Platform, Arch } = require("electron-builder");
  const { checkClean } = require("./revisar-paquete");

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  // Starts with Windows (Configuración › Aplicaciones › Inicio turns it off).
  const exe = `app\\${pkg.build.productName}.exe`;
  const extensions = path.join(OUT, "extensiones.xml");
  fs.writeFileSync(extensions, `
        <desktop:Extension Category="windows.startupTask" Executable="${exe}" EntryPoint="Windows.FullTrustApplication">
          <desktop:StartupTask TaskId="EricitoAlIniciar" Enabled="true" DisplayName="${xml(identity.displayName)}" />
        </desktop:Extension>`);

  // Its own config file: an object would be merged with package.json's
  // "build" (arrays and all), and perfil/ would come back.
  const config = {
    ...pkg.build,
    files: pkg.build.files.filter((f) => !f.startsWith("perfil/")),
    publish: null,
    directories: { output: path.relative(ROOT, OUT) },
    toolsets: { winCodeSign: WIN_TOOLS },
    appx: {
      identityName: identity.identityName,
      publisher: identity.publisher,
      publisherDisplayName: identity.publisherDisplayName,
      displayName: identity.displayName,
      applicationId: APP_ID,
      backgroundColor: "transparent",
      languages: ["es"],
      // Windows 10 1809 and up (Electron needs 10 anyway); tested on 11 24H2.
      minVersion: "10.0.17763.0",
      maxVersionTested: "10.0.26100.0",
      addAutoLaunchExtension: false,
      customExtensionsPath: extensions,
      artifactName: "Erizo-on-Desk-${version}-${arch}.msix",
    },
  };
  const configPath = path.join(OUT, "store.config.json");
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  await build({ projectDir: ROOT, targets: Platform.WINDOWS.createTarget("appx", Arch.x64), config: configPath, publish: "never" });

  const resources = path.join(OUT, "win-unpacked", "resources");
  try {
    const { files, values } = checkClean(resources);
    console.log(`✔ Revisado: ${files} archivos, sin perfil/ ni claves (${values} valores privados buscados)`);
  } catch (err) {
    fail(err.message);
  }
  if (fs.existsSync(path.join(resources, "app-update.yml"))) fail("El paquete trae app-update.yml: la Store no permite que se actualice solo");

  const msix = path.join(OUT, `Erizo-on-Desk-${pkg.version}-x64.msix`);
  if (!fs.existsSync(msix)) fail(`Falta ${path.basename(msix)}`);
  // Partner Center compares the publisher's name with the account's, letter by letter.
  const manifest = powershell(
    `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z = [IO.Compression.ZipFile]::OpenRead(${psQuote(msix)}); ` +
      `try { $r = New-Object IO.StreamReader($z.GetEntry('AppxManifest.xml').Open()); $r.ReadToEnd() } finally { $z.Dispose() }`,
  );
  const shown = (manifest.match(/<PublisherDisplayName>([^<]*)<\/PublisherDisplayName>/) || [])[1];
  if (shown !== xml(identity.publisherDisplayName)) {
    fail(`El manifiesto dice PublisherDisplayName «${shown}» y Partner Center espera «${xml(identity.publisherDisplayName)}»`);
  }
  console.log(`✔ ${path.relative(ROOT, msix)} (${(fs.statSync(msix).size / 1048576).toFixed(0)} MB) · ${identity.identityName} ${pkg.version}.0`);
  if (identity.provisional) {
    console.log("⚠ Identidad provisional (build/store/identidad.json): sirve para probarlo aquí; para subirlo, primero la de Partner Center.");
  }

  if (args.includes("--probar")) {
    // The unsigned package can't be installed as it is: its files, registered
    // in place (Developer Mode), are the same app. makeappx unpacks them with
    // their real names (inside the zip they're encoded: Erizo%20on%20Desk.exe).
    const { getWindowsKitsBundle } = require("app-builder-lib/out/toolsets/windows");
    const { kit } = await getWindowsKitsBundle({ winCodeSign: WIN_TOOLS, arch: Arch.x64 });
    fs.rmSync(TRY_DIR, { recursive: true, force: true });
    execFileSync(path.join(kit, "makeappx.exe"), ["unpack", "/p", msix, "/d", TRY_DIR, "/o"], { stdio: "ignore" });
    unregister();
    powershell(`Add-AppxPackage -Register ${psQuote(path.join(TRY_DIR, "AppxManifest.xml"))}`);
    const family = powershell(`(Get-AppxPackage -Name ${psQuote(identity.identityName)}).PackageFamilyName`).trim();
    console.log(`✔ Instalado para probar (${family}). Se abre desde Inicio, o:`);
    console.log(`  explorer.exe shell:AppsFolder\\${family}!${APP_ID}`);
    console.log("  Para quitarlo: npm run empaquetar-store -- --quitar");
  }
})().catch((err) => fail(err.stack || err.message));
