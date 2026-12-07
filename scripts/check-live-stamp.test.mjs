/**
 * What `check:live-stamp` reads out of the compose file, and what it calls a
 * mismatch.
 *
 * The check exists to tell "the fix did not deploy" apart from "the fix did not
 * work", so the comparison has to name the field that disagreed. These tests pin
 * the reading and the naming; the network is not part of them.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pinnedImage, recordFor, shortTag, stampProblems } from "./check-live-stamp.mjs";

const compose = [
  "services:",
  "  data-init:",
  "    image: alpine:3.20",
  "  institution:",
  "    image: registry.innotel.tech/atheniq-institution:evo-20261207",
  "    restart: unless-stopped",
  "",
].join("\n");

const record = {
  gate: "verify",
  tests: 165,
  sources: "sha256:e72d40feff7d4fbbd081602ff8ac772ecb9cf94d91cfbf3fcc44255280903d1d",
  pins: {
    "openedx-platform": "95c06cc1febe1038e501ff39c562630f5fb43a53",
    OpenMAIC: "2dc092235e3e70d7f52caa785d68e14417cade3f",
  },
};

const live = (overrides = {}) => ({
  ok: true,
  build: {
    gate: "verify",
    tests: { tests: 165, pass: 165, fail: 0 },
    sources: record.sources,
    pins: { ...record.pins },
    ...overrides,
  },
});

describe("the pinned image", () => {
  it("takes the institution service's tag, not the first image in the file", () => {
    assert.equal(pinnedImage(compose), "registry.innotel.tech/atheniq-institution:evo-20261207");
  });

  it("ignores a registry that merely mentions the name in a path", () => {
    assert.equal(pinnedImage("services:\n  web:\n    image: alpine:3.20\n"), null);
  });

  it("prints the tag alone", () => {
    assert.equal(shortTag("registry.innotel.tech/atheniq-institution:evo-20261207"), "evo-20261207");
  });
});

describe("the record lookup", () => {
  it("finds the entry for the exact reference the compose file pins", () => {
    const records = { "registry.innotel.tech/atheniq-institution:evo-20261207": record };
    assert.equal(recordFor(records, "registry.innotel.tech/atheniq-institution:evo-20261207"), record);
  });

  it("returns null for a tag nobody recorded, instead of borrowing another's", () => {
    const records = { "registry.innotel.tech/atheniq-institution:evo-20261207": record };
    assert.equal(recordFor(records, "registry.innotel.tech/atheniq-institution:evo-20261208"), null);
  });
});

describe("the comparison", () => {
  it("passes when the live stamp is the recorded one", () => {
    assert.deepEqual(stampProblems(live(), record), []);
  });

  it("fails a container that carries no stamp at all", () => {
    const problems = stampProblems({ ok: true }, record);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /verify gate/);
  });

  it("names different sources rather than only saying mismatch", () => {
    const problems = stampProblems(live({ sources: "sha256:other" }), record);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /sha256:other/);
  });

  it("fails a differing test count", () => {
    const problems = stampProblems(live({ tests: { tests: 160, pass: 160, fail: 0 } }), record);
    assert.match(problems[0], /160 tests, the record 165/);
  });

  it("fails a moved pin and names the repository", () => {
    const problems = stampProblems(live({ pins: { ...record.pins, OpenMAIC: "deadbeef" } }), record);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /pin OpenMAIC/);
  });

  it("fails a pin the record does not know, so a new upstream cannot slip in", () => {
    const problems = stampProblems(live({ pins: { ...record.pins, newrepo: "abc" } }), record);
    assert.match(problems[0], /pin newrepo/);
  });
});
