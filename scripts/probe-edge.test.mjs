/**
 * Which host `probe:edge` asks, and whether it dares ask at all.
 *
 * The probe's whole value is that it reports on the host the app is actually
 * built for. A run against yesterday's name would call a gated host healthy, so
 * the resolution is a plain function and these tests pin its order.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { appBaseFrom, classify, main, mobileBase, resolveBase, verdictFor } from "./probe-edge.mjs";

/** What `mobile/lib/api.ts` compiles in, in miniature. */
const CLIENT = [
  'const RAW_BASE = process.env.EXPO_PUBLIC_API_BASE || "https://console.atheniq.institute";',
  'export const API_BASE = RAW_BASE.replace(/\\/+$/, "");',
  "",
].join("\n");

const dir = mkdtempSync(join(tmpdir(), "probe-edge-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const sources = [
  { argv: ["node", "probe-edge.mjs", "--base", "https://flag.example/"], expect: "--base" },
  { env: { ATHENIQ_PROBE_BASE: "https://probe.example/" }, expect: "ATHENIQ_PROBE_BASE" },
  { env: { EXPO_PUBLIC_API_BASE: "https://env.example/" }, expect: "EXPO_PUBLIC_API_BASE" },
  { appBase: "https://app.example/", expect: "mobile/lib/api.ts" },
];

describe("the app's own base", () => {
  it("reads the default the client compiles in", () => {
    assert.equal(appBaseFrom(CLIENT), "https://console.atheniq.institute");
  });

  it("trims a trailing slash in that default", () => {
    const client = 'process.env.EXPO_PUBLIC_API_BASE || "https://console.atheniq.institute/"';
    assert.equal(appBaseFrom(client), "https://console.atheniq.institute");
  });

  it("finds nothing when the client has no default", () => {
    assert.equal(appBaseFrom("const API_BASE = process.env.EXPO_PUBLIC_API_BASE;"), "");
  });

  it("reads a client from a path, and gives up on a missing one", () => {
    const file = join(dir, "api.ts");
    writeFileSync(file, CLIENT, "utf8");
    assert.equal(mobileBase(file), "https://console.atheniq.institute");
    assert.equal(mobileBase(join(dir, "not-checked-out.ts")), "");
  });
});

describe("where the host comes from", () => {
  it("lets --base beat every environment and the app", () => {
    assert.deepEqual(
      resolveBase({
        argv: ["node", "probe-edge.mjs", "--base", "https://flag.example"],
        env: { ATHENIQ_PROBE_BASE: "https://probe.example", EXPO_PUBLIC_API_BASE: "https://env.example" },
        appBase: "https://app.example",
      }),
      { base: "https://flag.example", source: "--base" },
    );
  });

  it("lets ATHENIQ_PROBE_BASE beat the app's variable and the client", () => {
    assert.deepEqual(
      resolveBase({
        argv: ["node", "probe-edge.mjs"],
        env: { ATHENIQ_PROBE_BASE: "https://probe.example", EXPO_PUBLIC_API_BASE: "https://env.example" },
        appBase: "https://app.example",
      }),
      { base: "https://probe.example", source: "ATHENIQ_PROBE_BASE" },
    );
  });

  it("lets the app's EXPO_PUBLIC_API_BASE beat the client it was compiled from", () => {
    assert.deepEqual(
      resolveBase({
        argv: ["node", "probe-edge.mjs"],
        env: { EXPO_PUBLIC_API_BASE: "https://env.example" },
        appBase: "https://app.example",
      }),
      { base: "https://env.example", source: "EXPO_PUBLIC_API_BASE" },
    );
  });

  it("follows the client when nothing names a host", () => {
    assert.deepEqual(resolveBase({ argv: ["node", "probe-edge.mjs"], env: {}, appBase: "https://app.example" }), {
      base: "https://app.example",
      source: "mobile/lib/api.ts",
    });
  });

  it("trims a trailing slash from whichever source won", () => {
    for (const { expect, ...input } of sources) {
      const resolved = resolveBase({ argv: ["node", "probe-edge.mjs"], env: {}, appBase: "", ...input });
      assert.equal(resolved.source, expect);
      assert.ok(resolved.base.endsWith("example"), `${expect} kept its host`);
      assert.ok(!resolved.base.endsWith("/"), `${expect} was trimmed`);
    }
  });

  it("does not mistake --path for a host", () => {
    assert.deepEqual(
      resolveBase({
        argv: ["node", "probe-edge.mjs", "--path", "/api/mobile/v1/me"],
        env: {},
        appBase: "https://app.example",
      }),
      { base: "https://app.example", source: "mobile/lib/api.ts" },
    );
  });

  it("ignores a --base with no value", () => {
    assert.deepEqual(resolveBase({ argv: ["node", "probe-edge.mjs", "--base"], env: {}, appBase: "https://app.example" }), {
      base: "https://app.example",
      source: "mobile/lib/api.ts",
    });
  });
});

/**
 * One row per gate `classify()` can name, with the response that produces it.
 * The gate is what the operator acts on, so each row is a real answer as well
 * as an evidence string: a wrong gate sends somebody to the wrong config file.
 */
const GATES = [
  {
    name: "nothing at all, below HTTP",
    response: { status: 0, error: "ENOTFOUND" },
    gate: "none",
    evidence: /no response/,
  },
  {
    name: "Authentik's forward auth, on the IdP host",
    response: {
      status: 302,
      location:
        "https://auth.innotel.us/application/o/authorize/?client_id=classroom&redirect_uri=https%3A%2F%2Fregistrar.atheniq.institute%2Fapi%2Fmobile%2Fv1&state=x",
    },
    gate: "authentik",
    evidence: /application\/o\/authorize/,
  },
  {
    name: "Authentik's outpost start URL",
    response: { status: 302, location: "https://auth.innotel.us/outpost.goauthentik.io/start?rd=%2Fapi%2Fmobile%2Fv1" },
    gate: "authentik",
    evidence: /outpost\.goauthentik\.io/,
  },
  {
    name: "the console middleware's own 401",
    response: {
      status: 401,
      contentType: "application/json",
      body: '{"ok":false,"error":"Sign in to use the console."}',
    },
    gate: "console-middleware",
    evidence: /middleware answered 401 JSON/,
  },
  {
    name: "the console middleware's sign-in redirect",
    response: { status: 307, location: "https://console.atheniq.institute/login?next=%2Fapi%2Fcredentials" },
    gate: "console-middleware",
    evidence: /sign-in redirect to /,
  },
  {
    name: "the proxy's own 404 page",
    response: {
      status: 404,
      contentType: "text/html",
      body: "<html><body><h1>404 Not Found</h1><hr><center>openresty</center></body></html>",
    },
    gate: "edge",
    evidence: /the proxy answered 404 itself/,
  },
  {
    name: "the proxy's own 403 page",
    response: {
      status: 403,
      contentType: "text/html",
      body: "<html><body><h1>403 Forbidden</h1><hr><center>nginx</center></body></html>",
    },
    gate: "edge",
    evidence: /the proxy answered 403 itself/,
  },
  {
    name: "the route answering as itself",
    response: { status: 200, contentType: "application/json", body: '{"ok":true}' },
    gate: "app",
    evidence: /the route answered/,
  },
  {
    name: "the route's own 500",
    response: { status: 500, contentType: "application/json", body: '{"ok":false,"error":"boom"}' },
    gate: "app",
    evidence: /the route answered/,
  },
  {
    name: "Authentik ahead of a proxy-shaped body",
    response: {
      status: 302,
      location: "https://auth.innotel.us/application/o/authorize/?client_id=classroom",
      body: "<hr><center>openresty</center>",
    },
    gate: "authentik",
    evidence: /application\/o\/authorize/,
  },
  {
    name: "the middleware ahead of a proxy-shaped body",
    response: {
      status: 401,
      body: '<hr><center>nginx</center>{"error":"Sign in to use the console."}',
    },
    gate: "console-middleware",
    evidence: /middleware answered 401 JSON/,
  },
];

describe("which gate answered", () => {
  for (const { name, response, gate, evidence } of GATES) {
    it(`names ${gate}: ${name}`, () => {
      const result = classify(response);
      assert.equal(result.gate, gate);
      assert.match(result.evidence, evidence);
    });
  }

  it("names every gate the probe knows how to print a fix for", () => {
    assert.deepEqual(
      [...new Set(GATES.map((row) => row.gate))].sort(),
      ["app", "authentik", "console-middleware", "edge", "none"],
    );
  });

  it("defaults the response fields the caller may omit", () => {
    assert.deepEqual(classify({ status: 200 }), { gate: "app", evidence: "the route answered" });
  });
});

/** A probe as the run builds one, so a row reads like the output it explains. */
const open = (path, expect) => ({ path, role: "open", expect });
const control = { path: "/api/credentials", role: "gated" };

/**
 * One row per verdict, from the gate and status that produce it. The verdict is
 * what the operator reads, and GATED versus UNEXPECTED is the difference
 * between "fix the edge" and "fix the route".
 */
const VERDICTS = [
  { name: "Authentik", probe: open("/api/mobile/v1/me", 401), gate: "authentik", status: 302, verdict: "GATED" },
  { name: "the proxy", probe: open("/api/mobile/v1/me", 401), gate: "edge", status: 404, verdict: "GATED" },
  { name: "the console middleware", probe: open("/api/mobile/v1/me", 401), gate: "console-middleware", status: 401, verdict: "GATED" },
  { name: "nothing answering at all", probe: open("/api/mobile/v1/me", 401), gate: "none", status: 0, verdict: "GATED" },
  { name: "the route's own 401", probe: open("/api/mobile/v1/me", 401), gate: "app", status: 401, verdict: "ok" },
  { name: "a POST-only route's 405", probe: open("/api/mobile/v1/auth/login", 405), gate: "app", status: 405, verdict: "ok" },
  { name: "another status from the route", probe: open("/api/mobile/v1/me", 401), gate: "app", status: 500, verdict: "UNEXPECTED" },
  { name: "a route that may answer either way", probe: open("/api/health/digest", [200, 403]), gate: "app", status: 403, verdict: "ok" },
  { name: "a status outside that pair", probe: open("/api/health/digest", [200, 403]), gate: "app", status: 404, verdict: "UNEXPECTED" },
  { name: "a route with no stated status", probe: open("/api/custom"), gate: "app", status: 418, verdict: "ok" },
  { name: "the control behind Authentik", probe: control, gate: "authentik", status: 302, verdict: "ok" },
  { name: "the control behind the middleware", probe: control, gate: "console-middleware", status: 401, verdict: "ok" },
  { name: "the control reaching the app", probe: control, gate: "app", status: 200, verdict: "NO GATE" },
];

describe("the verdict for one path", () => {
  for (const { name, probe, gate, status, verdict } of VERDICTS) {
    it(`${verdict}: ${name}`, () => {
      assert.equal(verdictFor(probe, { gate, status }), verdict);
    });
  }

  it("covers every verdict the run can print", () => {
    assert.deepEqual([...new Set(VERDICTS.map((row) => row.verdict))].sort(), [
      "GATED",
      "NO GATE",
      "UNEXPECTED",
      "ok",
    ]);
  });
});

describe("refusing to guess", () => {
  it("has no host when nothing names one", () => {
    assert.deepEqual(resolveBase({ argv: ["node", "probe-edge.mjs"], env: {}, appBase: "" }), {
      base: "",
      source: "",
    });
  });

  it("stops with exit 2 and says why, without probing anything", async () => {
    const errors = [];
    const write = console.error;
    console.error = (...args) => errors.push(args.join(" "));
    try {
      assert.equal(await main({ argv: ["node", "probe-edge.mjs"], env: {}, appBase: "" }), 2);
    } finally {
      console.error = write;
    }
    assert.match(errors.join("\n"), /Refusing to guess a host/);
  });
});

/** Answer every probe from a table, so a whole run can be checked offline. */
function stubFetch(routes) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const answer = routes[new URL(url).pathname] ?? { status: 500 };
    return new Response(answer.body ?? "", { status: answer.status, headers: answer.headers ?? {} });
  };
  return () => {
    globalThis.fetch = real;
  };
}

/** Run the real `main()` against stubbed responses: its exit status and output. */
async function runProbe(routes) {
  const out = [];
  const err = [];
  const warn = [];
  const sinks = [console.log, console.error, console.warn];
  console.log = (...args) => out.push(args.join(" "));
  console.error = (...args) => err.push(args.join(" "));
  console.warn = (...args) => warn.push(args.join(" "));
  const restore = stubFetch(routes);
  try {
    const code = await main({
      argv: ["node", "probe-edge.mjs", "--base", "https://probe.example"],
      env: {},
      appBase: "",
    });
    return { code, out: out.join("\n"), err: err.join("\n"), warn: warn.join("\n") };
  } finally {
    restore();
    [console.log, console.error, console.warn] = sinks;
  }
}

/** The Authentik redirect the public host answered on 28 Nov 2026. */
const IDP = "https://auth.innotel.us/application/o/authorize/?client_id=classroom";

/** A host where every path reached the console, and the control was gated. */
const HEALTHY = {
  "/api/health/digest": { status: 200, body: '{"ok":true}' },
  "/api/mobile/v1": { status: 200, body: '{"ok":true}' },
  "/api/mobile/v1/auth/login": { status: 405 },
  "/api/mobile/v1/me": { status: 401, body: '{"ok":false,"error":"Unauthorized"}' },
  "/api/internal/revenuecat/webhook": { status: 405 },
  "/api/credentials": { status: 401, body: '{"ok":false,"error":"Sign in to use the console."}' },
};

const withRoutes = (overrides) => ({ ...HEALTHY, ...overrides });

describe("running it", () => {
  it("reports GATED and exits 1 when a gate stops the open paths", async () => {
    const gated = Object.fromEntries(
      Object.keys(HEALTHY).map((path) => [path, { status: 302, headers: { location: IDP } }]),
    );
    const { code, out, err } = await runProbe(gated);
    assert.equal(code, 1);
    assert.match(out, /GATED/);
    assert.match(err, /authentik/);
    assert.match(err, /did not pass/);
  });

  it("names UNEXPECTED and exits 1 when a route answers another status", async () => {
    const { code, out } = await runProbe(withRoutes({ "/api/mobile/v1/auth/login": { status: 200 } }));
    assert.equal(code, 1);
    assert.match(out, /UNEXPECTED/);
  });

  it("passes the control only when a gate actually stopped it", async () => {
    const { code, out, err, warn } = await runProbe(HEALTHY);
    assert.equal(code, 0);
    assert.match(out, /\/api\/credentials\s+401\s+console-middleware\s+ok/);
    assert.doesNotMatch(`${err}\n${warn}`, /no gate is active/);
  });

  it("warns instead of passing when the control reaches the app too", async () => {
    const { code, out, warn } = await runProbe(
      withRoutes({ "/api/credentials": { status: 200, body: '{"ok":true}' } }),
    );
    assert.equal(code, 0);
    assert.match(out, /NO GATE/);
    assert.match(warn, /no gate is active/);
  });
});
