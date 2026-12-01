/**
 * Library entry point (0.3.0).
 *
 * The CLI is the primary interface; this export exists so a team can
 * call the same audit from a Node script (a custom CI step, a bot, a
 * pre-commit hook) without shelling out and parsing terminal text.
 */

export { runCheck, runInit } from "./runner.js";
export type { RunOptions, RunResult } from "./runner.js";

export {
  loadConfig,
  ConfigError,
  CONFIG_FILENAME,
  DEFAULT_CONFIG,
  EXAMPLE_CONFIG,
} from "./config.js";
export type {
  DeployBudgets,
  DeployConfig,
  IgnoreEntry,
  LoadConfigOptions,
  PipelineDoctorConfig,
  ProbeConfig,
  ProbeCreateConfig,
  ProbeLoginConfig,
  ProbeStepConfig,
} from "./config.js";

export {
  fingerprintFinding,
  loadBaseline,
  writeBaseline,
  baselineFingerprints,
  splitByBaseline,
  BaselineError,
} from "./baseline.js";
export type { Baseline, BaselineEntry } from "./baseline.js";

export { applyMechanicalFixes } from "./fix.js";
export type { FixOutcome } from "./fix.js";

export {
  renderTerminal,
  renderJson,
  renderJunit,
  renderSarif,
  renderMarkdown,
  sanitizeText,
} from "./report.js";

export { CHECK_FAMILIES } from "./types.js";
export type {
  BaselinedFinding,
  CheckFamily,
  Finding,
  IgnoredFinding,
  Report,
  ReportStats,
  Severity,
  SkippedCheck,
} from "./types.js";
