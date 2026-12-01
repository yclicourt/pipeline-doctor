import { describe, it, expect } from "vitest";
import {
  renderTerminal,
  renderJson,
  renderJunit,
  renderSarif,
  renderMarkdown,
  sanitizeText,
} from "../src/report.js";
import type { Report } from "../src/types.js";

function reportWithSkipped(): Report {
  return {
    target: "/tmp/some-repo",
    stats: {
      workflows: 1,
      filesScanned: 10,
      depsChecked: 5,
      durationMs: 1200,
      fixesApplied: 0,
    },
    findings: [
      {
        rule: "workflow/unpinned-action",
        severity: "error",
        file: ".github/workflows/ci.yml",
        line: 14,
        detail: "actions/checkout@v4",
        fix: "pin by SHA",
      },
    ],
    ignored: [],
    baselined: [],
    skipped: [
      {
        rule: "deploy/digest-in-k3s",
        reason: "repo-only mode: no cluster access",
      },
    ],
  };
}

function emptyReport(): Report {
  return {
    target: "/tmp/some-repo",
    stats: {
      workflows: 0,
      filesScanned: 0,
      depsChecked: 0,
      durationMs: 10,
      fixesApplied: 0,
    },
    findings: [],
    ignored: [],
    baselined: [],
    skipped: [],
  };
}

describe("renderTerminal with skipped checks", () => {
  it("lists skipped checks with their reason and counts them", () => {
    const out = renderTerminal(reportWithSkipped(), false);
    expect(out).toContain("skipped checks (not verified — see the reason):");
    expect(out).toContain("deploy/digest-in-k3s");
    expect(out).toContain("repo-only mode: no cluster access");
    expect(out).toContain("1 error · 0 warnings · ignored: 0 · skipped: 1");
  });

  it("says 'No issues found.' only when nothing is skipped either", () => {
    expect(renderTerminal(emptyReport(), false)).toContain("No issues found.");
    const onlySkipped: Report = {
      ...emptyReport(),
      skipped: reportWithSkipped().skipped,
    };
    expect(renderTerminal(onlySkipped, false)).not.toContain(
      "No issues found.",
    );
  });

  it("lists baselined findings without adding them to the failure counts", () => {
    const report: Report = {
      ...reportWithSkipped(),
      baselined: [
        {
          rule: "hygiene/no-timeout",
          severity: "warning",
          file: ".github/workflows/ci.yml",
          line: 5,
          detail: "job \"ci\" has no timeout-minutes",
          fix: "add timeout-minutes: 10",
          fingerprint: "abc",
        },
      ],
    };
    const out = renderTerminal(report, false);
    expect(out).toContain("baselined findings (known, do not fail the run):");
    expect(out).toContain("1 error · 0 warnings");
    expect(out).toContain("baselined: 1");
  });
});

describe("report sanitization", () => {
  it("replaces terminal control characters in every dynamic field", () => {
    const report: Report = {
      ...emptyReport(),
      findings: [
        {
          rule: "workflow/unpinned-action",
          severity: "error",
          file: ".github/workflows/\u001b[31mevil.yml",
          line: 1,
          detail: "action \u001b]52;c;aGk=\u0007",
          fix: "pin \u009b",
        },
      ],
    };
    expect(sanitizeText("a\u001bb")).toBe("a\uFFFDb");
    const out = renderTerminal(report, false);
    expect(out).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/);
  });

  it("keeps the JUnit XML free of characters XML 1.0 forbids", () => {
    const report: Report = {
      ...emptyReport(),
      findings: [
        {
          rule: "workflow/unpinned-action",
          severity: "error",
          file: ".github/workflows/ci.yml",
          line: 1,
          detail: "job\u0001 id \u001b[31m",
          fix: "a < b & c > d",
        },
      ],
    };
    const out = renderJunit(report);
    expect(out).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/);
    expect(out).toContain("a &lt; b &amp; c &gt; d");
  });
});

describe("renderJson with skipped checks", () => {
  it("includes the skipped array and the baseline fields", () => {
    const parsed = JSON.parse(renderJson(reportWithSkipped(), "0.3.0"));
    expect(parsed.skipped).toEqual([
      {
        rule: "deploy/digest-in-k3s",
        reason: "repo-only mode: no cluster access",
      },
    ]);
    expect(parsed.baselined).toEqual([]);
    expect(parsed.stats.fixesApplied).toBe(0);
  });

  it("emits vulnId when a finding carries one", () => {
    const report: Report = {
      ...emptyReport(),
      findings: [
        {
          rule: "deps/vulnerability",
          severity: "error",
          file: "package-lock.json",
          line: 3,
          detail: "GHSA-x",
          fix: "upgrade",
          vulnId: "GHSA-x",
        },
      ],
    };
    expect(JSON.parse(renderJson(report, "0.3.0")).findings[0].vulnId).toBe(
      "GHSA-x",
    );
  });
});

describe("renderJunit with skipped checks", () => {
  it("emits skipped testcases and counts them", () => {
    const out = renderJunit(reportWithSkipped());
    expect(out).toContain('tests="2"');
    expect(out).toContain('skipped="1"');
    expect(out).toContain("<skipped");
    expect(out).toContain("deploy/digest-in-k3s");
  });
});

describe("renderSarif", () => {
  it("produces SARIF 2.1.0 with rules and results", () => {
    const sarif = JSON.parse(renderSarif(reportWithSkipped(), "0.3.0"));
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0].tool.driver.name).toBe("pipeline-doctor");
    const rules = sarif.runs[0].tool.driver.rules as Array<{ id: string }>;
    expect(rules.map((rule) => rule.id)).toContain(
      "workflow/unpinned-action",
    );
    expect(sarif.runs[0].results[0].ruleId).toBe("workflow/unpinned-action");
    expect(sarif.runs[0].results[0].level).toBe("error");
    expect(
      sarif.runs[0].results[0].locations[0].physicalLocation.region.startLine,
    ).toBe(14);
  });
});

describe("renderMarkdown", () => {
  it("includes a table and escapes pipes", () => {
    const report: Report = {
      ...emptyReport(),
      findings: [
        {
          rule: "workflow/unpinned-action",
          severity: "warning",
          file: "a|b.yml",
          line: 1,
          detail: "x",
          fix: "y",
        },
      ],
    };
    const out = renderMarkdown(report, "0.3.0");
    expect(out).toContain("## pipeline-doctor 0.3.0");
    expect(out).toContain("| 🟡 |");
    expect(out).toContain("a\\|b.yml");
  });
});
