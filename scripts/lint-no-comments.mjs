#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const EXTENSIONS = new Map([
  [".ts", ts.ScriptKind.TS],
  [".tsx", ts.ScriptKind.TSX],
  [".mts", ts.ScriptKind.TS],
  [".cts", ts.ScriptKind.TS],
  [".js", ts.ScriptKind.JS],
  [".jsx", ts.ScriptKind.JSX],
  [".mjs", ts.ScriptKind.JS],
  [".cjs", ts.ScriptKind.JS],
]);

const IGNORED_DIRECTORIES = ["dist", "node_modules", "coverage"];
const MAX_BUFFER = 128 * 1024 * 1024;

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: MAX_BUFFER,
  });
}

function repositoryRoot(cwd) {
  return git(cwd, ["rev-parse", "--show-toplevel"]).trim();
}

function scopePaths(root, files) {
  if (files.length === 0) return ["."];
  return files.map((file) => {
    const absolute = resolve(root, file);
    const path = relative(root, absolute).split(sep).join("/");
    if (path === "") return ".";
    if (path === ".." || path.startsWith("../") || isAbsolute(relative(root, absolute))) {
      throw new Error(`Path is outside the repository: ${file}`);
    }
    return path;
  });
}

function isLintedFile(file) {
  const extension = file.slice(file.lastIndexOf("."));
  if (!EXTENSIONS.has(extension)) return false;
  return !IGNORED_DIRECTORIES.some((directory) => file.split("/").includes(directory));
}

function changedFiles(root, base, scopes) {
  const changes = git(root, [
    "diff",
    "--name-status",
    "-z",
    "--find-renames",
    base,
    "--",
    ...scopes,
  ]).split("\0").filter(Boolean);
  const files = new Map();
  let index = 0;
  while (index < changes.length) {
    const status = changes[index];
    const first = changes[index + 1];
    index += 2;
    if (status.startsWith("D")) continue;
    if (status.startsWith("R") || status.startsWith("C")) {
      files.set(changes[index], { baseFile: first, untracked: false });
      index += 1;
    } else {
      files.set(first, { baseFile: first, untracked: false });
    }
  }
  const untracked = git(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
    "--",
    ...scopes,
  ]).split("\0").filter(Boolean);
  for (const file of untracked) files.set(file, { baseFile: null, untracked: true });
  return [...files]
    .filter(([file]) => isLintedFile(file))
    .sort(([left], [right]) => left.localeCompare(right));
}

function addedLines(root, base, file) {
  const diff = git(root, [
    "diff",
    "--unified=0",
    "--no-color",
    "--no-ext-diff",
    "--no-renames",
    base,
    "--",
    file,
  ]);
  const lines = new Set();
  for (const match of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = Number(match[2] ?? 1);
    for (let line = start; line < start + count; line += 1) lines.add(line);
  }
  return lines;
}

function extractComments(source) {
  const text = source.text;
  const comments = new Map();

  const add = (ranges) => {
    for (const range of ranges ?? []) {
      if (range.kind !== ts.SyntaxKind.SingleLineCommentTrivia && range.kind !== ts.SyntaxKind.MultiLineCommentTrivia) {
        continue;
      }
      comments.set(`${range.pos}:${range.end}`, {
        pos: range.pos,
        end: range.end,
        kind: range.kind === ts.SyntaxKind.SingleLineCommentTrivia ? "line" : "block",
      });
    }
  };

  const visit = (node) => {
    add(ts.getLeadingCommentRanges(text, node.getFullStart()));
    add(ts.getTrailingCommentRanges(text, node.getEnd()));
    for (const child of node.getChildren(source)) visit(child);
  };

  visit(source);
  return [...comments.values()].sort((left, right) => left.pos - right.pos);
}

function readBaseText(root, base, file) {
  try {
    return git(root, ["show", `${base}:${file}`]);
  } catch {
    return null;
  }
}

function commentSignature(comment, text) {
  return `${comment.kind}:${text.slice(comment.pos, comment.end).replace(/\r\n/g, "\n")}`;
}

function newComments(source, baseText) {
  const current = extractComments(source);
  if (baseText === null) return current;
  const base = ts.createSourceFile(
    source.fileName,
    baseText,
    ts.ScriptTarget.Latest,
    true,
    EXTENSIONS.get(source.fileName.slice(source.fileName.lastIndexOf("."))),
  );
  const remaining = new Map();
  for (const comment of extractComments(base)) {
    const signature = commentSignature(comment, baseText);
    remaining.set(signature, (remaining.get(signature) ?? 0) + 1);
  }

  const added = [];
  for (const comment of current) {
    const signature = commentSignature(comment, source.text);
    const count = remaining.get(signature) ?? 0;
    if (count > 0) {
      remaining.set(signature, count - 1);
    } else {
      added.push(comment);
    }
  }
  return added;
}

function commentDiagnostics(text, file, additions, baseText) {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    EXTENSIONS.get(file.slice(file.lastIndexOf("."))),
  );
  const diagnostics = [];
  for (const comment of newComments(source, baseText)) {
    const start = source.getLineAndCharacterOfPosition(comment.pos);
    const end = source.getLineAndCharacterOfPosition(comment.end);
    let found = false;
    for (let line = start.line + 1; line <= end.line + 1; line += 1) {
      if (additions.has(line)) {
        found = true;
        break;
      }
    }
    if (!found) continue;
    diagnostics.push({
      file,
      line: start.line + 1,
      column: start.character + 1,
      kind: comment.kind,
    });
  }
  return diagnostics;
}

export async function lintNoComments({ cwd = process.cwd(), base = "main", files = [] } = {}) {
  const root = repositoryRoot(cwd);
  const scopes = scopePaths(root, files);
  git(root, ["rev-parse", "--verify", `${base}^{commit}`]);
  const mergeBase = git(root, ["merge-base", "HEAD", base]).trim();
  if (!mergeBase) throw new Error(`No merge base found for ${base}`);
  const diagnostics = [];

  for (const [file, { baseFile, untracked }] of changedFiles(root, mergeBase, scopes)) {
    const absolute = resolve(root, file);
    if (!(await lstat(absolute)).isFile()) continue;
    const text = await readFile(absolute, "utf8");
    const additions = untracked
      ? new Set(text.split("\n").map((_, index) => index + 1))
      : addedLines(root, mergeBase, file);
    if (additions.size === 0) continue;
    const baseText = untracked || baseFile === null ? null : readBaseText(root, mergeBase, baseFile);
    diagnostics.push(...commentDiagnostics(text, file, additions, baseText));
  }

  return diagnostics.sort((left, right) =>
    left.file.localeCompare(right.file) || left.line - right.line || left.column - right.column,
  );
}

export function formatDiagnostics(diagnostics) {
  const findings = diagnostics.map((diagnostic) =>
    `${diagnostic.file}:${diagnostic.line}:${diagnostic.column}: no-comments: Remove the comment or encode the constraint in code. Lint and TypeScript suppressions are not exempt.`,
  );
  const count = diagnostics.length === 1 ? "comment" : "comments";
  findings.push("", `Found ${diagnostics.length} new code ${count}.`);
  return findings.join("\n");
}

function usage() {
  return [
    "Usage: node scripts/lint-no-comments.mjs [--base <ref>] [files...]",
    "",
    "Reject comments added to TypeScript and JavaScript files relative to the merge base.",
    "The default base is main. Staged, unstaged, and untracked files are checked.",
  ].join("\n");
}

function parseArgs(args) {
  let base = process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : "main";
  const files = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--") {
      files.push(...args.slice(index + 1));
      break;
    }
    if (arg === "--base") {
      base = args[index + 1];
      index += 1;
      if (!base || base.startsWith("-")) throw new Error("--base requires a Git ref");
      continue;
    }
    if (arg.startsWith("--base=")) {
      base = arg.slice("--base=".length);
      if (!base) throw new Error("--base requires a Git ref");
      continue;
    }
    if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
    files.push(arg);
  }
  return { base, files };
}

export async function main(args = process.argv.slice(2)) {
  try {
    const options = parseArgs(args);
    if (options.help) {
      console.log(usage());
      return 0;
    }
    const diagnostics = await lintNoComments(options);
    if (diagnostics.length > 0) {
      console.error(formatDiagnostics(diagnostics));
      return 1;
    }
    console.log("No new code comments found.");
    return 0;
  } catch (error) {
    console.error(`no-comments: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await main();
}
