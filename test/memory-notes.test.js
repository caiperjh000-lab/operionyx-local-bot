// 오래 남는 기억(Claude Code의 메모리 파일)을 디스코드에서 보고 고치고 지우는 명령, 저장되면 알리는 것, 검토 역할에게는 보여주지 않는 것을 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";

const FAKE = fakeClaudeBin("fake-claude-session.cjs");
const skip = FAKE ? false : "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bot-notes-")));
const ws = path.join(tmp, "ws");
const mem = path.join(tmp, "claude", "projects", ws.replace(/[^A-Za-z0-9]/g, "-"), "memory");
const [stepsFile, callsFile, envFile, goFile] = ["steps.json", "calls.jsonl", "env.jsonl", "go"].map((f) => path.join(tmp, f));
fs.mkdirSync(ws);
fs.mkdirSync(mem, { recursive: true });
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token-for-notes",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: FAKE || process.execPath,
  CLAUDE_CONFIG_DIR: path.join(tmp, "claude"),
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: ws,
  FAKE_STEPS: stepsFile,
  FAKE_CALLS: callsFile,
  FAKE_ENV: envFile,
  FAKE_GO: goFile,
  REVIEW_MODE: "command",
  ARBITER_MODE: "on",
  PERSONAS: "false",
  PROGRESS: "true",
  APPROVALS: "false",
  SANDBOX: "false",
  REDACT_SECRETS: "true",
  SHOW_USAGE: "false",
  DAILY_RUN_LIMIT: "0",
  COMPACT_AFTER_RUNS: "0",
  COMPACT_AFTER_TOKENS: "0",
  ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
  AGENT_BACKEND: "claude", // .env의 local 백엔드가 테스트에 새면 가짜 Claude 대신 실제 모델 서버로 간다 → 시험은 Claude 경로만 본다
  GUEST_CHAT: "false", // .env의 GUEST_CHAT=on은 local 백엔드와만 쓸 수 있어 시작 검증에 걸린다 → 시험은 꺼 둔다 (CI 기본값과 같게)
  LOCAL_MEMORY_DIR: mem, // .env의 LOCAL_MEMORY_DIR(예: G:\ai\memory)이 새면 진짜 기억 폴더를 읽거나 지운다 → 시험 폴더만 쓴다
});
process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)
delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY;
const bot = await import("../bot.js");

const file = (name) => path.join(mem, name);
const read = (name) => fs.readFileSync(file(name), "utf8");
const note = (name, text) => `---\nname: ${name}\ndescription: ${text}\nmetadata:\n  type: feedback\n  modified: 2026-12-21T04:02:42.917Z\n---\n\n${text}\n`;
function setNotes(files, index = Object.keys(files).map((f) => `- [${f}](${f}) — 옛 설명`).join("\n") + "\n") {
  fs.rmSync(mem, { recursive: true, force: true });
  fs.mkdirSync(mem, { recursive: true });
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(file(f), note(f.replace(/\.md$/, ""), t));
  fs.writeFileSync(file("MEMORY.md"), index);
}
const say = (text) => ({ out: [{ type: "result", subtype: "success", is_error: false, result: text, session_id: "s", num_turns: 1, usage: {} }] });

let seq = 0;
async function ask(text, { steps = [], cid = `notes-${++seq}`, stream = false } = {}) {
  for (const f of [callsFile, envFile, goFile]) fs.rmSync(f, { force: true });
  fs.writeFileSync(stepsFile, JSON.stringify(steps));
  const posts = [];
  const push = async (t) => void posts.push(String(t));
  await bot.handleMessage({ text, channelId: cid, authorId: "1", attachments: [], reply: push, send: push, typing: () => () => {}, ...(stream && { status: async () => ({ edit: async () => {}, remove: async () => {} }) }) });
  return posts.join("\n");
}

test("기억 명령: 저장된 기억을 번호와 함께 보여주고, 없으면 시키는 법을 알려준다", async () => {
  setNotes({ "a.md": "답변은 짧게", "b.md": "파일 이름은 영어로" });
  const out = await ask("!기억");
  assert.match(out, /1[\s\S]*답변은 짧게[\s\S]*2[\s\S]*파일 이름은 영어로/);
  setNotes({}, "");
  assert.match(await ask("!기억 목록"), /계속 기억해줘/);
});

test("기억 명령: 고치면 기억 파일과 목차가 함께 바뀌고, 나머지 기억은 그대로다", async () => {
  setNotes({ "a.md": "답변은 짧게", "b.md": "파일 이름은 영어로" });
  const cid = "edit";
  await ask("!기억", { cid });
  assert.match(await ask("!기억 수정 1 답변은 자세하게\n이유도 함께", { cid }), /고쳤어요/);
  assert.match(read("a.md"), /^---\nname: a\n/);
  assert.match(read("a.md"), /\n---\n\n답변은 자세하게\n이유도 함께\n$/);
  assert.doesNotMatch(read("a.md") + read("MEMORY.md"), /답변은 짧게|2026-12-21T04:02:42/);
  assert.match(read("MEMORY.md"), /^- \[[^\]]+\]\(a\.md\) — 답변은 자세하게 이유도 함께\n- \[b\.md\]\(b\.md\) — 옛 설명\n$/);
  assert.equal(read("b.md"), note("b", "파일 이름은 영어로"));
});

test("기억 명령: 지우면 기억 파일과 목차에서 함께 없어지고, 지운 내용을 다시 보여준다", async () => {
  setNotes({ "a.md": "답변은 짧게", "b.md": "파일 이름은 영어로" });
  const cid = "del";
  await ask("!기억", { cid });
  const out = await ask("!기억 삭제 1", { cid });
  assert.match(out, /지웠어요[\s\S]*답변은 짧게/);
  assert.ok(!fs.existsSync(file("a.md")));
  assert.equal(read("MEMORY.md"), "- [b.md](b.md) — 옛 설명\n");
});

test("기억 명령: 목록을 본 뒤에 기억이 달라졌으면, 엉뚱한 것을 지우지 않고 목록을 다시 보여준다", async () => {
  setNotes({ "a.md": "답변은 짧게", "b.md": "파일 이름은 영어로" });
  assert.match(await ask("!기억 삭제 1", { cid: "stale" }), /번호를 확인[\s\S]*답변은 짧게/); // 목록을 본 적이 없음
  setNotes({ "b.md": "파일 이름은 영어로", "a.md": "답변은 짧게" });
  assert.match(await ask("!기억 삭제 1", { cid: "stale" }), /번호를 확인/);
  assert.ok(fs.existsSync(file("a.md")) && fs.existsSync(file("b.md")));
  assert.match(await ask("!기억 삭제 7", { cid: "stale" }), /번호가 없어요/);
});

test("기억 명령: 파일 없이 목차에만 적힌 기억도 보이고, 지울 수 있다", async () => {
  setNotes({ "a.md": "답변은 짧게" }, "# 기억\n\n- [a](a.md) — 짧게\n- 회의는 화요일\n");
  const cid = "line";
  assert.match(await ask("!기억", { cid }), /회의는 화요일/);
  await ask("!기억 삭제 2", { cid });
  assert.equal(read("MEMORY.md"), "# 기억\n\n- [a](a.md) — 짧게\n");
});

test("기억 명령: 목차가 기억 폴더 밖의 파일이나 바로가기를 가리켜도 그 파일은 읽거나 지우지 않는다", async () => {
  const outside = path.join(tmp, "outside.md");
  fs.writeFileSync(outside, "바깥 파일의 비밀 내용");
  setNotes({}, "- [x](../../../../outside.md) — 바깥\n- [y](link.md) — 바로가기\n");
  try {
    fs.symlinkSync(outside, file("link.md"));
  } catch {
    // 윈도우에서는 바로가기를 만들 권한이 없을 수 있다
  }
  const cid = "outside";
  assert.doesNotMatch(await ask("!기억", { cid }), /비밀 내용/);
  await ask("!기억 삭제 1", { cid });
  assert.equal(fs.readFileSync(outside, "utf8"), "바깥 파일의 비밀 내용");
});

test("기억 명령: 슬래시 명령을 고르면 같은 뜻의 느낌표 명령으로 바뀐다", () => {
  const opt = (o) => (k) => o[k] ?? null;
  assert.ok(bot.slashCommands().some((c) => c.name === "기억"));
  assert.equal(bot.slashToText("기억", opt({}), "목록"), "!memory");
  assert.equal(bot.slashToText("기억", opt({ 번호: 2 }), "보기"), "!memory show 2");
  assert.equal(bot.slashToText("기억", opt({ 번호: 2, 내용: "짧게" }), "수정"), "!memory edit 2 짧게");
  assert.equal(bot.slashToText("기억", opt({ 번호: 2 }), "삭제"), "!memory del 2");
});

test("기억 명령: Claude가 일하는 중에는 기억을 고치거나 지우지 않는다", { skip }, async () => {
  setNotes({ "a.md": "답변은 짧게" });
  await ask("!기억", { cid: "busy" });
  const work = ask("일해줘", { steps: [{ ...say("끝"), wait: true }], cid: "worker" });
  while (!fs.existsSync(callsFile)) await new Promise((r) => setTimeout(r, 20));
  const posts = [];
  await bot.handleMessage({ text: "!기억 삭제 1", channelId: "busy", authorId: "1", attachments: [], reply: async (t) => posts.push(String(t)), send: async () => {}, typing: () => () => {} });
  fs.writeFileSync(goFile, "");
  await work;
  assert.match(posts.join(), /끝난 뒤/);
  assert.ok(fs.existsSync(file("a.md")));
});

test("기억 알림: 일하면서 기억을 더하거나 고치거나 지우면 답변 아래에 한 번만 알린다", { skip }, async () => {
  setNotes({ "a.md": "답변은 짧게" });
  await ask("안녕", { steps: [say("네")] }); // 지금 상태를 알게 한다
  const index = "- [a](a.md) — 짧게\n- [b](b.md) — 영어\n";
  const added = await ask("앞으로 파일 이름은 영어로 해줘", { steps: [{ ...say("네"), write: { [file("b.md")]: note("b", "파일 이름은 영어로"), [file("MEMORY.md")]: index } }] });
  assert.match(added, /🧠 기억했어요: 파일 이름은 영어로/);
  assert.doesNotMatch(added, /답변은 짧게/);
  assert.doesNotMatch(await ask("고마워", { steps: [say("네")] }), /🧠/);
  assert.match(await ask("바꿔줘", { steps: [{ ...say("네"), write: { [file("b.md")]: note("b", "파일 이름은 한글로") } }] }), /🧠 기억을 고쳤어요: 파일 이름은 한글로/);
  await ask("!기억", { cid: "me" });
  await ask("!기억 삭제 2", { cid: "me" });
  assert.doesNotMatch(await ask("고마워", { steps: [say("네")] }), /🧠/); // 내가 지운 것은 다시 알리지 않는다
});

test("기억 알림: 비밀값처럼 보이는 것이 저장되면 가려서 보여주고, 지우라고 경고한다", { skip }, async () => {
  setNotes({});
  await ask("안녕", { steps: [say("네")] });
  const key = "ghp_" + "a1B2".repeat(9);
  const out = await ask("기억해줘", { steps: [{ ...say("네"), write: { [file("k.md")]: note("k", `깃허브 토큰은 ${key}`) } }] });
  assert.match(out, /비밀값[\s\S]*지워/);
  assert.ok(!out.includes(key));
  assert.ok(!(await ask("!기억")).includes(key));
});

test("기억 분리: 리뷰어와 중재자에게는 기억을 끄고, 오너에게는 켜 둔다", { skip }, async () => {
  setNotes({ "a.md": "답변은 짧게" });
  const CR = "틀렸어요.\nPROGRESS: NO\nVERDICT: CHANGES_REQUESTED";
  await ask("!검토 설명해줘", { steps: [say("설명 1"), say(CR), say("설명 2"), say(CR), say("RULING: ACCEPT")] });
  const off = fs.readFileSync(envFile, "utf8").trim().split("\n").map((l) => JSON.parse(l).CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? null);
  assert.deepEqual(off, [null, "1", null, "1", "1"]);
});

test("기억 알림: 이유와 적용 방법이 길게 붙은 기억은 핵심만 알리고, 보기 명령으로는 전부 보여준다", { skip }, async () => {
  setNotes({});
  await ask("안녕", { steps: [say("네")] });
  const long = "보고서는 결론부터 쓴다.\n\n**Why:** 사용자가 직접 요청했다.";
  const out = await ask("기억해줘", { steps: [{ ...say("네"), write: { [file("r.md")]: `---\nname: r\n---\n\n${long}\n` } }], cid: "gist" });
  assert.match(out, /🧠 기억했어요: 보고서는 결론부터 쓴다\./);
  assert.doesNotMatch(out + (await ask("!기억", { cid: "gist" })), /Why/);
  assert.match(await ask("!기억 보기 1", { cid: "gist" }), /사용자가 직접 요청했다/);
});

test("기억 명령: 하나를 지운 뒤 예전 번호로 또 지우라고 하면, 다른 기억을 지우지 않고 목록을 다시 보여준다", async () => {
  setNotes({ "a.md": "가", "b.md": "나", "c.md": "다" });
  const cid = "twice";
  await ask("!기억", { cid });
  await ask("!기억 삭제 1", { cid });
  assert.match(await ask("!기억 삭제 2", { cid }), /번호를 확인/);
  assert.ok(fs.existsSync(file("b.md")) && fs.existsSync(file("c.md")));
});

test("기억 명령: 목차나 파일을 잠깐 읽거나 지울 수 없으면, 아무것도 잃지 않고 실패했다고 알린다", async (t) => {
  setNotes({ "a.md": "답변은 짧게" }, "- [a](a.md) — 짧게\n- 회의는 화요일\n");
  const [index, cid] = [read("MEMORY.md"), "locked"];
  const busy = () => Object.assign(new Error("busy"), { code: "EBUSY" });
  await ask("!기억", { cid });
  const real = fs.readFileSync;
  const m1 = t.mock.method(fs, "readFileSync", (f, ...a) => {
    if (String(f).endsWith("MEMORY.md")) throw busy();
    return real(f, ...a);
  });
  for (const c of ["!기억 삭제 1", "!기억 수정 1 길게", "!기억"]) assert.match(await ask(c, { cid }), /못했어요/);
  m1.mock.restore();
  assert.equal(read("MEMORY.md"), index);
  assert.equal(read("a.md"), note("a", "답변은 짧게"));
  await ask("!기억", { cid });
  const m2 = t.mock.method(fs, "unlinkSync", () => {
    throw busy();
  });
  assert.match(await ask("!기억 삭제 1", { cid }), /못했어요/);
  m2.mock.restore();
  assert.equal(read("MEMORY.md"), index);
  assert.match(await ask("!기억", { cid }), /답변은 짧게/);
});

test("기억 명령: 목차에만 적힌 기억을 길게 고쳐도 뒷부분이 잘리지 않는다", async () => {
  setNotes({}, "- 회의는 화요일\n");
  const long = "`npm test` " + "가".repeat(400) + " 끝";
  await ask("!기억", { cid: "long" });
  await ask(`!기억 수정 1 ${long}`, { cid: "long" });
  assert.equal(read("MEMORY.md"), `- ${long}\n`);
});

test("기억 명령: 임시 파일 자리에 바깥 파일과 이어진 파일이 있어도 바깥 파일을 덮어쓰지 않는다", async () => {
  const outside = path.join(tmp, "keep.md");
  fs.writeFileSync(outside, "바깥");
  setNotes({ "a.md": "답변은 짧게" });
  fs.linkSync(outside, file("a.md.tmp"));
  await ask("!기억", { cid: "tmp" });
  await ask("!기억 수정 1 답변은 길게", { cid: "tmp" });
  assert.match(read("a.md"), /답변은 길게/);
  assert.equal(fs.readFileSync(outside, "utf8"), "바깥");
});

test("기억 명령: 고칠 내용에 비밀값처럼 보이는 것이 있으면 저장하지 않는다", async () => {
  setNotes({ "a.md": "답변은 짧게" });
  await ask("!기억", { cid: "sec" });
  assert.match(await ask(`!기억 수정 1 토큰은 ghp_${"a1B2".repeat(9)}`, { cid: "sec" }), /비밀값[\s\S]*저장하지 않았어요/);
  assert.match(read("a.md"), /답변은 짧게/);
});

test("기억 알림: 기억을 저장한 뒤 작업이 실패해도 그 자리에서 알린다", { skip }, async () => {
  setNotes({});
  await ask("안녕", { steps: [say("네")] });
  const out = await ask("기억해줘", { steps: [{ write: { [file("f.md")]: note("f", "실패 전에 저장") }, stderr: "x", exit: 1 }] });
  assert.match(out, /실행 실패[\s\S]*🧠 기억했어요: 실패 전에 저장/);
});

test("기억 알림: 다른 채널도 일하고 있으면 누가 저장했는지 알 수 없으니 내용은 적지 않는다", { skip }, async () => {
  setNotes({});
  await ask("안녕", { steps: [say("네")] });
  const steps = [{ ...say("끝"), wait: true }, { ...say("네"), write: { [file("o.md")]: note("o", "함께 일할 때") } }];
  const other = ask("오래 걸리는 일", { steps, cid: "long-work" });
  while (!fs.existsSync(callsFile)) await new Promise((r) => setTimeout(r, 20));
  const posts = [];
  const push = async (t) => void posts.push(String(t));
  await bot.handleMessage({ text: "짧은 일", channelId: "short-work", authorId: "1", attachments: [], reply: push, send: push, typing: () => () => {} });
  fs.writeFileSync(goFile, "");
  await other;
  assert.match(posts.join("\n"), /🧠 기억이 바뀌었어요[\s\S]*다른 채널/);
  assert.doesNotMatch(posts.join("\n"), /함께 일할 때/);
});

test("기억 규칙: 예약 작업에는 사용자가 보고 있지 않으니 기억에 저장하지 말라고 함께 전한다", { skip }, async () => {
  process.env.FAKE_INPUT = path.join(tmp, "input.jsonl");
  await ask("보통 일", { steps: [say("네"), say("네")] });
  await bot.execute("sched", "예약한 일", async () => {}, { scheduled: true });
  const [normal, scheduled] = fs.readFileSync(process.env.FAKE_INPUT, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  delete process.env.FAKE_INPUT;
  assert.doesNotMatch(normal, /예약 작업/);
  assert.match(scheduled, /예약 작업[\s\S]*저장하지 마라[\s\S]*예약한 일/);
});

test("기억 명령: 하나를 고친 뒤에도 목록을 다시 보게 하고, 고친 글 속의 링크 때문에 기억이 목록에서 사라지지 않는다", async () => {
  setNotes({ "b.md": "나", "c.md": "다" }, "- 가\n- [b](b.md) — 나\n- [c](c.md) — 다\n");
  const cid = "link";
  await ask("!기억", { cid });
  await ask("!기억 수정 1 가나다 [참고](b.md)", { cid });
  assert.match(await ask("!기억 삭제 2", { cid }), /번호를 확인[\s\S]*3개[\s\S]*가나다|3개[\s\S]*번호를 확인[\s\S]*가나다/);
  assert.ok(fs.existsSync(file("b.md")) && fs.existsSync(file("c.md")));
});

test("기억 명령: 봇 자신의 토큰은 모양과 상관없이 기억에 저장하지 않는다", async () => {
  setNotes({}, "- 회의는 화요일\n");
  await ask("!기억", { cid: "own" });
  assert.match(await ask(`!기억 수정 1 토큰은 ${process.env.DISCORD_BOT_TOKEN}`, { cid: "own" }), /저장하지 않았어요/);
  assert.equal(read("MEMORY.md"), "- 회의는 화요일\n");
});

test("기억 요청: '기억해줘: X'는 모델을 거치지 않고 봇이 바로 저장한다", async () => {
  setNotes({});
  const out = await ask("기억해줘: 보고서는 결론부터 써줘");
  assert.match(out, /🧠 기억했어요[\s\S]*보고서는 결론부터 써줘/);
  assert.ok(!fs.existsSync(callsFile), "모델을 부르지 않는다");
  const files = fs.readdirSync(mem).filter((f) => f.endsWith(".md") && f !== "MEMORY.md");
  assert.equal(files.length, 1);
  assert.match(read(files[0]), /^---\nname: mem-/);
  assert.match(read(files[0]), /\n---\n\n보고서는 결론부터 써줘\n$/);
  assert.match(read("MEMORY.md"), /- \[[^\]]+\]\(mem-[^)]+\.md\) — 보고서는 결론부터 써줘\n/);
  // !기억 목록에 나오고 지울 수 있다 (만든 상태를 깔끔히 정리한다)
  assert.match(await ask("!기억", { cid: "cap" }), /보고서는 결론부터 써줘/);
  assert.match(await ask("!기억 삭제 1", { cid: "cap" }), /지웠어요/);
  assert.equal(fs.readdirSync(mem).filter((f) => f.endsWith(".md") && f !== "MEMORY.md").length, 0);
});

test("기억 요청: 여러 표현 — '앞으로 계속 기억해줘', 'remember', '기억해 줘'", async () => {
  setNotes({});
  assert.match(await ask("앞으로 계속 기억해줘: 파일 이름은 영어로"), /기억했어요/);
  assert.match(await ask("remember: 답은 미터법으로"), /기억했어요/);
  assert.match(await ask("기억해 줘: 커밋 메시지는 한글로"), /기억했어요/);
  const files = fs.readdirSync(mem).filter((f) => f.endsWith(".md") && f !== "MEMORY.md");
  assert.equal(files.length, 3);
  const list = await ask("!기억", { cid: "cap2" });
  assert.match(list, /파일 이름은 영어로[\s\S]*미터법[\s\S]*한글로/);
});

test("기억 요청: 비밀값처럼 보이는 내용은 저장하지 않는다", async () => {
  setNotes({});
  const key = "ghp_" + "a1B2".repeat(9);
  const out = await ask(`기억해줘: 깃허브 토큰은 ${key}`);
  assert.match(out, /비밀값[\s\S]*저장하지 않았어요/);
  assert.ok(!out.includes(key));
  assert.equal(fs.readdirSync(mem).filter((f) => f.endsWith(".md") && f !== "MEMORY.md").length, 0);
});

test("기억 요청: 같은 기억은 두 번 저장하지 않는다", async () => {
  setNotes({});
  await ask("기억해줘: 회의는 화요일 오후 3시");
  const again = await ask("기억해줘: 회의는 화요일 오후 3시");
  assert.match(again, /이미 기억하고 있는 내용이에요/);
  assert.equal(fs.readdirSync(mem).filter((f) => f.endsWith(".md") && f !== "MEMORY.md").length, 1);
});

test("기억 요청: 일하는 중에는 저장하지 않고 끝난 뒤에 보내라고 한다", async () => {
  setNotes({});
  await ask("!기억", { cid: "cap-busy" });
  const work = ask("일해줘", { steps: [{ ...say("끝"), wait: true }], cid: "cap-worker" });
  while (!fs.existsSync(callsFile)) await new Promise((r) => setTimeout(r, 20));
  const posts = [];
  await bot.handleMessage({ text: "기억해줘: 간결하게", channelId: "cap-busy", authorId: "1", attachments: [], reply: async (t) => posts.push(String(t)), send: async () => {}, typing: () => () => {} });
  fs.writeFileSync(goFile, "");
  await work;
  assert.match(posts.join(), /다시 보내 주세요/);
  assert.equal(fs.readdirSync(mem).filter((f) => f.endsWith(".md") && f !== "MEMORY.md").length, 0);
});

test("기억 요청: 저장한 뒤에는 다음 답변에서 🧠 알림을 반복하지 않는다", async () => {
  setNotes({});
  await ask("안녕", { steps: [say("네")] }); // 지금 상태를 알게 한다 (비어 있음)
  await ask("기억해줘: 보고는 짧게");
  assert.doesNotMatch(await ask("고마워", { steps: [say("네")] }), /🧠/);
});

test("기억 알림: 검토를 붙인 작업을 도중에 멈추면, 바뀐 기억이 있다는 것을 다음 답변에서 알리되 내용은 적지 않는다", { skip }, async () => {
  setNotes({ "a.md": "먼저 있던 것" });
  await ask("안녕", { steps: [say("네")] });
  const work = ask("!검토 일해줘", { steps: [{ ...say("끝"), wait: true }], cid: "stop" });
  while (!fs.existsSync(callsFile)) await new Promise((r) => setTimeout(r, 20));
  fs.writeFileSync(file("s.md"), note("s", "멈추기 전에 저장"));
  await bot.handleMessage({ text: "!중단", channelId: "stop", authorId: "1", attachments: [], reply: async () => {}, send: async () => {}, typing: () => () => {} });
  await work;
  // 그 사이에 다른 기억을 직접 지워도 알림이 사라지지 않는다
  await ask("!기억", { cid: "between" });
  await ask("!기억 삭제 1", { cid: "between" });
  const next = await ask("안녕", { steps: [say("네")] });
  assert.match(next, /🧠 기억이 바뀌었어요/);
  assert.doesNotMatch(next, /멈추기 전에 저장/); // 어느 채널의 내용인지 알 수 없다
  assert.match(await ask("!기억"), /멈추기 전에 저장/);
});

test("기억 목록: 목차에 없어서 봇이 떠올리지 못할 수 있는 기억을 표시하고, 고치면 목차에 들어가 표시가 사라진다", async () => {
  setNotes({ "a.md": "답변은 짧게", "b.md": "파일 이름은 영어로" }, "- [a](a.md) — 짧게\n");
  const cid = "orphan";
  const out = await ask("!기억", { cid });
  assert.match(out, /\*\*1\.\*\* 답변은 짧게[^⚠]*\n\*\*2\.\*\* 파일 이름은 영어로.*⚠️ 목차에 없음/);
  await ask("!기억 수정 2 파일 이름은 한글로", { cid });
  assert.doesNotMatch(await ask("!기억", { cid }), /목차에 없음/);
});

test("읽은 기억: 일하면서 연 기억을 답변 아래에 알리고, 열지 못했거나 이번에 고친 것과 목차는 알리지 않는다", { skip }, async () => {
  setNotes({ "a.md": "연결 오류는 토큰부터 확인\n\n**Why:** 이유", "b.md": "열지 못한 것", "c.md": "고칠 것" });
  await ask("안녕", { steps: [say("네")] });
  const use = (id, name) => ({ type: "tool_use", id, name: "Read", input: { file_path: file(name) } });
  const done = (id, bad) => ({ type: "tool_result", tool_use_id: id, content: "x", ...(bad && { is_error: true }) });
  const events = [
    { type: "assistant", message: { content: [use("1", "a.md"), use("2", "b.md"), use("3", "c.md"), use("4", "MEMORY.md"), use("5", "a.md"), { ...use("6", "a.md"), input: { file_path: path.join(ws, "a.md") } }] } },
    { type: "user", message: { content: [done("1"), done("2", true), done("3"), done("4"), done("5"), done("6")] } },
  ];
  // 고칠 것은 읽은 뒤에 바뀐다: 가짜 Claude는 답을 내기 전에 파일을 쓰므로, 여기서는 읽기 기록만 있고 내용이 달라진 상태가 된다
  const out = await ask("또 먹통이야", { steps: [{ out: [...events, ...say("네").out], write: { [file("c.md")]: note("c", "고친 것") } }], stream: true });
  assert.match(out, /🧠 읽은 기억: 연결 오류는 토큰부터 확인\n/);
  assert.equal(out.split("읽은 기억").length, 2);
  assert.doesNotMatch(out, /Why|열지 못한 것|읽은 기억: 고친 것/);
  assert.doesNotMatch(await ask("고마워", { steps: [say("네")], stream: true }), /읽은 기억/);
});

test("읽은 기억: 읽은 뒤에 다른 채널이 그 기억을 고쳤으면, 읽지 않은 새 내용을 읽었다고 알리지 않는다", { skip }, async () => {
  setNotes({ "a.md": "처음 내용" });
  await ask("안녕", { steps: [say("네")] });
  const early = [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "Read", input: { file_path: file("a.md") } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", content: "x" }] } },
  ];
  const steps = [{ ...say("끝"), early, wait: true }, { ...say("네"), write: { [file("a.md")]: note("a", "다른 채널이 고친 내용") } }];
  const first = ask("오래 걸리는 일", { steps, cid: "reader", stream: true });
  while (!fs.existsSync(callsFile)) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 300)); // 봇이 읽기 기록을 받을 시간
  await bot.handleMessage({ text: "고쳐줘", channelId: "writer", authorId: "1", attachments: [], reply: async () => {}, send: async () => {}, typing: () => () => {} });
  fs.writeFileSync(goFile, "");
  assert.doesNotMatch(await first, /다른 채널이 고친 내용/);
});

test("기억 위치: Claude Code가 알려 준 폴더가 짐작한 곳과 다르면 알려 준 곳을 쓴다", { skip }, async () => {
  setNotes({ "a.md": "짐작한 곳의 기억" });
  const real = path.join(tmp, "real-memory");
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, "c.md"), note("c", "진짜 기억"));
  const init = { type: "system", subtype: "init", memory_paths: { auto: real + path.sep } };
  const out = await ask("안녕", { steps: [{ out: [init, ...say("네").out] }], stream: true });
  assert.doesNotMatch(out, /🧠/); // 원래 있던 기억을 새 기억으로 알리지 않는다
  const list = await ask("!기억");
  assert.match(list, /진짜 기억/);
  assert.doesNotMatch(list, /짐작한 곳/);
});
