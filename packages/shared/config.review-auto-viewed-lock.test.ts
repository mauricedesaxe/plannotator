import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getServerConfig } from "./config";

/** getServerConfig under PLANNOTATOR_REVIEW_AUTO_VIEWED, with an empty data dir. */
function serverConfigWith(value: string | undefined) {
  const originalDataDir = process.env.PLANNOTATOR_DATA_DIR;
  const originalEnv = process.env.PLANNOTATOR_REVIEW_AUTO_VIEWED;
  const tempDir = mkdtempSync(join(tmpdir(), "plannotator-auto-viewed-lock-"));
  try {
    process.env.PLANNOTATOR_DATA_DIR = tempDir;
    if (value === undefined) delete process.env.PLANNOTATOR_REVIEW_AUTO_VIEWED;
    else process.env.PLANNOTATOR_REVIEW_AUTO_VIEWED = value;
    return getServerConfig(null);
  } finally {
    if (originalDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = originalDataDir;
    if (originalEnv === undefined) delete process.env.PLANNOTATOR_REVIEW_AUTO_VIEWED;
    else process.env.PLANNOTATOR_REVIEW_AUTO_VIEWED = originalEnv;
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("PLANNOTATOR_REVIEW_AUTO_VIEWED lock", () => {
  test("0 or false advertises the lock", () => {
    for (const value of ["0", "false", "FALSE", " 0 "]) {
      expect(serverConfigWith(value).reviewAutoViewedLocked).toBe(true);
    }
  });

  test("unset, 1, true or anything else advertises nothing: the env can only lock off", () => {
    for (const value of [undefined, "", "1", "true", "on", "off", "no"]) {
      expect("reviewAutoViewedLocked" in serverConfigWith(value)).toBe(false);
    }
  });
});
