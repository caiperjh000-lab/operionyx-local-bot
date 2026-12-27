// 스트림 방식의 시간 제한과 !잠금을 가짜 Claude로 끝까지 돌려 본다 (OPX 0-2b).
// test/stream-path.test.js와 같은 가짜 Claude 대본을 쓰지만, 시간 제한을 10초로 줄이고 인증 앱 코드 잠금을 켠 봇이 필요해서 따로 둔다.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { base32Encode, totpAt, totpCounter } from "../security.js";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";

const FAKE = fakeClaudeBin("fake-claude-session.cjs");
const skip = FAKE ? false : "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)";
const SECRET = base32Encode(Buffer.from("stream-timeout-test-key"));
const LIMIT_MS = 10_000; // TIMEOUT_SEC (느린 자동 확인에서도 가짜 Claude와 자식 · 손자가 다 뜰 만큼)

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-stream-timeout-"));
const ws = path.join(tmp, "ws");
// 가짜 Claude가 읽고 적는 파일은 채널마다 따로 둔다 (test/stream-path.test.js와 같은 까닭)
const filesOf = (cid) => {
  const d = path.join(tmp, "fake", cid);
  return { steps: path.join(d, "steps.json"), calls: path.join(d, "calls.jsonl"), lines: path.join(d, "lines.jsonl"), pids: path.join(d, "pids.jsonl") };
};
const ENV = { steps: "FAKE_STEPS", calls: "FAKE_CALLS", lines: "FAKE_LINES", pids: "FAKE_PIDS" };
fs.mkdirSync(ws);
fs.mkdirSync(path.join(tmp, "fake"));
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: FAKE || process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: ws,
  TOTP_SECRET: SECRET,
  REVIEW_MODE: "command",
  PERSONAS: "false",
  PROGRESS: "true",
  PROGRESS_REPORT_SEC: "0",
  APPROVALS: "true",
  APPROVAL_TIMEOUT_SEC: "30",
  TIMEOUT_SEC: String(LIMIT_MS / 1000),
  SANDBOX: "false",
  DAILY_RUN_LIMIT: "1000",
  ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
});
delete process.env.FAKE_CHILD_DEPTH; // 가짜 Claude가 자식 역할로 시작하지 않게
const { testEnv } = await import("../tools/test-env.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = skip ? null : await import("../bot.js");

const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
// 시험이 실패해 남은 가짜 Claude와 자식 · 손자를 끝에 정리한다.
// 끝내기 전에 그 번호의 프로세스가 정말 가짜 Claude인지 본다 (이미 끝난 번호를 다른 프로그램이 이어받았을 수 있다).
// 윈도우는 실행 파일 이름으로 거르고, 리눅스는 명령줄의 앞 두 칸(node와 스크립트 경로)이 가짜 Claude 경로와 똑같은지 본다. 그럴 수 없는 곳(macOS)은 두면 60초 안에 스스로 끝난다.
function killFake(pid) {
  if (!FAKE) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/F", "/FI", `IMAGENAME eq ${path.basename(FAKE)}`], { windowsHide: true, stdio: "ignore" });
  } else if (process.platform === "linux") {
    try {
      if (fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").slice(0, 2).includes(FAKE)) process.kill(pid, "SIGKILL");
    } catch {}
  }
}
after(() => {
  for (const cid of fs.readdirSync(path.join(tmp, "fake"))) for (const { pid } of readJsonl(filesOf(cid).pids)) if (alive(pid)) killFake(pid);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms, what) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (check()) return;
  assert.fail(`${ms}ms 안에 일어나지 않음: ${what}`);
}

const base = totpCounter();
let seq = 0;
const result = (text) => ({ type: "result", subtype: "success", is_error: false, result: text, session_id: `t-${seq}`, num_turns: 1, usage: {} });
const askFor = (id, command) => ({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "Bash", input: { command } } });

function channel(actions, { ask } = {}) {
  const cid = `timeout-${++seq}`;
  const F = filesOf(cid);
  fs.mkdirSync(path.dirname(F.steps));
  for (const [k, name] of Object.entries(ENV)) process.env[name] = F[k];
  fs.writeFileSync(F.steps, JSON.stringify([{ do: actions }]));
  const log = [];
  const push = async (t) => void log.push({ t: Date.now(), text: typeof t === "string" ? t : JSON.stringify(t) });
  const msg = (text) => ({
    text, channelId: cid, authorId: "1", attachments: [], reply: push, send: push, typing: () => () => {},
    status: async () => ({ edit: async () => {}, remove: async () => {} }),
    ...(ask && { ask }),
  });
  return {
    log,
    say: (text) => bot.handleMessage(msg(text)),
    posted: () => log.map((x) => x.text).join("\n"),
    pids: () => readJsonl(F.pids).map((p) => p.pid),
  };
}

before(async () => {
  if (skip) return;
  const c = channel([]);
  await c.say(`!잠금해제 ${totpAt(SECRET, base - 1)}`);
  assert.match(c.posted(), /풀었어요/);
});

test("시간 제한: 시간이 지나면 Claude와 그 아래 자식·손자 프로세스까지 끝내고, 시간 초과로 알린다", { skip }, async () => {
  const c = channel([{ spawn: 2 }, { hang: true }]);
  const t0 = Date.now();
  const done = c.say("오래 걸리는 일");
  await until(() => c.pids().length >= 3, 15_000, "가짜 Claude와 자식·손자가 뜸");
  const pids = c.pids();
  await done;
  const took = Date.now() - t0;
  assert.match(c.posted(), new RegExp(`${LIMIT_MS / 1000}초 시간 초과로 중단했어요`));
  assert.ok(took >= LIMIT_MS - 200 && took < LIMIT_MS + 15_000, `시간 제한 뒤 (${took}ms)`);
  await until(() => pids.every((p) => !alive(p)), 15_000, "모두 끝남");
});

test("시간 제한: 승인을 기다리는 동안에는 시간을 재지 않는다 (시간 제한보다 오래 기다린 뒤 허용해도 일을 끝낸다)", { skip }, async () => {
  let allowedAt = 0;
  const ask = async () => {
    await sleep(LIMIT_MS + 2000);
    allowedAt = Date.now();
    return { allow: true };
  };
  const c = channel([{ emit: askFor("r1", "echo 오래 기다림") }, { waitControl: "r1" }, { emit: result("기다린 뒤에 끝냈어요") }], { ask });
  await c.say("일해 주세요");
  assert.ok(allowedAt > 0);
  assert.match(c.posted(), /기다린 뒤에 끝냈어요/);
  assert.doesNotMatch(c.posted(), /시간 초과/);
});

test("시간 제한: 승인이 끝나면 처음부터가 아니라 남은 시간만 다시 잰다", { skip }, async () => {
  let allowedAt = 0;
  const ask = async () => {
    await sleep(LIMIT_MS + 1000);
    allowedAt = Date.now();
    return { allow: true };
  };
  // 5초 일한 뒤 승인을 묻고, 허용을 받으면 끝나지 않고 멈춘다 → 남은 5초가 안 돼 시간 초과 (처음부터 재면 10초)
  const c = channel([{ sleep: 5000 }, { emit: askFor("r1", "echo 남은 시간") }, { waitControl: "r1" }, { hang: true }], { ask });
  await c.say("일해 주세요");
  const at = c.log.find((x) => x.text.includes("시간 초과"))?.t;
  assert.ok(at, c.posted());
  assert.ok(allowedAt > 0 && at > allowedAt, "승인을 기다리는 동안에는 끊지 않는다");
  assert.ok(at - allowedAt < LIMIT_MS - 3000, `남은 시간만 잰다 (허용 뒤 ${at - allowedAt}ms, 처음부터 재면 ${LIMIT_MS}ms)`);
});

test("잠금: !잠금하면 하던 작업도 멈추고, Claude와 그 아래 자식·손자 프로세스까지 끝낸다", { skip }, async () => {
  const c = channel([{ spawn: 2 }, { hang: true }]);
  const done = c.say("오래 걸리는 일");
  await until(() => c.pids().length >= 3, 15_000, "가짜 Claude와 자식·손자가 뜸");
  const pids = c.pids();
  await c.say("!잠금");
  await done;
  assert.match(c.posted(), /잠갔어요\. 하던 작업 1개도 멈췄어요/);
  assert.match(c.posted(), /중단됨/);
  await until(() => pids.every((p) => !alive(p)), 15_000, "모두 끝남");
});
