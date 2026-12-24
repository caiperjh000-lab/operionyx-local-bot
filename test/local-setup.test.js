// 설치 도우미의 로컬 백엔드(AGENT_BACKEND=local) 처리 시험.
// .env에 AGENT_BACKEND=local이 있으면 Claude Code 설치·로그인을 건너뛰고, 기본 Claude 흐름은 그대로 둔다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const repo = path.resolve(import.meta.dirname, "..");
const read = (p) => fs.readFileSync(path.join(repo, p), "utf8");
const linuxSetup = read("scripts/linux-setup.sh");
const winSetup = read("scripts/windows-setup.ps1");
const isWin = process.platform === "win32";

test("설치 도우미: AGENT_BACKEND=local을 감지하는 코드가 있고, 기본 Claude 흐름은 그대로 남아 있다", () => {
  // 리눅스: .env를 셸 명령으로 읽지 않고 Node.js로 확인한다
  assert.match(linuxSetup, /bot_uses_local\(\) \{/);
  assert.match(linuxSetup, /AGENT_BACKEND/);
  assert.match(linuxSetup, /if bot_uses_local; then\n    step 2 5 '로컬 모델 서버'\n    local_backend_step/);
  assert.match(linuxSetup, /로컬 백엔드\(AGENT_BACKEND=local\)를 씁니다\. Claude Code 설치와 로그인은 필요 없습니다\./);
  assert.match(linuxSetup, /if bot_uses_local; then\n    step 5 5 '로컬 모델 확인과 봇 켜기'/);
  // 기본 Claude 모드 출력은 그대로
  assert.match(linuxSetup, /step 2 5 'Claude Code'\n    ensure_claude \|\| return 1/);
  assert.match(linuxSetup, /step 5 5 'Claude 로그인과 봇 켜기'\n    ensure_login \|\| true/);
  const shCode = linuxSetup.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.doesNotMatch(shCode, /\b(cat|source|grep|sed|awk|head|tail)\b[^\n]*\.env\b/, ".env 내용을 셸 명령으로 읽지 않음");

  // 윈도우
  const psCode = winSetup.split(/\r?\n/).filter((l) => !l.trim().startsWith("#")).join("\r\n");
  assert.match(psCode, /function Test-LocalBackend \{/);
  assert.match(psCode, /if \(Test-LocalBackend\) \{\r?\n\s+Write-Step 3 6 '로컬 모델 서버'\r?\n\s+Write-Ok '✓ 로컬 백엔드\(AGENT_BACKEND=local\)를 씁니다\. Claude Code 설치와 로그인은 필요 없습니다\.'/);
  assert.match(psCode, /if \(Test-LocalBackend\) \{\r?\n\s+Write-Step 6 6 '로컬 모델 확인과 봇 켜기'/);
  assert.doesNotMatch(psCode, /Get-Content[^\n]*\.env/, ".env 내용을 PowerShell로 읽지 않음");
  // 기본 Claude 모드 출력은 그대로
  assert.match(psCode, /\} else \{\r?\n\s+Write-Step 3 6 'Claude Code'\r?\n\s+Step-Claude\r?\n\s+if \(-not \$script:Claude\) \{ return \}\r?\n\s+\}/);
  assert.match(psCode, /\} else \{\r?\n\s+Write-Step 6 6 'Claude 로그인과 봇 켜기'\r?\n\s+Step-Login\r?\n\s+\}/);
});

const fakeSelftest = (callsFile) =>
  [
    'import fs from "node:fs";',
    'const mode = process.argv[2] || "check";',
    `fs.appendFileSync(${JSON.stringify(callsFile)}, mode + "\\n");`,
    'if (mode === "check") console.log("가짜 점검을 했습니다");',
    'process.exit(mode === "login" ? 1 : 0);',
    "",
  ].join("\n");

test("설치 도우미(리눅스): AGENT_BACKEND=local이면 Claude Code를 부르지 않고 로컬 모델 경로로 끝까지 간다", {
  skip: isWin ? "리눅스·macOS에서만 (bash 필요)" : spawnSync("sh", ["-c", "command -v bash"], { stdio: "ignore" }).status !== 0 ? "bash가 없음" : false,
  timeout: 120_000,
}, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "op-local-setup-")));
  try {
    const dir = path.join(tmp, "봇 폴더");
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
    fs.mkdirSync(path.join(dir, "node_modules", "discord.js"), { recursive: true });
    for (const f of ["manage.sh", "version.js", "scripts/linux-bot.sh", "scripts/linux-setup.sh"]) {
      fs.copyFileSync(path.join(repo, f), path.join(dir, f));
    }
    const pkg = '{ "name": "fake-bot", "version": "1.0.0", "private": true }\n';
    fs.writeFileSync(path.join(dir, "package.json"), pkg);
    fs.writeFileSync(path.join(dir, "node_modules", ".bot-package.json"), pkg);
    const envBefore = "DISCORD_BOT_TOKEN=test\nAGENT_BACKEND=local\nWORKING_DIR=ws\nSTATE_DIR=.\n";
    fs.writeFileSync(path.join(dir, ".env"), envBefore);
    const callsFile = path.join(tmp, "selftest-calls.txt");
    fs.writeFileSync(path.join(dir, "tools", "selftest.mjs"), fakeSelftest(callsFile));
    // Claude Code가 불리면 표시를 남기는 가짜 실행 파일
    const fakeBin = path.join(tmp, "fake-bin");
    fs.mkdirSync(fakeBin);
    const claudeCalled = path.join(tmp, "claude-called.txt");
    fs.writeFileSync(path.join(fakeBin, "claude"), `#!/bin/sh\necho called >> "$CLAUDE_CALLED_FILE"\nif [ "$1" = "--version" ]; then echo "2.1.300 (Claude Code)"; fi\nexit 0\n`, { mode: 0o755 });
    const r = spawnSync("bash", [path.join(dir, "manage.sh"), "setup"], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        NO_COLOR: "1",
        XDG_CONFIG_HOME: path.join(tmp, "config"),
        PATH: `${fakeBin}:${process.env.PATH || ""}`,
        CLAUDE_BOT_YES: "1",
        CLAUDE_BOT_NO_START: "1",
        CLAUDE_CALLED_FILE: claudeCalled,
      },
      timeout: 100_000,
      detached: true,
      input: "",
    });
    const out = `${r.stdout || ""}${r.stderr || ""}`;
    assert.equal(r.status, 0, out);
    assert.match(out, /\[2\/5\] 로컬 모델 서버/);
    assert.match(out, /✓ 로컬 백엔드\(AGENT_BACKEND=local\)를 씁니다\. Claude Code 설치와 로그인은 필요 없습니다\./);
    assert.match(out, /\[5\/5\] 로컬 모델 확인과 봇 켜기/);
    assert.doesNotMatch(out, /\[2\/5\] Claude Code/);
    assert.doesNotMatch(out, /Claude Code가 설치돼 있지 않습니다|Claude에 아직 로그인돼 있지 않습니다/);
    assert.match(out, /가짜 점검을 했습니다/);
    assert.match(out, /봇을 켜지 않고 끝냅니다 \(CLAUDE_BOT_NO_START=1\)\./);
    assert.match(out, /끝났습니다/);
    assert.equal(fs.existsSync(claudeCalled), false, "Claude Code를 실행하지 않음");
    assert.equal(fs.readFileSync(callsFile, "utf8"), "check\n", "로그인 확인(login)을 하지 않고 점검(check)만 함");
    assert.equal(fs.readFileSync(path.join(dir, ".env"), "utf8"), envBefore, ".env는 그대로");
    assert.equal(fs.existsSync(path.join(tmp, "config")), false, "자동 시작을 등록하지 않음");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("설치 도우미(윈도우): AGENT_BACKEND=local이면 Claude Code를 부르지 않고 로컬 모델 경로로 끝까지 간다", {
  skip: isWin ? false : "윈도우에서만",
  timeout: 180_000,
}, () => {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "op-local-win-")));
  try {
    const dir = path.join(tmp, "봇 [로컬] 폴더");
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
    fs.mkdirSync(path.join(dir, "node_modules", "discord.js"), { recursive: true });
    for (const f of ["manage.bat", "version.js", "scripts/windows-bot.ps1", "scripts/windows-setup.ps1", "scripts/run-logged.cjs"]) {
      fs.copyFileSync(path.join(repo, f), path.join(dir, f));
    }
    const pkg = '{ "name": "fake-bot", "version": "1.0.0", "private": true }\n';
    fs.writeFileSync(path.join(dir, "package.json"), pkg);
    fs.writeFileSync(path.join(dir, "node_modules", ".bot-package.json"), pkg);
    fs.writeFileSync(path.join(dir, "bot.js"), "// fake\n");
    const envBefore = "DISCORD_BOT_TOKEN=test\nAGENT_BACKEND=local\nWORKING_DIR=ws\nSTATE_DIR=.\n";
    fs.writeFileSync(path.join(dir, ".env"), envBefore);
    const callsFile = path.join(tmp, "selftest-calls.txt");
    fs.writeFileSync(path.join(dir, "tools", "selftest.mjs"), fakeSelftest(callsFile));
    // Claude Code가 불리면 표시를 남기는 가짜 실행 파일
    const fakeBin = path.join(tmp, "fake-bin");
    fs.mkdirSync(fakeBin);
    const claudeCalled = path.join(tmp, "claude-called.txt");
    fs.writeFileSync(
      path.join(fakeBin, "claude.cmd"),
      ["@echo off", 'echo called>>"%CLAUDE_CALLED_FILE%"', 'if "%~1"=="--version" echo 2.1.300 (Claude Code)', "exit /b 0", ""].join("\r\n"),
    );
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (!/^path$/i.test(k)) env[k] = v;
    env.Path = `${fakeBin}${path.delimiter}${process.env.PATH || process.env.Path || ""}`;
    Object.assign(env, { CLAUDE_BOT_YES: "1", CLAUDE_BOT_NO_START: "1", CLAUDE_CALLED_FILE: claudeCalled });
    const bat = path.join(dir, "manage.bat");
    const r = spawnSync("cmd.exe", ["/d", "/s", "/c", `""${bat}" setup"`], {
      encoding: "utf8",
      env,
      timeout: 120_000,
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = `${r.stdout || ""}${r.stderr || ""}`.replace(/\r\n/g, "\n");
    assert.equal(r.status, 0, out);
    assert.match(out, /\[1\/6\] Git\n✓ Git \(/);
    assert.match(out, /\[2\/6\] Node\.js\n✓ Node\.js \d+\.\d+\.\d+ \(/);
    assert.match(out, /\[3\/6\] 로컬 모델 서버\n✓ 로컬 백엔드\(AGENT_BACKEND=local\)를 씁니다\. Claude Code 설치와 로그인은 필요 없습니다\./);
    assert.match(out, /\[4\/6\] 봇에 필요한 패키지\n✓ 봇에 필요한 패키지가 이미 설치돼 있습니다\./);
    assert.match(out, /\[5\/6\] 설정\n✓ 설정 파일\(\.env\)이 이미 있습니다\.\n설정을 바꿀까요\? \(봇 토큰, 작업 폴더, 코드 잠금 등\) → 아니오 \(묻지 않고 진행\)/);
    assert.match(out, /\[6\/6\] 로컬 모델 확인과 봇 켜기\n✓ 로컬 백엔드에서는 Claude 로그인을 하지 않습니다\./);
    assert.doesNotMatch(out, /\[3\/6\] Claude Code|\[6\/6\] Claude 로그인과 봇 켜기/);
    assert.doesNotMatch(out, /Claude Code가 설치돼 있지 않습니다|Claude에 아직 로그인돼 있지 않습니다/);
    assert.match(out, /가짜 점검을 했습니다/);
    assert.match(out, /봇을 켜지 않고 끝냅니다 \(CLAUDE_BOT_NO_START=1\)\./);
    assert.match(out, /끝났습니다/);
    assert.equal(fs.existsSync(claudeCalled), false, "Claude Code를 실행하지 않음");
    assert.equal(fs.readFileSync(callsFile, "utf8").replace(/\r\n/g, "\n"), "check\n", "로그인 확인(login)을 하지 않고 점검(check)만 함");
    assert.equal(fs.readFileSync(path.join(dir, ".env"), "utf8"), envBefore, ".env는 그대로");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
