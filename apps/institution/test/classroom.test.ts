/**
 * The content follows the catalog.
 *
 * A course create or edit is the generation requirement: the classroom is
 * started from what the registrar just saved, recorded on the course, and not
 * started again when nothing that shapes it changed. These run against the
 * catalog and the generator with a fake OpenMAIC, so no job is ever written.
 */

import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { Catalog } from "../src/catalog.ts";
import { Registry } from "../src/registry.ts";
import { createInstitutionServer } from "../src/server.ts";
import { Store } from "../src/store.ts";
import {
  backfillClassrooms,
  canGenerate,
  classroomRequirement,
  generateClassroomContent,
  requirementDigest,
} from "../src/classroom.ts";
import { loadConfig } from "../src/config.ts";
import { backfillEnrollments } from "../src/sync.ts";

function config(openmaicGenerateUrl = "http://openmaic.test:3000") {
  return loadConfig({
    NODE_ENV: "test",
    SESSION_SECRET: "s".repeat(48),
    REGISTRAR_EMAIL: "registrar@atheniq.institute",
    REGISTRAR_PASSWORD: "atheniq-registrar",
    INSTITUTION_SEED_DEMO: "false",
    OPENMAIC_PUBLIC_URL: "https://class.atheniq.courses",
    OPENMAIC_GENERATE_URL: openmaicGenerateUrl,
  });
}

/** A fetch that answers like OpenMAIC and remembers what it was asked. */
function fakeOpenmaic(body: unknown = { success: true, data: { id: "job_7", stageId: "stage_7" } }) {
  const calls: { url: string; requirement: string }[] = [];
  const fetcher = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const payload = JSON.parse(String(init?.body ?? "{}")) as { requirement?: string };
    calls.push({ url, requirement: payload.requirement ?? "" });
    return new Response(JSON.stringify(body), { status: 202, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, fetcher };
}

test("the requirement is the course's own summary and outcomes", () => {
  const catalog = Catalog.inMemory();
  const course = catalog.byCode("AI101");
  assert.ok(course);
  const requirement = classroomRequirement(course);
  assert.match(requirement, /AI101/);
  assert.match(requirement, new RegExp(course.summary.slice(0, 30)));
  assert.equal(requirementDigest(course).length, 16);
});

test("an edit starts generation at OpenMAIC and records the classroom on the course", async () => {
  const catalog = Catalog.inMemory();
  const course = catalog.byCode("AI101");
  assert.ok(course);
  const openmaic = fakeOpenmaic();

  const result = await generateClassroomContent(config(), catalog, course, openmaic.fetcher);
  assert.equal(result.started, true);
  assert.equal(openmaic.calls.length, 1);
  assert.match(openmaic.calls[0]?.url ?? "", /\/api\/generate-classroom$/);

  const saved = catalog.byCode("AI101");
  assert.equal(saved?.classroom?.jobId, "job_7");
  assert.equal(saved?.classroom?.stageId, "stage_7");
  assert.equal(saved?.classroom?.requirement, requirementDigest(course));
});

test("a save that changes nothing that shapes the classroom reuses the room", async () => {
  const catalog = Catalog.inMemory();
  const course = catalog.byCode("AI101");
  assert.ok(course);
  const openmaic = fakeOpenmaic();
  await generateClassroomContent(config(), catalog, course, openmaic.fetcher);

  const again = catalog.byCode("AI101");
  assert.ok(again);
  const second = await generateClassroomContent(config(), catalog, again, openmaic.fetcher);
  assert.equal(second.started, false);
  assert.equal(openmaic.calls.length, 1);

  const edited = catalog.update("AI101", {
    code: again.code,
    title: again.title,
    termId: again.termId,
    credits: again.credits,
    instructor: again.instructor,
    format: again.format,
    seats: again.seats,
    weeks: again.weeks,
    summary: `${again.summary} It now also covers evaluation in practice, with a written capstone review.`,
    description: again.description,
    outcomes: again.outcomes,
    audience: again.audience,
    prerequisites: again.prerequisites,
    modules: again.modules,
    grading: again.grading,
    programs: again.programs,
    status: again.status,
  });
  assert.equal(edited.ok, true);
  if (!edited.ok) return;
  const third = await generateClassroomContent(config(), catalog, edited.value, openmaic.fetcher);
  assert.equal(third.started, true);
  assert.equal(openmaic.calls.length, 2);
});

test("a refusal is reported and the course keeps the classroom it had", async () => {
  const catalog = Catalog.inMemory();
  const course = catalog.byCode("AI101");
  assert.ok(course);
  const openmaic = fakeOpenmaic({ success: false, error: "no model" });
  const refusing = (async () =>
    new Response(JSON.stringify({ success: false, error: "no model" }), {
      status: 502,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

  const result = await generateClassroomContent(config(), catalog, course, refusing);
  assert.equal(result.started, false);
  assert.match(result.note, /502/);
  assert.equal(catalog.byCode("AI101")?.classroom, undefined);
  assert.equal(openmaic.calls.length, 0);
});

test("a backfill gives every course without a room one, and a second run skips them", async () => {
  const catalog = Catalog.inMemory();
  const openmaic = fakeOpenmaic();

  const first = await backfillClassrooms(config(), catalog, {}, openmaic.fetcher);
  assert.equal(first.started, first.results.length);
  assert.ok(first.started >= 2);
  assert.equal(first.results.filter((entry) => entry.started).length, openmaic.calls.length);
  assert.ok(catalog.all().every((course) => course.classroom?.classroomId));

  const second = await backfillClassrooms(config(), catalog, {}, openmaic.fetcher);
  assert.equal(second.started, 0);
  assert.equal(second.skipped, first.results.length);
  assert.equal(openmaic.calls.length, first.started, "nothing was generated twice");
});

test("a backfill can be limited to named courses", async () => {
  const catalog = Catalog.inMemory();
  const openmaic = fakeOpenmaic();
  const result = await backfillClassrooms(config(), catalog, { codes: ["ai101"] }, openmaic.fetcher);
  assert.deepEqual(result.results.map((entry) => entry.code), ["AI101"]);
  assert.equal(result.started, 1);
  assert.equal(catalog.byCode("AI102")?.classroom, undefined);
});

/** A request on the registrar surface, where the console's own forms post. */
function call(
  port: number,
  method: "GET" | "POST",
  path: string,
  options: { cookie?: string; body?: string } = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = options.body ?? "";
    const headers: Record<string, string> = { host: "registrar.localhost" };
    if (options.cookie) headers.cookie = options.cookie;
    if (method === "POST") {
      headers["content-type"] = "application/x-www-form-urlencoded";
      headers["content-length"] = String(Buffer.byteLength(payload));
    }
    const request = httpRequest({ hostname: "127.0.0.1", port, method, path, headers }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        body += chunk;
      });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    request.on("error", reject);
    request.end(payload);
  });
}

function registrarConfig() {
  return loadConfig({
    NODE_ENV: "test",
    SESSION_SECRET: "s".repeat(48),
    REGISTRAR_EMAIL: "registrar@atheniq.institute",
    REGISTRAR_PASSWORD: "atheniq-registrar",
    INSTITUTION_SEED_DEMO: "false",
    INSTITUTION_ORIGIN: "http://localhost:8080",
    REGISTRAR_ORIGIN: "http://registrar.localhost:8080",
    OPENMAIC_PUBLIC_URL: "https://class.atheniq.courses",
    OPENMAIC_GENERATE_URL: "http://openmaic.test:3000",
  });
}

/**
 * The console's own path to a backfill: the courses page offers it while any
 * course is without a room, and pressing it gives every one of them a room.
 */
test("the courses page offers a backfill and pressing it fills the gaps", async () => {
  const settings = registrarConfig();
  const registry = new Registry(Store.inMemory(), settings);
  const openmaic = fakeOpenmaic();
  const server = createInstitutionServer({
    config: settings,
    registry,
    mailer: null,
    fetcher: openmaic.fetcher,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const signed = await call(port, "POST", "/signin", {
      body: new URLSearchParams({
        email: "registrar@atheniq.institute",
        password: "atheniq-registrar",
      }).toString(),
    });
    assert.equal(signed.status, 303);
    const setCookie = signed.headers["set-cookie"];
    const cookie = String(Array.isArray(setCookie) ? setCookie[0] : setCookie).split(";")[0] ?? "";
    assert.ok(cookie, "sign-in must set the staff cookie");

    const before = await call(port, "GET", "/courses", { cookie });
    assert.equal(before.status, 200);
    const missing = registry.courses().all().filter((course) => !course.classroom?.classroomId).length;
    assert.ok(missing > 0, "the fixture starts without classrooms");
    assert.match(before.body, new RegExp(`Generate ${missing} classrooms?`));

    const pressed = await call(port, "POST", "/courses/classrooms", { cookie });
    assert.equal(pressed.status, 303);
    assert.match(String(pressed.headers.location ?? ""), /notice=/);
    assert.equal(openmaic.calls.length, missing, "each course without a room was started once");
    assert.ok(registry.courses().all().every((course) => course.classroom?.classroomId));

    const after = await call(port, "GET", "/courses", { cookie });
    assert.doesNotMatch(after.body, /Generate \d+ classrooms?/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/** A console that can reach a bridge, for the paths that ask it for more. */
function bridgedConfig() {
  return loadConfig({
    NODE_ENV: "test",
    SESSION_SECRET: "s".repeat(48),
    REGISTRAR_EMAIL: "registrar@atheniq.institute",
    REGISTRAR_PASSWORD: "atheniq-registrar",
    INSTITUTION_SEED_DEMO: "false",
    PUBLIC_ORIGIN: "http://localhost:8080",
    REGISTRAR_ORIGIN: "http://registrar.localhost:8080",
    OPENMAIC_PUBLIC_URL: "https://class.atheniq.courses",
    ATHENIQ_BRIDGE_URL: "http://bridge.test",
    ATHENIQ_BRIDGE_SERVICE_TOKEN: "b".repeat(32),
  });
}

/**
 * A classroom is a job before it is a stage. Opening the page asks the bridge
 * again, and once the room is named the iframe deep-links into it.
 */
test("the classroom page follows the stage the bridge names later", async () => {
  const settings = bridgedConfig();
  const registry = new Registry(Store.inMemory(), settings);
  const catalog = registry.courses();
  const course = catalog.byCode("AI101");
  assert.ok(course);
  catalog.setClassroom("AI101", {
    classroomId: "cls_late",
    stageId: null,
    jobId: "job_late",
    createdAt: new Date().toISOString(),
  });

  const asked: string[] = [];
  const fetcher = (async (input: unknown) => {
    const url = String(input);
    asked.push(url);
    return new Response(
      JSON.stringify({ id: "cls_late", stageId: "stage_late" }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  const server = createInstitutionServer({ config: settings, registry, mailer: null, fetcher });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const signed = await call(port, "POST", "/signin", {
      body: new URLSearchParams({ email: "registrar@atheniq.institute", password: "atheniq-registrar" }).toString(),
    });
    const setCookie = signed.headers["set-cookie"];
    const cookie = String(Array.isArray(setCookie) ? setCookie[0] : setCookie).split(";")[0] ?? "";

    const page = await call(port, "GET", "/courses/AI101/classroom", { cookie });
    assert.equal(page.status, 200);
    assert.match(page.body, /https:\/\/class\.atheniq\.courses\/classroom\/stage_late/);
    assert.deepEqual(asked, ["http://bridge.test/v1/classrooms/cls_late"]);
    assert.equal(catalog.byCode("AI101")?.classroom?.stageId, "stage_late", "the stage is kept on the course");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/**
 * A seat is the registrar's decision; the courseware is the LMS's. Registering
 * hands the enrollment to the bridge once and keeps the answer, and a bridge
 * that cannot deliver does not undo the seat.
 */
test("registering hands the enrollment to the LMS and keeps the answer", async () => {
  const settings = bridgedConfig();
  const registry = new Registry(Store.inMemory(), settings);
  const created = registry.createApplication({
    firstName: "Ada",
    lastName: "Lovelace",
    email: "ada@example.com",
    country: "United Kingdom",
    programSlug: "bsc-applied-ai",
    termId: "2027A",
    statement:
      "I have spent four years building scheduling software for a regional health service and want the mathematics to reason about it properly.",
    consent: "on",
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const admitted = registry.decide(created.value.id, "admit", "");
  assert.ok(admitted.ok && admitted.value.student && admitted.value.tempPassword);
  if (!admitted.ok || !admitted.value.student || !admitted.value.tempPassword) return;
  const student = admitted.value.student;
  // A temporary password forces a change before the portal opens; the test
  // does what the student would.
  const password = "a-much-longer-password";
  assert.equal(registry.changePassword(student.id, admitted.value.tempPassword, password).ok, true);

  const posted: { url: string; body: unknown }[] = [];
  const fetcher = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    posted.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(
      JSON.stringify({
        ok: true,
        learnerId: student.id,
        courseKey: "course-v1:AthenIQ+AI101+2027A",
        status: "enrolled",
        detail: "Enrolled in course-v1:AthenIQ+AI101+2027A.",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  const server = createInstitutionServer({ config: settings, registry, mailer: null, fetcher });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const base = `http://127.0.0.1:${port}`;
    const signed = await fetch(`${base}/portal/signin`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: student.schoolEmail, password }).toString(),
      redirect: "manual",
    });
    assert.equal(signed.status, 303);
    const cookie = (signed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const registered = await fetch(`${base}/portal/register`, {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ courseCode: "AI101" }).toString(),
      redirect: "manual",
    });
    assert.equal(registered.status, 200);
    assert.match(await registered.text(), /The seat is held for you/);

    assert.equal(posted.length, 1, "the bridge was asked once");
    assert.equal(posted[0]?.url, "http://bridge.test/v1/enrollments");
    assert.deepEqual(posted[0]?.body, {
      learnerId: student.id,
      courseKey: "course-v1:AthenIQ+AI101+2027A",
      email: student.schoolEmail,
    });

    const enrollment = registry.enrollmentsFor(student.id)[0];
    assert.equal(enrollment?.lms?.status, "enrolled");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/**
 * A room that exists but has no stage is not a room to generate again. When the
 * generator paused, the page has to say so: the alternative was an empty page
 * that offered to start a second job over the one already saved.
 */
test("a paused classroom is reported as paused, not as missing", async () => {
  const settings = bridgedConfig();
  const registry = new Registry(Store.inMemory(), settings);
  const catalog = registry.courses();
  assert.ok(catalog.byCode("AI101"));
  catalog.setClassroom("AI101", {
    classroomId: "cls_paused",
    stageId: null,
    jobId: "job_paused",
    createdAt: new Date().toISOString(),
  });

  const fetcher = (async () =>
    new Response(JSON.stringify({ id: "cls_paused", stageId: null, runState: "paused" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

  const server = createInstitutionServer({ config: settings, registry, mailer: null, fetcher });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const signed = await call(port, "POST", "/signin", {
      body: new URLSearchParams({ email: "registrar@atheniq.institute", password: "atheniq-registrar" }).toString(),
    });
    const setCookie = signed.headers["set-cookie"];
    const cookie = String(Array.isArray(setCookie) ? setCookie[0] : setCookie).split(";")[0] ?? "";

    const page = await call(port, "GET", "/courses/AI101/classroom", { cookie });
    assert.equal(page.status, 200);
    assert.match(page.body, /Generation paused/);
    assert.match(page.body, /job_paused/, "the job is named so staff can find the run");
    assert.doesNotMatch(page.body, />Generate the classroom</, "a room that exists is never started again");
    assert.equal(catalog.byCode("AI101")?.classroom?.runState, "paused", "the state is kept on the course");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/**
 * Registrations recorded before the enrollment sync are handed to the LMS once,
 * and the learners it does not know are reported by address instead of being
 * retried forever.
 */
test("the enrollment backfill asks the LMS about old seats once and names the addresses it does not know", async () => {
  const settings = bridgedConfig();
  const registry = new Registry(Store.inMemory(), settings);
  const created = registry.createApplication({
    firstName: "Grace",
    lastName: "Hopper",
    email: "grace@example.com",
    country: "United States",
    programSlug: "bsc-applied-ai",
    termId: "2027A",
    statement:
      "I write compilers for a living and want the statistics behind the models I keep shipping without understanding.",
    consent: "on",
  });
  assert.ok(created.ok);
  if (!created.ok) return;
  const admitted = registry.decide(created.value.id, "admit", "");
  assert.ok(admitted.ok && admitted.value.student);
  if (!admitted.ok || !admitted.value.student) return;
  const student = admitted.value.student;

  assert.equal(registry.register(student.id, "AI101").ok, true);
  assert.equal(registry.register(student.id, "AI102").ok, true);

  const asked: string[] = [];
  const fetcher = (async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { courseKey?: string };
    asked.push(body.courseKey ?? "");
    const known = body.courseKey === "course-v1:AthenIQ+AI101+2027A";
    return new Response(
      JSON.stringify(
        known
          ? { ok: true, status: "enrolled", detail: "Enrolled in AI101." }
          : { ok: false, status: "failed", detail: `The user ${student.schoolEmail} does not exist.` },
      ),
      { status: known ? 200 : 406, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  const first = await backfillEnrollments(settings, registry, fetcher);
  assert.equal(first.asked, 2);
  assert.equal(first.enrolled, 1);
  assert.equal(first.failed, 1);
  assert.equal(first.withoutAccount.length, 1);
  assert.equal(first.withoutAccount[0]?.address, student.schoolEmail);
  assert.match(first.withoutAccount[0]?.detail ?? "", /does not exist/);

  const byCode = (code: string) => registry.enrollmentsFor(student.id).find((item) => item.courseCode === code);
  assert.equal(byCode("AI101")?.lms?.status, "enrolled");
  assert.equal(byCode("AI102")?.lms?.status, "failed");

  const second = await backfillEnrollments(settings, registry, fetcher);
  assert.equal(second.asked, 1, "the confirmed seat is not asked about again");
  assert.equal(asked.filter((key) => key.endsWith("AI101+2027A")).length, 1);
});

test("with no generator configured nothing is started", async () => {
  const catalog = Catalog.inMemory();
  const course = catalog.byCode("AI101");
  assert.ok(course);
  const bare = loadConfig({
    NODE_ENV: "test",
    SESSION_SECRET: "s".repeat(48),
    REGISTRAR_EMAIL: "registrar@atheniq.institute",
    REGISTRAR_PASSWORD: "atheniq-registrar",
    INSTITUTION_SEED_DEMO: "false",
  });
  assert.equal(canGenerate(bare), false);
  const openmaic = fakeOpenmaic();
  const result = await generateClassroomContent(bare, catalog, course, openmaic.fetcher);
  assert.equal(result.started, false);
  assert.equal(openmaic.calls.length, 0);
});
