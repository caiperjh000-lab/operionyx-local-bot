// 봇 감시 도구(scripts/bot-watch.ps1): 글자로 확인할 것과, 가짜 봇 디렉터리로 실제로 확인할 것을 나눈다.
// 감시 작업(작업 스케줄러 등록) 자체는 PC 설정을 바꾸므로 여기서 등록하지 않는다 (windows-bot-script.test.js 관례).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const repo = path.resolve(import.meta.dirname, "..");
const skip = process.platform === "win32" ? false : "윈도우에서만";

// ── 글자 검사 (PowerShell이 없는 환경에서도 돈다) ────────────────────────────

const raw = fs.readFileSync(path.join(repo, "scripts", "bot-watch.ps1"));
const ps = raw.toString("utf8");

test("감시 도구도 PowerShell 5.1이 한글을 제대로 읽도록 저장돼 있다", () => {
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], "UTF-8 BOM");
  assert.ok(ps.includes("\r\n"), "줄바꿈은 CRLF");
});

test("감시는 별도 작업으로 등록하고, 관리 도구와 같은 봇 확인을 쓴다", () => {
  assert.match(ps, /ValidateSet\('install', 'status', 'uninstall', 'check'\)/, "네 가지 동안을 둔다");
  assert.match(ps, /\$WatchTask = 'OperionyxBotWatch'/, "봇 자동 시작(ClaudeDiscordBot)과 다른 이름으로 등록한다");
  assert.match(ps, /Join-Path \$PSScriptRoot 'windows-bot\.ps1'\) lib/, "봇 확인·재시작은 관리 도구(windows-bot.ps1)의 함수를 가져다 쓴다");
  assert.match(ps, /Get-BotProcess/, "죽었는지 확인은 관리 도구의 Get-BotProcess로 한다");
  assert.match(ps, /Invoke-Run/, "다시 켤 때는 관리 도구의 Invoke-Run(로그를 남기는 경로)을 쓴다");
  assert.doesNotMatch(ps, /Invoke-(WebRequest|RestMethod)|iwr |curl /i, "인터넷에서 아무것도 받지 않는다");
});

test("감시 작업은 5분마다, 한 번에 하나만 돈다", () => {
  assert.match(ps, /New-TimeSpan -Minutes 5/, "5분 반복");
  assert.match(ps, /-MultipleInstances IgnoreNew/, "감시가 겹쳐 돌지 않게 한다");
  assert.match(ps, /uninstall을 먼저/, "일시 정지 관례를 주석에 남긴다");
});

// ── 기능 검사: 가짜 봇 디렉터리에서 실제로 확인한다 (windows-bot-run.test.js 관례) ──

const tmp = skip ? "" : fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bot-watch-")));

function makeBotDir(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(dir, "node_modules", "discord.js"), { recursive: true });
  for (const f of ["scripts/bot-watch.ps1", "scripts/windows-bot.ps1", "scripts/run-logged.cjs"]) {
    fs.copyFileSync(path.join(repo, f), path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, ".env"), "DISCORD_BOT_TOKEN=test\n");
  // 접속한 척 로그를 남기는 가짜 봇. 진짜 봇처럼 자기 번호를 bot.pid에 적는다.
  fs.writeFileSync(
    path.join(dir, "bot.js"),
    [
      'const fs = require("fs");',
      'const path = require("path");',
      'fs.writeFileSync(path.join(__dirname, "bot.pid"), String(process.pid));',
      'fs.writeFileSync(path.join(__dirname, "started.json"), JSON.stringify({ pid: process.pid }));',
      'console.log("로그인: 시험봇#0000");',
      "setInterval(() => {}, 1000);",
    ].join("\n"),
  );
  return dir;
}

/** 감시 도구를 직접 부른다 (작업 스케줄러가 부르는 것과 같은 길). 한글 출력을 받으려고 chcp 65001을 먼저 친다. */
function watch(dir, action) {
  return spawnSync(
    "cmd.exe",
    ["/d", "/s", "/c", `chcp 65001 >nul && powershell -NoProfile -ExecutionPolicy Bypass -File "${path.join(dir, "scripts", "bot-watch.ps1")}" ${action}`],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsVerbatimArguments: true, windowsHide: true, timeout: 120_000 },
  );
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function waitFor(fn, ms = 30_000) {
  for (const until = Date.now() + ms; Date.now() < until; ) {
    const v = fn();
    if (v) return v;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  return null;
}

test("감시가 켠 봇은 죽였을 때 다시 켠다 (check는 죽은 봇을 보면 재시작)", { skip, timeout: 180_000 }, async () => {
  const dir = makeBotDir("감시 [1] 폴더");
  const before = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(dir, "scripts", "bot-watch.ps1"), "check"], {
    cwd: dir,
    stdio: "ignore",
    windowsHide: true,
  });
  try {
    const started = await waitFor(() => {
      try {
        return JSON.parse(fs.readFileSync(path.join(dir, "started.json"), "utf8"));
      } catch {
        return null;
      }
    });
    assert.ok(started, "감시가 죽은 봇을 보고 다시 켰어야 한다");
    assert.ok(alive(started.pid), "다시 켠 봇이 살아 있어야 한다");
    assert.ok(fs.existsSync(path.join(dir, "logs", "bot.log")), "재시작은 로그를 남기는 경로(Invoke-Run)를 탔어야 한다");
    assert.equal(Number(fs.readFileSync(path.join(dir, "bot.pid"), "utf8")), started.pid);
    process.kill(started.pid); // 봇을 죽이면 감시(check)도 봇이 끝날 때까지 기다렸다가 끝난다
    await waitFor(() => !alive(started.pid), 10_000);
  } finally {
    try {
      before.kill();
    } catch {}
  }
});

test("살아 있는 봇에는 감시가 손대지 않는다", { skip, timeout: 180_000 }, async () => {
  const dir = makeBotDir("감시 [2] 폴더");
  const mine = spawn(process.execPath, ["bot.js"], { cwd: dir, stdio: "ignore", windowsHide: true });
  try {
    const started = await waitFor(() => {
      try {
        return JSON.parse(fs.readFileSync(path.join(dir, "started.json"), "utf8"));
      } catch {
        return null;
      }
    });
    assert.ok(started);
    const out = watch(dir, "check");
    assert.equal(out.status, 0, out.stderr);
    assert.equal(Number(fs.readFileSync(path.join(dir, "bot.pid"), "utf8")), mine.pid, "다른 봇을 켜지 않음");
    assert.ok(alive(mine.pid), "살아 있는 봇은 그대로 두어야 함");
  } finally {
    try {
      mine.kill();
    } catch {}
  }
});

test("status는 감시 등록 여부와 봇 현재 상태를 보여준다", { skip, timeout: 120_000 }, () => {
  const dir = makeBotDir("감시 [3] 폴더");
  const out = watch(dir, "status");
  assert.equal(out.status, 0, out.stderr);
  assert.match(`${out.stdout}${out.stderr}`, /봇 감시: 등록 안 됨/, out.stdout + out.stderr);
  assert.match(`${out.stdout}${out.stderr}`, /봇: 꺼져 있음/, out.stdout + out.stderr);
});