// 봇의 기본 실행 방식(스트림: 진행 표시와 채팅 승인이 쓰는 길)을 가짜 Claude로 처음부터 끝까지 돌려 본다 (OPX 0-2b).
// 가짜 Claude(tools/fake-claude-session.cjs)는 단계의 "do" 대본대로 줄을 내고, 승인 응답을 기다리고, 자식·손자를 띄운다.
// 봇 코드는 바꾸지 않는다. 이 시험은 "지금 이렇게 동작한다"를 고정해 두어, 뒤의 작업이 이 길을 망가뜨리면 바로 알게 한다.
// 시간 제한과 !잠금은 설정이 달라야 해서 test/stream-timeout.test.js에 있다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";

const FAKE = fakeClaudeBin("fake-claude-session.cjs");
const skip = FAKE ? false : "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)";
const IS_WIN = process.platform === "win32";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-stream-"));
// 작업 폴더 이름에 한글·공백·괄호를 넣는다 (모든 시험이 이 폴더에서 돈다)
const ws = path.join(tmp, "작업 폴더 (한글)");
// 가짜 Claude가 읽고 적는 파일은 채널마다 따로 둔다 (봇은 Claude를 띄울 때의 환경변수를 넘기므로, channel()에서 바꾼다).
// 앞 시험이 실패해 그 가짜가 아직 돌고 있어도, 다음 시험의 기록에 섞이지 않게 하려는 것이다.
const filesOf = (cid) => {
  const d = path.join(tmp, "fake", cid);
  return { steps: path.join(d, "steps.json"), calls: path.join(d, "calls.jsonl"), lines: path.join(d, "lines.jsonl"), args: path.join(d, "args.jsonl"), pids: path.join(d, "pids.jsonl") };
};
const ENV = { steps: "FAKE_STEPS", calls: "FAKE_CALLS", lines: "FAKE_LINES", args: "FAKE_ARGS", pids: "FAKE_PIDS" };
fs.mkdirSync(ws);
fs.mkdirSync(path.join(tmp, "fake"));

Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: FAKE || process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: ws,
  REVIEW_MODE: "command",
  PERSONAS: "false",
  PROGRESS: "true",
  PROGRESS_REPORT_SEC: "0",
  PROGRESS_AFTER_MS: "0", // 진행 카드 시험은 첫 도구에서 바로 뜨는 카드를 단정하므로 지연을 0으로 (운영 기본값은 30초)
  APPROVALS: "true",
  APPROVAL_TIMEOUT_SEC: "10",
  TIMEOUT_SEC: "120",
  SANDBOX: "false",
  DAILY_RUN_LIMIT: "1000",
  ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
});
process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)
delete process.env.FAKE_CHILD_DEPTH; // 가짜 Claude가 자식 역할로 시작하지 않게
const { testEnv } = await import("../tools/testenv.mjs");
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

let seq = 0;
const result = (text, more = {}) => ({ type: "result", subtype: "success", is_error: false, result: text, session_id: `s-${seq}`, num_turns: 1, usage: {}, ...more });
const toolUse = (id, file) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Read", input: { file_path: file } }] } });
const words = (text, more = {}) => ({ type: "assistant", message: { content: [{ type: "text", text }] }, ...more });
const askFor = (id, command, subtype = "can_use_tool") => ({ type: "control_request", request_id: id, request: { subtype, tool_name: "Bash", input: { command } } });

/** 새 채널을 하나 만들고, 이 채널에서 가짜 Claude가 할 일(do 대본)을 정한다. more: 같은 채널에서 다음 요청 때 할 일들 */
function channel(actions, { status = true, ask, more = [] } = {}) {
  const cid = `stream-${++seq}`;
  const F = filesOf(cid);
  fs.mkdirSync(path.dirname(F.steps));
  for (const [k, name] of Object.entries(ENV)) process.env[name] = F[k];
  fs.writeFileSync(F.steps, JSON.stringify([actions, ...more].map((a) => ({ do: a }))));
  const log = []; // 봇이 채널에 한 일: { t, kind, text }
  const cards = []; // 진행 카드: { t, views, edits: [{ t, view }], removed }
  const textOf = (x) => (typeof x === "string" ? x : JSON.stringify(x));
  const msg = (text) => ({
    text,
    channelId: cid,
    authorId: "1",
    attachments: [],
    reply: async (t) => void log.push({ t: Date.now(), kind: "reply", text: textOf(t) }),
    send: async (t) => void log.push({ t: Date.now(), kind: "send", text: textOf(t) }),
    typing: () => () => {},
    ...(status && {
      status: async (view) => {
        const card = { t: Date.now(), view, edits: [], removed: 0 };
        cards.push(card);
        log.push({ t: Date.now(), kind: "card", text: "" });
        return { edit: async (v) => void card.edits.push({ t: Date.now(), view: v }), remove: async () => void (card.removed = Date.now()) };
      },
    }),
    ...(ask && { ask }),
  });
  return {
    cid,
    log,
    cards,
    say: (text) => bot.handleMessage(msg(text)),
    posted: () => log.map((x) => x.text).join("\n"),
    responses: () => readJsonl(F.lines).filter((l) => l.type === "control_response").map((l) => l.response),
    args: () => readJsonl(F.args),
    pids: () => readJsonl(F.pids).map((p) => p.pid),
  };
}

/** 대본을 돌리고 답이 올라올 때까지 기다린다 */
async function run(actions, opts) {
  const c = channel(actions, opts);
  await c.say("일해 주세요");
  return c;
}

// ── 스트림으로 띄우는 조건 ─────────────────────────────

test("스트림: 승인을 물어볼 수 있으면 진행 표시가 없어도 스트림으로 띄우고, 승인 요청을 표준 출력으로 받게 한다", { skip }, async () => {
  const c = await run([{ emit: result("네, 끝났어요") }], { status: false, ask: async () => ({ allow: true }) });
  const [{ argv }] = c.args();
  assert.deepEqual(argv.slice(argv.indexOf("--input-format"), argv.indexOf("--input-format") + 5), ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]);
  assert.deepEqual(argv.slice(argv.indexOf("--permission-prompts"), argv.indexOf("--permission-prompts") + 4), ["--permission-prompts", "host", "--permission-prompt-tool", "stdio"]);
  assert.match(c.posted(), /네, 끝났어요/);
});

test("스트림: 진행 표시만 있어도 스트림으로 띄우고, 물어볼 수 없으니 승인 요청은 묻지 않고 거부한다", { skip }, async () => {
  const c = await run([{ emit: askFor("r1", "echo hi") }, { waitControl: "r1" }, { emit: result("못 했어요") }]);
  const [{ argv }] = c.args();
  assert.ok(argv.includes("stream-json"), argv.join(" "));
  assert.deepEqual(argv.slice(argv.indexOf("--permission-prompts"), argv.indexOf("--permission-prompts") + 2), ["--permission-prompts", "none"]);
  const [r] = c.responses();
  assert.equal(r.subtype, "success");
  assert.equal(r.request_id, "r1");
  assert.equal(r.response.behavior, "deny");
  assert.match(r.response.message, /승인을 받을 수 없어 거부/);
  assert.match(c.posted(), /못 했어요/);
});

// ── 채팅 승인 ─────────────────────────────────────

test("승인: 허용하면 받은 입력 그대로 허용한다고 답하고, 일을 이어 간다", { skip }, async () => {
  const asked = [];
  const ask = async (req) => (asked.push(req), { allow: true, by: "1" });
  const c = await run([{ emit: askFor("r1", "echo 허용") }, { waitControl: "r1" }, { emit: result("허용받아 끝냈어요") }], { ask });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].tool, "Bash");
  assert.match(asked[0].text, /echo 허용/);
  const [r] = c.responses();
  assert.deepEqual(r, { subtype: "success", request_id: "r1", response: { behavior: "allow", updatedInput: { command: "echo 허용" } } });
  assert.match(c.posted(), /허용받아 끝냈어요/);
});

test("승인: 거부하면 거부한다고 답하고, Claude에게 우회하지 말라고 전한다", { skip }, async () => {
  const c = await run([{ emit: askFor("r1", "echo 거부") }, { waitControl: "r1" }, { emit: result("거부당했어요") }], { ask: async () => ({ allow: false }) });
  const [r] = c.responses();
  assert.equal(r.response.behavior, "deny");
  assert.ok(r.response.message.length > 0);
  assert.match(c.posted(), /거부당했어요/);
});

test("승인: 시간 안에 답하지 않으면 묻던 것을 거두고 거부한다 (승인 대기 10초)", { skip }, async () => {
  let signal;
  const t0 = Date.now();
  const c = await run([{ emit: askFor("r1", "echo 대기") }, { waitControl: "r1" }, { emit: result("시간이 지났어요") }], {
    ask: (req) => ((signal = req.signal), new Promise(() => {})),
  });
  const [r] = c.responses();
  assert.equal(r.response.behavior, "deny");
  assert.match(r.response.message, /시간 안에 응답하지 않아/);
  assert.equal(signal.aborted, true, "묻던 화면을 거둘 수 있게 알린다");
  assert.equal(signal.reason, "timeout");
  assert.ok(Date.now() - t0 >= 9500, `10초를 기다림 (${Date.now() - t0}ms)`);
  assert.match(c.posted(), /시간이 지났어요/);
});

test("승인: Claude Code가 요청을 거둬들이면 묻던 것을 거두고, 그 요청에는 거부로 답한다", { skip }, async () => {
  let signal;
  const ask = (req) => ((signal = req.signal), new Promise(() => {}));
  const c = await run(
    [{ emit: askFor("r1", "echo 철회") }, { sleep: 300 }, { emit: { type: "control_cancel_request", request_id: "r1" } }, { waitControl: "r1" }, { emit: result("철회했어요") }],
    { ask },
  );
  assert.equal(signal.aborted, true);
  assert.equal(signal.reason, "cancelled");
  const [r] = c.responses();
  assert.equal(r.request_id, "r1");
  assert.equal(r.response.behavior, "deny");
  assert.match(c.posted(), /철회했어요/);
});

test("승인: 두 요청 가운데 하나만 거둬들이면 그것만 닫고, 다른 하나는 사용자의 답대로 한다", { skip }, async () => {
  const asks = {};
  const ask = (req) =>
    new Promise((ok) => {
      const id = req.text.includes("echo 하나") ? "r1" : "r2";
      asks[id] = { signal: req.signal, ok };
    });
  const c = channel(
    [
      { emit: askFor("r1", "echo 하나") },
      { emit: askFor("r2", "echo 둘") },
      { sleep: 300 },
      { emit: { type: "control_cancel_request", request_id: "r2" } },
      { waitControl: "r2" },
      { waitControl: "r1" },
      { emit: result("하나만 했어요") },
    ],
    { ask },
  );
  const done = c.say("일해 주세요");
  await until(() => asks.r2?.signal.aborted, 10_000, "거둬들인 요청의 화면을 닫음");
  assert.equal(asks.r1.signal.aborted, false, "다른 요청은 그대로 묻고 있음");
  asks.r1.ok({ allow: true });
  await done;
  const byId = Object.fromEntries(c.responses().map((r) => [r.request_id, r.response.behavior]));
  assert.deepEqual(byId, { r1: "allow", r2: "deny" });
  assert.match(c.posted(), /하나만 했어요/);
});

test("승인: 모르는 종류의 요청에는 오류로 답하고, 사용자에게 묻지 않는다", { skip }, async () => {
  let asked = 0;
  const c = await run([{ emit: askFor("r1", "echo ?", "mystery") }, { waitControl: "r1" }, { emit: result("계속했어요") }], { ask: async () => (asked++, { allow: true }) });
  assert.equal(asked, 0);
  const [r] = c.responses();
  assert.deepEqual(r, { subtype: "error", request_id: "r1", error: "지원하지 않는 요청" });
  assert.match(c.posted(), /계속했어요/);
});

test("승인: 묻는 동안 !중단하면 묻던 것을 거두고, Claude와 그 아래 프로세스를 끝낸다", { skip }, async () => {
  let signal;
  const c = channel([{ spawn: 2 }, { emit: askFor("r1", "echo 중단") }, { hang: true }], { ask: (req) => ((signal = req.signal), new Promise(() => {})) });
  const done = c.say("일해 주세요");
  await until(() => signal && c.pids().length >= 3, 15_000, "승인 요청과 자식·손자");
  const pids = c.pids();
  await c.say("!중단");
  await done;
  assert.equal(signal.aborted, true);
  await until(() => pids.every((p) => !alive(p)), 15_000, "가짜 Claude와 자식·손자가 모두 끝남");
  assert.match(c.posted(), /작업을 중단했어요/);
  assert.match(c.posted(), /중단됨/);
});

// ── 진행 카드와 첫 마디 ─────────────────────────────────

test("진행 카드: 첫 도구에서 생기고, 3초 간격으로만 고쳐지고, 답을 올리기 전에 지워진다. 첫 마디는 그 전에 올라간다", { skip }, async () => {
  const actions = [{ emit: words("먼저 파일 여섯 개를 읽어 보겠습니다") }, { sleep: 300 }];
  for (const f of ["a", "b", "c", "d", "e"]) actions.push({ emit: toolUse(`t-${f}`, `${f}.txt`) }, { sleep: 150 });
  // 마지막 단계(f)는 두 번째로 고친 뒤 3초가 지나야 카드에 반영되므로, 그때까지 기다렸다가 결과를 낸다
  actions.push({ sleep: 3500 }, { emit: toolUse("t-f", "f.txt") }, { sleep: 2800 }, { emit: result("여섯 개 다 읽었어요") });
  const c = await run(actions);
  assert.equal(c.cards.length, 1, "카드는 하나만 만든다");
  const [card] = c.cards;
  const intro = c.log.findIndex((x) => x.kind === "send" && x.text.includes("먼저 파일 여섯 개를 읽어 보겠습니다"));
  const made = c.log.findIndex((x) => x.kind === "card");
  assert.ok(intro >= 0 && intro < made, "첫 마디가 카드보다 먼저");
  assert.match(c.log[intro].text, /^🧭 /);
  assert.ok(card.edits.length >= 1 && card.edits.length <= 2, `여섯 단계인데 고친 횟수는 적다 (${card.edits.length})`);
  let prev = card.t;
  for (const e of card.edits) {
    assert.ok(e.t - prev >= 2900, `3초 간격 (${e.t - prev}ms)`);
    prev = e.t;
  }
  const last = JSON.stringify(card.edits.at(-1).view);
  assert.match(last, /f\.txt/, "마지막 모습에 마지막 단계가 있다");
  const answer = c.log.find((x) => x.text.includes("여섯 개 다 읽었어요"));
  assert.ok(card.removed > 0 && card.removed <= answer.t, "답을 올리기 전에 카드를 지운다");
});

test("첫 마디: 하위 작업(에이전트)이 한 말은 첫 마디로 올리지 않는다", { skip }, async () => {
  const c = await run([
    { emit: words("하위 작업이 한 말", { parent_tool_use_id: "agent-1" }) },
    { emit: toolUse("t1", "a.txt") },
    { emit: result("끝났어요") },
  ]);
  assert.doesNotMatch(c.posted(), /하위 작업이 한 말/);
  assert.match(c.posted(), /끝났어요/);
});

// ── 끝나는 모양 ──────────────────────────────────────

test("끝: 결과 줄 없이 정상으로 끝나면, 결과를 내지 않았다고 알린다", { skip }, async () => {
  const c = await run([{ emit: toolUse("t1", "a.txt") }, { exit: 0 }]);
  assert.match(c.posted(), /Claude Code가 결과를 내지 않고 끝났어요/);
});

test("끝: 결과 줄 없이 오류로 끝나면, 끝난 값과 오류 출력을 보여 준다", { skip }, async () => {
  const c = await run([{ stderr: "가짜 고장이 났어요\n" }, { exit: 3 }]);
  assert.match(c.posted(), /실행 실패 \(code 3\)/);
  assert.match(c.posted(), /가짜 고장이 났어요/);
});

test("끝: 결과를 낸 뒤에 오류 값으로 끝나도, 낸 결과를 그대로 올린다", { skip }, async () => {
  const c = await run([{ emit: result("결과는 냈어요") }, { exit: 1 }]);
  assert.match(c.posted(), /결과는 냈어요/);
  assert.doesNotMatch(c.posted(), /실행 실패/);
});

test("끝: 결과를 내고도 끝나지 않으면, 10초 뒤에 정리하고 결과를 올린다", { skip }, async () => {
  const t0 = Date.now();
  const c = await run([{ emit: result("결과를 내고 멈춤") }, { hang: true }]);
  const took = Date.now() - t0;
  assert.match(c.posted(), /결과를 내고 멈춤/);
  assert.ok(took >= 9000 && took < 30_000, `10초 뒤에 정리 (${took}ms)`);
  const [pid] = c.pids();
  await until(() => !alive(pid), 10_000, "가짜 Claude가 끝남");
});

// ── 줄 처리 ──────────────────────────────────────

test("줄 처리: 한글 글자가 바이트 조각 경계에서 잘려 와도 온전히 읽는다", { skip }, async () => {
  const line = Buffer.from(JSON.stringify(result("조각난 한글 답변입니다")) + "\n", "utf8");
  const at = line.indexOf(Buffer.from("한", "utf8")) + 1; // '한'의 첫 바이트 바로 뒤
  const at2 = line.indexOf(Buffer.from("답", "utf8")) + 2;
  const hex = (b) => ({ hex: b.toString("hex") });
  const c = await run([{ chunks: [hex(line.subarray(0, at)), hex(line.subarray(at, at2)), hex(line.subarray(at2))] }]);
  assert.match(c.posted(), /조각난 한글 답변입니다/);
  assert.doesNotMatch(c.posted(), /�/);
});

test("줄 처리: 줄 끝이 CRLF여도, 마지막 줄에 줄바꿈이 없어도 읽는다", { skip }, async () => {
  const c = await run([{ raw: JSON.stringify(toolUse("t1", "crlf.txt")) + "\r\n" }, { sleep: 300 }, { raw: JSON.stringify(result("CRLF도 읽었어요")) }]);
  assert.match(c.posted(), /CRLF도 읽었어요/);
  assert.equal(c.cards.length, 1, "CRLF 줄의 도구도 진행 카드에 들어간다");
  assert.match(JSON.stringify(c.cards[0].view), /crlf\.txt/);
});

test("줄 처리: JSON이 아닌 줄과 모르는 종류의 줄은 건너뛰고, 실행은 그대로 끝낸다", { skip }, async () => {
  const c = await run([
    { raw: "이건 JSON이 아니에요\n" },
    { raw: "{ 깨진 줄\n" },
    { emit: { type: "mystery_event", value: 1 } },
    { emit: { type: "system", subtype: "unknown_subtype" } },
    { emit: result("이상한 줄을 지나 끝났어요") },
  ]);
  assert.match(c.posted(), /이상한 줄을 지나 끝났어요/);
  assert.doesNotMatch(c.posted(), /봇 내부 오류|실행 실패/);
});

test("줄 처리: 5MB짜리 한 줄이 와도 읽어서 처리하고 결과를 올린다", { skip }, async () => {
  const c = await run([{ big: 5_000_000 }, { emit: result("큰 줄 다음의 결과") }]);
  assert.match(c.posted(), /큰 줄 다음의 결과/);
  assert.equal(c.cards.length, 1, "큰 줄에 든 도구 사용을 읽어 진행 카드를 만든다");
  assert.match(JSON.stringify(c.cards[0].view), /읽기: 가가가/);
});

test("통로 분리: 오류 출력에 쓴 글은 이벤트로 읽지 않는다 (결과·승인 요청 모양이어도)", { skip }, async () => {
  let asked = 0;
  const fakeResult = JSON.stringify(result("오류 통로의 가짜 답")) + "\n";
  const fakeAsk = JSON.stringify(askFor("err-1", "echo 오류 통로")) + "\n";
  const c = await run([{ stderr: fakeResult + fakeAsk }, { sleep: 200 }, { emit: result("표준 출력의 진짜 답") }], { ask: async () => (asked++, { allow: true }) });
  assert.match(c.posted(), /표준 출력의 진짜 답/);
  assert.doesNotMatch(c.posted(), /오류 통로의 가짜 답/);
  assert.equal(asked, 0, "오류 출력의 승인 요청은 묻지 않는다");
  assert.deepEqual(c.responses(), []);
});

// ── 멈추기 ───────────────────────────────────────

/** 자식·손자를 띄우고 멈춰 있는 가짜를 돌리다가 stop()으로 멈춘다. 모두 끝날 때까지 걸린 시간을 돌려준다. */
async function stopWhileBusy(stop, { ignoreTerm = false } = {}) {
  const c = channel([...(ignoreTerm ? [{ ignoreTerm: true }] : []), { spawn: 2 }, { emit: toolUse("t1", "a.txt") }, { hang: true }]);
  const done = c.say("오래 걸리는 일");
  await until(() => c.pids().length >= 3, 15_000, "가짜 Claude와 자식·손자가 뜸");
  const pids = c.pids();
  assert.ok(pids.every(alive));
  const t0 = Date.now();
  await stop(c);
  await done;
  await until(() => pids.every((p) => !alive(p)), 15_000, "가짜 Claude와 자식·손자가 모두 끝남");
  return { c, took: Date.now() - t0 };
}

test("멈추기: !중단하면 Claude와 그 아래 자식·손자 프로세스까지 끝난다", { skip }, async () => {
  const { c } = await stopWhileBusy((c) => c.say("!중단"));
  assert.match(c.posted(), /작업을 중단했어요/);
  assert.match(c.posted(), /중단됨/);
});

test("멈추기: [중단] 버튼(cancelRun)으로도 Claude와 그 아래 자식·손자 프로세스까지 끝난다", { skip }, async () => {
  const { c } = await stopWhileBusy((c) => bot.cancelRun(c.cid));
  assert.match(c.posted(), /중단됨/);
});

test("멈추기: 정상 종료 요청을 무시하는 Claude도 끝낸다 (리눅스는 5초 기다린 뒤 강제로, 윈도우는 처음부터 강제로)", { skip }, async () => {
  const { took } = await stopWhileBusy((c) => c.say("!중단"), { ignoreTerm: true });
  if (!IS_WIN) assert.ok(took >= 4500, `5초 기다린 뒤 강제 종료 (${took}ms)`);
});

test("멈추기: 봇을 끌 때는 3초만 기다리고 강제로 끝낸다 (정상 종료 요청을 무시해도)", { skip }, async () => {
  const { took } = await stopWhileBusy(() => bot.stopAllRuns(), { ignoreTerm: true });
  if (!IS_WIN) assert.ok(took >= 2500 && took < 4800, `3초 뒤 강제 종료 (${took}ms)`);
});

// ── 작업 폴더와 대본 자료 ──────────────────────────────

test("작업 폴더: 이름에 한글·공백·괄호가 있어도 그 폴더에서 실행하고 답을 올린다", { skip }, async () => {
  const c = await run([{ emit: result("폴더 이름이 길어도 괜찮아요") }]);
  const [{ cwd }] = c.args();
  const norm = (p) => (IS_WIN ? path.resolve(p).toLowerCase() : fs.realpathSync(p));
  assert.equal(norm(cwd), norm(ws));
  assert.match(c.posted(), /폴더 이름이 길어도 괜찮아요/);
});

test("대본 자료: test/fixtures/stream/scenarios의 사용량 경우를 모두 봇이 끝까지 처리한다", { skip }, async () => {
  const dir = new URL("./fixtures/stream/scenarios/", import.meta.url);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  assert.ok(files.length >= 7, files.join(", "));
  for (const f of files) {
    const { runs } = JSON.parse(fs.readFileSync(new URL(f, dir), "utf8"));
    const play = runs.map((r) => r.events.map((e) => ({ emit: e })));
    const c = channel(play[0], { more: play.slice(1) });
    for (const [i, r] of runs.entries()) {
      const from = c.log.length;
      await c.say("일해 주세요");
      const posted = c.log.slice(from).map((x) => x.text).join("\n");
      if (r.expect === "no-result") assert.match(posted, /결과를 내지 않고 끝났어요/, `${f} #${i + 1}`);
      else assert.ok(posted.includes(r.expect), `${f} #${i + 1}: ${posted}`);
      assert.doesNotMatch(posted, /봇 내부 오류/, f);
    }
    if (runs.length > 1) assert.equal(c.args().at(-1).argv.includes("--resume"), true, `${f}: 다음 요청은 대화를 이어 간다`);
  }
});

// 09 대본은 일부러 호출별 값을 2개 넣었다. 마지막 원소: 20 + 200 + 0 = 220 (첫 원소면 170, 합계 ÷ 턴 수면 195).
test("대본 자료: 호출별 사용량(iterations)이 여럿이면 마지막 호출의 입력량을 지금 대화 크기로 저장한다", { skip }, async () => {
  const { runs } = JSON.parse(fs.readFileSync(new URL("./fixtures/stream/scenarios/09-iterations.json", import.meta.url), "utf8"));
  const c = channel(runs[0].events.map((e) => ({ emit: e })));
  await c.say("일해 주세요");
  assert.ok(c.posted().includes(runs[0].expect), c.posted());
  assert.equal(bot.sessions[c.cid]?.last_ctx, 220);
});
