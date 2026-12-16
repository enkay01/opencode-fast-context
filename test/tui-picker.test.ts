import assert from "node:assert/strict";
import { test } from "node:test";
import { PROVIDERS } from "../src/providers/registry.ts";
import { pickerOptions } from "../src/tui-picker.ts";

test("picker rows derive from registry descriptors with the TUI display order", () => {
  assert.deepEqual(pickerOptions(), [
    { title: "Gemini Decisions", value: "gemini", description: "Google Gemini API key; Google receives bounded source excerpts" },
    { title: "Jev", value: "jev", description: "TypeSafe API key" },
  ]);
});

test("picker rows cover every registered provider exactly once", () => {
  const options = pickerOptions();
  assert.equal(options.length, PROVIDERS.length);
  const values = options.map((option) => option.value).sort();
  assert.deepEqual(values, PROVIDERS.map((provider) => provider.id).sort());
});
