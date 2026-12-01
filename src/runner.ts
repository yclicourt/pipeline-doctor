import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve, relative, sep } from "node:path";
import {
  loadConfig,
  CONFIG_FILENAME,
  EXAMPLE_CONFIG,
  type PipelineDoctorConfig,
} from "./config.js";
import { checkWorkflowModel } from "./checks/workflow.js";
import { checkSecrets, collectSecretFiles } from "./checks/secrets.js";
import { checkHygieneModel } from "./checks/hygiene.js";
import { checkDeps } from "./checks/deps.js";
import { checkCi } from "./checks/ci.js";
import { checkDeploy } from "./checks/deploy.js";
import { adaptGitHub } from "./ci/github.js";
import { adaptGitLab } from "./ci/gitlab.js";
import {
  detectCiSources,
  resolveCiSources,
  type CiSelection,
} from "./ci/detect.js";
import type { CiPipeline } from "./ci/model.js";
import { readDeployEnv } from "./env.js";
import { readTextFile, describeReadFailure } from "./files.js";
import {
  baselineFingerprints,
  loadBaseline,
  splitByBaseline,
  writeBaseline,
} from "./baseline.js";
import { applyMechanicalFixes } from "./fix.js";
import type {
  CheckFamily,
  Finding,
  IgnoredFinding,
  Report,
  SkippedCheck,
} from "./types.js";

/**
 * Runner (spec §3, §8 days 5–6; 0.2.0 adds the ci and deploy families;
 * 0.3.0 adds the config trust model, baselines and mechanical fixes).
 *
 * All six families are implemented. `runCheck` is async because the
 * deps and ci/deploy families call the network; a failure throws and
 * the CLI turns it into exit 2 — never a silent pass.
 *
 * The audited repository is untrusted input. A config file in it can
 * disable a family, but the runner reports that family as skipped with
 * the reason, so disabling the secrets check cannot make the audit
 * quietly clean. The same applies to an `ignore` entry that silences a
 * security family: it produces a `config/ignored-security-rule`
 * warning that the config itself cannot silence.
 */

export interface RunOptions {
  only?: CheckFamily;
  targetDir: string;
  /**
   * Which CI to audit: github | gitlab | auto (default). Auto means
   * whatever the repo has. A value naming a CI the repo does not
   * have audits nothing for the workflow/hygiene families.
   */
  ci?: CiSelection;
  /**
   * Repo-only mode (decision 02). CLI flag wins over the config file:
   * --repo-only forces it on; without the flag the config value
   * (deploy.repoOnly) applies.
   */
  repoOnly?: boolean;
  /** Injectable for tests — production passes the global fetch. */
  fetchFn?: typeof fetch;
  /** Explicit config file (`--config`). */
  configPath?: string;
  /** Ignore any config file (`--no-config`). */
  noConfig?: boolean;
  /** CLI override of the config's failOn. */
  failOn?: "error" | "warning";
  /** Baseline file of known findings (`--baseline`). */
  baseline?: string;
  /** Write the current findings to this file (`--write-baseline`). */
  writeBaseline?: string;
  /** Apply the mechanical fixes (`--fix`). */
  fix?: boolean;
  /** Permit the end-to-end probe to write application data. */
  allowWrites?: boolean;
}

export interface RunResult {
  report: Report;
  exitCode: number;
  notes: string[];
}

function findWorkflowFiles(dir: string): string[] {
  const workflowsDir = join(dir, ".github", "workflows");
  if (!existsSync(workflowsDir)) return [];
  return readdirSync(workflowsDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        (entry.name.endsWith(".yml") || entry.name.endsWith(".yaml")),
    )
    .map((entry) => join(workflowsDir, entry.name))
    .sort();
}

function toPosixRelative(targetDir: string, absolutePath: string): string {
  return relative(targetDir, absolutePath).split(sep).join("/");
}

/** A finding is silenced by a rule+path entry, narrowed by id when set. */
function isIgnoredBy(
  finding: Finding,
  ignore: PipelineDoctorConfig["ignore"],
): PipelineDoctorConfig["ignore"][number] | undefined {
  return ignore.find((entry) => {
    if (entry.rule !== finding.rule || entry.path !== finding.file) {
      return false;
    }
    if (entry.id !== undefined && entry.id !== finding.vulnId) return false;
    return true;
  });
}

/** Warnings that a config silenced a security family or rule. */
function securityConfigWarnings(
  config: PipelineDoctorConfig,
): Finding[] {
  const warnings: Finding[] = [];
  const seen = new Set<string>();
  for (const entry of config.ignore) {
    if (!entry.rule.startsWith("secrets/") && !entry.rule.startsWith("deps/")) {
      continue;
    }
    const key = `${entry.rule}\0${entry.path}\0${entry.id ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const narrowing =
      entry.id !== undefined
        ? `the advisory ${entry.id}`
        : `every ${entry.rule} finding`;
    warnings.push({
      rule: "config/ignored-security-rule",
      severity: "warning",
      file: CONFIG_FILENAME,
      line: 1,
      detail: `ignore silences ${narrowing} in ${entry.path} — disable or narrow it if the reason is stale`,
      fix:
        entry.id === undefined && entry.rule === "deps/vulnerability"
          ? "add id: GHSA-… so only that advisory is waived"
          : "review this ignore periodically and remove it when it no longer applies",
    });
  }
  return warnings;
}

export async function runCheck(options: RunOptions): Promise<RunResult> {
  const started = Date.now();
  const targetDir = resolve(options.targetDir);
  if (!existsSync(targetDir)) {
    throw new Error(`target directory does not exist: ${targetDir}`);
  }

  const config: PipelineDoctorConfig = loadConfig(targetDir, {
    configPath: options.configPath,
    noConfig: options.noConfig,
  });
  const notes: string[] = [];

  // Fail before any network call if the baseline is unreadable.
  const knownFingerprints =
    options.baseline !== undefined
      ? baselineFingerprints(loadBaseline(options.baseline))
      : null;

  const requested: CheckFamily[] = options.only
    ? [options.only]
    : ([
        "workflow",
        "secrets",
        "deps",
        "hygiene",
        "ci",
        "deploy",
      ] as CheckFamily[]);

  const findings: Finding[] = [];
  const skipped: SkippedCheck[] = [];
  /**
   * Config findings are produced after ignore matching, so the config
   * itself can never silence them.
   */
  const configFindings: Finding[] = [];

  // An explicit --only wins over the config toggle for that family.
  // Otherwise a disabled family is a skipped check: never silent. A
  // disabled security family is also an error: a repo config must not
  // be able to switch off the checks that would catch a leaked token
  // or a vulnerable dependency just by being audited.
  const families: CheckFamily[] = [];
  for (const family of requested) {
    if (options.only !== undefined || config.checks[family]) {
      families.push(family);
      continue;
    }
    skipped.push({
      rule: `family/${family}`,
      reason: `disabled by ${CONFIG_FILENAME} (checks.${family}: false) — run with --no-config to audit it anyway`,
    });
    if (family === "secrets" || family === "deps") {
      configFindings.push({
        rule: "config/disabled-security-family",
        severity: "error",
        file: CONFIG_FILENAME,
        line: 1,
        detail: `checks.${family}: false disables a security check — a repo-local config cannot turn the audit off`,
        fix: `remove checks.${family}: false, or audit with --no-config`,
      });
    }
  }

  let workflowCount = 0;
  let filesScanned = 0;
  let depsChecked = 0;

  // Workflow + hygiene run on the common CI model (0.2.0 Fase B):
  // each detected CI source (GitHub Actions and/or GitLab CI) is
  // parsed by its adapter, then the same rules run on the model.
  // An unparseable pipeline fails loudly (exit 2).
  if (families.includes("workflow") || families.includes("hygiene")) {
    const detected = detectCiSources(targetDir);
    const sources = resolveCiSources(options.ci ?? "auto", detected);
    const pipelines: CiPipeline[] = [];
    const readText = (absolutePath: string, rel: string): string => {
      const read = readTextFile(absolutePath);
      if (!read.ok) {
        throw new Error(
          `cannot read ${rel}: ${describeReadFailure(read)}`,
        );
      }
      return read.text;
    };
    const parsePipeline = (
      adapt: (content: string, file: string) => CiPipeline | null,
      absolutePath: string,
      rel: string,
    ): void => {
      try {
        const pipeline = adapt(readText(absolutePath, rel), rel);
        if (pipeline !== null) pipelines.push(pipeline);
      } catch (error) {
        // An unparseable pipeline cannot be audited — fail loudly.
        throw new Error(
          `failed to parse ${rel}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };
    if (sources.includes("github")) {
      for (const file of findWorkflowFiles(targetDir)) {
        workflowCount++;
        parsePipeline(adaptGitHub, file, toPosixRelative(targetDir, file));
      }
    }
    if (sources.includes("gitlab")) {
      const gitlabFile = join(targetDir, ".gitlab-ci.yml");
      if (existsSync(gitlabFile)) {
        workflowCount++;
        parsePipeline(adaptGitLab, gitlabFile, ".gitlab-ci.yml");
      }
    }
    for (const pipeline of pipelines) {
      if (families.includes("workflow")) {
        findings.push(...checkWorkflowModel(pipeline));
      }
      if (families.includes("hygiene")) {
        findings.push(...checkHygieneModel(pipeline));
      }
    }
  }

  if (families.includes("secrets")) {
    for (const file of collectSecretFiles(targetDir)) {
      const rel = toPosixRelative(targetDir, file);
      const read = readTextFile(file);
      if (!read.ok) {
        // Oversized, binary and unreadable files are skipped, not
        // audited blindly. A regular file that cannot be read is a
        // loud error: the check cannot claim it scanned it.
        if (read.reason === "unreadable") {
          throw new Error(`cannot read ${rel}: ${describeReadFailure(read)}`);
        }
        continue;
      }
      filesScanned++;
      findings.push(...checkSecrets(read.text, rel));
    }
  }

  if (families.includes("deps")) {
    // Async — the OSV API is called over the network. A failure
    // throws and the CLI turns it into exit 2, never a silent pass.
    const result = await checkDeps(targetDir, options.fetchFn);
    depsChecked = result.depsChecked;
    findings.push(...result.findings);
  }

  if (families.includes("ci")) {
    // Async — CI-02 reads Harbor, CI-06 reads the app, CI-07 reads
    // the GitHub API. Credentials come from env vars only (decision 01).
    const env = readDeployEnv();
    const result = await checkCi(targetDir, {
      env,
      fetchFn: options.fetchFn,
    });
    findings.push(...result.findings);
    skipped.push(...result.skipped);
  }

  if (families.includes("deploy")) {
    // Async — Harbor, ArgoCD, the k8s API, Postgres and the app are
    // all network calls. Credentials come from env vars only
    // (decision 01); missing backends make their checks skipped.
    const repoOnly = options.repoOnly ?? config.deploy.repoOnly;
    const env = readDeployEnv();
    const result = await checkDeploy(targetDir, {
      repoOnly,
      budgets: config.deploy.budgets,
      probe: config.deploy.probe,
      allowWrites: options.allowWrites === true,
      env,
      fetchFn: options.fetchFn,
    });
    findings.push(...result.findings);
    skipped.push(...result.skipped);
  }

  // Apply `ignore` entries: exact rule + exact (repo-relative) path
  // match, narrowed to one advisory id when the entry sets `id`.
  const ignored: IgnoredFinding[] = [];
  let active: Finding[] = [];
  for (const finding of findings) {
    const entry = isIgnoredBy(finding, config.ignore);
    if (entry) {
      ignored.push({ ...finding, reason: entry.reason });
    } else {
      active.push(finding);
    }
  }

  // Mechanical fixes run on what still applies. `--fix` never repairs
  // an ignored finding, and a fixed finding leaves the active list.
  let fixesApplied = 0;
  if (options.fix === true) {
    const outcome = applyMechanicalFixes(targetDir, active, notes);
    fixesApplied = outcome.applied;
    if (outcome.fixed.length > 0) {
      const fixedSet = new Set(outcome.fixed);
      active = active.filter((finding) => !fixedSet.has(finding));
      notes.push(
        `pipeline-doctor: --fix rewrote ${outcome.applied} finding(s) in ${outcome.files.join(", ")}`,
      );
    }
  }

  // Split against the baseline: known findings are listed but do not
  // change the exit code. Only new findings do.
  let baselined: Report["baselined"] = [];
  if (knownFingerprints !== null) {
    const split = splitByBaseline(active, knownFingerprints);
    active = split.active;
    baselined = split.baselined;
  }

  if (options.writeBaseline !== undefined) {
    const count = writeBaseline(options.writeBaseline, [
      ...active,
      ...baselined,
    ]);
    notes.push(
      `pipeline-doctor: wrote baseline with ${count} finding(s) to ${options.writeBaseline}`,
    );
  }

  // Config warnings are appended last so the config cannot silence
  // them: a hostile repo must not be able to hide its own silences.
  const configWarnings = securityConfigWarnings(config);
  active.push(...configWarnings, ...configFindings);

  const failOn = options.failOn ?? config.failOn;
  const errors = active.filter((f) => f.severity === "error").length;
  const warnings = active.filter((f) => f.severity === "warning").length;
  let exitCode = 0;
  if (errors > 0) exitCode = 1;
  else if (failOn === "warning" && warnings > 0) exitCode = 1;

  const report: Report = {
    target: targetDir,
    stats: {
      workflows: workflowCount,
      filesScanned,
      depsChecked,
      durationMs: Date.now() - started,
      fixesApplied,
    },
    findings: active,
    ignored,
    baselined,
    skipped,
  };

  return { report, exitCode, notes };
}

/**
 * `init`: writes the example pipeline-doctor.yml. Refuses to overwrite
 * an existing one (the user asked for no destructive surprises).
 */
export function runInit(targetDir: string): string {
  const resolved = resolve(targetDir);
  if (!existsSync(resolved)) {
    throw new Error(`target directory does not exist: ${resolved}`);
  }
  const path = join(resolved, CONFIG_FILENAME);
  if (existsSync(path)) {
    throw new Error(
      `${CONFIG_FILENAME} already exists in ${resolved} — not overwriting it`,
    );
  }
  writeFileSync(path, EXAMPLE_CONFIG, "utf8");
  return path;
}
