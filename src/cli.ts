#!/usr/bin/env node
import process from "node:process";
import { appendFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { ConfigError } from "./config.js";
import { BaselineError } from "./baseline.js";
import { runCheck, runInit, type RunResult } from "./runner.js";
import {
  renderTerminal,
  renderJson,
  renderJunit,
  renderSarif,
  renderMarkdown,
} from "./report.js";
import { CHECK_FAMILIES, type CheckFamily } from "./types.js";
import { parseCiSelection, type CiSelection } from "./ci/detect.js";
import packageJson from "../package.json" with { type: "json" };

const VERSION = packageJson.version;

type OutputFormat = "terminal" | "json" | "junit" | "sarif";

const USAGE = `pipeline-doctor ${VERSION} — one command that tells you if your pipeline is safe before it costs you the repo.

Usage:
  pipeline-doctor [path]                  audit the repo at [path] (default: current directory)
  pipeline-doctor check [path]            same as above
  pipeline-doctor init [path]             write an example pipeline-doctor.yml (refuses to overwrite)

Options:
  --only <family>       run one check family: workflow | secrets | deps | hygiene | ci | deploy
  --ci <source>         only audit one CI: github | gitlab | auto (default: auto)
  --repo-only           deploy checks without cluster access: DEP-01, DEP-04,
                        DEP-09 and DEP-10 are reported as skipped, not failed
  --config <path>       use this config file instead of <path>/pipeline-doctor.yml
  --no-config           ignore the repo's pipeline-doctor.yml (audit an untrusted repo)
  --format <format>     terminal (default) | json | junit | sarif
  --json                alias for --format json
  --junit               alias for --format junit
  --sarif               alias for --format sarif
  --output <path>       write the report to a file instead of stdout ("-" = stdout)
  --fail-on <level>     error (default) | warning
  --baseline <path>     known-findings baseline: only new findings fail the run
  --write-baseline <p>  write the current findings to a baseline file
  --allow-writes        permit the end-to-end probe to create/delete one record
  --fix                 apply the mechanical fixes (timeouts, persist-credentials)
  --no-summary          do not append to GitHub's $GITHUB_STEP_SUMMARY
  --no-color            disable colors even when stdout is a TTY
  --help, -h            show this help
  --version, -v         show the version

Exit codes:
  0  no error findings (warnings only fail with failOn: warning)
  1  at least one error finding (or warning with failOn: warning)
  2  usage error, invalid config/baseline, or unreadable directory`;

interface CliOptions {
  command: "check" | "init";
  targetDir: string;
  only?: CheckFamily;
  ci?: CiSelection;
  repoOnly: boolean;
  configPath?: string;
  noConfig: boolean;
  format: OutputFormat;
  output?: string;
  failOn?: "error" | "warning";
  baseline?: string;
  writeBaseline?: string;
  allowWrites: boolean;
  fix: boolean;
  noSummary: boolean;
  noColor: boolean;
}

function failUsage(message: string): never {
  console.error(`pipeline-doctor: error: ${message}`);
  console.error(USAGE);
  process.exit(2);
}

function parseFormat(value: string | undefined): OutputFormat {
  const formats: OutputFormat[] = ["terminal", "json", "junit", "sarif"];
  if (value === undefined || !(formats as string[]).includes(value)) {
    failUsage(
      `--format must be one of terminal | json | junit | sarif, got "${value ?? ""}"`,
    );
  }
  return value as OutputFormat;
}

function parseFailOn(value: string | undefined): "error" | "warning" {
  if (value !== "error" && value !== "warning") {
    failUsage(`--fail-on must be "error" or "warning", got "${value ?? ""}"`);
  }
  return value;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    command: "check",
    targetDir: ".",
    repoOnly: false,
    noConfig: false,
    format: "terminal",
    allowWrites: false,
    fix: false,
    noSummary: false,
    noColor: false,
  };
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    }
    if (arg === "--version" || arg === "-v") {
      console.log(VERSION);
      process.exit(0);
    }
    if (arg === "--repo-only") {
      options.repoOnly = true;
      continue;
    }
    if (arg === "--no-config") {
      options.noConfig = true;
      continue;
    }
    if (arg === "--json") {
      options.format = "json";
      continue;
    }
    if (arg === "--junit") {
      options.format = "junit";
      continue;
    }
    if (arg === "--sarif") {
      options.format = "sarif";
      continue;
    }
    if (arg === "--allow-writes") {
      options.allowWrites = true;
      continue;
    }
    if (arg === "--fix") {
      options.fix = true;
      continue;
    }
    if (arg === "--no-summary") {
      options.noSummary = true;
      continue;
    }
    if (arg === "--no-color") {
      options.noColor = true;
      continue;
    }
    if (arg === "--only") {
      const value = argv[i + 1];
      if (value === undefined) {
        failUsage(
          "--only requires a family: workflow | secrets | deps | hygiene | ci | deploy",
        );
      }
      if (!(CHECK_FAMILIES as string[]).includes(value)) {
        failUsage(
          `--only must be one of workflow | secrets | deps | hygiene | ci | deploy, got "${value}"`,
        );
      }
      options.only = value as CheckFamily;
      i++;
      continue;
    }
    if (arg === "--ci") {
      const value = argv[i + 1];
      if (value === undefined) {
        failUsage("--ci requires a source: github | gitlab | auto");
      }
      try {
        options.ci = parseCiSelection(value);
      } catch (error) {
        failUsage(error instanceof Error ? error.message : String(error));
      }
      i++;
      continue;
    }
    if (arg === "--config") {
      const value = argv[i + 1];
      if (value === undefined) failUsage("--config requires a file path");
      options.configPath = value;
      i++;
      continue;
    }
    if (arg === "--format") {
      options.format = parseFormat(argv[i + 1]);
      i++;
      continue;
    }
    if (arg === "--output") {
      const value = argv[i + 1];
      if (value === undefined) failUsage("--output requires a file path");
      options.output = value;
      i++;
      continue;
    }
    if (arg === "--fail-on") {
      options.failOn = parseFailOn(argv[i + 1]);
      i++;
      continue;
    }
    if (arg === "--baseline") {
      const value = argv[i + 1];
      if (value === undefined) failUsage("--baseline requires a file path");
      options.baseline = value;
      i++;
      continue;
    }
    if (arg === "--write-baseline") {
      const value = argv[i + 1];
      if (value === undefined) {
        failUsage("--write-baseline requires a file path");
      }
      options.writeBaseline = value;
      i++;
      continue;
    }
    if (arg.startsWith("--")) {
      failUsage(`unknown option "${arg}"`);
    }
    positionals.push(arg);
  }

  if (options.configPath !== undefined && options.noConfig) {
    failUsage("--config and --no-config cannot be used together");
  }

  if (positionals.length > 2) {
    failUsage(`too many positional arguments: ${positionals.join(" ")}`);
  }

  const [first, second] = positionals;
  if (first === "init" || first === "check") {
    options.command = first;
    options.targetDir = second ?? ".";
  } else if (first !== undefined) {
    options.targetDir = first;
  }

  return options;
}

/**
 * Installs a proxy-aware dispatcher only when a proxy is configured.
 * undici (and therefore global fetch) does not read the standard proxy
 * environment variables on its own, and a CI runner behind a corporate
 * proxy otherwise fails every OSV/API call.
 */
function configureProxy(): void {
  const proxy =
    process.env["HTTPS_PROXY"] ??
    process.env["https_proxy"] ??
    process.env["HTTP_PROXY"] ??
    process.env["http_proxy"] ??
    process.env["ALL_PROXY"] ??
    process.env["all_proxy"];
  if (proxy === undefined || proxy === "") return;
  try {
    setGlobalDispatcher(new EnvHttpProxyAgent());
  } catch (error) {
    console.error(
      `pipeline-doctor: proxy configuration ignored: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function runOrExit(options: CliOptions): Promise<RunResult> {
  try {
    return await runCheck({
      only: options.only,
      ci: options.ci,
      targetDir: options.targetDir,
      // --repo-only forces repo-only on; without the flag the runner
      // falls back to the deploy.repoOnly value from the config file.
      repoOnly: options.repoOnly ? true : undefined,
      configPath: options.configPath,
      noConfig: options.noConfig,
      failOn: options.failOn,
      baseline: options.baseline,
      writeBaseline: options.writeBaseline,
      fix: options.fix,
      allowWrites: options.allowWrites,
    });
  } catch (error) {
    if (error instanceof ConfigError || error instanceof BaselineError) {
      console.error(`pipeline-doctor: error: ${error.message}`);
      process.exit(2);
    }
    console.error(
      `pipeline-doctor: error: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(2);
  }
}

function renderReport(result: RunResult, options: CliOptions): string {
  const { report } = result;
  switch (options.format) {
    case "json":
      return renderJson(report, VERSION);
    case "junit":
      return renderJunit(report);
    case "sarif":
      return renderSarif(report, VERSION);
    case "terminal": {
      const useColor =
        !options.noColor &&
        options.output === undefined &&
        process.stdout.isTTY === true;
      return renderTerminal(report, useColor);
    }
  }
}

/** Appends the markdown summary to GitHub's step summary, when present. */
function writeStepSummary(result: RunResult, options: CliOptions): void {
  if (options.noSummary) return;
  const summaryPath = process.env["GITHUB_STEP_SUMMARY"];
  if (summaryPath === undefined || summaryPath === "") return;
  try {
    appendFileSync(summaryPath, renderMarkdown(result.report, VERSION), "utf8");
  } catch (error) {
    // A summary failure must not fail the audit.
    console.error(
      `pipeline-doctor: could not write the step summary: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  if (options.command === "init") {
    try {
      const path = runInit(options.targetDir);
      console.log(`wrote ${path}`);
    } catch (error) {
      console.error(
        `pipeline-doctor: error: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exit(1);
    }
    return;
  }

  configureProxy();
  const result = await runOrExit(options);

  for (const note of result.notes) {
    console.error(note);
  }

  const output = renderReport(result, options);
  if (options.output !== undefined && options.output !== "-") {
    writeFileSync(resolve(options.output), output, "utf8");
    console.error(`pipeline-doctor: report written to ${options.output}`);
  } else {
    process.stdout.write(output);
  }

  writeStepSummary(result, options);
  process.exitCode = result.exitCode;
}

// Yoan's fix (main 8ace21c): a rejected promise must not surface as an
// unhandled rejection — report it and exit 1.
main().catch((error) => {
  console.error("pipeline-doctor: unexpected error:", error);
  process.exit(1);
});
