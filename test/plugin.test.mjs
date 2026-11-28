import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { createMockContext, simulateToolCall } from "@weavetab/sdk/testing";
import { runPreflight } from "@weavetab/sdk/preflight";

import plugin, {
  githubPlugin,
  getFilesCommand,
  repoSummaryCommand,
  prDiffCommand,
  issueSearchCommand,
  prReviewPrompt,
  issueTriagePrompt,
  githubRateLimitResource,
  githubRepoResource,
  runGithub,
  githubRead,
  githubDiff,
} from "../dist/index.js";
import { parseRepoSlug, parseDetailedUrl, isGithubError } from "../dist/repoContext.js";
import { parseDiffStats } from "../dist/diff.js";
import { getRateLimitStatus } from "../dist/rateLimiter.js";
import { loadRepoCache, saveRepoCache, listCachedRepos } from "../dist/cache.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf-8"));
const manifest = JSON.parse(readFileSync(join(__dirname, "..", "weavetab.json"), "utf-8"));

function makeMockContext() {
  const registeredTools = new Map();
  const ctx = createMockContext({ name: plugin.name });
  ctx.mcp.registerTool = (tool) => {
    registeredTools.set(tool.name, tool);
  };
  return { ctx, getTools: () => registeredTools, getTool: (name) => registeredTools.get(name) };
}

describe("@weavetab/plugin-github v2.0.0", () => {
  it("exposes a valid browserless v2.0.0 plugin definition", () => {
    assert.equal(githubPlugin, plugin);
    assert.equal(plugin.name, "@weavetab/plugin-github");
    assert.equal(plugin.version, "2.0.0");
    assert.equal(pkg.version, "2.0.0");
    assert.equal(typeof plugin.onLoad, "function");
    assert.equal(typeof plugin.onUnload, "function");
    assert.deepEqual(plugin.defaultConfig, {
      cacheTtlMs: 1800000,
      maxReadLines: 200,
      defaultIssueLimit: 5,
    });
    assert.equal(plugin.permissions.cdp, undefined, "v2.0 must not request CDP permissions");
  });

  it("ships a browserless utility manifest with 5 tools, 4 commands, 2 prompts, 2 resources", () => {
    assert.equal(manifest.name, "@weavetab/plugin-github");
    assert.ok(manifest.name.startsWith("@weavetab/plugin-"));
    assert.equal(manifest.entry, "dist/index.js");
    assert.equal(manifest.permissions.cdp, undefined);

    for (const [key, value] of Object.entries(manifest.permissions)) {
      if (value && typeof value === "object") {
        assert.equal(typeof value.reason, "string", `${key} reason must be a string`);
        assert.ok(value.reason.length >= 5, `${key} reason must be descriptive`);
      }
    }

    assert.equal(manifest.tools.length, 5);
    assert.deepEqual(
      manifest.tools.map((t) => t.name).sort(),
      ["github_analyze", "github_diff", "github_issues", "github_pull_request", "github_read"]
    );
    for (const t of manifest.tools) {
      assert.equal(t.requiresSession, false, `${t.name} must set requiresSession: false`);
    }

    assert.equal(manifest.commands.length, 4);
    assert.deepEqual(
      manifest.commands.map((c) => c.name).sort(),
      ["get-files", "issue-search", "pr-diff", "repo-summary"]
    );
    for (const c of manifest.commands) {
      assert.equal(c.requiresSession, false, `${c.name} must set requiresSession: false`);
      assert.equal(c.options, undefined, `${c.name} must use 'parameters', not 'options'`);
      assert.ok(c.parameters?.properties, `${c.name} must declare parameters`);
    }

    assert.equal(manifest.prompts.length, 2);
    assert.equal(manifest.resources.length, 2);
    assert.ok(manifest.resources.some((r) => r.uriTemplate === "github://repo/{owner}/{repo}"));
  });

  it("registers all 5 browserless tools with requiresSession: false", async () => {
    const { ctx, getTools, getTool } = makeMockContext();
    await plugin.onLoad(ctx);

    const tools = getTools();
    assert.equal(tools.size, 5);
    for (const tool of tools.values()) {
      assert.equal(tool.requiresSession, false, `${tool.name} must be browserless`);
    }

    const read = getTool("github_read");
    assert.ok(read.schema.paths);
    assert.ok(read.schema.dir);
    assert.ok(read.schema.ext);
    assert.ok(read.schema.full);
    assert.ok(read.schema.max_files);
  });

  it("exposes all 4 browserless CLI commands, 2 prompts, and 2 resources", async () => {
    assert.equal(repoSummaryCommand.requiresSession, false);
    assert.equal(getFilesCommand.requiresSession, false);
    assert.equal(prDiffCommand.requiresSession, false);
    assert.equal(issueSearchCommand.requiresSession, false);

    const prMsg = await prReviewPrompt.handler({ repo: "weavetab/mcp", pr: "42" }, createMockContext());
    assert.ok(String(prMsg).includes("PR #42"));

    const issueMsg = await issueTriagePrompt.handler({ repo: "weavetab/mcp", issue: "7" }, createMockContext());
    assert.ok(String(issueMsg).includes("issue #7"));

    const rlJson = await githubRateLimitResource.read("github://ratelimit", {}, createMockContext());
    const parsedRl = JSON.parse(String(rlJson));
    assert.equal(typeof parsedRl.remaining, "number");
  });

  it("parses 'owner/repo' shorthands and full GitHub URLs", () => {
    assert.deepEqual(parseRepoSlug("weavetab/plugin-github"), {
      owner: "weavetab",
      repo: "plugin-github",
    });
    assert.deepEqual(parseRepoSlug("https://github.com/weavetab/mcp/tree/main/docs"), {
      owner: "weavetab",
      repo: "mcp",
    });
    assert.equal(parseRepoSlug("not-a-repo"), null);
    assert.equal(parseRepoSlug(42), null);
    assert.equal(parseRepoSlug(null), null);
  });

  it("parses detailed route URLs into deep context objects", () => {
    assert.deepEqual(parseDetailedUrl("https://github.com/weavetab/mcp/pull/42/files"), {
      owner: "weavetab",
      repo: "mcp",
      section: "pull",
      pullNumber: 42,
    });
    assert.deepEqual(parseDetailedUrl("https://github.com/weavetab/mcp/blob/dev/src/tools/burst.ts"), {
      owner: "weavetab",
      repo: "mcp",
      section: "blob",
      branch: "dev",
      filePath: "src/tools/burst.ts",
    });
    assert.equal(parseDetailedUrl("https://google.com"), null);
  });

  it("parseDiffStats extracts files, additions, and deletions from unified diffs", () => {
    const sampleDiff = [
      "diff --git a/src/index.ts b/src/index.ts",
      "--- a/src/index.ts",
      "+++ b/src/index.ts",
      "-const old = 1;",
      "+const next = 2;",
      "+const extra = 3;",
    ].join("\n");

    const stats = parseDiffStats(sampleDiff);
    assert.deepEqual(stats.files_changed, ["src/index.ts"]);
    assert.equal(stats.additions, 2);
    assert.equal(stats.deletions, 1);
  });

  it("github_diff returns MISSING_TARGET when no target is supplied", async () => {
    const res = await githubDiff(
      { store: null, cacheTtlMs: 1000, maxReadLines: 200, defaultIssueLimit: 5 },
      { repo: "weavetab/mcp" }
    );
    assert.ok(isGithubError(res));
    assert.equal(res.error, "MISSING_TARGET");
  });

  it("github_read detects binary files without fetching text lines", async () => {
    const res = await githubRead(
      { store: null, cacheTtlMs: 1000, maxReadLines: 200, defaultIssueLimit: 5 },
      { repo: "weavetab/mcp", paths: ["logo.png", "icon.ico"] }
    );
    assert.equal(res.files.length, 2);
    assert.equal(res.files[0].binary, true);
    assert.equal(res.files[1].binary, true);
  });

  it("github_read rejects path traversal in dir and filters cached dir entries by ext", async () => {
    const bad = await githubRead(
      { store: null, cacheTtlMs: 1000, maxReadLines: 200, defaultIssueLimit: 5 },
      { repo: "weavetab/mcp", dir: "../secret" }
    );
    assert.equal(bad.error, "INVALID_PATH");

    const ctx = createMockContext();
    await saveRepoCache(
      {
        owner: "weavetab",
        repo: "proto",
        default_branch: "main",
        description: "test",
        language: "TypeScript",
        file_tree: [
          { path: "src/protocol/wire.ts", mode: "100644", type: "blob", sha: "1", url: "" },
          { path: "src/protocol/logo.png", mode: "100644", type: "blob", sha: "2", url: "" },
          { path: "README.md", mode: "100644", type: "blob", sha: "3", url: "" },
        ],
        readme_snippet: "# proto",
        analyzed_at: Date.now(),
      },
      ctx.storage,
      60_000
    );

    const noMatch = await githubRead(
      { store: ctx.storage, cacheTtlMs: 60_000, maxReadLines: 200, defaultIssueLimit: 5 },
      { repo: "weavetab/proto", dir: "src/protocol", ext: [".rs"] }
    );
    assert.equal(noMatch.error, "NO_FILES_MATCHED");
  });

  it("get-files CLI command splits comma-separated paths and runs browserless", async () => {
    const ctx = createMockContext();
    const res = await getFilesCommand.handler(
      { repo: "weavetab/mcp", paths: "logo.png, icon.ico" },
      ctx
    );
    assert.equal(res.files.length, 2);
    assert.equal(res.files[0].path, "logo.png");
    assert.equal(res.files[1].path, "icon.ico");
    assert.equal(res.files[0].binary, true);
  });

  it("supports TTL storage caching and @github://repo/{owner}/{repo} resource", async () => {
    const ctx = createMockContext();
    const mockRepo = {
      owner: "weavetab",
      repo: "mcp",
      default_branch: "main",
      description: "Weavetab MCP",
      language: "TypeScript",
      file_tree: [{ path: "README.md", mode: "100644", type: "blob", sha: "abc", url: "" }],
      readme_snippet: "# Weavetab",
      analyzed_at: Date.now(),
    };

    await saveRepoCache(mockRepo, ctx.storage, 5000);
    const cached = await loadRepoCache("weavetab", "mcp", ctx.storage, 5000);
    assert.equal(cached?.default_branch, "main");

    const raw = await githubRepoResource.read("github://repo/weavetab/mcp", { owner: "weavetab", repo: "mcp" }, ctx);
    const parsed = JSON.parse(String(raw));
    assert.equal(parsed.owner, "weavetab");
    assert.equal(parsed.repo, "mcp");

    const listed = await listCachedRepos(ctx.storage);
    assert.ok(Array.isArray(listed));
  });

  it("rate limiter status reports correct limits", () => {
    const status = getRateLimitStatus();
    assert.equal(typeof status.remaining, "number");
    assert.ok(status.limit === 60 || status.limit === 5000);
  });

  it("legacy runGithub still dispatches actions correctly", async () => {
    const res = await runGithub(
      { store: null, cacheTtlMs: 1000, maxReadLines: 200, defaultIssueLimit: 5 },
      { action: "read" }
    );
    assert.ok(isGithubError(res));
    assert.equal(res.error, "MISSING_PATHS");
  });

  it("supports SDK simulateToolCall harness", async () => {
    const { ctx, getTool } = makeMockContext();
    await plugin.onLoad(ctx);

    const diffTool = getTool("github_diff");
    const res = await simulateToolCall(diffTool, { repo: "weavetab/mcp" }, ctx);
    assert.ok(Array.isArray(res.content));
    const parsed = JSON.parse(res.content[0].text);
    assert.equal(parsed.error, "MISSING_TARGET");
  });

  it("passes official SDK 2.6.4 preflight verification with 0 errors", async () => {
    process.env.WEAVETAB_OFFICIAL_RELEASE = "1";
    const report = runPreflight(join(__dirname, ".."));
    assert.equal(report.success, true);
    assert.equal(report.errors.length, 0);
  });
});
