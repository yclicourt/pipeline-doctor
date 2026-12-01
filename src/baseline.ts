import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { readTextFile } from "./files.js";
import type { BaselinedFinding, Finding } from "./types.js";

/**
 * Finding baseline (0.3.0).
 *
 * A baseline lets a team adopt the tool on a repo that already has
 * findings without either (a) failing every PR until the backlog is
 * empty or (b) silencing rules forever in the config. The baseline
 * records the findings that exist today; only NEW findings fail the
 * run. Known findings are still listed under "baselined" — the
 * baseline is a deferral, not an eraser.
 *
 * The key is a fingerprint, not file:line, so moving a finding down a
 * file does not resurrect it:
 *
 *   sha256(rule \0 file \0 detail-with-digits-normalized)
 *
 * Digits are normalized (`GHSA-…`, versions, counts) so a count that
 * changes from "2 uncommitted files" to "3" does not invalidate the
 * baseline; the rule keeps its identity. Line numbers are deliberately
 * NOT part of the key.
 */

const BASELINE_VERSION = 1;

export interface BaselineEntry {
  fingerprint: string;
  rule: string;
  file: string;
  detail: string;
}

export interface Baseline {
  version: number;
  findings: BaselineEntry[];
}

export class BaselineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaselineError";
  }
}

function normalizeDetail(detail: string): string {
  return detail.replace(/[0-9]+/g, "#");
}

export function fingerprintFinding(finding: Finding): string {
  return createHash("sha256")
    .update(finding.rule)
    .update("\0")
    .update(finding.file)
    .update("\0")
    .update(normalizeDetail(finding.detail))
    .digest("hex");
}

/**
 * Loads a baseline file. A missing or malformed baseline is a hard
 * error (exit 2): silently treating it as empty would resurrect every
 * known finding, and silently treating it as complete would hide new
 * ones.
 */
export function loadBaseline(path: string): Baseline {
  const read = readTextFile(path);
  if (!read.ok) {
    if (read.reason === "unreadable") {
      throw new BaselineError(
        `cannot read baseline ${path}: ${read.error ?? "unknown error"}`,
      );
    }
    if (read.reason === "too-large") {
      throw new BaselineError(
        `baseline ${path} is too large to be a pipeline-doctor baseline`,
      );
    }
    throw new BaselineError(
      `baseline ${path} is not a readable text file (${read.reason})`,
    );
  }
  let data: unknown;
  try {
    data = JSON.parse(read.text);
  } catch (error) {
    throw new BaselineError(
      `baseline ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (
    typeof data !== "object" ||
    data === null ||
    !Array.isArray((data as { findings?: unknown }).findings)
  ) {
    throw new BaselineError(
      `baseline ${path} must be a JSON object with a "findings" array`,
    );
  }
  const findings: BaselineEntry[] = [];
  for (const entry of (data as { findings: unknown[] }).findings) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof (entry as BaselineEntry).fingerprint !== "string" ||
      (entry as BaselineEntry).fingerprint.length === 0
    ) {
      throw new BaselineError(
        `baseline ${path} has an entry without a non-empty "fingerprint"`,
      );
    }
    const parsed = entry as Partial<BaselineEntry>;
    findings.push({
      fingerprint: parsed.fingerprint as string,
      rule: typeof parsed.rule === "string" ? parsed.rule : "",
      file: typeof parsed.file === "string" ? parsed.file : "",
      detail: typeof parsed.detail === "string" ? parsed.detail : "",
    });
  }
  return { version: BASELINE_VERSION, findings };
}

/** Fingerprints present in the baseline. */
export function baselineFingerprints(baseline: Baseline): Set<string> {
  return new Set(baseline.findings.map((entry) => entry.fingerprint));
}

/**
 * Splits findings into active and baselined, using the baseline's
 * fingerprint set. Returns the two groups in input order.
 */
export function splitByBaseline(
  findings: Finding[],
  known: Set<string>,
): { active: Finding[]; baselined: BaselinedFinding[] } {
  const active: Finding[] = [];
  const baselined: BaselinedFinding[] = [];
  for (const finding of findings) {
    const fingerprint = fingerprintFinding(finding);
    if (known.has(fingerprint)) {
      baselined.push({ ...finding, fingerprint });
    } else {
      active.push(finding);
    }
  }
  return { active, baselined };
}

/**
 * Writes a baseline from the findings of the current run. Deterministic
 * order (rule, file, detail) so the file diffs cleanly in git.
 */
export function writeBaseline(path: string, findings: Finding[]): number {
  const unique = new Map<string, BaselineEntry>();
  for (const finding of findings) {
    const fingerprint = fingerprintFinding(finding);
    if (unique.has(fingerprint)) continue;
    unique.set(fingerprint, {
      fingerprint,
      rule: finding.rule,
      file: finding.file,
      detail: finding.detail,
    });
  }
  const entries = [...unique.values()].sort(
    (a, b) =>
      a.rule.localeCompare(b.rule) ||
      a.file.localeCompare(b.file) ||
      a.detail.localeCompare(b.detail),
  );
  const document: Baseline = { version: BASELINE_VERSION, findings: entries };
  writeFileSync(path, JSON.stringify(document, null, 2) + "\n", "utf8");
  return entries.length;
}
