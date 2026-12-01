import { writeFileSync } from "node:fs";
import { basename, resolve, sep } from "node:path";
import {
  isMap,
  isSeq,
  parseDocument,
  type Node,
  type YAMLMap,
} from "yaml";
import { readTextFile } from "./files.js";
import { nodeLine, pairByKey } from "./checks/workflow-parse.js";
import type { Finding } from "./types.js";

/**
 * Mechanical fixes (0.3.0).
 *
 * `--fix` only rewrites things that have exactly one correct spelling.
 * Anything that needs judgement (which SHA to pin an action to, which
 * base image to use) is left to the human — rewriting it wrongly would
 * be worse than reporting it.
 *
 * Supported today:
 * - `hygiene/no-timeout` on GitHub Actions (`timeout-minutes: 10`)
 *   and GitLab CI (`timeout: 10 minutes`).
 * - `workflow/persist-credentials` on GitHub Actions
 *   (`with: { persist-credentials: false }` on the named checkout step).
 *
 * Files are parsed as YAML documents (comments and formatting survive
 * for untouched nodes) and only files that are actually CI definitions
 * are ever written: `.github/workflows/*.yml|yaml` and
 * `.gitlab-ci.yml`. A finding whose `file` points anywhere else is
 * ignored by the fixer, so a hostile report cannot turn `--fix` into an
 * arbitrary write.
 */

const GITHUB_TIMEOUT_MINUTES = 10;
const GITLAB_TIMEOUT = "10 minutes";

const GITHUB_WORKFLOW_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const GITLAB_PIPELINE = ".gitlab-ci.yml";

const FIXABLE_RULES = new Set([
  "hygiene/no-timeout",
  "workflow/persist-credentials",
]);

export interface FixOutcome {
  /** Findings fixed (one per applied edit). */
  applied: number;
  /** The findings that no longer apply after the rewrite. */
  fixed: Finding[];
  /** Repo-relative files actually rewritten. */
  files: string[];
  /** Human-readable notes, one per file. */
  notes: string[];
}

function resolveInside(
  targetDir: string,
  repoRelativePath: string,
): string | null {
  const absolute = resolve(targetDir, ...repoRelativePath.split("/"));
  const prefix = targetDir.endsWith(sep) ? targetDir : targetDir + sep;
  return absolute === targetDir || absolute.startsWith(prefix)
    ? absolute
    : null;
}

function findJobByLine(
  root: YAMLMap,
  text: string,
  line: number,
): YAMLMap | null {
  for (const pair of root.items) {
    if (nodeLine(text, pair.key as Node) !== line) continue;
    return isMap(pair.value) ? pair.value : null;
  }
  return null;
}

function fixGithubTimeout(
  root: YAMLMap,
  text: string,
  finding: Finding,
): boolean {
  const jobsPair = pairByKey(root, "jobs");
  if (!jobsPair || !isMap(jobsPair.value)) return false;
  for (const jobPair of jobsPair.value.items) {
    if (nodeLine(text, jobPair.key as Node) !== finding.line) continue;
    if (!isMap(jobPair.value)) return false;
    if (pairByKey(jobPair.value, "timeout-minutes") !== undefined) {
      return false;
    }
    jobPair.value.set("timeout-minutes", GITHUB_TIMEOUT_MINUTES);
    return true;
  }
  return false;
}

function fixGitlabTimeout(
  root: YAMLMap,
  text: string,
  finding: Finding,
): boolean {
  const job = findJobByLine(root, text, finding.line);
  if (job === null) return false;
  if (pairByKey(job, "timeout") !== undefined) return false;
  job.set("timeout", GITLAB_TIMEOUT);
  return true;
}

function fixPersistCredentials(
  root: YAMLMap,
  text: string,
  finding: Finding,
  createNode: (value: unknown) => unknown,
): boolean {
  const jobsPair = pairByKey(root, "jobs");
  if (!jobsPair || !isMap(jobsPair.value)) return false;
  for (const jobPair of jobsPair.value.items) {
    if (!isMap(jobPair.value)) continue;
    const stepsPair = pairByKey(jobPair.value, "steps");
    if (!stepsPair || !isSeq(stepsPair.value)) continue;
    for (const step of stepsPair.value.items) {
      if (!isMap(step)) continue;
      const usesPair = pairByKey(step, "uses");
      if (!usesPair || nodeLine(text, usesPair.value) !== finding.line) {
        continue;
      }
      const withPair = pairByKey(step, "with");
      if (withPair === undefined) {
        step.set(
          "with",
          createNode({ "persist-credentials": false }),
        );
        return true;
      }
      if (!isMap(withPair.value)) return false;
      withPair.value.set("persist-credentials", false);
      return true;
    }
  }
  return false;
}

/**
 * Applies the supported mechanical fixes for the given findings.
 * Never throws for an unreadable/unparseable file: it records a note
 * and leaves the file untouched.
 */
export function applyMechanicalFixes(
  targetDir: string,
  findings: Finding[],
  notes: string[] = [],
): FixOutcome {
  const outcome: FixOutcome = { applied: 0, fixed: [], files: [], notes };
  const byFile = new Map<string, Finding[]>();
  for (const finding of findings) {
    if (!FIXABLE_RULES.has(finding.rule)) continue;
    if (
      !GITHUB_WORKFLOW_RE.test(finding.file) &&
      finding.file !== GITLAB_PIPELINE
    ) {
      continue;
    }
    const list = byFile.get(finding.file) ?? [];
    list.push(finding);
    byFile.set(finding.file, list);
  }

  for (const [file, fileFindings] of byFile) {
    const absolute = resolveInside(targetDir, file);
    if (absolute === null) {
      notes.push(`pipeline-doctor: --fix skipped ${file}: outside the target directory`);
      continue;
    }
    const read = readTextFile(absolute);
    if (!read.ok) {
      notes.push(`pipeline-doctor: --fix skipped ${file}: could not read it (${read.reason})`);
      continue;
    }
    const doc = parseDocument(read.text);
    if (!doc.contents || !isMap(doc.contents)) {
      notes.push(`pipeline-doctor: --fix skipped ${file}: not a YAML mapping`);
      continue;
    }
    const isGitLab = file === GITLAB_PIPELINE;
    let appliedHere = 0;
    const fixedHere: Finding[] = [];
    for (const finding of fileFindings) {
      let fixed = false;
      if (isGitLab) {
        if (finding.rule === "hygiene/no-timeout") {
          fixed = fixGitlabTimeout(doc.contents, read.text, finding);
        }
      } else if (finding.rule === "hygiene/no-timeout") {
        fixed = fixGithubTimeout(doc.contents, read.text, finding);
      } else if (finding.rule === "workflow/persist-credentials") {
        fixed = fixPersistCredentials(
          doc.contents,
          read.text,
          finding,
          (value) => doc.createNode(value),
        );
      }
      if (fixed) {
        appliedHere++;
        fixedHere.push(finding);
      }
    }
    if (appliedHere === 0) continue;
    try {
      writeFileSync(absolute, doc.toString(), "utf8");
    } catch (error) {
      notes.push(
        `pipeline-doctor: --fix could not write ${basename(absolute)}: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    outcome.applied += appliedHere;
    outcome.fixed.push(...fixedHere);
    outcome.files.push(file);
  }

  return outcome;
}
