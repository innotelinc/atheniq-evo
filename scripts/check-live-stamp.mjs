#!/usr/bin/env node
/**
 * Does the container answering `/health` really serve the image the compose
 * file pins?
 *
 * `docker-compose.runtime.yml` pins a tag, but nothing on the deploy path reads
 * that tag back from the running container. A Coolify redeploy that silently
 * kept the previous container, a rollback someone forgot to undo, or a host
 * still on yesterday's stack all look healthy from the outside: `/health` says
 * `ok` either way, and the site renders. The difference only shows up later, as
 * a fix that "did not deploy".
 *
 * The image's verify stage writes `build/build-info.json` and `/health` serves
 * it, so the container can name its own inputs. This script reads the tag out of
 * the compose file, looks that tag up in the stamped record below, and then
 * asks the live host whether it is running that build:
 *
 *   node scripts/check-live-stamp.mjs
 *   node scripts/check-live-stamp.mjs --base https://atheniq.institute
 *   node scripts/check-live-stamp.mjs --compose docker-compose.coolify.yml
 *
 * `deploy/institution-stamps.json` is the record: one entry per published tag,
 * written from the first deploy of that tag (the digest is the registry
 * manifest). It is not a second source of truth about the source — the stamp's
 * `sources` digest and pins come from the image itself — it is the expected
 * answer for a tag, frozen when that tag went live, so a later container that
 * differs can be named. Bumping the pin means adding the new tag's entry in the
 * same change; the check says so when it is missing rather than passing.
 *
 * Exit status: 0 the live stamp is the pinned tag's, 1 it is not, 2 the check
 * could not be made (no compose pin, no record, nothing answered).
 */

import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolvePath(fileURLToPath(new URL('..', import.meta.url)));
const RECORD = resolvePath(ROOT, 'deploy/institution-stamps.json');
const DEFAULT_COMPOSE = resolvePath(ROOT, 'docker-compose.runtime.yml');
const DEFAULT_BASE = 'https://atheniq.institute';
const SERVICE_IMAGE = 'atheniq-institution';
const TIMEOUT_MS = 10_000;

/** The image the institution service runs, as written in the compose file. */
export function pinnedImage(text) {
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^\s*image:\s*(\S+)\s*$/.exec(line);
    if (match && (match[1] ?? '').includes(SERVICE_IMAGE)) return match[1];
  }
  return null;
}

/** The short tag a reader recognises, for messages. */
export function shortTag(image) {
  const tag = String(image ?? '').split(':').pop() ?? '';
  return tag || String(image ?? '');
}

/**
 * Everything the live stamp says that the record for the pinned tag does not.
 *
 * An empty list is the pass. Every problem is a whole sentence naming both
 * sides, because the reader is deciding whether to redeploy or to re-record.
 */
export function stampProblems(live, record) {
  const problems = [];
  const build = live && typeof live === 'object' ? live.build : null;
  if (!build || typeof build !== 'object') {
    problems.push('the live /health carries no build stamp, so that container was not built by the verify gate');
    return problems;
  }
  if (build.gate !== record.gate) {
    problems.push(`the live stamp was written by gate ${JSON.stringify(build.gate)}, not ${JSON.stringify(record.gate)}`);
  }
  if (build.sources !== record.sources) {
    problems.push(`the live stamp's sources are ${build.sources ?? '(none)'}, the record's are ${record.sources} — different files built this image`);
  }
  if (build.tests?.tests !== record.tests) {
    problems.push(`the live stamp reports ${build.tests?.tests ?? '(no)'} tests, the record ${record.tests} — a different suite ran`);
  }
  const livePins = build.pins && typeof build.pins === 'object' ? build.pins : {};
  const recordedPins = record.pins && typeof record.pins === 'object' ? record.pins : {};
  for (const name of Object.keys(recordedPins).sort()) {
    if (livePins[name] !== recordedPins[name]) {
      problems.push(`pin ${name}: the live stamp has ${livePins[name] ?? '(none)'}, the record ${recordedPins[name]}`);
    }
  }
  for (const name of Object.keys(livePins).sort()) {
    if (!Object.hasOwn(recordedPins, name)) {
      problems.push(`pin ${name}: the live stamp has it, the record does not — re-record the tag`);
    }
  }
  return problems;
}

/** The record entry for an image reference, or null. */
export function recordFor(records, image) {
  if (!records || typeof records !== 'object') return null;
  return Object.hasOwn(records, image) ? records[image] : null;
}

const option = (args, name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

export async function main(argv = process.argv.slice(2)) {
  const composePath = option(argv, 'compose', DEFAULT_COMPOSE);
  const base = option(argv, 'base', DEFAULT_BASE).replace(/\/+$/, '');

  let compose;
  try {
    compose = readFileSync(composePath, 'utf8');
  } catch (error) {
    console.error(`check-live-stamp: cannot read ${composePath}: ${error.message}`);
    return 2;
  }
  const image = pinnedImage(compose);
  if (!image) {
    console.error(`check-live-stamp: ${composePath} pins no ${SERVICE_IMAGE} image`);
    return 2;
  }

  let records;
  try {
    records = JSON.parse(readFileSync(RECORD, 'utf8'));
  } catch (error) {
    console.error(`check-live-stamp: cannot read ${RECORD}: ${error.message}`);
    return 2;
  }
  const record = recordFor(records, image);
  if (!record) {
    console.error(`check-live-stamp: ${image} has no recorded stamp — add it to deploy/institution-stamps.json when the deploy goes live`);
    return 2;
  }

  let live;
  try {
    const response = await fetch(`${base}/health`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`check-live-stamp: ${base}/health answered ${response.status}`);
      return 2;
    }
    live = await response.json();
  } catch (error) {
    console.error(`check-live-stamp: ${base}/health did not answer: ${error.message}`);
    return 2;
  }

  if (live?.ok !== true) {
    console.error(`check-live-stamp: ${base}/health does not report ok`);
    return 2;
  }

  const problems = stampProblems(live, record);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`check-live-stamp: ${problem}`);
    console.error(`check-live-stamp: ${base} is not serving ${image}`);
    return 1;
  }

  const build = live.build;
  console.log(
    `check-live-stamp: ${base} answers ${shortTag(image)} — ${build.tests?.pass}/${build.tests?.tests} tests, ` +
      `${Object.keys(build.pins ?? {}).length} pins, sources ${String(build.sources).slice(0, 21)}… — ok`,
  );
  return 0;
}

/** Imported for its helpers by the test: no network, no output, no exit. */
const invokedDirectly =
  Boolean(process.argv[1]) && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = await main();
