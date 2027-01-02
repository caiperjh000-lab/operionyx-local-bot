// 윈도우와 리눅스에서 실제로 돌릴 때 걸리던 문제들: Claude 찾기, 하던 작업 통째로 멈추기, 상태 저장, git 줄바꿈 설정, 경로 입력
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { gitLineEndingConfig, gitSafety } from "../security.js";
import { unquote } from "../scripts/setup.js";

const repo = path.resolve(import.meta.dirname, "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bot-cross-")));
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: path.join(tmp, "ws"),
  TOTP_SECRET: "",
});
const { testEnv } = await import("../tools/testenv.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = await import("../bot.js");
const IS_WIN = process.platform === "win32";
const touch = (file, mode = 0o755) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "x", { mode });
  return file;
};

test("윈도우에서 Claude 찾기: npm이 만든 확장자 없는 파일을 집지 않고, 진짜 실행 파일을 찾는다", () => {
  const npm = path.join(tmp, "npm");
  const native = path.join(tmp, "native");
  const home = path.join(tmp, "home");
  for (const f of ["claude", "claude.cmd", "claude.ps1"]) touch(path.join(npm, f));
  const find = (dirs, h = path.join(tmp, "nohome")) => bot.which("claude", { win: true, env: { PATH: dirs.join(";") }, home: h });

  assert.equal(find([npm]), path.join(npm, "claude.cmd"), "확장자 없는 셸 스크립트는 윈도우에서 실행할 수 없다 (예전에는 이것을 집어 모든 요청이 실패)");

  // 공식 설치 프로그램으로 설치한 것이 PATH 뒤쪽이나 홈 폴더에 있으면 그것을 쓴다
  touch(path.join(native, "claude.exe"));
  assert.equal(find([npm, native]), path.join(native, "claude.exe"));
  touch(path.join(home, ".local", "bin", "claude.exe"));
  assert.equal(find([npm], home), path.join(home, ".local", "bin", "claude.exe"), "PATH에 없어도 홈의 .local/bin을 찾음");

  // npm으로만 설치했으면 배치 파일 옆의 진짜 실행 파일을 쓴다
  const real = touch(path.join(npm, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"));
  assert.equal(find([npm]), real);

  assert.equal(bot.which("claude", { win: true, env: { PATH: path.join(tmp, "empty") }, home: path.join(tmp, "nohome") }), null);
  assert.equal(bot.which(path.join(native, "claude.exe"), { win: true, env: {}, home }), path.join(native, "claude.exe"), "전체 경로를 적으면 그대로");
});

test("리눅스·macOS에서 Claude 찾기: 실행 권한이 있는 파일만", { skip: IS_WIN ? "윈도우는 실행 권한 구분이 없음" : false }, () => {
  const a = path.join(tmp, "bin-a");
  const b = path.join(tmp, "bin-b");
  touch(path.join(a, "claude"), 0o644);
  touch(path.join(b, "claude"), 0o755);
  assert.equal(bot.which("claude", { win: false, env: { PATH: [a, b].join(path.delimiter) }, home: path.join(tmp, "nohome") }), path.join(b, "claude"));
});

test("하던 작업을 멈추면 Claude가 띄운 프로그램(테스트·서버)까지 함께 끝난다", async () => {
  // Claude 역할의 프로세스가 오래 도는 프로그램을 하나 띄운다 (봇이 Claude를 띄울 때와 같은 방식으로 띄움)
  const grandchild = "setInterval(() => {}, 1000)";
  const parent = `const c = require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" }); console.log(c.pid); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["-e", parent], { detached: !IS_WIN, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  child.exited = new Promise((r) => child.once("close", r));
  const gpid = Number(await new Promise((ok) => child.stdout.once("data", (d) => ok(String(d).trim()))));
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  assert.ok(gpid > 0 && alive(gpid));
  await bot.stopProc(child, 5000);
  for (const until = Date.now() + 5000; Date.now() < until && alive(gpid); ) await new Promise((ok) => setTimeout(ok, 50));
  assert.equal(alive(gpid), false, "Claude가 띄운 프로그램도 끝나야 함 (윈도우에서 예전에는 남아서 계속 돌았음)");
  assert.ok(child.exitCode !== null || child.signalCode !== null);
});

test("상태 저장: 다른 프로그램이 파일을 잠깐 붙잡고 있어도(윈도우의 백신·동기화) 다시 시도해서 저장한다", () => {
  const dir = path.join(tmp, "save");
  fs.mkdirSync(dir);
  const file = path.join(dir, "usage.json");
  const part = path.join(dir, "usage.tmp");
  fs.writeFileSync(file, "old");
  const real = fs.renameSync;
  const busy = (n) => {
    let calls = 0;
    fs.renameSync = (a, b) => {
      if (++calls <= n) throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
      return real(a, b);
    };
    return () => calls;
  };
  try {
    fs.writeFileSync(part, "new-1");
    let calls = busy(2);
    bot.replaceFile(part, file, { waitMs: 1 });
    assert.equal(fs.readFileSync(file, "utf8"), "new-1");
    assert.equal(calls(), 3, "두 번 거부당하고 세 번째에 성공");

    // 끝까지 거부당하면 내용을 그대로 덮어쓴다
    fs.writeFileSync(part, "new-2");
    calls = busy(Infinity);
    bot.replaceFile(part, file, { tries: 3, waitMs: 1 });
    assert.equal(fs.readFileSync(file, "utf8"), "new-2");
    assert.equal(fs.existsSync(part), false, "임시 파일을 남기지 않음");

    // 다른 종류의 오류는 그대로 알린다
    fs.renameSync = () => {
      throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    };
    assert.throws(() => bot.replaceFile(part, file), /ENOSPC/);
  } finally {
    fs.renameSync = real;
  }
});

const hasGit = spawnSync("git", ["--version"], { stdio: "ignore" }).status === 0;
test("git 줄바꿈 설정만 옮겨 받는다: 윈도우식(CRLF) 폴더에서 한 줄을 고치면 한 줄만 바뀐 것으로 보인다", { skip: hasGit ? false : "git이 없음" }, () => {
  assert.equal(gitLineEndingConfig({ autocrlf: "true" }), "[core]\n\tautocrlf = true\n");
  assert.equal(gitLineEndingConfig({ autocrlf: "Input", eol: "LF" }), "[core]\n\tautocrlf = input\n\teol = lf\n");
  assert.equal(gitLineEndingConfig({ autocrlf: "true\n[alias]\n\tx = !calc" }), "", "정해진 값이 아니면 옮기지 않음");
  assert.equal(gitLineEndingConfig({}), "");
  assert.equal(gitSafety("NUL").env.GIT_CONFIG_GLOBAL, "NUL", "옮길 설정이 없으면 전역 설정을 아예 읽지 않음");

  // 윈도우용 git의 기본(autocrlf=true)으로 받은 프로젝트: 디스크에는 CRLF, 저장소에는 LF
  const ws = path.join(tmp, "crlf");
  fs.mkdirSync(ws);
  const git = (...a) => execFileSync("git", ["-C", ws, "-c", "core.autocrlf=true", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  git("init", "-q");
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(path.join(ws, "app.js"), lines.join("\r\n") + "\r\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  lines[9] = "line 10 (고침)";
  fs.writeFileSync(path.join(ws, "app.js"), lines.join("\r\n") + "\r\n");

  const cfg = path.join(tmp, "gitconfig");
  fs.writeFileSync(cfg, gitLineEndingConfig({ autocrlf: "true" }));
  const numstat = (safety) =>
    execFileSync("git", [...safety.args, "-C", ws, "diff", "--numstat", "HEAD"], { encoding: "utf8", env: { ...process.env, ...safety.env }, stdio: ["ignore", "pipe", "ignore"] }).trim();
  assert.match(numstat(gitSafety()), /^40\t40\tapp\.js$/, "설정 없이는 파일 전체가 바뀐 것으로 보인다 (리뷰어에게 쓸모없는 변경 내용)");
  assert.match(numstat(gitSafety(undefined, { globalConfig: cfg })), /^1\t1\tapp\.js$/, "줄바꿈 설정을 옮겨 주면 고친 한 줄만 보인다");
});

/** 임시 폴더에 복사한 봇 코드를 켜 본다 (디스코드 라이브러리가 없는 폴더라, 켜려고 하면 '패키지 없음' 안내로 끝난다). */
function runCopy(args, env = {}) {
  const dir = path.join(tmp, "pm2 봇");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir);
    for (const f of ["bot.js", "ml.js", "security.js", "autoguard.js", "remote.js", "local-agent.js", "autonomy.js", "backup-report.js", "web-tools.js", "server-admin.js", "learning.js", "web-learning.js", "weather.js", "transit.js", "updates.js", "ui.js", "version.js", "github-watch.js", "gitlab-watch.js", "store.js", "package.json"]) fs.copyFileSync(path.join(repo, f), path.join(dir, f));
  }
  const base = { ...process.env, ...env };
  delete base.pm_exec_path;
  if (env.pm_exec_path) base.pm_exec_path = env.pm_exec_path;
  const r = spawnSync(process.execPath, args(dir), { cwd: dir, env: base, encoding: "utf8", windowsHide: true, timeout: 60_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, dir };
}

test("pm2처럼 자기 실행기에서 봇을 불러오는 도구로 켜도 봇이 켜진다 (예전에는 아무 말 없이 바로 끝남)", () => {
  // pm2는 자기 파일을 실행하고 그 안에서 봇을 불러온다. 봇의 위치는 pm_exec_path로 알려준다.
  const launcher = (dir) => ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(path.join(dir, "bot.js")).href)});`];
  const plain = runCopy(launcher);
  assert.equal(plain.status, 0, "그냥 불러오기만 하면(시험 등) 켜지 않음");
  assert.doesNotMatch(plain.out, /시작 실패/);

  const viaPm2 = runCopy(launcher, { pm_exec_path: path.join(tmp, "pm2 봇", "bot.js") });
  assert.equal(viaPm2.status, 1, viaPm2.out);
  assert.match(viaPm2.out, /시작 실패: 필요한 패키지가 설치돼 있지 않습니다.*npm install/, "켜려고 시도함 (이 폴더에는 디스코드 라이브러리가 없어 안내가 나옴)");
});

test(".env에 윈도우 경로를 큰따옴표로 적어 줄이 끊긴 경우, 엉뚱한 오류 대신 이유를 알려준다", () => {
  // WORKING_DIR="C:\Users\nick\new-app" → \n 이 줄바꿈으로 바뀜
  const r = runCopy((dir) => [path.join(dir, "bot.js")], { WORKING_DIR: "C:\\Users\nick\new-app" });
  assert.equal(r.status, 1);
  assert.match(r.out, /WORKING_DIR 값에 줄바꿈이나 탭이 들어 있습니다.*작은따옴표/s);
});

test("설정 도우미: 따옴표째 붙여 넣은 경로(탐색기의 '경로로 복사')는 따옴표를 벗긴다", () => {
  assert.equal(unquote('"D:\\work\\my project"'), "D:\\work\\my project");
  assert.equal(unquote("'/home/me/my project'"), "/home/me/my project");
  assert.equal(unquote("  D:\\work  "), "D:\\work");
  assert.equal(unquote('"짝이 안 맞음'), '"짝이 안 맞음');
  assert.equal(unquote(""), "");
});

test("봇 번호 파일(bot.pid): 관리 도구가 이 폴더의 봇을 알아보도록 적어 둔다", () => {
  const file = path.join(tmp, "bot.pid");
  assert.equal(bot.writePidFile(file), true);
  assert.equal(fs.readFileSync(file, "utf8").trim(), String(process.pid));
  assert.equal(bot.writePidFile(path.join(tmp, "no-such-dir", "bot.pid")), false, "쓸 수 없으면 없이 돈다");
  fs.rmSync(file);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
