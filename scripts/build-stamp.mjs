#!/usr/bin/env node
/**
 * Write the build stamp: what the verify stage fetched and tested, and when.
 *
 * The gate in apps/institution/Dockerfile runs `scripts/bootstrap.sh` and then
 * `npm test` before the runtime image is assembled. That is only useful if a
 * deploy can be checked afterwards, so this script turns the stage's own
 * evidence into a file the runtime image copies and `/health` serves:
 *
 *   node scripts/build-stamp.mjs --test-log /src/build/test.log --out /src/build/build-info.json
 *
 * The stamp is written after the suite passes, so a served stamp containing
 * counts *is* proof the gate ran in the image that is answering. `sources` is a
 * digest of every file the gate compiled, so a stamp also says which inputs
 * were verified — and the same tree digests the same from a CRLF checkout on
 * Windows as from the Linux build server, because the hash reads text lines
 * without their line endings (measured: apps/institution/package.json is CRLF
 * here and LF in the image, which made the raw-byte digests disagree).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const testLog = resolve(option("test-log", join(ROOT, "build/test.log")));
const output = resolve(option("out", join(ROOT, "build/build-info.json")));

/** Every file the gate compiled, in a stable order. */
const INPUT_TREES = ["apps", "packages", "scripts", "patches"];
const INPUT_FILES = ["package.json", "package-lock.json", "tsconfig.base.json", "upstream.lock.json"];

function walk(directory, files = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path, files);
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

/** File bytes, with line endings normalised so a CRLF checkout digests the same. */
function contents(file) {
  const bytes = readFileSync(file);
  if (bytes.includes(0)) return bytes;
  return Buffer.from(bytes.toString("utf8").replace(/\r\n/g, "\n"), "utf8");
}

const sources = createHash("sha256");
for (const tree of INPUT_TREES) {
  const directory = join(ROOT, tree);
  if (!existsSync(directory)) continue;
  for (const file of walk(directory).sort()) {
    sources.update(`${relative(ROOT, file).replace(/\\/g, "/")}\0`);
    sources.update(contents(file));
    sources.update("\0");
  }
}
for (const file of INPUT_FILES) {
  const path = join(ROOT, file);
  if (existsSync(path) && statSync(path).isFile()) {
    sources.update(`${file}\0`);
    sources.update(contents(path));
    sources.update("\0");
  }
}

/**
 * The suite summary. `node --test` prints TAP (`# tests 145`) when its output
 * is a pipe — the build's `tee` — and the spec reporter (`ℹ tests 154`) when it
 * is a terminal, so both are read.
 */
function countFrom(log, label) {
  const match = new RegExp(`^(?:#|\\u2139)\\s*${label}\\s+(\\d+)$`, "m").exec(log);
  return match ? Number.parseInt(match[1], 10) : null;
}

let tests = null;
if (existsSync(testLog)) {
  const log = readFileSync(testLog, "utf8");
  tests = { tests: countFrom(log, "tests"), pass: countFrom(log, "pass"), fail: countFrom(log, "fail") };
}

const lock = JSON.parse(readFileSync(join(ROOT, "upstream.lock.json"), "utf8"));
const pins = Object.fromEntries((lock.upstreams ?? []).map((upstream) => [upstream.name, upstream.commit]));

/**
 * What the verify stage did to each upstream, written by bootstrap.sh under
 * BOOTSTRAP_REPORT: `reused` came from the layer below and was probed on the
 * remote, `moved` reached the network to reach its pin. The stamp carries it so
 * a deploy can say whether verify refetched without reading a build log.
 */
function cloneReport() {
  const file = join(ROOT, "build/bootstrap.json");
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * The clone stage's own report. Its mtime is when that stage last ran, which is
 * what distinguishes a reused clone layer (old timestamp) from a fresh fetch
 * (timestamp a minute before this build). A build cannot observe its own cache
 * hit, so the age of the thing that was cached is the honest signal.
 */
function cloneStage() {
  const file = join(ROOT, "build/upstreams.json");
  if (!existsSync(file)) return null;
  try {
    const report = JSON.parse(readFileSync(file, "utf8"));
    return {
      at: new Date(statSync(file).mtime).toISOString(),
      cloned: Array.isArray(report.cloned) ? report.cloned : [],
    };
  } catch {
    return null;
  }
}

if (!tests || tests.tests === null) {
  console.error(`build-stamp: ${testLog} has no test summary — the suite did not run`);
  process.exit(1);
}
if (tests.fail !== 0) {
  console.error(`build-stamp: the suite reported ${tests.fail} failing tests`);
  process.exit(1);
}

const verified = cloneReport();
const stage = cloneStage();
const clones =
  verified || stage
    ? {
        ...(stage ? { stageAt: stage.at, stageCloned: stage.cloned } : {}),
        ...(verified
          ? { reused: verified.reused ?? [], moved: verified.moved ?? [], probed: verified.probed ?? [] }
          : {}),
      }
    : null;

const stamp = {
  gate: "verify",
  builtAt: new Date().toISOString(),
  node: process.version,
  tests,
  pins,
  ...(clones ? { clones } : {}),
  sources: `sha256:${sources.digest("hex")}`,
};

mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `${JSON.stringify(stamp, null, 2)}\n`, "utf8");
console.log(
  `build-stamp: ${stamp.tests.pass}/${stamp.tests.tests} tests passed, ${Object.keys(pins).length} pins, sources ${stamp.sources.slice(0, 19)}…`,
);
console.log(`build-stamp: wrote ${relative(ROOT, output) || output}`);
