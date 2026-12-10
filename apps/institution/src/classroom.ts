/**
 * The AI classroom, as the console uses it.
 *
 * The bridge owns the launch flow and signs the classroom token; this module
 * asks it and hands the browser a cookie. Embedding needs two origins that the
 * browser treats as one site — the console and OpenMAIC under the same parent
 * domain, or the same host on another port in development — so the iframe can
 * carry the HttpOnly classroom cookie without the token ever reaching page
 * JavaScript.
 *
 * Everything here is optional. Without a bridge URL, the course editor says the
 * classroom is not connected instead of rendering an empty frame.
 */

import { createHash } from "node:crypto";
import type { InstitutionConfig } from "./config.ts";
import type { Catalog, CatalogCourse } from "./catalog.ts";

/** The class preview belongs to the registrar, not to a student. */
export const PREVIEW_LEARNER = "stf_registrar";

export interface ClassroomRef {
  classroomId: string;
  stageId: string | null;
  jobId: string;
  createdAt: string;
}

export interface StartResult {
  ok: boolean;
  note: string;
  classroom?: ClassroomRef;
  launchUrl: string | null;
}

export interface SignInResult {
  ok: boolean;
  note: string;
  token: string | null;
  /** Where the iframe (or a redirect) should point. */
  url: string | null;
  /** The stage the classroom now lives at, when the bridge named one. */
  stageId: string | null;
}

function bridgeReady(config: InstitutionConfig): string | null {
  if (!config.bridgeUrl) return "ATHENIQ_BRIDGE_URL is not set.";
  if (!config.bridgeToken) return "ATHENIQ_BRIDGE_SERVICE_TOKEN is not set.";
  return null;
}

export function stageFrom(url: string | null): string | null {
  if (!url) return null;
  const match = /\/classroom\/([^/?#]+)/.exec(url);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

/**
 * What the generator is asked to build. The course record is the source: the
 * title, the summary and the outcomes, which is what the registrar edits.
 */
export function classroomRequirement(course: CatalogCourse): string {
  const outcomes = course.outcomes.length > 0 ? ` Outcomes: ${course.outcomes.join("; ")}.` : "";
  return `${course.code} ${course.title}: ${course.summary}.${outcomes}`.slice(0, 3_900);
}

/** A stable fingerprint of that requirement, kept on the classroom reference. */
export function requirementDigest(course: CatalogCourse): string {
  return createHash("sha256").update(classroomRequirement(course)).digest("hex").slice(0, 16);
}

/**
 * Whether this environment can start a classroom at all.
 *
 * The bridge is the estate's seam and is preferred; OpenMAIC's own generation
 * endpoint is the fallback for a deployment that runs the classroom without one.
 */
export function canGenerate(config: InstitutionConfig): boolean {
  return Boolean(config.openmaicGenerateUrl || (config.bridgeUrl && config.bridgeToken));
}

/** What the bridge knows about a classroom's generation run right now. */
export interface ClassroomRun {
  stageId: string | null;
  runState: string | null;
}

/**
 * The stage and state the bridge's record now names.
 *
 * A room is a generation job before it is a stage, so the stage the launch
 * response could not name is asked for again when staff open the classroom.
 * The bridge asks OpenMAIC's run, which is the only party that knows — and it
 * reports whether that run is still writing or has paused, which is the
 * difference between waiting for the room and chasing the generator.
 */
export async function classroomRun(
  config: InstitutionConfig,
  course: CatalogCourse,
  fetcher: typeof fetch = fetch,
): Promise<ClassroomRun> {
  const none: ClassroomRun = { stageId: null, runState: null };
  const id = course.classroom?.classroomId;
  if (!id || id.startsWith("openmaic:") || bridgeReady(config)) return none;

  try {
    const response = await fetcher(`${config.bridgeUrl}/v1/classrooms/${encodeURIComponent(id)}`, {
      headers: { authorization: `Bearer ${config.bridgeToken}`, accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return none;
    const body = (await response.json()) as { stageId?: unknown; runState?: unknown };
    return {
      stageId: typeof body.stageId === "string" && body.stageId ? body.stageId : null,
      runState: typeof body.runState === "string" && body.runState ? body.runState : null,
    };
  } catch {
    return none;
  }
}

/** The stage alone, for callers that only need somewhere to point. */
export async function classroomStage(
  config: InstitutionConfig,
  course: CatalogCourse,
  fetcher: typeof fetch = fetch,
): Promise<string | null> {
  return (await classroomRun(config, course, fetcher)).stageId;
}

/**
 * Start (or reuse) a classroom for this course.
 *
 * A course keeps one preview classroom. Regenerating on every page load would
 * leave a library of near-identical rooms and a ledger full of abandoned ones.
 */
export async function startClassroom(
  config: InstitutionConfig,
  course: CatalogCourse,
  fetcher: typeof fetch = fetch,
): Promise<StartResult> {
  const missing = bridgeReady(config);
  if (missing) return { ok: false, note: `The bridge is not configured: ${missing}`, launchUrl: null };

  try {
    const response = await fetcher(`${config.bridgeUrl}/v1/classrooms`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.bridgeToken}`,
        "x-atheniq-actor": "institution-console",
      },
      body: JSON.stringify({
        courseKey: course.key,
        learnerId: PREVIEW_LEARNER,
        name: "Registrar preview",
        email: config.registrarEmail,
        requirement: classroomRequirement(course),
      }),
      signal: AbortSignal.timeout(35_000),
    });
    const text = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        note: `The bridge refused the classroom (HTTP ${response.status}): ${text.slice(0, 300)}`,
        launchUrl: null,
      };
    }
    const body = JSON.parse(text) as { classroomId?: string; jobId?: string; launchUrl?: string };
    if (!body.classroomId) {
      return { ok: false, note: "The bridge accepted the request but returned no classroom.", launchUrl: null };
    }
    return {
      ok: true,
      note: "OpenMAIC accepted the generation job. The classroom fills in as it is written.",
      classroom: {
        classroomId: body.classroomId,
        stageId: stageFrom(body.launchUrl ?? null),
        jobId: body.jobId ?? "",
        createdAt: new Date().toISOString(),
      },
      launchUrl: body.launchUrl ?? null,
    };
  } catch (error) {
    return {
      ok: false,
      note: `The bridge is unreachable (${error instanceof Error ? error.message : String(error)}).`,
      launchUrl: null,
    };
  }
}

/**
 * Start generation at OpenMAIC itself, when the bridge is not configured.
 *
 * Same shape as the bridge's answer: a job id for the ledger, a stage id when
 * OpenMAIC has already named one, and a note the page can show.
 */
async function startAtOpenmaic(
  config: InstitutionConfig,
  course: CatalogCourse,
  fetcher: typeof fetch,
): Promise<StartResult> {
  try {
    const response = await fetcher(`${config.openmaicGenerateUrl}/api/generate-classroom`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requirement: classroomRequirement(course) }),
      signal: AbortSignal.timeout(35_000),
    });
    const text = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        note: `OpenMAIC refused the generation (HTTP ${response.status}): ${text.slice(0, 300)}`,
        launchUrl: null,
      };
    }
    const payload = JSON.parse(text) as Record<string, unknown>;
    const data = (typeof payload.data === "object" && payload.data !== null
      ? payload.data
      : payload) as Record<string, unknown>;
    const id = (key: string): string | null => {
      const value = data[key];
      if (typeof value === "string" && value) return value;
      if (typeof value === "number") return String(value);
      return null;
    };
    const jobId = id("id") ?? id("jobId") ?? id("runId") ?? "";
    const stageId = id("stageId") ?? id("classroomId");
    const base = (config.openmaicPublicUrl || "").replace(/\/+$/, "");
    return {
      ok: true,
      note: "OpenMAIC accepted the generation job. The classroom fills in as it is written.",
      classroom: {
        classroomId: `openmaic:${jobId || course.code}`,
        stageId,
        jobId,
        createdAt: new Date().toISOString(),
      },
      launchUrl: base && stageId ? `${base}/classroom/${encodeURIComponent(stageId)}` : null,
    };
  } catch (error) {
    return {
      ok: false,
      note: `OpenMAIC is unreachable (${error instanceof Error ? error.message : String(error)}).`,
      launchUrl: null,
    };
  }
}

export interface GenerationResult {
  started: boolean;
  note: string;
}

/**
 * Make the classroom follow the course.
 *
 * This is what a create or an edit calls: the course record is the requirement,
 * so the content is generated from what the registrar just saved. A course whose
 * requirement has not changed keeps its room — saving a seat count must not
 * leave a library of near-identical classrooms behind.
 */
export async function generateClassroomContent(
  config: InstitutionConfig,
  catalog: Catalog,
  course: CatalogCourse,
  fetcher: typeof fetch = fetch,
): Promise<GenerationResult> {
  if (!canGenerate(config)) {
    return { started: false, note: "No classroom generator is configured (ATHENIQ_BRIDGE_URL or OPENMAIC_GENERATE_URL)." };
  }
  if (course.status === "archived") return { started: false, note: "An archived course keeps the classroom it has." };

  const digest = requirementDigest(course);
  if (course.classroom?.requirement === digest && course.classroom.classroomId) {
    return { started: false, note: `${course.code} already has a classroom for this requirement.` };
  }

  const started = config.openmaicGenerateUrl
    ? await startAtOpenmaic(config, course, fetcher)
    : await startClassroom(config, course, fetcher);
  if (!started.ok || !started.classroom) return { started: false, note: started.note };

  catalog.setClassroom(course.code, { ...started.classroom, requirement: digest });
  return { started: true, note: started.note };
}

export interface BackfillEntry {
  code: string;
  started: boolean;
  note: string;
}

export interface BackfillResult {
  results: BackfillEntry[];
  started: number;
  skipped: number;
}

/**
 * Give every course that lacks one a classroom for its current requirement.
 *
 * A catalog that predates generation has courses with no room, and a live
 * classroom host that was pointed at the wrong origin leaves rooms the catalog
 * cannot find. This walks the catalog in code order and starts the missing
 * ones, one at a time, so a backfill does not stampede the generator. A course
 * whose requirement digest matches the room it has is skipped, which is what
 * makes the call safe to repeat.
 */
export async function backfillClassrooms(
  config: InstitutionConfig,
  catalog: Catalog,
  options: { codes?: string[]; limit?: number } = {},
  fetcher: typeof fetch = fetch,
): Promise<BackfillResult> {
  const wanted = options.codes?.length
    ? new Set(options.codes.map((code) => code.trim().toUpperCase()).filter(Boolean))
    : null;
  const limit = options.limit && options.limit > 0 ? Math.min(options.limit, 100) : 100;
  const results: BackfillEntry[] = [];

  for (const course of catalog.all()) {
    if (results.length >= limit) break;
    if (wanted && !wanted.has(course.code)) continue;
    const result = await generateClassroomContent(config, catalog, course, fetcher);
    results.push({ code: course.code, started: result.started, note: result.note });
  }

  return {
    results,
    started: results.filter((entry) => entry.started).length,
    skipped: results.filter((entry) => !entry.started).length,
  };
}

/**
 * The same thing, detached: a save returns the page instead of waiting on the
 * generator. The classroom is recorded on the course when it starts, and the
 * reason it did not is logged rather than swallowed.
 */
export function generateInBackground(
  config: InstitutionConfig,
  catalog: Catalog,
  course: CatalogCourse,
  fetcher: typeof fetch = fetch,
): void {
  void generateClassroomContent(config, catalog, course, fetcher)
    .then((result) => {
      if (process.env.NODE_ENV === "test") return;
      console.log(`[institution] classroom ${course.code}: ${result.note}`);
    })
    .catch((error: unknown) => {
      console.error(
        `[institution] classroom ${course.code} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
}

/** A fresh 15-minute classroom token for this course's preview room. */
export async function signInToClassroom(
  config: InstitutionConfig,
  course: CatalogCourse,
  fetcher: typeof fetch = fetch,
): Promise<SignInResult> {
  const missing = bridgeReady(config);
  if (missing) {
    return { ok: false, note: `The bridge is not configured: ${missing}`, token: null, url: null, stageId: null };
  }

  try {
    const response = await fetcher(`${config.bridgeUrl}/v1/sso/classroom`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.bridgeToken}`,
      },
      body: JSON.stringify({
        learnerId: PREVIEW_LEARNER,
        name: "Registrar preview",
        email: config.registrarEmail,
        courseKey: course.key,
        role: "instructor",
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        note: `The bridge refused the classroom sign-in (HTTP ${response.status}): ${text.slice(0, 300)}`,
        token: null,
        url: null,
        stageId: null,
      };
    }
    const body = JSON.parse(text) as { token?: string; classroomUrl?: string };
    if (!body.token) {
      return { ok: false, note: "The bridge returned no classroom token.", token: null, url: null, stageId: null };
    }
    // The room may have been a job when it was first recorded; the bridge knows
    // the stage by now, and a deep link is the difference between a classroom
    // and a library page.
    const stage = course.classroom?.stageId ?? (await classroomStage(config, course, fetcher));
    const base = (config.openmaicPublicUrl || "").replace(/\/+$/, "");
    return {
      ok: true,
      note: "",
      token: body.token,
      url: base && stage ? `${base}/classroom/${encodeURIComponent(stage)}` : body.classroomUrl ?? null,
      stageId: stage,
    };
  } catch (error) {
    return {
      ok: false,
      note: `The bridge is unreachable (${error instanceof Error ? error.message : String(error)}).`,
      token: null,
      url: null,
      stageId: null,
    };
  }
}
