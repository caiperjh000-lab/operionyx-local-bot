// 주간 자동 smoke: 봇이 실제로 켜져 디스코드 접속 단계까지 가는지 확인한다.
// 임시 폴더에서 돌므로 운영 중인 봇·디스코드 상태를 건드리지 않는다.
// 가짜 토큰을 쓰므로 디스코드가 거부하는 것이 정상이며, 거부 안내가 나오면 통과다.
// 쓰는 법: node scripts/smoke.mjs  (성공 0, 실패 1. 결과는 logs/smoke.log에도 남긴다)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOG_FILE = path.join(BOT_DIR, "logs", "smoke.log");
const lines = [];
const ok = (m) => { lines.push(`[OK] ${m}`); console.log(`[OK] ${m}`); };
const bad = (m) => { lines.push(`[FAIL] ${m}`); console.log(`[FAIL] ${m}`); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-smoke-"));
// 봇이 켜지면 자기 프로세스 번호를 봇 폴더의 bot.pid에 적는다. 운영 중인 봇의 것을 지우지 않도록 원래 값을 보존한다.
const pidFile = path.join(BOT_DIR, "bot.pid");
const pidBackup = fs.existsSync(pidFile) ? fs.readFileSync(pidFile, "utf8") : null;

try {
  fs.mkdirSync(path.join(tmp, "ws"));
  fs.mkdirSync(path.join(tmp, "state"));
  const env = {
    ...process.env,
    DISCORD_BOT_TOKEN: "aaaaaaaaaaaaaaaaaaaaaaaa.bbbbbb.cccccccccccccccccccccccccccc",
    ALLOWED_USER_IDS: "123456789012345678",
    WORKING_DIR: path.join(tmp, "ws"),
    STATE_DIR: path.join(tmp, "state"),
    PROGRESS_REPORT_SEC: "0",
    // 이 단계까지 오는 데 Claude를 실행할 일은 없다. 실행 파일 자리에는 node를 넣는다 (CI와 같은 요령).
    CLAUDE_BIN: process.execPath,
  };
  delete env.TOTP_SECRET;

  const r = spawnSync(process.execPath, ["bot.js"], {
    cwd: BOT_DIR, env, encoding: "utf8", windowsHide: true, timeout: 120_000,
  });
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;

  if (r.error) bad(`bot.js를 실행하지 못했다: ${r.error.message}`);
  else if (r.status !== 1) bad(`종료 값이 1이 아니다: ${r.status} (디스코드 거부로 끝나야 1)`);
  else if (!out.includes("시작 실패: 디스코드가 봇 토큰을 거부했습니다")) bad("거부 안내가 없다. 봇이 접속 단계까지 가지 못했다.");
  else if (/TypeError|ReferenceError|SyntaxError|MODULE_NOT_FOUND/.test(out)) bad("시작 전에 내부 오류가 났다.");
  else ok("봇이 켜져 디스코드 접속 단계까지 갔고, 가짜 토큰을 거부했다 (정상)");
} catch (e) {
  bad(`smoke 실행 중 오류: ${e.message}`);
} finally {
  // bot.pid 복원: smoke 봇이 지웠거나 자기 번호를 남겼으면 원래대로 돌려놓는다.
  try {
    if (pidBackup === null) fs.rmSync(pidFile, { force: true });
    else fs.writeFileSync(pidFile, pidBackup);
  } catch { /* 복원에 실패해도 시험 결과는 낸다 */ }
  fs.rmSync(tmp, { recursive: true, force: true });
}

try {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}]\n${lines.join("\n")}\n\n`);
} catch { /* 로그 쓰기에 실패해도 종료 값은 그대로 낸다 */ }

process.exit(lines.some((l) => l.startsWith("[FAIL]")) ? 1 : 0);
