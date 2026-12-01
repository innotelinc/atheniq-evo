/**
 * The build stamp the image's verify stage leaves behind.
 *
 * `scripts/build-stamp.mjs` runs in `apps/institution/Dockerfile`'s verify stage
 * after `npm test` passes, and the runtime stage copies the file it writes into
 * `/app/build/build-info.json`. Its presence is the only evidence, inside a
 * running container, that the pins were fetched and the suite passed before the
 * image was assembled.
 *
 * Two readers, two purposes: `/health` serves it so a deploy can be checked from
 * outside, and `main.ts` refuses to start in production without it — a deploy
 * that skipped the gate must fail loudly rather than serve a certificate.
 */

import { readFileSync } from "node:fs";

export interface BuildStamp {
  /** The stage that wrote it. Anything else is not a gate. */
  gate: string;
  /** When the suite finished, on the build machine's clock. */
  builtAt: string;
  node: string;
  tests: { tests: number | null; pass: number | null; fail: number | null };
  /** Upstream name → the commit the gate cloned and tested against. */
  pins: Record<string, string>;
  /** sha256 over the files the suite compiled. */
  sources: string;
}

/** `../build/build-info.json` from `src/`, which is `/app/build` in the image. */
const BUILD_INFO_URL = new URL("../build/build-info.json", import.meta.url);

/**
 * The stamp, or null when there is none this service should trust. A missing
 * file, unreadable JSON or a stamp from something other than the verify stage
 * all read as "no stamp" rather than as a partial one.
 */
export function readBuildStamp(): BuildStamp | null {
  try {
    const parsed = JSON.parse(readFileSync(BUILD_INFO_URL, "utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;
    const stamp = parsed as Partial<BuildStamp>;
    if (stamp.gate !== "verify") return null;
    if (typeof stamp.builtAt !== "string" || !stamp.builtAt) return null;
    return stamp as BuildStamp;
  } catch {
    return null;
  }
}
