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
