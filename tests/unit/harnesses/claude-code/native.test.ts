import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  failureResult,
  successResult,
} from "../../../../src/adapter-result.ts";
import {
  parseMarketplaceList,
  parsePluginList,
  readClaudeCodeState,
  runClaude,
} from "../../../../src/harnesses/claude-code/native.ts";
import {
  BOUNDED_EXECUTABLE,
  type ValidatorRun,
} from "../../../../src/validator.ts";
import { claudeCodeSandbox } from "../../../lib/harnesses/claude-code/package-fixture.ts";

function exited(stdout: string, code = 0): ValidatorRun {
  return {
    kind: "exited",
    code,
    stdout: { text: stdout, droppedBytes: 0 },
    stderr: { text: "", droppedBytes: 0 },
  };
}

void test("runClaude bounds the invocation and preserves the caller cwd", async (t) => {
  const sandbox = claudeCodeSandbox(t);
  const cwd = process.cwd();
  let workspace = "";
  const result = await runClaude(
    ["plugin", "list", "--json"],
    {
      root: sandbox.root,
      env: { ...sandbox.env, SUPERPOWERS_CLAUDE_CODE: "./tools/claude" },
    },
    async (argv, policy, env, receivedWorkspace, receivedCwd) => {
      workspace = receivedWorkspace;
      assert.deepEqual(argv, [
        join(cwd, "tools/claude"),
        "plugin",
        "list",
        "--json",
      ]);
      assert.equal(policy, BOUNDED_EXECUTABLE);
      assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
      assert.equal(env.CLAUDE_CONFIG_DIR, sandbox.env.CLAUDE_CONFIG_DIR);
      assert.equal(receivedCwd, cwd);
      assert.equal(existsSync(receivedWorkspace), true);
      return exited("[]\n");
    },
  );
  assert.equal(existsSync(workspace), false);
  assert.equal(result.outcome.ok, true);
  assert.equal(result.outcome.result?.stdout, "[]\n");
  assert.equal(result.outcome.operation, "claude-code-command");
});

void test("parsePluginList keeps documented fields and counts load errors", () => {
  assert.deepEqual(
    parsePluginList(
      JSON.stringify([
        {
          id: "superpowers@superpowers-manager",
          version: "6.4.1+manager.abc1234",
          scope: "user",
          enabled: true,
          installPath: "/c/p",
          errors: ["one", "two"],
          future: 1,
        },
        {
          id: "other@market",
          version: "1.0.0",
          scope: "project",
          enabled: false,
          installPath: "/c/q",
        },
      ]),
    ),
    [
      {
        id: "superpowers@superpowers-manager",
        version: "6.4.1+manager.abc1234",
        scope: "user",
        enabled: true,
        errorCount: 2,
      },
      {
        id: "other@market",
        version: "1.0.0",
        scope: "project",
        enabled: false,
        errorCount: 0,
      },
    ],
  );
});

// Shape of `claude plugin list --json` built-in entries, first seen in 2.1.332.
void test("parsePluginList accepts built-in entries that carry no installPath", () => {
  assert.deepEqual(
    parsePluginList(
      JSON.stringify([
        {
          id: "cc-plugin-agents-md@builtin",
          version: "unknown",
          scope: "user",
          enabled: true,
          hasUserConfig: true,
        },
        {
          id: "cc-plugin-privacy@builtin",
          version: "unknown",
          scope: "user",
          enabled: true,
        },
      ]),
    ),
    [
      {
        id: "cc-plugin-agents-md@builtin",
        version: "unknown",
        scope: "user",
        enabled: true,
        errorCount: 0,
      },
      {
        id: "cc-plugin-privacy@builtin",
        version: "unknown",
        scope: "user",
        enabled: true,
        errorCount: 0,
      },
    ],
  );
});

for (const [name, stdout] of [
  ["non-array output", '{"plugins":[]}'],
  ["banner before the array", "Checking plugins...\n[]"],
  ["duplicate key", '[{"id":"a@b","id":"c@d"}]'],
  ["non-object entry", "[null]"],
  ["missing id", '[{"version":"1.0.0","scope":"user","enabled":true}]'],
  ["missing version", '[{"id":"x@y","scope":"user","enabled":true}]'],
  ["missing scope", '[{"id":"x@y","version":"1.0.0","enabled":true}]'],
  [
    "string enabled",
    '[{"id":"x@y","version":"1.0.0","scope":"user","enabled":"true","installPath":"/p"}]',
  ],
  [
    "non-array errors",
    '[{"id":"x@y","version":"1.0.0","scope":"user","enabled":true,"installPath":"/p","errors":1}]',
  ],
] as const) {
  void test(`parsePluginList fails closed on ${name}`, () => {
    assert.throws(() => parsePluginList(stdout), /Claude Code plugin list/);
  });
}

void test("parseMarketplaceList maps absent path to null", () => {
  assert.deepEqual(
    parseMarketplaceList(
      '[{"name":"a","source":"directory","path":"/m"},{"name":"b","source":"github","repo":"o/r"}]',
    ),
    [
      { name: "a", source: "directory", path: "/m" },
      { name: "b", source: "github", path: null },
    ],
  );
});

for (const stdout of [
  '[{"name":1,"source":"directory"}]',
  '[{"name":"a","source":"directory","path":null}]',
  '[{"name":"a","source":"directory","path":"/one","path":"/two"}]',
]) {
  void test(`parseMarketplaceList rejects malformed entry ${stdout}`, () => {
    assert.throws(
      () => parseMarketplaceList(stdout),
      /Claude Code marketplace list/,
    );
  });
}

void test("readClaudeCodeState uses both native list commands", async (t) => {
  const sandbox = claudeCodeSandbox(t);
  const seen: string[] = [];
  const result = await readClaudeCodeState(sandbox.ctx, async (args) => {
    seen.push(args.join(" "));
    return successResult("claude-code-command", { stdout: "[]" }, []);
  });
  assert.deepEqual(result, { plugins: [], marketplaces: [] });
  assert.deepEqual(seen, [
    "plugin list --json",
    "plugin marketplace list --json",
  ]);
});

void test("readClaudeCodeState fails closed when either list command fails", async (t) => {
  const sandbox = claudeCodeSandbox(t);
  for (const failedCommand of ["list", "marketplace"])
    await assert.rejects(
      readClaudeCodeState(sandbox.ctx, async (args) =>
        args[1] === failedCommand
          ? failureResult(
              "claude-code-command",
              "nonzero-exit",
              "Claude Code command exited with status 1",
              [],
              [],
            )
          : successResult("claude-code-command", { stdout: "[]" }, []),
      ),
      /cannot inspect Claude Code plugin state/,
    );
});

void test("runClaude reports isolated workspace creation and callback failures", async (t) => {
  const sandbox = claudeCodeSandbox(t);
  const callback = await runClaude(
    [],
    { root: sandbox.root, env: { ...sandbox.env, TMPDIR: sandbox.root } },
    async () => {
      throw new Error("unsafe native cause\u001b");
    },
  );
  assert.equal(callback.outcome.ok, false);
  if (!callback.outcome.ok) {
    assert.equal(callback.outcome.operation, "claude-code-command");
    assert.equal(callback.outcome.error.code, "workspace-failed");
    assert.equal(
      callback.outcome.error.message,
      "cannot complete Claude Code command in its isolated workspace",
    );
  }

  const file = join(sandbox.root, "not-a-directory");
  mkdirSync(file);
  const creation = await runClaude([], {
    root: sandbox.root,
    env: { ...sandbox.env, TMPDIR: join(file, "missing", "child") },
  });
  assert.equal(creation.outcome.ok, false);
  if (!creation.outcome.ok)
    assert.equal(
      creation.outcome.error.message,
      "cannot create an isolated Claude Code command workspace",
    );
});
