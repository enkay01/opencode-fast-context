import assert from "node:assert/strict";
import { test } from "node:test";
import type { CredentialBroker } from "../src/tool.ts";
import { runFastContext } from "../src/tool.ts";
import { makeFixture } from "./fixture.ts";

const ENV_KEY = "env-test-key";

test("a rejected environment key reports the env source and never prompts or reads the store", async () => {
  const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
  const previous = process.env.TYPESAFE_API_KEY;
  process.env.TYPESAFE_API_KEY = ENV_KEY;
  try {
    let storeReads = 0;
    let prompts = 0;
    let discards = 0;
    const sentKeys: Array<string | null> = [];
    const broker: CredentialBroker = {
      resolveStored: async () => {
        storeReads += 1;
        return "stored-key";
      },
      requestAuth: async () => {
        prompts += 1;
        return "saved";
      },
      discardStored: async () => {
        discards += 1;
      },
    };
    const result = await runFastContext({
      root: fixture.root,
      query: "retryDelay",
      credentials: broker,
      overrides: {
        fetchImpl: async (_url, init) => {
          sentKeys.push(new Headers(init?.headers).get("authorization"));
          return new Response("denied", { status: 401 });
        },
      },
    });
    assert.equal(result.status, "fallback_required");
    assert.match(result.reason ?? "", /TYPESAFE_API_KEY/);
    assert.match(result.reason ?? "", /stored OpenCode credential was left untouched/);
    assert.equal(storeReads, 0);
    assert.equal(prompts, 0);
    assert.equal(discards, 0);
    assert.deepEqual(sentKeys, [`Bearer ${ENV_KEY}`]);
  } finally {
    if (previous === undefined) delete process.env.TYPESAFE_API_KEY;
    else process.env.TYPESAFE_API_KEY = previous;
    await fixture.cleanup();
  }
});

test("a rejected stored key falls through to the next credentialed provider", async (t) => {
  const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
  t.after(fixture.cleanup);
  for (const name of ["TYPESAFE_API_KEY", "GEMINI_API_KEY"]) {
    const previous = process.env[name];
    delete process.env[name];
    t.after(() => { if (previous !== undefined) process.env[name] = previous; });
  }
  const sentKeys: string[] = [];
  const result = await runFastContext({
    root: fixture.root,
    query: "retryDelay",
    config: { decisionProvider: "jev" },
    credentials: { resolveStored: async () => "dead-jev-key" },
    fallbackProviders: [{ id: "gemini", credentials: { resolveStored: async () => "gemini-key" } }],
    overrides: {
      fetchImpl: async (url, init) => {
        if (String(url).includes("typesafe.ai")) {
          sentKeys.push(`jev:${new Headers(init?.headers).get("authorization")}`);
          return new Response("", { status: 401 });
        }
        sentKeys.push(`gemini:${new Headers(init?.headers).get("x-goog-api-key")}`);
        return new Response(JSON.stringify({
          model: "gemini-decision-1",
          answers: { relevant: { type: "noul", noul: 0.9 } },
        }), { status: 200, headers: { "content-type": "application/json" } });
      },
    },
  });
  assert.equal(result.status, "complete");
  assert.equal(result.provider.id, "gemini");
  assert.ok(sentKeys.includes("jev:Bearer dead-jev-key"));
  assert.ok(sentKeys.includes("gemini:gemini-key"));
});

test("all stored credentials dead prompts for a replacement in an interactive session", async (t) => {
  const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
  t.after(fixture.cleanup);
  for (const name of ["TYPESAFE_API_KEY", "GEMINI_API_KEY"]) {
    const previous = process.env[name];
    delete process.env[name];
    t.after(() => { if (previous !== undefined) process.env[name] = previous; });
  }
  let storedJev = "dead-jev-key";
  let geminiDiscards = 0;
  const prompted: string[] = [];
  const result = await runFastContext({
    root: fixture.root,
    query: "retryDelay",
    config: { decisionProvider: "jev" },
    credentials: {
      resolveStored: async () => storedJev,
      discardStored: async () => { storedJev = ""; },
      requestAuth: async (reason) => {
        prompted.push(reason);
        storedJev = "replacement-jev-key";
        return "saved";
      },
    },
    fallbackProviders: [{
      id: "gemini",
      credentials: {
        resolveStored: async () => "dead-gemini-key",
        discardStored: async () => { geminiDiscards += 1; },
      },
    }],
    overrides: {
      fetchImpl: async (url, init) => {
        if (String(url).includes("typesafe.ai")) {
          return new Headers(init?.headers).get("authorization") === "Bearer replacement-jev-key"
            ? new Response(JSON.stringify({
              model: "jev-test",
              answers: { relevant: { type: "noul", noul: 0.9 } },
              usage: { input_tokens: 1, output_tokens: 1 },
            }), { status: 200, headers: { "content-type": "application/json" } })
            : new Response("", { status: 401 });
        }
        return new Response("", { status: 401 });
      },
    },
  });
  assert.equal(result.status, "complete");
  assert.equal(result.provider.id, "jev");
  assert.deepEqual(prompted, ["expired"]);
  assert.equal(geminiDiscards, 1);
});

test("all stored credentials dead returns fallback guidance without an interactive client", async (t) => {
  const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
  t.after(fixture.cleanup);
  for (const name of ["TYPESAFE_API_KEY", "GEMINI_API_KEY"]) {
    const previous = process.env[name];
    delete process.env[name];
    t.after(() => { if (previous !== undefined) process.env[name] = previous; });
  }
  let jevDiscards = 0;
  let geminiDiscards = 0;
  const result = await runFastContext({
    root: fixture.root,
    query: "retryDelay",
    config: { decisionProvider: "jev" },
    credentials: {
      resolveStored: async () => "dead-jev-key",
      discardStored: async () => { jevDiscards += 1; },
    },
    fallbackProviders: [{
      id: "gemini",
      credentials: {
        resolveStored: async () => "dead-gemini-key",
        discardStored: async () => { geminiDiscards += 1; },
      },
    }],
    overrides: { fetchImpl: async () => new Response("", { status: 401 }) },
  });
  assert.equal(result.status, "fallback_required");
  assert.match(result.reason ?? "", /stored Fast Context credential was rejected/);
  assert.equal(jevDiscards, 1);
  assert.equal(geminiDiscards, 1);
});
