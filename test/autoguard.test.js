// 오토타 가드: 보안 신호 → 기준표 ②대로 L1 기록 / L2 경고 / L3 좁힘 / L4 자동 잠금.
// 모듈 부분(autoguard.js)은 디스코드 없이, 연결 부분(bot.js)은 .env 없는 사본에서 봇을 새로 불러 시험한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { AutoGuard, LEVEL, levelOf } from "../autoguard.js";

// ── 모듈 부분 ─────────────────────────────────────────
let clock = 1000;
function makeGuard(opts = {}) {
  clock = 1000;
  const notes = [];
  const guard = new AutoGuard({
    enabled: opts.enabled ?? true,
    totpEnabled: opts.totpEnabled ?? true,
    now: () => clock,
    actions: {
      notify: async (text) => {
        notes.push(["notify", text]);
        if (opts.notifyFails) throw new Error("알림 채널이 죽었어요");
      },
      narrow: async () => {
        notes.push(["narrow"]);
        if (opts.narrowFails) throw new Error("좁힘 실패");
      },
      lock: async (by) => {
        notes.push(["lock", by]);
        if (opts.lockFails) throw new Error("잠금 실패");
      },
      freeze: async (reason) => notes.push(["freeze", reason]),
    },
  });
  return { guard, notes };
}
const names = (notes) => notes.map((n) => n[0]);

test("L1 단독 신호: 기록만 하고 능동 조치 없음", async () => {
  const { guard, notes } = makeGuard();
  const r = await guard.observe("stranger", { user: "1" });
  assert.equal(r.level, LEVEL.L1, "단독 신호는 L1");
  assert.equal(r.applied, false, "능동 조치 없음");
  assert.deepEqual(notes, [], "알림·좁힘·잠금 없음");
  assert.ok(guard.log.some((x) => x.kind === "stranger"), "신호는 기록에 남는다");
});

test("L2 신호 반복: 낯선 사람이 반복되면 알림 한 번, 낯선 사람은 L2를 못 넘음", async () => {
  const { guard, notes } = makeGuard();
  await guard.observe("stranger");
  const r2 = await guard.observe("stranger");
  assert.equal(r2.level, LEVEL.L2, "2회 = 신호 반복 → L2");
  for (let i = 0; i < 3; i++) await guard.observe("stranger"); // 더 나와도 L2 천장
  assert.equal(guard.narrowed, false, "낯선 사람은 좁힘까지 못 감 (알림만)");
  assert.equal(guard.locked, false, "낯선 사람만으로는 잠그지 않음");
  assert.equal(names(notes).filter((n) => n === "notify").length, 1, "알림은 한 번만 (같은 키 중복 없음)");
  assert.match(notes.find((n) => n[0] === "notify")[1], /오토타 가드/, "알림 글에 가드 표시");
  assert.match(notes.find((n) => n[0] === "notify")[1], /!잠금/, "L2 알림은 !lock 권장 안내를 담는다");
});

test("L3 코드 실패 연쇄: 3회 → 좁힘, 5회 → 자동 잠금 (TOTP 켜짐)", async () => {
  const { guard, notes } = makeGuard({ totpEnabled: true });
  const r2 = await guard.observe("unlockFail");
  const r3 = await guard.observe("unlockFail");
  assert.equal(r3.level, LEVEL.L2, "2회 = L2");
  const r4 = await guard.observe("unlockFail");
  assert.equal(r4.level, LEVEL.L3, "3회 = 연쇄 → L3");
  assert.equal(guard.narrowed, true, "L3 적용: 좁힘 플래그");
  assert.ok(names(notes).includes("narrow"), "좁힘 조치 호출");
  const r5 = await guard.observe("unlockFail");
  const r6 = await guard.observe("unlockFail");
  assert.equal(r6.level, LEVEL.L4, "5회 = 연쇄 완료 → L4");
  assert.equal(guard.locked, true, "L4 적용: 자동 잠금");
  assert.ok(names(notes).includes("lock"), "잠금 조치 호출");
  assert.equal(names(notes).filter((n) => n === "narrow").length, 1, "좁힘은 한 번만");
  assert.equal(names(notes).filter((n) => n === "lock").length, 1, "잠금은 한 번만");
});

test("L4 + TOTP 꺼짐: 자동 잠금 대신 동결 + 알림 (잠그면 오너도 못 풀기 때문)", async () => {
  const { guard, notes } = makeGuard({ totpEnabled: false });
  for (let i = 0; i < 5; i++) await guard.observe("unlockFail");
  assert.equal(guard.frozen, true, "동결 플래그");
  assert.equal(guard.locked, false, "잠금(lock.json)은 쓰지 않음");
  assert.ok(names(notes).includes("freeze"), "동결 조치 호출");
  assert.ok(names(notes).includes("notify"), "오너 알림");
  const freezeNote = notes.filter((n) => n[0] === "notify").at(-1); // L4 알림은 마지막 것
  assert.match(freezeNote[1], /동결/, "알림에 동결 안내");
  assert.match(freezeNote[1], /재시작/, "재시작하면 풀린다는 안내");
});

test("감사 변조는 L4 직행: TOTP 켜짐 → 자동 잠금", async () => {
  const { guard, notes } = makeGuard({ totpEnabled: true });
  const r = await guard.observe("auditTampered");
  assert.equal(r.level, LEVEL.L4, "단독이어도 L4 직행 (고신뢰 사건)");
  assert.equal(guard.locked, true, "자동 잠금");
  assert.ok(names(notes).includes("lock") && names(notes).includes("notify"), "잠금 + 오너 알림");
});

test("lock.json 깨짐: L2 알림 (잠긴 것으로 간주는 fail-safe가 함)", async () => {
  const { guard, notes } = makeGuard();
  const r = await guard.observe("lockFileBroken");
  assert.equal(r.level, LEVEL.L2, "L2 알림");
  assert.ok(names(notes).includes("notify"), "오너 알림");
  assert.equal(guard.narrowed, false, "좁힘까지 가지 않음");
});

test("재시작 위험 지속 승격: 같은 ⚠️ 연속 2회 → L2, 3회 → L3, 4회 → L4", async () => {
  const { guard, notes } = makeGuard({ totpEnabled: true });
  const r2 = await guard.observe("restartPersist", { streak: 2, warn: "⚠️ 코드 잠금 꺼짐" });
  assert.equal(r2.level, LEVEL.L2, "2회 연속 = L2");
  const r3 = await guard.observe("restartPersist", { streak: 3, warn: "⚠️ 코드 잠금 꺼짐" });
  assert.equal(r3.level, LEVEL.L3, "3회 연속 = L3");
  assert.equal(guard.narrowed, true, "L3 좁힘");
  const r4 = await guard.observe("restartPersist", { streak: 4, warn: "⚠️ 코드 잠금 꺼짐" });
  assert.equal(r4.level, LEVEL.L4, "4회 연속 = L4");
  assert.equal(guard.locked, true, "L4 자동 잠금");
  assert.ok(names(notes).filter((n) => n === "notify").length >= 2, "단계마다 알림 (중복 키는 한 번씩)");
});

test("복수 신호 결합: 서로 다른 신호가 L2 이상 2종이면 L3 (상향 결합)", async () => {
  const lone = makeGuard();
  const first = await lone.guard.observe("approvalFail"); // 혼자선 L1
  assert.equal(first.level, LEVEL.L1, "승인 실패 혼자선 L1");
  const { guard, notes } = makeGuard();
  await guard.observe("stranger");
  await guard.observe("stranger"); // 낯선 사람 L2
  const r = await guard.observe("approvalFail"); // 첫 승인 실패: 앞 단계(L2)가 이어지고 새 조치는 없음
  assert.equal(r.level, LEVEL.L2, "이전 단계가 이어짐 (상향 결합 — 내려가지 않음)");
  assert.equal(guard.narrowed, false, "아직 결합 조건 미달");
  const r2 = await guard.observe("approvalFail"); // 승인 실패 L2 + 결합 → L3
  assert.equal(r2.level, LEVEL.L3, "결합으로 L3");
  assert.equal(guard.narrowed, true, "L3 좁힘 적용");
  assert.match(r2.why, /결합/, "이유에 결합 표시");
  assert.ok(names(notes).includes("narrow"), "좁힘 호출");
});

test("AUTOGUARD 꺼짐: 자동 조치 없이 기록만 (L1)", async () => {
  const { guard, notes } = makeGuard({ enabled: false });
  const r = await guard.observe("auditTampered"); // 켰으면 L4 직행인 신호
  assert.equal(r.level, LEVEL.L1, "꺼짐 = L1 기록만");
  assert.equal(r.applied, false, "조치 없음");
  assert.deepEqual(notes, [], "알림·좁힘·잠금·동결 없음");
  assert.equal(guard.locked, false);
  assert.equal(guard.frozen, false);
  assert.ok(guard.log.some((x) => x.kind === "auditTampered"), "신호는 기록에 남는다 (포렌식)");
});

test("실패 대응 ⑥: 알림이 3번 다 실패하면 승격 기록, 던지지 않고 루프 없음", async () => {
  const { guard, notes } = makeGuard({ notifyFails: true });
  await guard.observe("stranger");
  const r = await guard.observe("stranger"); // L2 알림 시도 → 3회 재시도 → 전부 실패
  assert.equal(r.level, LEVEL.L2, "신호 단계는 그대로");
  assert.equal(names(notes).filter((n) => n === "notify").length, 3, "재시도 포함 세 번까지 시도");
  assert.ok(guard.log.some((x) => x.kind === "actionFailure"), "실패는 actionFailure로 기록");
  assert.ok(guard.applied >= 1, "실패는 단계를 올린다 (반복 실패 = 신호 승격)");
});

test("하향은 사람만: 좁힘/동결/잠금은 가드가 스스로 풀지 않음", async () => {
  const { guard } = makeGuard({ totpEnabled: false });
  for (let i = 0; i < 5; i++) await guard.observe("unlockFail"); // L4 → 동결
  assert.equal(guard.frozen, true);
  const before = { applied: guard.applied, frozen: guard.frozen, narrowed: guard.narrowed };
  await guard.observe("stranger"); // 낮은 신호가 나와도
  assert.equal(guard.frozen, before.frozen, "동결 유지");
  assert.equal(guard.applied >= before.applied, true, "단계는 내려가지 않음");
  assert.ok(guard.applied >= LEVEL.L4, "L4 단계 유지");
});

test("levelOf 문턱값과 요약", async () => {
  assert.equal(levelOf("stranger", 1), LEVEL.L1);
  assert.equal(levelOf("stranger", 2), LEVEL.L2);
  assert.equal(levelOf("stranger", 9), LEVEL.L2, "낯선 사람 천장 L2");
  assert.equal(levelOf("unlockFail", 2), LEVEL.L2);
  assert.equal(levelOf("unlockFail", 3), LEVEL.L3);
  assert.equal(levelOf("unlockFail", 5), LEVEL.L4);
  assert.equal(levelOf("auditTampered", 1), LEVEL.L4);
  assert.equal(levelOf("lockFileBroken", 1), LEVEL.L2);
  assert.equal(levelOf("restartPersist", 1, { streak: 2 }), LEVEL.L2);
  assert.equal(levelOf("restartPersist", 1, { streak: 3 }), LEVEL.L3);
  assert.equal(levelOf("restartPersist", 1, { streak: 4 }), LEVEL.L4);
  assert.equal(levelOf("restartPersist", 1, { streak: 1 }), LEVEL.L1);
  const { guard } = makeGuard();
  await guard.observe("stranger");
  await guard.observe("stranger");
  const s = guard.summary();
  assert.deepEqual(s.signals, ["낯선 사람 2회"], "요약에 신호 횟수");
  assert.equal(s.applied, LEVEL.L2, "요약에 적용 단계");
  assert.equal(s.narrowed, false);
  assert.equal(s.frozen, false);
  await assert.rejects(() => guard.observe("알 수 없는 신호"), /알 수 없는 오토타 가드 신호/, "모르는 신호는 던짐");
});

// ── 연결 부분 (봇을 새로 불러서: 동결 게이트 · L4 자동 잠금 · L3 예약 제한 · 재시작 승격) ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-autoguard-"));
const ws = path.join(tmp, "ws");
fs.mkdirSync(ws);
const botUrl = new URL("../bot.js", import.meta.url).href;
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

test("연결: 동결 상태에서는 명령을 거부하고 안내한다 (치명 신호 + TOTP 꺼짐)", () => {
  const code = `
const b = await import(${JSON.stringify(botUrl)});
await b.autoguard.observe("auditTampered"); // TOTP 꺼짐이면 동결
assert.equal(b.autoguard.frozen, true, "TOTP 꺼짐 + 치명 신호 = 동결");
const replies = [];
await b.handleMessage({ text: "!security", channelId: "5", authorId: "1", reply: async (t) => { replies.push(t); return t; } });
assert.equal(replies.length, 1, "동결 안내 한 번");
assert.match(replies[0], /동결/, "동결 안내 문구");
console.log("RESULT " + JSON.stringify({ frozen: b.autoguard.frozen, replied: replies[0].slice(0, 20) }));
`;
  const r = load({ TOTP_SECRET: "" }, code);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.out.includes("동결 상태에서 요청 거부"), r.out);
});

test("연결: 감사 변조 + TOTP 켜짐 → L4 자동 잠금 (lock.json + 게이트)", () => {
  const code = `
const b = await import(${JSON.stringify(botUrl)});
const fs = await import("node:fs");
const path = await import("node:path");
await b.autoguard.observe("auditTampered");
assert.equal(b.autoguard.locked, true, "L4 자동 잠금");
assert.equal(b.unlockGate.lockedManually, true, "게이트가 잠김을 봄");
const lock = JSON.parse(fs.readFileSync(path.join(process.env.STATE_DIR, "lock.json"), "utf8"));
assert.equal(lock.locked_manually, true, "lock.json에 잠금 기록 (재시작 유지)");
assert.equal(lock.schedules_paused, true, "예약도 멈춤");
console.log("RESULT ok");
`;
  const r = load({ TOTP_SECRET: "JBSWY3DPEHPK3PXP" }, code);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.out.includes("RESULT ok"), r.out);
});

test("연결: L3 좁힘이면 예약 작업이 건너뛰어진다 (런타임 — 재시작하면 풀림)", () => {
  const code = `
const b = await import(${JSON.stringify(botUrl)});
b.autoguard.narrowed = true; // 좁힘 적용 상태
let sent = 0;
const ran = await b.runScheduled({ id: 1, channel_id: "5", task: "테스트" }, async () => { sent++; }, () => {});
assert.equal(ran, false, "예약 건너뜀");
assert.equal(sent, 0, "채널에 글 올리지 않음");
console.log("RESULT " + JSON.stringify({ ran, sent }));
`;
  const r = load({}, code);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.out.includes("오토타 가드 좁힘"), r.out);
});

test("연결: 재시작 점검에서 같은 위험 2회 연속 → 승격 알림", () => {
  const code = `
const b = await import(${JSON.stringify(botUrl)});
const client = { channels: { fetch: async () => null } };
await b.runRestartSecurityCheck(client); // 1회: 스트릭 1
await b.runRestartSecurityCheck(client); // 2회: 같은 ⚠️ 연속 → 승격
console.log("RESULT " + JSON.stringify({ frozen: b.autoguard.frozen, applied: b.autoguard.applied }));
`;
  const r = load({ TOTP_SECRET: "" }, code); // 코드 잠금이 꺼져 있으면 ⚠️가 나온다
  assert.equal(r.status, 0, r.out);
  assert.ok(r.out.includes("같은 위험이 2회 연속"), r.out);
  assert.ok(r.out.includes("오토타 가드"), r.out);
});