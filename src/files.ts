import { readFileSync, statSync } from "node:fs";

/**
 * Bounded file reads (0.3.0).
 *
 * pipeline-doctor reads files from repositories it does not trust. A
 * 2 GB `.github/workflows/x.yml` (or a `values.yaml` with a huge
 * anchor expansion) must not be able to OOM the CI runner, so every
 * text read goes through this module. Callers decide whether an
 * oversized file is a hard error (a config or a workflow that cannot
 * be audited) or a skip (a generated file that is not worth reading).
 */

/** Refuse to read a single text file larger than this. */
export const MAX_TEXT_FILE_BYTES = 5 * 1024 * 1024;

export type TextReadResult =
  | { ok: true; text: string }
  | {
      ok: false;
      reason: "too-large" | "binary" | "unreadable" | "not-a-file";
      error?: string;
    };

/**
 * Reads a UTF-8 text file, refusing oversized, binary and
 * non-regular files. Never throws: the caller names the file in its
 * own error (or skips it).
 */
export function readTextFile(
  path: string,
  maxBytes: number = MAX_TEXT_FILE_BYTES,
): TextReadResult {
  let size: number;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) {
      return { ok: false, reason: "not-a-file" };
    }
    size = stat.size;
  } catch (error) {
    return {
      ok: false,
      reason: "unreadable",
      error: error instanceof Error ? error.message : String(error),
    };
  }
  if (size > maxBytes) {
    return { ok: false, reason: "too-large" };
  }
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return {
      ok: false,
      reason: "unreadable",
      error: error instanceof Error ? error.message : String(error),
    };
  }
  // A NUL byte means this is not text — scanning it as text would
  // produce nonsense findings.
  if (text.includes("\0")) return { ok: false, reason: "binary" };
  return { ok: true, text };
}

export function describeReadFailure(
  result: Extract<TextReadResult, { ok: false }>,
  maxBytes: number = MAX_TEXT_FILE_BYTES,
): string {
  switch (result.reason) {
    case "too-large":
      return `file is larger than ${Math.round(maxBytes / (1024 * 1024))} MB — refusing to read it (not a pipeline file)`;
    case "binary":
      return "file is binary — not a text file";
    case "not-a-file":
      return "not a regular file";
    case "unreadable":
      return `cannot read file: ${result.error ?? "unknown error"}`;
  }
}
