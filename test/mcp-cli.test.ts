import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HotspotStudio } from "../src/studio.js";
import { HotspotMcpServer } from "../src/mcp/server.js";
import { runCli } from "../src/cli/index.js";

test("T7: MCP server enforces mode isolation (readonly vs agent vs app) and serves JSON-RPC", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-mcp-"));
  try {
    const studio = new HotspotStudio({
      dataHome: path.join(tmpRoot, "data"),
      secretsHome: path.join(tmpRoot, "secrets"),
    });

    const roServer = new HotspotMcpServer(studio, "readonly");
    const initResp = await roServer.handleJsonRpc({ id: 1, method: "initialize" });
    assert.equal((initResp?.result as { serverInfo: { name: string } }).serverInfo.name, "hotspot-studio");

    // Readonly mode must block write tool direction_save
    const blockedWrite = await roServer.handleJsonRpc({
      id: 2,
      method: "tools/call",
      params: { name: "direction_save", arguments: { name: "X", config: {} } },
    });
    assert.equal((blockedWrite?.result as { isError: boolean }).isError, true);

    // Agent mode allows direction_save + overview + render_visual_card
    const agentServer = new HotspotMcpServer(studio, "agent");
    const saved = await agentServer.handleJsonRpc({
      id: 3,
      method: "tools/call",
      params: {
        name: "direction_save",
        arguments: { slug: "macro", name: "宏观财经", config: { keywords: ["降息"] } },
      },
    });
    assert.ok(!(saved?.result as { isError?: boolean }).isError);

    const overview = await agentServer.handleJsonRpc({
      id: 4,
      method: "tools/call",
      params: { name: "studio_get_overview", arguments: {} },
    });
    const text = (overview?.result as { content: Array<{ text: string }> }).content[0]!.text;
    const parsed = JSON.parse(text);
    assert.equal(parsed.counts.directions, 1);
    assert.equal(parsed.counts.skills_total, 3);

    studio.close();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("T7: CLI returns structured --json output and self-healing errors", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-cli-"));
  try {
    const dataHome = path.join(tmpRoot, "data");
    const secretsHome = path.join(tmpRoot, "secrets");

    let stdoutBuf = "";
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdoutBuf += String(chunk);
      return true;
    }) as typeof process.stdout.write;

    try {
      const code1 = await runCli(["overview", "--data-home", dataHome, "--secrets-home", secretsHome, "--json"]);
      assert.equal(code1, 0);
      const out1 = JSON.parse(stdoutBuf);
      assert.equal(out1.ok, true);
      assert.equal(out1.data.counts.skills_total, 3);

      stdoutBuf = "";
      const code2 = await runCli(["direction", "versions", "nonexistent", "--data-home", dataHome, "--secrets-home", secretsHome, "--json"]);
      assert.equal(code2, 1);
      const out2 = JSON.parse(stdoutBuf);
      assert.equal(out2.ok, false);
      assert.equal(out2.error.code, "DIRECTION_NOT_FOUND");
      assert.equal(out2.error.recovery, "agent");
      assert.ok(typeof out2.error.fix === "string" && out2.error.fix.length > 0);
    } finally {
      process.stdout.write = origWrite;
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
