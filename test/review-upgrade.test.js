// 검토 업그레이드 시험: 로컬 역할별 모델, JSON 스키마 판정·형식 재시도, review.json 이력·비용 기록.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const hasGit = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const gitSkip = hasGit ? false : "git이 없음";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "op-review-upgrade-"));
const ws = path.join(tmp, "ws");
const state = path.join(tmp, "state");
const mem = path.join(tmp, "mem");
fs.mkdirSync(ws);
fs.mkdirSync(state);
fs.mkdirSync(mem);
if (hasGit) {
  const git = (...a) => execFileSync("git", a, { cwd: ws, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  fs.writeFileSync(path.join(ws, "calc.js"), "export const add = (a, b) => a - b;\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
}

const requests = [];
let replyIndex = 0;
const replies = [];
const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  let body = {};
  try {
    body = JSON.parse(raw || "{}");
  } catch {
    body = {};
  }
  if (req.method === "POST" && /\/chat\/completions$/.test(req.url || "")) {
    requests.push(body);
    const content = replies[replyIndex++];
    if (typeof content !== "string") {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "예상보다 많은 모델 호출" } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: `chatcmpl-test-${replyIndex}`,
        object: "chat.completion",
        created: 1,
        model: body.model || "qwen4",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end("{}");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  AGENT_BACKEND: "local",
  LOCAL_BASE_URL: `http://127.0.0.1:${port}/v1`,
  LOCAL_MODEL: "owner-model",
  LOCAL_REVIEW_MODEL: "review-model",
  LOCAL_ARBITER_MODEL: "arbiter-model",
  LOCAL_CONTEXT_WINDOW: "8192",
  LOCAL_MEMORY_DIR: mem,
  WORKING_DIR: ws,
  STATE_DIR: state,
  REVIEW_MODE: "command",
  REVIEW_STRUCTURED: "true",
  REVIEW_TOOLS: "Read,Glob,Grep",
  REVIEW_MAX_TURNS: "3",
  REVIEW_ROUNDS: "3",
  ARBITER_MODE: "on",
  ARBITER_WHEN: "no_progress,rebuttal,loop",
  ARBITER_TOOLS: "Read,Glob,Grep",
  ARBITER_MAX_TURNS: "3",
  VERIFY_FINAL_FIX: "true",
  FINAL_FIX_ROUNDS: "3",
  PERSONAS: "false",
  PROGRESS: "false",
  PROGRESS_REPORT_SEC: "0",
  APPROVALS: "false",
  SANDBOX: "false",
  DAILY_RUN_LIMIT: "0",
  GUEST_CHAT: "false",
  AUTO_WEB_LEARN: "false",
  BACKUP_INTERVAL_HOURS: "0",
  ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
  REMOTE: "false",
});
process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)

const { testEnv } = await import("../tools/test-env.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = await import("../bot.js");

test.after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

test("검토 업그레이드: 역할별 로컬 모델·구조화 JSON 재시도·검토 이력 기록", { skip: gitSkip, timeout: 120_000 }, async () => {
  requests.length = 0;
  replyIndex = 0;
  replies.length = 0;
  replies.push(
    "오너 작업 결과", // owner
    "그냥 좋아요", // reviewer 1차: JSON 형식이 아님 → 재요청
    JSON.stringify({
      verdict: "CHANGES_REQUESTED",
      summary: "고쳐야 해요",
      issues: [{ severity: "blocking", file: "calc.js", message: "뺄셈을 덧셈으로 고쳐 주세요" }],
    }), // reviewer 1차 재요청
    "고쳤어요", // owner 수정
    JSON.stringify({ verdict: "CHANGES_REQUESTED", progress: "NO", summary: "진전이 없어요" }), // reviewer 재검토
    JSON.stringify({ ruling: "ACCEPT", summary: "오너의 설명이 타당해요" }), // arbiter
  );
  const posts = [];
  await bot.execute("review-upgrade", "!검토 계산 함수를 고쳐 줘", async (t, who) => {
    posts.push({ who, t: String(t) });
  });

  assert.deepEqual(
    requests.map((r) => r.model),
    ["owner-model", "review-model", "review-model", "owner-model", "review-model", "arbiter-model"],
    "오너·리뷰어·중재자 요청이 각자 설정한 로컬 모델로 간다",
  );
  // 요청 본문은 OpenAI 형식이라 messages는 요청 객체 바로 아래에 있다
  const promptText = (i) => (requests[i].messages || []).filter((m) => m.role === "user").at(-1)?.content || "";
  assert.doesNotMatch(promptText(1), /형식 오류/);
  assert.match(promptText(2), /형식 오류/, "형식이 틀리면 같은 역할을 한 번 더 불러 재요청한다");
  assert.match(promptText(1), /JSON/);
  assert.match(promptText(5), /"ruling"/);

  const all = posts.map((p) => p.t).join("\n");
  assert.match(all, /고쳐야 해요/);
  assert.match(all, /\[차단\] \[calc\.js\] 뺄셈을 덧셈으로 고쳐 주세요/);
  assert.match(all, /오너의 설명이 타당해요/);
  assert.match(all, /중재자가 오너의 작업을 그대로 확정했어요/);
  assert.doesNotMatch(all, /VERDICT:|RULING:|PROGRESS:|CHECK:/, "사람에게는 프로토콜 줄을 보여 주지 않는다");
  assert.doesNotMatch(all, /"verdict"|"ruling"/, "사람에게는 JSON 원문을 보여 주지 않는다");

  const historyFile = path.join(state, "review.json");
  assert.ok(fs.existsSync(historyFile), "검토 이력 파일 생성");
  const history = JSON.parse(fs.readFileSync(historyFile, "utf8"));
  const last = history.at(-1);
  assert.equal(last.outcome, "accepted");
  assert.equal(last.reviews, 2);
  assert.equal(last.fixes, 1);
  assert.equal(last.retries, 1);
  assert.equal(last.arbiterCalls, 1);
  assert.equal(last.arbiterRuling, "ACCEPT");
  assert.match(last.arbiterReason, /진전 없음/);
  assert.equal(last.verifyCalls, 0);
  assert.equal(last.cost.calls, 6);
  assert.equal(last.cost.byRole.owner.calls, 2);
  assert.equal(last.cost.byRole.reviewer.calls, 3, "재요청 1회를 포함해 리뷰어 호출 3회");
  assert.equal(last.cost.byRole.arbiter.calls, 1);
  assert.equal(last.cost.input, 60);
  assert.equal(last.cost.output, 30);
  assert.ok(!JSON.stringify(last).includes("계산 함수를 고쳐 줘"), "대화 내용은 이력에 저장하지 않는다");
});

test("구조화 판정 파서: JSON 판정을 읽고 사람이 읽는 글로 바꾼다", () => {
  assert.equal(bot.localModelForRole("work", "custom-owner", { owner: "o", review: "r", arbiter: "a" }), "custom-owner");
  assert.equal(bot.localModelForRole("review", "sonnet", { owner: "o", review: "r", arbiter: "a" }), "r");
  assert.equal(bot.localModelForRole("arbiter", "", { owner: "o", review: "r", arbiter: "a" }), "a");
  assert.equal(bot.localModelForRole("verify", "", { owner: "o", review: "r", arbiter: "a" }), "a");

  assert.equal(bot.verdict('{"verdict":"CHANGES_REQUESTED","summary":"x"}'), "CHANGES_REQUESTED");
  assert.equal(bot.rulingOf('```json\n{"ruling":"FIX","summary":"x","fix_items":["a"]}\n```'), "FIX");
  assert.equal(bot.checkOf('{"check":"NOT_DONE","summary":"x"}'), "NOT_DONE");
  assert.equal(bot.progressOf('{"progress":"NO"}'), "NO");
  assert.equal(bot.verdict('{"verdict":"MAYBE","summary":"x"}'), "UNKNOWN");
  assert.equal(bot.verdict("좋아요.\nVERDICT: APPROVED"), "APPROVED", "기존 줄 형식도 그대로 읽는다");

  const review = bot.normalizeStructuredOutput(
    JSON.stringify({ verdict: "APPROVED", summary: "좋아요", issues: [{ severity: "suggestion", file: "a.js", message: "권장 사항" }] }),
    "review",
    { requireProgress: false },
  );
  assert.equal(review.valid, true);
  assert.match(review.text, /좋아요/);
  assert.match(review.text, /\[권장\] \[a\.js\] 권장 사항/);
  assert.match(review.text, /VERDICT: APPROVED/);
  assert.equal(bot.normalizeStructuredOutput("그냥 승인", "review").valid, false);
  assert.equal(bot.normalizeStructuredOutput('{"verdict":"APPROVED","summary":"좋아요"}', "review", { requireProgress: true }).valid, false, "재검토에는 PROGRESS가 필요");
  const arb = bot.normalizeStructuredOutput(JSON.stringify({ ruling: "FIX", summary: "고쳐", fix_items: ["1번 항목"] }), "arbiter");
  assert.equal(arb.valid, true);
  assert.match(arb.text, /1\. 1번 항목/);
  assert.match(arb.text, /RULING: FIX/);
  const ver = bot.normalizeStructuredOutput(JSON.stringify({ check: "DONE", summary: "확인", items: [{ item: "항목", status: "DONE", reason: "반영됨" }] }), "verify");
  assert.equal(ver.valid, true);
  assert.match(ver.text, /1\. 항목: 반영됨/);
  assert.match(ver.text, /CHECK: DONE/);
});
