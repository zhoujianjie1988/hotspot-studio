import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveHomes, assertPathInside } from "../src/storage/paths.js";
import { openDatabase } from "../src/storage/db.js";
import { SecretVault, maskEndpoint } from "../src/storage/secrets.js";
import { HotspotError } from "../src/errors.js";

test("T1: rejects dataHome inside .git worktree and unexpanded placeholders", () => {
  const repoDir = path.resolve(os.homedir(), "orca/projects/hotspot-studio");
  assert.throws(
    () => resolveHomes({ dataHome: path.join(repoDir, "tmp-data") }),
    (err: unknown) => err instanceof HotspotError && err.code === "INVALID_DATA_HOME"
  );

  assert.throws(
    () => resolveHomes({ dataHome: "${PLUGIN_DATA}/hotspot" }),
    (err: unknown) => err instanceof HotspotError && err.code === "INVALID_DATA_HOME"
  );
});

test("T1: initializes SQLite WAL, blocks path traversal, and stores secrets at 0600", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-t1-"));
  try {
    const homes = resolveHomes({
      dataHome: path.join(tmpRoot, "data"),
      secretsHome: path.join(tmpRoot, "secrets"),
    });

    const db = openDatabase(homes.dbPath);
    const modeRow = db.prepare("PRAGMA journal_mode;").get() as { journal_mode: string };
    assert.equal(modeRow.journal_mode.toLowerCase(), "wal");
    db.close();

    assert.throws(
      () => assertPathInside(homes.dataHome, "../secrets/secrets.json"),
      (err: unknown) => err instanceof HotspotError && err.code === "PATH_TRAVERSAL_BLOCKED"
    );

    const vault = new SecretVault(homes.secretsHome);
    const url = "https://open.feishu.cn/open-apis/bot/v2/hook/abc12345-secret-9999";
    const ref = vault.put({ webhookUrl: url, signingSecret: "my-top-secret-key" });
    const stat = fs.statSync(vault.getFilePath());
    assert.equal(stat.mode & 0o777, 0o600);

    const masked = maskEndpoint(url);
    assert.ok(!masked.includes("abc12345"));
    assert.ok(masked.endsWith("9999"));
    assert.ok(vault.detectLeak(`leaked ${url}`) !== null);
    assert.equal(vault.detectLeak(`safe masked ${masked}`), null);
    assert.equal(vault.get(ref)?.signingSecret, "my-top-secret-key");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
