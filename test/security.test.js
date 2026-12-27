// 보안 보조 기능 시험: npm test
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  UnlockGate,
  base32Decode,
  base32Encode,
  generateSecret,
  isInside,
  redactSecrets,
  sandboxSettings,
  totpAt,
  totpCounter,
  verifyTotp,
  workingDirProblems,
} from "../security.js";

// RFC 6238 부록 B의 시험 값 (SHA1, 비밀값 "12345678901234567890")
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));

test("TOTP: RFC 6238 시험 값과 일치", () => {
  // 8자리 기준 시험 값의 끝 6자리
  assert.equal(totpAt(RFC_SECRET, totpCounter(59 * 1000)), "287082");
  assert.equal(totpAt(RFC_SECRET, totpCounter(1111111109 * 1000)), "081804");
  assert.equal(totpAt(RFC_SECRET, totpCounter(1234567890 * 1000)), "005924");
  assert.equal(totpAt(RFC_SECRET, totpCounter(2000000000 * 1000)), "279037");
});

test("base32 왕복", () => {
  const s = generateSecret();
  assert.equal(base32Encode(base32Decode(s)), s);
  assert.equal(base32Decode(s).length, 20);
  assert.throws(() => base32Decode("ABC1"));
});

test("TOTP: 앞뒤 30초까지 받고 그 밖은 거부", () => {
  const now = 1_700_000_000_000;
  const c = totpCounter(now);
  assert.equal(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, c), now), c);
  assert.equal(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, c - 1), now), c - 1);
  assert.equal(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, c + 1), now), c + 1);
  assert.equal(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, c - 3), now), -1);
  assert.equal(verifyTotp(RFC_SECRET, "12345", now), -1);
  assert.equal(verifyTotp(RFC_SECRET, "abcdef", now), -1);
});

test("잠금: 코드로 풀리고, 시간이 지나면 다시 잠김", () => {
  let t = 1_700_000_000_000;
  const g = new UnlockGate({ secret: RFC_SECRET, unlockMs: 3600_000, now: () => t });
  assert.equal(g.isUnlocked("u1"), false);
  assert.equal(g.unlock("u1", totpAt(RFC_SECRET, totpCounter(t))).ok, true);
  assert.equal(g.isUnlocked("u1"), true);
  assert.equal(g.isUnlocked("u2"), false, "다른 사용자는 따로");
  t += 3600_001;
  assert.equal(g.isUnlocked("u1"), false);
});

test("잠금: 같은 코드는 두 번 못 씀", () => {
  const t = 1_700_000_000_000;
  const g = new UnlockGate({ secret: RFC_SECRET, now: () => t });
  const code = totpAt(RFC_SECRET, totpCounter(t));
  assert.equal(g.unlock("u1", code).ok, true);
  assert.equal(g.check("u1", code).reason, "reused");
});

test("잠금: 5번 틀리면 15분 동안 막힘", () => {
  let t = 1_700_000_000_000;
  const g = new UnlockGate({ secret: RFC_SECRET, now: () => t });
  for (let n = 0; n < 5; n++) assert.equal(g.unlock("u1", "000000").ok, false);
  const good = totpAt(RFC_SECRET, totpCounter(t));
  const r = g.unlock("u1", good);
  assert.equal(r.reason, "blocked", "맞는 코드여도 막힌 동안은 거부");
  t += 15 * 60_000 + 1;
  // 다시 5번 틀리면 이번엔 30분
  for (let n = 0; n < 5; n++) g.unlock("u1", "000000");
  const r2 = g.unlock("u1", totpAt(RFC_SECRET, totpCounter(t)));
  assert.equal(r2.reason, "blocked");
  assert.ok(r2.retryMs > 29 * 60_000 && r2.retryMs <= 30 * 60_000, `retry ${r2.retryMs}`);
  t += 30 * 60_000 + 1;
  assert.equal(g.unlock("u1", totpAt(RFC_SECRET, totpCounter(t))).ok, true);
});

test("잠금: !lock 하면 바로 잠김, 비밀값이 없으면 항상 열림", () => {
  const t = 1_700_000_000_000;
  // 평시에는 잠기지 않는다: !lock은 응급 브레이크로, 걸었을 때만 명령·작업·예약을 막는다
  const g = new UnlockGate({ secret: RFC_SECRET, now: () => t });
  assert.equal(g.lockedManually, false, "평시에는 잠기지 않음");
  g.unlock("u1", totpAt(RFC_SECRET, totpCounter(t)));
  g.lock("u1");
  assert.equal(g.isUnlocked("u1"), false);
  g.lockAll(); // !lock: 코드로 풀 때까지 막는다
  assert.equal(g.lockedManually, true);
  assert.equal(g.isUnlocked("u1"), false, "잠그면 풀린 세션도 다 버린다");
  // 맞는 코드를 쓰면 응급 잠금이 풀린다
  const g2 = new UnlockGate({ secret: RFC_SECRET, now: () => t });
  g2.lockAll();
  assert.equal(g2.unlock("u1", totpAt(RFC_SECRET, totpCounter(t))).ok, true);
  assert.equal(g2.lockedManually, false);
  assert.equal(g2.isUnlocked("u1"), true);
  // 비밀값이 없으면 브레이크가 아예 없어서 항상 열림
  assert.equal(new UnlockGate({ secret: "" }).isUnlocked("anyone"), true);
  assert.equal(new UnlockGate({ secret: "" }).lockedManually, false);
});

test("비밀값 가리기", () => {
  const fakeDiscord = ["MTA", "x".repeat(21), ".", "GaBcDe", ".", "y".repeat(38)].join("");
  const cases = [
    [`토큰은 ${fakeDiscord} 입니다`, "디스코드 토큰"],
    ["https://discord.com/api/webhooks/123456789012345678/abcDEF_ghi-jkl", "디스코드 웹훅"],
    [`key=sk-ant-api03-${"a".repeat(40)}`, "Anthropic 키"],
    [`ghp_${"A".repeat(36)}`, "GitHub 토큰"],
    ["AKIAIOSFODNN7EXAMPLE", "AWS 키"],
    [`AIza${"B".repeat(35)}`, "Google 키"],
    ["-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----", "개인 키"],
  ];
  for (const [input, label] of cases) {
    const out = redactSecrets(input);
    assert.ok(out.includes(`[가림: ${label}]`), `${label}: ${out}`);
  }
  // 평범한 글은 그대로
  for (const plain of ["테스트 12개 통과했습니다", "commit 3699ec939965d8b3ba465e8414c41723930519da", "https://github.com/user/repo", "sk-learn 설치"]) {
    assert.equal(redactSecrets(plain), plain);
  }
  assert.equal(redactSecrets(undefined), undefined);
});

test("폴더 포함 관계", () => {
  assert.equal(isInside("/a/b/c", "/a/b"), true);
  assert.equal(isInside("/a/b", "/a/b"), true);
  assert.equal(isInside("/a/bc", "/a/b"), false);
  assert.equal(isInside("/a", "/a/b"), false);
  assert.equal(isInside("/a/..foo", "/a/b"), false);
  assert.equal(isInside("/a/b/..foo", "/a/b"), true, "'..foo'라는 이름의 하위 폴더");
});

test("심볼릭 링크로 홈 폴더를 가리키는 작업 폴더도 거부", { skip: process.platform === "win32" ? "리눅스·macOS에서만 (윈도우는 심볼릭 링크를 만들려면 관리자 권한이 필요)" : false }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sec-link-"));
  const home = path.join(base, "home");
  fs.mkdirSync(home);
  const link = path.join(base, "innocent-looking");
  fs.symlinkSync(home, link);
  assert.ok(workingDirProblems(link, { home }).some((p) => p.includes("홈 폴더")));
});

test("작업 폴더 위치 검사", () => {
  const home = path.join(os.tmpdir(), "fakehome");
  const bot = path.join(home, "claude-discord-bot");
  const opts = { botDir: bot, stateDir: bot, envFile: path.join(bot, ".env"), home };
  assert.deepEqual(workingDirProblems(path.join(home, "claude-workspace"), opts), []);
  assert.ok(workingDirProblems(home, opts).some((p) => p.includes("홈 폴더")));
  assert.ok(workingDirProblems(path.parse(home).root, opts).some((p) => p.includes("맨 위")));
  assert.ok(workingDirProblems(bot, opts).some((p) => p.includes("봇 폴더")));
  assert.ok(workingDirProblems(path.join(bot, "work"), opts).some((p) => p.includes("봇 폴더 안")));
  assert.ok(workingDirProblems(path.join(home, "work"), { ...opts, stateDir: path.join(home, "work", "state") }).some((p) => p.includes("STATE_DIR")));
});

test("샌드박스 설정", () => {
  const s = sandboxSettings({ allowedDomains: ["registry.npmjs.org"], denyRead: ["/bot"] });
  assert.equal(s.sandbox.enabled, true);
  assert.equal(s.sandbox.failIfUnavailable, true);
  assert.equal(s.sandbox.allowUnsandboxedCommands, false);
  assert.deepEqual(s.sandbox.network.allowedDomains, ["registry.npmjs.org"]);
  assert.ok(s.sandbox.filesystem.denyRead.includes("~/.ssh"));
  assert.ok(s.sandbox.filesystem.denyRead.includes("~/.config/discord"));
  assert.ok(s.sandbox.filesystem.denyRead.includes("/bot"));
});

test("파일 권한: 다른 사용자가 읽을 수 있는 파일만 좁힌다", { skip: process.platform === "win32" ? "리눅스·macOS에서만 (윈도우는 chmod식 파일 권한 구분이 없음)" : false }, async () => {
  const { tightenFiles, isLooseFile } = await import("../security.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-perm-test-"));
  const loose = path.join(dir, ".env");
  const tight = path.join(dir, "sessions.json");
  fs.writeFileSync(loose, "DISCORD_BOT_TOKEN=x", { mode: 0o644 });
  fs.chmodSync(loose, 0o644);
  fs.writeFileSync(tight, "{}", { mode: 0o600 });
  fs.chmodSync(tight, 0o600);
  assert.equal(isLooseFile(loose), true);
  assert.equal(isLooseFile(tight), false);
  assert.equal(isLooseFile(path.join(dir, "없는파일")), null);
  const fixed = tightenFiles([loose, tight, path.join(dir, "없는파일"), dir]);
  assert.deepEqual(fixed, [loose], "느슨한 파일만 고치고, 없는 파일과 폴더는 건너뜀");
  assert.equal(fs.statSync(loose).mode & 0o777, 0o600);
  assert.equal(isLooseFile(loose), false);
  assert.deepEqual(tightenFiles([loose]), [], "이미 좁으면 건드리지 않음");
});

test("파일 권한: 윈도우에서는 건드리지 않는다", async () => {
  const { tightenFiles, isLooseFile } = await import("../security.js");
  assert.deepEqual(tightenFiles(["C:\\bot\\.env"], { platform: "win32" }), []);
  assert.equal(isLooseFile("C:\\bot\\.env", { platform: "win32" }), null);
});

test("보안 점검: 감사 로그에서 최근의 수상한 일만 센다", async () => {
  const { countAlerts } = await import("../security.js");
  const now = Date.parse("2026-11-27T06:00:00.000Z");
  const at = (h) => new Date(now - h * 3600_000).toISOString();
  const lines = [
    `${at(1)} [WARNING] 거부: user=666 channel=5`,
    `${at(2)} [WARNING] 잠금 해제 실패(invalid): user=1 channel=5`,
    `${at(2)} [WARNING] 잠금 해제 실패(blocked): user=1 channel=5`,
    `${at(3)} [WARNING] 잠긴 상태에서 요청 거부·보류(코드 기다림): user=1 channel=5`,
    `${at(4)} [WARNING] 승인 버튼 거부: user=666 channel=5`,
    `${at(4)} [WARNING] 승인 코드 실패(invalid): user=1 channel=5`,
    `${at(30)} [WARNING] 거부: user=666 channel=5`, // 24시간이 지난 것
    `${at(1)} [INFO] 승인 요청: channel=5 tool=Bash → 거부(denied) by=1 rm x`, // 사용자가 직접 거부한 것은 수상한 일이 아님
    `${at(1)} [INFO] 요청: user=1 channel=5 text="거부: user=1 이라는 글"`,
    "깨진 줄",
    "",
  ];
  assert.deepEqual(countAlerts(lines, now - 24 * 3600_000), { stranger: 1, unlockFail: 2, lockedRequest: 1, approvalFail: 2 });
  assert.deepEqual(countAlerts([], now), { stranger: 0, unlockFail: 0, lockedRequest: 0, approvalFail: 0 });
});

test("git 설정에서 프로그램을 실행시키는 항목 가려내기", async () => {
  const { unsafeGitConfig, gitSafety } = await import("../security.js");
  const list = (o) => Object.entries(o).map(([k, v]) => `${k}\n${v}`).join("\0") + "\0";
  assert.deepEqual(unsafeGitConfig(list({ "core.repositoryformatversion": "0", "core.bare": "false", "user.name": "me", "remote.origin.url": "git@github.com:me/x.git", "branch.main.merge": "refs/heads/main", "core.fsmonitor": "true" })), []);
  assert.deepEqual(unsafeGitConfig(list({ "core.fsmonitor": "/tmp/x.sh" })), ["core.fsmonitor"]);
  assert.deepEqual(unsafeGitConfig(list({ "Core.FSMonitor": "/tmp/x.sh" })), ["core.fsmonitor"], "대소문자를 가리지 않음");
  for (const k of ["filter.lfs.clean", "filter.lfs.smudge", "filter.lfs.process", "diff.external", "diff.pdf.textconv", "diff.x.command", "core.hookspath", "core.sshcommand", "core.pager", "core.editor", "core.worktree", "alias.co", "include.path", "includeif.gitdir:/x/.path", "merge.x.driver", "credential.helper", "credential.https://x.helper", "gpg.program", "gpg.ssh.program", "pager.diff"]) {
    assert.deepEqual(unsafeGitConfig(list({ [k]: "anything" })), [k], k);
  }
  assert.deepEqual(unsafeGitConfig(""), []);
  assert.deepEqual(unsafeGitConfig(undefined), []);
  const s = gitSafety("/dev/null");
  assert.ok(s.args.join(" ").includes("core.fsmonitor=false"));
  assert.ok(s.args.join(" ").includes("core.hooksPath=/dev/null"));
  assert.equal(s.env.GIT_CONFIG_GLOBAL, "/dev/null");
  assert.equal(s.env.GIT_OPTIONAL_LOCKS, "0");
});

test("CLAUDE_EXTRA_ARGS로 권한 제한을 풀 수 없다", async () => {
  const { forbiddenExtraArgs } = await import("../security.js");
  assert.deepEqual(forbiddenExtraArgs(["--dangerously-skip-permissions"]), ["--dangerously-skip-permissions"]);
  assert.deepEqual(forbiddenExtraArgs(["--permission-mode", "bypassPermissions"]), ["--permission-mode"]);
  assert.deepEqual(forbiddenExtraArgs(["--permission-mode=bypassPermissions"]), ["--permission-mode"]);
  assert.deepEqual(forbiddenExtraArgs(["--add-dir", "/", "--allowedTools", "Bash", "--settings", "x.json"]), ["--add-dir", "--allowedTools", "--settings"]);
  assert.deepEqual(forbiddenExtraArgs(["--fallback-model", "sonnet", "--verbose"]), []);
  assert.deepEqual(forbiddenExtraArgs([]), []);
});
