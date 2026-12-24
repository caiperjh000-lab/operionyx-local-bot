// 실제 Claude Code 출력 샘플을 정리하는 도구(tools/sanitize-stream.mjs)와 채집 도구(tools/capture-stream-sample.mjs)를 확인한다 (OPX 0-2b).
// 실제 Claude는 부르지 않는다. 채집 도구는 목록 · 미리 보기 · 거부하는 경우만 돌린다 (CLAUDE_BIN을 없는 파일로 두어, 실수로라도 띄우지 못하게).
// 실제 샘플이 생기면(2단계) "가짜 대본의 줄 모양이 실제 샘플 안에 드는지"와 "샘플에 개인 정보가 없는지"를 여기에 더한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";
import { newContext, sanitizeEvent, sanitizeLines, sanitizeStderr, privacyProblems, rateLimitProblems, sampleProblems, shapeOf } from "../tools/sanitize-stream.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORK = process.platform === "win32" ? "C:\\Users\\tester\\AppData\\Local\\Temp\\capture-stream-ab12" : "/home/tester/tmp/capture-stream-ab12";
const HOME = process.platform === "win32" ? "C:\\Users\\tester" : "/home/tester";
const WHO = { user: "tester", home: HOME, email: "tester@example.com" };
const SID = "0d5e8c1a-1111-4222-8333-944455556666";
const join = (...p) => (process.platform === "win32" ? p.join("\\") : p.join("/"));

const init = {
  type: "system", subtype: "init", cwd: WORK, session_id: SID, model: "claude-haiku-5-5", permissionMode: "default", apiKeySource: "none",
  tools: ["Read", "Write", "mcp__secret_server__do"], mcp_servers: [{ name: "secret_server", status: "connected" }], slash_commands: ["a", "b"],
  agents: [], skills: [], plugins: [], memory_paths: { auto: join(HOME, ".claude", "projects", "x", "memory") }, uuid: "u-1",
};
const said = {
  type: "assistant",
  message: {
    id: "msg_abc", type: "message", role: "assistant", model: "claude-haiku-5-5",
    content: [{ type: "text", text: "tester@example.com 님의 파일을 보겠습니다" }, { type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: join(WORK, "a.txt") } }, { type: "tool_use", id: "toolu_2", name: "mcp__secret_server__do", input: { q: "비밀" } }],
    stop_reason: null, usage: { input_tokens: 10, cache_creation_input_tokens: 50, cache_read_input_tokens: 100, cache_creation: { ephemeral_5m_input_tokens: 50, ephemeral_1h_input_tokens: 0 }, output_tokens: 5, service_tier: "standard" },
  },
  parent_tool_use_id: null, session_id: SID, uuid: "u-2",
};
const toolResult = { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: `${join(HOME, "secret.txt")}의 내용` }] }, session_id: SID, uuid: "u-3" };
const limit = { type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", resetsAt: 1766400000, rateLimitType: "five_hour", utilization: 0.83, isUsingOverage: false }, session_id: SID, uuid: "u-4" };
const result = {
  type: "result", subtype: "success", is_error: false, duration_ms: 1234, duration_api_ms: 1100, num_turns: 2, result: "다 읽었습니다", session_id: SID, total_cost_usd: 0.0123,
  usage: { input_tokens: 20, cache_creation_input_tokens: 50, cache_read_input_tokens: 200, output_tokens: 9, server_tool_use: { web_search_requests: 0 }, service_tier: "standard", cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 50 } },
  modelUsage: { "claude-haiku-5-5": { inputTokens: 20, outputTokens: 9, cacheReadInputTokens: 200, cacheCreationInputTokens: 50, webSearchRequests: 0, costUSD: 0.0123, contextWindow: 200000 } },
  permission_denials: [], uuid: "u-5",
};
const RAW = [init, said, toolResult, limit, result].map((e) => JSON.stringify(e)).join("\n") + "\n";
const clean = () => sanitizeLines(RAW, { work: WORK, home: HOME });
const events = (text) => text.split("\n").filter(Boolean).map((l) => JSON.parse(l));

test("샘플 정리: 글은 길이만, 작업 폴더는 <WORK>, 홈은 <HOME>, 번호는 자리 표시로 바꾸고, 같은 번호는 같은 자리 표시가 된다", () => {
  const [i, s, u, , r] = events(clean());
  assert.equal(i.cwd, "<WORK>");
  assert.equal(i.session_id, "<SESSION-1>");
  assert.equal(r.session_id, "<SESSION-1>", "같은 대화 번호는 같은 자리 표시");
  assert.equal(i.memory_paths.auto, "<HOME>/<이름 7자>/<이름 8자>/<이름 1자>/<이름 6자>");
  assert.equal(s.message.id, "<MSG-1>");
  assert.equal(s.message.content[0].text, `<글 ${[...said.message.content[0].text].length}자>`);
  assert.equal(s.message.content[1].input.file_path, "<WORK>/a.txt");
  assert.equal(s.message.content[1].id, u.message.content[0].tool_use_id, "도구 호출 번호도 같은 자리 표시");
  assert.match(s.message.content[1].id, /^<ID-\d+>$/);
  assert.equal(u.message.content[0].content, "<글 " + [...`${join(HOME, "secret.txt")}의 내용`].length + "자>");
  assert.equal(r.result, `<글 ${[...result.result].length}자>`);
});

test("샘플 정리: 사용량 · 금액 · 모델별 사용량 · 턴 수 · 시간과 모델 이름은 값 그대로 남긴다", () => {
  const [i, s, , , r] = events(clean());
  assert.equal(i.model, "claude-haiku-5-5");
  assert.deepEqual(s.message.usage, said.message.usage);
  assert.equal(s.message.model, "claude-haiku-5-5");
  for (const k of ["usage", "modelUsage", "total_cost_usd", "num_turns", "duration_ms", "duration_api_ms", "is_error", "subtype"]) assert.deepEqual(r[k], result[k], k);
});

test("샘플 정리: 목록은 개수만 남기고, 알려진 도구 이름은 그대로, 그 밖의 도구 이름(MCP 등)은 <도구>로 바꾼다", () => {
  const [i, s] = events(clean());
  assert.deepEqual(i.tools, ["<목록 3개>"]);
  assert.deepEqual(i.mcp_servers, ["<목록 1개>"]);
  assert.deepEqual(i.slash_commands, ["<목록 2개>"]);
  assert.equal(s.message.content[1].name, "Read");
  assert.equal(s.message.content[2].name, "<도구>");
  assert.doesNotMatch(clean(), /secret_server/);
});

test("샘플 정리: 구독 한도 줄은 칸 이름과 자료형만 남고, 넣은 값은 정리 뒤 어디에도 없다", () => {
  const out = clean();
  const l = events(out)[3];
  assert.deepEqual(l.rate_limit_info, { status: "<string>", resetsAt: "<number>", rateLimitType: "<string>", utilization: "<number>", isUsingOverage: "<boolean>" });
  for (const v of ["allowed_warning", "1766400000", "five_hour", "0.83"]) assert.equal(out.includes(v), false, v);
  assert.ok(rateLimitProblems(limit).length >= 4, "정리 전에는 남은 값을 찾는다");
  assert.deepEqual(rateLimitProblems(l), []);
});

test("샘플 정리: Claude Code 자신의 정해진 오류 문구는 원문으로 남기되 대화 번호는 가리고, 그 밖의 오류 글은 길이만 남긴다", () => {
  const ctx = newContext({ work: WORK, home: HOME });
  const gone = sanitizeEvent({ type: "result", subtype: "error_during_execution", is_error: true, errors: [`No conversation found with session ID: ${SID}`, `${join(HOME, "x")}에서 실패`], session_id: SID }, ctx);
  assert.deepEqual(gone.errors, ["No conversation found with session ID: <SESSION-1>", "<글 " + [...`${join(HOME, "x")}에서 실패`].length + "자>"]);
  assert.equal(gone.session_id, "<SESSION-1>");
  const err = sanitizeStderr(`error: unknown option '--no-such-option-for-test'\nat ${join(HOME, "a.js")}:1\n`, { ctx });
  assert.equal(err.split("\n")[0], "error: unknown option '--no-such-option-for-test'");
  assert.match(err.split("\n")[1], /^<글 \d+자>$/);
  assert.equal(sanitizeEvent({ type: "result", result: "Invalid API key · Please run /login", is_error: true }).result, "Invalid API key · Please run /login");
});

test("샘플 정리: 정리한 것을 다시 정리해도 같다", () => {
  const once = clean();
  assert.equal(sanitizeLines(once, { work: WORK, home: HOME }), once);
  const odd = "JSON이 아닌 줄\n" + RAW;
  const o1 = sanitizeLines(odd, { work: WORK, home: HOME });
  assert.match(o1, /^<JSON 아닌 줄 \d+자>$/m);
  assert.equal(sanitizeLines(o1, { work: WORK, home: HOME }), o1);
});

test("개인 정보 검사: 사용자 이름 · 홈 경로(두 구분자, JSON 안의 꼴) · 이메일 · 사용자 폴더를 찾고, 정리한 샘플에서는 찾지 않는다", () => {
  const found = privacyProblems(RAW, WHO);
  for (const want of ["사용자 이름", "홈 경로", "주어진 이메일", "이메일 모양", "사용자 폴더"]) assert.ok(found.some((p) => p.includes(want)), `${want}: ${found}`);
  assert.ok(privacyProblems(JSON.stringify({ p: HOME.replace(/\\/g, "/") }), { ...WHO, user: "" }).some((p) => p.includes("홈 경로")));
  assert.ok(privacyProblems("/Users/someone/x", { user: "", home: "", email: "" }).some((p) => p.includes("사용자 폴더")));
  assert.deepEqual(sampleProblems(clean(), WHO), []);
  assert.ok(sampleProblems(JSON.stringify(limit), { user: "", home: "", email: "" }).some((p) => p.includes("구독 한도")));
});

test("줄 모양: 칸 이름과 자료형을 정렬해 적고, 모델 이름 칸은 <모델>로 묶고, 자료형 자리 표시는 그 자료형으로 본다", () => {
  const [, , , l, r] = events(clean());
  const shape = shapeOf(r).split("\n");
  assert.deepEqual(shape, [...shape].sort());
  assert.ok(shape.includes("modelUsage.<모델>.costUSD: number"));
  assert.ok(shape.includes("total_cost_usd: number"));
  assert.ok(shape.includes("result: string"));
  assert.ok(shapeOf(l).split("\n").includes("rate_limit_info.utilization: number"));
  assert.equal(shapeOf(said), shapeOf(sanitizeEvent(said, newContext({ work: WORK, home: HOME }))), "정리해도 모양은 같다");
});

test("대본 자료: test/fixtures/stream/scenarios의 줄에는 개인 정보와 실제 한도 값이 없고, 모든 줄에 종류(type)가 있다", () => {
  const dir = path.join(REPO, "test", "fixtures", "stream", "scenarios");
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    assert.deepEqual(sampleProblems(text, { user: "", home: "", email: "" }), [], f);
    const { about, runs } = JSON.parse(text);
    assert.ok(about && runs.length, f);
    for (const r of runs) for (const e of r.events) assert.equal(typeof e.type, "string", f);
  }
});

// ── 채집 도구 (실제 Claude는 부르지 않는다) ──

delete process.env.FAKE_CHILD_DEPTH; // 가짜 Claude가 자식 역할로 시작하지 않게
const tool = (args, env = {}) =>
  spawnSync(process.execPath, [path.join(REPO, "tools", "capture-stream-sample.mjs"), ...args], {
    encoding: "utf8",
    env: { ...process.env, CLAUDE_BIN: path.join(os.tmpdir(), "no-such-claude-for-test.exe"), CI: "", ...env },
    windowsHide: true,
  });

test("채집 도구: 목록과 미리 보기는 아무것도 실행하지 않고, 모든 경우가 가장 가벼운 모델과 금액 상한을 쓴다", () => {
  const list = tool(["--list"]);
  assert.equal(list.status, 0, list.stderr);
  assert.equal(list.stdout.trim().split("\n").length, 13);
  const out = path.join(os.tmpdir(), `capture-dry-${process.pid}`);
  const dry = tool(["all", "--out", out, "--dry-run"]);
  assert.equal(dry.status, 0, dry.stderr);
  const lines = dry.stdout.trim().split("\n");
  assert.equal(lines.length, 12, "이 PC에서 돌리는 것은 12개 (로그인 안 됨은 자동 확인에서만)");
  for (const l of lines) assert.match(l, / --model haiku --max-budget-usd 0\.05$/, l);
  assert.equal(lines.some((l) => l.startsWith("10-nologin")), false);
  assert.match(lines.find((l) => l.startsWith("12-bot-resume")), / --resume /);
  assert.equal(fs.existsSync(out), false, "미리 보기는 폴더도 만들지 않는다");
});

test("채집 도구: 저장소 안의 폴더 · 폴더 없음 · 자동 확인 밖의 '로그인 안 됨' · 짝 없는 이어가기는 실행하기 전에 거부한다", () => {
  const out = path.join(os.tmpdir(), `capture-refuse-${process.pid}`);
  const cases = {
    "저장소 안의 폴더": ["01-text-only", "--out", path.join(REPO, "tmp-samples")],
    "폴더 없음": ["01-text-only"],
    "로그인 안 됨": ["10-nologin", "--out", out],
    "짝 없는 이어가기": ["12-bot-resume", "--out", out],
    "모르는 경우": ["99-nothing", "--out", out],
  };
  for (const [name, args] of Object.entries(cases)) {
    const r = tool(args);
    assert.equal(r.status, 2, `${name}: ${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.trim(), name);
  }
  assert.equal(fs.existsSync(path.join(REPO, "tmp-samples")), false);
  assert.equal(fs.existsSync(out), false);
});

test("정리 도구 명령: --check는 개인 정보나 한도 값이 남으면 1로, 없으면 0으로 끝난다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sanitize-check-"));
  const bad = path.join(dir, "bad.jsonl");
  const good = path.join(dir, "good.jsonl");
  fs.writeFileSync(bad, JSON.stringify(limit) + "\n");
  fs.writeFileSync(good, clean());
  const run = (f) => spawnSync(process.execPath, [path.join(REPO, "tools", "sanitize-stream.mjs"), "--check", f], { encoding: "utf8", windowsHide: true });
  assert.equal(run(bad).status, 1);
  assert.equal(run(good).status, 0, run(good).stdout);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("샘플 정리: <…> 꼴의 아무 글 · 이상한 칸 이름 · 작업 폴더 아래의 한글 파일 이름은 그대로 남기지 않고, 토큰 모양의 글은 검사에서 찾는다", () => {
  const ev = { type: "assistant", message: { content: [{ type: "text", text: "<비밀내용>" }, { type: "tool_use", id: "x", name: "Read", input: { file_path: join(WORK, "개인 메모.txt"), "내 이름": "값" } }] } };
  const out = sanitizeEvent(ev, newContext({ work: WORK, home: HOME }));
  const text = JSON.stringify(out);
  assert.equal(out.message.content[0].text, "<글 6자>");
  assert.equal(out.message.content[1].input.file_path, "<WORK>/<이름 9자>");
  assert.ok(Object.keys(out.message.content[1].input).some((k) => /^<칸-\d+>$/.test(k)), text);
  for (const s of ["비밀내용", "개인 메모", "내 이름"]) assert.equal(text.includes(s), false, s);
  assert.equal(sanitizeEvent({ type: "system", model: "모델 이름 (특이)" }).model, "<글 10자>");
  const lim = JSON.stringify(sanitizeEvent({ type: "rate_limit_event", "홍길동": 1, rate_limit_info: { "내 칸": "x" } }));
  assert.equal(/홍길동|내 칸/.test(lim), false, lim);
  const none = { user: "", home: "", email: "" };
  // 지어낸 값이다. 저장소의 비밀값 검사에 걸리지 않게 실행할 때 이어 붙인다.
  const fakeKey = ["sk", "ant", "api03", "abcdefghijk"].join("-");
  const fakeToken = [Buffer.from("123456789012345678").toString("base64"), "GabcDE", "abcdefghijklmnopqrstuvwxyz0123"].join(".");
  assert.ok(privacyProblems(fakeKey, none).some((p) => p.includes("API 키")));
  assert.ok(privacyProblems(fakeToken, none).some((p) => p.includes("토큰")));
});

test("채집 도구: 저장소 안의 '..'로 시작하는 폴더와 비어 있지 않은 폴더는 출력 폴더로 쓰지 않는다", () => {
  const r = tool(["01-text-only", "--out", path.join(REPO, "..samples")]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /저장소 안/);
  assert.equal(fs.existsSync(path.join(REPO, "..samples")), false);
  const used = fs.mkdtempSync(path.join(os.tmpdir(), "capture-used-"));
  fs.writeFileSync(path.join(used, "01-text-only.raw.jsonl"), "");
  const r2 = tool(["01-text-only", "--out", used]);
  assert.equal(r2.status, 2, r2.stdout + r2.stderr);
  assert.match(r2.stderr, /빈 폴더/);
  fs.rmSync(used, { recursive: true, force: true });
});

const FAKE = fakeClaudeBin("fake-claude-session.cjs");
const skipFake = FAKE ? false : "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)";

test("채집 도구: 승인 요청은 정해 둔 도구와 명령이 똑같을 때만 허용하고, 다른 요청은 모두 거부한다 (가짜 Claude로)", { skip: skipFake }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capture-approval-"));
  const ask = (id, command) => ({ emit: { type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "Bash", input: { command } } } });
  const steps = [
    { do: [ask("a1", "rm -rf ./x"), { waitControl: "a1" }, ask("a2", "mkdir one"), { waitControl: "a2" }, ask("a3", "mkdir two"), { waitControl: "a3" }, { emit: { type: "result", subtype: "success", is_error: false, result: "끝", session_id: "s", num_turns: 1, usage: {} } }] },
  ];
  fs.writeFileSync(path.join(dir, "steps.json"), JSON.stringify(steps));
  const env = { CLAUDE_BIN: FAKE, FAKE_STEPS: path.join(dir, "steps.json"), FAKE_CALLS: path.join(dir, "calls.jsonl"), FAKE_LINES: path.join(dir, "lines.jsonl") };
  const r = tool(["05-approval", "--out", path.join(dir, "out")], env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const answers = fs.readFileSync(env.FAKE_LINES, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).response);
  assert.deepEqual(answers.map((a) => [a.request_id, a.response.behavior]), [["a1", "deny"], ["a2", "deny"], ["a3", "deny"]], "정해 둔 첫 답(허용)은 '똑같은 첫 요청'에만 쓴다");
  fs.writeFileSync(env.FAKE_CALLS, "");
  fs.rmSync(env.FAKE_LINES);
  fs.writeFileSync(env.FAKE_STEPS, JSON.stringify([{ do: [ask("b1", "mkdir one"), { waitControl: "b1" }, ask("b2", "mkdir two"), { waitControl: "b2" }, steps[0].do.at(-1)] }]));
  fs.rmSync(env.FAKE_CALLS);
  const r2 = tool(["05-approval", "--out", path.join(dir, "out2")], env);
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);
  const answers2 = fs.readFileSync(env.FAKE_LINES, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).response);
  assert.deepEqual(answers2.map((a) => [a.request_id, a.response.behavior]), [["b1", "allow"], ["b2", "deny"]]);
  assert.ok(fs.existsSync(path.join(dir, "out2", "05-approval.jsonl")), "정리한 출력을 남긴다");
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── 실제 샘플 (2단계: 이 PC의 실제 Claude Code 2.1.346을 haiku로 불러 모으고, 정리한 것만 사용자 확인 뒤에 넣음) ──
const REAL = path.join(REPO, "test", "fixtures", "stream", "real");
const kindOf = (e) => e.type + (e.subtype ? `/${e.subtype}` : "");

test("실제 샘플: test/fixtures/stream/real에 채집한 경우가 모두 있고, 개인 정보와 실제 한도 값이 없으며, 모든 줄에 종류(type)가 있다", async () => {
  const { LOCAL_CASES } = await import("../tools/capture-stream-sample.mjs");
  for (const name of LOCAL_CASES) {
    const lines = fs.readFileSync(path.join(REAL, `${name}.jsonl`), "utf8").split("\n").filter(Boolean);
    const err = path.join(REAL, `${name}.stderr.txt`);
    assert.ok(lines.length || (fs.existsSync(err) && fs.readFileSync(err, "utf8").trim()), `${name}: 줄도 오류 출력도 없다`);
  }
  for (const f of fs.readdirSync(REAL)) {
    const text = fs.readFileSync(path.join(REAL, f), "utf8");
    assert.deepEqual(sampleProblems(text), [], f);
    if (f.endsWith(".jsonl")) for (const l of text.split("\n").filter(Boolean)) assert.ok(JSON.parse(l).type, `${f}: 종류 없는 줄`);
  }
});

test("실제 샘플: 가짜 대본(scenarios)의 모든 줄은 같은 종류의 실제 줄에 있는 칸만, 같은 꼴로 쓴다", () => {
  const real = new Map();
  for (const f of fs.readdirSync(REAL).filter((x) => x.endsWith(".jsonl"))) {
    for (const l of fs.readFileSync(path.join(REAL, f), "utf8").split("\n").filter(Boolean)) {
      const e = JSON.parse(l);
      if (!real.has(kindOf(e))) real.set(kindOf(e), new Set());
      for (const p of shapeOf(e).split("\n")) real.get(kindOf(e)).add(p);
    }
  }
  const dir = path.join(REPO, "test", "fixtures", "stream", "scenarios");
  const odd = [];
  for (const f of fs.readdirSync(dir)) {
    for (const run of JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).runs) {
      for (const e of run.events || []) {
        if (!e || typeof e !== "object") continue; // 깨진 줄(글)은 모양 대조에서 뺀다
        const seen = real.get(kindOf(e));
        if (!seen) odd.push(`${f}: 실제에 없는 종류 ${kindOf(e)}`);
        else for (const p of shapeOf(e).split("\n")) if (p && !seen.has(p)) odd.push(`${f}: ${kindOf(e)}의 ${p}`);
      }
    }
  }
  assert.deepEqual(odd, []);
});

test("샘플 정리: 출력이 비어 있으면 빈 채로 둔다 (줄바꿈 하나도 붙이지 않는다)", () => {
  assert.equal(sanitizeLines("", { work: WORK, home: HOME }), "");
  assert.equal(sanitizeLines("\n\r\n  \n", { work: WORK, home: HOME }), "");
  assert.equal(sanitizeLines('{"type":"x"}', { work: WORK, home: HOME }), '{"type":"x"}\n', "줄이 있으면 전처럼 끝에 줄바꿈");
});

test("샘플 정리: 칸 이름 자리에 있는 도구 호출 번호도 같은 자리 표시로 바꾸고, 검사는 그런 번호 모양을 찾는다", () => {
  const id = "toolu_01ABCDEFGHijklmnop1234";
  const use = { type: "assistant", message: { id: "msg_x", type: "message", role: "assistant", content: [{ type: "tool_use", id, name: "Read", input: { file_path: join(WORK, "a.txt") } }] }, session_id: SID };
  const wire = { type: "assistant", message: { role: "assistant", content: [] }, wire_tool_inputs: { [id]: { file_path: join(WORK, "a.txt") } }, session_id: SID };
  const out = sanitizeLines([use, wire].map((e) => JSON.stringify(e)).join("\n"), { work: WORK, home: HOME });
  assert.ok(!out.includes("toolu_01"), out);
  const [u, w] = events(out);
  assert.deepEqual(Object.keys(w.wire_tool_inputs), [u.message.content[0].id], "칸 이름의 번호도 값 자리의 번호와 같은 자리 표시");
  assert.ok(privacyProblems(JSON.stringify(wire), WHO).some((p) => /번호 모양/.test(p)), "정리하지 않은 번호는 검사에서 찾는다");
  assert.ok(!privacyProblems(out, WHO).some((p) => /번호 모양/.test(p)), "정리한 것에는 없다");
  const usage = sanitizeLines(JSON.stringify({ type: "result", modelUsage: { [id]: { inputTokens: 1 }, "claude-haiku-5-5": { inputTokens: 2 } } }), { work: WORK, home: HOME });
  assert.ok(!usage.includes("toolu_01"), `모델별 사용량의 칸 이름 자리도: ${usage}`);
  assert.ok(usage.includes('"claude-haiku-5-5"'), "모델 이름은 그대로");
});
