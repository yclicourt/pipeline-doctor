import { basename } from "node:path";
import type { Finding, Report, Severity } from "./types.js";

/**
 * Report rendering (spec §3; SARIF + markdown in 0.3.0).
 *
 * Terminal format, exactly as in the spec:
 *
 *   pipeline-doctor — buildora-backend
 *   workflows: 2 · files scanned: 148 · deps checked: 312 · 3.1s
 *
 *     ✗ workflow/unpinned-action      .github/workflows/ci.yml:14
 *         actions/checkout@v4 — pin by SHA: actions/checkout@11bd719...
 *
 *     3 errors · 2 warnings · ignored: 0
 *
 * Notes:
 * - Findings are built from repository content (job ids, action
 *   names, file names, pod names). A repository is untrusted input:
 *   every dynamic field is sanitized before it reaches a terminal or
 *   an XML/JSON report, so a workflow cannot inject ANSI/OSC escapes
 *   (`\x1b]52;…` clipboard writes) or make the JUnit XML invalid.
 * - Ignored, baselined and skipped findings are listed after the
 *   active ones, because hiding them would make the report lie.
 * - Output is deterministic and colorless when stdout is not a TTY
 *   (or with --no-color).
 */

const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const RESET = "\x1b[0m";

/**
 * Control characters that are unsafe in a terminal (ESC sequences:
 * CSI, OSC 52 clipboard, OSC 8 links) and illegal in XML 1.0. Newline
 * and tab are kept; everything else becomes U+FFFD.
 */
const UNSAFE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

export function sanitizeText(value: string): string {
  return value.replace(UNSAFE_CONTROL_RE, "\uFFFD");
}

function padRule(rule: string, width: number): string {
  return rule.padEnd(width);
}

export function renderTerminal(report: Report, useColor: boolean): string {
  const findings = report.findings;
  const ignored = report.ignored ?? [];
  const baselined = report.baselined ?? [];
  const skipped = report.skipped ?? [];
  const lines: string[] = [];
  const allRules = [
    ...findings.map((f) => f.rule),
    ...ignored.map((f) => f.rule),
    ...baselined.map((f) => f.rule),
    ...skipped.map((s) => s.rule),
  ].map(sanitizeText);
  const ruleWidth = Math.max(0, ...allRules.map((r) => r.length)) + 2;

  lines.push(`pipeline-doctor — ${sanitizeText(basename(report.target))}`);
  const seconds = (report.stats.durationMs / 1000).toFixed(1);
  const fixes = report.stats.fixesApplied ?? 0;
  lines.push(
    `workflows: ${report.stats.workflows} · files scanned: ${report.stats.filesScanned} · deps checked: ${report.stats.depsChecked} · ${seconds}s${fixes > 0 ? ` · fixes applied: ${fixes}` : ""}`,
  );
  lines.push("");

  const mark = (f: Finding): string => {
    if (f.severity === "error") return useColor ? `${RED}✗${RESET}` : "✗";
    return useColor ? `${YELLOW}⚠${RESET}` : "⚠";
  };

  const list = (entries: Finding[], indent: string): void => {
    for (const finding of entries) {
      lines.push(
        `  ${mark(finding)} ${padRule(sanitizeText(finding.rule), ruleWidth)}${sanitizeText(finding.file)}:${finding.line}`,
      );
      lines.push(
        `${indent}${sanitizeText(finding.detail)} — ${sanitizeText(finding.fix)}`,
      );
    }
  };

  if (
    findings.length === 0 &&
    ignored.length === 0 &&
    baselined.length === 0 &&
    skipped.length === 0
  ) {
    lines.push("  No issues found.");
  }

  list(findings, "      ");

  if (ignored.length > 0) {
    lines.push("");
    lines.push("  ignored findings:");
    for (const finding of ignored) {
      lines.push(
        `  ○ ${padRule(sanitizeText(finding.rule), ruleWidth)}${sanitizeText(finding.file)}:${finding.line}`,
      );
      lines.push(
        `      ${sanitizeText(finding.detail)} (ignored: ${sanitizeText(finding.reason)})`,
      );
    }
  }

  if (baselined.length > 0) {
    lines.push("");
    lines.push("  baselined findings (known, do not fail the run):");
    for (const finding of baselined) {
      lines.push(
        `  ⊘ ${padRule(sanitizeText(finding.rule), ruleWidth)}${sanitizeText(finding.file)}:${finding.line}`,
      );
      lines.push(`      ${sanitizeText(finding.detail)}`);
    }
  }

  if (skipped.length > 0) {
    lines.push("");
    lines.push("  skipped checks (not verified — see the reason):");
    for (const check of skipped) {
      lines.push(
        `  – ${padRule(sanitizeText(check.rule), ruleWidth)}${sanitizeText(check.reason)}`,
      );
    }
  }

  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;
  lines.push("");
  lines.push(
    `  ${errors} error${errors === 1 ? "" : "s"} · ${warnings} warning${warnings === 1 ? "" : "s"} · ignored: ${ignored.length} · skipped: ${skipped.length} · baselined: ${baselined.length}`,
  );

  return lines.join("\n") + "\n";
}

export function renderJson(report: Report, version: string): string {
  const withVulnId = (f: Finding): Record<string, unknown> => {
    const out: Record<string, unknown> = {
      rule: f.rule,
      severity: f.severity,
      file: f.file,
      line: f.line,
      detail: f.detail,
      fix: f.fix,
    };
    if (f.vulnId !== undefined) out["vulnId"] = f.vulnId;
    return out;
  };
  return (
    JSON.stringify(
      {
        tool: "pipeline-doctor",
        version,
        target: report.target,
        stats: {
          workflows: report.stats.workflows,
          filesScanned: report.stats.filesScanned,
          depsChecked: report.stats.depsChecked,
          durationMs: report.stats.durationMs,
          fixesApplied: report.stats.fixesApplied ?? 0,
        },
        findings: report.findings.map(withVulnId),
        ignored: (report.ignored ?? []).map((f) => ({
          ...withVulnId(f),
          reason: f.reason,
        })),
        baselined: (report.baselined ?? []).map((f) => ({
          ...withVulnId(f),
          fingerprint: f.fingerprint,
        })),
        skipped: (report.skipped ?? []).map((s) => ({
          rule: s.rule,
          reason: s.reason,
        })),
      },
      null,
      2,
    ) + "\n"
  );
}

/**
 * XML-escapes a value and replaces characters XML 1.0 forbids (the
 * terminal sanitizer runs first, so U+FFFD replaces them).
 */
function escapeXml(value: string): string {
  return sanitizeText(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * JUnit XML for CI test reports. Errors become <failure>; warnings are
 * passing test cases whose name carries the warning, so a warning never
 * fails a CI job on its own (matching the failOn semantics).
 */
export function renderJunit(report: Report): string {
  const errors = report.findings.filter((f) => f.severity === "error").length;
  const total = report.findings.length + (report.skipped?.length ?? 0);
  const seconds = (report.stats.durationMs / 1000).toFixed(3);
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push("<testsuites>");
  lines.push(
    `  <testsuite name="pipeline-doctor" tests="${total}" failures="${errors}" skipped="${report.skipped?.length ?? 0}" time="${seconds}">`,
  );
  for (const finding of report.findings) {
    const name = escapeXml(
      `${finding.file}:${finding.line} — ${finding.detail}`,
    );
    lines.push(
      `    <testcase classname="${escapeXml(finding.rule)}" name="${name}" time="0">`,
    );
    if (finding.severity === "error") {
      lines.push(
        `      <failure message="${escapeXml(finding.detail)}">${escapeXml(finding.fix)}</failure>`,
      );
    }
    lines.push("    </testcase>");
  }
  for (const check of report.skipped ?? []) {
    lines.push(
      `    <testcase classname="${escapeXml(check.rule)}" name="${escapeXml(check.reason)}" time="0">`,
    );
    lines.push(`      <skipped message="${escapeXml(check.reason)}"/>`);
    lines.push("    </testcase>");
  }
  lines.push("  </testsuite>");
  lines.push("</testsuites>");
  return lines.join("\n") + "\n";
}

const SARIF_LEVEL: Record<Severity, "error" | "warning"> = {
  error: "error",
  warning: "warning",
};

/**
 * SARIF 2.1.0, for `github/codeql-action/upload-sarif` (and any other
 * SARIF consumer). Findings land in the Security tab / PR annotations
 * instead of a log nobody reads.
 */
export function renderSarif(report: Report, version: string): string {
  const findings = report.findings;
  const ruleIds = [
    ...new Set([
      ...findings.map((f) => f.rule),
      ...(report.skipped ?? []).map((s) => s.rule),
    ]),
  ].sort();
  const ruleIndex = new Map(ruleIds.map((id, index) => [id, index]));
  const resource = "https://github.com/yclicourt/pipeline-doctor";

  const rules = ruleIds.map((id) => {
    const severity = findings.find((f) => f.rule === id)?.severity;
    const example = findings.find((f) => f.rule === id);
    return {
      id,
      name: id,
      shortDescription: {
        text: example !== undefined ? sanitizeText(example.fix) : id,
      },
      helpUri: `${resource}/blob/main/docs/rules.md#${id.replace(/[^a-z0-9]+/gi, "-")}`,
      ...(severity !== undefined
        ? { defaultConfiguration: { level: SARIF_LEVEL[severity] } }
        : {}),
    };
  });

  const results = findings.map((f) => {
    const rule = ruleIndex.get(f.rule) ?? 0;
    return {
      ruleId: f.rule,
      ruleIndex: rule,
      level: SARIF_LEVEL[f.severity],
      message: {
        text: sanitizeText(`${f.detail} — ${f.fix}`),
      },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: sanitizeText(f.file) },
            region: { startLine: Math.max(1, f.line), startColumn: 1 },
          },
        },
      ],
    };
  });

  return (
    JSON.stringify(
      {
        $schema: "https://json.schemastore.org/sarif-2.1.0.json",
        version: "2.1.0",
        runs: [
          {
            tool: {
              driver: {
                name: "pipeline-doctor",
                informationUri: resource,
                version,
                rules,
              },
            },
            results,
            invocations: [
              {
                executionSuccessful: true,
                toolExecutionNotifications: (report.skipped ?? []).map((s) => ({
                  level: "note",
                  message: { text: `skipped ${s.rule}: ${sanitizeText(s.reason)}` },
                })),
              },
            ],
            properties: {
              ignored: (report.ignored ?? []).length,
              baselined: (report.baselined ?? []).length,
              skipped: (report.skipped ?? []).length,
            },
          },
        ],
      },
      null,
      2,
    ) + "\n"
  );
}

function markdownCell(value: string): string {
  return sanitizeText(value).replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/**
 * GitHub step summary (markdown). Appended to $GITHUB_STEP_SUMMARY so
 * the result of the scan is visible on the Actions run page without
 * opening the log.
 */
export function renderMarkdown(report: Report, version: string): string {
  const errors = report.findings.filter((f) => f.severity === "error").length;
  const warnings = report.findings.filter(
    (f) => f.severity === "warning",
  ).length;
  const lines: string[] = [];
  lines.push(`## pipeline-doctor ${version}`);
  lines.push("");
  lines.push(
    `**${errors} error${errors === 1 ? "" : "s"}** · ${warnings} warning${warnings === 1 ? "" : "s"} · ${(report.ignored ?? []).length} ignored · ${(report.baselined ?? []).length} baselined · ${(report.skipped ?? []).length} skipped`,
  );
  lines.push("");
  if (report.findings.length === 0) {
    lines.push("No issues found.");
  } else {
    lines.push("| | Rule | Location | Finding |");
    lines.push("|---|---|---|---|");
    const shown = report.findings.slice(0, 100);
    for (const f of shown) {
      const mark = f.severity === "error" ? "🔴" : "🟡";
      lines.push(
        `| ${mark} | \`${markdownCell(f.rule)}\` | \`${markdownCell(f.file)}:${f.line}\` | ${markdownCell(f.detail)} — ${markdownCell(f.fix)} |`,
      );
    }
    if (report.findings.length > shown.length) {
      lines.push("");
      lines.push(
        `_+${report.findings.length - shown.length} more findings in the full report._`,
      );
    }
  }
  return lines.join("\n") + "\n";
}
