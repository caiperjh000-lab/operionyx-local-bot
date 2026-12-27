// 백업·복원 도구(tools/backup.mjs)와 관리 스크립트 연결 시험.
// Windows·Linux·macOS 어디서나 임시 폴더에서 실제로 만들고·검사하고·복원해 본다.
// 실제 봇 폴더·.env·홈 폴더는 건드리지 않는다 (홈 폴더 기본값 시험은 임시 HOME/USERPROFILE로 돌린다).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { readTarGz, writeTarGz } from "../tools/backup-tar.mjs";
import { createBackupScheduler } from "../tools/backup-core.mjs";

const repo = path.resolve(import.meta.dirname, "..");
const tool = path.join(repo, "tools", "backup.mjs");
const isWin = process.platform === "win32";
const SECRET = "test-secret-token-DO-NOT-PRINT-1234567890";
const TOTP = "JBSWY3DPEHPK3PXP";
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

function mktemp() {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "op-backup-")));
}

function run(args, opts = {}) {
  const r = spawnSync(process.execPath, [tool, ...args], { encoding: "utf8", timeout: 120_000, ...opts });
  const stdout = r.stdout || "";
  const stderr = r.stderr || "";
  return { status: r.status, stdout, stderr, out: `${stdout}${stderr}` };
}

/** 임시 봇 폴더: .env(비밀값 포함), 상태 파일, 기억, 작업 폴더를 만든다. 경로 설정은 봇 폴더 기준 상대 경로(ws, mem, state). */
function makeSource(root) {
  const bot = path.join(root, "src-bot");
  const ws = path.join(bot, "ws");
  const mem = path.join(bot, "mem");
  const state = path.join(bot, "state");
  fs.mkdirSync(path.join(ws, "sub"), { recursive: true });
  fs.mkdirSync(path.join(ws, "node_modules", "pkg"), { recursive: true });
  fs.mkdirSync(path.join(ws, ".discord-attachments"), { recursive: true });
  fs.mkdirSync(path.join(mem, "notes"), { recursive: true });
  fs.mkdirSync(path.join(state, "knowledge", "notes"), { recursive: true });
  fs.writeFileSync(
    path.join(bot, ".env"),
    [
      `DISCORD_BOT_TOKEN=${SECRET}`,
      `TOTP_SECRET=${TOTP}`,
      "AGENT_BACKEND=local",
      "WORKING_DIR=ws",
      "LOCAL_MEMORY_DIR=mem",
      "STATE_DIR=state",
      // 다른 운영체제의 절대 경로: 복원할 때 기본값(STATE_DIR/knowledge)으로 되돌려야 한다
      `KNOWLEDGE_DIR=${isWin ? "/srv/learn" : "'C:\\learn'"}`,
      "CUSTOM='값 유지'",
      "",
    ].join("\n"),
  );
  const longName = `${"아주 긴 이름 ".repeat(8)}끝.txt`;
  fs.writeFileSync(path.join(ws, "hello.txt"), "hello\n");
  fs.writeFileSync(path.join(ws, "sub", "한글 파일.txt"), "한글 내용\n");
  fs.writeFileSync(path.join(ws, "sub", longName), "긴 이름 내용\n"); // tar PAX 긴 경로 시험
  fs.writeFileSync(path.join(ws, "node_modules", "pkg", "index.js"), "skip\n");
  fs.writeFileSync(path.join(ws, ".discord-attachments", "img.png"), "skip\n");
  fs.writeFileSync(path.join(mem, "notes", "a.md"), "memory\n");
  for (const f of ["sessions.json", "schedules.json", "hosts.json", "usage.json", "lock.json", "learning.json", "audit.log", "audit.log.1"]) {
    fs.writeFileSync(path.join(state, f), `${f}\n`);
  }
  fs.writeFileSync(path.join(state, "knowledge", "notes", "learn.md"), "학습 지식\n");
  fs.writeFileSync(path.join(state, "not-whitelisted.txt"), "state whitelist\n");
  // 작업 폴더 밖을 가리키는 링크는 백업에서 건너뛰어야 한다 (POSIX에서만 만들 수 있는 환경이 많아 윈도우에서는 생략)
  if (!isWin) {
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "secret.txt"), "outside\n");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(ws, "link-file.txt"));
    fs.symlinkSync(outside, path.join(ws, "link-dir"));
  }
  return { bot, ws, mem, state };
}

async function buildArchive(root) {
  const src = makeSource(root);
  const archive = path.join(root, "backup.tar.gz");
  const r = run(["create", "--bot-dir", src.bot, "--out", archive]);
  assert.equal(r.status, 0, r.out);
  return { ...src, archive, createOut: r.out };
}

test("백업 만들기·검사·목록: .env는 담기지만 화면에 찍지 않고, node_modules·첨부·링크·허용 안 된 상태 파일은 뺀다", async () => {
  const root = mktemp();
  try {
    const { bot, archive, createOut } = await buildArchive(root);
    assert.match(createOut, /백업을 만들었습니다/);
    assert.ok(!createOut.includes(SECRET), "디스코드 토큰을 화면에 찍지 않음");
    assert.ok(!createOut.includes(TOTP), "TOTP 비밀값을 화면에 찍지 않음");
    assert.match(createOut, /같은 토큰으로 두 봇을 동시에 켜|같은 디스코드 토큰으로 두 컴퓨터에서 봇을 동시에 켜지/);
    assert.ok(fs.statSync(archive).size > 0);
    if (!isWin) assert.equal(fs.statSync(archive).mode & 0o777, 0o600, "POSIX에서는 백업 파일 권한 600");

    const names = [];
    for await (const e of readTarGz(archive)) names.push(e.path);
    assert.ok(names.includes("manifest.json"));
    assert.ok(names.includes("config/.env"));
    assert.ok(names.includes("state/sessions.json"));
    assert.ok(names.includes("state/learning.json"));
    assert.ok(names.includes("state/knowledge/notes/learn.md"), "지식 폴더의 원본 파일도 백업");
    assert.ok(names.includes("state/audit.log.1"));
    assert.ok(names.includes("memory/notes/a.md"));
    assert.ok(names.includes("workspace/hello.txt"));
    assert.ok(names.includes("workspace/sub/한글 파일.txt"));
    assert.ok(names.some((n) => n.startsWith("workspace/sub/아주 긴 이름 ") && n.endsWith("끝.txt")), "100바이트가 넘는 긴 경로(PAX 헤더)");
    assert.ok(!names.includes("state/not-whitelisted.txt"), "허용된 상태 파일만 백업");
    assert.ok(!names.some((n) => n.includes("node_modules")), "node_modules 제외");
    assert.ok(!names.some((n) => n.includes(".discord-attachments")), "첨부 폴더 제외");
    if (!isWin) assert.ok(!names.some((n) => n.includes("link-")), "심볼릭 링크 제외");

    let r = run(["verify", archive]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /백업 검사를 통과했습니다/);
    assert.ok(!r.out.includes(SECRET));

    r = run(["verify", archive, "--json"]);
    assert.equal(r.status, 0, r.out);
    const j = JSON.parse(r.stdout);
    assert.equal(j.action, "verify");
    assert.equal(j.includes.env, true);
    assert.equal(j.manifest, undefined, "JSON 출력에 매니페스트 전체(파일 목록)를 싣지 않음");
    assert.ok(j.files >= 10, `파일 수: ${j.files}`);
    assert.ok(!r.stdout.includes(SECRET));

    // 기본 저장 위치: 봇 폴더의 backups/
    r = run(["create", "--bot-dir", bot]);
    assert.equal(r.status, 0, r.out);
    assert.ok(!r.out.includes(SECRET));
    const backupsDir = path.join(bot, "backups");
    const files = fs.readdirSync(backupsDir).filter((n) => n.endsWith(".tar.gz"));
    assert.equal(files.length, 1);
    r = run(["list", "--bot-dir", bot]);
    assert.equal(r.status, 0, r.out);
    assert.ok(r.out.includes(files[0]), r.out);
    assert.match(fs.readFileSync(path.join(repo, ".gitignore"), "utf8"), /^backups\/$/m, "백업 폴더는 깃에 올리지 않음");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("복원: 새 봇 폴더에 풀고 경로를 바꿔 쓰며, --force 없이는 덮어쓰지 않고, --force는 기존 파일을 보관한다", () => {
  const root = mktemp();
  try {
    const { archive, ws } = (() => {
      const src = makeSource(root);
      const r = run(["create", "--bot-dir", src.bot, "--out", path.join(root, "backup.tar.gz")]);
      assert.equal(r.status, 0, r.out);
      return { archive: path.join(root, "backup.tar.gz"), ws: src.ws };
    })();
    const dst = path.join(root, "dst-bot");
    fs.mkdirSync(path.join(dst, "node_modules", "discord.js"), { recursive: true });
    fs.writeFileSync(path.join(dst, "package.json"), '{ "name": "fake", "private": true }\n');
    const args = ["restore", archive, "--bot-dir", dst, "--working-dir", "out-ws", "--memory-dir", "out-mem", "--state-dir", "out-state"];

    let r = run(args);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /백업에서 복원했습니다/);
    assert.ok(!r.out.includes(SECRET) && !r.out.includes(TOTP), "복원 출력에 비밀값을 찍지 않음");
    assert.match(r.out, /패키지: 이미 설치돼 있음/);
    assert.match(r.out, /설정\(\.env\): 씀 \(바뀐 키: WORKING_DIR, STATE_DIR, LOCAL_MEMORY_DIR\)|설정\(\.env\): 씀/);
    const envText = fs.readFileSync(path.join(dst, ".env"), "utf8");
    assert.match(envText, /^WORKING_DIR=out-ws$/m);
    assert.match(envText, /^LOCAL_MEMORY_DIR=out-mem$/m);
    assert.match(envText, /^STATE_DIR=out-state$/m);
    assert.match(envText, /^KNOWLEDGE_DIR=$/m, "다른 운영체제 절대 경로인 지식 폴더는 기본값으로 되돌림");
    assert.ok(envText.includes(`DISCORD_BOT_TOKEN=${SECRET}`), "토큰은 그대로 보존");
    assert.ok(envText.includes("CUSTOM='값 유지'"), "다른 설정 줄은 그대로");
    if (!isWin) assert.equal(fs.statSync(path.join(dst, ".env")).mode & 0o777, 0o600, ".env는 600 권한");
    assert.equal(fs.readFileSync(path.join(dst, "out-ws", "hello.txt"), "utf8"), "hello\n");
    assert.equal(fs.readFileSync(path.join(dst, "out-ws", "sub", "한글 파일.txt"), "utf8"), "한글 내용\n");
    assert.equal(fs.readFileSync(path.join(dst, "out-ws", "sub", `${"아주 긴 이름 ".repeat(8)}끝.txt`), "utf8"), "긴 이름 내용\n");
    assert.equal(fs.readFileSync(path.join(dst, "out-mem", "notes", "a.md"), "utf8"), "memory\n");
    assert.equal(fs.readFileSync(path.join(dst, "out-state", "sessions.json"), "utf8"), "sessions.json\n");
    assert.equal(fs.readFileSync(path.join(dst, "out-state", "learning.json"), "utf8"), "learning.json\n");
    assert.equal(fs.readFileSync(path.join(dst, "out-state", "knowledge", "notes", "learn.md"), "utf8"), "학습 지식\n");
    assert.equal(fs.existsSync(path.join(dst, "out-state", "not-whitelisted.txt")), false);
    assert.equal(fs.existsSync(path.join(dst, "out-ws", "node_modules")), false);
    assert.equal(fs.existsSync(path.join(dst, "out-ws", "link-file.txt")), false);

    // 같은 자리에 --force 없이 다시 복원하면 덮어쓰지 않고 멈춘다
    const before = fs.readFileSync(path.join(dst, ".env"), "utf8");
    r = run(args);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /이미 파일이 있습니다/);
    assert.match(r.out, /--force/);
    assert.ok(!r.out.includes(SECRET));
    assert.equal(fs.readFileSync(path.join(dst, ".env"), "utf8"), before, "실패한 복원은 .env를 바꾸지 않음");

    // --force: 기존 파일을 pre-restore 폴더에 보관하고, 백업에 없는 기존 파일은 남긴다
    fs.writeFileSync(path.join(dst, "out-ws", "hello.txt"), "내가 바꾼 내용\n");
    fs.writeFileSync(path.join(dst, "out-ws", "only-in-dst.txt"), "남아 있어야 함\n");
    fs.writeFileSync(path.join(dst, "out-state", "sessions.json"), '{"old":1}\n');
    r = run([...args, "--force"]);
    assert.equal(r.status, 0, r.out);
    assert.ok(!r.out.includes(SECRET));
    const m = r.out.match(/덮어쓰기 전 기존 파일 보관: (.+)/);
    assert.ok(m, r.out);
    const preDir = m[1].trim();
    assert.match(preDir, /pre-restore-/);
    assert.equal(fs.readFileSync(path.join(preDir, "workspace", "hello.txt"), "utf8"), "내가 바꾼 내용\n");
    assert.equal(fs.readFileSync(path.join(preDir, "state", "sessions.json"), "utf8"), '{"old":1}\n');
    assert.equal(fs.readFileSync(path.join(preDir, "config", ".env"), "utf8"), before);
    if (!isWin) assert.equal(fs.statSync(path.join(preDir, "config", ".env")).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(path.join(dst, "out-state", "sessions.json"), "utf8"), "sessions.json\n");
    assert.equal(fs.readFileSync(path.join(dst, "out-ws", "only-in-dst.txt"), "utf8"), "남아 있어야 함\n", "백업에 없는 기존 파일은 유지");

    // JSON 출력에도 비밀값이 없고 결과를 기계가 읽을 수 있다
    const dst2 = path.join(root, "dst-bot-2");
    fs.mkdirSync(dst2);
    r = run(["restore", archive, "--bot-dir", dst2, "--working-dir", "w2", "--memory-dir", "m2", "--state-dir", ".", "--no-install", "--json"]);
    assert.equal(r.status, 0, r.out);
    const j = JSON.parse(r.stdout);
    assert.equal(j.action, "restore");
    assert.equal(j.envWritten, true);
    assert.equal(j.needsEnv, false);
    assert.equal(j.target.botDir, dst2);
    assert.equal(j.target.workingDir, path.join(dst2, "w2"));
    assert.equal(j.target.stateDir, dst2);
    assert.equal(j.dependencies.reason, "no-install");
    assert.ok(!r.out.includes(SECRET) && !r.out.includes(TOTP));
    assert.ok(fs.existsSync(path.join(dst2, "sessions.json")), "STATE_DIR=. 이면 상태 파일은 봇 폴더에");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("복원 기본 경로: 임시 홈 폴더 아래 ~/claude-workspace, ~/.operionyx/memory, STATE_DIR=. 로 옮긴다", () => {
  const root = mktemp();
  try {
    const { archive } = (() => {
      const src = makeSource(root);
      const r = run(["create", "--bot-dir", src.bot, "--out", path.join(root, "backup.tar.gz")]);
      assert.equal(r.status, 0, r.out);
      return { archive: path.join(root, "backup.tar.gz") };
    })();
    const fakeHome = path.join(root, "home");
    const dst = path.join(root, "linux-bot");
    fs.mkdirSync(fakeHome);
    fs.mkdirSync(dst);
    const childEnv = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome };
    const r = run(["restore", archive, "--bot-dir", dst, "--no-install"], { env: childEnv });
    assert.equal(r.status, 0, r.out);
    assert.ok(!r.out.includes(SECRET));
    const envText = fs.readFileSync(path.join(dst, ".env"), "utf8");
    assert.match(envText, /^WORKING_DIR=~\/claude-workspace$/m);
    assert.match(envText, /^LOCAL_MEMORY_DIR=~\/\.operionyx\/memory$/m);
    assert.match(envText, /^STATE_DIR=\.$/m);
    assert.equal(fs.readFileSync(path.join(fakeHome, "claude-workspace", "hello.txt"), "utf8"), "hello\n");
    assert.equal(fs.readFileSync(path.join(fakeHome, ".operionyx", "memory", "notes", "a.md"), "utf8"), "memory\n");
    assert.equal(fs.readFileSync(path.join(dst, "sessions.json"), "utf8"), "sessions.json\n");
    assert.equal(fs.existsSync(path.join(fakeHome, ".claude")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("데이터만 백업(--no-env): 복원은 기존 .env를 바꾸지 않고, .env가 전혀 없으면 데이터만 풀고 경고한다", () => {
  const root = mktemp();
  try {
    const src = makeSource(root);
    const archive = path.join(root, "data-only.tar.gz");
    let r = run(["create", "--bot-dir", src.bot, "--out", archive, "--no-env"]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /포함: 상태 파일, 기억, 작업 폴더/);
    r = run(["verify", archive, "--json"]);
    assert.equal(r.status, 0, r.out);
    assert.equal(JSON.parse(r.stdout).includes.env, false);

    const dst = path.join(root, "dst-bot");
    fs.mkdirSync(dst);
    const existingEnv = "DISCORD_BOT_TOKEN=keep\nAGENT_BACKEND=local\nWORKING_DIR=myws\nLOCAL_MEMORY_DIR=mymem\nSTATE_DIR=mystate\n";
    fs.writeFileSync(path.join(dst, ".env"), existingEnv);
    r = run(["restore", archive, "--bot-dir", dst, "--no-install"]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /설정\(\.env\): 그대로 둠/);
    assert.equal(fs.readFileSync(path.join(dst, ".env"), "utf8"), existingEnv, "기존 .env는 그대로");
    assert.equal(fs.readFileSync(path.join(dst, "myws", "hello.txt"), "utf8"), "hello\n");
    assert.equal(fs.readFileSync(path.join(dst, "mymem", "notes", "a.md"), "utf8"), "memory\n");
    assert.equal(fs.readFileSync(path.join(dst, "mystate", "sessions.json"), "utf8"), "sessions.json\n");

    // .env도 백업에도 없는 새 봇 폴더: 기본 경로로 데이터만 풀고 .env가 없다고 알린다
    const fakeHome = path.join(root, "home2");
    const empty = path.join(root, "empty-bot");
    fs.mkdirSync(fakeHome);
    fs.mkdirSync(empty);
    r = run(["restore", archive, "--bot-dir", empty, "--no-install", "--json"], { env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome } });
    assert.equal(r.status, 0, r.out);
    const j = JSON.parse(r.stdout);
    assert.equal(j.needsEnv, true);
    assert.equal(j.envWritten, false);
    assert.ok(j.warnings.some((w) => w.includes("설정 파일(.env)이 없습니다")));
    assert.equal(fs.existsSync(path.join(empty, ".env")), false);
    assert.equal(fs.readFileSync(path.join(fakeHome, "claude-workspace", "hello.txt"), "utf8"), "hello\n");
    assert.equal(fs.readFileSync(path.join(empty, "sessions.json"), "utf8"), "sessions.json\n");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("손상된 백업·내용이 바뀐 백업·허용 범위를 벗어난 경로는 거부하고 아무것도 쓰지 않는다", async () => {
  const root = mktemp();
  try {
    const src = makeSource(root);
    const archive = path.join(root, "backup.tar.gz");
    let r = run(["create", "--bot-dir", src.bot, "--out", archive]);
    assert.equal(r.status, 0, r.out);

    const truncated = path.join(root, "truncated.tar.gz");
    fs.writeFileSync(truncated, fs.readFileSync(archive).subarray(0, 80));
    const dst = path.join(root, "dst-bot");
    fs.mkdirSync(dst);
    r = run(["verify", truncated]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /\[오류\]/);
    r = run(["restore", truncated, "--bot-dir", dst, "--no-install"]);
    assert.equal(r.status, 1, r.out);
    assert.deepEqual(fs.readdirSync(dst), [], "실패한 복원은 아무것도 만들지 않음");

    const baseManifest = {
      format: "operionyx-backup",
      version: 1,
      createdAt: new Date().toISOString(),
      source: { platform: process.platform },
      includes: { env: false, state: false, memory: false, workspace: true },
      files: [{ path: "workspace/a.txt", type: "file", size: 5, sha256: sha256("hello") }],
    };
    const mtime = Math.floor(Date.now() / 1000);
    const badHash = path.join(root, "bad-hash.tar.gz");
    await writeTarGz(badHash, [
      { path: "manifest.json", type: "file", data: JSON.stringify(baseManifest), mode: 0o600, mtime },
      { path: "workspace/a.txt", type: "file", data: Buffer.from("HELLO"), mode: 0o644, mtime },
    ]);
    r = run(["verify", badHash]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /매니페스트와 다릅니다|손상/);
    r = run(["restore", badHash, "--bot-dir", dst, "--no-install"]);
    assert.equal(r.status, 1, r.out);
    assert.deepEqual(fs.readdirSync(dst), []);

    const traversal = path.join(root, "traversal.tar.gz");
    const badManifest = {
      ...baseManifest,
      files: [{ path: "workspace/../evil.txt", type: "file", size: 5, sha256: sha256("HELLO") }],
    };
    await writeTarGz(traversal, [
      { path: "manifest.json", type: "file", data: JSON.stringify(badManifest), mode: 0o600, mtime },
      { path: "workspace/../evil.txt", type: "file", data: Buffer.from("HELLO"), mode: 0o644, mtime },
    ]);
    r = run(["verify", traversal]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /허용 범위|올바르지/);
    r = run(["restore", traversal, "--bot-dir", dst, "--no-install"]);
    assert.equal(r.status, 1, r.out);
    assert.equal(fs.existsSync(path.join(root, "evil.txt")), false);
    assert.equal(fs.existsSync(path.join(dst, "evil.txt")), false);
    assert.deepEqual(fs.readdirSync(dst), []);

    // state/knowledge 안에서도 상위 폴더로 빠져나가는 경로는 거부한다
    const knowledgeTraversal = path.join(root, "knowledge-traversal.tar.gz");
    const badKnowledgeManifest = {
      ...baseManifest,
      includes: { env: false, state: true, memory: false, workspace: false },
      files: [{ path: "state/knowledge/../evil.txt", type: "file", size: 5, sha256: sha256("HELLO") }],
    };
    await writeTarGz(knowledgeTraversal, [
      { path: "manifest.json", type: "file", data: JSON.stringify(badKnowledgeManifest), mode: 0o600, mtime },
      { path: "state/knowledge/../evil.txt", type: "file", data: Buffer.from("HELLO"), mode: 0o600, mtime },
    ]);
    r = run(["verify", knowledgeTraversal]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /허용 범위|올바르지/);
    r = run(["restore", knowledgeTraversal, "--bot-dir", dst, "--no-install"]);
    assert.equal(r.status, 1, r.out);
    assert.deepEqual(fs.readdirSync(dst), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("심볼릭 링크를 따라가서 복원하지 않는다 (POSIX)", { skip: isWin ? "리눅스·macOS에서만 (윈도우는 심볼릭 링크를 만들려면 관리자 권한이 필요)" : false }, async () => {
  const root = mktemp();
  try {
    const src = makeSource(root);
    const archive = path.join(root, "backup.tar.gz");
    let r = run(["create", "--bot-dir", src.bot, "--out", archive]);
    assert.equal(r.status, 0, r.out);
    const dst = path.join(root, "dst-bot");
    const outside = path.join(root, "outside-target");
    fs.mkdirSync(path.join(dst, "out-ws"), { recursive: true });
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(dst, "out-ws", "sub"), "dir");
    r = run(["restore", archive, "--bot-dir", dst, "--working-dir", "out-ws", "--memory-dir", "out-mem", "--state-dir", "out-state", "--no-install"]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /심볼릭 링크/);
    assert.deepEqual(fs.readdirSync(outside), [], "링크 너머 폴더에 아무것도 쓰지 않음");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("관리 스크립트에 백업·복원 명령과 메뉴가 연결돼 있다", () => {
  const sh = fs.readFileSync(path.join(repo, "scripts", "linux-bot.sh"), "utf8");
  const ps = fs.readFileSync(path.join(repo, "scripts", "windows-bot.ps1"), "utf8");
  assert.match(sh, /backup_tool\(\)/);
  assert.match(sh, /"\$NODE" tools\/backup\.mjs/);
  assert.match(sh, /backup\)\n  shift\n  backup_main "\$@"\n  exit \$\?\n  ;;/);
  assert.match(sh, /restore\)\n  shift\n  restore_main "\$@"\n  exit \$\?\n  ;;/);
  assert.match(sh, /restore_main\(\) \{[\s\S]*?stop_bot \|\| return 1[\s\S]*?backup_tool restore "\$@"[\s\S]*?start_bot/);
  assert.match(sh, /b \| B\) backup_main create/);
  assert.match(sh, /r \| R\) restore_menu/);
  assert.match(ps, /\[ValidateSet\([^)]*'backup', 'restore'/);
  assert.match(ps, /function Invoke-BackupCommand/);
  assert.match(ps, /function Invoke-RestoreCommand/);
  assert.match(ps, /Stop-Bot[\s\S]*?& \$node @list[\s\S]*?Start-Bot/, "복원 전에 봇을 끄고 복원 뒤 다시 켠다");
  assert.match(ps, /'backup' \{ Invoke-BackupCommand \$ExtraArgs; exit \$script:ActionCode \}/);
  assert.match(ps, /'restore' \{ Invoke-RestoreCommand \$ExtraArgs; exit \$script:ActionCode \}/);
  assert.match(ps, /'b' \{ Invoke-BackupCommand @\(\) \}/);
  assert.match(ps, /'r' \{/);

  // Windows 실행 종료 도구: 영문(ASCII) + CRLF 배치 파일, 봇 끄기와 자동 시작 해제를 부름
  const stopRaw = fs.readFileSync(path.join(repo, "stop-windows-bot.bat"));
  const stopBat = stopRaw.toString("utf8");
  assert.equal(stopBat.replace(/\r\n/g, "").includes("\n"), false, "stop-windows-bot.bat: CRLF");
  assert.equal([...stopRaw].filter((b) => b > 0x7e || (b < 0x20 && b !== 0x0d && b !== 0x0a)).length, 0, "stop-windows-bot.bat: ASCII만");
  assert.match(stopBat, /scripts\\windows-bot\.ps1" stop/);
  assert.match(stopBat, /scripts\\windows-bot\.ps1" uninstall/);
  assert.match(stopBat, /if "%~1"=="" pause/);
});

const winSkip = isWin ? false : "윈도우에서만";
test("manage.bat backup → backup list → restore가 실제로 동작한다 (윈도우)", { skip: winSkip, timeout: 180_000 }, () => {
  const root = mktemp();
  const bot = path.join(root, "봇 [백업] 폴더");
  try {
    fs.mkdirSync(path.join(bot, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(bot, "tools"), { recursive: true });
    for (const f of ["manage.bat", "stop-windows-bot.bat", "version.js", "scripts/windows-bot.ps1", "tools/backup.mjs", "tools/backup-core.mjs", "tools/backup-env.mjs", "tools/backup-tar.mjs", "tools/backup-remote.mjs"]) {
      fs.copyFileSync(path.join(repo, f), path.join(bot, f));
    }
    fs.mkdirSync(path.join(bot, "node_modules", "discord.js"), { recursive: true });
    const pkg = '{ "name": "fake-bot", "version": "1.0.0", "private": true }\n';
    fs.writeFileSync(path.join(bot, "package.json"), pkg);
    fs.writeFileSync(path.join(bot, "node_modules", ".bot-package.json"), pkg);
    fs.writeFileSync(path.join(bot, "bot.js"), "// fake\n");
    fs.mkdirSync(path.join(bot, "ws"), { recursive: true });
    fs.mkdirSync(path.join(bot, "mem"), { recursive: true });
    fs.mkdirSync(path.join(bot, "state"), { recursive: true });
    fs.writeFileSync(path.join(bot, "ws", "hello.txt"), "hello\n");
    fs.writeFileSync(path.join(bot, "mem", "note.md"), "note\n");
    fs.writeFileSync(path.join(bot, "state", "sessions.json"), "{}\n");
    fs.writeFileSync(
      path.join(bot, ".env"),
      `DISCORD_BOT_TOKEN=${SECRET}\nAGENT_BACKEND=local\nWORKING_DIR=ws\nLOCAL_MEMORY_DIR=mem\nSTATE_DIR=state\n`,
    );
    const bat = path.join(bot, "manage.bat");
    const call = (action) => {
      const r = spawnSync("cmd.exe", ["/d", "/s", "/c", `""${bat}" ${action}"`], {
        encoding: "utf8",
        timeout: 120_000,
        windowsHide: true,
        windowsVerbatimArguments: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: process.env,
      });
      return { status: r.status, out: `${r.stdout || ""}${r.stderr || ""}`.replace(/\r\n/g, "\n") };
    };
    let r = call("backup");
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /백업을 만들었습니다/);
    assert.ok(!r.out.includes(SECRET));
    const backupsDir = path.join(bot, "backups");
    const files = fs.readdirSync(backupsDir).filter((n) => n.endsWith(".tar.gz"));
    assert.equal(files.length, 1, r.out);
    const archive = path.join(backupsDir, files[0]);

    r = call("backup list");
    assert.equal(r.status, 0, r.out);
    assert.ok(r.out.includes(files[0]), r.out);

    r = call(`restore "${archive}" --force --working-dir ws2 --memory-dir mem2 --state-dir st2`);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /백업에서 복원했습니다/);
    assert.match(r.out, /덮어쓰기 전 기존 파일 보관: /);
    assert.ok(!r.out.includes(SECRET));
    assert.match(fs.readFileSync(path.join(bot, ".env"), "utf8"), /^WORKING_DIR=ws2$/m);
    assert.equal(fs.readFileSync(path.join(bot, "ws2", "hello.txt"), "utf8"), "hello\n");
    assert.equal(fs.readFileSync(path.join(bot, "mem2", "note.md"), "utf8"), "note\n");
    assert.equal(fs.readFileSync(path.join(bot, "st2", "sessions.json"), "utf8"), "{}\n");

    // stop-windows-bot.bat: 이 폴더의 봇은 꺼져 있고 자동 시작은 이 폴더 것이 아니므로 건드리지 않는다
    const stop = spawnSync("cmd.exe", ["/d", "/s", "/c", `""${path.join(bot, "stop-windows-bot.bat")}" nopause"`], {
      encoding: "utf8",
      timeout: 120_000,
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    const stopOut = `${stop.stdout || ""}${stop.stderr || ""}`.replace(/\r\n/g, "\n");
    assert.equal(stop.status, 0, stopOut);
    assert.match(stopOut, /봇이 꺼져 있습니다\./);
    assert.match(stopOut, /자동 시작이 등록돼 있지 않습니다\./);
    assert.ok(!stopOut.includes(SECRET));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("자동 백업 보관 정책과 제외 규칙·파일 크기 제한: 오래된 백업을 정리하고 .backupignore와 큰 파일을 건너뛴다", async () => {
  const root = mktemp();
  try {
    const filterRoot = path.join(root, "filter");
    fs.mkdirSync(filterRoot);
    const src = makeSource(filterRoot);
    fs.mkdirSync(path.join(src.ws, ".git"), { recursive: true });
    fs.writeFileSync(path.join(src.ws, ".git", "config"), "git\n");
    fs.writeFileSync(path.join(src.ws, ".backupignore"), "# 지운다\nignored.txt\ncache/\n*.tmp\n!keep.tmp\n");
    fs.writeFileSync(path.join(src.ws, "ignored.txt"), "ignored\n");
    fs.mkdirSync(path.join(src.ws, "cache"), { recursive: true });
    fs.writeFileSync(path.join(src.ws, "cache", "x.txt"), "cache\n");
    fs.writeFileSync(path.join(src.ws, "drop.tmp"), "tmp\n");
    fs.writeFileSync(path.join(src.ws, "keep.tmp"), "kept\n");
    fs.writeFileSync(path.join(src.ws, "large.bin"), Buffer.alloc(1200 * 1024, 1));
    const archive = path.join(root, "filtered.tar.gz");
    let r = run(["create", "--bot-dir", src.bot, "--out", archive, "--max-file-mb", "1", "--keep", "0", "--max-age-days", "0"]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /무시 규칙 [1-9]/);
    assert.match(r.out, /큰 파일 1개/);
    assert.match(r.out, /큰 파일 건너뜀/);
    const names = [];
    for await (const e of readTarGz(archive)) names.push(e.path);
    assert.ok(!names.some((n) => n.startsWith("workspace/.git")), ".git은 기본 제외");
    assert.ok(!names.includes("workspace/ignored.txt"), ".backupignore 패턴 제외");
    assert.ok(!names.some((n) => n.startsWith("workspace/cache")), "무시한 폴더 통째로 제외");
    assert.ok(!names.includes("workspace/drop.tmp"), "와일드카드 제외");
    assert.ok(names.includes("workspace/keep.tmp"), "! 부정 패턴으로 다시 포함");
    assert.ok(!names.includes("workspace/large.bin"), "크기 제한 초과 파일 제외");
    assert.ok(names.includes("workspace/hello.txt"));
    r = run(["verify", archive]);
    assert.equal(r.status, 0, r.out);

    // 보관 정책: 기간 지난 백업과 개수 초과 백업을 정리하고 --dry-run은 지우지 않는다
    const retRoot = path.join(root, "retention");
    fs.mkdirSync(retRoot);
    const keepSrc = makeSource(retRoot);
    for (let i = 0; i < 4; i++) {
      r = run(["create", "--bot-dir", keepSrc.bot, "--keep", "0", "--max-age-days", "0"]);
      assert.equal(r.status, 0, r.out);
    }
    const bdir = path.join(keepSrc.bot, "backups");
    const bakNames = fs.readdirSync(bdir).filter((n) => n.endsWith(".tar.gz")).sort();
    assert.equal(bakNames.length, 4);
    const nowMs = Date.now();
    const ages = [40, 3, 2, 1];
    bakNames.forEach((name, i) => {
      const t = new Date(nowMs - ages[i] * 24 * 3600_000);
      fs.utimesSync(path.join(bdir, name), t, t);
    });
    r = run(["prune", "--bot-dir", keepSrc.bot, "--max-age-days", "30", "--dry-run", "--json"]);
    assert.equal(r.status, 0, r.out);
    const dry = JSON.parse(r.stdout);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.removed.length, 1);
    assert.equal(fs.readdirSync(bdir).filter((n) => n.endsWith(".tar.gz")).length, 4, "미리보기는 지우지 않음");
    r = run(["prune", "--bot-dir", keepSrc.bot, "--max-age-days", "30", "--json"]);
    assert.equal(r.status, 0, r.out);
    assert.equal(JSON.parse(r.stdout).removed.length, 1);
    assert.equal(fs.existsSync(path.join(bdir, bakNames[0])), false);
    assert.equal(fs.readdirSync(bdir).filter((n) => n.endsWith(".tar.gz")).length, 3);
    r = run(["prune", "--bot-dir", keepSrc.bot, "--keep", "2", "--json"]);
    assert.equal(r.status, 0, r.out);
    assert.equal(JSON.parse(r.stdout).removed.length, 1);
    assert.equal(fs.existsSync(path.join(bdir, bakNames[1])), false);
    assert.equal(fs.readdirSync(bdir).filter((n) => n.endsWith(".tar.gz")).length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("암호화 백업: AES-256-GCM으로 저장하고 비밀번호가 맞아야 검사·복원하며 잘못된 비밀번호는 거부한다", () => {
  const root = mktemp();
  try {
    const src = makeSource(root);
    const archive = path.join(root, "secret-backup.tar.gz.enc");
    const password = "correct horse battery staple";
    const env = { ...process.env, BACKUP_PASSWORD: password };
    let r = run(["create", "--bot-dir", src.bot, "--out", archive, "--encrypt", "--keep", "0", "--max-age-days", "0"], { env });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /암호화: AES-256-GCM/);
    assert.ok(!r.out.includes(SECRET) && !r.out.includes(TOTP));
    const raw = fs.readFileSync(archive);
    assert.equal(raw.subarray(0, 6).toString("ascii"), "OPXBK1");
    assert.equal(raw.includes(Buffer.from(SECRET)), false, "암호문 안에 평문 토큰이 없음");
    assert.equal(raw.includes(Buffer.from(TOTP)), false, "암호문 안에 평문 TOTP 비밀값이 없음");

    const noPwEnv = { ...process.env };
    delete noPwEnv.BACKUP_PASSWORD;
    // --bot-dir로 .env에 BACKUP_PASSWORD가 없는 폴더를 봐야 '비밀번호가 전혀 없는' 경로를 시험한다
    // (기본 봇 폴더의 .env에는 BACKUP_PASSWORD가 들어 있을 수 있으므로)
    r = run(["verify", archive, "--bot-dir", src.bot], { env: noPwEnv });
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /암호화된 백업|비밀번호/);
    r = run(["verify", archive], { env: { ...process.env, BACKUP_PASSWORD: "wrong password" } });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /비밀번호가 맞지|손상/);
    r = run(["verify", archive, "--json"], { env });
    assert.equal(r.status, 0, r.out);
    const v = JSON.parse(r.stdout);
    assert.equal(v.encrypted, true);
    assert.equal(v.archive, archive);
    assert.equal(v.includes.env, true);

    const dst = path.join(root, "dst-enc");
    fs.mkdirSync(dst);
    r = run(["restore", archive, "--bot-dir", dst, "--working-dir", "out-ws", "--memory-dir", "out-mem", "--state-dir", "out-state", "--no-install"], { env });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /백업에서 복원했습니다/);
    assert.ok(!r.out.includes(SECRET) && !r.out.includes(TOTP));
    assert.equal(fs.readFileSync(path.join(dst, "out-ws", "hello.txt"), "utf8"), "hello\n");
    assert.ok(fs.readFileSync(path.join(dst, ".env"), "utf8").includes(`DISCORD_BOT_TOKEN=${SECRET}`));

    const badDst = path.join(root, "dst-enc-bad");
    fs.mkdirSync(badDst);
    r = run(["restore", archive, "--bot-dir", badDst, "--no-install"], { env: { ...process.env, BACKUP_PASSWORD: "wrong" } });
    assert.equal(r.status, 1, r.out);
    assert.deepEqual(fs.readdirSync(badDst), [], "잘못된 비밀번호 복원은 아무것도 쓰지 않음");

    // 기본 백업 폴더에서도 암호화 파일을 목록에 표시한다
    r = run(["create", "--bot-dir", src.bot, "--encrypt", "--keep", "0", "--max-age-days", "0"], { env });
    assert.equal(r.status, 0, r.out);
    const encNames = fs.readdirSync(path.join(src.bot, "backups")).filter((n) => n.endsWith(".tar.gz.enc"));
    assert.equal(encNames.length, 1);
    r = run(["list", "--bot-dir", src.bot], { env });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /\[암호화\]/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CLI가 봇 .env의 BACKUP_PASSWORD를 쓴다 (환경 변수 없이=create·verify, 환경 변수가 더 우선)", () => {
  const root = mktemp();
  try {
    const src = makeSource(root);
    const password = "env-file-password-DO-NOT-PRINT-1234567890";
    fs.appendFileSync(path.join(src.bot, ".env"), `BACKUP_PASSWORD=${password}\n`);
    const archive = path.join(root, "envfile-backup.tar.gz.enc");
    const noEnv = { ...process.env };
    delete noEnv.BACKUP_PASSWORD;
    let r = run(["create", "--bot-dir", src.bot, "--out", archive, "--encrypt", "--keep", "0", "--max-age-days", "0"], { env: noEnv });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /암호화: AES-256-GCM/);
    assert.ok(!r.out.includes(password), "비밀번호는 출력에 찍지 않는다");
    r = run(["verify", archive, "--bot-dir", src.bot], { env: noEnv });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /AES-256-GCM/);
    // 환경 변수가 .env보다 우선한다
    r = run(["verify", archive, "--bot-dir", src.bot], { env: { ...noEnv, BACKUP_PASSWORD: "wrong" } });
    assert.equal(r.status, 1, r.out);
    // .env가 없는 새 폴더(새 PC 상황)로 복원할 때는 환경 변수로 비밀번호를 준다
    // 기본 복원 경로(~/claude-workspace, ~/.operionyx/memory)는 실제 홈 폴더를 가리킨다.
    // 시험이 진짜 홈 폴더를 쓰거나 지우지 않게 HOME을 임시 폴더로 정한다 (위의 "복원 기본 경로" 시험과 같은 방법).
    const fakeHome = path.join(root, "home-envfile");
    fs.mkdirSync(fakeHome);
    const dst = path.join(root, "dst-envfile");
    fs.mkdirSync(dst);
    r = run(["restore", archive, "--bot-dir", dst, "--no-install"], { env: { ...noEnv, HOME: fakeHome, USERPROFILE: fakeHome, BACKUP_PASSWORD: password } });
    assert.equal(r.status, 0, r.out);
    assert.ok(fs.readFileSync(path.join(dst, ".env"), "utf8").includes(`BACKUP_PASSWORD=${password}`));
    assert.equal(fs.readFileSync(path.join(fakeHome, "claude-workspace", "hello.txt"), "utf8"), "hello\n", "데이터는 가짜 홈의 기본 경로에 풀린다");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("자동 백업 실행기: 주기·실패 재시도·성공/실패 알림과 상태 저장", async () => {
  let now = Date.parse("2026-12-26T00:00:00.000Z");
  const state = {};
  const logs = [];
  const notes = [];
  let saves = 0;
  let runs = 0;
  let fail = false;
  const scheduler = createBackupScheduler({
    run: async () => {
      runs += 1;
      if (fail) throw new Error("디스크 가득");
      return { archive: "/tmp/operionyx-backup-20261226T000000Z.tar.gz", bytes: 123, encrypted: false, pruned: { removed: [1, 2] } };
    },
    notify: async (x) => notes.push(x),
    log: (level, msg) => logs.push([level, msg]),
    state,
    saveState: () => { saves += 1; },
    now: () => now,
    intervalHours: 24,
    retryMs: 60 * 60_000,
  });
  let r = await scheduler();
  assert.equal(r.ok, true);
  assert.equal(runs, 1);
  assert.equal(state.lastArchive, "operionyx-backup-20261226T000000Z.tar.gz");
  assert.equal(state.lastBytes, 123);
  assert.equal(state.lastPruned, 2);
  assert.ok(state.lastAt);
  assert.equal(state.lastError, "");
  assert.equal(notes.at(-1).ok, true);
  assert.ok(logs.some(([l, m]) => l === "info" && /자동 백업 완료/.test(m)));
  r = await scheduler();
  assert.equal(r.skipped, true);
  assert.equal(r.reason, "not-due");
  assert.equal(runs, 1, "간격 전에는 다시 실행하지 않음");

  now += 24 * 3600_000;
  fail = true;
  r = await scheduler();
  assert.equal(r.ok, false);
  assert.equal(runs, 2);
  assert.match(state.lastError, /디스크 가득/);
  assert.equal(notes.at(-1).ok, false);
  assert.ok(logs.some(([l, m]) => l === "warn" && /자동 백업 실패/.test(m)));
  now += 30 * 60_000;
  r = await scheduler();
  assert.equal(r.skipped, true);
  assert.equal(r.reason, "not-due", "실패 뒤 재시도 시간 전에는 건너뜀");
  now += 31 * 60_000;
  fail = false;
  r = await scheduler();
  assert.equal(r.ok, true);
  assert.equal(runs, 3);
  assert.equal(state.lastError, "");
  assert.ok(saves >= 3);

  const disabled = createBackupScheduler({ run: async () => { throw new Error("부르면 안 됨"); }, intervalHours: 0, now: () => now });
  assert.deepEqual(await disabled(), { skipped: true, reason: "disabled" });
});
