import type { GithubRunContext, GithubReadArgs } from "./types.js";
import { getDetailedRepoContext, isGithubError } from "./repoContext.js";
import { loadRepoCache } from "./cache.js";
import { githubAnalyze } from "./analyze.js";

const BINARY_EXTS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "tiff",
  "pdf", "zip", "tar", "gz", "tgz", "7z", "rar",
  "wasm", "exe", "dll", "so", "dylib",
  "mp3", "mp4", "wav", "avi", "mov", "webm",
  "woff", "woff2", "ttf", "eot", "otf",
]);

const FULL_READ_MAX_LINES = 2000;
const DEFAULT_DIR_MAX_FILES = 15;
const HARD_DIR_MAX_FILES = 40;

function isBinaryPath(filePath: string): boolean {
  const ext = filePath.split(".").pop()?.toLowerCase();
  return ext ? BINARY_EXTS.has(ext) : false;
}

function normExt(ext: string): string {
  const clean = ext.trim().toLowerCase();
  return clean.startsWith(".") ? clean : `.${clean}`;
}

export async function githubRead(ctx: GithubRunContext, args: GithubReadArgs): Promise<any> {
  const repoCtx = await getDetailedRepoContext(ctx.session, args.repo);
  if (isGithubError(repoCtx)) return repoCtx;

  const { owner, repo } = repoCtx;

  let rawPaths = Array.isArray(args.paths)
    ? args.paths.filter((p) => typeof p === "string" && p.trim())
    : [];

  let branch = args.branch || repoCtx.branch;
  let tree: { path: string; type?: string }[] | null = null;
  let omittedFiles: string[] | undefined;
  let matchedTotal: number | undefined;

  if (args.dir !== undefined && args.dir !== null) {
    const cleanDir = args.dir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (cleanDir.includes("..") || cleanDir.includes("\0")) {
      return { error: "INVALID_PATH", message: "path traversal or null byte in dir" };
    }

    let cached = await loadRepoCache(owner, repo, ctx.store, ctx.cacheTtlMs);
    if (!cached) {
      const analyzed = await githubAnalyze(ctx, `${owner}/${repo}`);
      if (isGithubError(analyzed)) return analyzed;
      cached = analyzed;
    }

    if (!branch) branch = cached.default_branch;
    tree = cached.file_tree;

    const extSet =
      Array.isArray(args.ext) && args.ext.length > 0
        ? new Set(args.ext.filter((e) => typeof e === "string" && e.trim()).map(normExt))
        : null;

    const matched = cached.file_tree
      .filter((entry) => {
        if (entry.type && entry.type !== "blob") return false;
        if (cleanDir && entry.path !== cleanDir && !entry.path.startsWith(`${cleanDir}/`)) {
          return false;
        }
        if (isBinaryPath(entry.path)) return false;
        if (extSet) {
          const lower = entry.path.toLowerCase();
          for (const e of extSet) {
            if (lower.endsWith(e)) return true;
          }
          return false;
        }
        return true;
      })
      .map((entry) => entry.path);

    if (matched.length === 0) {
      return {
        error: "NO_FILES_MATCHED",
        message: `no readable text files found under '${cleanDir || "/"}' in ${owner}/${repo}`,
      };
    }

    const cap = Math.min(Math.max(Math.floor(args.max_files ?? DEFAULT_DIR_MAX_FILES), 1), HARD_DIR_MAX_FILES);
    matchedTotal = matched.length;
    if (matched.length > cap) {
      omittedFiles = matched.slice(cap);
    }
    rawPaths = [...rawPaths, ...matched.slice(0, cap)];
  }

  if (rawPaths.length === 0 && repoCtx.filePath) {
    rawPaths = [repoCtx.filePath];
  }

  if (rawPaths.length === 0) {
    return {
      error: "MISSING_PATHS",
      message: "github_read requires 'paths' or 'dir' (e.g. paths: ['src/index.ts'] or dir: 'src/protocol').",
    };
  }

  // dedupe preserving order
  rawPaths = Array.from(new Set(rawPaths));

  if (!branch) {
    const cached = await loadRepoCache(owner, repo, ctx.store, ctx.cacheTtlMs);
    if (cached) {
      branch = cached.default_branch;
      tree = cached.file_tree;
    } else {
      branch = "main";
    }
  }

  const lineCap = args.full ? FULL_READ_MAX_LINES : ctx.maxReadLines;
  const warnings: string[] = [];

  const files = await Promise.all(
    rawPaths.map(async (rawPath) => {
      const filePath = rawPath.replace(/\\/g, "/").replace(/^\/+/, "");
      if (filePath.includes("..") || filePath.includes("\0")) {
        return { path: rawPath, error: "INVALID_PATH", message: "path traversal or null bytes detected" };
      }

      if (tree && !tree.some((entry) => entry.path === filePath)) {
        warnings.push(`'${filePath}' not found in cached file tree; branch contents may differ.`);
      }

      if (isBinaryPath(filePath)) {
        return {
          path: filePath,
          branch: branch!,
          binary: true,
          message: "binary file omitted from text read",
        };
      }

      let targetBranch = branch!;
      const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${targetBranch}/${filePath}`;

      try {
        let res = await fetchWithTimeout(rawUrl, 10_000);

        if (!res.ok && res.status === 404 && !args.branch && !repoCtx.branch && branch === "main") {
          const altRes = await fetchWithTimeout(
            `https://raw.githubusercontent.com/${owner}/${repo}/master/${filePath}`,
            10_000
          );
          if (altRes.ok) {
            res = altRes;
            targetBranch = "master";
          }
        }

        if (!res.ok) {
          return { path: filePath, error: "FETCH_FAILED", status: res.status, message: res.statusText };
        }

        const text = await res.text();
        const lines = text.split("\n");
        const total_lines = lines.length;

        let content = text;
        let truncated = false;

        if (Array.isArray(args.line_range) && args.line_range.length === 2) {
          let start = Math.floor(args.line_range[0]!);
          let end = Math.floor(args.line_range[1]!);
          if (start > end) [start, end] = [end, start];
          start = Math.max(1, start);
          end = Math.min(total_lines, end);

          content = lines.slice(start - 1, end).join("\n");
          truncated = start > 1 || end < total_lines;
        } else if (total_lines > lineCap) {
          content = lines.slice(0, lineCap).join("\n");
          truncated = true;
        }

        return { path: filePath, branch: targetBranch, total_lines, truncated, content };
      } catch (err: any) {
        return { path: filePath, error: "FETCH_ERROR", message: err?.message };
      }
    })
  );

  return {
    owner,
    repo,
    branch,
    matched_total: matchedTotal,
    omitted_files: omittedFiles,
    warnings: warnings.length > 0 ? warnings : undefined,
    files,
  };
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}
