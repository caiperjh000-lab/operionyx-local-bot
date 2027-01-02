// 백업·복원에 쓰는 .env 읽기/고치기와 경로 도우미.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";

export const STATE_FILES = ["sessions.json", "schedules.json", "hosts.json", "usage.json", "lock.json", "learning.json", "weather.json", "transit.json", "home.json", "stops.json", "subway.json", "autonomy.json", "backup.json", "updates.json", "review.json", "state.db", "learning-report.json", "audit.log", "audit.log.1", "audit.key", "audit-integrity.json", "ml-model.json"];
export const STATE_FILE_SET = new Set(STATE_FILES);

export function expandHome(p) {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function isWindowsAbsPath(p) {
  return /^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p) || /^\/\//.test(p);
}

/** .env 글을 KEY→값 객체로 읽는다. 값은 절대 화면에 찍지 않는다. */
export function parseEnvText(text) {
  return parseEnv(String(text));
}

/** .env에 적을 값 하나를 만든다. 줄바꿈·NUL은 거부한다. */
export function formatEnvValue(value) {
  const v = String(value);
  if (/[\r\n\0]/.test(v)) throw new Error(".env 값에 줄바꿈이나 널 문자를 넣을 수 없습니다");
  if (v === "") return "";
  if (/^[A-Za-z0-9_./~:@+\\-]+$/.test(v) && !v.includes("#")) return v;
  if (!v.includes("'")) return `'${v}'`;
  // 작은따옴표가 들어 있으면 큰따옴표로 감싸고 역슬래시·큰따옴표를 이스케이프한다.
  return `"${v.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/**
 * .env 글에서 updates의 키만 바꾼다. 나머지 줄(주석·빈 줄·다른 설정)은 그대로 둔다.
 * updates에 있는데 원래 없던 키는 맨 끝에 덧붙인다.
 */
export function rewriteEnvText(text, updates) {
  const src = String(text ?? "");
  const eol = src.includes("\r\n") ? "\r\n" : "\n";
  const out = [];
  const seen = new Set();
  const lines = src.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    const m = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*)=/.exec(line);
    if (m && Object.prototype.hasOwnProperty.call(updates, m[2])) {
      if (!seen.has(m[2])) {
        out.push(`${m[1]}${m[2]}=${formatEnvValue(updates[m[2]])}`);
        seen.add(m[2]);
      }
      // 같은 키가 여러 번 있으면 마지막 값이 이기므로, 앞의 중복 줄은 지운다.
      continue;
    }
    out.push(line);
  }
  for (const [key, value] of Object.entries(updates)) {
    if (!seen.has(key)) out.push(`${key}=${formatEnvValue(value)}`);
  }
  return out.join(eol) + eol;
}

/** 백업 경로 하나를 검사한다. manifest.json이 아니면 config/.env, state/<정해진 파일>, memory/…, workspace/…만 허용. */
export function validateArchivePath(raw, { allowManifest = false } = {}) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 4096) throw new Error("백업 안의 경로가 올바르지 않습니다");
  if (raw.includes("\0") || raw.includes("\\") || /[\x00-\x1f\x7f]/.test(raw)) throw new Error("백업 안의 경로에 쓸 수 없는 문자가 있습니다");
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) throw new Error("백업 안의 경로가 절대 경로입니다");
  if (raw.endsWith("/")) throw new Error("백업 안의 경로가 올바르지 않습니다");
  const parts = raw.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) throw new Error("백업 안의 경로가 허용 범위를 벗어났습니다");
  if (raw === "manifest.json") {
    if (allowManifest) return raw;
    throw new Error("백업 안의 경로가 허용 범위를 벗어났습니다");
  }
  const [top, ...rest] = parts;
  if (top === "config") {
    if (rest.length !== 1 || rest[0] !== ".env") throw new Error("백업 안의 설정 경로가 허용 범위를 벗어났습니다");
    return raw;
  }
  if (top === "state") {
    if (rest.length === 1 && STATE_FILE_SET.has(rest[0])) return raw;
    // 지식 폴더(STATE_DIR/knowledge)의 파일·하위 폴더는 state/knowledge/… 로만 허용한다
    if (rest[0] === "knowledge" && rest.length >= 2) return raw;
    throw new Error("백업 안의 상태 파일 경로가 허용 범위를 벗어났습니다");
  }
  if (top === "memory" || top === "workspace") {
    if (rest.length === 0) throw new Error("백업 안의 경로가 허용 범위를 벗어났습니다");
    return raw;
  }
  throw new Error("백업 안의 경로가 허용 범위를 벗어났습니다");
}

/** 상대 경로 옵션은 봇 폴더 기준, ~는 홈 폴더 기준으로 푼다. POSIX에서 윈도우 절대 경로는 거부한다. */
export function resolveTargetPath(value, baseDir, platform = process.platform) {
  const v = String(value);
  if (/[\r\n\0]/.test(v)) throw new Error("경로 값에 줄바꿈이나 널 문자를 넣을 수 없습니다");
  if (platform !== "win32" && isWindowsAbsPath(v)) {
    throw new Error(`이 운영체제에서는 윈도우 경로를 쓸 수 없습니다: ${v} (예: ~/claude-workspace 처럼 적으세요)`);
  }
  return path.resolve(baseDir, expandHome(v));
}

/** 백업 파일 안에 적힌 상대 경로(POSIX 구분자)를 대상 폴더 기준 절대 경로로 바꾸고, 밖으로 벗어나지 않는지 확인한다. */
export function joinInside(rootDir, relPosix) {
  const rel = relPosix.split("/").join(path.sep);
  const full = path.resolve(rootDir, rel);
  const root = path.resolve(rootDir);
  const back = path.relative(root, full);
  if (!back || back.startsWith("..") || path.isAbsolute(back)) throw new Error("백업 안의 경로가 대상 폴더를 벗어났습니다");
  return full;
}

/** .env에 적힌 경로 값을 봇과 같은 규칙으로 실제 경로로 바꾼다 (봇 폴더 기준). */
export function resolveEnvPath(value, baseDir) {
  return path.resolve(baseDir, expandHome(String(value)));
}

/** Claude Code가 쓰는 기억 폴더를 봇과 같은 방식으로 짐작한다 (LOCAL_MEMORY_DIR가 없을 때). */
export function guessClaudeMemoryDir(workingDir, home = os.homedir(), configDir = process.env.CLAUDE_CONFIG_DIR) {
  let root = path.resolve(workingDir);
  for (let d = root; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) {
      root = d;
      break;
    }
    if (d === path.dirname(d)) break;
  }
  const base = configDir || path.join(home, ".claude");
  return path.join(base, "projects", root.replace(/[^A-Za-z0-9]/g, "-"), "memory");
}
