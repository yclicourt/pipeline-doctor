import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { applyMechanicalFixes } from "../src/fix.js";
import type { Finding } from "../src/types.js";

function tempRepo(): string {
  return mkdtempSync(join(tmpdir(), "pd-fix-"));
}

function workflow(dir: string, name: string, content: string): string {
  mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
  const rel = `.github/workflows/${name}`;
  writeFileSync(join(dir, ...rel.split("/")), content);
  return rel;
}

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    rule: "hygiene/no-timeout",
    severity: "warning",
    file: ".github/workflows/ci.yml",
    line: 5,
    detail: 'job "build" has no timeout-minutes',
    fix: "add timeout-minutes: 10",
    ...overrides,
  };
}

const GITHUB_WORKFLOW = `name: CI
on:
  push:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm test
`;

describe("applyMechanicalFixes", () => {
  it("adds timeout-minutes and persist-credentials to a GitHub workflow", () => {
    const dir = tempRepo();
    const file = workflow(dir, "ci.yml", GITHUB_WORKFLOW);
    const outcome = applyMechanicalFixes(dir, [
      finding({ file, line: 5 }),
      finding({
        rule: "workflow/persist-credentials",
        file,
        line: 8,
        detail: "actions/checkout persists the GitHub token",
        fix: "add with: { persist-credentials: false }",
      }),
    ]);

    expect(outcome.applied).toBe(2);
    expect(outcome.files).toEqual([file]);
    expect(outcome.fixed).toHaveLength(2);

    const text = readFileSync(join(dir, ...file.split("/")), "utf8");
    const parsed = parse(text);
    expect(parsed.jobs.build["timeout-minutes"]).toBe(10);
    expect(parsed.jobs.build.steps[0].with["persist-credentials"]).toBe(false);
    // Existing content and formatting are preserved.
    expect(parsed.name).toBe("CI");
    expect(parsed.jobs.build.steps[1].run).toBe("npm test");
  });

  it("keeps an existing with: map intact when adding persist-credentials", () => {
    const dir = tempRepo();
    const file = workflow(
      dir,
      "ci.yml",
      `jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
`,
    );
    const outcome = applyMechanicalFixes(dir, [
      finding({
        rule: "workflow/persist-credentials",
        file,
        line: 5,
        detail: "persists",
        fix: "disable it",
      }),
    ]);
    expect(outcome.applied).toBe(1);
    const parsed = parse(readFileSync(join(dir, ...file.split("/")), "utf8"));
    expect(parsed.jobs.build.steps[0].with).toEqual({
      "fetch-depth": 0,
      "persist-credentials": false,
    });
  });

  it("adds a GitLab job timeout", () => {
    const dir = tempRepo();
    const file = ".gitlab-ci.yml";
    writeFileSync(
      join(dir, file),
      `stages:
  - test
build:
  stage: test
  script:
    - echo hi
`,
    );
    const outcome = applyMechanicalFixes(dir, [finding({ file, line: 3 })]);
    expect(outcome.applied).toBe(1);
    const parsed = parse(readFileSync(join(dir, file), "utf8"));
    expect(parsed.build.timeout).toBe("10 minutes");
    expect(parsed.stages).toEqual(["test"]);
  });

  it("is idempotent", () => {
    const dir = tempRepo();
    const file = workflow(dir, "ci.yml", GITHUB_WORKFLOW);
    const findings = [finding({ file, line: 5 })];
    expect(applyMechanicalFixes(dir, findings).applied).toBe(1);
    const after = readFileSync(join(dir, ...file.split("/")), "utf8");
    expect(applyMechanicalFixes(dir, findings).applied).toBe(0);
    expect(readFileSync(join(dir, ...file.split("/")), "utf8")).toBe(after);
  });

  it("never writes outside CI files, even when a finding points there", () => {
    const dir = tempRepo();
    const file = "src/app.js";
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, file), "const x = 1;\n");
    const outcome = applyMechanicalFixes(dir, [
      finding({ file, line: 1, rule: "hygiene/no-timeout" }),
    ]);
    expect(outcome.applied).toBe(0);
    expect(readFileSync(join(dir, file), "utf8")).toBe("const x = 1;\n");
  });

  it("does not touch a job that already has a timeout", () => {
    const dir = tempRepo();
    const file = workflow(
      dir,
      "ci.yml",
      `jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 30
`,
    );
    const outcome = applyMechanicalFixes(dir, [finding({ file, line: 2 })]);
    expect(outcome.applied).toBe(0);
  });

  it("ignores findings whose rule has no mechanical fix", () => {
    const dir = tempRepo();
    const file = workflow(dir, "ci.yml", GITHUB_WORKFLOW);
    const before = readFileSync(join(dir, ...file.split("/")), "utf8");
    const outcome = applyMechanicalFixes(dir, [
      finding({
        file,
        line: 8,
        rule: "workflow/unpinned-action",
        detail: "actions/checkout@v4",
        fix: "pin by SHA",
      }),
    ]);
    expect(outcome.applied).toBe(0);
    expect(readFileSync(join(dir, ...file.split("/")), "utf8")).toBe(before);
  });
});
