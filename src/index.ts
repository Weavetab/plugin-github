import {
  definePlugin,
  defineTool,
  defineCommand,
  definePrompt,
  defineResource,
  z,
  type PluginContext,
} from "@weavetab/sdk";
import type { GithubRunContext } from "./types.js";
import {
  runGithub,
  githubAnalyze,
  githubRead,
  githubIssues,
  githubPullRequest,
  githubGetPr,
  githubDiff,
  githubActiveTab,
} from "./github.js";
import { listCachedRepos, loadRepoCache } from "./cache.js";

export * from "./types.js";
export * from "./github.js";
export * from "./repoContext.js";
export * from "./rateLimiter.js";
export * from "./cache.js";

function makeRunContext(rawCtx: any, fallbackCtx?: PluginContext): GithubRunContext {
  const cfg = rawCtx?.config ?? fallbackCtx?.config ?? {};
  const store = rawCtx?.storage ?? fallbackCtx?.storage ?? null;
  return {
    session: undefined,
    store,
    cacheTtlMs: typeof cfg.cacheTtlMs === "number" ? cfg.cacheTtlMs : 1800000,
    maxReadLines: typeof cfg.maxReadLines === "number" ? cfg.maxReadLines : 200,
    defaultIssueLimit: typeof cfg.defaultIssueLimit === "number" ? cfg.defaultIssueLimit : 5,
    token: (typeof cfg.token === "string" && cfg.token) || process.env.GITHUB_TOKEN || undefined,
  };
}

function splitList(val: string | string[] | undefined): string[] | undefined {
  if (!val) return undefined;
  const arr = Array.isArray(val) ? val : val.split(",");
  const cleaned = arr.map((s) => s.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned : undefined;
}

function wrapText(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

export const repoSummaryCommand = defineCommand({
  name: "repo-summary",
  description: "Fetch repository metadata, default branch, file tree, and README snippet via CLI.",
  usage: "weavetab plugin use github repo-summary --repo <owner/repo>",
  requiresSession: false,
  schema: {
    repo: z.string().describe("Repository in 'owner/repo' format or full GitHub URL"),
  },
  handler: async (args: { repo: string }, ctx: any) => {
    return await githubAnalyze(makeRunContext(ctx), args.repo);
  },
});

export const getFilesCommand = defineCommand({
  name: "get-files",
  description: "Fetch raw file or directory contents from a GitHub repo without cloning or opening a browser.",
  usage: "weavetab plugin use github get-files --repo <owner/repo> (--paths <a,b> | --dir <folder>) [--full]",
  requiresSession: false,
  schema: {
    repo: z.string().describe("Repository in 'owner/repo' format or full GitHub URL"),
    paths: z.union([z.string(), z.array(z.string())]).optional().describe("Comma-separated file paths or array"),
    dir: z.string().optional().describe("Directory prefix to fetch all text files from (e.g. 'src/protocol')"),
    ext: z.union([z.string(), z.array(z.string())]).optional().describe("Filter extensions when using --dir (e.g. '.ts,.rs')"),
    branch: z.string().optional().describe("Branch or tag (defaults to repo default branch)"),
    full: z.boolean().optional().describe("Return full files up to 2000 lines instead of 200-line preview"),
    max_files: z.number().optional().describe("Max files when using --dir (default 15, max 40)"),
  },
  handler: async (args: any, ctx: any) => {
    return await githubRead(makeRunContext(ctx), {
      repo: args.repo,
      paths: splitList(args.paths),
      dir: args.dir,
      ext: splitList(args.ext),
      branch: args.branch,
      full: Boolean(args.full),
      max_files: args.max_files ? Number(args.max_files) : undefined,
    });
  },
});

export const prDiffCommand = defineCommand({
  name: "pr-diff",
  description: "Fetch unified diff and stats for a pull request directly from GitHub without API quota.",
  usage: "weavetab plugin use github pr-diff --repo <owner/repo> --pull_number <n>",
  requiresSession: false,
  schema: {
    repo: z.string().describe("Repository in 'owner/repo' format"),
    pull_number: z.number().describe("Pull request number"),
  },
  handler: async (args: { repo: string; pull_number: number }, ctx: any) => {
    return await githubDiff(makeRunContext(ctx), {
      repo: args.repo,
      pull_number: Number(args.pull_number),
      format: "diff",
    });
  },
});

export const issueSearchCommand = defineCommand({
  name: "issue-search",
  description: "Search open or closed repository issues by keyword directly via CLI.",
  usage: "weavetab plugin use github issue-search --repo <owner/repo> --query <text>",
  requiresSession: false,
  schema: {
    repo: z.string().describe("Repository in 'owner/repo' format"),
    query: z.string().describe("Keywords to search"),
    limit: z.number().optional().describe("Max issues to return (default 5)"),
  },
  handler: async (args: { repo: string; query: string; limit?: number }, ctx: any) => {
    return await githubIssues(makeRunContext(ctx), {
      repo: args.repo,
      search: args.query,
      limit: args.limit ?? 5,
    });
  },
});

export const prReviewPrompt = definePrompt({
  name: "pr-review",
  description: "Structured pull request review prompt for security, performance, and regression analysis.",
  arguments: {
    repo: z.string().describe("Repository in owner/repo format"),
    pr: z.string().describe("Pull request number"),
  },
  handler: async ({ repo, pr }: { repo: string; pr: string }) =>
    `Review PR #${pr} in ${repo}. Call \`github_diff\` with \`repo: "${repo}", pull_number: ${pr}\`, then audit for security flaws, edge-case regressions, and breaking API changes.`,
});

export const issueTriagePrompt = definePrompt({
  name: "issue-triage",
  description: "Structured issue triage prompt to diagnose root cause and plan implementation.",
  arguments: {
    repo: z.string().describe("Repository in owner/repo format"),
    issue: z.string().describe("Issue number"),
  },
  handler: async ({ repo, issue }: { repo: string; issue: string }) =>
    `Triage issue #${issue} in ${repo}. Call \`github_issues\` with \`repo: "${repo}", number: ${issue}\` to inspect problem description and comments, identify target files, and plan the fix.`,
});

export const githubRateLimitResource = defineResource({
  name: "github-ratelimit",
  uri: "github://ratelimit",
  description: "Current GitHub REST API rate-limit budget and quota status.",
  mimeType: "application/json",
  read: async () => {
    const { getRateLimitStatus } = await import("./rateLimiter.js");
    return JSON.stringify(getRateLimitStatus(), null, 2);
  },
});

export const githubRepoResource = defineResource({
  name: "github-repo",
  uriTemplate: "github://repo/{owner}/{repo}",
  description: "Cached repository overview, default branch, file tree, and README snippet.",
  mimeType: "application/json",
  list: async (ctx) => {
    const repos = await listCachedRepos(ctx.storage);
    return repos.map(({ owner, repo }) => ({
      uri: `github://repo/${owner}/${repo}`,
      name: `${owner}/${repo}`,
      description: `Cached GitHub snapshot for ${owner}/${repo}`,
      mimeType: "application/json",
    }));
  },
  read: async (_uri, vars, ctx) => {
    const owner = String(vars.owner || "");
    const repo = String(vars.repo || "");
    const runCtx = makeRunContext(ctx);
    const cached = await loadRepoCache(owner, repo, runCtx.store, runCtx.cacheTtlMs);
    if (cached) return JSON.stringify(cached, null, 2);
    const fresh = await githubAnalyze(runCtx, `${owner}/${repo}`);
    return JSON.stringify(fresh, null, 2);
  },
});

export const githubPlugin = definePlugin({
  name: "@weavetab/plugin-github",
  version: "2.0.0",
  description:
    "Official Weavetab GitHub utility — browserless repository analysis, raw file and directory reads, issues, pull requests, diffs, and CLI commands without launching a browser or burning API quota.",
  instructions:
    "Browserless GitHub utility (never opens a browser session). Always pass 'repo' as 'owner/repo' or a GitHub URL. Use github_read (with 'paths' or 'dir' + 'full: true') or `weavetab plugin use github get-files` to grab source files from any repo without cloning. Prefer github_read and github_diff over REST calls to save API quota.",
  defaultConfig: {
    cacheTtlMs: 1800000,
    maxReadLines: 200,
    defaultIssueLimit: 5,
  },
  permissions: {
    config: {
      read: true,
      write: true,
      reason: "Read and persist isolated plugin settings.",
    },
    network: {
      domains: ["api.github.com", "raw.githubusercontent.com", "github.com"],
      reason: "Fetches repository metadata, issues, PRs, raw files, and diffs from GitHub.",
    },
    tools: {
      add: true,
      reason: "Registers the 5 browserless github_* MCP tools.",
    },
    commands: {
      add: true,
      reason: "Registers repo-summary, get-files, pr-diff, and issue-search CLI commands.",
    },
    prompts: {
      add: true,
      reason: "Registers /pr-review and /issue-triage prompts.",
    },
    resources: {
      add: true,
      reason: "Registers @github://ratelimit and @github://repo/{owner}/{repo} resources.",
    },
  },
  commands: [repoSummaryCommand, getFilesCommand, prDiffCommand, issueSearchCommand],
  prompts: [prReviewPrompt, issueTriagePrompt],
  resources: [githubRateLimitResource, githubRepoResource],

  async onLoad(ctx: PluginContext): Promise<void> {
    ctx.mcp.registerTool(
      defineTool({
        name: "github_analyze",
        description:
          "Browserless repository reconnaissance: metadata, default branch, recursive file tree, and README preview. Cached in isolated storage.",
        requiresSession: false,
        schema: {
          repo: z.string().describe("Repository in 'owner/repo' format or GitHub URL."),
        },
        handler: async (args: { repo: string }, rawCtx: any) => {
          const res = await githubAnalyze(makeRunContext(rawCtx, ctx), args.repo);
          return wrapText(res);
        },
      })
    );

    ctx.mcp.registerTool(
      defineTool({
        name: "github_read",
        description:
          "Fetch raw file or directory contents from raw.githubusercontent.com without cloning the repo or opening a browser. Supports explicit paths, directory prefixes ('dir'), extension filters, and full-file mode.",
        requiresSession: false,
        schema: {
          repo: z.string().describe("Repository in 'owner/repo' format or GitHub URL."),
          paths: z.array(z.string()).optional().describe("Specific file paths relative to repo root."),
          dir: z.string().optional().describe("Directory prefix to fetch all text files from (e.g. 'src/protocol')."),
          ext: z.array(z.string()).optional().describe("Optional extension filter when using 'dir' (e.g. ['.ts', '.rs'])."),
          branch: z.string().optional().describe("Target branch or tag (defaults to cached default branch or 'main')."),
          line_range: z.array(z.number()).optional().describe("Optional [start, end] 1-indexed line slice."),
          full: z.boolean().optional().describe("Return full file contents up to 2000 lines instead of default 200-line preview."),
          max_files: z.number().optional().describe("Max files to fetch when using 'dir' (default 15, max 40)."),
        },
        handler: async (args: any, rawCtx: any) => {
          const res = await githubRead(makeRunContext(rawCtx, ctx), args);
          return wrapText(res);
        },
      })
    );

    ctx.mcp.registerTool(
      defineTool({
        name: "github_issues",
        description: "Inspect a single issue with comments or list/search repository issues without opening a browser.",
        requiresSession: false,
        schema: {
          repo: z.string().describe("Repository in 'owner/repo' format or GitHub URL."),
          number: z.number().optional().describe("Specific issue number to fetch with timeline comments."),
          search: z.string().optional().describe("Search query string for repository issues."),
          labels: z.array(z.string()).optional().describe("Filter by label names."),
          state: z.enum(["open", "closed", "all"]).optional().describe("Issue state filter."),
          limit: z.number().optional().describe("Max issues to return (default 5)."),
        },
        handler: async (args: any, rawCtx: any) => {
          const res = await githubIssues(makeRunContext(rawCtx, ctx), args);
          return wrapText(res);
        },
      })
    );

    ctx.mcp.registerTool(
      defineTool({
        name: "github_pull_request",
        description: "Inspect a pull request (changed files, diff stats, comments) or list recent pull requests without opening a browser.",
        requiresSession: false,
        schema: {
          repo: z.string().describe("Repository in 'owner/repo' format or GitHub URL."),
          number: z.number().optional().describe("Specific pull request number."),
          state: z.enum(["open", "closed", "all"]).optional().describe("PR state filter."),
          limit: z.number().optional().describe("Max PRs to return when listing (default 10)."),
        },
        handler: async (args: any, rawCtx: any) => {
          const res = await githubPullRequest(makeRunContext(rawCtx, ctx), args);
          return wrapText(res);
        },
      })
    );

    ctx.mcp.registerTool(
      defineTool({
        name: "github_diff",
        description:
          "Fetch raw unified diffs or git patches directly from github.com with zero REST API quota and no browser session.",
        requiresSession: false,
        schema: {
          repo: z.string().describe("Repository in 'owner/repo' format or GitHub URL."),
          pull_number: z.number().optional().describe("Pull request number to fetch diff for."),
          commit_sha: z.string().optional().describe("Commit SHA to fetch diff for."),
          base: z.string().optional().describe("Base branch or commit for compare diff."),
          head: z.string().optional().describe("Head branch or commit for compare diff."),
          format: z.enum(["diff", "patch"]).optional().describe("Output format: 'diff' or 'patch'."),
        },
        handler: async (args: any, rawCtx: any) => {
          const res = await githubDiff(makeRunContext(rawCtx, ctx), args);
          return wrapText(res);
        },
      })
    );

    ctx.logger?.info("github utility loaded");
  },

  async onUnload(ctx: PluginContext): Promise<void> {
    ctx.logger?.info("github utility unloaded");
  },
});

export default githubPlugin;
export const plugin = githubPlugin;
