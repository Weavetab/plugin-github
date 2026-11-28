# `@weavetab/plugin-github`

> Official [Weavetab](https://weavetab.dev) **browserless GitHub utility** — inspect repositories, pull raw source files or entire subdirectories without `git clone`, check pull requests, search issues, and fetch raw diffs **without launching a browser session or burning API quota**.

[![Trust: Official](https://img.shields.io/badge/trust-official-1e3a8a.svg?style=flat-square)](https://weavetab.dev)
[![Engine: Weavetab >=2.6.4](https://img.shields.io/badge/engine-weavetab_%3E%3D2.6.4-black.svg?style=flat-square)](https://weavetab.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)

---

## Why v2.0

- **Zero browser sessions**: Every tool and CLI command runs with `requiresSession: false` and requests no CDP permissions. Checking a PR or pulling reference files from another repo never spawns or attaches to Chrome.
- **Read repo subsystems without cloning**: `github_read` and `weavetab plugin use github get-files` fetch explicit file lists or entire directory prefixes (`--dir src/protocol --ext .ts --full`) directly from `raw.githubusercontent.com`.
- **Quota-free paths**: Raw file reads (`github_read`) and unified diffs (`github_diff`) bypass GitHub's 60 req/hr unauthenticated REST limit.

## Install

```bash
weavetab plugin add github
# or explicitly
weavetab plugin add @weavetab/plugin-github
```

---

## MCP Tools (All `requiresSession: false`)

1. **`github_analyze`** — Repo metadata, default branch, recursive file tree, and README preview (cached).
2. **`github_read`** — Fetch raw file or directory contents from `raw.githubusercontent.com`.
   - `repo` *(required)*: `owner/repo` or GitHub URL.
   - `paths`: Array of specific file paths.
   - `dir`: Directory prefix (e.g. `"src/protocol"`) to pull all text files under that folder.
   - `ext`: Optional extension filter when using `dir` (e.g. `[".ts", ".rs"]`).
   - `branch`: Explicit branch/tag.
   - `line_range`: `[start, end]` 1-indexed line slice.
   - `full`: `true` to lift the default 200-line preview cap up to 2000 lines.
   - `max_files`: Cap for `dir` reads (default `15`, max `40`).
3. **`github_issues`** — Inspect a single issue with comments or list/search repository issues.
4. **`github_pull_request`** — Inspect PR details, changed files, and comments, or list recent PRs.
5. **`github_diff`** — Fetch raw unified diffs or git patches directly from `github.com` (zero API quota).

---

## CLI Commands (All `requiresSession: false`)

```bash
# Grab specific files or a whole subsystem without cloning
weavetab plugin use github get-files --repo owner/repo --paths src/index.ts,src/codec.ts --full
weavetab plugin use github get-files --repo owner/repo --dir src/protocol --ext .ts,.rs --full

# Repo summary & file tree
weavetab plugin use github repo-summary --repo owner/repo

# Pull request diff (zero REST API quota)
weavetab plugin use github pr-diff --repo owner/repo --pull_number 42

# Issue search
weavetab plugin use github issue-search --repo owner/repo --query "rate limit" --limit 5
```

---

## Utilities (`/` Prompts & `@` Resources)

- **`/pr-review`** (`repo`, `pr`) — Structured security, performance, and regression PR review workflow.
- **`/issue-triage`** (`repo`, `issue`) — Root-cause diagnosis and fix-planning workflow.
- **`@github://ratelimit`** — Current GitHub REST API rate-limit budget.
- **`@github://repo/{owner}/{repo}`** — Cached repo overview, tree, and README (auto-listed in the `@` picker).

---

## Configuration

Stored in `~/.weavetab/plugins/@weavetab_plugin-github/config.json`:

| Key | Default | Meaning |
|---|---|---|
| `cacheTtlMs` | `1800000` (30 min) | How long `analyze` results stay cached. |
| `maxReadLines` | `200` | Default line cap when `full` is not set. |
| `defaultIssueLimit` | `5` | Default issue list limit. |
| `token` | `""` | Optional GitHub PAT (`GITHUB_TOKEN`), bumps REST quota to 5,000 req/hr. |

---

## Permissions

| Permission | Why |
|---|---|
| `config.read` / `config.write` | Read and persist isolated plugin settings. |
| `network.domains` | `api.github.com`, `raw.githubusercontent.com`, `github.com`. |
| `tools.add` | Registers the 5 browserless `github_*` MCP tools. |
| `commands.add` | Registers `repo-summary`, `get-files`, `pr-diff`, and `issue-search` CLI commands. |
| `prompts.add` | Registers `/pr-review` and `/issue-triage` prompts. |
| `resources.add` | Registers `@github://ratelimit` and `@github://repo/{owner}/{repo}` resources. |
