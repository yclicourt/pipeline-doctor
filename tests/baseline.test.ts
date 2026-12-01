import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  baselineFingerprints,
  fingerprintFinding,
  loadBaseline,
  splitByBaseline,
  writeBaseline,
  BaselineError,
} from "../src/baseline.js";
import type { Finding } from "../src/types.js";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "pd-baseline-"));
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

describe("fingerprintFinding", () => {
  it("ignores the line number, so moving a finding does not resurrect it", () => {
    const a = fingerprintFinding(finding({ line: 5 }));
    const b = fingerprintFinding(finding({ line: 500 }));
    expect(a).toBe(b);
  });

  it("normalizes digits in the detail", () => {
    const a = fingerprintFinding(
      finding({ detail: "2 uncommitted files would be lost" }),
    );
    const b = fingerprintFinding(
      finding({ detail: "3 uncommitted files would be lost" }),
    );
    expect(a).toBe(b);
  });

  it("changes with the rule, the file or the text", () => {
    const base = fingerprintFinding(finding());
    expect(fingerprintFinding(finding({ rule: "workflow/unpinned-action" }))).not.toBe(base);
    expect(fingerprintFinding(finding({ file: "other.yml" }))).not.toBe(base);
    expect(fingerprintFinding(finding({ detail: "different" }))).not.toBe(base);
  });
});

describe("writeBaseline / loadBaseline", () => {
  it("round-trips entries and deduplicates identical findings", () => {
    const path = join(tempDir(), "baseline.json");
    const count = writeBaseline(path, [
      finding({ line: 5 }),
      finding({ line: 9 }),
      finding({ rule: "secrets/aws-key", detail: "AKIA..." }),
    ]);
    expect(count).toBe(2);

    const baseline = loadBaseline(path);
    expect(baseline.findings).toHaveLength(2);
    expect(baseline.findings.map((entry) => entry.rule)).toEqual([
      "hygiene/no-timeout",
      "secrets/aws-key",
    ]);
    expect(baselineFingerprints(baseline).size).toBe(2);

    // Deterministic output: writing the same findings again (in a
    // different order) produces byte-identical JSON.
    const first = readFileSync(path, "utf8");
    writeBaseline(path, [
      finding({ rule: "secrets/aws-key", detail: "AKIA..." }),
      finding({ line: 9 }),
      finding({ line: 5 }),
    ]);
    expect(readFileSync(path, "utf8")).toBe(first);
  });

  it("fails loudly for a missing baseline", () => {
    expect(() => loadBaseline(join(tempDir(), "nope.json"))).toThrow(
      BaselineError,
    );
  });

  it("fails loudly for malformed JSON", () => {
    const path = join(tempDir(), "baseline.json");
    writeFileSync(path, "{not json");
    expect(() => loadBaseline(path)).toThrow(BaselineError);
  });

  it("fails loudly when findings is not an array", () => {
    const path = join(tempDir(), "baseline.json");
    writeFileSync(path, JSON.stringify({ version: 1, findings: {} }));
    expect(() => loadBaseline(path)).toThrow(BaselineError);
  });

  it("fails loudly for an entry without a fingerprint", () => {
    const path = join(tempDir(), "baseline.json");
    writeFileSync(
      path,
      JSON.stringify({ version: 1, findings: [{ rule: "x" }] }),
    );
    expect(() => loadBaseline(path)).toThrow(BaselineError);
  });
});

describe("splitByBaseline", () => {
  it("splits known findings into baselined and leaves new ones active", () => {
    const known = finding();
    const fresh = finding({
      rule: "secrets/aws-key",
      file: "src/config.ts",
      detail: "AKIA...",
    });
    const knownSet = new Set([fingerprintFinding(known)]);

    const result = splitByBaseline([known, fresh], knownSet);
    expect(result.active).toEqual([fresh]);
    expect(result.baselined).toHaveLength(1);
    expect(result.baselined[0].fingerprint).toBe(fingerprintFinding(known));
    expect(result.baselined[0].rule).toBe(known.rule);
  });
});
