// OPERIONYX 백업 만들기·검사·복원의 본체. Windows·Linux·macOS 공용, Node.js 내장 기능만 쓴다.
// 백업 파일에는 .env(디스코드 토큰·잠금 비밀값 포함), 상태 파일, 기억, 작업 폴더가 들어간다.
// 봇 코드(node_modules 포함)는 백업하지 않고, 복원도 데이터 경로(config/.env, state/, memory/, workspace/)에만 쓴다.
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { readTarGz, writeTarGz, TarError } from "./backup-tar.mjs";
import {
  STATE_FILES, STATE_FILE_SET, expandHome, formatEnvValue, guessClaudeMemoryDir, isWindowsAbsPath, joinInside,
  parseEnvText, resolveEnvPath, resolveTargetPath, rewriteEnvText, validateArchivePath,
} from "./backup-env.mjs";

export const FORMAT = "operionyx-backup";
export const VERSION = 1;
const IS_WIN = process.platform === "win32";
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 200_000;
const SKIP_DIRS = new Set(["node_modules", ".discord-attachments", ".git", ".venv", "__pycache__"]);
const PREFIXES = ["config", "state", "memory", "workspace"];
export const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024;
export const DEFAULT_BACKUP_KEEP = 7;
export const DEFAULT_BACKUP_MAX_AGE_DAYS = 30;
const BACKUP_FILE_RE = /^operionyx-backup-.*\.tar\.gz(?:\.enc)?$/i;
const LOCK_FILE_NAME = ".operionyx-backup.lock";
const DEFAULT_LOCK_STALE_MS = 6 * 60 * 60_000;
const checksumPathFor = (archive) => `${archive}.sha256`;

/**
 * 같은 백업 폴더에서 두 백업이 동시에 쓰지 않도록 잠금 파일을 만든다.
 * 오래된 잠금(기본 6시간)은 회수하고, 잠금을 풀 때는 자기가 만든 잠금(토큰이 같은 것)만 지운다.
 */
async function acquireBackupLock(dir, { staleMs = DEFAULT_LOCK_STALE_MS, now = Date.now } = {}) {
  const lockPath = path.join(dir, LOCK_FILE_NAME);
  const nowMs = typeof now === "function" ? Number(now()) : Date.now();
  const token = crypto.randomBytes(16).toString("hex");
  await fsp.mkdir(dir, { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    let handle = null;
    try {
      handle = await fsp.open(lockPath, "wx", 0o600);
      await handle.writeFile(`${JSON.stringify({ pid: process.pid, startedAt: new Date(nowMs).toISOString(), token })}\n`, "utf8");
      await handle.close();
      handle = null;
      return {
        lockPath,
        release: async () => {
          try {
            const data = JSON.parse(await fsp.readFile(lockPath, "utf8"));
            if (data?.token !== token) return; // 다른 프로세스가 회수해 새로 만든 잠금은 건드리지 않는다
            await fsp.rm(lockPath, { force: true });
          } catch {
            /* 이미 없거나 읽을 수 없으면 그대로 둔다 */
          }
        },
      };
    } catch (e) {
      await handle?.close().catch(() => {});
      if (handle) await fsp.rm(lockPath, { force: true }).catch(() => {});
      if (e.code !== "EEXIST") throw new BackupError(`백업 잠금 파일을 만들지 못했습니다: ${lockPath} (${e.code || e.message})`);
      const st = await lstatOrNull(lockPath);
      if (st && nowMs - st.mtimeMs > staleMs) {
        await fsp.rm(lockPath, { force: true }).catch(() => {});
        continue;
      }
      throw new BackupError("다른 백업이 이미 진행 중입니다. 끝난 뒤 다시 시도하세요.");
    }
  }
  throw new BackupError("다른 백업이 이미 진행 중입니다. 끝난 뒤 다시 시도하세요.");
}

/** 백업 파일 옆의 .sha256 체크섬 파일이 있으면 지금 파일의 SHA-256과 대조한다. */
async function assertArchiveChecksum(filePath) {
  const sidecar = await verifyChecksumSidecar(filePath);
  const archiveSha256 = (await hashFile(filePath)).sha256;
  if (sidecar.present && sidecar.sha256 !== archiveSha256) {
    throw new BackupError("백업 파일의 SHA-256이 체크섬 파일과 다릅니다. 파일이 손상되거나 바뀌었습니다.");
  }
  return {
    archiveSha256,
    checksumVerified: sidecar.present,
    checksumFile: sidecar.present ? checksumPathFor(filePath) : "",
  };
}

async function writeChecksumSidecar(archive, sha256) {
  const target = checksumPathFor(archive);
  const tmp = `${target}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    await fsp.writeFile(tmp, `${sha256}  ${path.basename(archive)}\n`, { encoding: "utf8", mode: 0o600 });
    if (!IS_WIN) await fsp.chmod(tmp, 0o600).catch(() => {});
    await fsp.rename(tmp, target);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw new BackupError(`백업 체크섬 파일을 만들지 못했습니다: ${e.message}`);
  }
  return target;
}

async function verifyChecksumSidecar(archive) {
  const target = checksumPathFor(archive);
  const st = await lstatOrNull(target);
  if (!st || !st.isFile()) return { present: false, sha256: "" };
  const text = await fsp.readFile(target, "utf8");
  const expected = /^([0-9a-f]{64})\b/i.exec(text.trim())?.[1]?.toLowerCase() || "";
  if (!expected) throw new BackupError("백업 체크섬 파일의 형식이 올바르지 않습니다.");
  return { present: true, sha256: expected };
}
const ENC_MAGIC = Buffer.from("OPXBK1", "ascii");
const ENC_SALT_LEN = 16;
const ENC_IV_LEN = 12;
const ENC_TAG_LEN = 16;
const ENC_HEADER_LEN = ENC_MAGIC.length + ENC_SALT_LEN + ENC_IV_LEN;

export class BackupError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.name = "BackupError";
    this.code = code;
  }
}

export function defaultBotDir() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
}

const lstatOrNull = async (p) => {
  try {
    return await fsp.lstat(p);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  }
};

const samePath = (a, b) => {
  const x = path.resolve(a);
  const y = path.resolve(b);
  return IS_WIN ? x.toLowerCase() === y.toLowerCase() : x === y;
};

function stampNow() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

function hashBuffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function hashFile(filePath) {
  const hash = crypto.createHash("sha256");
  let size = 0;
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { size, sha256: hash.digest("hex") };
}

function privateMode(st, fallback = 0o600) {
  return IS_WIN ? fallback : (st.mode & 0o777) || fallback;
}

// ── 암호화 (AES-256-GCM, scrypt 키 유도) ──────────────
function deriveBackupKey(password, salt) {
  return crypto.scryptSync(String(password), salt, 32);
}

export async function isEncryptedBackup(filePath) {
  let fh = null;
  try {
    fh = await fsp.open(filePath, "r");
    const buf = Buffer.alloc(ENC_MAGIC.length);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return bytesRead === buf.length && buf.equals(ENC_MAGIC);
  } catch {
    return false;
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function encryptBackupFile(src, dest, password) {
  const salt = crypto.randomBytes(ENC_SALT_LEN);
  const iv = crypto.randomBytes(ENC_IV_LEN);
  const key = deriveBackupKey(password, salt);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const header = Buffer.concat([ENC_MAGIC, salt, iv]);
  let headerLeft = header;
  const prepend = new Transform({
    transform(chunk, _enc, cb) {
      if (headerLeft) {
        this.push(headerLeft);
        headerLeft = null;
      }
      this.push(chunk);
      cb();
    },
  });
  const appendTag = new Transform({
    transform(chunk, _enc, cb) {
      cb(null, chunk);
    },
    flush(cb) {
      try {
        cb(null, cipher.getAuthTag());
      } catch (e) {
        cb(e);
      }
    },
  });
  await pipeline(fs.createReadStream(src), cipher, appendTag, prepend, fs.createWriteStream(dest, { mode: 0o600 }));
  if (!IS_WIN) await fsp.chmod(dest, 0o600).catch(() => {});
}

async function decryptBackupFile(src, dest, password) {
  const st = await fsp.stat(src);
  if (st.size < ENC_HEADER_LEN + ENC_TAG_LEN) throw new BackupError("암호화된 백업 파일이 손상되었습니다");
  const fh = await fsp.open(src, "r");
  let head, tag;
  try {
    head = Buffer.alloc(ENC_HEADER_LEN);
    tag = Buffer.alloc(ENC_TAG_LEN);
    await fh.read(head, 0, ENC_HEADER_LEN, 0);
    await fh.read(tag, 0, ENC_TAG_LEN, st.size - ENC_TAG_LEN);
  } finally {
    await fh.close().catch(() => {});
  }
  if (!head.subarray(0, ENC_MAGIC.length).equals(ENC_MAGIC)) throw new BackupError("암호화된 백업 형식이 아닙니다");
  const salt = head.subarray(ENC_MAGIC.length, ENC_MAGIC.length + ENC_SALT_LEN);
  const iv = head.subarray(ENC_MAGIC.length + ENC_SALT_LEN, ENC_HEADER_LEN);
  const key = deriveBackupKey(password, salt);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  try {
    await pipeline(
      fs.createReadStream(src, { start: ENC_HEADER_LEN, end: st.size - ENC_TAG_LEN - 1 }),
      decipher,
      fs.createWriteStream(dest, { mode: 0o600 }),
    );
  } catch {
    await fsp.rm(dest, { force: true }).catch(() => {});
    throw new BackupError("백업 비밀번호가 맞지 않거나 암호화된 파일이 손상되었습니다");
  }
}

async function openPlainArchive(filePath, password) {
  const original = path.resolve(String(filePath));
  if (!(await isEncryptedBackup(original))) return { original, plain: original, encrypted: false, cleanup: async () => {} };
  if (!password) throw new BackupError("암호화된 백업입니다. 비밀번호가 필요합니다 (BACKUP_PASSWORD 또는 --password-env)");
  const temp = path.join(os.tmpdir(), `operionyx-dec-${process.pid}-${crypto.randomBytes(6).toString("hex")}.tar.gz`);
  try {
    await decryptBackupFile(original, temp, password);
  } catch (e) {
    await fsp.rm(temp, { force: true }).catch(() => {});
    throw e;
  }
  return {
    original,
    plain: temp,
    encrypted: true,
    cleanup: async () => {
      await fsp.rm(temp, { force: true }).catch(() => {});
    },
  };
}

// ── 작업 폴더 무시 규칙(.backupignore) ─────────────────
function backupIgnoreMatcher(text) {
  const rules = [];
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    let negated = false;
    if (line.startsWith("!")) {
      negated = true;
      line = line.slice(1).trim();
    }
    if (!line) continue;
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.startsWith("/") || line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    let rx = "";
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === "*") {
        if (line[i + 1] === "*") {
          rx += ".*";
          i += 1;
          if (line[i + 1] === "/") i += 1;
        } else {
          rx += "[^/]*";
        }
      } else if (c === "?") {
        rx += "[^/]";
      } else {
        rx += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }
    }
    const prefix = anchored ? "^" : "(?:^|/)";
    const suffix = dirOnly ? "(?:/.*)?$" : "$";
    try {
      rules.push({ negated, re: new RegExp(prefix + rx + suffix) });
    } catch {
      throw new BackupError(`.backupignore의 패턴이 올바르지 않습니다: ${rawLine}`);
    }
  }
  return (rel) => {
    const p = String(rel ?? "").replace(/\\/g, "/");
    let ignored = false;
    for (const r of rules) if (r.re.test(p)) ignored = !r.negated;
    return ignored;
  };
}

async function loadIgnoreRules(filePath) {
  const st = await lstatOrNull(filePath);
  if (!st) return () => false;
  if (st.isSymbolicLink() || !st.isFile()) throw new BackupError(`무시 규칙 파일이 보통 파일이 아닙니다: ${filePath}`);
  return backupIgnoreMatcher(await fsp.readFile(filePath, "utf8"));
}

async function readBotEnv(botDir, { required }) {
  const envPath = path.join(botDir, ".env");
  const st = await lstatOrNull(envPath);
  if (!st) {
    if (required) throw new BackupError(`.env가 없습니다. 먼저 봇을 설정하세요: ${envPath} (데이터만 백업하려면 --no-env)`);
    return { env: {}, text: null, mtime: Math.floor(Date.now() / 1000) };
  }
  if (st.isSymbolicLink() || !st.isFile()) throw new BackupError(`.env가 보통 파일이 아니라서 읽을 수 없습니다: ${envPath}`);
  const text = await fsp.readFile(envPath, "utf8");
  let env;
  try {
    env = parseEnvText(text);
  } catch {
    throw new BackupError(".env 형식이 올바르지 않습니다. 파일을 직접 확인하세요 (내용은 표시하지 않습니다).");
  }
  return { env, text, mtime: Math.floor(st.mtimeMs / 1000) };
}

function envString(env, key, def = "") {
  const v = env[key];
  return typeof v === "string" ? v.trim() || def : def;
}

/**
 * 다른 운영체제에서 만든 .env를 이 운영체제에서 바로 쓸 수 있게 바꿀 값들을 계산한다.
 * - 작업 폴더·기억 폴더·상태 폴더는 새 기본값(또는 사용자가 준 값)으로
 * - 다른 OS의 절대 경로인 BACKUP_DIR·KNOWLEDGE_DIR·CLAUDE_BIN·SANDBOX_DENY_READ는 안전한 기본값·유효한 항목만 남김
 */
export function restoreEnvUpdates(archiveEnv, { platform = process.platform, workingDir, memoryDir, stateDir } = {}) {
  const env = archiveEnv && typeof archiveEnv === "object" ? archiveEnv : {};
  const isWin = platform === "win32";
  const isOtherOsAbs = (v) => {
    if (!v) return false;
    if (!isWin) return isWindowsAbsPath(v);
    return v.startsWith("/") && !/^\/[A-Za-z]:/.test(v);
  };
  const backend = envString(env, "AGENT_BACKEND", "claude").toLowerCase() === "local" ? "local" : "claude";
  const hasMemoryKey = Object.prototype.hasOwnProperty.call(env, "LOCAL_MEMORY_DIR");
  const updates = {};
  updates.WORKING_DIR = workingDir ?? "~/claude-workspace";
  updates.STATE_DIR = stateDir ?? ".";
  if (memoryDir !== undefined) updates.LOCAL_MEMORY_DIR = memoryDir;
  else if (hasMemoryKey || backend === "local") updates.LOCAL_MEMORY_DIR = "~/.operionyx/memory";

  const backupRaw = envString(env, "BACKUP_DIR", "");
  if (backupRaw) {
    if (isOtherOsAbs(backupRaw)) updates.BACKUP_DIR = "backups";
    else if (!isWin && backupRaw.includes("\\")) updates.BACKUP_DIR = backupRaw.replace(/\\/g, "/");
  }
  // 다른 운영체제의 절대 경로로 적힌 지식 폴더는 기본(STATE_DIR/knowledge)으로 되돌린다 (학습 내용은 learning.json에 있음)
  const knowledgeRaw = envString(env, "KNOWLEDGE_DIR", "");
  if (knowledgeRaw) {
    if (isOtherOsAbs(knowledgeRaw)) updates.KNOWLEDGE_DIR = "";
    else if (!isWin && knowledgeRaw.includes("\\")) updates.KNOWLEDGE_DIR = knowledgeRaw.replace(/\\/g, "/");
  }
  // 윈도우의 claude.exe·claude.cmd 경로는 리눅스에서 실행할 수 없으므로 PATH의 claude를 쓰게 한다
  const claudeRaw = envString(env, "CLAUDE_BIN", "");
  if (claudeRaw && (isOtherOsAbs(claudeRaw) || (!isWin && (claudeRaw.includes("\\") || /\.(?:exe|cmd|bat)$/i.test(claudeRaw))))) {
    updates.CLAUDE_BIN = "claude";
  }
  // 샌드박스 읽기 금지 목록에서 다른 운영체제의 절대 경로만 빼고 유효한 항목은 남긴다
  const denyRaw = envString(env, "SANDBOX_DENY_READ", "");
  if (denyRaw) {
    const parts = denyRaw.split(",").map((s) => s.trim()).filter(Boolean);
    const kept = parts.filter((p) => !isOtherOsAbs(p));
    if (kept.length !== parts.length) updates.SANDBOX_DENY_READ = kept.join(",");
  }
  return updates;
}

/**
 * 다른 운영체제에서 만든 sessions.json에서 Claude Code 세션 이어가기 ID를 지운다.
 * 세션 파일은 그 PC의 홈 폴더에만 있어 옮겨지지 않으므로, 다음 요청은 새 세션으로 시작하고
 * 대화 요약(carry)과 로컬 모델 기록(local.messages)은 그대로 유지한다.
 */
async function resetForeignSessions(filePath) {
  const st = await lstatOrNull(filePath);
  if (!st || !st.isFile() || st.isSymbolicLink()) return 0;
  let data;
  try {
    data = JSON.parse(await fsp.readFile(filePath, "utf8"));
  } catch {
    return 0; // 깨진 세션 파일은 봇이 기존처럼 .broken-…으로 남기고 새로 시작한다
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return 0;
  let count = 0;
  for (const entry of Object.values(data)) {
    if (entry && typeof entry === "object" && !Array.isArray(entry) && Object.prototype.hasOwnProperty.call(entry, "id")) {
      delete entry.id;
      count += 1;
    }
  }
  if (!count) return 0;
  const tmp = `${filePath}.operionyx-restore-${process.pid}-${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await fsp.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    if (!IS_WIN) await fsp.chmod(tmp, 0o600);
    await fsp.rename(tmp, filePath);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw new BackupError(`세션 파일을 이 운영체제에 맞게 조정하지 못했습니다: ${e.message}`);
  }
  return count;
}

function checkPathSetting(name, value) {
  if (/[\r\n\0]/.test(value)) {
    throw new BackupError(`.env의 ${name} 값에 줄바꿈이나 탭이 들어 있습니다. 큰따옴표 대신 작은따옴표로 감싸거나 따옴표 없이 적으세요.`);
  }
}

/** .env에 적힌 작업 폴더·상태 폴더·기억 폴더·백업 폴더를 봇과 같은 규칙으로 푼다. */
export function resolveBotPaths(botDir, env) {
  const base = path.resolve(botDir);
  const workingRaw = envString(env, "WORKING_DIR", "~/claude-workspace");
  const stateRaw = envString(env, "STATE_DIR", ".");
  const memoryRaw = envString(env, "LOCAL_MEMORY_DIR", "");
  checkPathSetting("WORKING_DIR", workingRaw);
  checkPathSetting("STATE_DIR", stateRaw);
  checkPathSetting("LOCAL_MEMORY_DIR", memoryRaw);
  const backend = envString(env, "AGENT_BACKEND", "claude").toLowerCase() === "local" ? "local" : "claude";
  const workingDir = resolveEnvPath(workingRaw, base);
  const stateDir = resolveEnvPath(stateRaw, base);
  const memoryDir = memoryRaw
    ? resolveEnvPath(memoryRaw, base)
    : backend === "local"
      ? path.join(os.homedir(), ".operionyx", "memory")
      : guessClaudeMemoryDir(workingDir);
  const backupRaw = envString(env, "BACKUP_DIR", "");
  checkPathSetting("BACKUP_DIR", backupRaw);
  const backupDir = backupRaw ? resolveEnvPath(backupRaw, base) : path.join(base, "backups");
  return { workingDir, stateDir, memoryDir, backupDir, backend };
}

// ── 만들기 ─────────────────────────────────────────────
async function resolveOutputPath(botDir, env, paths, opts) {
  const backupDir = paths.backupDir;
  const out = opts.out ? String(opts.out).trim() : "";
  const ext = opts.encrypted ? ".tar.gz.enc" : ".tar.gz";
  if (out) {
    if (/[\r\n\0]/.test(out)) throw new BackupError("출력 경로에 줄바꿈이나 널 문자를 넣을 수 없습니다");
    const target = path.resolve(process.cwd(), expandHome(out));
    if (/\.(tar\.gz|tgz|tar\.gz\.enc)$/i.test(target)) {
      const dir = path.dirname(target);
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      if (fs.existsSync(target) && !opts.force) throw new BackupError(`백업 파일이 이미 있습니다: ${target} (덮어쓰려면 --force)`);
      return { filePath: target, dir };
    }
    await fsp.mkdir(target, { recursive: true, mode: 0o700 });
    const baseName = `operionyx-backup-${stampNow()}`;
    let filePath = path.join(target, `${baseName}${ext}`);
    for (let i = 2; fs.existsSync(filePath); i++) filePath = path.join(target, `${baseName}-${i}${ext}`);
    return { filePath, dir: target };
  }
  await fsp.mkdir(backupDir, { recursive: true, mode: 0o700 });
  if (!IS_WIN) await fsp.chmod(backupDir, 0o700).catch(() => {});
  const baseName = `operionyx-backup-${stampNow()}`;
  let filePath = path.join(backupDir, `${baseName}${ext}`);
  for (let i = 2; fs.existsSync(filePath); i++) filePath = path.join(backupDir, `${baseName}-${i}${ext}`);
  return { filePath, dir: backupDir };
}

function makeCollector() {
  const files = [];
  const writer = [];
  const skipped = { symlinks: 0, special: 0, skippedDirs: 0, ignored: 0, oversize: 0, oversizeBytes: 0, missing: [], warnings: [] };
  const seen = new Set();
  const addDir = (archivePath, st, mode) => {
    validateArchivePath(archivePath);
    if (seen.has(archivePath)) throw new BackupError(`같은 경로가 두 번 나옵니다: ${archivePath}`);
    seen.add(archivePath);
    files.push({ path: archivePath, type: "dir", mode });
    writer.push({ path: archivePath, type: "dir", mode, mtime: Math.floor(st.mtimeMs / 1000) });
  };
  const addFile = async (absPath, archivePath, st, mode, data) => {
    validateArchivePath(archivePath);
    if (seen.has(archivePath)) throw new BackupError(`같은 경로가 두 번 나옵니다: ${archivePath}`);
    seen.add(archivePath);
    let size, sha256;
    if (data !== undefined) {
      size = data.length;
      sha256 = hashBuffer(data);
    } else {
      ({ size, sha256 } = await hashFile(absPath));
    }
    const mtime = Math.floor(st.mtimeMs / 1000);
    files.push({ path: archivePath, type: "file", size, sha256, mode });
    const entry = data !== undefined
      ? { path: archivePath, type: "file", data, size, mode, mtime }
      : { path: archivePath, type: "file", source: absPath, size, mode, mtime };
    writer.push(entry);
  };
  return { files, writer, skipped, addDir, addFile };
}

async function walkTree(rootDir, prefix, collector, { privateTree, excludeDirs, ignore = null, maxFileBytes = 0 }) {
  const rootSt = await lstatOrNull(rootDir);
  if (!rootSt) {
    collector.skipped.missing.push(prefix);
    return;
  }
  if (rootSt.isSymbolicLink()) {
    collector.skipped.symlinks += 1;
    return;
  }
  if (!rootSt.isDirectory()) throw new BackupError(`폴더여야 하는 경로가 폴더가 아닙니다: ${rootDir}`);

  const visit = async (absDir, archiveDir) => {
    let names;
    try {
      names = await fsp.readdir(absDir);
    } catch (e) {
      throw new BackupError(`폴더를 읽지 못했습니다: ${absDir} (${e.code || e.message})`);
    }
    names.sort();
    for (const name of names) {
      const abs = path.join(absDir, name);
      const rel = `${archiveDir}/${name}`;
      const relInside = rel.slice(prefix.length + 1);
      const st = await lstatOrNull(abs);
      if (!st) continue;
      if (st.isSymbolicLink()) {
        collector.skipped.symlinks += 1;
        continue;
      }
      if (st.isDirectory()) {
        if (prefix === "workspace" && SKIP_DIRS.has(name.toLowerCase())) {
          collector.skipped.skippedDirs += 1;
          continue;
        }
        if (ignore && ignore(relInside, true)) {
          collector.skipped.ignored += 1;
          continue;
        }
        if (excludeDirs.some((ex) => samePath(abs, ex))) {
          collector.skipped.skippedDirs += 1;
          continue;
        }
        validateArchivePath(rel);
        const dirMode = privateTree ? 0o700 : IS_WIN ? 0o755 : (st.mode & 0o777) || 0o755;
        collector.addDir(rel, st, dirMode);
        await visit(abs, rel);
      } else if (st.isFile()) {
        if (ignore && ignore(relInside, false)) {
          collector.skipped.ignored += 1;
          continue;
        }
        if (maxFileBytes > 0 && st.size > maxFileBytes) {
          collector.skipped.oversize += 1;
          collector.skipped.oversizeBytes += st.size;
          if (collector.skipped.warnings.length < 5) collector.skipped.warnings.push(`큰 파일 건너뜀: ${relInside} (${st.size}바이트, 제한 ${maxFileBytes}바이트)`);
          continue;
        }
        const fileMode = privateTree ? 0o600 : IS_WIN ? 0o644 : (st.mode & 0o777) || 0o644;
        await collector.addFile(abs, rel, st, fileMode);
      } else {
        collector.skipped.special += 1;
      }
    }
  };
  await visit(rootDir, prefix);
}

/** 백업을 만든다. opts: { botDir?, out?, force?, env?, state?, memory?, workspace?, password?, keep?, maxAgeDays?, ignoreFile?, maxFileBytes? } */
export async function createBackup(opts = {}) {
  const botDir = path.resolve(opts.botDir || defaultBotDir());
  const include = {
    env: opts.env !== false,
    state: opts.state !== false,
    memory: opts.memory !== false,
    workspace: opts.workspace !== false,
  };
  const password = opts.password ? String(opts.password) : "";
  const maxFileBytes = opts.maxFileBytes === undefined ? DEFAULT_MAX_FILE_BYTES : Math.max(0, Math.floor(Number(opts.maxFileBytes) || 0));
  const { env, text: envText, mtime: envMtime } = await readBotEnv(botDir, { required: include.env });
  const paths = resolveBotPaths(botDir, env);
  const { filePath, dir: outDir } = await resolveOutputPath(botDir, env, paths, { ...opts, encrypted: Boolean(password) });
  const lock = await acquireBackupLock(outDir, { staleMs: opts.lockStaleMs, now: opts.now });
  try {
  const collector = makeCollector();
  const workspaceIgnoreFile = opts.ignoreFile ? path.resolve(process.cwd(), expandHome(String(opts.ignoreFile))) : path.join(paths.workingDir, ".backupignore");
  const workspaceIgnore = include.workspace ? await loadIgnoreRules(workspaceIgnoreFile) : null;

  if (include.env && envText !== null) {
    const st = await fsp.lstat(path.join(botDir, ".env"));
    await collector.addFile(path.join(botDir, ".env"), "config/.env", st, 0o600, Buffer.from(envText, "utf8"));
  }
  if (include.state) {
    for (const name of STATE_FILES) {
      const abs = path.join(paths.stateDir, name);
      const st = await lstatOrNull(abs);
      if (!st) continue;
      if (st.isSymbolicLink()) {
        collector.skipped.symlinks += 1;
        continue;
      }
      if (!st.isFile()) {
        collector.skipped.special += 1;
        continue;
      }
      await collector.addFile(abs, `state/${name}`, st, 0o600);
    }
    // 기본 지식 폴더(STATE_DIR/knowledge)의 원본 파일도 함께 담는다. 학습 내용은 learning.json에도 있어서
    // 복원 뒤 지식 폴더가 비어 있어도 파일 자료가 곧바로 사라지지 않는다.
    await walkTree(path.join(paths.stateDir, "knowledge"), "state/knowledge", collector, {
      privateTree: true,
      excludeDirs: [paths.backupDir, outDir, paths.stateDir],
      maxFileBytes,
    });
  }
  if (include.memory) {
    await walkTree(paths.memoryDir, "memory", collector, { privateTree: true, excludeDirs: [paths.backupDir, outDir], maxFileBytes });
  }
  if (include.workspace) {
    await walkTree(paths.workingDir, "workspace", collector, {
      privateTree: false,
      excludeDirs: [paths.backupDir, outDir],
      ignore: workspaceIgnore,
      maxFileBytes,
    });
  }

  collector.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const fileCount = collector.files.filter((f) => f.type === "file").length;
  const dirCount = collector.files.length - fileCount;
  const totalBytes = collector.files.reduce((n, f) => n + (f.type === "file" ? f.size : 0), 0);
  const createdAt = new Date().toISOString();
  const manifest = {
    format: FORMAT,
    version: VERSION,
    createdAt,
    source: { platform: process.platform },
    includes: include,
    encrypted: Boolean(password),
    files: collector.files,
    totals: { files: fileCount, dirs: dirCount, bytes: totalBytes },
  };
  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");
  const writerEntries = [
    { path: "manifest.json", type: "file", data: manifestBuf, size: manifestBuf.length, mode: 0o600, mtime: Math.floor(Date.now() / 1000) },
    ...collector.writer,
  ];
  const tmp = path.join(outDir, `.${path.basename(filePath)}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  const encryptedTmp = `${tmp}.enc`;
  try {
    await writeTarGz(tmp, writerEntries);
    if (!IS_WIN) await fsp.chmod(tmp, 0o600);
    // 다 쓴 백업을 바로 검사해, 만들다 만 파일이나 검증에 실패한 파일을 남기지 않는다.
    await verifyPlainBackup(tmp);
    let finalTmp = tmp;
    if (password) {
      await encryptBackupFile(tmp, encryptedTmp, password);
      await fsp.rm(tmp, { force: true });
      finalTmp = encryptedTmp;
      await verifyBackup(encryptedTmp, { password });
    }
    if (opts.force) await fsp.rm(filePath, { force: true });
    await fsp.rename(finalTmp, filePath);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    await fsp.rm(encryptedTmp, { force: true }).catch(() => {});
    if (e instanceof BackupError) throw e;
    if (e instanceof TarError) throw new BackupError(e.message);
    throw new BackupError(`백업을 만들지 못했습니다: ${e.message}`);
  }
  const st = await fsp.stat(filePath);
  const sha256 = (await hashFile(filePath)).sha256;
  const checksumFile = await writeChecksumSidecar(filePath, sha256);
  const keep = opts.keep !== undefined ? Math.max(0, Math.floor(Number(opts.keep) || 0)) : 0;
  const maxAgeDays = opts.maxAgeDays !== undefined ? Math.max(0, Number(opts.maxAgeDays) || 0) : 0;
  const maxTotalBytes = opts.maxTotalBytes !== undefined ? Math.max(0, Math.floor(Number(opts.maxTotalBytes) || 0)) : 0;
  const pruned = keep || maxAgeDays || maxTotalBytes
    ? await pruneBackups({ botDir, keep, maxAgeDays, maxTotalBytes })
    : { action: "prune", backupDir: path.dirname(filePath), kept: [], removed: [], dryRun: false };
  return {
    action: "create",
    archive: filePath,
    bytes: st.size,
    sha256,
    checksumFile,
    files: fileCount,
    dirs: dirCount,
    contentBytes: totalBytes,
    createdAt,
    includes: { ...include },
    encrypted: Boolean(password),
    pruned,
    source: { platform: process.platform },
    skipped: collector.skipped,
    totals: { files: fileCount, dirs: dirCount, bytes: totalBytes },
  };
  } finally {
    await lock.release();
  }
}

// ── 검사 ───────────────────────────────────────────────
function validateManifest(m) {
  const bad = (why) => new BackupError(`백업 매니페스트가 올바르지 않습니다: ${why}`);
  if (!m || typeof m !== "object" || Array.isArray(m)) throw bad("형식");
  if (m.format !== FORMAT) throw bad("이 백업 형식이 아닙니다");
  if (m.version !== VERSION) throw bad(`지원하지 않는 버전 ${JSON.stringify(m.version)} (이 도구는 ${VERSION})`);
  if (typeof m.createdAt !== "string" || !Number.isFinite(Date.parse(m.createdAt))) throw bad("만든 시각");
  const inc = m.includes;
  if (!inc || typeof inc !== "object" || Array.isArray(inc)) throw bad("포함 항목");
  for (const key of ["env", "state", "memory", "workspace"]) if (typeof inc[key] !== "boolean") throw bad(`includes.${key}`);
  if (!Array.isArray(m.files)) throw bad("파일 목록");
  if (m.files.length > MAX_ENTRIES) throw bad("파일이 너무 많습니다");
  const map = new Map();
  let hasEnv = false;
  for (const f of m.files) {
    if (!f || typeof f !== "object" || Array.isArray(f)) throw bad("파일 항목");
    let p;
    try {
      p = validateArchivePath(f.path);
    } catch (e) {
      throw bad(e.message);
    }
    if (map.has(p)) throw bad(`같은 경로가 두 번 있습니다: ${p}`);
    if (f.type !== "file" && f.type !== "dir") throw bad(`허용되지 않는 종류: ${p}`);
    if (f.mode !== undefined && (!Number.isInteger(f.mode) || f.mode < 0 || f.mode > 0o7777)) throw bad(`권한 값: ${p}`);
    if (f.type === "file") {
      if (typeof f.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(f.sha256)) throw bad(`해시: ${p}`);
      if (!Number.isSafeInteger(f.size) || f.size < 0) throw bad(`크기: ${p}`);
    }
    if (p === "config/.env") hasEnv = true;
    map.set(p, f);
  }
  if (inc.env !== hasEnv) throw bad("config/.env 포함 여부가 맞지 않습니다");
  return map;
}

/** 백업 파일 하나를 검사한다. 통과하면 요약과 매니페스트를 돌려준다. */
async function verifyPlainBackup(filePath) {
  const archive = path.resolve(String(filePath));
  let manifest = null;
  const actual = new Map();
  let count = 0;
  let manifestSize = 0;
  try {
    for await (const entry of readTarGz(archive)) {
      count += 1;
      if (count > MAX_ENTRIES + 1) throw new BackupError("백업 안의 항목이 너무 많습니다");
      if (entry.path === "manifest.json") {
        if (manifest !== null) throw new BackupError("백업 안에 매니페스트가 두 개 있습니다");
        if (entry.type !== "file") throw new BackupError("매니페스트가 파일이 아닙니다");
        const chunks = [];
        let size = 0;
        for await (const c of entry.read()) {
          size += c.length;
          if (size > MAX_MANIFEST_BYTES) throw new BackupError("백업 매니페스트가 너무 큽니다");
          chunks.push(Buffer.from(c));
        }
        manifestSize = size;
        let parsed;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          throw new BackupError("백업 매니페스트가 손상되었습니다");
        }
        manifest = { raw: parsed, map: validateManifest(parsed) };
        continue;
      }
      let safe;
      try {
        safe = validateArchivePath(entry.path);
      } catch (e) {
        throw new BackupError(`백업 안의 경로가 허용 범위를 벗어났습니다: ${entry.path}`);
      }
      if (actual.has(safe)) throw new BackupError(`백업 안에 같은 경로가 두 번 있습니다: ${safe}`);
      if (entry.type === "dir") {
        actual.set(safe, { type: "dir", mode: entry.mode & 0o7777 });
      } else if (entry.type === "file") {
        const hash = crypto.createHash("sha256");
        let size = 0;
        for await (const c of entry.read()) {
          hash.update(c);
          size += c.length;
        }
        actual.set(safe, { type: "file", size, sha256: hash.digest("hex"), mode: entry.mode & 0o7777 });
      } else {
        throw new BackupError(`백업 안에 지원하지 않는 항목(링크·장치 등)이 있습니다: ${safe}`);
      }
    }
  } catch (e) {
    if (e instanceof BackupError) throw e;
    if (e instanceof TarError) throw new BackupError(e.message);
    throw new BackupError(`백업 파일을 검사하지 못했습니다: ${e.message}`);
  }
  if (!manifest) throw new BackupError("백업 안에 매니페스트가 없습니다");
  const { raw, map } = manifest;
  if (map.size !== actual.size) throw new BackupError("백업 매니페스트의 파일 목록과 실제 내용이 다릅니다");
  let files = 0;
  let dirs = 0;
  let bytes = 0;
  for (const [p, expected] of map) {
    const got = actual.get(p);
    if (!got) throw new BackupError(`백업에 빠진 파일이 있습니다: ${p}`);
    if (got.type !== expected.type) throw new BackupError(`백업 항목 종류가 다릅니다: ${p}`);
    if (expected.mode !== undefined && got.mode !== expected.mode) throw new BackupError(`백업 항목 권한이 다릅니다: ${p}`);
    if (expected.type === "file") {
      if (got.size !== expected.size || got.sha256 !== expected.sha256) throw new BackupError(`백업 내용이 매니페스트와 다릅니다: ${p}`);
      files += 1;
      bytes += got.size;
    } else {
      dirs += 1;
    }
  }
  return {
    action: "verify",
    archive,
    createdAt: raw.createdAt,
    source: raw.source,
    includes: raw.includes,
    files,
    dirs,
    contentBytes: bytes,
    manifestBytes: manifestSize,
    manifest: raw,
  };
}

/** 백업을 검사한다. 암호화된 백업이면 password(또는 BACKUP_PASSWORD)가 필요하다. 곁의 .sha256 체크섬도 대조한다. */
export async function verifyBackup(filePath, opts = {}) {
  const opened = await openPlainArchive(filePath, opts.password);
  try {
    const checksum = await assertArchiveChecksum(opened.original);
    const result = await verifyPlainBackup(opened.plain);
    return {
      ...result,
      archive: opened.original,
      encrypted: opened.encrypted,
      ...checksum,
    };
  } finally {
    await opened.cleanup();
  }
}

// ── 복원 ───────────────────────────────────────────────
const MAX_ENV_BYTES = 1024 * 1024;

async function readArchiveEnv(archive) {
  for await (const entry of readTarGz(archive)) {
    if (entry.path !== "config/.env") continue;
    if (entry.type !== "file") throw new BackupError("백업 안의 .env가 파일이 아닙니다");
    const chunks = [];
    let size = 0;
    for await (const c of entry.read()) {
      size += c.length;
      if (size > MAX_ENV_BYTES) throw new BackupError(".env 파일이 너무 큽니다");
      chunks.push(Buffer.from(c));
    }
    return Buffer.concat(chunks);
  }
  return null;
}

function mapArchivePath(rel, targets) {
  if (rel === "config/.env") return { kind: "env", root: targets.botDir, dest: targets.envPath };
  const parts = rel.split("/");
  const top = parts.shift();
  if (top === "state") {
    return { kind: "state", root: targets.stateDir, dest: joinInside(targets.stateDir, parts.join("/")) };
  }
  if (top === "memory") {
    return { kind: "memory", root: targets.memoryDir, dest: joinInside(targets.memoryDir, parts.join("/")) };
  }
  if (top === "workspace") {
    return { kind: "workspace", root: targets.workingDir, dest: joinInside(targets.workingDir, parts.join("/")) };
  }
  throw new BackupError(`백업 안의 경로가 허용 범위를 벗어났습니다: ${rel}`);
}

/**
 * root 아래 dest까지 폴더를 확인한다. create=true면 없는 폴더를 만든다.
 * 심볼릭 링크는 절대 따라가지 않는다 (링크가 있으면 오류).
 */
async function ensureDirTree(root, dest, { mode = 0o755, create = false } = {}) {
  const rootAbs = path.resolve(root);
  const destAbs = path.resolve(dest);
  const back = path.relative(rootAbs, destAbs);
  if (back.startsWith("..") || path.isAbsolute(back)) throw new BackupError("백업 안의 경로가 대상 폴더를 벗어났습니다");
  const parts = back ? back.split(path.sep) : [];
  let cur = rootAbs;
  const check = async (p) => {
    let st = await lstatOrNull(p);
    if (!st) {
      if (!create) return false;
      try {
        await fsp.mkdir(p, { recursive: true, mode });
      } catch (e) {
        if (e.code !== "EEXIST") throw new BackupError(`폴더를 만들지 못했습니다: ${p} (${e.code || e.message})`);
      }
      st = await lstatOrNull(p);
      if (st && !st.isSymbolicLink() && st.isDirectory() && !IS_WIN) await fsp.chmod(p, mode).catch(() => {});
    }
    if (!st) throw new BackupError(`폴더를 만들지 못했습니다: ${p}`);
    if (st.isSymbolicLink()) throw new BackupError(`대상 경로에 심볼릭 링크가 있어 복원하지 않습니다: ${p}`);
    if (!st.isDirectory()) throw new BackupError(`폴더 자리에 다른 파일이 있습니다: ${p}`);
    return true;
  };
  if (!(await check(cur))) return false;
  for (const part of parts) {
    cur = path.join(cur, part);
    if (!(await check(cur))) return false;
  }
  return true;
}

function checkUserSetting(name, value) {
  const v = String(value);
  if (!v) throw new BackupError(`${name} 값이 비어 있습니다`);
  if (/[\r\n\0]/.test(v)) throw new BackupError(`${name} 값에 줄바꿈이나 널 문자를 넣을 수 없습니다`);
  if (process.platform !== "win32" && isWindowsAbsPath(v)) {
    throw new BackupError(`${name}에 윈도우 경로를 쓸 수 없습니다: ${v} (예: ~/claude-workspace 처럼 적으세요)`);
  }
  if (process.platform === "win32" && v.startsWith("/") && !/^\/[A-Za-z]:/.test(v)) {
    throw new BackupError(`${name}에 리눅스 절대 경로를 쓸 수 없습니다: ${v} (예: ~/claude-workspace 처럼 적으세요)`);
  }
  return v;
}

async function writeRestoredFile(entry, dest, { root, dirMode, mode, force, expected }) {
  const parent = path.dirname(dest);
  await ensureDirTree(root, parent, { mode: dirMode, create: true });
  const tmp = path.join(parent, `.operionyx-restore-${process.pid}-${crypto.randomBytes(6).toString("hex")}.tmp`);
  let fh = null;
  try {
    fh = await fsp.open(tmp, "wx", 0o600);
    const hash = crypto.createHash("sha256");
    let size = 0;
    for await (const c of entry.read()) {
      hash.update(c);
      size += c.length;
      let off = 0;
      while (off < c.length) {
        const { bytesWritten } = await fh.write(c, off, c.length - off, null);
        if (bytesWritten <= 0) throw new BackupError(`파일을 쓰지 못했습니다: ${dest}`);
        off += bytesWritten;
      }
    }
    await fh.close();
    fh = null;
    if (size !== expected.size || hash.digest("hex") !== expected.sha256) {
      throw new BackupError(`백업 내용이 매니페스트와 달라 복원을 멈췄습니다: ${expected.path}`);
    }
    const cur = await lstatOrNull(dest);
    if (cur) {
      if (cur.isDirectory()) throw new BackupError(`폴더가 있는 자리에는 파일을 복원할 수 없습니다: ${dest}`);
      if (!force) throw new BackupError(`복원할 위치에 이미 파일이 있습니다: ${dest} (덮어쓰려면 --force)`);
    }
    if (!IS_WIN) await fsp.chmod(tmp, mode);
    await fsp.rename(tmp, dest);
  } catch (e) {
    if (fh) await fh.close().catch(() => {});
    await fsp.rm(tmp, { force: true }).catch(() => {});
    if (e instanceof BackupError) throw e;
    throw new BackupError(`파일을 복원하지 못했습니다: ${dest} (${e.message})`);
  }
}

/**
 * 백업을 복원한다. 봇 코드는 건드리지 않고 config/.env, state/, memory/, workspace/만 쓴다.
 * opts: { botDir?, force?, workingDir?, memoryDir?, stateDir?, allowRunning? }
 */
export async function restoreBackup(archivePath, opts = {}) {
  const opened = await openPlainArchive(archivePath, opts.password);
  try {
  const checksum = await assertArchiveChecksum(opened.original);
  const verified = await verifyPlainBackup(opened.plain);
  const archive = opened.plain;
  const manifest = verified.manifest;
  const botDir = path.resolve(opts.botDir || defaultBotDir());
  const botSt = await lstatOrNull(botDir);
  if (!botSt) throw new BackupError(`봇 폴더가 없습니다: ${botDir}`);
  if (botSt.isSymbolicLink() || !botSt.isDirectory()) throw new BackupError(`봇 폴더가 올바르지 않습니다: ${botDir}`);
  const envPath = path.join(botDir, ".env");
  const archiveHasEnv = manifest.includes.env === true;

  if (!opts.allowRunning) {
    const pidFile = path.join(botDir, "bot.pid");
    const pidSt = await lstatOrNull(pidFile);
    if (pidSt && pidSt.isFile()) {
      const pid = Number((await fsp.readFile(pidFile, "utf8")).trim());
      if (Number.isInteger(pid) && pid > 0) {
        let alive = false;
        try {
          process.kill(pid, 0);
          alive = true;
        } catch (e) {
          alive = e.code === "EPERM";
        }
        if (alive) {
          throw new BackupError(
            `봇이 실행 중인 것 같습니다 (PID ${pid}). 먼저 봇을 끄거나 manage 스크립트의 복원 명령을 쓰세요 (봇을 끄고 복원한 뒤 다시 켭니다).`,
          );
        }
      }
    }
  }

  let existingEnvText = null;
  let existingEnv = {};
  if (!archiveHasEnv) {
    const st = await lstatOrNull(envPath);
    if (st) {
      if (st.isSymbolicLink() || !st.isFile()) throw new BackupError(`기존 .env가 보통 파일이 아니라서 복원할 수 없습니다: ${envPath}`);
      existingEnvText = await fsp.readFile(envPath, "utf8");
      try {
        existingEnv = parseEnvText(existingEnvText);
      } catch {
        throw new BackupError("기존 .env 형식이 올바르지 않아 복원할 수 없습니다 (내용은 표시하지 않습니다).");
      }
    }
  }
  let archiveEnvText = null;
  let archiveEnv = null;
  if (archiveHasEnv) {
    const buf = await readArchiveEnv(archive);
    if (!buf) throw new BackupError("백업에 config/.env가 있다고 되어 있지만 실제로 없습니다");
    archiveEnvText = buf.toString("utf8");
    try {
      archiveEnv = parseEnvText(archiveEnvText);
    } catch {
      throw new BackupError("백업 안의 .env 형식이 올바르지 않아 복원할 수 없습니다 (내용은 표시하지 않습니다).");
    }
  }

  const providedWorking = opts.workingDir !== undefined ? checkUserSetting("WORKING_DIR", opts.workingDir) : undefined;
  const providedMemory = opts.memoryDir !== undefined ? checkUserSetting("LOCAL_MEMORY_DIR", opts.memoryDir) : undefined;
  const providedState = opts.stateDir !== undefined ? checkUserSetting("STATE_DIR", opts.stateDir) : undefined;

  const updates = {};
  let envWillBeWritten = false;
  let effectiveEnv;
  if (archiveHasEnv) {
    Object.assign(updates, restoreEnvUpdates(archiveEnv, {
      platform: process.platform,
      workingDir: providedWorking,
      memoryDir: providedMemory,
      stateDir: providedState,
    }));
    effectiveEnv = parseEnvText(rewriteEnvText(archiveEnvText, updates));
    envWillBeWritten = true;
  } else if (existingEnvText !== null) {
    if (providedWorking !== undefined) updates.WORKING_DIR = providedWorking;
    if (providedMemory !== undefined) updates.LOCAL_MEMORY_DIR = providedMemory;
    if (providedState !== undefined) updates.STATE_DIR = providedState;
    envWillBeWritten = Object.keys(updates).length > 0;
    effectiveEnv = envWillBeWritten ? parseEnvText(rewriteEnvText(existingEnvText, updates)) : existingEnv;
  } else {
    // .env도 없고 백업에도 .env가 없는 경우: 명령줄에서 준 경로(또는 기본값)로 데이터만 복원한다
    effectiveEnv = {
      WORKING_DIR: providedWorking ?? "~/claude-workspace",
      STATE_DIR: providedState ?? ".",
      LOCAL_MEMORY_DIR: providedMemory ?? "~/.operionyx/memory",
    };
  }

  // 대상 .env에 다른 운영체제의 경로가 남아 있으면 복원하지 않는다 (엉뚱한 폴더에 풀리는 것을 막는다)
  const eff = {
    WORKING_DIR: envString(effectiveEnv, "WORKING_DIR", ""),
    STATE_DIR: envString(effectiveEnv, "STATE_DIR", ""),
    LOCAL_MEMORY_DIR: envString(effectiveEnv, "LOCAL_MEMORY_DIR", ""),
    BACKUP_DIR: envString(effectiveEnv, "BACKUP_DIR", ""),
    KNOWLEDGE_DIR: envString(effectiveEnv, "KNOWLEDGE_DIR", ""),
  };
  for (const [name, val] of Object.entries(eff)) {
    if (!val) continue;
    if (/[\r\n\0]/.test(val)) throw new BackupError(`.env의 ${name} 값에 줄바꿈이나 탭이 들어 있어 복원할 수 없습니다`);
    if (process.platform !== "win32" && isWindowsAbsPath(val)) {
      throw new BackupError(
        `.env의 ${name} 값이 윈도우 경로라서 이 운영체제에서는 복원할 수 없습니다: ${val}\n` +
          `--working-dir 와 --memory-dir, --state-dir 로 이 운영체제의 경로를 지정하세요 (예: --working-dir ~/claude-workspace).`,
      );
    }
    if (process.platform === "win32" && val.startsWith("/") && !/^\/[A-Za-z]:/.test(val)) {
      throw new BackupError(`.env의 ${name} 값이 리눅스 절대 경로라서 윈도우에서는 복원할 수 없습니다: ${val}\n--working-dir 등으로 윈도우 경로를 지정하세요.`);
    }
  }

  const paths = resolveBotPaths(botDir, effectiveEnv);
  const targets = { botDir, envPath, workingDir: paths.workingDir, memoryDir: paths.memoryDir, stateDir: paths.stateDir };

  // 복원할 항목과 대상 경로를 미리 맞춰 보고, 이미 파일이 있는지 센다 (검사만 하고 아직 아무것도 쓰지 않는다)
  const expectedMap = new Map(manifest.files.map((f) => [f.path, f]));
  const planned = [];
  for (const f of manifest.files) {
    planned.push({ file: f, map: mapArchivePath(f.path, targets) });
  }
  if (envWillBeWritten && !archiveHasEnv) {
    planned.push({ file: { path: "config/.env", type: "file", virtual: true }, map: { kind: "env", root: botDir, dest: envPath }, virtual: true });
  }
  const conflicts = [];
  for (const item of planned) {
    const { file, map } = item;
    await ensureDirTree(map.root, path.dirname(map.dest), { create: false });
    const st = await lstatOrNull(map.dest);
    item.existing = st;
    if (!st) continue;
    if (file.type === "dir") {
      if (st.isSymbolicLink()) throw new BackupError(`대상 경로에 심볼릭 링크가 있어 복원하지 않습니다: ${map.dest}`);
      if (!st.isDirectory()) conflicts.push(item);
    } else {
      if (st.isDirectory()) throw new BackupError(`폴더가 있는 자리에는 파일을 복원할 수 없습니다: ${map.dest}`);
      conflicts.push(item);
    }
  }
  if (conflicts.length && !opts.force) {
    const sample = conflicts.slice(0, 5).map((c) => `  ${c.file.path} → ${c.map.dest}`).join("\n");
    const more = conflicts.length > 5 ? `\n  … 외 ${conflicts.length - 5}개` : "";
    throw new BackupError(
      `복원할 위치에 이미 파일이 있습니다 (${conflicts.length}개):\n${sample}${more}\n` +
        `덮어쓰려면 --force 를 붙여 다시 실행하세요. 덮어쓰기 전 기존 파일은 backups/pre-restore-… 폴더에 보관합니다.`,
    );
  }

  // --force로 덮어쓸 때는 기존 파일을 먼저 보관한다 (디스코드 토큰이 든 .env 포함, 내용은 출력하지 않음)
  let preRestoreDir = null;
  if (opts.force && conflicts.length) {
    const stamp = stampNow();
    let preDir = path.join(botDir, "backups", `pre-restore-${stamp}`);
    for (let n = 2; fs.existsSync(preDir); n++) preDir = path.join(botDir, "backups", `pre-restore-${stamp}-${n}`);
    await fsp.mkdir(preDir, { recursive: true, mode: 0o700 });
    let saved = 0;
    for (const item of conflicts) {
      const st = item.existing;
      if (!st || !st.isFile()) continue; // 링크·폴더는 따라가지도 복사하지도 않는다
      const dst = joinInside(preDir, item.file.path);
      await fsp.mkdir(path.dirname(dst), { recursive: true, mode: 0o700 });
      await fsp.copyFile(item.map.dest, dst);
      if (!IS_WIN) await fsp.chmod(dst, item.map.kind === "workspace" ? st.mode & 0o777 : 0o600);
      saved += 1;
    }
    if (saved > 0) {
      if (!IS_WIN) await fsp.chmod(preDir, 0o700).catch(() => {});
      preRestoreDir = preDir;
    } else {
      await fsp.rm(preDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  let restoredEnvBuf = null;
  let filesRestored = 0;
  let dirsRestored = 0;
  let contentBytes = 0;
  for await (const entry of readTarGz(archive)) {
    if (entry.path === "manifest.json") continue;
    if (entry.path === "config/.env") {
      if (archiveHasEnv && entry.type === "file") {
        const chunks = [];
        let size = 0;
        for await (const c of entry.read()) {
          size += c.length;
          if (size > MAX_ENV_BYTES) throw new BackupError(".env 파일이 너무 큽니다");
          chunks.push(Buffer.from(c));
        }
        restoredEnvBuf = Buffer.concat(chunks);
      }
      continue;
    }
    const expected = expectedMap.get(entry.path);
    if (!expected) throw new BackupError(`백업 안에 매니페스트에 없는 항목이 있습니다: ${entry.path}`);
    const map = mapArchivePath(entry.path, targets);
    if (entry.type === "dir") {
      if (expected.type !== "dir") throw new BackupError(`백업 항목 종류가 다릅니다: ${entry.path}`);
      const dirMode = map.kind === "memory" ? 0o700 : IS_WIN ? 0o755 : ((expected.mode ?? 0o755) & 0o777) | 0o700;
      const st = await lstatOrNull(map.dest);
      if (st) {
        if (st.isSymbolicLink()) throw new BackupError(`대상 경로에 심볼릭 링크가 있어 복원하지 않습니다: ${map.dest}`);
        if (!st.isDirectory()) {
          if (!opts.force) throw new BackupError(`복원할 위치에 이미 파일이 있습니다: ${map.dest} (덮어쓰려면 --force)`);
          await fsp.rm(map.dest, { force: true });
        }
      }
      await ensureDirTree(map.root, map.dest, { mode: dirMode, create: true });
      if (!IS_WIN) await fsp.chmod(map.dest, dirMode).catch(() => {});
      dirsRestored += 1;
    } else if (entry.type === "file") {
      if (expected.type !== "file") throw new BackupError(`백업 항목 종류가 다릅니다: ${entry.path}`);
      const isPrivate = map.kind !== "workspace";
      const dirMode = isPrivate ? 0o700 : 0o755;
      const fileMode = isPrivate ? 0o600 : IS_WIN ? 0o644 : ((expected.mode ?? 0o644) & 0o777) | 0o600;
      await writeRestoredFile(entry, map.dest, { root: map.root, dirMode, mode: fileMode, force: opts.force, expected });
      filesRestored += 1;
      contentBytes += expected.size;
    } else {
      throw new BackupError(`백업 안에 지원하지 않는 항목이 있습니다: ${entry.path}`);
    }
  }

  let envTextToWrite = null;
  if (archiveHasEnv) {
    if (!restoredEnvBuf) throw new BackupError("백업 안의 .env를 읽지 못했습니다");
    envTextToWrite = rewriteEnvText(restoredEnvBuf.toString("utf8"), updates);
  } else if (envWillBeWritten) {
    envTextToWrite = rewriteEnvText(existingEnvText, updates);
  }
  let envWritten = false;
  if (envTextToWrite !== null) {
    const tmp = path.join(botDir, `.env.operionyx-restore-${process.pid}-${crypto.randomBytes(4).toString("hex")}.tmp`);
    try {
      await fsp.writeFile(tmp, envTextToWrite, { mode: 0o600, flag: "wx" });
      if (!IS_WIN) await fsp.chmod(tmp, 0o600);
      await fsp.rename(tmp, envPath);
      envWritten = true;
      if (archiveHasEnv) {
        filesRestored += 1;
        contentBytes += restoredEnvBuf.length;
      }
    } catch (e) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw new BackupError(`.env를 쓰지 못했습니다: ${e.message}`);
    }
  }

  const finalEnv = envTextToWrite !== null ? parseEnvText(envTextToWrite) : effectiveEnv;
  const finalPaths = resolveBotPaths(botDir, finalEnv);
  // 다른 운영체제에서 만든 백업이면 세션 이어가기 ID를 지워 첫 요청부터 새 세션으로 안전하게 시작하게 한다
  const sourcePlatform = typeof manifest.source?.platform === "string" ? manifest.source.platform : "";
  const crossPlatform = Boolean(sourcePlatform) && sourcePlatform !== process.platform;
  const sessionsReset = crossPlatform ? await resetForeignSessions(path.join(finalPaths.stateDir, "sessions.json")) : 0;
  const hasEnvNow = !!(await lstatOrNull(envPath));
  const warnings = [];
  if (!hasEnvNow) warnings.push("설정 파일(.env)이 없습니다. npm run setup 으로 설정을 만든 뒤 봇을 켜세요.");
  return {
    action: "restore",
    archive: opened.original,
    encrypted: opened.encrypted,
    ...checksum,
    createdAt: manifest.createdAt,
    source: manifest.source,
    crossPlatform,
    sessionsReset,
    includes: manifest.includes,
    files: filesRestored,
    dirs: dirsRestored,
    contentBytes,
    envWritten,
    envUpdatedKeys: Object.keys(updates),
    preRestoreDir,
    target: {
      botDir,
      envPath,
      workingDir: finalPaths.workingDir,
      memoryDir: finalPaths.memoryDir,
      stateDir: finalPaths.stateDir,
      backupDir: finalPaths.backupDir,
    },
    needsEnv: !hasEnvNow,
    warnings,
  };
  } finally {
    await opened.cleanup();
  }
}

/** 백업 폴더 안의 백업 파일 목록 (새 이름 순). */
export async function listBackups(opts = {}) {
  const botDir = path.resolve(opts.botDir || defaultBotDir());
  const { env } = await readBotEnv(botDir, { required: false });
  const paths = resolveBotPaths(botDir, env);
  let names;
  try {
    names = await fsp.readdir(paths.backupDir);
  } catch (e) {
    if (e.code === "ENOENT") return { action: "list", backupDir: paths.backupDir, archives: [] };
    throw new BackupError(`백업 폴더를 읽지 못했습니다: ${paths.backupDir} (${e.code || e.message})`);
  }
  const archives = [];
  for (const name of names.filter((n) => BACKUP_FILE_RE.test(n)).sort()) {
    const p = path.join(paths.backupDir, name);
    const st = await lstatOrNull(p);
    if (st && st.isFile()) {
      archives.push({ archive: p, name, bytes: st.size, mtime: Math.floor(st.mtimeMs / 1000), encrypted: await isEncryptedBackup(p) });
    }
  }
  return { action: "list", backupDir: paths.backupDir, archives };
}

/** 오래된 백업 파일을 보관 개수(keep)·기간(maxAgeDays)·전체 크기(maxTotalBytes) 기준으로 정리한다. pre-restore 폴더는 건드리지 않는다. */
export async function pruneBackups(opts = {}) {
  const botDir = path.resolve(opts.botDir || defaultBotDir());
  const { env } = await readBotEnv(botDir, { required: false });
  const paths = resolveBotPaths(botDir, env);
  const backupDir = opts.backupDir ? path.resolve(opts.backupDir) : paths.backupDir;
  const keep = Number.isFinite(Number(opts.keep)) ? Math.max(0, Math.floor(Number(opts.keep))) : 0;
  const maxAgeDays = Number.isFinite(Number(opts.maxAgeDays)) ? Math.max(0, Number(opts.maxAgeDays)) : 0;
  const maxTotalBytes = Number.isFinite(Number(opts.maxTotalBytes)) ? Math.max(0, Math.floor(Number(opts.maxTotalBytes))) : 0;
  const dryRun = opts.dryRun === true;
  const nowMs = opts.now !== undefined ? new Date(opts.now).getTime() : Date.now();
  if (!keep && !maxAgeDays && !maxTotalBytes) return { action: "prune", backupDir, kept: [], removed: [], dryRun };
  let names;
  try {
    names = await fsp.readdir(backupDir);
  } catch (e) {
    if (e.code === "ENOENT") return { action: "prune", backupDir, kept: [], removed: [], dryRun };
    throw new BackupError(`백업 폴더를 읽지 못했습니다: ${backupDir} (${e.code || e.message})`);
  }
  const entries = [];
  for (const name of names.filter((n) => BACKUP_FILE_RE.test(n))) {
    const archive = path.join(backupDir, name);
    const st = await lstatOrNull(archive);
    if (!st || st.isSymbolicLink() || !st.isFile()) continue;
    entries.push({ archive, name, bytes: st.size, mtimeMs: st.mtimeMs });
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  const kept = [];
  const removed = [];
  const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;
  let keptBytes = 0;
  entries.forEach((entry, index) => {
    const reasons = [];
    if (keep > 0 && index >= keep) reasons.push("keep");
    if (maxAgeMs > 0 && nowMs - entry.mtimeMs > maxAgeMs) reasons.push("age");
    // 전체 용량 제한 때문에 가장 최근 백업까지 지우지는 않는다 (방금 만든 백업이 사라지면 안 됨)
    if (!reasons.length && maxTotalBytes > 0 && kept.length > 0 && keptBytes + entry.bytes > maxTotalBytes) reasons.push("size");
    if (!reasons.length) {
      keptBytes += entry.bytes;
      kept.push({ archive: entry.archive, name: entry.name, bytes: entry.bytes, mtime: Math.floor(entry.mtimeMs / 1000) });
      return;
    }
    removed.push({ archive: entry.archive, name: entry.name, bytes: entry.bytes, reason: reasons.join("+") });
  });
  if (!dryRun) {
    for (const r of removed) {
      await fsp.rm(r.archive, { force: true });
      await fsp.rm(checksumPathFor(r.archive), { force: true }).catch(() => {});
    }
  }
  return { action: "prune", backupDir, kept, removed, dryRun };
}

/**
 * 자동 백업 실행기. intervalHours마다 한 번 실행하고, 실패하면 retryMs 뒤 다시 시도한다.
 * run(options)이 createBackup 결과를 돌려주고, notify({ok, result|error, state})로 성공·실패를 알린다.
 */
export function createBackupScheduler({
  run = createBackup,
  notify = async () => {},
  log = () => {},
  state = {},
  saveState = () => {},
  now = () => Date.now(),
  intervalHours = 24,
  retryMs = 60 * 60_000,
  options = {},
} = {}) {
  let running = false;
  const intervalMs = Math.max(0, Number(intervalHours) || 0) * 60 * 60_000;
  return async function maybeRunBackup() {
    if (!(intervalMs > 0)) return { skipped: true, reason: "disabled" };
    if (running) return { skipped: true, reason: "running" };
    const nowMs = typeof now === "function" ? Number(now()) : Date.now();
    const lastAt = Date.parse(state.lastAt || "");
    const lastAttempt = Date.parse(state.lastAttemptAt || "");
    const failed = Boolean(state.lastError);
    const due = failed
      ? !Number.isFinite(lastAttempt) || nowMs - lastAttempt >= retryMs
      : !Number.isFinite(lastAt) || nowMs - lastAt >= intervalMs;
    if (!due) return { skipped: true, reason: "not-due" };
    running = true;
    state.lastAttemptAt = new Date(nowMs).toISOString();
    try {
      const result = await run(options);
      state.lastAt = new Date(nowMs).toISOString();
      state.lastArchive = result?.archive ? path.basename(result.archive) : "";
      state.lastBytes = Number(result?.bytes) || 0;
      state.lastEncrypted = result?.encrypted === true;
      state.lastSha256 = String(result?.sha256 || "");
      state.lastPruned = Number(result?.pruned?.removed?.length) || 0;
      if (result?.remote && typeof result.remote === "object") {
        state.lastRemoteOk = result.remote.ok !== false;
        state.lastRemote = result.remote.ok === false ? "" : `${result.remote.bucket || ""}/${result.remote.key || ""}`.replace(/^\/+/, "");
        state.lastRemoteError = result.remote.ok === false ? String(result.remote.error || "원격 업로드 실패").slice(0, 300) : "";
      }
      state.lastError = "";
      try {
        saveState(state);
      } catch (e) {
        log("warn", `자동 백업 상태를 저장하지 못했어요: ${e?.message || e}`);
      }
      log(
        "info",
        `자동 백업 완료: ${state.lastArchive || result?.archive || "(이름 없음)"} (${state.lastBytes}바이트, 정리 ${state.lastPruned}개${state.lastEncrypted ? ", 암호화" : ""})`,
      );
      if (state.lastRemoteOk === false) log("warn", `자동 백업 원격 업로드 실패: ${state.lastRemoteError || "알 수 없는 오류"}`);
      try {
        await notify({ ok: true, result, state });
      } catch (e) {
        log("warn", `자동 백업 알림 실패: ${e?.message || e}`);
      }
      return { ok: true, result };
    } catch (e) {
      state.lastError = String(e?.message || e).slice(0, 300);
      try {
        saveState(state);
      } catch (e2) {
        log("warn", `자동 백업 상태를 저장하지 못했어요: ${e2?.message || e2}`);
      }
      log("warn", `자동 백업 실패: ${state.lastError}`);
      try {
        await notify({ ok: false, error: state.lastError, state });
      } catch (e2) {
        log("warn", `자동 백업 알림 실패: ${e2?.message || e2}`);
      }
      return { ok: false, error: state.lastError };
    } finally {
      running = false;
    }
  };
}
