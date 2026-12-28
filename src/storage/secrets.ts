import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { HotspotError } from "../errors.js";
import { assertPathInside } from "./paths.js";

export interface SecretEntry {
  webhookUrl?: string;
  signingSecret?: string;
  apiKey?: string;
  updatedAt: string;
}

type SecretMap = Record<string, SecretEntry>;

export class SecretVault {
  private readonly secretsHome: string;
  private readonly secretsFile: string;

  constructor(secretsHome: string) {
    this.secretsHome = secretsHome;
    this.secretsFile = assertPathInside(secretsHome, "secrets.json");
  }

  private readAll(): SecretMap {
    if (!fs.existsSync(this.secretsFile)) return {};
    const raw = fs.readFileSync(this.secretsFile, "utf8").trim();
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("secrets.json 根结构必须为 JSON 对象");
      }
      return parsed as SecretMap;
    } catch (err) {
      throw new HotspotError({
        code: "SECRETS_STORE_CORRUPT",
        message: `读取密钥隔离文件失败: ${err instanceof Error ? err.message : String(err)}`,
        recovery: "user",
        fix: `检查 ${this.secretsFile} 文件格式与权限（0600），修复或备份后重试。`,
      });
    }
  }

  private writeAll(map: SecretMap): void {
    fs.mkdirSync(this.secretsHome, { recursive: true, mode: 0o700 });
    const nonce = crypto.randomBytes(4).toString("hex");
    const tmp = assertPathInside(this.secretsHome, `.secrets.${process.pid}.${Date.now()}.${nonce}.tmp`);
    try {
      fs.writeFileSync(tmp, JSON.stringify(map, null, 2) + "\n", {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, this.secretsFile);
      fs.chmodSync(this.secretsFile, 0o600);
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }

  put(entry: Omit<SecretEntry, "updatedAt">, existingRef?: string): string {
    const map = this.readAll();
    const ref = existingRef?.trim() || `sec_${crypto.randomBytes(10).toString("hex")}`;
    map[ref] = {
      ...entry,
      updatedAt: new Date().toISOString(),
    };
    this.writeAll(map);
    return ref;
  }

  get(ref: string): SecretEntry | null {
    const map = this.readAll();
    return map[ref] ?? null;
  }

  delete(ref: string): boolean {
    const map = this.readAll();
    if (!(ref in map)) return false;
    delete map[ref];
    this.writeAll(map);
    return true;
  }

  listAllSecretValues(): string[] {
    const map = this.readAll();
    const values: string[] = [];
    for (const entry of Object.values(map)) {
      if (entry.webhookUrl && entry.webhookUrl.length >= 10) values.push(entry.webhookUrl);
      if (entry.signingSecret && entry.signingSecret.length >= 6) values.push(entry.signingSecret);
      if (entry.apiKey && entry.apiKey.length >= 6) values.push(entry.apiKey);
    }
    return values;
  }

  detectLeak(text: string): string | null {
    if (!text) return null;
    for (const secret of this.listAllSecretValues()) {
      if (text.includes(secret)) {
        return "命中本地密钥库中的明文 Webhook URL / Secret / API Key";
      }
    }
    if (/https?:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9-]+/i.test(text)) {
      return "检测到明文飞书 Webhook URL";
    }
    if (/(?:DEEPXIV_TOKEN|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,})/i.test(text)) {
      return "检测到疑似明文 Token / API Key";
    }
    return null;
  }

  getFilePath(): string {
    return path.resolve(this.secretsFile);
  }
}

export function maskEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim();
  if (!trimmed) return "(empty)";
  try {
    const u = new URL(trimmed);
    const tail = trimmed.length > 6 ? trimmed.slice(-4) : "****";
    return `${u.protocol}//${u.host}/...${tail}`;
  } catch {
    const tail = trimmed.length > 6 ? trimmed.slice(-4) : "****";
    return `...${tail}`;
  }
}
