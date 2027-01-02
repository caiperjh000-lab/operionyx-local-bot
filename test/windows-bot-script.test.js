// 윈도우 봇 관리 스크립트와 실행 파일: 글자로 확인할 수 있는 것만 확인한다 (PowerShell이 없는 환경에서도 돈다)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url));
const raw = read("scripts/windows-bot.ps1");
const ps = raw.toString("utf8");

test("PowerShell 5.1이 한글을 제대로 읽도록 저장돼 있다", () => {
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], "UTF-8 BOM");
  assert.ok(ps.includes("\r\n"), "줄바꿈은 CRLF");
});

test("배치 파일은 CRLF이고, 영문(ASCII)으로만 쓴다", () => {
  // 한국어·일본어·중국어 윈도우의 cmd는 한글이 든 줄의 끝을 잘못 세서, 그다음 줄의 일부를 명령으로 실행한다.
  // (설명 줄에 한글을 길게 썼더니, 열 때마다 "'까지' is not recognized as an internal or external command"가 찍혔다.)
  const f = "manage.bat";
  const buf = read(f);
  const t = buf.toString("utf8");
  assert.equal(t.replace(/\r\n/g, "").includes("\n"), false, `${f}: LF만 있는 줄이 없어야 함`);
  const odd = [...buf].filter((b) => b > 0x7e || (b < 0x20 && b !== 0x0d && b !== 0x0a));
  assert.equal(odd.length, 0, `${f}: 영문·숫자·기호가 아닌 글자가 ${odd.length}바이트 있음`);
  const lines = t.split("\r\n");
  assert.equal(lines[0], "@echo off", f);
  assert.equal(lines[1], "chcp 65001 >nul", `${f}: PowerShell이 내는 한글이 깨지지 않게, 부르기 전에 코드 페이지를 UTF-8로`);
  assert.match(t, /scripts\\windows-bot\.ps1" %\*/, `${f}: 관리 스크립트를 부르고, 받은 명령을 그대로 넘김`);
  // 설명 줄(rem)에는 cmd가 특별하게 읽는 기호를 쓰지 않는다
  for (const l of lines.filter((x) => /^rem\b/i.test(x))) assert.doesNotMatch(l, /[%^&|<>"]/, l);
});

test("괄호와 따옴표의 짝이 맞다", () => {
  const code = ps.split(/\r?\n/).filter((l) => !l.trim().startsWith("#")).join("\n");
  for (const [a, b] of [["{", "}"], ["(", ")"], ["[", "]"]]) {
    assert.equal(code.split(a).length, code.split(b).length, `${a} ${b}`);
  }
  for (const line of code.split("\n")) {
    const noSingle = line.replace(/'[^']*'/g, "");
    assert.equal((noSingle.match(/"/g) || []).length % 2, 0, `큰따옴표 짝: ${line.trim().slice(0, 80)}`);
  }
});

test("관리자 권한 없이, 내 계정으로만, 두 개가 켜지지 않게 돈다", () => {
  assert.match(ps, /-RunLevel Limited/, "관리자 권한으로 돌리지 않음");
  assert.match(ps, /-LogonType Interactive/, "비밀번호를 저장하지 않음");
  assert.match(ps, /-AtLogOn -User \$user/, "내가 로그인할 때만");
  assert.match(ps, /-MultipleInstances IgnoreNew/);
  assert.match(ps, /function Invoke-Run \{\s*\r?\n\s*if \(@\(Get-BotProcess\)\.Count -gt 0\) \{ return \}/, "이미 켜져 있으면 하나 더 켜지 않음");
  assert.match(ps, /function Invoke-Foreground \{\s*\r?\n\s*if \(@\(Get-BotProcess\)\.Count -gt 0\)/, "창으로 켤 때도 확인");
  assert.match(ps, /taskkill\.exe \/PID \$p\.ProcessId \/T \/F/, "끌 때 Claude 작업까지 함께 끝냄");
  assert.match(ps, /& \(Get-NodeExe\) \(Join-Path \$BotDir 'scripts\\run-logged\.cjs'\) \$BotJs/, "창 없이 돌 때는 로그를 남기는 실행기로 켜고, 봇의 경로를 넘겨줌");
  const runner = read("scripts/run-logged.cjs").toString("utf8");
  assert.match(runner, /stdio: \["ignore", out, err\]/, "봇이 내는 글을 로그 파일에 남김");
  assert.match(runner, /process\.argv\[2\] \? path\.resolve\(process\.argv\[2\]\)/, "관리 도구가 넘겨준 경로 그대로 켬 (링크로 연 폴더에서도 이 폴더의 봇으로 알아봄)");
  assert.match(runner, /spawn\(process\.execPath, \[botJs\]/, "봇을 전체 경로로 켬");
  assert.doesNotMatch(ps, /(Test-Path|Get-Content|Select-String -Path|Move-Item|Set-Location|Push-Location) \$/, "경로의 [ ] 를 와일드카드로 읽지 않게 -LiteralPath를 씀");
});

test("켠 뒤 기다릴 때, 로그는 봇이 뜬 뒤에만 본다", () => {
  // 뜨기 전에는 앞에 켰을 때의 로그("로그인: ...")가 그대로 남아 있다. 뜨지 않으면 10초까지 기다린다
  assert.match(
    ps,
    /if \(@\(Get-BotProcess\)\.Count -gt 0\) \{\r\n\s+\$seen = \$true\r\n\s+if \(\(Test-Path -LiteralPath \$OutLog\) -and \(Select-String -LiteralPath \$OutLog -Pattern '로그인:' -Quiet -Encoding UTF8\)\) \{ break \}\r\n\s+\} elseif \(\$seen -or \$i -ge 9\) \{\r\n(\s+#[^\r\n]*\r\n)?\s+break\r\n/,
  );
  assert.equal(ps.match(/-Pattern '로그인:'/g).length, 1, "로그에서 접속을 확인하는 곳은 여기 하나뿐");
});

test("보안 설정을 바꾸거나 받아 온 글을 실행하지 않는다", () => {
  assert.doesNotMatch(ps, /Set-ExecutionPolicy|Invoke-Expression|\biex\b|DownloadString|Invoke-WebRequest/i);
  assert.doesNotMatch(ps, /-RunLevel Highest/);
  assert.doesNotMatch(ps, /Get-Content[^\n]*\.env/, ".env 내용을 읽지 않음 (있는지만 확인)");
});

test("로그 폴더는 깃에 올라가지 않는다", () => {
  assert.match(read(".gitignore").toString("utf8"), /^logs\/$/m);
});

test("끄거나 자동 시작을 해제하면 이 폴더의 봇 감시 등록도 함께 지운다", () => {
  // 감시(OperionyxBotWatch)가 남아 있으면 5분 안에 봇을 다시 켠다. 일시 중지는 감시 없이 일시 중지가 된다.
  assert.match(ps, /function Remove-BotWatch \{/, "감시를 지우는 함수가 있다");
  assert.match(ps, /Unregister-ScheduledTask -TaskName 'OperionyxBotWatch'/, "감시 작업은 그 이름으로 지운다");
  assert.match(ps, /IndexOf\(\$watchPs, \[System\.StringComparison\]::OrdinalIgnoreCase\)/, "이 폴더의 감시만 지운다 (Test-MyTask 관례)");
  assert.match(ps, /'stop' \{ Stop-Bot; Remove-BotWatch \}/, "끄면 감시도 함께 지운다");
  assert.match(ps, /'2' \{ Stop-Bot; Remove-BotWatch \}/, "메뉴의 끄기도 감시도 함께 지운다");
  assert.match(ps, /function Uninstall-BotTask \{\r?\n(?:\s*#[^\r\n]*\r?\n)*\s*Remove-BotWatch\r?\n/, "자동 시작 해제는 감시부터 지운다");
  assert.doesNotMatch(ps, /'restart' \{[^}]*Remove-BotWatch/, "다시 켜기(restart)는 감시를 유지한다");
});
