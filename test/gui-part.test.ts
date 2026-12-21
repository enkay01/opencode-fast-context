import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(path, "utf8");

test("the Desktop GUI part is exported, packed, and points at a real manifest", () => {
  const pkg = JSON.parse(read("package.json")) as {
    exports: Record<string, unknown>;
    files: string[];
  };
  assert.equal(pkg.exports["./gui-experimental"], "./gui/plugin.toml");
  assert.ok(pkg.files.includes("gui"));
  assert.ok(existsSync("gui/plugin.toml"));
  assert.ok(existsSync("gui/init.ts"));
});

test("the Desktop GUI manifest identifies the Fast Context plugin", () => {
  const manifest = read("gui/plugin.toml");
  assert.match(manifest, /^id = "fast-context"$/m);
  assert.match(manifest, /^contract = "\d+\.\d+"$/m);
  assert.match(manifest, /^entry = "init\.ts"$/m);
  assert.match(manifest, /capabilities = \[.*"server-rpc".*\]/);
});

test("the Desktop GUI calls only the registered Fast Context RPC methods", () => {
  const source = read("gui/init.ts");
  assert.match(source, /defineWindow/);
  const methods = [...source.matchAll(/call\("([^"]+)"/g)].map((match) => match[1]);
  assert.ok(methods.length > 0);
  for (const method of methods) {
    assert.ok(
      ["status", "selectProvider", "submitKey", "attach", "acknowledge", "cancel", "credentialRevoked", "detach"].includes(method!),
      `unknown RPC method: ${method}`,
    );
  }
});
