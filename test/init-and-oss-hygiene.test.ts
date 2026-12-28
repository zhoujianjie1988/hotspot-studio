import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initWorkspace } from "../src/cli/init.js";
import { runCli } from "../src/cli/index.js";
import { HotspotStudio } from "../src/studio.js";

test("Init-1: hotspot-studio init seeds zero-key demo workspace and is strictly idempotent without overwriting existing data", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-init-test-"));
  const dataHome = path.join(tmpRoot, "data");
  const secretsHome = path.join(tmpRoot, "secrets");

  try {
    // First run on empty directory -> initializes demo direction, local_markdown channel, task & builtin RSS skill
    const first = initWorkspace({ dataHome, secretsHome, demo: true });
    assert.equal(first.initialized, true);
    assert.equal(first.already_has_data, false);
    assert.equal(first.demo_seeded, true);
    assert.equal(first.created.skill_slug, "builtin-rss-hotlist");
    assert.ok(first.created.channel_id);
    assert.ok(first.created.direction_id);
    assert.ok(first.created.task_id);
    assert.equal(first.summary.directions, 1);
    assert.equal(first.summary.tasks, 1);
    assert.equal(first.summary.channels, 1);

    // Mutate direction to simulate user customization
    const studio = new HotspotStudio({ dataHome, secretsHome });
    try {
      studio.directions.save({
        id: first.created.direction_id!,
        name: "用户自定义修改后的方向",
        config: {
          domain: "ai-tech",
          keywords: ["CustomKeyword"],
          skill_slugs: ["builtin-rss-hotlist"],
        },
        change_note: "user edit",
      });
    } finally {
      studio.close();
    }

    // Second run via initWorkspace -> skips cleanly and never overwrites user customization
    const second = initWorkspace({ dataHome, secretsHome, demo: true });
    assert.equal(second.initialized, false);
    assert.equal(second.already_has_data, true);
    assert.equal(second.created.direction_id, null);
    assert.equal(second.created.task_id, null);
    assert.equal(second.created.channel_id, null);
    assert.equal(second.summary.directions, 1);
    assert.equal(second.summary.tasks, 1);
    assert.equal(second.summary.channels, 1);

    // Verify user edit remained completely intact
    const verifyStudio = new HotspotStudio({ dataHome, secretsHome });
    try {
      const dirs = verifyStudio.directions.list();
      assert.equal(dirs.length, 1);
      assert.equal(dirs[0]?.name, "用户自定义修改后的方向");
      assert.equal(dirs[0]?.current_version, 2);
      const channels = verifyStudio.delivery.listChannels();
      assert.equal(channels.length, 1);
      assert.equal(channels[0]?.channel_type, "local_markdown");
    } finally {
      verifyStudio.close();
    }

    // Also test CLI invocation `init --data-home ... --json` on a second fresh dir
    const dataHome2 = path.join(tmpRoot, "cli-data");
    const secretsHome2 = path.join(tmpRoot, "cli-secrets");
    let captured = "";
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: unknown) => {
      captured += String(chunk);
      return true;
    }) as typeof process.stdout.write;
    try {
      const code = await runCli([
        "init",
        "--data-home",
        dataHome2,
        "--secrets-home",
        secretsHome2,
        "--json",
      ]);
      assert.equal(code, 0);
    } finally {
      process.stdout.write = origWrite;
    }
    const cliResult = JSON.parse(captured) as { ok: boolean; data: { initialized: boolean } };
    assert.equal(cliResult.ok, true);
    assert.equal(cliResult.data.initialized, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("OSS-Hygiene: repository tracked files contain no personal /Users/ paths, private bot dirs, tracked SQLite DBs, or plaintext secrets", () => {
  const repoRoot = path.resolve(import.meta.dirname, "..");

  // Verify LICENSE and bilingual READMEs exist
  const licensePath = path.join(repoRoot, "LICENSE");
  assert.equal(fs.existsSync(licensePath), true, "LICENSE must exist");
  const licenseText = fs.readFileSync(licensePath, "utf8");
  assert.ok(licenseText.includes("MIT License"));
  assert.ok(licenseText.includes("Copyright (c) 2026 zhoujianjie1988"));
  assert.equal(fs.existsSync(path.join(repoRoot, "README.md")), true, "README.md must exist");
  assert.equal(fs.existsSync(path.join(repoRoot, "README.zh-CN.md")), true, "README.zh-CN.md must exist");

  const trackedRaw = execFileSync("git", ["ls-files"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  const trackedFiles = trackedRaw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  assert.ok(trackedFiles.length > 0);

  const violations: string[] = [];

  for (const rel of trackedFiles) {
    if (/\.sqlite/i.test(rel)) {
      violations.push(`Tracked SQLite file: ${rel}`);
      continue;
    }
    // Skip binary assets
    if (/\.(png|jpg|jpeg|gif|ico|webp|woff2?)$/i.test(rel)) continue;

    const fullPath = path.join(repoRoot, rel);
    if (!fs.existsSync(fullPath)) continue;
    const content = fs.readFileSync(fullPath, "utf8");

    // Allow self-reference to patterns inside this hygiene test file only
    if (rel === "test/init-and-oss-hygiene.test.ts") continue;

    if (/\/Users\/[A-Za-z0-9._-]+/.test(content)) {
      violations.push(`Personal /Users/ path in ${rel}`);
    }
    if (/~\/\.orca\/bots\/bot-\d+/.test(content)) {
      violations.push(`Private local bot directory in ${rel}`);
    }
    if (/\b(gho_[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,})\b/.test(content)) {
      violations.push(`Potential plaintext token/API key in ${rel}`);
    }
    if (/https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/.test(content)) {
      violations.push(`Potential plaintext Slack webhook in ${rel}`);
    }
    if (
      /https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(
        content
      )
    ) {
      violations.push(`Potential real Feishu webhook UUID in ${rel}`);
    }
  }

  assert.deepEqual(violations, [], `OSS hygiene violations found:\n${violations.join("\n")}`);
});
