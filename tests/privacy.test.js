// Data protection checks from the compliance pack.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chooseModel } from "../lib/claude.js";

test("uses the default model when none is set", () => {
  assert.equal(chooseModel(undefined, ""), "claude-sonnet-5-5");
});

test("takes the first model that is set", () => {
  assert.equal(chooseModel("", "claude-haiku-5-5"), "claude-haiku-5-5");
});

test("refuses models that Anthropic retains data for (Fable, Mythos)", () => {
  delete process.env.ALLOW_RETAINED_MODELS;
  assert.throws(() => chooseModel("claude-fable-5-2"), /30 days/);
  assert.throws(() => chooseModel("claude-mythos-5"), /30 days/);
});

test("allows a retained model only when explicitly switched on", () => {
  process.env.ALLOW_RETAINED_MODELS = "1";
  try {
    assert.equal(chooseModel("claude-fable-5-2"), "claude-fable-5-2");
  } finally {
    delete process.env.ALLOW_RETAINED_MODELS;
  }
});

test("server functions run in London", () => {
  const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url)));
  assert.deepEqual(config.regions, ["lhr1"]);
});

test("the enquiry form says AI is used, in English and Welsh", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /AI helps sort enquiries/);
  assert.match(html, /deallusrwydd artiffisial \(AI\)/);
});
