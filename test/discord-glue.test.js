// 디스코드와 맞닿은 부분(start 안쪽)을 가짜 discord.js로 끝까지 돌린다. 진짜 디스코드에 접속하지 않고, Claude 사용량도 들지 않는다.
// 봇을 임시 폴더에 복사하고, 그 폴더의 discord.js 자리에 tools/fake-discord.mjs를 둔다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";

const FAKE = fakeClaudeBin("fake-claude-session.cjs");
const skip = FAKE ? false : "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)";
const TIMEOUT_SEC = 6;

const repo = path.resolve(import.meta.dirname, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-glue-"));
const botDir = path.join(tmp, "bot");
const lib = path.join(botDir, "node_modules", "discord.js");
const stepsFile = path.join(tmp, "steps.json");
const callsFile = path.join(tmp, "calls.jsonl");
const goFile = path.join(tmp, "go");
const logFile = path.join(tmp, "state", "audit.log");
const discord = (globalThis.fakeDiscord = { channels: {}, presence: [] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 20_000) {
  for (const end = Date.now() + ms; !fn(); await sleep(20)) assert.ok(Date.now() < end, `기다렸지만 되지 않음: ${what}`);
}

let bot = null;
if (!skip) {
  fs.mkdirSync(lib, { recursive: true });
  fs.mkdirSync(path.join(tmp, "ws"));
  for (const f of ["bot.js", "ml.js", "security.js", "autoguard.js", "remote.js", "local-agent.js", "autonomy.js", "backup-report.js", "web-tools.js", "server-admin.js", "learning.js", "web-learning.js", "weather.js", "transit.js", "updates.js", "ui.js", "version.js", "github-watch.js", "gitlab-watch.js", "store.js"]) fs.copyFileSync(path.join(repo, f), path.join(botDir, f));
  // 봇이 백업 도구를 나중에만 불러("./tools/...") 없으면 "자동 백업을 실행하지 못했어요"로 경고한다
  fs.mkdirSync(path.join(botDir, "tools"), { recursive: true });
  for (const f of ["tools/backup-core.mjs", "tools/backup-tar.mjs", "tools/backup-remote.mjs"]) fs.copyFileSync(path.join(repo, f), path.join(botDir, f));
  fs.writeFileSync(path.join(botDir, "package.json"), '{ "type": "module" }\n');
  fs.writeFileSync(path.join(lib, "package.json"), '{ "name": "discord.js", "type": "module", "exports": "./index.js" }\n');
  fs.copyFileSync(path.join(repo, "tools", "fake-discord.mjs"), path.join(lib, "index.js"));
  Object.assign(process.env, {
    DISCORD_BOT_TOKEN: "test-token",
    ALLOWED_USER_IDS: "1",
    IGNORED_CHANNEL_IDS: "ignored",
    CLAUDE_BIN: FAKE,
    CLAUDE_CONFIG_DIR: path.join(tmp, "claude"),
    STATE_DIR: path.join(tmp, "state"),
    WORKING_DIR: path.join(tmp, "ws"),
    FAKE_STEPS: stepsFile,
    FAKE_CALLS: callsFile,
    FAKE_GO: goFile,
    REVIEW_MODE: "command",
    PERSONAS: "false",
    PROGRESS: "true",
    PROGRESS_REPORT_SEC: "0",
    PROGRESS_AFTER_MS: "0", // 진행 카드 시험은 첫 도구에서 바로 뜨는 카드를 단정하므로 지연을 0으로 (운영 기본값은 30초)
    APPROVALS: "false",
    SANDBOX: "false",
    REMOTE: "false",
    SHOW_USAGE: "false",
    DAILY_RUN_LIMIT: "0",
    COMPACT_AFTER_RUNS: "0",
    COMPACT_AFTER_TOKENS: "0",
    TIMEOUT_SEC: String(TIMEOUT_SEC),
    ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
  });
  process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)
  globalThis.fetch = async () => ({ ok: true }); // 인터넷이 되는지 보는 것 하나뿐
  const { testEnv } = await import("../tools/testenv.mjs");
  testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
  process.argv[1] = path.join(botDir, "bot.js"); // 직접 켠 것처럼 (그래야 디스코드에 접속하는 부분이 돈다)
  bot = await import(pathToFileURL(process.argv[1]).href);
  await until("로그인", () => discord.presence.length > 0);
}
// 봇이 타이머를 남겨 두므로, 시험이 끝나면 스스로 끝나게 한다
test.after(() => setTimeout(() => process.exit(), 200));

// 가짜 메시지에도 고유한 id를 단다: 진짜 디스코드 메시지는 항상 id가 있고,
// 봇의 전달 중복 방지 작업 ID(msg:<채널>:<메시지 id>:<순번>)가 메시지끼리 겹치지 않게 한다
let fakeMsgId = 0;

/** 채널 하나. log에는 일어난 일이 차례로 남는다: { t, k: "입력" | "글" | "고침" | "지움", text } */
function channel(id, { typing } = {}) {
  const log = [];
  const add = (k, p) => void log.push({ t: Date.now(), k, text: p ? `${p.content || ""}${p.embeds?.[0]?.title || ""}` : "" });
  const post = async (p) => {
    add("글", p);
    return { edit: async (q) => add("고침", q), delete: async () => add("지움") };
  };
  const ch = {
    id, type: 0, guild: {}, log, send: post,
    permissionsFor: () => ({ has: () => true }),
    sendTyping: async () => {
      add("입력");
      await typing?.();
    },
  };
  ch.say = (content) =>
    void discord.client.emit("messageCreate", {
      id: String(++fakeMsgId),
      author: { id: "1", bot: false }, webhookId: null, channel: ch, channelId: id, content,
      mentions: { users: { has: () => true } }, attachments: new Map(), reply: post, inGuild: () => true, delete: async () => {},
    });
  discord.channels[id] = ch;
  return ch;
}
const steps = (list) => {
  for (const f of [callsFile, goFile]) fs.rmSync(f, { force: true });
  fs.writeFileSync(stepsFile, JSON.stringify(list));
};
const calls = () => (fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
const auditLog = () => fs.readFileSync(logFile, "utf8");
const finished = (ch) => () => auditLog().includes(`완료: channel=${ch.id}`);

const init = { type: "system", subtype: "init", session_id: "first" };
const working = { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.txt" } }] } };
const result = (text, more = {}) => ({ type: "result", subtype: "success", is_error: false, result: text, session_id: "first", num_turns: 1, usage: {}, ...more });

test("'입력하고 있어요': 일을 받으면 바로 켜고, 봇이 글을 올려 지워지면 곧바로 다시 켜고, 끝나면 더 켜지 않는다", { skip }, async () => {
  const ch = channel("typing");
  steps([{ early: [init, working], wait: true, out: [result("끝났습니다")] }]);
  ch.say("일해줘");
  await until("상태 카드", () => ch.log.some((e) => e.k === "글"));
  assert.equal(ch.log[0].k, "입력", "글을 올리기 전부터 켜져 있음");
  await sleep(1200);
  const card = ch.log.findIndex((e) => e.k === "글");
  const again = ch.log.slice(card).find((e) => e.k === "입력");
  assert.ok(again && again.t - ch.log[card].t < 1000, "글을 올린 뒤 1초 안에 다시 켬");
  fs.writeFileSync(goFile, "");
  await until("완료", finished(ch));
  const n = ch.log.length;
  await sleep(1000);
  assert.deepEqual(ch.log.slice(n).filter((e) => e.k === "입력"), [], "답을 올린 뒤에는 켜지 않음");
  assert.match(ch.log.findLast((e) => e.k === "글").text, /끝났습니다/);
});

test("'입력하고 있어요': 일하는 동안 봇 이름 아래에도 보이고, 끝나면 원래 글로 돌아온다", { skip }, async () => {
  const idle = /메시지를 보내면 일을 시작해요/;
  await until("쉬는 중", () => idle.test(discord.presence.at(-1).text));
  const ch = channel("presence");
  steps([{ early: [init], wait: true, out: [result("끝")] }]);
  ch.say("일해줘");
  await until("이름 아래 표시", () => /입력하고 있어요/.test(discord.presence.at(-1).text));
  fs.writeFileSync(goFile, "");
  await until("완료", finished(ch));
  await until("원래 글", () => idle.test(discord.presence.at(-1).text));
  // 연결이 끊겼다가 새로 접속하면 디스코드가 이 글을 잊는다
  const n = discord.presence.length;
  discord.client.emit("shardReady", 0);
  await until("다시 올림", () => discord.presence.length > n);
  assert.match(discord.presence.at(-1).text, idle);
  // 디스코드는 이 글을 20초에 다섯 번까지만 바꾸게 한다
  const at = discord.presence.map((p) => p.t);
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] > 3900, `바꾼 간격 ${at[i] - at[i - 1]}ms`);
});

test("'입력하고 있어요': 켜지 못하면 까닭을 한 번만 기록하고, 일은 그대로 한다", { skip }, async () => {
  const ch = channel("no-typing", { typing: () => Promise.reject(new Error("Missing Permissions")) });
  steps([{ early: [init, working], out: [result("그래도 했습니다")] }]);
  ch.say("일해줘");
  await until("완료", finished(ch));
  assert.match(ch.log.findLast((e) => e.k === "글").text, /그래도 했습니다/);
  assert.equal(auditLog().match(/입력하고 있어요.*channel=no-typing.*Missing Permissions/g)?.length, 1);
});

test("새 대화의 첫 작업을 중단해도, 다음 요청은 그 대화를 이어서 한다", { skip }, async () => {
  const ch = channel("stopped");
  steps([{ early: [init, working], wait: true, out: [result("x")] }, { out: [init, result("이어서 했습니다")] }]);
  ch.say("큰 일을 해줘");
  await until("상태 카드", () => ch.log.some((e) => e.k === "글"));
  ch.say("!중단");
  await until("중단", finished(ch));
  ch.say("계속해줘");
  await until("이어서 함", () => ch.log.some((e) => /이어서 했습니다/.test(e.text)));
  assert.deepEqual(calls(), [null, "first"]);
});

test("새 대화의 첫 작업이 시간 초과로 끊겨도, 다음 요청은 그 대화를 이어서 한다", { skip }, async () => {
  const ch = channel("timeout");
  steps([{ early: [init, working], wait: true, out: [result("x")] }, { out: [init, result("이어서 했습니다")] }]);
  ch.say("큰 일을 해줘");
  await until("시간 초과", () => ch.log.some((e) => new RegExp(`${TIMEOUT_SEC}초 시간 초과`).test(e.text)));
  ch.say("계속해줘");
  await until("이어서 함", () => ch.log.some((e) => /이어서 했습니다/.test(e.text)));
  assert.deepEqual(calls(), [null, "first"]);
});

test("중단한 작업 도중에 !초기화를 했으면, 그 대화를 이어 가지 않는다", { skip }, async () => {
  const ch = channel("stopped-reset");
  steps([{ early: [init, working], wait: true, out: [result("x")] }, { out: [init, result("새로 했습니다")] }]);
  ch.say("큰 일을 해줘");
  await until("상태 카드", () => ch.log.some((e) => e.k === "글"));
  ch.say("!초기화");
  ch.say("!중단");
  await until("중단", finished(ch));
  ch.say("다른 일 해줘");
  await until("새로 함", () => ch.log.some((e) => /새로 했습니다/.test(e.text)));
  assert.deepEqual(calls(), [null, null]);
});

test("실행이 오류로 끝나면 '(결과 없음)' 대신 까닭을 알려준다", { skip }, async () => {
  const failed = (more) => result(undefined, { subtype: "error_during_execution", is_error: true, ...more });
  const cases = [
    ["reason-errors", { out: [init, failed({ errors: ["API Error: 529 Overloaded"] })], stderr: "딴 글", exit: 1 }, /529 Overloaded/],
    ["reason-stderr", { out: [init, failed()], stderr: "연결이 끊겼습니다 ECONNRESET", exit: 1 }, /ECONNRESET/],
  ];
  for (const [id, step, want] of cases) {
    const ch = channel(id);
    steps([step]);
    ch.say("해줘");
    await until("완료", finished(ch));
    const text = ch.log.findLast((e) => e.k === "글").text;
    assert.match(text, want);
    assert.doesNotMatch(text, /결과 없음/);
  }
});

test("무시 채널: 메시지나 명령을 보내도 봇이 입력 표시·응답·모델 호출을 하지 않는다", { skip }, async () => {
  const ch = channel("ignored");
  steps([{ out: [init, result("나오면 안 됨")] }]);
  const logBefore = fs.existsSync(logFile) ? auditLog().length : 0;
  ch.say("일해줘");
  ch.say("!초기화");
  await sleep(400);
  assert.equal(ch.log.length, 0, "입력 표시도 응답도 없음");
  assert.equal(calls().length, 0, "모델을 부르지 않음");
  assert.equal(fs.existsSync(logFile) ? auditLog().length : 0, logBefore, "요청 처리 기록도 남지 않음");
});
