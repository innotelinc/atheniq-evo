/**
 * The machine API staff tools use: it must refuse an anonymous caller, and every
 * write it allows must land in the same records the console reads.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createInstitutionServer } from "../src/server.ts";
import { Catalog } from "../src/catalog.ts";
import { loadConfig } from "../src/config.ts";
import { Registry } from "../src/registry.ts";
import { Site } from "../src/site.ts";
import { Store } from "../src/store.ts";

const TOKEN = "atheniq-test-service-token-0123456789";

function config(adminToken = TOKEN) {
  return loadConfig({
    NODE_ENV: "test",
    SESSION_SECRET: "s".repeat(48),
    REGISTRAR_EMAIL: "registrar@atheniq.institute",
    REGISTRAR_PASSWORD: "atheniq-registrar",
    INSTITUTION_ORIGIN: "http://localhost:8080",
    REGISTRAR_ORIGIN: "http://registrar.localhost:8080",
    INSTITUTION_SEED_DEMO: "false",
    ATHENIQ_ADMIN_TOKEN: adminToken,
  });
}

async function boot(options: { adminToken?: string; site?: Site } = {}) {
  const catalog = Catalog.inMemory();
  const registry = new Registry(Store.inMemory(), config(), catalog);
  const site = options.site ?? Site.inMemory();
  const server = createInstitutionServer({
    config: options.adminToken === "" ? config("") : config(),
    registry,
    site,
    mailer: null,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    base: `http://127.0.0.1:${port}`,
    registry,
    catalog,
    site,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function bearer(token = TOKEN) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

test("the admin API refuses an anonymous caller", async () => {
  const app = await boot();
  try {
    const response = await fetch(`${app.base}/api/admin/snapshot`);
    assert.equal(response.status, 401);
    const body = (await response.json()) as { ok: boolean };
    assert.equal(body.ok, false);

    const wrong = await fetch(`${app.base}/api/admin/snapshot`, {
      headers: { authorization: "Bearer not-the-token-not-the-token" },
    });
    assert.equal(wrong.status, 401);
  } finally {
    await app.close();
  }
});

test("the admin API is absent when no service token is configured", async () => {
  const app = await boot({ adminToken: "" });
  try {
    const response = await fetch(`${app.base}/api/admin/snapshot`, { headers: bearer() });
    assert.equal(response.status, 404);
  } finally {
    await app.close();
  }
});

test("the snapshot carries the roster and the site settings", async () => {
  const app = await boot();
  try {
    const response = await fetch(`${app.base}/api/admin/snapshot`, { headers: bearer() });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      ok: boolean;
      institution: { publicOrigin: string };
      courses: { code: string }[];
      site: { heroTitle: string } | null;
      counters?: unknown;
    };
    assert.equal(body.ok, true);
    assert.equal(body.institution.publicOrigin, "http://localhost:8080");
    assert.ok(body.courses.length >= 1);
    assert.ok(body.site?.heroTitle);
    // Credential material never leaves the service.
    assert.equal(JSON.stringify(body).includes("passwordHash"), false);
  } finally {
    await app.close();
  }
});

test("the admin API records a decision about LMS drift and keeps the catalog intact", async () => {
  const app = await boot();
  try {
    app.catalog.recordSync(
      {
        at: new Date().toISOString(),
        keys: [],
        codes: [],
        external: [{ code: "ACCT201", title: "Financial Accounting", key: "course-v1:InnotelLabs+ACCT201+2027_T1" }],
      },
      null,
    );
    const before = app.catalog.all().length;

    const response = await fetch(`${app.base}/api/admin/courses/decisions`, {
      method: "POST",
      headers: bearer(),
      body: JSON.stringify({ pending: ["AI101"], external: ["ACCT201"], by: "registrar" }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      decision: { pending: string[]; external: string[] };
      sync: { pending: string[]; unexplained: string[]; unexpected: unknown[]; excluded: string[] };
    };
    assert.deepEqual(body.decision.external, ["ACCT201"]);
    assert.deepEqual(body.sync.excluded, ["ACCT201"]);
    assert.equal(body.sync.unexpected.length, 0);
    assert.equal(body.sync.pending.includes("AI101"), true);
    assert.equal(body.sync.unexplained.includes("AI101"), false);
    // A decision explains drift; it never edits the catalog.
    assert.equal(app.catalog.all().length, before);

    const empty = await fetch(`${app.base}/api/admin/courses/decisions`, {
      method: "POST",
      headers: bearer(),
      body: JSON.stringify({ by: "registrar" }),
    });
    assert.equal(empty.status, 400);
  } finally {
    await app.close();
  }
});

test("a staff site edit renders on the public home page", async () => {
  const app = await boot();
  try {
    const update = await fetch(`${app.base}/api/admin/site`, {
      method: "POST",
      headers: bearer(),
      body: JSON.stringify({
        announcement: "Open evening on 12 March — register by email.",
        announcementHref: "/admissions",
        heroTitle: "A different first line.",
      }),
    });
    assert.equal(update.status, 200);

    const home = await fetch(`${app.base}/`, { headers: { accept: "text/html" } });
    const html = await home.text();
    assert.equal(home.status, 200);
    assert.match(html, /Open evening on 12 March/);
    assert.match(html, /A different first line\./);
    assert.match(html, /href="\/admissions">Read more/);
  } finally {
    await app.close();
  }
});

test("an admission through the API issues a student and a one-time password", async () => {
  const app = await boot();
  try {
    const created = app.registry.createApplication({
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

    const response = await fetch(`${app.base}/api/admin/applications/${created.value.id}/decision`, {
      method: "POST",
      headers: bearer(),
      body: JSON.stringify({ decision: "admit", note: "Strong statement." }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      ok: boolean;
      student?: { id: string; number: string; schoolEmail: string };
      tempPassword?: string;
    };
    assert.equal(body.ok, true);
    assert.ok(body.student?.number.startsWith("ATH-"));
    assert.match(body.student?.schoolEmail ?? "", /ada\.lovelace@atheniq\.institute/);
    assert.ok((body.tempPassword ?? "").length >= 10);

    const roster = await fetch(`${app.base}/api/admin/students`, { headers: bearer() });
    const rosterBody = (await roster.json()) as { students: { id: string; enrollments: unknown[] }[] };
    assert.equal(rosterBody.students.length, 1);
    assert.deepEqual(rosterBody.students[0]?.enrollments, []);
  } finally {
    await app.close();
  }
});

test("course creation, registration and completion share the console's catalog", async () => {
  const app = await boot();
  try {
    const created = await fetch(`${app.base}/api/admin/courses`, {
      method: "POST",
      headers: bearer(),
      body: JSON.stringify({
        code: "AI950",
        title: "Applied Evaluation",
        termId: "2027A",
        credits: 15,
        instructor: "Dr. Amara Okonjo",
        format: "Studio · 12 weeks",
        seats: 24,
        weeks: 12,
        summary:
          "How to decide whether a system works: measurement, baselines, error analysis and the judgement to stop.",
        status: "published",
      }),
    });
    assert.equal(created.status, 201);
    assert.ok(app.catalog.byCode("AI950"));

    const student = app.registry.decide(
      (() => {
        const application = app.registry.createApplication({
          firstName: "Grace",
          lastName: "Hopper",
          email: "grace@example.com",
          country: "United States",
          programSlug: "bsc-applied-ai",
          termId: "2027A",
          statement:
            "I want to build compilers that can explain themselves, and I need the evaluation discipline to prove they do.",
          consent: "on",
        });
        if (!application.ok) throw new Error(application.error);
        return application.value.id;
      })(),
      "admit",
      "",
    );
    assert.equal(student.ok, true);
    if (!student.ok || !student.value.student) return;

    const registration = await fetch(
      `${app.base}/api/admin/students/${student.value.student.id}/register`,
      {
        method: "POST",
        headers: bearer(),
        body: JSON.stringify({ courseCode: "AI950" }),
      },
    );
    assert.equal(registration.status, 200);
    const enrollment = (await registration.json()) as { enrollment: { id: string } };

    const completed = await fetch(`${app.base}/api/admin/enrollments/${enrollment.enrollment.id}/complete`, {
      method: "POST",
      headers: bearer(),
      body: JSON.stringify({ grade: "A" }),
    });
    assert.equal(completed.status, 200);
    const body = (await completed.json()) as { enrollment: { status: string; grade?: string } };
    assert.equal(body.enrollment.status, "completed");
    assert.equal(body.enrollment.grade, "A");
    assert.equal(app.registry.creditsEarned(student.value.student.id), 15);
  } finally {
    await app.close();
  }
});
