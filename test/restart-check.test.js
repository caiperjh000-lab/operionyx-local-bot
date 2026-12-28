// 재시작 보안 점검: 봇을 켤 때마다 !보안 점검을 자동으로 실행해 SECURITY_CHANNEL_ID 채널에 결과를 보낸다.
// 채널이 비어 있으면 로그만(콘솔 + audit.log), 채널이 깨졌거나 보내기 실패해도 봇 시작을 막지 않는다.
// ⚠️ 줄은 security-check.json에 남겨 두어 재시작 뒤 같은 위험이 이어지는지 비교한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-restart-check-"));
const ws = path.join(tmp, "ws");
fs.mkdirSync(ws);
const botUrl = new URL("../bot.js", import.meta.url).href;
// .env에 있던 값이 시험 프로세스에 스며들지 않게: .env.example의 모든 이름은 비우고 시험 값만 넣는다.
const NAMES = fs.readFileSync(new URL("../.env.example", import.meta.url), "utf8")
  .split(/\r?\n/)
  .map((l) => /^#?\s?([A-Z][A-Z0-9_]+)=/.exec(l)?.[1])
  .filter(Boolean);

/** 봇을 새로.import 한다 (상태 파일은 경우마다 새 폴더). 돌려주는 값: { status, out, state } */
function load(more, code) {
  const state = fs.mkdtempSync(path.join(tmp, "state-"));
  const env = { ...process.env };
  for (const k of [...NAMES, "NODE_TEST_CONTEXT"]) delete env[k];
  Object.assign(env, {
    DISCORD_BOT_TOKEN: "test-token", ALLOWED_USER_IDS: "1", CLAUDE_BIN: process.execPath,
    WORKING_DIR: ws, STATE_DIR: state, CLAUDE_CONFIG_DIR: path.join(tmp, "claude"), ...more,
  });
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: tmp, env, encoding: "utf8", windowsHide: true, timeout: 60_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, state };
}

const RESULT = `
const b = await import(${JSON.stringify(botUrl)});
const sent = [];
const client = { channels: { fetch: async (id) => {
  if (globalThis.__noFetch) throw new Error("채널을 찾지 않아선 안 되는데 찾았음: " + id);
  if (globalThis.__nullChannel) return null;
  if (id !== "123456789012345678") throw new Error("다른 채널을 찾았음: " + id);
  return { send: async (payload) => { if (globalThis.__sendFails) throw new Error("보내기 실패"); sent.push(payload); return {}; } };
} } };
globalThis.__noFetch = ${"__noFetchFlag"};
globalThis.__nullChannel = ${"__nullChannelFlag"};
globalThis.__sendFails = ${"__sendFailsFlag"};
const r = await b.runRestartSecurityCheck(client);
console.log("RESULT " + JSON.stringify({ posted: r.posted, warnCount: r.warns.length, sentCount: sent.length, firstContent: sent[0]?.content ?? "" }));
`;

test("재시작 보안 점검: 채널이 정해지면 결과를 그 채널에 올린다", () => {
  const code = RESULT.replace("__noFetchFlag", "false").replace("__nullChannelFlag", "false").replace("__sendFailsFlag", "false");
  const r = load({ SECURITY_CHANNEL_ID: "123456789012345678", TOTP_SECRET: "JBSWY3DPEHPK3PXP" }, code);
  assert.equal(r.status, 0, r.out);
  const line = r.out.split("\n").find((l) => l.startsWith("RESULT "));
  assert.ok(line, r.out);
  const j = JSON.parse(line.slice("RESULT ".length));
  assert.equal(j.posted, true, r.out);
  assert.ok(j.sentCount >= 1 && j.firstContent.includes("보안 점검"), r.out);
  assert.ok(r.out.includes("채널에 보고를 올렸어요"), r.out);
  // 점검 상태가 파일로 남았는지 (다음 재시작 비교용)
  assert.ok(fs.existsSync(path.join(r.state, "security-check.json")), r.out);
});

test("재시작 보안 점검: 채널이 비어 있으면 로그만 남기고 채널을 찾지 않는다", () => {
  const code = RESULT.replace("__noFetchFlag", "true").replace("__nullChannelFlag", "false").replace("__sendFailsFlag", "false");
  const r = load({ SECURITY_CHANNEL_ID: "" }, code);
  assert.equal(r.status, 0, r.out);
  const j = JSON.parse(r.out.split("\n").find((l) => l.startsWith("RESULT ")).slice("RESULT ".length));
  assert.equal(j.posted, false, r.out);
  assert.equal(j.sentCount, 0, r.out);
  // 보고 전문이 로그로 남았는지 (콘솔 + audit.log)
  assert.ok(r.out.includes("재시작 점검 │"), r.out);
  assert.ok(r.out.includes("보안 점검"), r.out);
  const audit = fs.readFileSync(path.join(r.state, "audit.log"), "utf8");
  assert.ok(audit.includes("재시작 점검 │"), audit.slice(0, 200));
  assert.ok(audit.includes("재시작 보안 점검:"), audit.slice(0, 200));
});

test("재시작 보안 점검: 채널을 못 찾거나 보내기 실패해도 던지지 않는다", () => {
  // 채널이 없음 (fetch가 null)
  const nullCode = RESULT.replace("__noFetchFlag", "false").replace("__nullChannelFlag", "true").replace("__sendFailsFlag", "false");
  const r1 = load({ SECURITY_CHANNEL_ID: "123456789012345678" }, nullCode);
  assert.equal(r1.status, 0, r1.out);
  const j1 = JSON.parse(r1.out.split("\n").find((l) => l.startsWith("RESULT ")).slice("RESULT ".length));
  assert.equal(j1.posted, false, r1.out);
  assert.ok(r1.out.includes("보안 점검 채널을 찾지 못했어요"), r1.out);
  // 보내기가 실패함 (send가 던짐)
  const failCode = RESULT.replace("__noFetchFlag", "false").replace("__nullChannelFlag", "false").replace("__sendFailsFlag", "true");
  const r2 = load({ SECURITY_CHANNEL_ID: "123456789012345678" }, failCode);
  assert.equal(r2.status, 0, r2.out);
  const j2 = JSON.parse(r2.out.split("\n").find((l) => l.startsWith("RESULT ")).slice("RESULT ".length));
  assert.equal(j2.posted, false, r2.out);
  assert.ok(r2.out.includes("재시작 보안 점검을 보내지 못했어요"), r2.out);
});

test("보안 점검 경고 줄 골라내기와 점검 상태 저장", () => {
  const code = `
const fs = await import("node:fs");
const path = await import("node:path");
const b = await import(${JSON.stringify(botUrl)});
const report = b.securityReport();
const warns = b.securityWarnLines(report);
const bodyWarns = String(report.body ?? "").split("\\n").filter((l) => l.startsWith("⚠️"));
const same = JSON.stringify(warns) === JSON.stringify(bodyWarns);
b.saveSecurityCheckState(warns);
const s = b.loadSecurityCheckState();
const savedOk = Boolean(s) && Array.isArray(s.warns) && s.warns.length === warns.length && Boolean(s.at);
const f = path.join(process.env.STATE_DIR, "security-check.json");
fs.writeFileSync(f, "{이건 깨진 json");
const afterBroken = b.loadSecurityCheckState();
console.log("RESULT " + JSON.stringify({ same, warnCount: warns.length, allWarn: warns.every((w) => w.startsWith("⚠️")), savedOk, brokenNull: afterBroken === null }));
`;
  const r = load({ TOTP_SECRET: "" }, code);
  assert.equal(r.status, 0, r.out);
  const j = JSON.parse(r.out.split("\n").find((l) => l.startsWith("RESULT ")).slice("RESULT ".length));
  assert.ok(j.same && j.allWarn, r.out);
  assert.ok(j.savedOk, r.out);
  assert.ok(j.brokenNull, r.out);
  assert.ok(j.warnCount >= 1, `코드 잠금이 꺼져 있으면 확인 필요 항목이 있어야 함: ${r.out}`);
});

test("플랫폼 한계 안내(윈도우 샌드박스)는 표시는 되고 지속 스트릭에는 안 든다", () => {
  const code = `
const b = await import(${JSON.stringify(botUrl)});
const notice = "⚠️ 샌드박스: 꺼짐 (윈도우에서는 쓸 수 없음. WSL2에서 실행하면 쓸 수 있어요)";
const fixable = "⚠️ 샌드박스: 꺼짐. 셸 명령을 허용했다면 SANDBOX=true를 권해요.";
const other = "⚠️ 인증 앱 코드 잠금: 꺼짐 — 치명 신호가 있으면 동결로 대체합니다";
const isLimit = { notice: b.isPlatformLimitWarn(notice), fixable: b.isPlatformLimitWarn(fixable), other: b.isPlatformLimitWarn(other) };
const s1 = b.streaksFor([notice, other], null);
const s2 = b.streaksFor([fixable, other], null);
const kOther = b.normalizeWarn(other);
const s3 = b.streaksFor([other], { warns: [other], streaks: { [kOther]: 3 } });
const s4 = b.streaksFor([other], { warns: [other] });
console.log("RESULT " + JSON.stringify({ isLimit, s1Keys: Object.keys(s1).length, s2Keys: Object.keys(s2).length, s3: Object.values(s3)[0], s4: Object.values(s4)[0], noticeKeyInS1: b.normalizeWarn(notice) in s1 }));
`;
  const r = load({ TOTP_SECRET: "" }, code);
  assert.equal(r.status, 0, r.out);
  const j = JSON.parse(r.out.split("\n").find((l) => l.startsWith("RESULT ")).slice("RESULT ".length));
  assert.deepEqual(j.isLimit, { notice: true, fixable: false, other: false }, r.out);
  assert.equal(j.noticeKeyInS1, false, "플랫폼 한계 안내는 스트릭에 안 든다");
  assert.equal(j.s1Keys, 1, "샌드박스 안내를 제외하고 나머지 1개만 남는다");
  assert.equal(j.s2Keys, 2, "고칠 수 있는 샌드박스 안내(윈도우 밖)는 기존대로 카운트된다");
  assert.equal(j.s3, 4, "이전 3회 + 이번 1회 = 4회");
  assert.equal(j.s4, 2, "이전 기록(v1 호환) 1회 + 이번 1회 = 2회");
});

test("연결: 재시작 점검 두 번 — 플랫폼 한계 안내는 스트릭에서 빠지고 실제 위험 승격은 그대로", () => {
  const code = `
const b = await import(${JSON.stringify(botUrl)});
const client = { channels: { fetch: async () => null } };
await b.runRestartSecurityCheck(client); // 1회: 스트릭 1
await b.runRestartSecurityCheck(client); // 2회: 실제 위험(코드 잠금 꺼짐 ⚠️) 지속 → 승격
const s = b.loadSecurityCheckState();
const limitKeys = Object.keys(s.streaks).filter((k) => b.isPlatformLimitWarn(k));
console.log("RESULT " + JSON.stringify({ warnCount: s.warns.length, limitKeys }));
`;
  const r = load({ TOTP_SECRET: "" }, code); // 코드 잠금이 꺼져 있으면 ⚠️가 나온다 — 제외의 영향을 받지 않는 실제 위험
  assert.equal(r.status, 0, r.out);
  const j = JSON.parse(r.out.split("\n").find((l) => l.startsWith("RESULT ")).slice("RESULT ".length));
  assert.deepEqual(j.limitKeys, [], "플랫폼 한계 안내는 스트릭에 안 든다");
  assert.ok(r.out.includes("같은 위험이 2회 연속"), "실제 위험 승격은 제외의 영향을 받지 않는다: " + r.out);
});

test("일부러 고른 설정 안내(채팅 승인에서 코드 확인 끔)는 표시는 되고 지속 스트릭에는 안 든다", () => {
  const code = `
const b = await import(${JSON.stringify(botUrl)});
const chosen = "⚠️ 채팅 승인: 켜짐, 코드 확인 없음. '허용' 한 번이면 작업 폴더 밖의 명령도 실행돼요.";
const other = "⚠️ 인증 앱 코드 잠금: 꺼짐 — 치명 신호가 있으면 동결로 대체합니다";
const isChosen = { chosen: b.isChosenSettingWarn(chosen), other: b.isChosenSettingWarn(other), off: b.isChosenSettingWarn("✅ 채팅 승인: 꺼짐 (허용 목록에 없는 명령은 거부)") };
const s1 = b.streaksFor([chosen, other], null);
const kChosen = b.normalizeWarn(chosen);
const s2 = b.streaksFor([chosen], { warns: [chosen], streaks: { [kChosen]: 3 } });
console.log("RESULT " + JSON.stringify({ isChosen, s1Keys: Object.keys(s1).length, chosenKeyInS1: kChosen in s1, s2Keys: Object.keys(s2).length }));
`;
  const r = load({ TOTP_SECRET: "" }, code);
  assert.equal(r.status, 0, r.out);
  const j = JSON.parse(r.out.split("\n").find((l) => l.startsWith("RESULT ")).slice("RESULT ".length));
  assert.deepEqual(j.isChosen, { chosen: true, other: false, off: false }, r.out);
  assert.equal(j.chosenKeyInS1, false, "일부러 고른 설정 안내는 스트릭에 안 든다");
  assert.equal(j.s1Keys, 1, "설정 안내를 제외하고 나머지 1개만 남는다");
  assert.equal(j.s2Keys, 0, "이전 스트릭이 있어도 이번 점검에서 제외하면 승격하지 않는다");
});

test("연결: 재시작 점검 두 번 — 일부러 고른 설정 안내는 스트릭에서 빠지고 실제 위험 승격은 그대로", () => {
  const code = `
const b = await import(${JSON.stringify(botUrl)});
const client = { channels: { fetch: async () => null } };
await b.runRestartSecurityCheck(client); // 1회: 스트릭 1
await b.runRestartSecurityCheck(client); // 2회: 실제 위험(코드 잠금 꺼짐 ⚠️) 지속 → 승격. 설정 안내(승인에서 코드 확인 끔)는 승격에서 빠져야 한다
const s = b.loadSecurityCheckState();
const chosenKeys = Object.keys(s.streaks).filter((k) => b.isChosenSettingWarn(k));
console.log("RESULT " + JSON.stringify({ warnCount: s.warns.length, chosenKeys }));
`;
  const r = load({ TOTP_SECRET: "", APPROVALS: "on", APPROVAL_TOTP: "false" }, code); // 코드 잠금이 꺼져 있으면 ⚠️가 나온다 — 제외의 영향을 받지 않는 실제 위험. 승인은 켜지고 코드 확인이 꺼져 있어 설정 안내 ⚠️도 나온다
  assert.equal(r.status, 0, r.out);
  const j = JSON.parse(r.out.split("\n").find((l) => l.startsWith("RESULT ")).slice("RESULT ".length));
  assert.ok(j.warnCount >= 2, `설정 안내와 실제 위험 경고가 모두 나와야 함: ${r.out}`);
  assert.deepEqual(j.chosenKeys, [], "일부러 고른 설정 안내는 스트릭에 안 든다");
  assert.ok(r.out.includes("같은 위험이 2회 연속"), "실제 위험 승격은 제외의 영향을 받지 않는다: " + r.out);
});
