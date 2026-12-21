import assert from "node:assert/strict";
import { test } from "node:test";
import plugin from "../src/index.ts";
import { FAST_CONTEXT_INTEGRATION_ID, GEMINI_INTEGRATION_ID } from "../src/credentials.ts";
import { makeFixture } from "./fixture.ts";

const MODELS_URL = "https://api.typesafe.ai/v1/models";
const SYSTEMONE_URL = "https://api.typesafe.ai/v1/systemone";
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/decisions";
const SESSION = "session-tui";
const HEADLESS = "session-headless";

function jevOk() {
  return new Response(
    JSON.stringify({
      model: "jev-test",
      answers: { relevant: { type: "noul", noul: 0.9 } },
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

interface EmittedRequest {
  requestId: string;
  reason: string;
}

function makeContext(root: string, options: { storedKey?: string; storedGeminiKey?: string; decisionProvider?: "jev" | "gemini" | null; savedProvider?: "jev" | "gemini" } = {}) {
  const tools: Array<{ name: string; execute: (input: unknown, ctx: unknown) => Promise<{ content: string }> }> = [];
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
  const emitted: EmittedRequest[] = [];
  const stored: Array<{ integrationID: string; key: string }> = [];
  const context = {
    options: options.decisionProvider === null ? {} : { decisionProvider: options.decisionProvider ?? "jev" },
    storage: {
      get: async () => options.savedProvider,
      set: async (_key: string, value: "jev" | "gemini") => { options.savedProvider = value; },
      remove: async () => { delete options.savedProvider; },
    },
    location: { directory: root },
    integration: {
      transform: async (fn: (editor: unknown) => void) => {
        fn({
          update: (_id: string, apply: (item: { id: string; name: string }) => void) =>
            apply({ id: FAST_CONTEXT_INTEGRATION_ID, name: "" }),
          method: { update: () => undefined },
        });
        return { dispose: async () => undefined };
      },
      connection: {
        active: async (id: string) => {
          if (id === GEMINI_INTEGRATION_ID) {
            return options.storedGeminiKey === undefined ? undefined : { type: "credential", id: "cred-gemini" };
          }
          if (id === FAST_CONTEXT_INTEGRATION_ID && options.storedKey !== undefined) {
            return { type: "credential", id: "cred-1" };
          }
          return undefined;
        },
        resolve: async (connection: { id: string }) => {
          const key = connection.id === "cred-gemini" ? options.storedGeminiKey : options.storedKey;
          return key === undefined ? undefined : { type: "key", key };
        },
      },
      connect: {
        key: async ({ integrationID, key }: { integrationID: string; key: string }) => {
          stored.push({ integrationID, key });
          if (integrationID === GEMINI_INTEGRATION_ID) options.storedGeminiKey = key;
          if (integrationID === FAST_CONTEXT_INTEGRATION_ID) options.storedKey = key;
          return {};
        },
      },
    },
    rpc: {
      register: async (_definition: unknown, registered: Record<string, (input: unknown) => Promise<unknown>>) => {
        for (const [name, handler] of Object.entries(registered)) handlers.set(name, handler);
        return {
          dispose: async () => undefined,
          events: {
            emit: async (name: string, data: unknown) => {
              if (name === "request") emitted.push(data as EmittedRequest);
            },
          },
        };
      },
    },
    tool: {
      transform: async (fn: (editor: { add(tool: unknown): void }) => void) => {
        fn({ add: (tool: never) => tools.push(tool as never) });
        return { dispose: async () => undefined };
      },
    },
    session: { hook: async () => ({ dispose: async () => undefined }) },
  };

  return { context, tools, handlers, emitted, stored };
}

async function waitForRequests(emitted: EmittedRequest[], count: number) {
  for (let i = 0; i < 100 && emitted.length < count; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(emitted.length >= count, `expected ${count} auth request(s), saw ${emitted.length}`);
}

function stubFetch(handlers: {
  models?: (init?: RequestInit) => Response | Promise<Response>;
  systemone?: (init?: RequestInit) => Response | Promise<Response>;
  decisions?: (input?: RequestInit) => Response | Promise<Response>;
}) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === MODELS_URL) return (handlers.models ?? (() => new Response("{}", { status: 200 })))(init);
    if (url === SYSTEMONE_URL) return (handlers.systemone ?? jevOk)(init);
    if (url === GEMINI_URL) return (handlers.decisions ?? (() => new Response(JSON.stringify({ answers: { relevant: { type: "noul", noul: 0.9 } } }), { status: 200 })))(init);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function withoutEnv<T>(fn: () => Promise<T>): Promise<T> {
  const previous = process.env.TYPESAFE_API_KEY;
  delete process.env.TYPESAFE_API_KEY;
  return fn().finally(() => {
    if (previous !== undefined) process.env.TYPESAFE_API_KEY = previous;
  });
}

test("first unauthenticated search emits a prompt request; a bad key fails inline and a good key is stored", async () => {
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({
      models: (init) => new Response("{}", {
        status: new Headers(init?.headers).get("authorization") === "Bearer good-key" ? 200 : 401,
      }),
      systemone: (init) => new Headers(init?.headers).get("authorization") === "Bearer good-key"
        ? jevOk()
        : new Response("denied", { status: 401 }),
    });
    try {
      const { context, tools, handlers, emitted, stored } = makeContext(fixture.root);
      await plugin.setup(context as never);
      await handlers.get("attach")!({ sessions: [SESSION] });

      const pending = tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      await waitForRequests(emitted, 1);
      assert.equal(emitted[0]!.reason, "missing");

      const rejected = (await handlers.get("submitKey")!({
        requestId: emitted[0]!.requestId,
        key: "bad-key",
      })) as { ok: boolean; error?: string };
      assert.equal(rejected.ok, false);
      assert.match(rejected.error ?? "", /rejected|401\/403/i);
      assert.ok(!rejected.error?.includes("bad-key"));
      assert.equal(stored.length, 0);

      const accepted = (await handlers.get("submitKey")!({
        requestId: emitted[0]!.requestId,
        key: "good-key",
      })) as { ok: boolean };
      assert.equal(accepted.ok, true);
      assert.deepEqual(stored, [{ integrationID: FAST_CONTEXT_INTEGRATION_ID, key: "good-key" }]);

      const result = await pending;
      assert.match(result.content, /status: complete/);
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
});

test("cancelling the prompt settles the search as fallback_required", async () => {
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({ systemone: jevOk });
    try {
      const { context, tools, handlers, emitted, stored } = makeContext(fixture.root);
      await plugin.setup(context as never);
      await handlers.get("attach")!({ sessions: [SESSION] });

      const pending = tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      await waitForRequests(emitted, 1);
      await handlers.get("cancel")!({ requestId: emitted[0]!.requestId });

      const result = await pending;
      assert.match(result.content, /fallback_required/);
      assert.deepEqual(stored, []);
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
});

test("an expired stored credential triggers a replacement prompt", async () => {
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const requestKeys: Array<string | null> = [];
    const restore = stubFetch({
      models: () => new Response("{}", { status: 200 }),
      systemone: (init) => {
        const key = new Headers(init?.headers).get("authorization");
        requestKeys.push(key);
        return key === "Bearer replacement-key" ? jevOk() : new Response("denied", { status: 401 });
      },
    });
    try {
      const { context, tools, handlers, emitted } = makeContext(fixture.root, { storedKey: "expired-key" });
      await plugin.setup(context as never);
      await handlers.get("attach")!({ sessions: [SESSION] });

      const pending = tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      await waitForRequests(emitted, 1);
      assert.equal(emitted[0]!.reason, "expired");

      const accepted = (await handlers.get("submitKey")!({
        requestId: emitted[0]!.requestId,
        key: "replacement-key",
      })) as { ok: boolean };
      assert.equal(accepted.ok, true);

      const result = await pending;
      assert.match(result.content, /status: complete/);
      assert.deepEqual(requestKeys, ["Bearer expired-key", "Bearer replacement-key"]);
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
});

test("a headless session returns fallback_required immediately while a TUI is attached", async () => {
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({ systemone: jevOk });
    try {
      const { context, tools, handlers, emitted } = makeContext(fixture.root);
      await plugin.setup(context as never);
      await handlers.get("attach")!({ sessions: [SESSION] });

      const result = await tools[0]!.execute({ query: "retryDelay" }, { sessionID: HEADLESS });
      assert.match(result.content, /fallback_required/);
      assert.equal(emitted.length, 0);
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
});

test("detach settles a pending prompt instead of leaving the search stuck", async () => {
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({ systemone: jevOk });
    try {
      const { context, tools, handlers, emitted } = makeContext(fixture.root);
      await plugin.setup(context as never);
      await handlers.get("attach")!({ sessions: [SESSION] });

      const pending = tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      await waitForRequests(emitted, 1);
      await handlers.get("detach")!({});

      const result = await pending;
      assert.match(result.content, /fallback_required/);
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
});

test("a headless 401 queues the rejected record for the next attaching TUI", async () => {
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({
      models: () => new Response("{}", { status: 200 }),
      systemone: () => new Response("denied", { status: 401 }),
    });
    try {
      const { context, tools, handlers } = makeContext(fixture.root, { storedKey: "expired-key" });
      await plugin.setup(context as never);

      const result = await tools[0]!.execute({ query: "retryDelay" }, { sessionID: HEADLESS });
      assert.match(result.content, /fallback_required/);

      const attached = (await handlers.get("attach")!({ sessions: [SESSION] })) as { remove: string[] };
      assert.deepEqual(attached.remove, ["cred-1"]);

      await handlers.get("acknowledge")!({ credentialIDs: ["cred-1"] });
      const next = (await handlers.get("attach")!({ sessions: [SESSION] })) as { remove: string[] };
      assert.deepEqual(next.remove, []);
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
});

test("status reports credential sources without exposing values", async () => {
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({ systemone: jevOk });
    try {
      const { context, handlers } = makeContext(fixture.root, { storedGeminiKey: "stored-gemini-key", decisionProvider: null });
      await plugin.setup(context as never);

      const status = (await handlers.get("status")!({})) as {
        provider: string;
        jev: { env: boolean; stored: boolean };
        gemini: { env: boolean; stored: boolean };
      };
      assert.equal(status.provider, "gemini");
      assert.deepEqual(status.jev, { env: false, stored: false });
      assert.deepEqual(status.gemini, { env: Boolean(process.env.GEMINI_API_KEY), stored: true });
      assert.ok(!JSON.stringify(status).includes("stored-gemini-key"));
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
});

test("detach disables prompting when no credential exists", async () => {
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({ systemone: jevOk });
    try {
      const { context, tools, handlers, emitted } = makeContext(fixture.root, { decisionProvider: "jev" });
      await plugin.setup(context as never);
      await handlers.get("attach")!({ sessions: [SESSION] });
      await handlers.get("detach")!({});
      const result = await tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      assert.match(result.content, /fallback_required/);
      assert.equal(emitted.length, 0);
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
});

test("Gemini prompt verifies and stores only its own key, then search uses Gemini", async () => {
  const previous = process.env.GEMINI_API_KEY;
  const previousTypesafe = process.env.TYPESAFE_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.TYPESAFE_API_KEY;
  const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
  const restore = stubFetch({ decisions: (init) => {
    const body = JSON.parse(String(init?.body)) as { questions: { damaged?: unknown } };
    return new Response(JSON.stringify({ answers: body.questions.damaged
      ? { damaged: { type: "noul", noul: 0.9 } }
      : { relevant: { type: "noul", noul: 0.9 } } }), { status: 200 });
  } });
  try {
    const { context, tools, handlers, emitted, stored } = makeContext(fixture.root, { decisionProvider: "gemini" });
    await plugin.setup(context as never);
    const status = (await handlers.get("status")!({})) as { provider: string; stored: boolean };
    assert.equal(status.provider, "gemini");
    assert.equal(status.stored, false);
    await handlers.get("attach")!({ sessions: [SESSION] });
    const pending = tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
    await waitForRequests(emitted, 1);
    assert.equal((emitted[0] as EmittedRequest & { provider: string }).provider, "gemini");
    const accepted = (await handlers.get("submitKey")!({ requestId: emitted[0]!.requestId, key: "gemini-stored" })) as { ok: boolean };
    assert.equal(accepted.ok, true);
    assert.deepEqual(stored, [{ integrationID: GEMINI_INTEGRATION_ID, key: "gemini-stored" }]);
    const result = await pending;
    assert.match(result.content, /provider: gemini:gemini-decision-1/);
    assert.match(result.content, /status: complete/);
  } finally {
    restore();
    if (previous !== undefined) process.env.GEMINI_API_KEY = previous;
    if (previousTypesafe !== undefined) process.env.TYPESAFE_API_KEY = previousTypesafe;
    await fixture.cleanup();
  }
});

test("one plugin switches providers and retains the choice without mixing credentials", async () => {
  const previousGemini = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({
      systemone: (init) => new Headers(init?.headers).get("authorization") === "Bearer jev-key"
        ? jevOk()
        : new Response("denied", { status: 401 }),
      decisions: (init) => {
        if (new Headers(init?.headers).get("x-goog-api-key") !== "gemini-key") {
          return new Response("denied", { status: 401 });
        }
        const { questions } = JSON.parse(String(init?.body));
        const question = questions.damaged ? "damaged" : "relevant";
        return Response.json({ answers: { [question]: { type: "noul", noul: 0.9 } } });
      },
    });
    const options: { storedKey: string; storedGeminiKey: string; decisionProvider: null; savedProvider?: "jev" | "gemini" } = {
      storedKey: "jev-key", storedGeminiKey: "gemini-key", decisionProvider: null,
    };
    try {
      const first = makeContext(fixture.root, options);
      const dispose = await plugin.setup(first.context as never);
      const autoSelected = await first.tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      assert.match(autoSelected.content, /status: complete/);
      assert.match(autoSelected.content, /provider: jev:/);
      const firstStatus = (await first.handlers.get("status")!({})) as { instanceID: string; provider: string };
      assert.equal(firstStatus.provider, "jev");
      const instance = firstStatus.instanceID;
      assert.deepEqual(await first.handlers.get("selectProvider")!({ provider: "gemini" }), { provider: "gemini", ok: true, instanceID: instance });
      const gemini = await first.tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      assert.match(gemini.content, /status: complete/);
      assert.match(gemini.content, /provider: gemini:gemini-decision-1/);
      assert.deepEqual(await first.handlers.get("selectProvider")!({ provider: "jev" }), { provider: "jev", ok: true, instanceID: instance });
      const jev = await first.tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      assert.match(jev.content, /status: complete/);
      assert.match(jev.content, /provider: jev:/);
      assert.deepEqual(await first.handlers.get("selectProvider")!({ provider: "gemini" }), { provider: "gemini", ok: true, instanceID: instance });
      await dispose?.();

      const reloaded = makeContext(fixture.root, options);
      await plugin.setup(reloaded.context as never);
      const status = (await reloaded.handlers.get("status")!({})) as { provider: string; jev: { stored: boolean }; gemini: { stored: boolean } };
      assert.equal(status.provider, "gemini");
      assert.equal(status.jev.stored, true);
      assert.equal(status.gemini.stored, true);
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
  if (previousGemini !== undefined) process.env.GEMINI_API_KEY = previousGemini;
});

test("a stored key is auto-selected and another server instance observes the choice", async () => {
  const previous = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  const previousTypesafe = process.env.TYPESAFE_API_KEY;
  delete process.env.TYPESAFE_API_KEY;
  const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
  const restore = stubFetch({ decisions: (init) => {
    const body = JSON.parse(String(init?.body)) as { questions: { damaged?: unknown } };
    return new Response(JSON.stringify({ answers: body.questions.damaged
      ? { damaged: { type: "noul", noul: 0.9 } }
      : { relevant: { type: "noul", noul: 0.9 } } }), { status: 200 });
  } });
  const options: { decisionProvider: null; savedProvider?: "jev" | "gemini"; storedGeminiKey?: string } = { decisionProvider: null };
  try {
    const first = makeContext(fixture.root, options);
    const second = makeContext(fixture.root, options);
    await plugin.setup(first.context as never);
    await plugin.setup(second.context as never);
    const saved = await first.handlers.get("submitKey")!({ provider: "gemini", key: "test-gemini" }) as { ok: boolean };
    assert.equal(saved.ok, true);
    assert.deepEqual(first.stored, [{ integrationID: GEMINI_INTEGRATION_ID, key: "test-gemini" }]);
    assert.equal((await first.handlers.get("status")!({}) as { provider: string }).provider, "gemini");
    assert.equal((await first.handlers.get("selectProvider")!({ provider: "gemini" }) as { ok: boolean }).ok, true);
    assert.equal((await second.handlers.get("status")!({}) as { provider: string }).provider, "gemini");
    const result = await second.tools[0]!.execute({ query: "retryDelay" }, { sessionID: HEADLESS });
    assert.match(result.content, /provider: gemini:gemini-decision-1/);
    assert.match(result.content, /status: complete/);
  } finally {
    restore();
    if (previous !== undefined) process.env.GEMINI_API_KEY = previous;
    if (previousTypesafe !== undefined) process.env.TYPESAFE_API_KEY = previousTypesafe;
    await fixture.cleanup();
  }
});

test("startup auto-selection picks the first registered provider with a credential without a verification request", async () => {
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    let verifications = 0;
    const restore = stubFetch({
      models: () => { verifications += 1; return new Response("{}", { status: 200 }); },
      systemone: jevOk,
      decisions: () => {
        verifications += 1;
        return Response.json({ answers: { relevant: { type: "noul", noul: 0.9 } } });
      },
    });
    try {
      const options: { storedKey: string; storedGeminiKey: string; decisionProvider: null; savedProvider?: "jev" | "gemini" } = {
        storedKey: "jev-key", storedGeminiKey: "gemini-key", decisionProvider: null,
      };
      const { context, tools, handlers } = makeContext(fixture.root, options);
      await plugin.setup(context as never);
      const status = (await handlers.get("status")!({})) as { provider: string };
      assert.equal(status.provider, "jev");
      assert.equal(verifications, 0);
      const result = await tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      assert.match(result.content, /provider: jev:jev-test/);
      assert.match(result.content, /status: complete/);
      assert.equal(verifications, 0);
      const reloaded = makeContext(fixture.root, options);
      await plugin.setup(reloaded.context as never);
      const afterRestart = (await reloaded.handlers.get("status")!({})) as { provider: string };
      assert.equal(afterRestart.provider, "jev");
      assert.equal(verifications, 0);
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
});

test("a dead first credential falls back to the next provider during a search", async () => {
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({
      systemone: () => new Response("denied", { status: 401 }),
      decisions: (init) => {
        if (new Headers(init?.headers).get("x-goog-api-key") !== "gemini-key") {
          return new Response("denied", { status: 401 });
        }
        const { questions } = JSON.parse(String(init?.body));
        const question = questions.damaged ? "damaged" : "relevant";
        return Response.json({ answers: { [question]: { type: "noul", noul: 0.9 } } });
      },
    });
    try {
      const { context, tools, handlers } = makeContext(fixture.root, {
        storedKey: "dead-jev-key",
        storedGeminiKey: "gemini-key",
        decisionProvider: null,
      });
      await plugin.setup(context as never);
      const status = (await handlers.get("status")!({})) as { provider: string };
      assert.equal(status.provider, "jev");
      const result = await tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      assert.match(result.content, /provider: gemini:gemini-decision-1/);
      assert.match(result.content, /status: complete/);
      const after = (await handlers.get("status")!({})) as { provider: string };
      assert.equal(after.provider, "gemini");
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
});

test("startup with no credentials sends no verification and searches ask for selection", async () => {
  const previousGemini = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    let requests = 0;
    const restore = stubFetch({
      models: () => { requests += 1; return new Response("{}", { status: 200 }); },
      systemone: () => { requests += 1; return jevOk(); },
      decisions: () => { requests += 1; return Response.json({ answers: { relevant: { type: "noul", noul: 0.9 } } }); },
    });
    try {
      const { context, tools, handlers } = makeContext(fixture.root, { decisionProvider: null });
      await plugin.setup(context as never);
      const status = (await handlers.get("status")!({})) as { provider: string | null };
      assert.equal(status.provider, null);
      const result = await tools[0]!.execute({ query: "retryDelay" }, { sessionID: HEADLESS });
      assert.match(result.content, /Select Jev or Gemini/);
      assert.equal(requests, 0);
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
  if (previousGemini !== undefined) process.env.GEMINI_API_KEY = previousGemini;
});

test("a stored credential for another provider is used without a prompt when the selected provider has none", async () => {
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({
      decisions: () => Response.json({ answers: { damaged: { type: "noul", noul: 0.9 }, relevant: { type: "noul", noul: 0.9 } } }),
    });
    try {
      const { context, tools, handlers, emitted } = makeContext(fixture.root, {
        storedGeminiKey: "gemini-key",
        savedProvider: "jev",
        decisionProvider: null,
      });
      await plugin.setup(context as never);
      await handlers.get("attach")!({ sessions: [SESSION] });
      const result = await tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      assert.match(result.content, /provider: gemini:gemini-decision-1/);
      assert.match(result.content, /status: complete/);
      assert.equal(emitted.length, 0);
      const status = (await handlers.get("status")!({})) as { provider: string };
      assert.equal(status.provider, "gemini");
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
});

test("a stored selection is authoritative and never probes", async () => {
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    let requests = 0;
    const restore = stubFetch({
      models: () => { requests += 1; return new Response("{}", { status: 200 }); },
      decisions: () => { requests += 1; return Response.json({ answers: { damaged: { type: "noul", noul: 0.9 } } }); },
      systemone: (init) => {
        requests += 1;
        return new Headers(init?.headers).get("authorization") === "Bearer stored-jev-key"
          ? jevOk()
          : new Response("denied", { status: 401 });
      },
    });
    try {
      const { context, tools } = makeContext(fixture.root, {
        storedKey: "stored-jev-key",
        storedGeminiKey: "gemini-key",
        savedProvider: "jev",
        decisionProvider: null,
      });
      await plugin.setup(context as never);
      const result = await tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      assert.match(result.content, /provider: jev:jev-test/);
      assert.equal(requests, 1);
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
});

test("a credential stored after auto-selection does not re-steer the winner", async () => {
  const previousGemini = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({
      models: (init) => new Headers(init?.headers).get("authorization") === "Bearer new-jev-key"
        ? new Response("{}", { status: 200 })
        : new Response("denied", { status: 401 }),
      decisions: (init) => {
        if (new Headers(init?.headers).get("x-goog-api-key") !== "gemini-key") {
          return new Response("denied", { status: 401 });
        }
        const { questions } = JSON.parse(String(init?.body));
        const question = questions.damaged ? "damaged" : "relevant";
        return Response.json({ answers: { [question]: { type: "noul", noul: 0.9 } } });
      },
    });
    try {
      const { context, tools, handlers } = makeContext(fixture.root, {
        storedGeminiKey: "gemini-key",
        decisionProvider: null,
      });
      await plugin.setup(context as never);
      const status = (await handlers.get("status")!({})) as { provider: string };
      assert.equal(status.provider, "gemini");
      const saved = (await handlers.get("submitKey")!({ provider: "jev", key: "new-jev-key" })) as { ok: boolean };
      assert.equal(saved.ok, true);
      const afterStatus = (await handlers.get("status")!({})) as { provider: string };
      assert.equal(afterStatus.provider, "gemini");
      const result = await tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      assert.match(result.content, /provider: gemini:gemini-decision-1/);
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
  if (previousGemini !== undefined) process.env.GEMINI_API_KEY = previousGemini;
});

test("startup selection with a stored key does not wait on a provider request", async () => {
  const previousGemini = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({
      models: () => new Promise<Response>(() => {}),
      decisions: () => Response.json({ answers: { damaged: { type: "noul", noul: 0.9 }, relevant: { type: "noul", noul: 0.9 } } }),
    });
    try {
      const { context, tools } = makeContext(fixture.root, {
        storedGeminiKey: "gemini-key",
        decisionProvider: null,
      });
      const setupStarted = Date.now();
      await plugin.setup(context as never);
      assert.ok(Date.now() - setupStarted < 200);
      const result = await tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      assert.match(result.content, /provider: gemini:gemini-decision-1/);
      assert.match(result.content, /status: complete/);
    } finally {
      restore();
      await fixture.cleanup();
    }
  });
  if (previousGemini !== undefined) process.env.GEMINI_API_KEY = previousGemini;
});

test("a dead selected stored key falls through to Gemini and persists the switch", async () => {
  const previousGemini = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({
      systemone: () => new Response("denied", { status: 401 }),
      decisions: (init) => {
        const { questions } = JSON.parse(String(init?.body));
        const question = questions.damaged ? "damaged" : "relevant";
        return Response.json({ answers: { [question]: { type: "noul", noul: 0.9 } } });
      },
    });
    try {
      const options: { storedKey: string; storedGeminiKey: string; decisionProvider: null; savedProvider?: "jev" | "gemini" } = {
        storedKey: "jev-key",
        storedGeminiKey: "gemini-key",
        decisionProvider: null,
      };
      const { context, tools, handlers } = makeContext(fixture.root, options);
      await plugin.setup(context as never);
      const status = (await handlers.get("status")!({})) as { provider: string };
      assert.equal(status.provider, "jev");
      const result = await tools[0]!.execute({ query: "retryDelay" }, { sessionID: SESSION });
      assert.match(result.content, /provider: gemini:gemini-decision-1/);
      assert.match(result.content, /status: complete/);
      const after = (await handlers.get("status")!({})) as { provider: string };
      assert.equal(after.provider, "gemini");
    } finally {
      restore();
      if (previousGemini !== undefined) process.env.GEMINI_API_KEY = previousGemini;
      await fixture.cleanup();
    }
  });
  if (previousGemini !== undefined) process.env.GEMINI_API_KEY = previousGemini;
});

test("a selection stored during startup is not overwritten by auto-selection", async () => {
  const previousGemini = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  await withoutEnv(async () => {
    const fixture = await makeFixture({ "src/a.ts": "export const retryDelay = 1\n" });
    const restore = stubFetch({ decisions: () => Response.json({ answers: { damaged: { type: "noul", noul: 0.9 } } }) });
    let releaseStorage: () => void = () => {};
    const gate = new Promise<void>((resolve) => { releaseStorage = resolve; });
    try {
      const options: { storedGeminiKey: string; decisionProvider: null; savedProvider?: "jev" | "gemini" } = {
        storedGeminiKey: "gemini-key",
        decisionProvider: null,
      };
      const { context, handlers } = makeContext(fixture.root, options);
      context.storage.get = async () => {
        await gate;
        return options.savedProvider;
      };
      await plugin.setup(context as never);
      options.savedProvider = "jev";
      releaseStorage();
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(options.savedProvider, "jev");
      const status = (await handlers.get("status")!({})) as { provider: string };
      assert.equal(status.provider, "jev");
    } finally {
      releaseStorage();
      restore();
      await fixture.cleanup();
    }
  });
  if (previousGemini !== undefined) process.env.GEMINI_API_KEY = previousGemini;
});

test("activation failures keep the previous provider and a separately saved target key", async (t) => {
  const fixture = await makeFixture({});
  t.after(fixture.cleanup);
  const previous = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  t.after(() => { if (previous !== undefined) process.env.GEMINI_API_KEY = previous; });
  let verified = false;
  t.after(stubFetch({ decisions: () => verified
    ? Response.json({ answers: { damaged: { type: "noul", noul: 1 } } })
    : new Response("private provider response", { status: 403 }),
  }));
  const options = { savedProvider: "jev" as "jev" | "gemini", storedKey: "jev-credential", storedGeminiKey: "old-gemini-credential" };
  const { context, handlers, stored } = makeContext(fixture.root, options);
  t.after(await plugin.setup(context as never));
  const select = () => handlers.get("selectProvider")!({ provider: "gemini" }) as Promise<{ ok: boolean; error?: string }>;
  assert.match((await select()).error ?? "", /rejected/);
  assert.equal(options.savedProvider, "jev");

  verified = true;
  assert.deepEqual(await handlers.get("submitKey")!({ provider: "gemini", key: "new-gemini-credential" }), { ok: true });
  assert.equal(options.savedProvider, "jev");
  assert.deepEqual(stored, [{ integrationID: GEMINI_INTEGRATION_ID, key: "new-gemini-credential" }]);

  const set = context.storage.set;
  context.storage.set = async () => { throw new Error("private storage error"); };
  assert.match((await select()).error ?? "", /selection did not persist/);
  assert.equal(options.savedProvider, "jev");
  context.storage.set = async (key, value) => {
    await set(key, value);
    if (value === "gemini") throw new Error("write lost acknowledgement");
  };
  assert.match((await select()).error ?? "", /selection did not persist/);
  const status = await handlers.get("status")!({}) as { provider: string };
  assert.equal(status.provider, "jev");
  assert.equal(options.storedGeminiKey, "new-gemini-credential");
  assert.equal(options.storedKey, "jev-credential");
});
