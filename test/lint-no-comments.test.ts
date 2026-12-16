import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { lintNoComments, main } from "../scripts/lint-no-comments.mjs";

const script = resolve("scripts/lint-no-comments.mjs");

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function repository(t) {
  const root = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "fast-context-no-comments-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  git(root, "init", "--initial-branch=main");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "user.name", "Lint Test");
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src", "kept.ts"), "// kept\nexport const kept = 1;\n");
  await writeFile(join(root, "src", "plain.ts"), 'export const plain = "https://example.test/a//b";\n');
  git(root, "add", ".");
  git(root, "commit", "-m", "baseline");
  return root;
}

async function write(root, file, text) {
  const path = join(root, file);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, text);
}

test("accepts unchanged comments and comment-like text in strings, templates, and regexes", async (t) => {
  const root = await repository(t);
  await write(root, "src/kept.ts", "// kept\nexport const kept = 2;\n");
  await write(
    root,
    "src/plain.ts",
    [
      'export const line = "// not a comment";',
      'export const block = "/* not a comment */";',
      "export const template = \x60// not a comment\x60;",
      "export const pattern = /[//]/;",
      'export const url = new URL("https://example.test/a//b");',
      "",
    ].join("\n"),
  );

  assert.deepEqual(await lintNoComments({ cwd: root }), []);
});

test("accepts an unchanged trailing comment when its code line changes", async (t) => {
  const root = await repository(t);
  await write(root, "src/trailing.ts", "export const value = 1; // kept\n");
  git(root, "add", ".");
  git(root, "commit", "-m", "add trailing comment");
  await write(root, "src/trailing.ts", "export const value = 2; // kept\n");

  assert.deepEqual(await lintNoComments({ cwd: root }), []);
});

test("reports an added duplicate of an existing comment", async (t) => {
  const root = await repository(t);
  await write(root, "src/kept.ts", "// kept\n// kept\nexport const kept = 2;\n");

  const diagnostics = await lintNoComments({ cwd: root });
  assert.deepEqual(diagnostics.map(({ file, line }) => ({ file, line })), [
    { file: "src/kept.ts", line: 2 },
  ]);
});

test("reports new line and block comments on tracked edits", async (t) => {
  const root = await repository(t);
  await write(
    root,
    "src/kept.ts",
    "// kept\nexport const kept = 2; // reason\n/* constraint */\nexport const other = 3;\n",
  );

  const diagnostics = await lintNoComments({ cwd: root });
  assert.deepEqual(diagnostics.map(({ file, line, kind }) => ({ file, line, kind })), [
    { file: "src/kept.ts", line: 2, kind: "line" },
    { file: "src/kept.ts", line: 3, kind: "block" },
  ]);
});

test("reports a multiline comment when an added line changes its range", async (t) => {
  const root = await repository(t);
  await write(root, "src/block.ts", "/* first\nsecond\n*/\nexport const value = 1;\n");
  git(root, "add", ".");
  git(root, "commit", "-m", "add block");
  await write(root, "src/block.ts", "/* first\ninserted\nsecond\n*/\nexport const value = 1;\n");

  const diagnostics = await lintNoComments({ cwd: root });
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].file, "src/block.ts");
  assert.equal(diagnostics[0].line, 1);
  assert.equal(diagnostics[0].kind, "block");
});

test("checks untracked source files and ignores generated and non-code files", async (t) => {
  const root = await repository(t);
  await write(root, "src/new.ts", "// new comment\nexport const value = 1;\n");
  await write(root, "dist/generated.js", "// generated\n");
  await write(root, "notes.md", "// prose marker\n");

  const diagnostics = await lintNoComments({ cwd: root });
  assert.deepEqual(diagnostics.map(({ file, line }) => ({ file, line })), [
    { file: "src/new.ts", line: 1 },
  ]);
});

test("reports lint and TypeScript suppression comments without exceptions", async (t) => {
  const root = await repository(t);
  await write(
    root,
    "src/plain.ts",
    [
      'export const plain = "value";',
      "// eslint-disable-next-line no-console",
      "console.log(plain);",
      "// @ts-expect-error",
      "const unsafe = plain.missing;",
      "",
    ].join("\n"),
  );

  const diagnostics = await lintNoComments({ cwd: root });
  assert.deepEqual(diagnostics.map(({ line, kind }) => ({ line, kind })), [
    { line: 2, kind: "line" },
    { line: 4, kind: "line" },
  ]);
});

test("accepts deleted comments", async (t) => {
  const root = await repository(t);
  await write(root, "src/kept.ts", "export const kept = 1;\n");
  assert.deepEqual(await lintNoComments({ cwd: root }), []);
});

test("limits the diff to caller-supplied files", async (t) => {
  const root = await repository(t);
  await write(root, "src/one.ts", "// one\n");
  await write(root, "src/two.ts", "// two\n");

  const diagnostics = await lintNoComments({ cwd: root, files: ["src/one.ts"] });
  assert.deepEqual(diagnostics.map(({ file }) => file), ["src/one.ts"]);
  assert.deepEqual(await lintNoComments({ cwd: root, files: ["."] }), [
    { file: "src/one.ts", line: 1, column: 1, kind: "line" },
    { file: "src/two.ts", line: 1, column: 1, kind: "line" },
  ]);
});

test("reports JSX comments without treating JSX text as a comment", async (t) => {
  const root = await repository(t);
  await write(
    root,
    "src/view.tsx",
    'export const view = <div>{"// text"}{/* reason */}</div>;\n',
  );

  const diagnostics = await lintNoComments({ cwd: root });
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].file, "src/view.tsx");
  assert.equal(diagnostics[0].kind, "block");
});

test("checks both staged and unstaged changes", async (t) => {
  const root = await repository(t);
  await write(root, "src/plain.ts", 'export const plain = "value";\n// staged\n');
  git(root, "add", "src/plain.ts");
  await write(root, "src/plain.ts", 'export const plain = "value";\n// staged\n/* unstaged */\n');

  const diagnostics = await lintNoComments({ cwd: root });
  assert.deepEqual(diagnostics.map(({ line }) => line), [2, 3]);
});

test("does not treat comments in a renamed file as new", async (t) => {
  const root = await repository(t);
  git(root, "mv", "src/kept.ts", "src/renamed.ts");
  assert.deepEqual(await lintNoComments({ cwd: root }), []);

  await write(root, "src/renamed.ts", "// kept\nexport const kept = 1;\n// new\n");
  const diagnostics = await lintNoComments({ cwd: root });
  assert.deepEqual(diagnostics.map(({ file, line }) => ({ file, line })), [
    { file: "src/renamed.ts", line: 3 },
  ]);
});

test("checks module extensions and JSDoc while allowing shebangs", async (t) => {
  const root = await repository(t);
  await write(root, "src/cli.mjs", "#!/usr/bin/env node\nexport const value = 1;\n");
  await write(root, "src/types.mts", "/** Public value. */\nexport const value: number = 1;\n");
  await write(root, "src/legacy.cjs", "// legacy\nexports.value = 1;\n");

  const diagnostics = await lintNoComments({ cwd: root });
  assert.deepEqual(diagnostics.map(({ file, line, kind }) => ({ file, line, kind })), [
    { file: "src/legacy.cjs", line: 1, kind: "line" },
    { file: "src/types.mts", line: 1, kind: "block" },
  ]);
});

test("uses the merge base of a custom base ref", async (t) => {
  const root = await repository(t);
  git(root, "tag", "release");
  git(root, "checkout", "-b", "feature");
  await write(root, "src/plain.ts", 'export const plain = "value";\n// feature\n');
  git(root, "add", ".");
  git(root, "commit", "-m", "feature");
  git(root, "checkout", "main");
  await write(root, "src/main-only.ts", "// main only\n");
  git(root, "add", ".");
  git(root, "commit", "-m", "main moves");
  git(root, "checkout", "feature");

  const diagnostics = await lintNoComments({ cwd: root, base: "release" });
  assert.deepEqual(diagnostics.map(({ file }) => file), ["src/plain.ts"]);
});

test("CLI fails with locations and does not print comment contents", async (t) => {
  const root = await repository(t);
  await write(root, "src/new.ts", "// sensitive reason\nexport const value = 1;\n");
  const result = spawnSync(process.execPath, [script, "--base", "main"], {
    cwd: root,
    encoding: "utf8",
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /src\/new\.ts:1:1: no-comments:/);
  assert.match(result.stderr, /Found 1 new code comment\./);
  assert.ok(!result.stderr.includes("sensitive reason"));
});

test("CLI reports invalid options and missing base refs", async (t) => {
  const root = await repository(t);
  const invalidOption = spawnSync(process.execPath, [script, "--unknown"], { cwd: root, encoding: "utf8" });
  assert.equal(invalidOption.status, 2);
  assert.match(invalidOption.stderr, /Unknown option/);

  const missingBase = spawnSync(process.execPath, [script, "--base", "missing"], { cwd: root, encoding: "utf8" });
  assert.equal(missingBase.status, 2);
  assert.match(missingBase.stderr, /missing/);
});

test("CLI help does not inspect the repository", async () => {
  const originalLog = console.log;
  const output = [];
  console.log = (...args) => output.push(args.join(" "));
  try {
    assert.equal(await main(["--help"]), 0);
  } finally {
    console.log = originalLog;
  }
  assert.match(output.join("\n"), /Usage: node scripts\/lint-no-comments\.mjs/);
});
