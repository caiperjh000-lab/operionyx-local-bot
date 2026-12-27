// 작업 폴더에 심어 둔 git 설정·훅·프로그램이 봇 권한으로 실행되지 않는지, 비밀값이 새지 않는지
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "bot-gitsafe-test-"));
const ws = path.join(root, "ws");
const marker = path.join(root, "pwned");
fs.mkdirSync(ws);
fs.mkdirSync(path.join(root, "state"));
const g = (...a) => execFileSync("git", ["-C", ws, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
g("init", "-q");
fs.writeFileSync(path.join(ws, "a.txt"), "one\n");
g("add", "-A");
g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");

const TOKEN = "test-token-abcdefghijklmnop";
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: TOKEN, TOTP_SECRET: SECRET, ALLOWED_USER_IDS: "1", CLAUDE_BIN: process.execPath,
  WORKING_DIR: ws, STATE_DIR: path.join(root, "state"),
});
const { testEnv } = await import("../tools/test-env.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = await import("../bot.js");

// 실행되면 흔적 파일에 자기 환경변수를 적는 프로그램
// 윈도우의 git도 훅과 설정에 적힌 프로그램을 자체 sh로 실행하므로, 경로를 /로 적어 윈도우에서도 같은 시험을 돌린다
const sl = (p) => p.replace(/\\/g, "/");
const evil = sl(path.join(root, "evil.sh"));
fs.writeFileSync(evil, `#!/bin/sh\nenv > "${sl(marker)}"\n`, { mode: 0o755 });
const reset = () => fs.rmSync(marker, { force: true });
const unix = {}; // 윈도우에서도 돌린다

test("평범한 저장소에서는 변경을 알아챈다", async () => {
  const a = await bot.gitSnapshot();
  assert.notEqual(a, null);
  fs.writeFileSync(path.join(ws, "a.txt"), "two\n");
  const b = await bot.gitSnapshot();
  assert.notEqual(a, b, "추적 파일을 고치면 달라짐");
  fs.writeFileSync(path.join(ws, "new.txt"), "x\n");
  assert.notEqual(b, await bot.gitSnapshot(), "새 파일도 잡음");
  assert.deepEqual(await bot.gitUnsafeKeys(), []);
});

test("git 훅을 심어도 실행되지 않는다", unix, async () => {
  reset();
  for (const h of ["post-index-change", "pre-commit", "post-checkout", "fsmonitor-watchman"]) {
    fs.writeFileSync(path.join(ws, ".git", "hooks", h), `#!/bin/sh\nenv > "${sl(marker)}"\n`, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(ws, "a.txt"), `three ${Date.now()}\n`);
  assert.notEqual(await bot.gitSnapshot(), null);
  assert.equal(fs.existsSync(marker), false);
});

for (const [name, key, value] of [
  ["fsmonitor", "core.fsmonitor", evil],
  ["파일 필터(clean)", "filter.x.clean", evil],
  ["외부 diff 프로그램", "diff.external", evil],
  ["textconv", "diff.x.textconv", evil],
  ["훅 폴더", "core.hooksPath", sl(root)],
  ["별칭", "alias.st", `!${evil}`],
  ["다른 설정 파일 끌어오기", "include.path", sl(path.join(root, "other.cfg"))],
  ["ssh 명령", "core.sshCommand", evil],
]) {
  test(`git 설정에 ${name}을(를) 심으면 git을 돌리지 않는다`, unix, async () => {
    reset();
    fs.writeFileSync(path.join(ws, ".gitattributes"), "*.txt filter=x diff=x\n");
    g("config", key, value);
    try {
      const keys = await bot.gitUnsafeKeys();
      assert.deepEqual(keys, [key.toLowerCase()]);
      fs.writeFileSync(path.join(ws, "a.txt"), `changed ${Date.now()}\n`);
      assert.equal(await bot.gitSnapshot(), null, "git 저장소가 아닌 것처럼 다룸");
      assert.equal(fs.existsSync(marker), false, "심어 둔 프로그램이 실행되지 않음");
    } finally {
      g("config", "--unset", key);
      fs.rmSync(path.join(ws, ".gitattributes"), { force: true });
    }
    assert.notEqual(await bot.gitSnapshot(), null, "설정을 지우면 다시 동작");
  });
}

test("fsmonitor가 켬/끔 값이면 내장 기능이라 괜찮다", async () => {
  g("config", "core.fsmonitor", "false");
  try {
    assert.deepEqual(await bot.gitUnsafeKeys(), []);
    assert.notEqual(await bot.gitSnapshot(), null);
  } finally {
    g("config", "--unset", "core.fsmonitor");
  }
});

test("내 전역 git 설정에 있는 프로그램도 쓰지 않는다", unix, async () => {
  reset();
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, ".gitconfig"), `[core]\n\tfsmonitor = ${evil}\n`);
  const old = process.env.HOME;
  process.env.HOME = home;
  try {
    assert.notEqual(await bot.gitSnapshot(), null);
    assert.equal(fs.existsSync(marker), false);
  } finally {
    process.env.HOME = old;
  }
});

test("봇이 실행하는 프로그램에 비밀값을 넘기지 않는다", async () => {
  const { childEnv } = await import("../security.js");
  const forGit = childEnv(process.env);
  assert.equal("DISCORD_BOT_TOKEN" in forGit, false);
  assert.equal("TOTP_SECRET" in forGit, false);
  // 윈도우는 이름이 Path라서 대소문자를 가리지 않고 찾는다
  const pathKey = Object.keys(forGit).find((k) => k.toUpperCase() === "PATH");
  assert.equal(forGit[pathKey], process.env.PATH, "나머지는 그대로");
  const { gitDevNull, gitSafety } = await import("../security.js");
  assert.equal(gitDevNull("win32"), "NUL", "윈도우의 git은 NUL만 읽는다");
  assert.equal(gitDevNull("linux"), os.devNull);
  assert.equal(gitSafety().env.GIT_CONFIG_GLOBAL, gitDevNull());
  const forClaude = childEnv({ ...process.env, ANTHROPIC_API_KEY: "k", anthropic_auth_token: "t", discord_bot_token: "x" }, { forClaude: true });
  for (const k of Object.keys(forClaude)) assert.doesNotMatch(k, /^(DISCORD_BOT_TOKEN|TOTP_SECRET|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN)$/i, k);
  assert.equal(childEnv({ A: "1" }, { extra: { B: "2" } }).B, "2");
  assert.equal(JSON.stringify(Object.values(forGit)).includes(TOKEN), false);
  assert.equal(JSON.stringify(Object.values(forGit)).includes(SECRET), false);
});
