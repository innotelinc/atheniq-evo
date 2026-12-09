/**
 * The content follows the catalog.
 *
 * A course create or edit is the generation requirement: the classroom is
 * started from what the registrar just saved, recorded on the course, and not
 * started again when nothing that shapes it changed. These run against the
 * catalog and the generator with a fake OpenMAIC, so no job is ever written.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Catalog } from "../src/catalog.ts";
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
