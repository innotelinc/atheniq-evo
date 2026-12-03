/**
 * What `/health` promises the deploy script.
 *
 * `scripts/coolify-deploy.mjs` finishes by reading this response: `build` says
 * the image ran the gate, and `mail` says which provider the container is really
 * using. The panel's own `MAIL_PROVIDER` is unreadable to a token without
 * `read:sensitive`, so that field is the only way a deploy can catch a panel
 * still set to reserve-only `local`. Losing it fails closed — this test says so
 * before a deploy does.
 */

import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { loadConfig } from "../src/config.ts";
import { Registry } from "../src/registry.ts";
import { createInstitutionServer } from "../src/server.ts";
import { Store } from "../src/store.ts";

function config(env: Record<string, string> = {}) {
  return loadConfig({
    NODE_ENV: "test",
    SESSION_SECRET: "s".repeat(48),
    REGISTRAR_EMAIL: "registrar@atheniq.institute",
    REGISTRAR_PASSWORD: "atheniq-registrar",
    INSTITUTION_SEED_DEMO: "false",
    PUBLIC_ORIGIN: "http://localhost:8080",
    ...env,
  });
}

async function health(t: TestContext, env: Record<string, string> = {}) {
  const cfg = config(env);
  const server = createInstitutionServer({ config: cfg, registry: new Registry(Store.inMemory(), cfg), mailer: null });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const response = await fetch(`${base}/health`);
  return { response, body: (await response.json()) as Record<string, unknown> };
}

test("health reports the mail provider the container is running", async (t) => {
  const local = await health(t);
  assert.equal(local.response.status, 200);
  assert.equal(local.body.ok, true);
  assert.equal(local.body.mail, "local", "a reserve-only container says so");

  const stalwart = await health(t, {
    MAIL_PROVIDER: "stalwart",
    STALWART_URL: "https://mail.innotel.us",
    STALWART_TOKEN: "a-long-enough-stalwart-token",
  });
  assert.equal(stalwart.body.mail, "stalwart", "so does one creating real mailboxes");
});
