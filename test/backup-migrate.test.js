// 윈도우 ↔ 리눅스 백업 이전 시험: .env 경로·CLAUDE_BIN·샌드박스 경로 변환, 다른 OS의 세션 ID 초기화.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { writeTarGz } from "../tools/backup-tar.mjs";
import { restoreBackup, restoreEnvUpdates } from "../tools/backup-core.mjs";

const repo = path.resolve(import.meta.dirname, "..");
const tool = path.join(repo, "tools", "backup.mjs");
const isWin = process.platform === "win32";
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const SECRET = "migrate-secret-token-DO-NOT-PRINT-1234567890";

function mktemp() {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "op-backup-migrate-")));
}
function run(args) {
  const r = spawnSync(process.execPath, [tool, ...args], { encoding: "utf8", timeout: 120_000 });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", out: `${r.stdout || ""}${r.stderr || ""}` };
}

/** 다른 OS에서 만든 것처럼 manifest.source.platform을 정해 합성 백업을 만든다. */
async function makeArchive(root, { sourcePlatform, envText, sessions }) {
  const mtime = Math.floor(Date.now() / 1000);
  const files = [
    { path: "config/.env", data: Buffer.from(envText, "utf8"), mode: 0o600 },
    { path: "state/sessions.json", data: Buffer.from(JSON.stringify(sessions, null, 2), "utf8"), mode: 0o600 },
    { path: "state/lock.json", data: Buffer.from('{"schedules_paused":false,"auth":{"version":1,"usedCounter":123,"fails":[]}}\n', "utf8"), mode: 0o600 },
    { path: "memory/note.md", data: Buffer.from("memory\n", "utf8"), mode: 0o600 },
    { path: "workspace/hello.txt", data: Buffer.from("hello\n", "utf8"), mode: 0o644 },
  ];
  const manifest = {
    format: "operionyx-backup",
    version: 1,
    createdAt: new Date().toISOString(),
    source: { platform: sourcePlatform },
    includes: { env: true, state: true, memory: true, workspace: true },
    files: files.map((f) => ({ path: f.path, type: "file", size: f.data.length, sha256: sha256(f.data), mode: f.mode })),
  };
  const archive = path.join(root, `from-${sourcePlatform}.tar.gz`);
  await writeTarGz(archive, [
    { path: "manifest.json", type: "file", data: Buffer.from(JSON.stringify(manifest, null, 2), "utf8"), mode: 0o600, mtime },
    ...files.map((f) => ({ ...f, type: "file", mtime })),
  ]);
  return archive;
}

function envFor(sourcePlatform) {
  const common = [
    `DISCORD_BOT_TOKEN=${SECRET}`,
    "ALLOWED_USER_IDS=123456789012345678",
    "AGENT_BACKEND=local",
    "LOCAL_BASE_URL=http://127.0.0.1:8080/v1",
    "LOCAL_MODEL=qwen4",
    "STATE_DIR=.",
    "BACKUP_PASSWORD=",
  ];
  const paths =
    sourcePlatform === "win32"
      ? [
          "WORKING_DIR='G:\\ai\\workspace'",
          "LOCAL_MEMORY_DIR='G:\\ai\\memory'",
          "BACKUP_DIR='D:\\backups'",
          "KNOWLEDGE_DIR='G:\\ai\\bot\\operionyx-demo\\knowledge'",
          "CLAUDE_BIN='C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd'",
          "SANDBOX_DENY_READ='C:\\secret,~/.ssh,/srv/private'",
        ]
      : [
          "WORKING_DIR='/home/me/ws'",
          "LOCAL_MEMORY_DIR='/home/me/mem'",
          "BACKUP_DIR='/var/backups'",
          "KNOWLEDGE_DIR='/srv/knowledge'",
          "CLAUDE_BIN='/usr/local/bin/claude'",
          "SANDBOX_DENY_READ='/etc/secret,~/.ssh,C:\\win'",
        ];
  // WORKING_DIR·STATE_DIR·LOCAL_MEMORY_DIR은 복원할 때 새 경로로 바뀌므로 뒤에 둔다
  return [...common, ...paths].join("\n") + "\n";
}

const SESSIONS = {
  claudeChannel: { id: "claude-session-from-other-os", runs: 2, carry: "이전 대화 요약" },
  localChannel: {
    id: "local-session-id",
    runs: 1,
    local: { messages: [{ role: "assistant", content: "로컬 기록" }], updated_at: 1 },
  },
};

test("다른 OS 백업 복원: .env 경로·CLAUDE_BIN·샌드박스 경로를 바꾸고 세션 이어가기 ID를 초기화한다", async () => {
  const root = mktemp();
  try {
    const sourcePlatform = isWin ? "linux" : "win32";
    const archive = await makeArchive(root, { sourcePlatform, envText: envFor(sourcePlatform), sessions: SESSIONS });
    const dst = path.join(root, "dst-bot");
    fs.mkdirSync(dst);
    const r = await restoreBackup(archive, {
      botDir: dst, workingDir: "migrated-ws", memoryDir: "migrated-mem", stateDir: "migrated-state",
    });
    assert.equal(r.crossPlatform, true);
    assert.equal(r.sessionsReset, 2, "두 채널의 이전 OS 세션 ID를 초기화");
    assert.equal(r.source.platform, sourcePlatform);

    const envText = fs.readFileSync(path.join(dst, ".env"), "utf8");
    const env = Object.fromEntries(
      envText.split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => {
        const i = l.indexOf("=");
        return [l.slice(0, i), l.slice(i + 1).replace(/^'|'$/g, "")];
      }),
    );
    assert.equal(env.DISCORD_BOT_TOKEN, SECRET, "토큰은 그대로");
    assert.equal(env.ALLOWED_USER_IDS, "123456789012345678");
    assert.equal(env.AGENT_BACKEND, "local");
    assert.equal(env.LOCAL_BASE_URL, "http://127.0.0.1:8080/v1", "로컬 모델 주소는 그대로");
    assert.equal(env.WORKING_DIR, "migrated-ws");
    assert.equal(env.LOCAL_MEMORY_DIR, "migrated-mem");
    assert.equal(env.STATE_DIR, "migrated-state");
    assert.equal(env.BACKUP_DIR, "backups", "다른 OS 절대 경로는 기본값으로");
    assert.equal(env.KNOWLEDGE_DIR, "", "다른 OS 지식 폴더는 기본값(STATE_DIR/knowledge)으로");
    assert.equal(env.CLAUDE_BIN, "claude", "다른 OS의 Claude 실행 파일 경로는 PATH의 claude로");
    assert.equal(env.SANDBOX_DENY_READ, isWin ? "~/.ssh,C:\\win" : "~/.ssh,/srv/private", "다른 OS 절대 경로만 제외");
    if (!isWin) assert.equal(fs.statSync(path.join(dst, ".env")).mode & 0o777, 0o600);

    const sessions = JSON.parse(fs.readFileSync(path.join(dst, "migrated-state", "sessions.json"), "utf8"));
    assert.equal(sessions.claudeChannel.id, undefined, "다른 OS Claude 세션 ID 제거");
    assert.equal(sessions.claudeChannel.carry, "이전 대화 요약", "대화 요약은 유지");
    assert.equal(sessions.localChannel.id, undefined, "로컬 세션 ID도 새로 만들도록 제거");
    assert.deepEqual(sessions.localChannel.local.messages, [{ role: "assistant", content: "로컬 기록" }], "로컬 대화 기록은 유지");
    assert.equal(fs.readFileSync(path.join(dst, "migrated-ws", "hello.txt"), "utf8"), "hello\n");
    assert.equal(fs.readFileSync(path.join(dst, "migrated-mem", "note.md"), "utf8"), "memory\n");
    assert.equal(fs.readFileSync(path.join(dst, "migrated-state", "lock.json"), "utf8").includes('"usedCounter":123'), true);

    // 복원된 .env로 봇이 실제로 설정을 읽고 감사 로그·상태 초기화까지 문제없이 시작하는지 확인한다
    // (Discord 연결은 하지 않고, 설정 검증·감사 체인 초기화·작업/상태 폴더 사용 경로를 본다)
    const childEnv = { ...process.env };
    for (const k of [
      "DISCORD_BOT_TOKEN", "ALLOWED_USER_IDS", "WORKING_DIR", "STATE_DIR", "LOCAL_MEMORY_DIR", "LOCAL_BASE_URL",
      "LOCAL_MODEL", "AGENT_BACKEND", "CLAUDE_BIN", "TOTP_SECRET", "KNOWLEDGE_DIR", "BACKUP_DIR", "SANDBOX_DENY_READ",
    ]) delete childEnv[k];
    const botUrl = pathToFileURL(path.join(repo, "bot.js")).href;
    const script = `try { const m = await import(${JSON.stringify(botUrl)}); console.log(JSON.stringify({ configDir: m.CONFIG_DIR, workingDir: m.WORKING_DIR, stateDir: m.STATE_DIR })); process.exit(0); } catch (e) { console.error(e?.stack || e); process.exit(1); }`;
    const boot = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: dst, env: childEnv, encoding: "utf8", timeout: 60_000 });
    assert.equal(boot.status, 0, `${boot.stdout}\n${boot.stderr}`);
    const bootInfo = JSON.parse(boot.stdout.trim().split("\n").pop());
    assert.equal(path.resolve(bootInfo.configDir), fs.realpathSync.native(dst), "복원된 .env를 봇 폴더에서 읽음");
    assert.equal(path.resolve(bootInfo.workingDir), path.join(fs.realpathSync.native(dst), "migrated-ws"), "작업 폴더가 복원 위치를 가리킴");
    assert.equal(path.resolve(bootInfo.stateDir), path.join(fs.realpathSync.native(dst), "migrated-state"), "상태 폴더가 복원 위치를 가리킴");
    assert.equal(fs.existsSync(path.join(dst, "migrated-state", "audit.key")), true, "복원 후 봇이 감사 로그 열쇠를 초기화");
    assert.equal(fs.existsSync(path.join(dst, "migrated-state", "audit-integrity.json")), true, "복원 후 봇이 감사 봉인을 초기화");
    assert.equal(fs.existsSync(path.join(dst, "migrated-ws")), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("다른 OS 백업 복원: 같은 OS 백업은 세션 ID를 그대로 두고, CLI가 이전 안내를 비밀값 없이 보여 준다", async () => {
  const root = mktemp();
  try {
    // 같은 OS: 세션 ID 유지
    const sameArchive = await makeArchive(root, {
      sourcePlatform: process.platform,
      envText: `DISCORD_BOT_TOKEN=${SECRET}\nALLOWED_USER_IDS=1\nAGENT_BACKEND=local\nLOCAL_BASE_URL=http://127.0.0.1:8080/v1\nSTATE_DIR=.\n`,
      sessions: SESSIONS,
    });
    const sameDst = path.join(root, "same-bot");
    fs.mkdirSync(sameDst);
    const same = await restoreBackup(sameArchive, {
      botDir: sameDst, workingDir: "same-ws", memoryDir: "same-mem", stateDir: "same-state",
    });
    assert.equal(same.crossPlatform, false);
    assert.equal(same.sessionsReset, 0);
    const sameSessions = JSON.parse(fs.readFileSync(path.join(sameDst, "same-state", "sessions.json"), "utf8"));
    assert.equal(sameSessions.claudeChannel.id, "claude-session-from-other-os");

    // 다른 OS: CLI 출력 안내
    const sourcePlatform = isWin ? "linux" : "win32";
    const archive = await makeArchive(root, { sourcePlatform, envText: envFor(sourcePlatform), sessions: SESSIONS });
    const dst = path.join(root, "cli-bot");
    fs.mkdirSync(dst);
    const r = run(["restore", archive, "--bot-dir", dst, "--working-dir", "cli-ws", "--memory-dir", "cli-mem", "--state-dir", "cli-state", "--no-install"]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /백업에서 복원했습니다/);
    assert.match(r.out, new RegExp(`다른 운영체제 백업\\(${sourcePlatform} → ${process.platform}\\)`));
    assert.match(r.out, /세션 ID 2개 초기화\(대화 요약·로컬 기록은 유지\)/);
    assert.ok(!r.out.includes(SECRET), "복원 출력에 토큰을 찍지 않음");

    const jsonDst = path.join(root, "json-bot");
    fs.mkdirSync(jsonDst);
    const jr = run(["restore", archive, "--bot-dir", jsonDst, "--working-dir", "jws", "--memory-dir", "jmem", "--state-dir", "jstate", "--no-install", "--json"]);
    assert.equal(jr.status, 0, jr.out);
    const j = JSON.parse(jr.stdout);
    assert.equal(j.crossPlatform, true);
    assert.equal(j.sessionsReset, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("restoreEnvUpdates: 리눅스·윈도우 방향 모두에서 경로를 안전하게 바꾼다", () => {
  const winEnv = {
    AGENT_BACKEND: "local",
    WORKING_DIR: "G:\\ai\\workspace",
    LOCAL_MEMORY_DIR: "G:\\ai\\memory",
    BACKUP_DIR: "D:\\backups",
    KNOWLEDGE_DIR: "G:\\ai\\knowledge",
    CLAUDE_BIN: "C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd",
    SANDBOX_DENY_READ: "C:\\secret,~/.ssh,/srv/private",
  };
  const linuxUpdates = restoreEnvUpdates(winEnv, { platform: "linux" });
  assert.equal(linuxUpdates.WORKING_DIR, "~/claude-workspace");
  assert.equal(linuxUpdates.LOCAL_MEMORY_DIR, "~/.operionyx/memory");
  assert.equal(linuxUpdates.STATE_DIR, ".");
  assert.equal(linuxUpdates.BACKUP_DIR, "backups");
  assert.equal(linuxUpdates.KNOWLEDGE_DIR, "");
  assert.equal(linuxUpdates.CLAUDE_BIN, "claude");
  assert.equal(linuxUpdates.SANDBOX_DENY_READ, "~/.ssh,/srv/private");

  const linuxEnv = {
    AGENT_BACKEND: "claude",
    BACKUP_DIR: "/var/backups",
    KNOWLEDGE_DIR: "/srv/knowledge",
    CLAUDE_BIN: "/usr/local/bin/claude",
    SANDBOX_DENY_READ: "/etc/secret,~/.ssh,C:\\win",
  };
  const winUpdates = restoreEnvUpdates(linuxEnv, { platform: "win32" });
  assert.equal(winUpdates.WORKING_DIR, "~/claude-workspace");
  assert.equal("LOCAL_MEMORY_DIR" in winUpdates, false, "Claude 백엔드이고 기억 키가 없으면 넣지 않음");
  assert.equal(winUpdates.BACKUP_DIR, "backups");
  assert.equal(winUpdates.KNOWLEDGE_DIR, "");
  assert.equal(winUpdates.CLAUDE_BIN, "claude");
  assert.equal(winUpdates.SANDBOX_DENY_READ, "~/.ssh,C:\\win");

  // 사용자가 지정한 경로는 그대로 우선하고, 같은 OS의 상대 경로는 유지·정규화한다
  const custom = restoreEnvUpdates(
    { BACKUP_DIR: "backups\\daily", KNOWLEDGE_DIR: "knowledge\\sub", CLAUDE_BIN: "tools\\claude.cmd", SANDBOX_DENY_READ: "~/.ssh" },
    { platform: "linux", workingDir: "my-ws", memoryDir: "my-mem", stateDir: "my-state" },
  );
  assert.equal(custom.WORKING_DIR, "my-ws");
  assert.equal(custom.LOCAL_MEMORY_DIR, "my-mem");
  assert.equal(custom.STATE_DIR, "my-state");
  assert.equal(custom.BACKUP_DIR, "backups/daily");
  assert.equal(custom.KNOWLEDGE_DIR, "knowledge/sub");
  assert.equal(custom.CLAUDE_BIN, "claude");
  assert.equal("SANDBOX_DENY_READ" in custom, false, "바꿀 것이 없으면 값을 건드리지 않음");
});
