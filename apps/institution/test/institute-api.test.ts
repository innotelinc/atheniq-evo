/**
 * The phone's read of the Institute.
 *
 * The app gets one public JSON record — the intake that is running, the four
 * programs with their fees, the commitments and the statistics — built from the
 * same content the pages render. These tests hold it to that: it names every
 * program with the page that teaches it, it never advertises a closed intake as
 * open, it carries nothing about a learner and nothing the tab does not draw,
 * and it is served without a session on the public host while staying behind
 * the registrar's door on the other one.
 */

import assert from "node:assert/strict";
import { once } from "node:events";
import { get as httpGet, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { PROGRAMS, STATS, applicationCycle, applicationState, formatDate } from "../src/content.ts";
import { instituteRecord } from "../src/institute-api.ts";
import { Registry } from "../src/registry.ts";
import { createInstitutionServer } from "../src/server.ts";
import { Store } from "../src/store.ts";

function config() {
  return loadConfig({
    NODE_ENV: "test",
    SESSION_SECRET: "s".repeat(48),
    REGISTRAR_EMAIL: "registrar@atheniq.institute",
    REGISTRAR_PASSWORD: "atheniq-registrar",
    INSTITUTION_SEED_DEMO: "false",
    PUBLIC_ORIGIN: "http://localhost:8080",
    REGISTRAR_ORIGIN: "http://registrar.localhost:8080",
  });
}

async function serve() {
  const registry = new Registry(Store.inMemory(), config());
  const server = createInstitutionServer({ config: config(), registry, mailer: null });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return { server, origin: `http://127.0.0.1:${port}` };
}

function get(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpGet(url, { headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    request.on("error", reject);
  });
}

test("the record names every program, with the page that teaches it", () => {
  const record = instituteRecord();
  assert.equal(record.programs.length, PROGRAMS.length);

  for (const program of PROGRAMS) {
    const row = record.programs.find((item) => item.slug === program.slug);
    assert.ok(row, `the record is missing ${program.slug}`);
    if (!row) continue;
    assert.equal(row.path, `/academics/${program.slug}`);
    assert.equal(row.credits, program.credits);
    assert.equal(row.tuition, program.tuition);
    assert.equal(row.credential, program.credential);
  }
});

test("the intake the app shows is the site's current one", () => {
  const now = new Date();
  const record = instituteRecord(now);
  const cycle = applicationCycle(now);

  assert.equal(record.admissions.cycle.name, cycle.name);
  assert.equal(record.admissions.cycle.state, applicationState(cycle, now));
  assert.equal(record.admissions.cycle.priority, formatDate(cycle.applicationsPriority));
  assert.equal(record.admissions.cycle.closes, formatDate(cycle.applicationsClose));
});

test("a term that has closed everywhere is never reported as open", () => {
  const record = instituteRecord(new Date("2031-01-01T00:00:00Z"));
  assert.notEqual(record.admissions.cycle.state, "open");
  assert.equal(record.admissions.cycle.state, "after");
});

test("the record is the rendered set and nothing wider", () => {
  const record = instituteRecord();
  assert.deepEqual(Object.keys(record).sort(), [
    "admissions",
    "brand",
    "hero",
    "links",
    "principles",
    "programs",
    "stats",
  ]);
  assert.deepEqual(Object.keys(record.links).sort(), ["admissions", "apply", "site", "verify"]);
  assert.deepEqual(Object.keys(record.programs[0] ?? {}).sort(), [
    "credential",
    "credits",
    "duration",
    "level",
    "name",
    "path",
    "slug",
    "summary",
    "tuition",
    "tuitionUnit",
  ]);

  const text = JSON.stringify(record);
  for (const field of ["password", "token", "session", "cookie", "studentNumber", "faculty"]) {
    assert.equal(text.includes(`"${field}"`), false, `the record carries ${field}`);
  }
});

test("the app can read it over HTTP without a session", async (t) => {
  const { server, origin } = await serve();
  t.after(() => server.close());

  const response = await get(`${origin}/api/v1/institute`);
  assert.equal(response.status, 200);
  assert.match(String(response.headers["content-type"]), /application\/json/);
  assert.equal(response.headers["cache-control"], "public, max-age=300");

  const body = JSON.parse(response.body) as {
    ok: boolean;
    data: { programs: unknown[]; stats: unknown[]; admissions: { cycle: { state: string } } };
  };
  assert.equal(body.ok, true);
  assert.equal(body.data.programs.length, PROGRAMS.length);
  assert.equal(body.data.stats.length, STATS.length);
  assert.equal(response.body.includes("<html"), false, "the record is JSON, not the rendered page");
});

test("the registrar host keeps the public record behind its sign-in", async (t) => {
  const { server, origin } = await serve();
  t.after(() => server.close());

  const response = await get(`${origin}/api/v1/institute`, { host: "registrar.localhost" });
  assert.equal(response.status, 303);
  assert.equal(response.headers.location, "/signin");
});
