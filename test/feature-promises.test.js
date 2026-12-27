// 안내 문서(docs)에 적은 약속이 실제로 지켜지는지 확인한다: 검토에 넘기는 내용, 예약의 권한, 실행 한도, 비밀값 가리기, 첨부 정리.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";
import { countAlerts } from "../security.js";

const FAKE = fakeClaudeBin("fake-claude-session.cjs");
const hasGit = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const skip = !FAKE ? "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)" : !hasGit ? "git이 없음" : false;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-promise-"));
const ws = path.join(tmp, "ws");
const state = path.join(tmp, "state");
const stepsFile = path.join(tmp, "steps.json");
const callsFile = path.join(tmp, "calls.jsonl");
const inputFile = path.join(tmp, "input.jsonl");
const goFile = path.join(tmp, "go");
fs.mkdirSync(ws);

Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: FAKE || process.execPath,
  STATE_DIR: state,
  WORKING_DIR: ws,
  FAKE_STEPS: stepsFile,
  FAKE_CALLS: callsFile,
  FAKE_INPUT: inputFile,
  FAKE_GO: goFile,
  REVIEW_MODE: "command",
  REVIEW_ROUNDS: "3",
  ARBITER_MODE: "on",
  ARBITER_WHEN: "no_progress,rebuttal,loop",
  VERIFY_FINAL_FIX: "true",
  PERSONAS: "false",
  PROGRESS: "false",
  APPROVALS: "false",
  SANDBOX: "false",
  DAILY_RUN_LIMIT: "1000",
  COMPACT_AFTER_RUNS: "0",
  COMPACT_AFTER_TOKENS: "150000",
  CONTEXT_WARN_PCT: "70",
  ATTACH_KEEP_HOURS: "24",
  REDACT_SECRETS: "true",
  DENY_RULES: "Read(./private/**)",
  ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
});
process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)

const write = (name, text) => {
  fs.mkdirSync(path.dirname(path.join(ws, name)), { recursive: true });
  fs.writeFileSync(path.join(ws, name), text);
};
if (!skip) {
  const git = (...a) => execFileSync("git", a, { cwd: ws, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  for (const f of ["calc.js", ".env", "sub/.env.local", "private/memo.txt"]) write(f, "처음\n");
  git("add", "-A", "-f");
  git("commit", "-q", "-m", "init");
}
const { testEnv } = await import("../tools/test-env.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = skip ? null : await import("../bot.js");

// 진짜 키가 아니다: 모양만 GitHub 토큰인 글자
const KEY = `ghp_${"A1b2".repeat(9)}`;
const say = (text, more = {}) => ({ out: [{ type: "result", subtype: "success", is_error: false, result: text, session_id: "s", num_turns: 1, usage: {}, ...more }] });
const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

let seq = 0;
async function ask(text, steps, { cid = `promise-${++seq}`, attachments = [], keep = false } = {}) {
  if (!keep) for (const f of [callsFile, inputFile, goFile]) fs.rmSync(f, { force: true });
  fs.writeFileSync(stepsFile, JSON.stringify(steps));
  const posts = [];
  const push = async (t) => void posts.push(String(t));
  await bot.handleMessage({ text, channelId: cid, authorId: "1", attachments, reply: push, send: push, typing: () => () => {} });
  return { posts, all: posts.join("\n"), inputs: lines(inputFile) };
}
const CR = "틀렸어요.\nPROGRESS: NO\nVERDICT: CHANGES_REQUESTED";
const OK = "좋아요.\nVERDICT: APPROVED";

test("검토: 비밀 파일(.env 등)과 DENY_RULES로 막은 파일의 내용은 리뷰어에게 넘기지 않는다", { skip }, async () => {
  for (const f of [".env", "sub/.env.local", "private/memo.txt"]) write(f, "표식-비밀\n");
  const r = await ask("!검토 calc.js 고쳐줘", [{ ...say("고쳤어요"), write: { "calc.js": "표식-코드\n" } }, say(OK)]);
  assert.match(r.inputs[1], /표식-코드/, "보통 파일의 변경은 그대로 넘김");
  assert.doesNotMatch(r.inputs[1], /표식-비밀/);
});

test("검토: 답변만 고치는 요청에서 오너가 판정대로 답변을 다시 쓰면, 파일이 그대로여도 확인을 거쳐 완료로 끝난다", { skip }, async () => {
  const r = await ask("!검토 이 구조를 설명해줘", [say("설명 1"), say(CR), say("설명 2"), say(CR), say("답변을 고쳐라.\nRULING: FIX"), say("설명 3"), say("반영됨.\nCHECK: DONE")]);
  assert.match(r.all, /작업 완료/);
  assert.doesNotMatch(r.all, /파일을 하나도 바꾸지 않았어요/);
  assert.match(r.inputs.at(-1), /설명 3/, "고친 답변을 확인하게 함");
});

test("검토: 문장 속에 인용한 판정 문구는 판정으로 보지 않는다", { skip }, () => {
  assert.equal(bot.verdict("전에는 `VERDICT: APPROVED`라고 썼지만 아직 고칠 것이 있어요."), "UNKNOWN");
  assert.equal(bot.verdict("전에는 VERDICT: APPROVED였어요.\nVERDICT: CHANGES_REQUESTED"), "CHANGES_REQUESTED");
  assert.equal(bot.rulingOf("RULING: ACCEPT라고 하려 했어요"), "UNKNOWN");
  assert.equal(bot.checkOf("답을 `CHECK: DONE`으로 쓰라고 했어요"), "UNKNOWN");
  assert.equal(bot.checkOf("CHECK: DONE_PARTIAL"), "UNKNOWN");
  assert.equal(bot.verdict("VERDICT: APPROVED 또는 CHANGES_REQUESTED"), "UNKNOWN", "고를 것을 늘어놓은 줄");
  assert.equal(bot.checkOf("CHECK: NOT_DONE    (1번만 DONE)"), "NOT_DONE");
  assert.equal(bot.verdict("> VERDICT: APPROVED\n앞선 검토를 옮겨 적은 것이에요."), "UNKNOWN");
  for (const t of ["좋아요\n**VERDICT: APPROVED**", "좋아요\n  VERDICT: APPROVED ", "좋아요\nVERDICT: APPROVED (작은 제안만 있음)", "좋아요\r\nVERDICT: APPROVED\r\n", "좋아요\n`VERDICT: APPROVED`", "좋아요\n**VERDICT:** APPROVED"]) assert.equal(bot.verdict(t), "APPROVED", t);
});

test("검토: 요청이 길어도 첨부한 이미지의 위치는 리뷰어에게 넘긴다", { skip }, async () => {
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const image = { name: "shot.png", size: png.length, contentType: "image/png", download: async () => png };
  const r = await ask(`!검토 ${"긴 설명 ".repeat(500)}`, [say("했어요"), say(OK)], { attachments: [image] });
  assert.match(r.inputs[1], /\.discord-attachments\/.+shot\.png/);
});

test("검토: 대화가 길어졌으면 검토가 끝난 뒤에도 정리하라고 안내한다", { skip }, async () => {
  const big = { usage: { input_tokens: 120_000 } };
  const r = await ask("!검토 calc.js 봐줘", [say("했어요", big), say(OK)]);
  assert.match(r.all, /대화가 길어졌어요/);
});

test("예약: 허용 목록에서 빠진 사람이 만든 예약은 실행하지 않고 알린다", { skip }, async () => {
  fs.rmSync(callsFile, { force: true });
  fs.writeFileSync(stepsFile, JSON.stringify([say("했어요")]));
  const posts = [];
  const send = async (t) => void posts.push(String(t));
  assert.equal(await bot.runScheduled({ id: 7, channel_id: "sched-old", prompt: "정리해줘", created_by: "999" }, send), false);
  assert.equal(lines(callsFile).length, 0);
  assert.match(posts.join("\n"), /#7/);
  assert.equal(await bot.runScheduled({ id: 8, channel_id: "sched-ok", prompt: "정리해줘", created_by: "1" }, send), true);
  assert.equal(lines(callsFile).length, 1);
});

test("하루 실행 한도: 두 채널에서 동시에 시켜도 한도를 넘겨 실행하지 않는다", { skip }, async () => {
  await ask("안녕", [say("네")]);
  const day = Object.keys(bot.usage).at(-1);
  const before = bot.usage[day].runs;
  bot.usage[day].runs = 999; // 한 번 남음
  try {
    for (const f of [callsFile, goFile]) fs.rmSync(f, { force: true });
    const steps = [{ ...say("했어요"), wait: true }, { ...say("했어요"), wait: true }];
    const both = [ask("하나", steps, { keep: true }), ask("둘", steps, { keep: true })];
    setTimeout(() => fs.writeFileSync(goFile, ""), 1000);
    const all = (await Promise.all(both)).map((r) => r.all).join("\n");
    assert.equal(lines(callsFile).length, 1);
    assert.match(all, /오늘 실행 한도/);
  } finally {
    bot.usage[day].runs = before;
  }
});

test("비밀값 가리기: 요청과 예약에 적은 키가 기록 파일(audit.log)에 그대로 남지 않는다", { skip }, async () => {
  await ask(`이 키로 접속해줘 ${KEY}`, [say("네")]);
  await ask(`${"가".repeat(180)} ${KEY}`, [say("네")]); // 기록은 200자에서 자르므로 키가 잘리는 자리
  bot.handleScheduleCmd("promise-log", "1", `09:00 접속 ${KEY}`);
  const log = fs.readFileSync(path.join(state, "audit.log"), "utf8");
  assert.match(log, /이 키로 접속해줘/, "요청은 기록함");
  assert.doesNotMatch(log, /ghp_/);
  bot.handleScheduleCmd("promise-log", "1", `09:00 접속\n${KEY}`); // 줄바꿈 바로 뒤에 적은 키
  assert.doesNotMatch(fs.readFileSync(path.join(state, "audit.log"), "utf8"), /ghp_/);
});

test("비밀값 가리기: 길어서 자른 자리에 걸친 키도 앞부분이 보이지 않는다", { skip }, async () => {
  assert.doesNotMatch(bot.describeTool("Bash", { command: `${"x".repeat(70)} ${KEY}` }), /ghp_/);
  bot.handleScheduleCmd("promise-cut", "1", `09:00 ${"x".repeat(65)} ${KEY}`);
  assert.doesNotMatch(String(bot.handleScheduleCmd("promise-cut", "1", "list")), /ghp_/);
  const posts = [];
  fs.writeFileSync(stepsFile, JSON.stringify([say("네")]));
  await bot.runScheduled({ id: 9, channel_id: "sched-cut", prompt: `${"x".repeat(85)} ${KEY}`, created_by: "1" }, async (t) => void posts.push(String(t)));
  assert.doesNotMatch(posts.join("\n"), /ghp_/);
  const failed = await ask("해줘", [{ stderr: `${KEY} ${"x".repeat(1480)}`, exit: 3 }]); // 오류 출력은 뒤쪽 1500자만 올린다
  assert.match(failed.all, /실행 실패/);
  assert.doesNotMatch(failed.all, /A1b2A1b2/);
});

test("승인 요청: 설명에 든 비밀값도 가리지 않고 넘겨, 비밀값이 든 요청으로 보고 거부하게 한다", { skip }, () => {
  assert.match(bot.approvalText("Bash", { command: "curl example.com", description: `키 ${KEY}` }), /ghp_/);
  assert.ok(bot.approvalText("Bash", { command: "curl example.com", description: `${"x".repeat(180)} ${KEY}` }).includes(KEY), "잘린 채로 보여 주지 않음");
});

test("검토: 읽기 금지 규칙을 git이 알아듣는 꼴로 바꾸고, 가려낼 수 없는 규칙이면 변경 내용을 넘기지 않는다", { skip }, () => {
  const inside = ws.replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
  const ex = (rule) => bot.diffExcludes(rule)?.map((p) => p.replace(/^:\(.*?\)/, ""));
  assert.deepEqual(ex("Edit(./a.txt),Bash(rm *)"), ["."], "읽기 금지가 아닌 규칙은 상관없음");
  assert.ok(ex("Read(./secrets/**)").includes("secrets/**"));
  assert.ok(ex("Read(secrets/a.txt)").includes("**/secrets/a.txt"), "./ 없이 적은 규칙");
  assert.ok(ex("Read(*.key)").includes("**/*.key"), "이름만 적은 규칙은 모든 폴더에");
  assert.ok(ex("Read(.//x/a.txt)").includes("x/a.txt"));
  assert.ok(ex(`Read(/${inside}/x/a.txt)`).includes("x/a.txt"), "작업 폴더 안을 가리키는 전체 경로");
  assert.ok(ex("Read(secrets/**)").includes("**/secrets/**"), "안쪽 폴더의 같은 이름도");
  assert.ok(!ex("Read(./secrets/**)").includes("**/secrets/**"), "./로 시작하면 그 자리만");
  if (process.platform === "win32") assert.equal(bot.diffExcludes(`Read(/${inside.slice(0, 2)}/**/secret.txt)`), null, "작업 폴더가 있는 드라이브 전체");
  assert.deepEqual(ex("Read(~/.ssh/**),Read(../other/**)"), ["."], "작업 폴더 밖을 가리키는 규칙");
  for (const all of ["Read", "Read(*)", "Read(**)", "Read(./**)", "Read(//**)"]) assert.equal(bot.diffExcludes(all), null, all);
});

test("첨부: 보관 시간이 지난 이미지는 새 첨부가 없어도 정리하면 지워진다", { skip }, () => {
  write(".discord-attachments/c1/old.png", "x");
  write(".discord-attachments/c1/new.png", "x");
  const old = new Date(Date.now() - 25 * 3600_000);
  fs.utimesSync(path.join(ws, ".discord-attachments/c1/old.png"), old, old);
  bot.cleanupAttachments();
  assert.deepEqual(fs.readdirSync(path.join(ws, ".discord-attachments/c1")), ["new.png"]);
});

test("보안 점검: 허용되지 않은 사람이 쓴 슬래시 명령도 센다", () => {
  const now = "2026-01-01T00:00:00.000Z";
  assert.equal(countAlerts([`${now} [WARNING] 거부: user=9 channel=1`, `${now} [WARNING] 거부(슬래시): user=9 channel=1`], 0).stranger, 2);
});
