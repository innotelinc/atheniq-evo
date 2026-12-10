/**
 * The LMS, as the console uses it.
 *
 * Two things cross this line. The catalog is read: the console cannot know
 * whether a course is actually live at `atheniq.courses` right now, so it asks
 * the public catalog endpoint, which needs no token. An enrollment is written:
 * a seat in the registry is only real courseware once the LMS holds it, and the
 * bridge is the only party with an LMS credential, so the console asks it.
 *
 * Every failure is reported, never thrown: a restarting LMS must not stop the
 * registrar drawing a page.
 */

import type { InstitutionConfig } from "./config.ts";

export interface LmsCourse {
  code: string;
  title: string;
  key: string;
}

export interface LmsCatalogResult {
  ok: boolean;
  courses: LmsCourse[];
  error: string | null;
}

const PAGE_SIZE = 100;

/** Snapshot rows from the LMS catalog response, without trusting its shape. */
function rows(payload: unknown): { code: string; title: string; key: string }[] {
  if (typeof payload !== "object" || payload === null) return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  const courses: { code: string; title: string; key: string }[] = [];
  for (const item of results) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const key = typeof record.id === "string" ? record.id : "";
    const name = typeof record.name === "string" ? record.name : "";
    const number =
      typeof record.number === "string" && record.number
        ? record.number
        : /^course-v1:[^+]+\+([^+]+)\+/.exec(key)?.[1] ?? "";
    const code = number.trim().toUpperCase();
    if (!code || !key) continue;
    const title = name.replace(new RegExp(`^${code}\\s*[—–-]\\s*`, "i"), "").trim() || name || code;
    courses.push({ code, title, key });
  }
  return courses;
}

export interface EnrollmentSyncResult {
  ok: boolean;
  status: "enrolled" | "skipped" | "failed";
  detail: string;
}

/**
 * Put one registration into the LMS, through the bridge.
 *
 * Called after the registry has already recorded the seat: the seat is the
 * registrar's decision and does not depend on the LMS answering. A refusal is
 * kept on the enrollment so the registrar can see which learners are not yet in
 * the courseware.
 */
export async function syncEnrollment(
  config: InstitutionConfig,
  input: { learnerId: string; courseKey: string; username?: string; email?: string },
  fetcher: typeof fetch = fetch,
): Promise<EnrollmentSyncResult> {
  if (!config.bridgeUrl || !config.bridgeToken) {
    return { ok: false, status: "skipped", detail: "The bridge is not configured, so the LMS was not asked." };
  }
  try {
    const response = await fetcher(`${config.bridgeUrl}/v1/enrollments`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.bridgeToken}`,
        "x-atheniq-actor": "institution-console",
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(12_000),
    });
    const text = await response.text();
    let body: { status?: unknown; detail?: unknown } = {};
    try {
      body = JSON.parse(text) as { status?: unknown; detail?: unknown };
    } catch {
      body = {};
    }
    const detail = typeof body.detail === "string" && body.detail ? body.detail : text.slice(0, 300);
    if (!response.ok) {
      return {
        ok: false,
        status: body.status === "skipped" ? "skipped" : "failed",
        detail: detail || `The bridge answered HTTP ${response.status}.`,
      };
    }
    return { ok: true, status: "enrolled", detail: detail || `Enrolled in ${input.courseKey}.` };
  } catch (error) {
    return {
      ok: false,
      status: "failed",
      detail: `The bridge is unreachable (${error instanceof Error ? error.message : String(error)}).`,
    };
  }
}

export interface EnrollmentBackfill {
  /** Registrations the LMS was asked about on this pass. */
  asked: number;
  enrolled: number;
  skipped: number;
  failed: number;
  /**
   * The learners the LMS does not know, with its own words. An address here has
   * no account in the courseware, and no amount of retrying creates one: the
   * registrar has to admit them in the LMS first.
   */
  withoutAccount: { enrollmentId: string; courseCode: string; address: string; detail: string }[];
}

/**
 * Hand the registrations that predate the sync to the LMS.
 *
 * Registrations recorded before the console wrote enrollments through are the
 * only ones this touches: a seat the LMS already confirmed is not asked about
 * again, so running it twice costs nothing. Every outcome is kept on the
 * enrollment, and the learners the LMS refuses are reported by address rather
 * than silently retried forever.
 */
export async function backfillEnrollments(
  config: InstitutionConfig,
  registry: import("./registry.ts").Registry,
  fetcher: typeof fetch = fetch,
): Promise<EnrollmentBackfill> {
  const summary: EnrollmentBackfill = {
    asked: 0,
    enrolled: 0,
    skipped: 0,
    failed: 0,
    withoutAccount: [],
  };

  for (const enrollment of registry.enrollments()) {
    // Courses already completed are left alone: completing a seat says the
    // courseware was used, and asking the LMS about it again would only
    // produce a second enrollment.
    if (enrollment.status !== "registered") continue;
    if (enrollment.lms?.status === "enrolled") continue;

    const course = registry.courses().byCode(enrollment.courseCode);
    const student = registry.student(enrollment.studentId);
    if (!course || !student) {
      summary.skipped += 1;
      continue;
    }

    summary.asked += 1;
    const synced = await syncEnrollment(
      config,
      { learnerId: student.id, courseKey: course.key, email: student.schoolEmail },
      fetcher,
    );
    registry.noteEnrollmentLms(enrollment.id, {
      status: synced.status,
      detail: synced.detail,
      at: new Date().toISOString(),
    });

    if (synced.status === "enrolled") summary.enrolled += 1;
    else if (synced.status === "skipped") summary.skipped += 1;
    else {
      summary.failed += 1;
      summary.withoutAccount.push({
        enrollmentId: enrollment.id,
        courseCode: enrollment.courseCode,
        address: student.schoolEmail,
        detail: synced.detail,
      });
    }
  }

  return summary;
}

export async function fetchLmsCatalog(
  config: InstitutionConfig,
  fetcher: typeof fetch = fetch,
): Promise<LmsCatalogResult> {
  if (!config.lmsBaseUrl) {
    return {
      ok: false,
      courses: [],
      error: "LMS_BASE_URL is not set, so the LMS catalog cannot be read.",
    };
  }
  try {
    const response = await fetcher(
      `${config.lmsBaseUrl.replace(/\/+$/, "")}/api/courses/v1/courses/?page_size=${PAGE_SIZE}`,
      { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) },
    );
    if (!response.ok) {
      return {
        ok: false,
        courses: [],
        error: `The LMS catalog answered HTTP ${response.status}.`,
      };
    }
    const courses = rows(await response.json());
    return {
      ok: true,
      courses,
      error: courses.length === 0 ? "The LMS answered, but served no courses." : null,
    };
  } catch (error) {
    return {
      ok: false,
      courses: [],
      error: `The LMS catalog is unreachable (${error instanceof Error ? error.message : String(error)}).`,
    };
  }
}
