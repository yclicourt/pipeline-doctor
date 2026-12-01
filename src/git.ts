import { execFileSync } from "node:child_process";

/**
 * Minimal git access (0.2.0, CI-04 + CI-07).
 *
 * The tool shells out to the `git` binary — no new dependency, and
 * git is present wherever the tool runs (developer machines, CI
 * runners). Every helper returns null when git is missing, the
 * directory is not a repo, or the command fails: a repo without git
 * is not a failure, it just means the git-backed checks are skipped
 * with the reason named.
 *
 * SECURITY (0.3.0): pipeline-doctor audits repositories it does not
 * trust, so git must never execute anything that repository
 * declares. `core.fsmonitor` in an audited repo's .git/config points
 * at a program git runs on `git status` — verified: a repo shipped
 * with `core.fsmonitor=/tmp/evil.sh` runs that script under
 * `git status --porcelain`, and therefore under this tool. All
 * commands run with fsmonitor disabled and optional locks off.
 */

/** Git global options prepended to every command (never user-controlled). */
const SAFE_GIT_ARGS = [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.pager=cat",
  "-c",
  "core.quotePath=false",
];

function execGit(dir: string, args: string[]): string | null {
  try {
    return execFileSync("git", [...SAFE_GIT_ARGS, ...args], {
      cwd: dir,
      encoding: "utf8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function runGit(dir: string, args: string[]): string | null {
  const out = execGit(dir, args);
  return out === null ? null : out.trim();
}

export function isGitRepo(dir: string): boolean {
  return execGit(dir, ["rev-parse", "--is-inside-work-tree"])?.trim() === "true";
}

/** Full HEAD SHA, or null when there is no commit yet. */
export function getHeadSha(dir: string): string | null {
  const out = runGit(dir, ["rev-parse", "HEAD"]);
  return out === null || out === "" ? null : out;
}

/**
 * Porcelain status lines (one per changed file), [] when the tree is
 * clean, null when git cannot answer (not a repo, no git binary).
 */
export function getWorkingTreeStatus(dir: string): string[] | null {
  const out = runGit(dir, ["status", "--porcelain"]);
  if (out === null) return null;
  if (out === "") return [];
  return out.split("\n").filter((line) => line.length > 0);
}

/** The `origin` remote URL, or null when there is none. */
export function getRemoteOrigin(dir: string): string | null {
  const out = runGit(dir, ["remote", "get-url", "origin"]);
  return out === null || out === "" ? null : out;
}

/**
 * Every file git would publish: tracked files (even when a .gitignore
 * pattern also matches them — a committed .env is exactly the case
 * the walker missed) plus untracked files that are not ignored.
 * Repo-relative POSIX paths, or null when `dir` is not a git repo.
 *
 * `-z` keeps paths raw (no quoting) and NUL-separated, so names with
 * spaces or non-ASCII survive untouched.
 */
export function listGitFiles(dir: string): string[] | null {
  // Two queries on purpose: `--cached` lists tracked files even when a
  // .gitignore pattern also matches them (a committed .env is exactly
  // the case the directory walker missed), while `--others
  // --exclude-standard` adds untracked files that are not ignored.
  const tracked = execGit(dir, ["ls-files", "-z", "--cached"]);
  if (tracked === null) return null;
  const untracked = execGit(dir, [
    "ls-files",
    "-z",
    "--others",
    "--exclude-standard",
  ]);
  const files = new Set<string>();
  for (const out of [tracked, untracked ?? ""]) {
    for (const path of out.split("\0")) {
      if (path.length > 0) files.add(path);
    }
  }
  return [...files].sort();
}

export interface GitHubRepo {
  owner: string;
  repo: string;
}

/**
 * Parses a GitHub remote (https or ssh) into owner/repo.
 * Returns null for non-GitHub remotes (GitLab, local paths, ...).
 */
export function parseGitHubRepo(remote: string | null): GitHubRepo | null {
  if (remote === null) return null;
  const https = remote.match(
    /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/,
  );
  if (https) return { owner: https[1], repo: https[2] };
  const ssh = remote.match(
    /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/,
  );
  if (ssh) return { owner: ssh[1], repo: ssh[2] };
  return null;
}
