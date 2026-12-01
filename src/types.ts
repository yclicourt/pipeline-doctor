export type Severity = "error" | "warning";

export type CheckFamily =
  | "workflow"
  | "secrets"
  | "deps"
  | "hygiene"
  | "ci"
  | "deploy";

export const CHECK_FAMILIES: CheckFamily[] = [
  "workflow",
  "secrets",
  "deps",
  "hygiene",
  "ci",
  "deploy",
];

export interface Finding {
  rule: string;
  severity: Severity;
  file: string;
  line: number;
  detail: string;
  fix: string;
  /**
   * Advisory identifier for findings that can be silenced by id
   * (`deps/vulnerability` carries the GHSA/CVE id). An `ignore` entry
   * with an `id` only silences findings with that exact id, so one
   * advisory can be waived without blinding the whole lockfile.
   */
  vulnId?: string;
}

export interface IgnoredFinding extends Finding {
  reason: string;
}

/**
 * A finding that exists in the repo's baseline file: it is known and
 * accepted, so it does not change the exit code. It is still listed,
 * because "new findings only" is a view, not an eraser.
 */
export interface BaselinedFinding extends Finding {
  fingerprint: string;
}

/**
 * A check that did not run. It is neither a pass nor a failure: the
 * tool could not verify that rule (no cluster access in repo-only
 * mode, missing credentials, no deploy configured, a family disabled
 * in the config). Skipped checks never change the exit code — but
 * they are listed, because a silent skip would be a lie by omission.
 */
export interface SkippedCheck {
  rule: string;
  reason: string;
}

export interface ReportStats {
  workflows: number;
  filesScanned: number;
  depsChecked: number;
  durationMs: number;
  /** Fixes applied by `--fix` (0 when the flag was not used). */
  fixesApplied: number;
}

export interface Report {
  target: string;
  stats: ReportStats;
  findings: Finding[];
  ignored: IgnoredFinding[];
  baselined: BaselinedFinding[];
  skipped: SkippedCheck[];
}
