// 서버급 보안 시험: TOTP 재사용·잠금 상태 영속화, 감사 로그 HMAC 체인, 비밀값 가리기·하위 프로세스 차단, !보안 표시.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  UnlockGate, base32Encode, totpAt, totpCounter, redactSecrets, childEnv,
  AUDIT_CHAIN_GENESIS, auditChainOf, auditChainStep, auditLinesOf, verifyAuditSeal,
} from "../security.js";

const repo = path.resolve(import.meta.dirname, "..");
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "op-security-server-")));
const stateDir = path.join(tmp, "state");
const workDir = path.join(tmp, "ws");
fs.mkdirSync(stateDir, { recursive: true });
fs.mkdirSync(workDir, { recursive: true });

const SECRET = base32Encode(Buffer.from("security-server-grade-secret-123"));
const BACKUP_PASSWORD = "backup-pass-DO-NOT-PRINT-123456";
const S3_SECRET = "s3-secret-DO-NOT-PRINT-abcdef123456";
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token-DO-NOT-PRINT",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: process.execPath,
  STATE_DIR: stateDir,
  WORKING_DIR: workDir,
  TIMEZONE: "Asia/Seoul",
  TOTP_SECRET: SECRET,
  BACKUP_PASSWORD,
  BACKUP_S3_BUCKET: "test-bucket",
  BACKUP_S3_REGION: "us-east-1",
  BACKUP_S3_ACCESS_KEY: "TESTACCESSKEY",
  BACKUP_S3_SECRET_KEY: S3_SECRET,
});
// 시험 환경에서 다른 보안 스위치가 켜져 있지 않게 한다
for (const k of ["REMOTE", "APPROVALS", "SANDBOX", "GUEST_CHAT", "AUTOMOD"]) delete process.env[k];

const { testEnv } = await import("../tools/testenv.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = await import("../bot.js");

test("서버급 보안: TOTP 재사용 방지와 실패·잠금 상태가 재시작(새 인스턴스)에도 이어진다", () => {
  let t = 1_700_000_000_000;
  const g1 = new UnlockGate({ secret: SECRET, now: () => t });
  const code = totpAt(SECRET, totpCounter(t));
  assert.equal(g1.unlock("u1", code).ok, true);
  assert.equal(g1.isUnlocked("u1"), true);
  const state = g1.exportState();
  assert.equal(state.usedCounter, totpCounter(t));

  // 새 인스턴스(재시작): 같은 코드는 다시 쓸 수 없고, '풀린 세션'은 이어지지 않는다 (평시엔 잠기지 않으므로 명령은 바로 실행된다)
  const g2 = new UnlockGate({ secret: SECRET, state, now: () => t });
  assert.equal(g2.isUnlocked("u1"), false, "재시작해도 풀린 세션은 이어지지 않음");
  assert.equal(g2.check("u1", code).reason, "reused");

  // 5번 틀려 잠긴 상태도 재시작 뒤 그대로 막힌다
  const g3 = new UnlockGate({ secret: SECRET, now: () => t });
  for (let i = 0; i < 5; i++) assert.equal(g3.unlock("u2", "000000").ok, false);
  const lockedState = g3.exportState();
  t += 30_000; // 새 코드가 나올 시간이 지나도 잠금은 유지
  const g4 = new UnlockGate({ secret: SECRET, state: lockedState, now: () => t });
  const good = totpAt(SECRET, totpCounter(t));
  const blocked = g4.unlock("u2", good);
  assert.equal(blocked.reason, "blocked");
  assert.ok(blocked.retryMs > 14 * 60_000 && blocked.retryMs <= 15 * 60_000);
  t += 15 * 60_000 + 1;
  assert.equal(g4.unlock("u2", totpAt(SECRET, totpCounter(t))).ok, true, "잠금 시간이 지나면 풀림");

  // 망가진 상태 파일은 잠금 사고를 만들지 않도록 무시한다
  const g5 = new UnlockGate({ secret: SECRET, state: { usedCounter: "bad", fails: [null, ["x"], ["u3", { n: "x", blockedUntil: -5, strikes: -1 }]] }, now: () => t });
  assert.equal(g5.exportState().usedCounter, -1);
  assert.deepEqual(g5.exportState().fails, [["u3", { n: 0, blockedUntil: 0, strikes: 0 }]]);
  assert.equal(new UnlockGate({ secret: SECRET, state: "broken" }).exportState().usedCounter, -1);
});

test("서버급 보안: 봇의 인증 상태가 lock.json에 저장되고 예약 일시정지 상태와 함께 보존된다", async () => {
  const code = totpAt(SECRET, totpCounter());
  const r = bot.unlockGate.unlock("1", code);
  assert.equal(r.ok, true);
  assert.equal(bot.unlockGate.isUnlocked("1"), true);
  const lockFile = path.join(stateDir, "lock.json");
  const data = JSON.parse(fs.readFileSync(lockFile, "utf8"));
  assert.equal(data.auth.usedCounter, totpCounter());
  assert.ok(Array.isArray(data.auth.fails));
  assert.equal(fs.existsSync(path.join(stateDir, "audit.key")), true, "감사 로그 열쇠 파일 생성");
  assert.match(fs.readFileSync(path.join(stateDir, "audit.key"), "utf8").trim(), /^[0-9a-f]{64}$/);
  const seal = JSON.parse(fs.readFileSync(path.join(stateDir, "audit-integrity.json"), "utf8"));
  assert.equal(seal.version, 1);
  assert.equal(seal.active.file, "audit.log");

  // 같은 코드를 다시 쓰면 거부되고 그 실패 기록도 파일에 남는다
  assert.equal(bot.unlockGate.check("1", code).reason, "reused");
  const after = JSON.parse(fs.readFileSync(lockFile, "utf8"));
  assert.ok(Array.isArray(after.auth.fails) && after.auth.fails.length >= 1, "실패 기록 저장");
  bot.unlockGate.lockAll();
  assert.equal(bot.unlockGate.isUnlocked("1"), false);

  // !잠금으로 예약을 멈춘 뒤 인증 실패 기록이 저장돼도 schedules_paused가 지워지지 않는다
  const replies = [];
  const msg = {
    text: "!lock", channelId: "c-lock", authorId: "1",
    reply: async (t) => replies.push(String(t)), send: async (t) => replies.push(String(t)),
    typing: () => () => {}, deleteSource: async () => {},
  };
  await bot.handleMessage(msg);
  assert.match(replies.join("\n"), /잠갔어요/);
  assert.equal(JSON.parse(fs.readFileSync(lockFile, "utf8")).schedules_paused, true);
  // 응급 브레이크는 재시작으로 녹지 않게 잠김 표시도 파일에 남긴다 (!unlock 하면 False로 바뀜)
  assert.equal(JSON.parse(fs.readFileSync(lockFile, "utf8")).locked_manually, true);
  bot.unlockGate.check("1", "000000");
  const pausedAfterFail = JSON.parse(fs.readFileSync(lockFile, "utf8"));
  assert.equal(pausedAfterFail.schedules_paused, true, "예약 일시정지 상태 유지");
  assert.ok(pausedAfterFail.auth.fails.length >= 1);
});

test("서버급 보안: 감사 로그 HMAC-SHA256 체인이 줄 변조·삭제·추가·열쇠 불일치를 잡아낸다", () => {
  const key = "a".repeat(64);
  const lines = auditLinesOf("2026-12-27T00:00:00.000Z [INFO] 하나\n2026-12-27T00:00:01.000Z [WARNING] 둘\n");
  assert.equal(lines.length, 2);
  assert.deepEqual(auditLinesOf("x\r\ny"), ["x", "y"], "CRLF도 줄로 읽음");
  const chain = auditChainOf(lines, key);
  assert.equal(chain.count, 2);
  assert.equal(chain.head, auditChainStep(auditChainStep(AUDIT_CHAIN_GENESIS, lines[0], key), lines[1], key));
  const seal = { count: chain.count, head: chain.head };
  assert.equal(verifyAuditSeal(lines, key, seal).ok, true);

  const changed = [lines[0].replace("하나", "바뀜"), lines[1]];
  assert.equal(verifyAuditSeal(changed, key, seal).ok, false, "줄 내용 변조");
  assert.equal(verifyAuditSeal([lines[0]], key, seal).ok, false, "줄 삭제");
  assert.equal(verifyAuditSeal([...lines, "덧붙임"], key, seal).ok, false, "줄 추가");
  assert.equal(verifyAuditSeal(lines, "b".repeat(64), seal).ok, false, "다른 열쇠");
  assert.equal(verifyAuditSeal(lines, key, null).ok, false, "봉인 없음");
  assert.equal(verifyAuditSeal(lines, key, { count: 2, head: "0".repeat(64) }).ok, false);
  const fresh = verifyAuditSeal(lines, key, null);
  assert.equal(fresh.sealed, false);
  assert.equal(fresh.head, chain.head);
});

test("서버급 보안: 새 비밀값 모양(베어러·Stripe)을 가리고 백업 자격 증명을 하위 프로세스에 넘기지 않는다", () => {
  const bearer = `Bearer ${"A".repeat(30)}`;
  assert.match(redactSecrets(`Authorization: ${bearer}`), /\[가림: 베어러 토큰\]/);
  assert.ok(!redactSecrets(`Authorization: ${bearer}`).includes("A".repeat(30)));
  assert.match(redactSecrets(`key=sk_live_${"a".repeat(24)}`), /\[가림: Stripe 키\]/);
  assert.match(redactSecrets(`whsec_${"b".repeat(30)}`), /\[가림: Stripe 웹훅\]/);
  assert.equal(redactSecrets("Bearer short"), "Bearer short", "짧은 평범한 글은 그대로");
  assert.equal(redactSecrets("sk-learn 설치"), "sk-learn 설치");

  const base = {
    DISCORD_BOT_TOKEN: "tok", TOTP_SECRET: "totp", BACKUP_PASSWORD, BACKUP_S3_ACCESS_KEY: "AKIAEXAMPLE",
    BACKUP_S3_SECRET_KEY: S3_SECRET, ANTHROPIC_API_KEY: "sk-ant-x", KEEP_ME: "1",
  };
  const forGit = childEnv(base);
  assert.equal(forGit.KEEP_ME, "1");
  assert.equal("ANTHROPIC_API_KEY" in forGit, true, "Claude가 아닌 하위 프로세스에는 API 키를 남김");
  for (const k of ["DISCORD_BOT_TOKEN", "TOTP_SECRET", "BACKUP_PASSWORD", "BACKUP_S3_ACCESS_KEY", "BACKUP_S3_SECRET_KEY"]) {
    assert.equal(k in forGit, false, `${k}는 넘기지 않음`);
  }
  const forClaude = childEnv(base, { forClaude: true });
  assert.equal("ANTHROPIC_API_KEY" in forClaude, false);
  assert.equal("BACKUP_PASSWORD" in forClaude, false);
  assert.equal("BACKUP_S3_SECRET_KEY" in forClaude, false);
});

test("서버급 보안: !보안 카드가 백업 암호화·원격 백업·감사 로그 무결성을 보여주고 비밀값은 찍지 않는다", () => {
  const text = String(bot.securityReport());
  assert.match(text, /✅ 백업 암호화: 켜짐 \(AES-256-GCM\)/);
  assert.match(text, /✅ 원격 백업\(S3\): 설정됨 \(암호화 백업만 서명 업로드/);
  assert.match(text, /✅ 감사 로그 무결성: 확인됨 \(HMAC-SHA256 체인/);
  for (const s of [SECRET, BACKUP_PASSWORD, S3_SECRET, "TESTACCESSKEY", "test-token-DO-NOT-PRINT"]) {
    assert.ok(!text.includes(s), "민감값 노출 없음");
  }
});

test("서버급 보안: 봇 밖에서 audit.log를 바꾸면 다음 시작에서 변조 의심으로 표시하고 봉인을 갱신한다", async () => {
  const logPath = path.join(stateDir, "audit.log");
  const before = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
  fs.writeFileSync(logPath, `${before}2026-12-27T00:00:00.000Z [INFO] 봇 밖에서 넣은 줄\n`);
  const script = `import(${JSON.stringify(pathToFileURL(path.join(repo, "bot.js")).href)}).then((m) => { process.stdout.write(String(m.securityReport())); process.exit(0); }).catch((e) => { console.error(e); process.exit(1); });`;
  const env = { ...process.env };
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: repo, env, encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /⚠️ 감사 로그 무결성: 변조 의심/);
  assert.match(r.stderr, /감사 로그 무결성 경고/);
  const afterSeal = JSON.parse(fs.readFileSync(path.join(stateDir, "audit-integrity.json"), "utf8"));
  assert.ok(afterSeal.tamperedAt, "변조 시각을 봉인에 남김");
  const key = fs.readFileSync(path.join(stateDir, "audit.key"), "utf8").trim();
  const actual = auditChainOf(auditLinesOf(fs.readFileSync(logPath, "utf8")), key);
  assert.equal(afterSeal.active.head, actual.head, "이후 기록은 실제 파일 기준으로 다시 봉인");
  assert.equal(afterSeal.active.count, actual.count);
  assert.equal(verifyAuditSeal(auditLinesOf(fs.readFileSync(logPath, "utf8")), key, afterSeal.active).ok, true);
});
