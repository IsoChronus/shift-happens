// Builds the Windows installer (npm run tauri:installer) and names it
// ShiftHappens_<version>_x64-setup.exe, with the version from package.json.
// Tauri 2.12 names it after productName ("Shift Happens_<version>_x64-setup.exe")
// and has no setting for it, so the build renames it here, in its bundle folder.
// This is the one place that defines the name: scripts/release-windows.ps1
// builds through this script and reads the name back with --print-name, as does
// the release workflow.
//
// Arguments are passed to `tauri build --bundles nsis` unchanged (the release
// script adds --target, signing options and Cargo runner arguments after --).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (...path) =>
  JSON.parse(readFileSync(join(root, ...path), "utf8"));
const { version } = readJson("package.json");
const { productName } = readJson("src-tauri", "tauri.conf.json");
const tauriName = `${productName}_${version}_x64-setup.exe`;
const installerName = `ShiftHappens_${version}_x64-setup.exe`;

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--print-name") {
  console.log(installerName);
  process.exit(0);
}

const fail = (message) => {
  console.error(`Installer build stopped: ${message}`);
  process.exit(1);
};

// Tauri's output folder: <Cargo target dir>[/<--target triple>]/<release|debug>.
// Arguments after a bare -- belong to Cargo, not to Tauri.
const separator = args.indexOf("--");
const tauriArgs = separator < 0 ? args : args.slice(0, separator);
const cargoArgs = separator < 0 ? [] : args.slice(separator + 1);
function option(values, flag) {
  const index = values.findIndex((v) => v === flag || v.startsWith(flag + "="));
  if (index < 0) return undefined;
  return values[index] === flag
    ? values[index + 1]
    : values[index].slice(flag.length + 1);
}
const triple = option(tauriArgs, "--target") ?? option(tauriArgs, "-t");
const debug = tauriArgs.includes("--debug") || tauriArgs.includes("-d");
const profile = option(cargoArgs, "--profile") ?? (debug ? "dev" : "release");
// Match the CLI's working directory for .cargo configuration and relative paths.
const tauriDir = join(root, "src-tauri");
function cargoTargetDirectory() {
  const explicit = option(cargoArgs, "--target-dir");
  if (explicit) return resolve(tauriDir, explicit);
  const metadata = spawnSync(
    "cargo",
    ["metadata", "--no-deps", "--format-version", "1"],
    { cwd: tauriDir, encoding: "utf8" },
  );
  if (metadata.error || metadata.status !== 0) {
    fail(
      `cargo metadata failed. ${metadata.error?.message ?? metadata.stderr}`,
    );
  }
  return JSON.parse(metadata.stdout).target_directory;
}
const targetDirectory = cargoTargetDirectory();
// Without an explicit triple, Cargo can still select the Windows target
// through build.target. Only consider files produced by this invocation.
const targets = triple ? [triple] : ["", "x86_64-pc-windows-msvc"];
const candidates = targets.map((target) =>
  join(
    targetDirectory,
    target,
    profile === "dev" ? "debug" : profile,
    "bundle",
    "nsis",
    tauriName,
  ),
);

const startedAt = Date.now();
const build = spawnSync(
  process.execPath,
  [
    join(root, "node_modules", "@tauri-apps", "cli", "tauri.js"),
    "build",
    "--bundles",
    "nsis",
    ...args,
  ],
  { cwd: root, stdio: "inherit" },
);
if (build.error) fail(build.error.message);
if (build.status !== 0) process.exit(build.status ?? 1);

const fresh = candidates.filter(
  (file) => existsSync(file) && statSync(file).mtimeMs >= startedAt - 2000,
);
if (fresh.length !== 1) {
  fail(`Expected one new installer in ${candidates.join(" or ")}`);
}
const [built] = fresh;
const renamed = join(dirname(built), installerName);
// Rename replaces an existing file. Deleting it first would lose the last
// installer if Windows refuses to move the new build.
if (built !== renamed) renameSync(built, renamed);
console.log(`Installer: ${renamed}`);
