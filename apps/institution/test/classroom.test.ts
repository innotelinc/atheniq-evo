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
