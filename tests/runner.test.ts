import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheck } from "../src/runner.js";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "pipeline-doctor-test-"));
}

const GHP_TOKEN = `ghp_${"a".repeat(36)}`;

function repoWithLeak(): string {
  const dir = tempDir();
  writeFileSync(join(dir, "leak.ts"), `const token = "${GHP_TOKEN}";\n`);
  return dir;
}

const DISABLE_ALL_BUT_SECRETS = `checks:
  workflow: false
  deps: false
  hygiene: false
  ci: false
  deploy: false
`;

describe("runCheck with the 0.2.0 families", () => {
  it("runs --only deploy clean on an empty repo (no findings, skips listed)", async () => {
    const result = await runCheck({ only: "deploy", targetDir: tempDir() });
    expect(result.exitCode).toBe(0);
    expect(result.report.findings).toEqual([]);
    // Nothing to verify in an empty repo — the checks say so instead
    // of pretending they ran.
    expect(result.report.skipped.length).toBeGreaterThan(0);
    expect(
      result.report.skipped.map((s) => s.rule),
    ).toContain("deploy/image-size");
  });

  it("runs --only ci clean on an empty repo (no findings, skips listed)", async () => {
    const result = await runCheck({ only: "ci", targetDir: tempDir() });
    expect(result.exitCode).toBe(0);
    expect(result.report.findings).toEqual([]);
    // Nothing to verify in an empty repo — the checks say so instead
    // of pretending they ran.
    expect(result.report.skipped.length).toBeGreaterThan(0);
    expect(
      result.report.skipped.map((s) => s.rule),
    ).toContain("ci/unpinned-image-tag");
  });

  it("accepts the --repo-only flag without changing the exit code", async () => {
    const result = await runCheck({
      only: "deploy",
      targetDir: tempDir(),
      repoOnly: true,
    });
    expect(result.exitCode).toBe(0);
  });
});

describe("config trust model", () => {
  it("reports a disabled family as skipped instead of silently dropping it", async () => {
    const dir = repoWithLeak();
    writeFileSync(join(dir, "pipeline-doctor.yml"), DISABLE_ALL_BUT_SECRETS);

    // No --only: the config decides which families run. Only secrets
    // is left on, so this stays offline.
    const result = await runCheck({ targetDir: dir });
    const skipped = result.report.skipped.map((s) => s.rule);
    expect(skipped).toEqual(
      expect.arrayContaining([
        "family/workflow",
        "family/deps",
        "family/hygiene",
        "family/ci",
        "family/deploy",
      ]),
    );
    const workflowSkip = result.report.skipped.find(
      (s) => s.rule === "family/workflow",
    );
    expect(workflowSkip?.reason).toContain("checks.workflow: false");
    expect(workflowSkip?.reason).toContain("--no-config");
    // The family that did run still found the leak.
    expect(
      result.report.findings.some((f) => f.rule === "secrets/github-token"),
    ).toBe(true);
    // Disabling the deps family is a security bypass, not just a skip.
    expect(
      result.report.findings.some(
        (f) => f.rule === "config/disabled-security-family",
      ),
    ).toBe(true);
    expect(result.exitCode).toBe(1);
  });

  it("fails the run when the repo config disables secrets", async () => {
    const dir = repoWithLeak();
    writeFileSync(
      join(dir, "pipeline-doctor.yml"),
      `checks:
  workflow: false
  secrets: false
  deps: false
  hygiene: false
  ci: false
  deploy: false
`,
    );
    const result = await runCheck({ targetDir: dir });
    expect(result.report.skipped.map((s) => s.rule)).toContain(
      "family/secrets",
    );
    const configErrors = result.report.findings.filter(
      (f) => f.rule === "config/disabled-security-family",
    );
    expect(configErrors.map((f) => f.detail)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("checks.secrets: false"),
        expect.stringContaining("checks.deps: false"),
      ]),
    );
    expect(result.exitCode).toBe(1);
  });

  it("lets --only override a family the config disabled", async () => {
    const dir = repoWithLeak();
    writeFileSync(
      join(dir, "pipeline-doctor.yml"),
      "checks:\n  secrets: false\n",
    );
    const result = await runCheck({ only: "secrets", targetDir: dir });
    expect(
      result.report.findings.some((f) => f.rule === "secrets/github-token"),
    ).toBe(true);
  });

  it("cannot silence its own security-rule warning with the config", async () => {
    const dir = repoWithLeak();
    writeFileSync(
      join(dir, "pipeline-doctor.yml"),
      `failOn: error
ignore:
  - rule: secrets/github-token
    path: leak.ts
    reason: "we already know"
`,
    );
    const result = await runCheck({ only: "secrets", targetDir: dir });

    // The ignore worked...
    expect(result.report.ignored).toHaveLength(1);
    expect(result.report.ignored[0].rule).toBe("secrets/github-token");
    // ...but the run still says out loud that a security rule was
    // silenced, and the config cannot suppress that warning.
    expect(
      result.report.findings.some(
        (f) => f.rule === "config/ignored-security-rule",
      ),
    ).toBe(true);
    expect(result.report.findings).toHaveLength(1);
  });

  it("mentions the advisory when an ignore is narrowed with id", async () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "pipeline-doctor.yml"),
      `checks:
  deps: false
ignore:
  - rule: deps/vulnerability
    path: package-lock.json
    reason: "not shipped"
    id: GHSA-fc5q-39xc-vjpf
`,
    );
    const result = await runCheck({ only: "secrets", targetDir: dir });
    const warning = result.report.findings.find(
      (f) => f.rule === "config/ignored-security-rule",
    );
    expect(warning?.detail).toContain("GHSA-fc5q-39xc-vjpf");
  });

  it("audits a hostile config away with --no-config", async () => {
    const dir = repoWithLeak();
    writeFileSync(
      join(dir, "pipeline-doctor.yml"),
      `ignore:
  - rule: secrets/github-token
    path: leak.ts
    reason: "we already know"
`,
    );
    const withConfig = await runCheck({ only: "secrets", targetDir: dir });
    expect(withConfig.report.ignored).toHaveLength(1);
    expect(
      withConfig.report.findings.some(
        (f) => f.rule === "secrets/github-token",
      ),
    ).toBe(false);

    const noConfig = await runCheck({
      only: "secrets",
      targetDir: dir,
      noConfig: true,
    });
    expect(noConfig.report.ignored).toEqual([]);
    expect(
      noConfig.report.findings.some((f) => f.rule === "secrets/github-token"),
    ).toBe(true);
    expect(noConfig.exitCode).toBe(1);
  });
});

describe("baseline", () => {
  it("keeps known findings out of the exit code but still lists them", async () => {
    const dir = repoWithLeak();
    const baselinePath = join(tempDir(), "baseline.json");

    const first = await runCheck({
      only: "secrets",
      targetDir: dir,
      writeBaseline: baselinePath,
    });
    expect(first.exitCode).toBe(1);
    expect(first.report.findings).toHaveLength(1);
    expect(first.notes.join("\n")).toContain("wrote baseline");

    const second = await runCheck({
      only: "secrets",
      targetDir: dir,
      baseline: baselinePath,
    });
    expect(second.exitCode).toBe(0);
    expect(second.report.findings).toEqual([]);
    expect(second.report.baselined).toHaveLength(1);
    expect(second.report.baselined[0].rule).toBe("secrets/github-token");
    expect(second.report.baselined[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("still fails on a new finding the baseline does not know", async () => {
    const dir = repoWithLeak();
    const baselinePath = join(tempDir(), "baseline.json");
    await runCheck({
      only: "secrets",
      targetDir: dir,
      writeBaseline: baselinePath,
    });

    writeFileSync(
      join(dir, "second.ts"),
      `const other = "ghp_${"b".repeat(36)}";\n`,
    );
    const result = await runCheck({
      only: "secrets",
      targetDir: dir,
      baseline: baselinePath,
    });
    expect(result.exitCode).toBe(1);
    expect(result.report.baselined).toHaveLength(1);
    expect(result.report.findings.map((f) => f.rule)).toEqual([
      "secrets/github-token",
    ]);
  });
});

describe("mechanical fixes", () => {
  it("reports the number of applied fixes and drops the fixed findings", async () => {
    const dir = tempDir();
    mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
    writeFileSync(
      join(dir, ".github", "workflows", "ci.yml"),
      `jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: npm test
`,
    );
    const result = await runCheck({ only: "hygiene", targetDir: dir, fix: true });
    expect(result.report.stats.fixesApplied).toBe(1);
    // The timeout finding is gone; unrelated hygiene warnings (e.g.
    // no concurrency group) stay.
    expect(
      result.report.findings.some((f) => f.rule === "hygiene/no-timeout"),
    ).toBe(false);
    expect(result.notes.join("\n")).toContain("--fix rewrote 1 finding");
  });
});
