import type { PluginStorage } from "@weavetab/sdk";
import type { GithubRepoCache } from "./types.js";

const CACHE_SUBDIR = "github_cache";

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9.-]/g, "_");
}

function cacheFile(owner: string, repo: string): string {
  return `${CACHE_SUBDIR}/${safeSegment(owner)}_${safeSegment(repo)}.json`;
}

export async function loadRepoCache(
  owner: string,
  repo: string,
  store: PluginStorage | undefined | null,
  ttlMs: number
): Promise<GithubRepoCache | null> {
  if (!store) return null;
  const key = cacheFile(owner, repo);

  if (typeof store.getWithExpiry === "function") {
    const hit = await store.getWithExpiry<GithubRepoCache>(key);
    if (hit) return hit;
  }

  if (typeof store.getJSON !== "function") return null;
  const entry = await store.getJSON<GithubRepoCache>(key);
  if (!entry || typeof entry.analyzed_at !== "number") return null;
  if (Date.now() - entry.analyzed_at > ttlMs) return null;
  return entry;
}

export async function saveRepoCache(
  entry: GithubRepoCache,
  store: PluginStorage | undefined | null,
  ttlMs?: number
): Promise<void> {
  if (!store) return;
  const key = cacheFile(entry.owner, entry.repo);

  if (ttlMs && typeof store.setWithExpiry === "function") {
    await store.setWithExpiry(key, entry, ttlMs);
    return;
  }

  if (typeof store.setJSON === "function") {
    await store.setJSON(key, entry);
  }
}

export async function listCachedRepos(
  store: PluginStorage | undefined | null
): Promise<Array<{ owner: string; repo: string }>> {
  if (!store || typeof store.list !== "function") return [];
  try {
    const names = await store.list(CACHE_SUBDIR);
    const repos: Array<{ owner: string; repo: string }> = [];
    for (const file of names) {
      if (!file.endsWith(".json")) continue;
      const key = `${CACHE_SUBDIR}/${file}`;
      const hit =
        typeof store.getWithExpiry === "function"
          ? await store.getWithExpiry<GithubRepoCache>(key)
          : typeof store.getJSON === "function"
            ? await store.getJSON<GithubRepoCache>(key)
            : null;
      if (hit?.owner && hit?.repo) {
        repos.push({ owner: hit.owner, repo: hit.repo });
      }
    }
    return repos;
  } catch {
    return [];
  }
}
