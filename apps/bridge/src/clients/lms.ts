/**
 * Open edX, as the bridge uses it.
 *
 * Two writes matter, and they have different requirements — a fact the LMS's
 * REST surface forces, not a design choice:
 *
 * - **Completion** (`POST /api/completion/v1/completion-batch`) addresses the
 *   learner by *username*. Documented body:
 *   `{ username, course_key, blocks: { "<block key>": 1.0 } }`.
 * - **Grade override** (`POST /api/grades/v1/gradebook/{course}/bulk-update`)
 *   addresses the learner by *numeric user id*, and Open edX does not expose
 *   that id over REST. So the bridge needs a mapping, and refuses to guess: a
 *   grade written to the wrong user is worse than an unwritten one.
 *
 * When no id is known the grade step reports `not_configured` with the reason,
 * and the completion still lands. That is deliberate: the learner's progress is
 * never lost because one optional step is missing.
 *
 * The bearer the LMS wants is an OAuth2 access token, and the tokens it issues
 * expire. A bridge holding one until the process restarts would stop writing
 * progress silently, so when no static `LMS_API_TOKEN` is set the bridge mints
 * its own from `LMS_CLIENT_ID`/`LMS_CLIENT_SECRET` and caches it until shortly
 * before it expires.
 */

import { call, type Fetcher, type UpstreamResult } from "../http.ts";
import type { StepResult } from "../contracts.ts";

export interface LmsOptions {
  baseUrl: string;
  token: string;
  /** Client credentials for minting an access token when no static one is set. */
  clientId?: string;
  clientSecret?: string;
  gradeUsageId: string;
  fetcher?: Fetcher;
  timeoutMs?: number;
  /** AthenIQ learner id → Open edX numeric user id. */
  userMap?: Record<string, number>;
  /** Username → numeric user id, captured once at enrollment sync. */
  usernameMap?: Record<string, number>;
}

export function lmsConfigured(options: LmsOptions): boolean {
  return Boolean(
    options.baseUrl && (options.token || (options.clientId && options.clientSecret)),
  );
}

const minted = new Map<string, { token: string; expiresAt: number }>();

/**
 * The bearer the LMS accepts: the configured token, or one minted from the
 * client credentials and reused until it is nearly expired.
 */
export async function accessToken(options: LmsOptions): Promise<string | null> {
  if (options.token) return options.token;
  if (!options.baseUrl || !options.clientId || !options.clientSecret) return null;

  const key = `${options.baseUrl}|${options.clientId}`;
  const cached = minted.get(key);
  if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.token;

  try {
    const response = await (options.fetcher ?? fetch)(`${options.baseUrl}/oauth2/access_token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: options.clientId,
        client_secret: options.clientSecret,
      }).toString(),
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) return null;
    minted.set(key, {
      token: body.access_token,
      expiresAt: Date.now() + (body.expires_in ?? 3_600) * 1_000,
    });
    return body.access_token;
  } catch {
    return null;
  }
}

/**
 * The block a completion is written to. A configured graded block wins; without
 * one, the course block itself is the honest target — it exists in every
 * course, including a course created without any courseware.
 */
export function completionBlockKey(options: LmsOptions, courseKey?: string): string {
  if (options.gradeUsageId) return options.gradeUsageId;
  const match = /^course-v1:([^+]+)\+([^+]+)\+(.+)$/.exec(courseKey ?? "");
  if (!match) return "";
  return `block-v1:${match[1]}+${match[2]}+${match[3]}+type@course+block@course`;
}

/**
 * Enroll a learner in a course.
 *
 * The LMS resolves `user` as a username or an email, so the caller supplies
 * whichever the Institute holds. `audit` is the default mode when the course
 * offers one: an enrollment made by the bridge must not claim a paid track the
 * learner never chose.
 */
export async function enrollInCourse(
  options: LmsOptions,
  input: { courseKey: string; username?: string; email?: string },
): Promise<UpstreamResult> {
  const user = input.username || input.email;
  if (!user) {
    return { ok: false, status: 0, body: null, text: "", error: "No LMS username or email for this learner." };
  }
  const token = await accessToken(options);
  if (!token) {
    return { ok: false, status: 0, body: null, text: "", error: "No LMS access token." };
  }
  return call({
    baseUrl: options.baseUrl,
    path: "/api/enrollment/v1/enrollment",
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: {
      course_details: { course_id: input.courseKey },
      user,
      enrollment_attributes: [],
    },
    fetcher: options.fetcher,
    timeoutMs: options.timeoutMs,
  });
}

/**
 * Mark the AI-classroom block complete in the LMS.
 *
 * `blocks` maps a block key to its completion value (1.0 = complete). The
 * bridge writes the whole course's grade alongside it so the LMS's own
 * progress and gradebook agree with what the classroom observed.
 */
export async function writeCompletion(
  options: LmsOptions,
  input: { courseKey: string; username: string; blockKey?: string; score?: number; maxScore?: number },
): Promise<UpstreamResult> {
  const blockKey = input.blockKey || completionBlockKey(options, input.courseKey);
  if (!blockKey) {
    return {
      ok: false,
      status: 0,
      body: null,
      text: "",
      error: "No block key for this course and no LMS_GRADE_USAGE_ID configured.",
    };
  }
  const token = await accessToken(options);
  if (!token) {
    return { ok: false, status: 0, body: null, text: "", error: "No LMS access token." };
  }
  const blocks: Record<string, number> = { [blockKey]: 1.0 };
  const body: Record<string, unknown> = {
    username: input.username,
    course_key: input.courseKey,
    blocks,
  };
  if (input.score !== undefined && input.maxScore !== undefined && input.maxScore > 0) {
    body.earned = input.score;
    body.possible = input.maxScore;
  }
  return call({
    baseUrl: options.baseUrl,
    path: "/api/completion/v1/completion-batch",
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body,
    fetcher: options.fetcher,
    timeoutMs: options.timeoutMs,
  });
}

/** Resolve the numeric id a gradebook override needs, from the maps the host supplied. */
export function resolveUserId(
  options: LmsOptions,
  learnerId: string,
  username: string | undefined,
): number | null {
  const byLearner = options.userMap?.[learnerId];
  if (typeof byLearner === "number" && Number.isFinite(byLearner)) return byLearner;
  if (username) {
    const byName = options.usernameMap?.[username];
    if (typeof byName === "number" && Number.isFinite(byName)) return byName;
  }
  return null;
}

/**
 * Write the classroom's score as a subsection grade override.
 *
 * `earned_*`/`possible_*` are raw points for the subsection; the LMS recomputes
 * the course grade from the course policy, so the bridge never fabricates a
 * percentage where the policy should decide.
 */
export async function writeGrade(
  options: LmsOptions,
  input: {
    courseKey: string;
    userId: number;
    usageId?: string;
    score: number;
    maxScore: number;
    comment: string;
  },
): Promise<UpstreamResult> {
  const usageId = input.usageId || options.gradeUsageId;
  const token = await accessToken(options);
  if (!token) {
    return { ok: false, status: 0, body: null, text: "", error: "No LMS access token." };
  }
  return call({
    baseUrl: options.baseUrl,
    path: `/api/grades/v1/gradebook/${encodeURIComponent(input.courseKey)}/bulk-update`,
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: [
      {
        user_id: input.userId,
        usage_id: usageId,
        grade: {
          earned_all_override: input.score,
          possible_all_override: input.maxScore,
          earned_graded_override: input.score,
          possible_graded_override: input.maxScore,
          comment: input.comment,
        },
      },
    ],
    fetcher: options.fetcher,
    timeoutMs: options.timeoutMs,
  });
}

export interface LmsWriteInput {
  courseKey: string;
  learnerId: string;
  username?: string;
  score?: number;
  maxScore?: number;
  comment: string;
}

function notConfiguredStep(step: StepResult["step"], detail: string): StepResult {
  return { step, status: "not_configured", detail };
}

/**
 * Mark the AI-classroom block complete in the LMS.
 *
 * Separate from the grade on purpose: the two are distinct calls, so a retry
 * after a missing token can re-run one without writing the other twice.
 */
export async function lmsCompletionStep(
  options: LmsOptions,
  input: LmsWriteInput,
): Promise<StepResult> {
  if (!lmsConfigured(options)) {
    return notConfiguredStep(
      "lms-completion",
      options.baseUrl
        ? "No LMS credential is configured (LMS_API_TOKEN, or LMS_CLIENT_ID and LMS_CLIENT_SECRET)."
        : "LMS_BASE_URL is not configured.",
    );
  }
  if (!input.username) {
    return {
      step: "lms-completion",
      status: "skipped",
      detail: "No LMS username for this learner; completion was not written.",
    };
  }

  const completion = await writeCompletion(options, {
    courseKey: input.courseKey,
    username: input.username,
    score: input.score,
    maxScore: input.maxScore,
  });

  return {
    step: "lms-completion",
    status: completion.ok ? "ok" : "failed",
    detail: completion.ok
      ? `Completion written for ${input.username} in ${input.courseKey}.`
      : `LMS refused the completion: ${completion.error ?? `HTTP ${completion.status}`} ${completion.text}`.trim(),
    http: completion.status,
  };
}

/** Write the classroom's score as a subsection grade override, when it is possible. */
export async function lmsGradeStep(options: LmsOptions, input: LmsWriteInput): Promise<StepResult> {
  if (!lmsConfigured(options)) {
    return notConfiguredStep(
      "lms-grade",
      options.baseUrl ? "LMS_API_TOKEN is not configured." : "LMS_BASE_URL is not configured.",
    );
  }
  if (!options.gradeUsageId) {
    return notConfiguredStep(
      "lms-grade",
      "LMS_GRADE_USAGE_ID is not set, so there is no graded block to score.",
    );
  }
  if (input.score === undefined || input.maxScore === undefined || input.maxScore <= 0) {
    return {
      step: "lms-grade",
      status: "skipped",
      detail: "The classroom reported no score, so no grade override was written.",
    };
  }
  if (!input.username) {
    return { step: "lms-grade", status: "skipped", detail: "No LMS username for this learner." };
  }

  const userId = resolveUserId(options, input.learnerId, input.username);
  if (userId === null) {
    return notConfiguredStep(
      "lms-grade",
      "Open edX does not expose numeric user ids over REST; add this learner to LMS_USER_MAP_PATH to enable grade overrides.",
    );
  }

  const grade = await writeGrade(options, {
    courseKey: input.courseKey,
    userId,
    usageId: options.gradeUsageId,
    score: input.score,
    maxScore: input.maxScore,
    comment: input.comment,
  });

  return {
    step: "lms-grade",
    status: grade.ok ? "ok" : "failed",
    detail: grade.ok
      ? `Grade override ${input.score}/${input.maxScore} written for user ${userId}.`
      : `LMS refused the grade: ${grade.error ?? `HTTP ${grade.status}`} ${grade.text}`.trim(),
    http: grade.status,
  };
}

/** Both LMS writes, in order. */
export async function recordCompletion(
  options: LmsOptions,
  input: LmsWriteInput,
): Promise<StepResult[]> {
  return [await lmsCompletionStep(options, input), await lmsGradeStep(options, input)];
}

export async function probeLms(options: LmsOptions): Promise<{ status: "ok" | "failed" | "not_configured"; detail: string }> {
  if (!options.baseUrl) return { status: "not_configured", detail: "LMS_BASE_URL is not set." };
  const result = await call({
    baseUrl: options.baseUrl,
    path: "/api/courses/v1/courses/?page_size=1",
    fetcher: options.fetcher,
    timeoutMs: options.timeoutMs,
  });
  if (result.status === 0) return { status: "failed", detail: result.error ?? "unreachable" };
  if (result.status >= 500) return { status: "failed", detail: `LMS answered HTTP ${result.status}.` };
  return { status: "ok", detail: `LMS reachable (HTTP ${result.status}).` };
}
