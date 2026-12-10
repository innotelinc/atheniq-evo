/**
 * The institution's machine API, for staff tools rather than browsers.
 *
 * The registrar's HTML forms and this API call the same Registry and Catalog, so
 * an admission decided here is byte-for-byte the admission decided in the
 * console. What this adds is a shape a service can hold: JSON in, JSON out, one
 * bearer token (`ATHENIQ_ADMIN_TOKEN`) that is set on the institution service and
 * on `atheniq-mcp`, never in a browser.
 *
 * It is deliberately not a second authority. Courses still validate, seats are
 * still checked, and admission still mints exactly one account.
 */

import { type CatalogCourse, type CourseInput } from "./catalog.ts";
import { backfillClassrooms, generateInBackground } from "./classroom.ts";
import type { InstitutionConfig } from "./config.ts";
import { backfillEnrollments, fetchLmsCatalog } from "./sync.ts";
import type { Registry } from "./registry.ts";
import type { Application, Enrollment, Student } from "./store.ts";
import type { Site, SiteSettings } from "./site.ts";
import { SITE_LIMITS } from "./site.ts";

export interface AdminReply {
  status: number;
  body: unknown;
}

export interface AdminDeps {
  config: InstitutionConfig;
  registry: Registry;
  site: Site | null;
  fetcher: typeof fetch;
}

function json(status: number, body: unknown): AdminReply {
  return { status, body };
}

function fail(status: number, error: string): AdminReply {
  return json(status, { ok: false, error });
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function str(value: unknown, max = 4_000): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
}

function num(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** A student, minus the credential material a staff tool never needs. */
function studentView(student: Student, registry: Registry) {
  const enrollments = registry.enrollmentsFor(student.id);
  return {
    id: student.id,
    number: student.number,
    firstName: student.firstName,
    lastName: student.lastName,
    personalEmail: student.personalEmail,
    schoolEmail: student.schoolEmail,
    programSlug: student.programSlug,
    termId: student.termId,
    status: student.status,
    createdAt: student.createdAt,
    mustChangePassword: student.mustChangePassword,
    mailbox: student.mailbox,
    creditsEarned: registry.creditsEarned(student.id),
    enrollments,
  };
}

function applicationView(application: Application) {
  return { ...application };
}

function enrollmentView(enrollment: Enrollment) {
  return { ...enrollment };
}

function courseView(course: CatalogCourse) {
  return { ...course };
}

/** The patch a course edit starts from: the stored course, then the change. */
function inputFrom(course: CatalogCourse, patch: Record<string, unknown>, code = course.code): CourseInput {
  const choose = <T>(key: keyof CourseInput, fallback: T): T => {
    const value = patch[key as string];
    return (value === undefined ? fallback : value) as T;
  };
  return {
    code,
    title: choose<string>("title", course.title),
    termId: choose<string>("termId", course.termId),
    credits: num(patch.credits) ?? course.credits,
    instructor: choose<string>("instructor", course.instructor),
    format: choose<string>("format", course.format),
    seats: num(patch.seats) ?? course.seats,
    weeks: num(patch.weeks) ?? course.weeks,
    summary: choose<string>("summary", course.summary),
    description: choose<string>("description", course.description),
    outcomes: choose<string[]>("outcomes", course.outcomes),
    audience: choose<string>("audience", course.audience),
    prerequisites: choose<string[]>("prerequisites", course.prerequisites),
    modules: choose("modules", course.modules),
    grading: choose("grading", course.grading),
    programs: choose<string[]>("programs", course.programs),
    status: choose<CatalogCourse["status"]>("status", course.status),
  };
}

function snapshot(deps: AdminDeps) {
  const { config, registry } = deps;
  const catalog = registry.courses();
  const settings = deps.site?.get() ?? null;
  return {
    ok: true,
    at: new Date().toISOString(),
    institution: {
      name: "AthenIQ Institute",
      publicOrigin: config.publicOrigin,
      registrarOrigin: config.registrarOrigin,
      coursesOrigin: config.lmsBaseUrl || null,
      mailDomain: config.mailDomain,
      consoleUrl: config.consoleUrl || null,
    },
    summary: registry.summary(),
    catalog: catalog.summary(),
    sync: catalog.syncState(),
    site: settings,
    courses: catalog.all().map(courseView),
    applications: registry.applications().map(applicationView),
    students: registry.students().map((student) => studentView(student, registry)),
    enrollments: registry.enrollments().map(enrollmentView),
    capabilities: {
      site: Object.keys(SITE_LIMITS),
      courseStatus: ["draft", "published", "archived"],
    },
  };
}

/**
 * One call, one answer. `path` is already normalized (no trailing slash) and
 * carries the `/api/admin` prefix.
 */
export async function adminCall(
  method: string,
  path: string,
  query: URLSearchParams,
  body: unknown,
  deps: AdminDeps,
): Promise<AdminReply> {
  const { registry } = deps;
  const catalog = registry.courses();
  const data = record(body);

  if (method === "GET" && path === "/api/admin/snapshot") return json(200, snapshot(deps));

  if (method === "GET" && path === "/api/admin/site") {
    return json(200, { ok: true, site: deps.site?.get() ?? null, limits: SITE_LIMITS });
  }
  if (method === "POST" && path === "/api/admin/site") {
    if (!deps.site) return fail(503, "The site settings store is not available on this process.");
    const actor = str(data.actor, 200) ?? "staff";
    const settings: SiteSettings = deps.site.update(data, actor);
    return json(200, { ok: true, site: settings });
  }

  if (method === "GET" && path === "/api/admin/courses") {
    const status = query.get("status");
    const term = query.get("term");
    const rows = catalog
      .all()
      .filter((course) => (status ? course.status === status : true))
      .filter((course) => (term ? course.termId === term : true));
    return json(200, { ok: true, courses: rows.map(courseView), sync: catalog.syncState() });
  }
  if (method === "POST" && path === "/api/admin/courses") {
    const result = catalog.create(
      inputFrom({ ...(BLANK_COURSE as CatalogCourse) }, data, str(data.code, 20) ?? ""),
    );
    if (!result.ok) return json(422, { ok: false, error: result.error, fields: result.fields ?? {} });
    // Same as the form: the machine API writes the record, and the content follows.
    generateInBackground(deps.config, catalog, result.value, deps.fetcher);
    return json(201, { ok: true, course: courseView(result.value) });
  }
  if (method === "POST" && path === "/api/admin/courses/sync") {
    const result = await fetchLmsCatalog(deps.config, deps.fetcher);
    if (!result.ok) {
      catalog.recordSyncError(result.error ?? "The LMS sync failed.");
      return fail(502, result.error ?? "The LMS sync failed.");
    }
    const known = new Set(catalog.all().map((course) => course.code));
    catalog.recordSync(
      {
        at: new Date().toISOString(),
        keys: result.courses.map((course) => course.key),
        codes: result.courses.map((course) => course.code),
        external: result.courses.filter((course) => !known.has(course.code)),
      },
      null,
    );
    return json(200, { ok: true, sync: catalog.syncState(), courses: result.courses.length });
  }
  if (method === "POST" && path === "/api/admin/courses/decisions") {
    // A patch, not a replacement: a caller may explain one direction only.
    const pending = Array.isArray(data.pending)
      ? data.pending.filter((value): value is string => typeof value === "string")
      : undefined;
    const external = Array.isArray(data.external)
      ? data.external.filter((value): value is string => typeof value === "string")
      : undefined;
    if (pending === undefined && external === undefined) {
      return fail(400, "Send pending codes, external codes, or both.");
    }
    const decision = catalog.decide({ pending, external, by: str(data.by, 120) ?? "staff" });
    return json(200, { ok: true, decision, sync: catalog.syncState() });
  }

  if (method === "POST" && path === "/api/admin/enrollments/backfill") {
    const result = await backfillEnrollments(deps.config, deps.registry, deps.fetcher);
    return json(200, { ok: true, ...result });
  }

  if (method === "POST" && path === "/api/admin/classrooms/backfill") {
    const codes = Array.isArray(data.codes)
      ? data.codes.filter((value): value is string => typeof value === "string")
      : undefined;
    const limit = num(data.limit);
    const result = await backfillClassrooms(
      deps.config,
      catalog,
      { ...(codes && codes.length > 0 ? { codes } : {}), ...(limit ? { limit } : {}) },
      deps.fetcher,
    );
    return json(200, { ok: true, ...result });
  }

  const courseMatch = /^\/api\/admin\/courses\/([^/]+)(\/[a-z]+)?$/.exec(path);
  if (courseMatch) {
    const code = decodeURIComponent(courseMatch[1] ?? "");
    const action = courseMatch[2] ?? "";
    const existing = catalog.byCode(code);
    if (!existing) return fail(404, `No course ${code}.`);

    if (method === "GET" && !action) return json(200, { ok: true, course: courseView(existing) });

    if (method === "POST" && !action) {
      const result = catalog.update(existing.code, inputFrom(existing, data));
      if (!result.ok) return json(422, { ok: false, error: result.error, fields: result.fields ?? {} });
      generateInBackground(deps.config, catalog, result.value, deps.fetcher);
      return json(200, { ok: true, course: courseView(result.value) });
    }
    if (method === "POST" && action === "/status") {
      const status = str(data.status, 20);
      if (status !== "draft" && status !== "published" && status !== "archived") {
        return fail(400, "status must be draft, published or archived.");
      }
      const result = catalog.setStatus(existing.code, status);
      if (!result.ok) return fail(422, result.error);
      return json(200, { ok: true, course: courseView(result.value) });
    }
    if (method === "POST" && action === "/delete") {
      const result = catalog.remove(existing.code);
      if (!result.ok) return fail(422, result.error);
      return json(200, { ok: true, course: courseView(result.value) });
    }
    return fail(405, "That course action is not supported.");
  }

  if (method === "GET" && path === "/api/admin/applications") {
    const status = query.get("status");
    const rows = registry
      .applications()
      .filter((application) => (status ? application.status === status : true));
    return json(200, { ok: true, applications: rows.map(applicationView) });
  }

  const decisionMatch = /^\/api\/admin\/applications\/([^/]+)\/decision$/.exec(path);
  if (method === "POST" && decisionMatch) {
    const id = decodeURIComponent(decisionMatch[1] ?? "");
    const decision = str(data.decision, 10);
    if (decision !== "admit" && decision !== "deny") return fail(400, "decision must be admit or deny.");
    const result = registry.decide(id, decision, str(data.note, 500) ?? "");
    if (!result.ok) return fail(422, result.error);
    return json(200, {
      ok: true,
      application: result.value.application,
      // Returned exactly once, to the staff tool that admitted the applicant.
      student: result.value.student ? studentView(result.value.student, registry) : undefined,
      tempPassword: result.value.tempPassword,
    });
  }

  if (method === "GET" && path === "/api/admin/students") {
    const status = query.get("status");
    const rows = registry.students().filter((student) => (status ? student.status === status : true));
    return json(200, { ok: true, students: rows.map((student) => studentView(student, registry)) });
  }

  const studentMatch = /^\/api\/admin\/students\/([^/]+)\/(register|reset)$/.exec(path);
  if (method === "POST" && studentMatch) {
    const id = decodeURIComponent(studentMatch[1] ?? "");
    const action = studentMatch[2];
    if (action === "register") {
      const courseCode = str(data.courseCode, 20);
      if (!courseCode) return fail(400, "courseCode is required.");
      const result = registry.register(id, courseCode);
      if (!result.ok) return fail(422, result.error);
      return json(200, { ok: true, enrollment: enrollmentView(result.value) });
    }
    const result = registry.resetAccess(id);
    if (!result.ok) return fail(422, result.error);
    return json(200, { ok: true, tempPassword: result.value.tempPassword });
  }

  const completeMatch = /^\/api\/admin\/enrollments\/([^/]+)\/complete$/.exec(path);
  if (method === "POST" && completeMatch) {
    const id = decodeURIComponent(completeMatch[1] ?? "");
    const result = registry.completeEnrollment(id, str(data.grade, 16) ?? "");
    if (!result.ok) return fail(422, result.error);
    return json(200, { ok: true, enrollment: enrollmentView(result.value) });
  }

  return fail(404, `No admin route for ${method} ${path}.`);
}

/** A blank course so `inputFrom` has a typed starting point for create. */
const BLANK_COURSE: Partial<CatalogCourse> = {
  code: "",
  title: "",
  termId: "",
  credits: 0,
  instructor: "",
  format: "",
  seats: 0,
  weeks: 0,
  summary: "",
  status: "draft",
};
