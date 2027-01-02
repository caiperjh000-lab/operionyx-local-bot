// 켜고 끄는 과정: 어느 폴더에서 켜도 설정(.env)을 찾는지, 끌 때 하던 작업을 멈추는지
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const repo = path.resolve(import.meta.dirname, "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bot-startup-")));
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: path.join(tmp, "ws"),
});
process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)
const { testEnv } = await import("../tools/testenv.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = await import("../bot.js");

// 봇 코드를 임시 폴더에 복사해 놓고, 여러 폴더에서 불러 본다 (디스코드 라이브러리는 접속할 때만 불러오므로 없어도 된다).
// 폴더 이름에 공백과 한글을 넣어, 그런 경로에서도 되는지 함께 본다.
const botDir = path.join(tmp, "봇 폴더 bot");
fs.mkdirSync(botDir);
for (const f of ["bot.js", "ml.js", "security.js", "autoguard.js", "remote.js", "local-agent.js", "autonomy.js", "backup-report.js", "web-tools.js", "server-admin.js", "learning.js", "web-learning.js", "weather.js", "transit.js", "updates.js", "ui.js", "version.js", "github-watch.js", "gitlab-watch.js", "store.js", "package.json"]) fs.copyFileSync(path.join(repo, f), path.join(botDir, f));
const envText = (token, ws) => `DISCORD_BOT_TOKEN=${token}\nALLOWED_USER_IDS=1\nCLAUDE_BIN=${process.execPath}\nWORKING_DIR=${ws}\n`;

/** dir에서 봇 코드를 불러 보고, 봇이 정한 폴더들을 돌려준다. */
function load(dir) {
  const env = { ...process.env };
  for (const k of ["DISCORD_BOT_TOKEN", "ALLOWED_USER_IDS", "CLAUDE_BIN", "STATE_DIR", "WORKING_DIR", "TOTP_SECRET", "REMOTE", "APPROVALS", "SANDBOX"]) delete env[k];
  const code =
    `const b = await import(${JSON.stringify(pathToFileURL(path.join(botDir, "bot.js")).href)});` +
    "console.log('RESULT ' + JSON.stringify({ config: b.CONFIG_DIR, state: b.STATE_DIR, ws: b.WORKING_DIR }));" +
    "process.exit(0);";
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: dir, env, encoding: "utf8", windowsHide: true });
  const line = r.stdout.split("\n").find((l) => l.startsWith("RESULT "));
  return { status: r.status, stderr: r.stderr, dirs: line ? JSON.parse(line.slice(7)) : null };
}
const same = (a, b) => assert.equal(fs.realpathSync(a).toLowerCase(), fs.realpathSync(b).toLowerCase());

test("다른 폴더에서 켜도 봇 폴더의 .env를 읽고, 상태 파일도 봇 폴더에 둔다", () => {
  fs.writeFileSync(path.join(botDir, ".env"), envText("token-in-bot-folder", path.join(tmp, "ws-bot")));
  const elsewhere = path.join(tmp, "elsewhere");
  fs.mkdirSync(elsewhere);
  const r = load(elsewhere);
  assert.equal(r.status, 0, r.stderr);
  same(r.dirs.config, botDir);
  same(r.dirs.state, botDir);
  same(r.dirs.ws, path.join(tmp, "ws-bot"));
  assert.ok(!fs.existsSync(path.join(elsewhere, "audit.log")), "켠 폴더에 상태 파일을 흘리지 않음");
});

test("봇 폴더에서 켜면 예전과 같다", () => {
  const r = load(botDir);
  assert.equal(r.status, 0, r.stderr);
  same(r.dirs.config, botDir);
  same(r.dirs.state, botDir);
});

test("켠 폴더에 .env가 있으면 그것을 먼저 쓴다 (봇 코드 하나로 여러 봇을 돌리는 경우)", () => {
  const second = path.join(tmp, "second-bot");
  fs.mkdirSync(second);
  fs.writeFileSync(path.join(second, ".env"), envText("token-in-second", path.join(tmp, "ws-second")));
  const r = load(second);
  assert.equal(r.status, 0, r.stderr);
  same(r.dirs.config, second);
  same(r.dirs.state, second);
  same(r.dirs.ws, path.join(tmp, "ws-second"));
});

test(".env가 어디에도 없으면 무엇을 해야 하는지 알려주고 끝난다", () => {
  fs.rmSync(path.join(botDir, ".env"));
  const r = load(path.join(tmp, "elsewhere"));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /DISCORD_BOT_TOKEN이 비어 있습니다.*npm run setup/);
});

test("Node.js가 너무 오래됐으면 엉뚱한 오류 대신 이유와 고치는 법을 알려준다", async () => {
  const { nodeProblem } = await import("../version.js");
  // 우분투 24.04·데비안 12의 apt 기본 버전
  assert.match(nodeProblem("18.19.1"), /Node\.js\(18\.19\.1\)가 너무 오래돼서.*20\.12 이상.*nodejs\.org/s);
  assert.match(nodeProblem("v20.11.0"), /20\.12 이상/);
  for (const v of ["20.12.0", "v20.19.5", "22.21.1", "26.14.0"]) assert.equal(nodeProblem(v), "", v);
  assert.equal(nodeProblem(), "", "지금 시험을 돌리는 버전");
});

test("켜다가 난 흔한 오류는 무엇을 하면 되는지 한국어로 알려준다", () => {
  const err = (message, extra = {}) => Object.assign(new Error(message), extra);
  assert.match(bot.startHint(err("An invalid token was provided.", { code: "TokenInvalid" })), /토큰을 거부.*Reset Token.*npm run setup/);
  assert.match(bot.startHint(err("401: Unauthorized", { status: 401 })), /토큰을 거부/);
  assert.match(bot.startHint(err("Used disallowed intents", { code: "DisallowedIntents" })), /Message Content Intent를 켠 뒤/);
  assert.match(bot.startHint(err("Cannot find package 'discord.js' imported from /x/bot.js", { code: "ERR_MODULE_NOT_FOUND" })), /npm install/);
  assert.equal(bot.startHint(err("something else")), "");
  assert.equal(bot.startHint(undefined), "");
});

test("인터넷이 아직 안 잡혔으면 꺼지지 않고, 잡힐 때까지 간격을 늘려 가며 다시 시도한다", async () => {
  const waits = [];
  let calls = 0;
  const offline = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  const tries = await bot.waitForDiscord({
    probe: async () => {
      if (++calls <= 3) throw offline;
    },
    pause: async (ms) => void waits.push(ms),
  });
  assert.equal(tries, 3);
  assert.deepEqual(waits, [5000, 10000, 20000]);

  // 간격은 1분을 넘지 않는다
  const long = [];
  calls = 0;
  await bot.waitForDiscord({ probe: async () => { if (++calls <= 8) throw offline; }, pause: async (ms) => void long.push(ms) });
  assert.equal(Math.max(...long), 60000);

  // 바로 닿으면 기다리지 않는다
  assert.equal(await bot.waitForDiscord({ probe: async () => {}, pause: async () => assert.fail("기다리면 안 됨") }), 0);

  // 기다리는 동안 끄라고 하면 그만둔다
  let stop = false;
  const n = await bot.waitForDiscord({ probe: async () => { throw offline; }, pause: async () => void (stop = true), stop: () => stop });
  assert.equal(n, 1);
});

test("끄는 신호: 무시하도록 켠 신호(nohup)는 건드리지 않는다", () => {
  assert.deepEqual(bot.shutdownSignals(new Set()), ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]);
  assert.deepEqual(bot.shutdownSignals(new Set(["SIGHUP"])), ["SIGINT", "SIGTERM", "SIGBREAK"], "nohup으로 켰으면 터미널을 닫아도 계속 돈다");
  assert.deepEqual(bot.shutdownSignals(null), ["SIGINT", "SIGTERM", "SIGBREAK"], "무시 여부를 알 수 없으면 SIGHUP은 원래대로 둔다");

  const status = path.join(tmp, "status");
  fs.writeFileSync(status, "Name:\tnode\nSigBlk:\t0000000000000000\nSigIgn:\t0000000000001001\nSigCgt:\t0000000188004a02\n");
  const ignored = bot.ignoredSignals(status);
  assert.ok(ignored.has("SIGHUP"), "1번 신호");
  if (os.constants.signals.SIGPIPE === 13) assert.ok(ignored.has("SIGPIPE"), "13번 신호");
  assert.ok(!ignored.has("SIGINT") && !ignored.has("SIGTERM"));
  assert.equal(bot.ignoredSignals(path.join(tmp, "no-such-file")), null);
});

const onlyLinux = process.platform === "linux" ? false : "리눅스에서만 확인";
test("리눅스: 봇이 보는 '무시하는 신호'가 실제와 같다 (SIGHUP을 무시하게 켠 경우)", { skip: onlyLinux }, async () => {
  const sh = (js) => ["-c", `trap '' HUP; exec "$0" --input-type=module -e "$1"`, process.execPath, js];
  // (1) 봇에게 물어본다
  const ask =
    `const b = await import(${JSON.stringify(pathToFileURL(path.join(repo, "bot.js")).href)});` +
    "console.log('RESULT ' + JSON.stringify({ ignored: [...(b.ignoredSignals() ?? [])], signals: b.shutdownSignals() }));" +
    "process.exit(0);";
  const r = spawnSync("sh", sh(ask), { encoding: "utf8", env: process.env });
  const line = r.stdout.split("\n").find((l) => l.startsWith("RESULT "));
  assert.ok(line, r.stderr);
  const seen = JSON.parse(line.slice(7));
  // (2) 같은 방식으로 켠 프로세스에 실제로 SIGHUP을 보내 본다
  const child = spawn("sh", sh("console.log('ready'); setInterval(() => {}, 1000);"), { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((ok) => child.stdout.once("data", ok));
  child.kill("SIGHUP");
  await new Promise((ok) => setTimeout(ok, 500));
  const survived = child.exitCode === null && child.signalCode === null;
  child.kill("SIGKILL");
  assert.equal(seen.ignored.includes("SIGHUP"), survived, "무시한다고 본 것과 실제로 살아남는지가 같아야 함");
  assert.equal(seen.signals.includes("SIGHUP"), !survived, "SIGHUP으로 꺼질 때만 봇이 직접 받아서 뒷정리를 함");
});

/** 끝나지 않는 프로세스를 봇이 Claude를 띄울 때와 같은 방식으로 띄운다. */
function hang() {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: process.platform !== "win32", stdio: "ignore", windowsHide: true });
  child.exited = new Promise((r) => child.once("close", r));
  return child;
}
const ended = (child) => child.exitCode !== null || child.signalCode !== null;

test("!중단과 [중단] 버튼: 그 채널에서 하던 작업만 멈춘다", async () => {
  assert.equal(await bot.cancelRun("stop-none"), false, "하던 작업이 없으면 false");
  const mine = hang();
  const other = hang();
  bot.running.set("stop-a", mine);
  bot.running.set("stop-b", other);
  try {
    assert.equal(await bot.cancelRun("stop-a"), true);
    assert.ok(ended(mine), "멈춤");
    assert.ok(bot.cancelled.has("stop-a"), "사용자가 멈춘 것으로 표시 (결과에 '중단됨'으로 나옴)");
    assert.ok(!ended(other), "다른 채널의 작업은 그대로");
  } finally {
    await bot.stopProc(other, 1000);
    for (const k of ["stop-a", "stop-b"]) (bot.running.delete(k), bot.cancelled.delete(k));
  }
});

test("봇을 끌 때는 하던 작업을 모두 멈춘다 (리눅스에서 작업이 뒤에 남지 않게)", async () => {
  const kids = [hang(), hang()];
  kids.forEach((c, i) => bot.running.set(`quit-${i}`, c));
  try {
    assert.equal(await bot.stopAllRuns(2000), 2);
    for (const c of kids) assert.ok(ended(c));
    for (let i = 0; i < kids.length; i++) assert.ok(bot.cancelled.has(`quit-${i}`), "멈춘 것으로 표시");
  } finally {
    kids.forEach((_, i) => (bot.running.delete(`quit-${i}`), bot.cancelled.delete(`quit-${i}`)));
  }
  assert.equal(await bot.stopAllRuns(), 0, "돌고 있는 것이 없으면 0");
});
