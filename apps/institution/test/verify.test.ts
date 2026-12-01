/**
 * Public verification: the register the page reads, and the answers it gives.
 *
 * The surface used to be the console's, so these tests are the port's proof:
 * a valid award renders as valid, a revoked one says so with its date and
 * reason, an identifier in neither the register nor a configured signing
 * service is not found, and none of it needs a session on either hostname.
 */

import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { loadConfig } from "../src/config.ts";
import { CredentialRegister, CredentialRegisterError, type CredentialRecord } from "../src/credentials.ts";
import { Registry } from "../src/registry.ts";
import { createInstitutionServer } from "../src/server.ts";
import { Store } from "../src/store.ts";

const VALID_ID = "7f3c1a92e5b44d0a9c6e2b81";
const REVOKED_ID = "b1d84e07c2f94a3e8d15f0aa";

function record(overrides: Partial<CredentialRecord> = {}): CredentialRecord {
  return {
    id: "cred_test0001",
    verifyId: VALID_ID,
    type: "degree",
    subjectLabel: "MSc Machine Intelligence",
    learner: { name: "Nadia Rahman" },
    evidence: { grade: "Distinction", credits: 120 },
    status: "issued",
    signer: { name: "Darnel Hunter", title: "Registrar" },
    hash: "9f2b7c41d0e6a8531c47be90f8ad6e2b37c01548ba9e6d7c2f8013a45bc96d70",
    issuedAt: "2026-07-02T09:15:00.000Z",
    revokedAt: null,
    revokeReason: null,
    ...overrides,
  };
}

const REVOKED = record({
  id: "cred_test0002",
  verifyId: REVOKED_ID,
  type: "certificate",
  subjectLabel: "Graduate Certificate in Applied Machine Learning",
  learner: { name: "Jonas Weber" },
  status: "revoked",
  issuedAt: "2026-05-01T11:40:00.000Z",
  revokedAt: "2026-09-18T08:02:00.000Z",
  revokeReason: "Awarded in error: the assessment record was superseded on appeal.",
});

function config(overrides: Record<string, string> = {}) {
  return loadConfig({
    NODE_ENV: "test",
    SESSION_SECRET: "s".repeat(48),
    REGISTRAR_EMAIL: "registrar@atheniq.institute",
    REGISTRAR_PASSWORD: "atheniq-registrar",
    INSTITUTION_SEED_DEMO: "false",
    INSTITUTION_ORIGIN: "https://atheniq.institute",
    REGISTRAR_ORIGIN: "https://registrar.atheniq.institute",
    ...overrides,
  });
}

async function boot(t: TestContext, options: { records?: CredentialRecord[]; env?: Record<string, string> } = {}) {
  const cfg = config(options.env);
  const server = createInstitutionServer({
    config: cfg,
    registry: new Registry(Store.inMemory(), cfg),
    credentials: CredentialRegister.inMemory(options.records ?? [record(), REVOKED]),
    mailer: null,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("a valid award verifies as valid, without a session", async (t) => {
  const base = await boot(t);
  const response = await fetch(`${base}/verify/${VALID_ID}`, { redirect: "manual" });
  const body = await response.text();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("set-cookie"), null, "verification never starts a session");
  assert.match(body, /This credential is valid/);
  assert.match(body, /MSc Machine Intelligence/);
  assert.match(body, /Nadia Rahman/);
  assert.match(body, /badge--good/);
  assert.match(body, /<meta name="robots" content="noindex, nofollow">/, "a record page is not indexed");
});

test("a revoked award says when and why, and is not reported as valid", async (t) => {
  const base = await boot(t);
  const body = await (await fetch(`${base}/verify/${REVOKED_ID}`)).text();

  assert.match(body, /This credential was revoked/);
  assert.match(body, /Awarded in error: the assessment record was superseded on appeal\./);
  assert.match(body, /Sep 18, 2026/);
  assert.doesNotMatch(body, /This credential is valid/);
});

test("an unknown identifier is reported as not found", async (t) => {
  const base = await boot(t);
  const response = await fetch(`${base}/verify/00000000deadbeef00000000`);
  const body = await response.text();

  assert.equal(response.status, 404);
  assert.match(body, /No credential found/);
  assert.match(body, /not been verified here/);
});

test("the lookup form redirects an identifier to its record", async (t) => {
  const base = await boot(t);
  const response = await fetch(`${base}/verify?id=${VALID_ID}`, { redirect: "manual" });

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), `/verify/${VALID_ID}`);
});

test("a unique prefix resolves, and an ambiguous one does not", async (t) => {
  const base = await boot(t);
  const resolved = await fetch(`${base}/verify/7f3c1a92`, { redirect: "manual" });
  assert.equal(resolved.status, 200, "eight characters of the id reach the record");
  assert.match(await resolved.text(), /This credential is valid/);

  const ambiguous = CredentialRegister.inMemory([
    record({ id: "cred_a", verifyId: "aaaaaaa11111111111111111" }),
    record({ id: "cred_b", verifyId: "aaaaaaa22222222222222222" }),
  ]);
  assert.equal(ambiguous.find("aaaaaaa"), null, "a prefix matching two awards resolves neither");
  assert.equal(ambiguous.find("aaaaaaa2")?.id, "cred_b", "a prefix matching one award resolves it");
});

test("verification answers on the registrar host without signing in", async (t) => {
  // Behind the edge the surface comes from X-Forwarded-Host, which is what
  // TRUST_PROXY (on in production) makes the server read.
  const base = await boot(t, { env: { TRUST_PROXY: "true" } });
  const registrar = { "x-forwarded-host": "registrar.atheniq.institute" };

  const response = await fetch(`${base}/verify/${VALID_ID}`, { headers: registrar, redirect: "manual" });
  assert.equal(response.status, 200, "the registrar does not redirect a verifier to sign-in");
  assert.match(await response.text(), /This credential is valid/);

  const walled = await fetch(`${base}/students`, { headers: registrar, redirect: "manual" });
  assert.equal(walled.status, 303, "every other registrar path still requires a session");
});

test("an identifier the register does not hold goes to the signing service when one is configured", async (t) => {
  const base = await boot(t, { env: { CREDENTIAL_VERIFY_URL: "https://console.example/verify" } });
  const response = await fetch(`${base}/verify/00000000deadbeef00000000`, { redirect: "manual" });

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://console.example/verify/00000000deadbeef00000000");
});

test("the register writes atomically and refuses a file it cannot read", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "atheniq-credentials-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const register = CredentialRegister.open(dir);
  assert.equal(register.size, 0, "a fresh register is empty");
  register.put(record());
  assert.equal(register.size, 1);

  const written = JSON.parse(readFileSync(join(dir, "credentials.json"), "utf8")) as { credentials: CredentialRecord[] };
  assert.equal(written.credentials[0]?.verifyId, VALID_ID);

  const reopened = CredentialRegister.open(dir);
  assert.equal(reopened.find(VALID_ID)?.subjectLabel, "MSc Machine Intelligence");

  writeFileSync(join(dir, "credentials.json"), "{ not json");
  assert.throws(() => CredentialRegister.open(dir), CredentialRegisterError);
});

test("the demonstration seed holds one valid and one revoked award", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "atheniq-credentials-demo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const register = CredentialRegister.open(dir, { seedDemo: true });
  assert.equal(register.size, 2);
  assert.equal(register.find(VALID_ID)?.status, "issued");
  assert.equal(register.find(REVOKED_ID)?.status, "revoked");
  assert.equal(register.find("7f3c"), null, "four characters is too short to guess from");
});
