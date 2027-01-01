// 비상 정지(EP) + !긴급 종료: 보안 신호의 최종 대응과 오너의 비상 스위치. npm test
// - EP: 동결 → 밀폐(lock.json emergency) → 보존(포렌식 스냅샷) → 알림. 해제는 !긴급 해제 (코드 없음).
// - ⑥ 한계: 오토타 가드의 동결 조치가 세 번 다 실패하면 EP가 자동 발동 (autoguard onLimit).
// - !긴급 종료: 코드 없는 우아 종료 — EP 동결과 별개, 종료 후 사람이 다시 켜기 전까지 멈춤.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { AutoGuard } from "../autoguard.js";

// ── 오토타 가드 ⑥ 한계 → EP (onLimit) ─────────────────────────────
function makeGuard(opts = {}) {
  const calls = [];
  const guard = new AutoGuard({
    enabled: true,
    now: () => 1000,
    actions: {
      notify: async (text) => {
        calls.push(["notify", text]);
        if (opts.notifyFails) throw new Error("알림 채널이 죽었어요");
      },
      narrow: async () => {
        calls.push(["narrow"]);
        if (opts.narrowFails) throw new Error("좁힘 실패");
      },
      lock: async (by) => {
        calls.push(["lock", by]); // L4는 더 이상 잠금을 호출하지 않는다 — 이 목은 '잠금을 호출하지 않음'을 확인하는 데 쓴다
        if (opts.lockFails) throw new Error("잠금 실패");
      },
      freeze: async (reason) => {
        calls.push(["freeze", reason]);
        if (opts.freezeFails) throw new Error("동결 실패");
      },
      onLimit: async (name, message) => {
        calls.push(["onLimit", name, message]);
      },
    },
  });
  return { guard, calls };
}

test("오토타 가드 ⑥ 한계: 동결 조치가 세 번 다 실패하면 비상 정지(onLimit)를 부른다", async () => {
  const { guard, calls } = makeGuard({ freezeFails: true });
  for (let i = 0; i < 5; i++) await guard.observe("unlockFail"); // 연쇄 5회 → L4 → 동결 시도 → 세 번 다 실패
  assert.equal(guard.frozen, true, "조치 전에 동결 플래그를 켰다 (실패해도 좁은 쪽 기본)");
  assert.equal(calls.filter((c) => c[0] === "lock").length, 0, "L4는 더 이상 잠금을 호출하지 않는다");
  const limits = calls.filter((c) => c[0] === "onLimit");
  assert.equal(limits.length, 1, "onLimit 한 번만 (무한 루프 없음)");
  assert.equal(limits[0][1], "freeze", "실패한 조치가 동결");
  assert.match(limits[0][2], /동결 실패/, "실패 이유를 넘긴다");
  assert.ok(guard.log.some((x) => x.kind === "actionFailure"), "실패는 기록에 남는다");
  assert.ok(guard.applied >= 4, "단계는 L4까지 올랐다");
});

test("오토타 가드 ⑥ 한계: 동결 실패도 EP로 가지만 알림·좁힘 실패는 안 부른다", async () => {
  // 동결 실패 (L4는 항상 동결) → onLimit
  const fz = makeGuard({ freezeFails: true });
  for (let i = 0; i < 5; i++) await fz.guard.observe("unlockFail");
  assert.equal(fz.guard.frozen, true, "동결 플래그는 조치 전에 켜졌다");
  const limits = fz.calls.filter((c) => c[0] === "onLimit");
  assert.equal(limits.length, 1, "동결 실패 → onLimit");
  assert.equal(limits[0][1], "freeze");
  // 알림 실패 → 승격만 (EP 없음)
  const nt = makeGuard({ notifyFails: true });
  await nt.guard.observe("stranger");
  await nt.guard.observe("stranger"); // L2 알림 시도 → 세 번 다 실패
  assert.equal(nt.calls.filter((c) => c[0] === "onLimit").length, 0, "알림 실패는 EP를 부르지 않음");
  // 좁힘 실패 → 승격만 (EP 없음, 좁은 쪽 기본 유지)
  const nw = makeGuard({ narrowFails: true });
  for (let i = 0; i < 3; i++) await nw.guard.observe("unlockFail"); // L3 좁힘 시도 → 실패
  assert.equal(nw.calls.filter((c) => c[0] === "onLimit").length, 0, "좁힘 실패는 EP를 부르지 않음");
  assert.equal(nw.guard.narrowed, true, "좁힘 플래그는 남는다 (실패해도 좁은 쪽 기본)");
});

// ── 연결 부분 (봇을 새로 불러서: EP 발동·해제·종료 · 게이트 · 재시작 복원) ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-emergency-"));
const ws = path.join(tmp, "ws");
fs.mkdirSync(ws);
const botUrl = new URL("../bot.js", import.meta.url).href;
const NAMES = fs.readFileSync(new URL("../.env.example", import.meta.url), "utf8")
  .split(/\r?\n/)
  .map((l) => /^#?\s?([A-Z][A-Z0-9_]+)=/.exec(l)?.[1])
  .filter(Boolean);

/** 봇을 새로.import 한다 (상태 파일은 경우마다 새 폴더, 또는 같은 폴더 재사용). 돌려주는 값: { status, out, state } */
function load(more, code, state) {
  const st = state || fs.mkdtempSync(path.join(tmp, "state-"));
  const env = { ...process.env };
  for (const k of [...NAMES, "NODE_TEST_CONTEXT"]) delete env[k];
  Object.assign(env, {
    DISCORD_BOT_TOKEN: "test-token", ALLOWED_USER_IDS: "1", CLAUDE_BIN: process.execPath,
    WORKING_DIR: ws, STATE_DIR: st, CLAUDE_CONFIG_DIR: path.join(tmp, "claude"), ...more,
  });
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: tmp, env, encoding: "utf8", windowsHide: true, timeout: 60_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, state: st };
}

/** 서브프로세스 코드 앞부분: 단정·파일·메시지 생성기 */
const PRELUDE = `
const assert = (await import("node:assert/strict")).default;
const fs = await import("node:fs");
const path = await import("node:path");
const replies = [];
const msg = (text) => ({ text, channelId: "5", authorId: "1", attachments: [], reply: async (t) => { replies.push(String(t)); return t; }, deleteSource: async () => {} });
`;

test("연결: !긴급 → 비상 정지(EP): 밀폐 기록·명령 거부·해제 안내", () => {
  const code =
    PRELUDE +
    `
const b = await import(${JSON.stringify(botUrl)});
// 한국어 명령 매핑
assert.equal(b.normalizeCommand("!긴급"), "!emergency");
assert.equal(b.normalizeCommand("!긴급 해제"), "!emergency release");
assert.equal(b.normalizeCommand("!긴급 종료"), "!emergency stop");
await b.handleMessage(msg("!긴급"));
assert.equal(replies.length, 1, "발동 답장 한 번");
assert.match(replies[0], /비상 정지/, "발동 답장에 비상 정지");
assert.equal(b.areSchedulesPaused(), true, "예약도 멈췄다 (동결)");
const lock = JSON.parse(fs.readFileSync(path.join(process.env.STATE_DIR, "lock.json"), "utf8"));
assert.ok(lock.emergency && typeof lock.emergency === "object", "lock.json에 emergency 기록 (밀폐)");
assert.equal(lock.schedules_paused, true, "예약 정지도 기록에 남음");
// 보존: 포렌식 스냅샷
const snaps = fs.readdirSync(process.env.STATE_DIR).filter((n) => n.startsWith("emergency-"));
assert.equal(snaps.length, 1, "포렌식 스냅샷 하나");
assert.ok(fs.existsSync(path.join(process.env.STATE_DIR, snaps[0], "emergency-event.json")), "스냅샷에 사건 기록");
assert.ok(fs.existsSync(path.join(process.env.STATE_DIR, snaps[0], "audit.log")), "스냅샷에 audit.log 복사");
// EP 중에는 명령 거부 (해제 안내 포함)
await b.handleMessage(msg("!보안"));
assert.equal(replies.length, 2, "명령 거부 답장");
assert.match(replies[1], /비상 정지/, "거부 답장");
assert.match(replies[1], /!긴급 해제/, "거부 답장에 해제 안내");
// EP 중에도 !긴급 하위 명령은 reachable (게이트 예외) — 모르는 하위 명령은 사용법
await b.handleMessage(msg("!긴급 blah"));
assert.match(replies.at(-1), /사용법/, "모르는 하위 명령 → 사용법 안내");
// 다시 발동 → 이미 진행 중 안내
await b.handleMessage(msg("!긴급"));
assert.match(replies.at(-1), /이미 비상 정지/, "다시 발동 → 이미 진행 중");
console.log("RESULT ok");
`;
  const r = load({}, code);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.out.includes("RESULT ok"), r.out);
  assert.ok(r.out.includes("비상 정지(EP)"), r.out);
});

test("연결: EP 해제 — !긴급 해제 (코드 없음)로 풀림 + 사건 리포트", () => {
  const code =
    PRELUDE +
    `
const b = await import(${JSON.stringify(botUrl)});
await b.handleMessage(msg("!긴급")); // EP 발동
assert.match(replies.at(-1), /비상 정지/);
// EP 중에는 명령 거부 (해제 전)
await b.handleMessage(msg("!보안"));
assert.match(replies.at(-1), /비상 정지/, "해제 전엔 EP 이어짐");
// 해제 (코드 없음)
await b.handleMessage(msg("!긴급 해제"));
assert.match(replies.at(-1), /풀었어요/, "해제 답장");
const lock = JSON.parse(fs.readFileSync(path.join(process.env.STATE_DIR, "lock.json"), "utf8"));
assert.equal(lock.emergency, null, "emergency 기록 지워짐");
assert.equal(b.areSchedulesPaused(), false, "예약 다시 켜짐 (!lock 따로 안 걸림)");
await b.handleMessage(msg("!보안"));
assert.doesNotMatch(replies.at(-1), /비상 정지/, "해제 뒤엔 명령이 막히지 않음");
console.log("RESULT ok");
`;
  const r = load({}, code);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.out.includes("RESULT ok"), r.out);
  assert.ok(r.out.includes("비상 정지 사건 리포트"), r.out); // 사건 리포트는 로그(채널 미설정)로 남김
});

test("연결: EP 중 예약 건너뜀 + !긴급 종료는 EP 중에도 도달 (게이트 예외)", () => {
  const code =
    PRELUDE +
    `
const b = await import(${JSON.stringify(botUrl)});
await b.handleMessage(msg("!긴급"));
assert.match(replies.at(-1), /비상 정지/, "발동 답장");
// EP 중에는 명령 거부
await b.handleMessage(msg("!보안"));
assert.match(replies.at(-1), /비상 정지/);
// 예약 건너뜀
const ran = await b.runScheduled({ id: 1, channel_id: "5", task: "테스트" }, async () => {}, () => {});
assert.equal(ran, false, "예약 건너뜀");
// !긴급 종료는 EP 중에도 게이트 예외로 도달한다 (종료 후크만 달고 — 프로세스는 안 끝냄)
let asked = "";
b.setShutdownRequest((why) => { asked = why; });
await b.handleMessage(msg("!긴급 종료"));
assert.match(replies.at(-1), /종료합니다/, "종료 답장");
assert.equal(asked, "emergency-stop", "우아 종료 후크가 불림");
console.log("RESULT ok");
`;
  const r = load({}, code);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.out.includes("RESULT ok"), r.out);
});

test("연결: !긴급 종료 (코드 없음) — 종료 요청(emergency-stop) + 로그 흔적", () => {
  const code =
    PRELUDE +
    `
const b = await import(${JSON.stringify(botUrl)});
let asked = "";
b.setShutdownRequest((why) => { asked = why; });
await b.handleMessage(msg("!긴급 종료"));
assert.match(replies.at(-1), /종료합니다/, "종료 답장");
assert.equal(asked, "emergency-stop", "우아 종료 후크가 불림");
console.log("RESULT ok");
`;
  const r = load({}, code);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.out.includes("RESULT ok"), r.out);
  assert.ok(r.out.includes("긴급 종료"), r.out); // 종료는 로그(audit.log)에 남음
});

test("연결: !긴급 종료 — 종료 후크가 없으면 그대로 우아하게 끝난다 (exit 0 + 감사 흔적)", () => {
  const code =
    PRELUDE +
    `
const b = await import(${JSON.stringify(botUrl)});
// setShutdownRequest 없이: !긴급 종료의 결론은 종료 — 그대로 끝낸다
await b.handleMessage(msg("!긴급 종료"));
console.log("NOT_REACHED"); // 여기까지 오면 안 됨 (프로세스가 먼저 끝났어야 함)
`;
  const r = load({}, code);
  assert.equal(r.status, 0, r.out);
  assert.ok(!r.out.includes("NOT_REACHED"), r.out);
  const audit = fs.readFileSync(path.join(r.state, "audit.log"), "utf8");
  assert.ok(audit.includes("긴급 종료"), "audit.log에 종료 기록");
});

test("연결: 재시작 뒤에도 EP 이어짐 (lock.json emergency 복원) + 해제 동작", () => {
  const state = fs.mkdtempSync(path.join(tmp, "state-restart-"));
  // 1단계: EP 발동
  const code1 =
    PRELUDE +
    `
const b = await import(${JSON.stringify(botUrl)});
await b.handleMessage(msg("!긴급"));
assert.match(replies.at(-1), /비상 정지/);
console.log("RESULT ok");
`;
  const r1 = load({}, code1, state);
  assert.equal(r1.status, 0, r1.out);
  assert.ok(r1.out.includes("RESULT ok"), r1.out);
  // 2단계: 같은 상태 폴더로 재시작 → EP 복원
  const code2 =
    PRELUDE +
    `
const b = await import(${JSON.stringify(botUrl)});
await b.handleMessage(msg("!긴급"));
assert.match(replies.at(-1), /이미 비상 정지/, "재시작 뒤에도 EP 이어짐");
await b.handleMessage(msg("!보안"));
assert.match(replies.at(-1), /비상 정지/, "명령 거부");
const ran = await b.runScheduled({ id: 1, channel_id: "5", task: "테스트" }, async () => {}, () => {});
assert.equal(ran, false, "예약 건너뜀");
// 해제: 코드 없음 (!긴급 해제)
await b.handleMessage(msg("!긴급 해제"));
assert.match(replies.at(-1), /풀었어요/, "해제 답장");
const lock = JSON.parse(fs.readFileSync(path.join(process.env.STATE_DIR, "lock.json"), "utf8"));
assert.equal(lock.emergency, null, "emergency 기록 지워짐");
console.log("RESULT ok");
`;
  const r2 = load({}, code2, state);
  assert.equal(r2.status, 0, r2.out);
  assert.ok(r2.out.includes("RESULT ok"), r2.out);
  assert.ok(r2.out.includes("비상 정지(EP) 복원"), r2.out);
});