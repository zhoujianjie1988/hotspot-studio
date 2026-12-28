import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HotspotError } from "../errors.js";

export interface ResolvedHomes {
  dataHome: string;
  secretsHome: string;
  dbPath: string;
  rawSnapshotsDir: string;
  exportsDir: string;
  secretsFile: string;
}

const UNEXPANDED_PLACEHOLDER_RE = /\$\{[^}]+\}|\$[A-Z_][A-Z0-9_]*|%[A-Z_][A-Z0-9_]*%/;

function expandTilde(input: string): string {
  if (input === "~") return os.homedir();
  if (input.startsWith("~/")) return path.join(os.homedir(), input.slice(2));
  return input;
}

function hasAncestorGitDir(targetDir: string): string | null {
  let current = path.resolve(targetDir);
  while (true) {
    const gitMarker = path.join(current, ".git");
    if (fs.existsSync(gitMarker)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function assertSafeRootDir(rawPath: string, label: string, envName: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || UNEXPANDED_PLACEHOLDER_RE.test(trimmed)) {
    throw new HotspotError({
      code: "INVALID_DATA_HOME",
      message: `${label} 包含未展开占位符或为空: "${rawPath}"`,
      recovery: "user",
      fix: `请移除未展开的环境变量占位符，或显式设置 ${envName} 为绝对路径（例如 ~/.hotspot-studio/data）。`,
      details: { rawPath, envName },
    });
  }

  const expanded = path.resolve(expandTilde(trimmed));
  const gitRoot = hasAncestorGitDir(expanded);
  if (gitRoot) {
    throw new HotspotError({
      code: "INVALID_DATA_HOME",
      message: `${label} 不允许位于含 .git 的代码仓库工作树内部: ${expanded}（命中仓库 ${gitRoot}）`,
      recovery: "user",
      fix: `请将 ${envName} 设置到代码仓之外的独立路径（默认 ~/.hotspot-studio/data）。`,
      details: { resolved: expanded, gitRoot },
    });
  }

  // Reject if target itself is a symlink pointing outside or to a git repo
  if (fs.existsSync(expanded)) {
    const real = fs.realpathSync(expanded);
    const realGit = hasAncestorGitDir(real);
    if (realGit) {
      throw new HotspotError({
        code: "INVALID_DATA_HOME",
        message: `${label} 通过符号链接指向了代码仓库内部: ${real}`,
        recovery: "user",
        fix: `请改用非仓库目录作为 ${envName}。`,
        details: { resolved: expanded, real, gitRoot: realGit },
      });
    }
  }

  return expanded;
}

export function assertPathInside(baseDir: string, candidatePath: string): string {
  const resolvedBase = fs.existsSync(baseDir) ? fs.realpathSync(baseDir) : path.resolve(baseDir);
  const resolvedCandidate = path.resolve(resolvedBase, candidatePath);
  const rel = path.relative(resolvedBase, resolvedCandidate);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new HotspotError({
      code: "PATH_TRAVERSAL_BLOCKED",
      message: `拒绝越界路径访问: ${candidatePath}`,
      recovery: "agent",
      fix: `所有文件读写必须严格位于 ${resolvedBase} 目录内部。`,
      details: { baseDir: resolvedBase, candidatePath },
    });
  }
  if (fs.existsSync(resolvedCandidate)) {
    const realCandidate = fs.realpathSync(resolvedCandidate);
    const realRel = path.relative(resolvedBase, realCandidate);
    if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
      throw new HotspotError({
        code: "SYMLINK_TRAVERSAL_BLOCKED",
        message: `拒绝越界符号链接访问: ${candidatePath} -> ${realCandidate}`,
        recovery: "user",
        fix: `请移除指向 ${resolvedBase} 外部的符号链接。`,
      });
    }
  }
  return resolvedCandidate;
}

export function resolveHomes(options?: {
  dataHome?: string;
  secretsHome?: string;
}): ResolvedHomes {
  const rawData =
    options?.dataHome?.trim() ||
    process.env.HOTSPOT_STUDIO_DATA_HOME?.trim() ||
    path.join(os.homedir(), ".hotspot-studio", "data");

  const dataHome = assertSafeRootDir(rawData, "数据目录", "HOTSPOT_STUDIO_DATA_HOME");

  const defaultSecrets =
    options?.secretsHome?.trim() ||
    process.env.HOTSPOT_STUDIO_SECRETS_HOME?.trim() ||
    (options?.dataHome?.trim() || process.env.HOTSPOT_STUDIO_DATA_HOME?.trim()
      ? path.join(path.dirname(dataHome), "secrets")
      : path.join(os.homedir(), ".hotspot-studio", "secrets"));

  const secretsHome = assertSafeRootDir(defaultSecrets, "密钥目录", "HOTSPOT_STUDIO_SECRETS_HOME");

  const rawSnapshotsDir = path.join(dataHome, "raw_snapshots");
  const exportsDir = path.join(dataHome, "exports");

  fs.mkdirSync(dataHome, { recursive: true });
  fs.mkdirSync(rawSnapshotsDir, { recursive: true });
  fs.mkdirSync(exportsDir, { recursive: true });
  fs.mkdirSync(secretsHome, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(secretsHome, 0o700);
  } catch {
    // ignore on platforms without POSIX mode support
  }

  return {
    dataHome,
    secretsHome,
    dbPath: path.join(dataHome, "hotspot.sqlite"),
    rawSnapshotsDir,
    exportsDir,
    secretsFile: path.join(secretsHome, "secrets.json"),
  };
}
