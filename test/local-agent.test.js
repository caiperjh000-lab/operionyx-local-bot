// 로컬 모델 에이전트(Basalt + Qwen4 등 OpenAI 호환 서버): 도구 권한 규칙, 도구 실행, 대화 루프, 로컬 모드 봇 설정
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  SUPPORTED_LOCAL_TOOLS,
  baseToolName,
  bashAllowed,
  buildLocalSystemPrompt,
  checkToolAccess,
  compileDenyRules,
  executeTool,
  globToRegExp,
  isAnyBashRule,
  normalizeBaseUrl,
  resolveLocalModel,
  resolveTools,
  runLocalAgent,
  splitToolSpec,
} from "../local-agent.js";

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "local-agent-test-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));

function mkdir(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeFile(dir, rel, content) {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

function policyFor(ws, over = {}) {
  return {
    workspace: { workingDir: ws, ...over.workspace },
    enabledNames: over.enabledNames || new Set(SUPPORTED_LOCAL_TOOLS),
    bashRules: over.bashRules || [],
    permissionMode: over.permissionMode || "acceptEdits",
    canAsk: over.canAsk || false,
  };
}

/** 가짜 fetch 응답: { ok, status, text() } */
const jsonResponse = (obj, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(obj),
});
const chatResponse = (message, usage = {}) =>
  jsonResponse({ choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }], usage });
const toolCall = (id, name, args) => ({ id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } });

// ── 설정 도우미 ───────────────────────────────────────
test("로컬 설정 도우미: 도구 목록을 나누고 모델 이름과 서버 주소를 정리한다", () => {
  assert.deepEqual(splitToolSpec("Read, Edit, Bash(git diff *), Bash(npm test -- --x, 값)"), [
    "Read",
    "Edit",
    "Bash(git diff *)",
    "Bash(npm test -- --x, 값)",
  ]);
  assert.equal(baseToolName("Bash(git diff *)"), "Bash");
  assert.equal(baseToolName("Read"), "Read");

  // Claude 이름(sonnet 등)이나 빈 값은 로컬 모델로 바꾼다
  for (const req of ["", "  ", "sonnet", "opus", "haiku", "fable", "default", "claude-sonnet-4-5"]) {
    assert.equal(resolveLocalModel(req, "qwen4"), "qwen4", req);
  }
  assert.equal(resolveLocalModel("my-local-model", "qwen4"), "my-local-model");
  assert.equal(resolveLocalModel("sonnet", "  "), "qwen4", "LOCAL_MODEL이 비면 qwen4");
  assert.equal(resolveLocalModel("sonnet", ""), "qwen4");

  assert.equal(normalizeBaseUrl("http://127.0.0.1:8080"), "http://127.0.0.1:8080/v1");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:8080/"), "http://127.0.0.1:8080/v1");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:8080/v1/"), "http://127.0.0.1:8080/v1");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:8080/v1/chat/completions"), "http://127.0.0.1:8080/v1");
  assert.equal(normalizeBaseUrl("https://example.test/api/v1"), "https://example.test/api/v1");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:8080/api"), "http://127.0.0.1:8080/api/v1");
  assert.equal(normalizeBaseUrl(""), "http://127.0.0.1:8080/v1");
  assert.throws(() => normalizeBaseUrl("ftp://127.0.0.1:8080"), /http/);
  assert.throws(() => normalizeBaseUrl("not a url"), /주소 형식/);
});

test("로컬 도구 목록: 역할·승인·plan 모드에 맞게 고르고 셸 규칙을 뽑는다", () => {
  assert.deepEqual(SUPPORTED_LOCAL_TOOLS, ["Read", "Edit", "Write", "Glob", "Grep", "Bash"]);

  const r1 = resolveTools({ tools: "Read,Edit,Write,Glob,Grep" });
  assert.deepEqual(r1.names, ["Read", "Edit", "Write", "Glob", "Grep"]);
  assert.equal(r1.schemas.length, 5);
  assert.equal(r1.schemas[0].type, "function");
  assert.deepEqual(r1.bashRules, []);

  // 리뷰어·중재자처럼 쓰기 도구를 금지하면 읽기 도구만 남고, Bash 규칙도 주지 않는다
  const r2 = resolveTools({ tools: "Read,Edit,Write,Glob,Grep,Bash(npm test *)", disallowed: "Edit,Write,MultiEdit,NotebookEdit,Bash", canAsk: false });
  assert.deepEqual(r2.names, ["Read", "Glob", "Grep"]);
  assert.deepEqual(r2.bashRules, []);
  assert.ok(r2.allowedNames.has("Read") && !r2.allowedNames.has("Edit") && !r2.allowedNames.has("Bash"));

  // 승인을 받을 수 있는 오너는 ALLOWED_TOOLS에 Bash가 없어도 승인 요청을 위해 Bash를 쓸 수 있다
  const r3 = resolveTools({ tools: "Read,Edit", canAsk: true });
  assert.deepEqual(r3.names, ["Read", "Edit", "Bash"]);
  assert.deepEqual(r3.bashRules, [], "허용 규칙이 없어 모든 셸 명령이 승인 대상");

  // Bash 규칙은 도구가 켜져 있을 때만 넘긴다
  const r4 = resolveTools({ tools: "Read,Bash(npm test *),Bash(git status)", canAsk: true });
  assert.deepEqual(r4.names, ["Read", "Bash"]);
  assert.deepEqual(r4.bashRules, ["Bash(npm test *)", "Bash(git status)"]);

  // plan 모드에서는 쓰기 도구와 Bash를 빼고, 승인으로도 켜지 않는다
  const r5 = resolveTools({ tools: "Read,Edit,Write,Glob,Grep,Bash", canAsk: true, permissionMode: "plan" });
  assert.deepEqual(r5.names, ["Read", "Glob", "Grep"]);
  assert.deepEqual(r5.bashRules, []);

  // 지원하지 않는 도구(MCP, 웹 등)는 조용히 뺀다
  const r6 = resolveTools({ tools: "Read,WebSearch,mcp__x__y,TaskCreate" });
  assert.deepEqual(r6.names, ["Read"]);
});

// ── 권한 규칙 ─────────────────────────────────────────
test("로컬 권한: DENY_RULES·보호 경로·읽기 전용 역할·기억 폴더를 지킨다", () => {
  const ws = mkdir("ws-policy");
  const mem = mkdir("mem-policy");
  const botDir = mkdir("bot-policy");
  writeFile(ws, "a.txt", "hello");
  writeFile(ws, "sub/.env", "SECRET=1");
  writeFile(ws, ".env", "TOKEN=1");
  writeFile(ws, "secret.pem", "KEY");
  writeFile(ws, "sub/key.pem", "KEY");
  const botEnv = writeFile(botDir, ".env", "DISCORD_BOT_TOKEN=secret");
  const stateDir = mkdir("state-policy");
  const sessionsFile = writeFile(stateDir, "sessions.json", "{}");

  const denyText = "Read(./.env),Read(./**/.env),Edit(./**/.env),Read(./**/*.pem),Edit(./**/*.pem),Read(./private/notes.txt)";
  const deny = compileDenyRules(denyText, ws);
  assert.equal(deny.matches(path.join(ws, ".env")), true);
  assert.equal(deny.matches(path.join(ws, "sub", ".env")), true);
  assert.equal(deny.matches(path.join(ws, "secret.pem")), true);
  assert.equal(deny.matches(path.join(ws, "sub", "key.pem")), true);
  assert.equal(deny.matches(path.join(ws, "private", "notes.txt")), true);
  assert.equal(deny.matches(path.join(ws, "a.txt")), false);

  const workspace = { workingDir: ws, memoryDir: mem, memoryEnabled: true, deny, protectedPaths: [{ kind: "dir", path: botDir }, { kind: "dir", path: stateDir }, { kind: "file", path: botEnv }] };
  const policy = policyFor(ws, { workspace });

  // 평범한 파일은 작업 폴더 안에서 읽고 쓸 수 있다
  assert.deepEqual(checkToolAccess("Read", { file_path: "a.txt" }, policy), { action: "allow" });
  assert.deepEqual(checkToolAccess("Edit", { file_path: "a.txt" }, policy), { action: "allow" });
  assert.deepEqual(checkToolAccess("Glob", { pattern: "*.txt" }, policy), { action: "allow" });
  assert.deepEqual(checkToolAccess("Grep", { pattern: "hello", path: "sub" }, policy), { action: "allow" });

  // 비밀 파일은 읽지도 고치지도 못한다
  for (const name of ["Read", "Edit", "Write"]) {
    const input = name === "Read" ? { file_path: ".env" } : name === "Edit" ? { file_path: "sub/.env", old_string: "a", new_string: "b" } : { file_path: "x.pem", content: "x" };
    const rel = name === "Read" ? ".env" : name === "Edit" ? "sub/.env" : "x.pem";
    const r = checkToolAccess(name, name === "Edit" ? { ...input, file_path: rel } : input, policy);
    assert.equal(r.action, "deny", name);
    assert.match(r.reason, /DENY_RULES/, name);
  }
  assert.equal(checkToolAccess("Read", { file_path: "secret.pem" }, policy).action, "deny");
  assert.equal(checkToolAccess("Read", { file_path: "private/notes.txt" }, policy).action, "deny");

  // 봇 폴더와 상태 폴더, 봇 .env는 승인을 받을 수 있어도 열지 않는다
  for (const abs of [botEnv, path.join(botDir, "bot.js"), sessionsFile, path.join(stateDir, "audit.log")]) {
    for (const canAsk of [false, true]) {
      const r = checkToolAccess("Read", { file_path: abs }, policyFor(ws, { workspace, canAsk }));
      assert.equal(r.action, "deny", abs);
      assert.match(r.reason, /봇의 비밀 설정·상태 파일/);
    }
  }

  // 작업 폴더 밖은 승인을 받을 수 있을 때만 묻고, 아니면 거부한다
  const outside = path.join(tmp, "outside-policy.txt");
  assert.equal(checkToolAccess("Read", { file_path: outside }, policy).action, "deny");
  assert.match(checkToolAccess("Read", { file_path: outside }, policy).reason, /작업 폴더 밖/);
  assert.equal(checkToolAccess("Read", { file_path: outside }, policyFor(ws, { workspace, canAsk: true })).action, "ask");
  assert.equal(checkToolAccess("Write", { file_path: outside, content: "x" }, policy).action, "deny");
  assert.equal(checkToolAccess("Write", { file_path: outside, content: "x" }, policyFor(ws, { workspace, canAsk: true })).action, "ask");

  // 작업 폴더 안이라도 PERMISSION_MODE가 default/manual이면 승인이 필요하다
  assert.equal(checkToolAccess("Write", { file_path: "a.txt", content: "x" }, policyFor(ws, { workspace, permissionMode: "default" })).action, "deny");
  assert.equal(checkToolAccess("Write", { file_path: "a.txt", content: "x" }, policyFor(ws, { workspace, permissionMode: "default", canAsk: true })).action, "ask");
  assert.equal(checkToolAccess("Write", { file_path: "a.txt", content: "x" }, policyFor(ws, { workspace, permissionMode: "auto" })).action, "allow");

  // 읽기 전용 역할: 도구 목록에 없으면 어디든 거부
  const readonly = resolveTools({ tools: "Read,Edit,Write,Glob,Grep", disallowed: "Edit,Write,MultiEdit,NotebookEdit" });
  assert.equal(checkToolAccess("Edit", { file_path: "a.txt", old_string: "a", new_string: "b" }, policyFor(ws, { workspace, enabledNames: readonly.allowedNames })).action, "deny");
  assert.equal(checkToolAccess("Read", { file_path: "a.txt" }, policyFor(ws, { workspace, enabledNames: readonly.allowedNames })).action, "allow");

  // 기억 폴더: 바로 아래 .md 파일만 승인 없이 읽고 쓴다
  assert.deepEqual(checkToolAccess("Read", { file_path: path.join(mem, "MEMORY.md") }, policy), { action: "allow" });
  assert.deepEqual(checkToolAccess("Write", { file_path: path.join(mem, "new-note.md"), content: "x" }, policy), { action: "allow" });
  assert.deepEqual(checkToolAccess("Edit", { file_path: path.join(mem, "MEMORY.md"), old_string: "a", new_string: "b" }, policy), { action: "allow" });
  assert.match(checkToolAccess("Read", { file_path: path.join(mem, "sub", "x.md") }, policy).reason, /바로 아래의 \.md/);
  assert.match(checkToolAccess("Write", { file_path: path.join(mem, "notes.txt"), content: "x" }, policy).reason, /바로 아래의 \.md/);
  assert.equal(checkToolAccess("Read", { file_path: path.join(mem, "sub", "x.md") }, policy).action, "deny");
  // 기억이 꺼진 역할(리뷰어·중재자)은 기억 폴더도 작업 폴더 밖으로 본다
  const noMem = policyFor(ws, { workspace: { ...workspace, memoryEnabled: false } });
  assert.equal(checkToolAccess("Read", { file_path: path.join(mem, "MEMORY.md") }, noMem).action, "deny");

  // glob 정규식: **는 여러 폴더, *는 한 폴더 안
  assert.equal(globToRegExp("**/*.js", "i").test("src/a/b.js"), true);
  assert.equal(globToRegExp("**/*.js", "i").test("a.js"), true);
  assert.equal(globToRegExp("src/*.js", "i").test("src/sub/a.js"), false);
  assert.equal(globToRegExp("*.env", "i").test("sub/.env"), false);
});

test("로컬 셸 규칙: 범위를 정한 규칙은 연결·리다이렉트를 거부하고, 승인으로만 연다", () => {
  assert.equal(isAnyBashRule("Bash"), true);
  assert.equal(isAnyBashRule("Bash()"), true);
  assert.equal(isAnyBashRule("Bash(*)"), true);
  assert.equal(isAnyBashRule("Bash( * )"), true);
  assert.equal(isAnyBashRule("Bash(:*)"), true);
  assert.equal(isAnyBashRule("Bash(npm test *)"), false);

  assert.equal(bashAllowed("npm test", ["Bash(npm test)"]), true);
  assert.equal(bashAllowed("npm test -- --watch", ["Bash(npm test)"]), false);
  assert.equal(bashAllowed("npm test; rm -rf /", ["Bash(npm test)"]), false);
  assert.equal(bashAllowed("git diff", ["Bash(git diff *)"]), true);
  assert.equal(bashAllowed("git diff HEAD", ["Bash(git diff *)"]), true);
  assert.equal(bashAllowed("git status", ["Bash(git diff *)"]), false);
  for (const bad of ["git diff; whoami", "git diff && whoami", "git diff || whoami", "git diff | cat", "git diff > out.txt", "git diff < in.txt", "git diff $(whoami)", "git diff `whoami`", "git diff\necho hi"]) {
    assert.equal(bashAllowed(bad, ["Bash(git diff *)"]), false, bad);
  }
  // ':*' 규칙과 범위 없는 Bash 규칙
  assert.equal(bashAllowed("npm run test", ["Bash(npm run:*)"]), true);
  assert.equal(bashAllowed("rm -rf /", ["Bash"]), true, "Bash(*)는 모든 명령 허용");
  assert.equal(bashAllowed("", ["Bash"]), false);

  const ws = mkdir("ws-bash");
  const rules = ["Bash(npm test *)"];
  const p = policyFor(ws, { bashRules: rules });
  assert.deepEqual(checkToolAccess("Bash", { command: "npm test" }, p), { action: "allow" });
  assert.equal(checkToolAccess("Bash", { command: "rm -rf /" }, p).action, "deny");
  assert.match(checkToolAccess("Bash", { command: "npm test; whoami" }, p).reason, /ALLOWED_TOOLS/);
  assert.equal(checkToolAccess("Bash", { command: "rm -rf /" }, policyFor(ws, { bashRules: rules, canAsk: true })).action, "ask");
  assert.equal(checkToolAccess("Bash", { command: "npm test" }, policyFor(ws, { bashRules: rules, permissionMode: "plan" })).action, "deny");
  assert.equal(checkToolAccess("Bash", { command: "  " }, p).action, "deny");
});

// ── 도구 실행 ─────────────────────────────────────────
test("로컬 도구 실행: 파일 쓰기·읽기·고치기와 이미지·바이너리 처리", async () => {
  const ws = mkdir("ws-tools");
  const deny = compileDenyRules("Read(./.env),Read(./**/.env),Edit(./**/.env)", ws);
  const ctx = { workingDir: ws, deny };

  const w = await executeTool("Write", { file_path: "sub/note.txt", content: "hello\nworld\nhello" }, ctx);
  assert.match(w, /Wrote sub\/note\.txt/);
  assert.equal(fs.readFileSync(path.join(ws, "sub", "note.txt"), "utf8"), "hello\nworld\nhello");
  assert.match(await executeTool("Write", { file_path: "sub", content: "x" }, ctx), /is a directory/);

  const r = await executeTool("Read", { file_path: "sub/note.txt" }, ctx);
  assert.equal(r, "1\thello\n2\tworld\n3\thello");
  const r2 = await executeTool("Read", { file_path: "sub/note.txt", offset: 2, limit: 1 }, ctx);
  assert.match(r2, /^2\tworld/);
  assert.match(r2, /1 more line/);
  assert.match(await executeTool("Read", { file_path: "missing.txt" }, ctx), /file not found/);
  assert.match(await executeTool("Read", { file_path: "sub" }, ctx), /is a directory/);
  assert.match(await executeTool("Read", { file_path: "sub/note.txt", offset: 99 }, ctx), /no lines at offset 99/);

  // 고치기: 여러 군데면 replace_all 없이는 거부하고, 바꾼 뒤에는 정확히 반영된다
  assert.match(await executeTool("Edit", { file_path: "sub/note.txt", old_string: "hello", new_string: "bye" }, ctx), /matches 2 places/);
  assert.match(await executeTool("Edit", { file_path: "sub/note.txt", old_string: "hello", new_string: "bye", replace_all: true }, ctx), /2 replacement\(s\)/);
  assert.equal(fs.readFileSync(path.join(ws, "sub", "note.txt"), "utf8"), "bye\nworld\nbye");
  assert.match(await executeTool("Edit", { file_path: "sub/note.txt", old_string: "nope", new_string: "x" }, ctx), /old_string was not found/);
  assert.match(await executeTool("Edit", { file_path: "sub/note.txt", old_string: "bye", new_string: "bye" }, ctx), /identical/);
  assert.match(await executeTool("Edit", { file_path: "missing.txt", old_string: "a", new_string: "b" }, ctx), /file not found/);

  // 바이너리 파일과 그림 파일
  fs.writeFileSync(path.join(ws, "bin.dat"), Buffer.from([0, 1, 2, 3, 0, 4]));
  assert.match(await executeTool("Read", { file_path: "bin.dat" }, ctx), /binary file/);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  writeFile(ws, "img.png", png);
  const img = await executeTool("Read", { file_path: "img.png" }, ctx);
  assert.equal(typeof img, "object");
  assert.match(img.output, /Image loaded: img\.png/);
  assert.match(img.image.dataUrl, /^data:image\/png;base64,/);
  assert.equal(img.image.label, "img.png");

  // 알 수 없는 도구
  assert.match(await executeTool("Nope", {}, ctx), /unknown tool/);
});

test("로컬 도구 실행: Glob·Grep은 비밀 파일을 건너뛰고 셸 명령을 실행한다", async () => {
  const ws = mkdir("ws-search");
  writeFile(ws, "a.txt", "hello world\nsecond line\n");
  writeFile(ws, "src/b.js", "console.log('hello');\n");
  writeFile(ws, "src/deep/c.txt", "hello again\n");
  writeFile(ws, ".env", "UNIQUE_SECRET_42=value\n");
  writeFile(ws, "sub/.env", "UNIQUE_SECRET_42=value2\n");
  const deny = compileDenyRules("Read(./.env),Read(./**/.env)", ws);
  const ctx = { workingDir: ws, deny };

  const g1 = await executeTool("Glob", { pattern: "**/*.txt" }, ctx);
  assert.match(g1, /a\.txt/);
  assert.match(g1, /src\/deep\/c\.txt/);
  assert.ok(!g1.includes(".env"), "DENY_RULES 파일은 목록에서 뺀다");
  const g2 = await executeTool("Glob", { pattern: "*.js" }, ctx);
  assert.equal(g2, "src/b.js", "슬래시 없는 패턴은 파일 이름 어디서나 맞는다");
  assert.equal(await executeTool("Glob", { pattern: "*.nope" }, ctx), "No files found.");
  assert.match(await executeTool("Glob", { pattern: "*", path: "no-such-dir" }, ctx), /path not found/);
  assert.equal((await executeTool("Glob", { pattern: ".env" }, ctx)).includes(".env"), false, "Grep/Glob도 막힌 파일은 보여주지 않는다");

  const gr = await executeTool("Grep", { pattern: "hello" }, ctx);
  assert.match(gr, /a\.txt:1: hello world/);
  assert.match(gr, /src\/b\.js:1: console\.log\('hello'\);/);
  assert.match(gr, /src\/deep\/c\.txt:1: hello again/);
  const files = await executeTool("Grep", { pattern: "hello", output_mode: "files_with_matches" }, ctx);
  assert.deepEqual(files.split(/\r?\n/).sort(), ["a.txt", "src/b.js", "src/deep/c.txt"]);
  const count = await executeTool("Grep", { pattern: "hello", output_mode: "count" }, ctx);
  assert.match(count, /a\.txt:1/);
  assert.match(count, /src\/deep\/c\.txt:1/);
  assert.match(await executeTool("Grep", { pattern: "HELLO", case_insensitive: true }, ctx), /hello world/);
  assert.match(await executeTool("Grep", { pattern: "hello", glob: "*.txt" }, ctx), /src\/deep\/c\.txt/);
  assert.ok(!(await executeTool("Grep", { pattern: "hello", glob: "*.txt" }, ctx)).includes("src/b.js"));
  assert.equal(await executeTool("Grep", { pattern: "UNIQUE_SECRET_42" }, ctx), "No matches found.", "막힌 파일 내용은 검색되지 않는다");
  assert.equal(await executeTool("Grep", { pattern: "UNIQUE_SECRET_42", path: ".env" }, ctx), "No matches found.");
  assert.match(await executeTool("Grep", { pattern: "[" }, ctx), /invalid regular expression/);
  assert.match(await executeTool("Grep", { pattern: "hello", path: "no-such" }, ctx), /path not found/);

  // 셸 명령: 이 PC의 node로 간단히 확인
  const out = await executeTool("Bash", { command: "node --version" }, ctx);
  assert.match(out, /Exit code: 0/);
  assert.ok(out.includes(process.version), out);
  assert.match(await executeTool("Bash", { command: `"${process.execPath}" -e "process.exit(3)"` }, ctx), /Exit code: 3/);
});

// ── 시스템 프롬프트 ───────────────────────────────────
test("로컬 시스템 프롬프트: 작업 폴더·역할·기억·지침을 담는다", () => {
  const base = buildLocalSystemPrompt({ workingDir: path.join(tmp, "ws-prompt"), now: new Date("2026-01-02T03:04:05Z"), timezone: "UTC" });
  assert.match(base, /Workspace root:/);
  assert.match(base, /ws-prompt/);
  assert.ok(!base.includes("read-only review/arbiter role"));
  assert.ok(!base.includes("[Current MEMORY.md]"));
  assert.ok(!base.includes("[Project instructions]"));

  const full = buildLocalSystemPrompt({
    workingDir: "C:/work/ws",
    readOnly: true,
    memoryEnabled: true,
    memoryDir: "C:/work/memory",
    memoryIndex: "- 선호: 짧게 답하기",
    memoryFiles: ["style.md", "project.md"],
    projectInstructions: "항상 한국어로 답해라",
    guide: "GUIDE-MARKER",
    now: new Date("2026-01-02T03:04:05Z"),
    timezone: "Invalid/Zone",
  });
  assert.match(full, /read-only review\/arbiter role/);
  assert.match(full, /C:\/work\/memory/);
  assert.match(full, /\[Current MEMORY\.md\]\n- 선호: 짧게 답하기/);
  assert.match(full, /Memory files: style\.md, project\.md/);
  assert.match(full, /\[Project instructions\]\n항상 한국어로 답해라/);
  assert.match(full, /GUIDE-MARKER/);
  assert.match(full, /2026-01-02T03:04:05\.000Z/, "알 수 없는 시간대는 ISO로 보여 준다");

  const emptyMem = buildLocalSystemPrompt({ workingDir: "C:/work/ws", memoryEnabled: true, memoryDir: "C:/work/memory" });
  assert.match(emptyMem, /\[Current MEMORY\.md\]\n\(empty\)/);
});

// ── 모델 실행 루프 ────────────────────────────────────
test("로컬 모델 실행: 도구 호출 → 도구 결과 → 최종 답변과 사용량을 집계한다", async () => {
  const ws = mkdir("ws-run");
  writeFile(ws, "a.txt", "hello world\n");
  const requests = [];
  const events = [];
  let n = 0;
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    requests.push({ url, opts, body });
    n += 1;
    if (n === 1) {
      return chatResponse(
        { role: "assistant", content: "파일을 확인할게요.", tool_calls: [toolCall("call_1", "Read", { file_path: "a.txt" })] },
        { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 40 } },
      );
    }
    return chatResponse({ role: "assistant", content: "답: hello world" }, { prompt_tokens: 150, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 0 } });
  };
  const res = await runLocalAgent({
    connection: { baseUrl: "http://127.0.0.1:8080", apiKey: "secret-key", model: "qwen4" },
    messages: [{ role: "system", content: "sys" }, { role: "user", content: "읽어줘" }],
    toolSpec: "Read,Glob,Grep",
    workspace: { workingDir: ws },
    onEvent: (ev) => events.push(ev),
    fetchImpl,
  });

  assert.equal(res.ok, true);
  assert.equal(res.text, "답: hello world");
  assert.equal(res.stopReason, "stop");
  assert.equal(res.turns, 2);
  assert.deepEqual(res.denied, []);
  assert.equal(res.error, null);

  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "http://127.0.0.1:8080/v1/chat/completions");
  assert.equal(requests[0].opts.method, "POST");
  assert.equal(requests[0].opts.headers.Authorization, "Bearer secret-key");
  assert.equal(requests[0].body.model, "qwen4");
  assert.equal(requests[0].body.tool_choice, "auto");
  assert.equal(requests[0].body.tools.length, 3);
  assert.deepEqual(requests[0].body.messages.map((m) => m.role), ["system", "user"]);
  // 두 번째 호출에는 도우미의 도구 결과가 들어 있다
  const toolMsg = requests[1].body.messages.find((m) => m.role === "tool");
  assert.equal(toolMsg.tool_call_id, "call_1");
  assert.match(toolMsg.content, /hello world/);
  assert.equal(requests[1].body.messages[2].role, "assistant");
  assert.equal(requests[1].body.messages[2].tool_calls[0].function.name, "Read");

  // 사용량: 캐시에 있던 입력은 빼고 세고, 캐시 적중은 따로 센다
  assert.equal(res.usage.input_tokens, 60 + 150);
  assert.equal(res.usage.output_tokens, 15);
  assert.equal(res.usage.cache_read_input_tokens, 40);
  assert.equal(res.usage.cache_creation_input_tokens, 0);
  assert.equal(res.usage.iterations.length, 2);
  assert.deepEqual(res.usage.iterations[0], { input_tokens: 60, cache_read_input_tokens: 40, cache_creation_input_tokens: 0 });
  assert.equal(res.usage.turns, 2);

  // 돌려주는 대화에는 최종 답변까지 들어 있다
  assert.deepEqual(res.messages.map((m) => m.role), ["system", "user", "assistant", "tool", "assistant"]);
  assert.equal(res.messages.at(-1).content, "답: hello world");

  assert.deepEqual(events.map((e) => e.type), ["text", "tool_start", "tool_result", "text"]);
  assert.equal(events[1].name, "Read");
  assert.equal(events[2].ok, true);
  assert.match(events[2].output, /hello world/);
});

test("로컬 모델 실행: 파일 쓰기는 승인이 있어야 하고, 거부하면 거부된 도구로 남는다", async () => {
  const ws = mkdir("ws-approval");
  const run = async ({ approve, permissionMode = "default", canAsk = true, toolSpec = "Write" }) => {
    let n = 0;
    const requests = [];
    const events = [];
    const fetchImpl = async (_url, opts) => {
      requests.push(JSON.parse(opts.body));
      n += 1;
      if (n === 1) {
        return chatResponse({ role: "assistant", content: "", tool_calls: [toolCall("w1", "Write", { file_path: "out.txt", content: "written" })] }, { prompt_tokens: 10, completion_tokens: 2 });
      }
      return chatResponse({ role: "assistant", content: "끝" }, { prompt_tokens: 20, completion_tokens: 1 });
    };
    const res = await runLocalAgent({
      connection: { baseUrl: "http://127.0.0.1:8080/v1", model: "qwen4" },
      messages: [{ role: "system", content: "s" }, { role: "user", content: "써줘" }],
      toolSpec,
      permissionMode,
      canAsk,
      workspace: { workingDir: ws },
      approve,
      onEvent: (ev) => events.push(ev),
      fetchImpl,
    });
    return { res, requests, events };
  };

  // 승인하면 쓴다
  const calls = [];
  const a = await run({ approve: async (name, input) => { calls.push({ name, input }); return { allow: true }; } });
  assert.equal(a.res.ok, true);
  assert.equal(fs.readFileSync(path.join(ws, "out.txt"), "utf8"), "written");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "Write");
  assert.equal(calls[0].input.file_path, "out.txt");
  assert.equal(a.events.find((e) => e.type === "tool_result").ok, true);
  assert.deepEqual(a.res.denied, []);

  // 거부하면 파일을 만들지 않고, 모델에게 거부 사유를 알려 준다
  fs.rmSync(path.join(ws, "out.txt"));
  const b = await run({ approve: async () => ({ allow: false, message: "사용자가 거부했어요" }) });
  assert.equal(b.res.ok, true, "도구가 거부돼도 모델의 최종 답변은 돌려준다");
  assert.equal(fs.existsSync(path.join(ws, "out.txt")), false);
  assert.deepEqual(b.res.denied, ["Write"]);
  const deniedMsg = b.requests[1].messages.find((m) => m.role === "tool");
  assert.match(deniedMsg.content, /사용자가 거부했어요/);
  assert.equal(b.events.find((e) => e.type === "tool_result").ok, false);

  // 승인할 사람이 없으면 묻지 않고 거부한다
  let asked = false;
  const c = await run({ approve: async () => { asked = true; return { allow: true }; }, canAsk: false });
  assert.equal(asked, false);
  assert.deepEqual(c.res.denied, ["Write"]);
  assert.equal(fs.existsSync(path.join(ws, "out.txt")), false);
  assert.match(c.requests[1].messages.find((m) => m.role === "tool").content, /PERMISSION_MODE=default/);
});

test("로컬 모델 실행: DENY_RULES 파일은 읽지 않고 내용을 모델에게 넘기지 않는다", async () => {
  const ws = mkdir("ws-deny");
  writeFile(ws, ".env", "TOP_SECRET_VALUE_99\n");
  const requests = [];
  let n = 0;
  const events = [];
  const res = await runLocalAgent({
    connection: { baseUrl: "http://127.0.0.1:8080/v1", model: "qwen4" },
    messages: [{ role: "system", content: "s" }, { role: "user", content: ".env 읽어줘" }],
    toolSpec: "Read",
    workspace: { workingDir: ws, denyText: "Read(./.env),Edit(./.env)" },
    onEvent: (ev) => events.push(ev),
    fetchImpl: async (_url, opts) => {
      requests.push(JSON.parse(opts.body));
      n += 1;
      if (n === 1) return chatResponse({ role: "assistant", content: "", tool_calls: [toolCall("r1", "Read", { file_path: ".env" })] }, { prompt_tokens: 10, completion_tokens: 2 });
      return chatResponse({ role: "assistant", content: "읽을 수 없어요" }, { prompt_tokens: 20, completion_tokens: 2 });
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.text, "읽을 수 없어요");
  assert.deepEqual(res.denied, ["Read"]);
  const toolMsg = requests[1].messages.find((m) => m.role === "tool");
  assert.match(toolMsg.content, /DENY_RULES/);
  assert.ok(!JSON.stringify(requests).includes("TOP_SECRET_VALUE_99"), "막힌 파일 내용이 요청에 실리지 않는다");
  assert.ok(!JSON.stringify(res).includes("TOP_SECRET_VALUE_99"));
  assert.equal(events.find((e) => e.type === "tool_result").ok, false);
});

test("로컬 모델 실행: 최대 턴, 중단, 연결·HTTP·응답 오류를 구분해 돌려준다", async () => {
  const ws = mkdir("ws-limits");
  writeFile(ws, "a.txt", "a\n");
  const base = {
    connection: { baseUrl: "http://127.0.0.1:8080/v1", model: "qwen4" },
    messages: [{ role: "system", content: "s" }, { role: "user", content: "u" }],
    toolSpec: "Read",
    workspace: { workingDir: ws },
  };

  // 최대 턴에 걸리면 마지막 답변과 대화를 그대로 돌려준다
  let calls = 0;
  const maxed = await runLocalAgent({
    ...base,
    limits: { maxTurns: 2 },
    fetchImpl: async () => {
      calls += 1;
      return chatResponse({ role: "assistant", content: `턴 ${calls}`, tool_calls: [toolCall(`c${calls}`, "Read", { file_path: "a.txt" })] }, { prompt_tokens: 5, completion_tokens: 1 });
    },
  });
  assert.equal(maxed.ok, false);
  assert.equal(maxed.stopReason, "max_turns");
  assert.equal(maxed.turns, 2);
  assert.equal(calls, 2);
  assert.equal(maxed.text, "턴 2");
  assert.equal(maxed.usage.turns, 2);

  // 이미 중단된 신호면 서버를 부르지 않는다
  const ac = new AbortController();
  ac.abort("cancelled");
  let touched = false;
  const preAborted = await runLocalAgent({
    ...base,
    signal: ac.signal,
    fetchImpl: async () => { touched = true; throw new Error("부르면 안 됨"); },
  });
  assert.equal(touched, false);
  assert.equal(preAborted.ok, false);
  assert.equal(preAborted.stopReason, "aborted");
  assert.equal(preAborted.errorType, "cancelled");

  // 응답을 기다리는 도중 중단하면 AbortError로 끝난다
  const ac2 = new AbortController();
  const midAbort = await runLocalAgent({
    ...base,
    signal: ac2.signal,
    fetchImpl: (_url, opts) =>
      new Promise((_resolve, reject) => {
        opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
        setTimeout(() => ac2.abort("user-cancel"), 5);
      }),
  });
  assert.equal(midAbort.ok, false);
  assert.equal(midAbort.stopReason, "aborted");
  assert.equal(midAbort.errorType, "user-cancel");

  // 연결 실패
  const offline = await runLocalAgent({
    ...base,
    fetchImpl: async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); },
  });
  assert.equal(offline.ok, false);
  assert.equal(offline.errorType, "network");
  assert.match(offline.error, /ECONNREFUSED/);
  assert.match(offline.error, /http:\/\/127\.0\.0\.1:8080\/v1\/chat\/completions/);

  // HTTP 오류: 서버가 준 이유를 보여 준다
  const httpErr = await runLocalAgent({
    ...base,
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => JSON.stringify({ error: { message: "model is loading" } }) }),
  });
  assert.equal(httpErr.ok, false);
  assert.equal(httpErr.errorType, "http");
  assert.equal(httpErr.status, 503);
  assert.equal(httpErr.error, "HTTP 503: model is loading");

  // JSON이 아닌 응답
  const badJson = await runLocalAgent({ ...base, fetchImpl: async () => ({ ok: true, status: 200, text: async () => "<html>oops</html>" }) });
  assert.equal(badJson.ok, false);
  assert.equal(badJson.errorType, "invalid_response");
  assert.match(badJson.error, /JSON/);

  // choices[0].message가 없는 응답
  const noChoice = await runLocalAgent({ ...base, fetchImpl: async () => jsonResponse({ choices: [] }) });
  assert.equal(noChoice.ok, false);
  assert.equal(noChoice.errorType, "invalid_response");

  // 도구 인자가 JSON이 아니면 모델에게 오류를 돌려주고 계속한다
  let n = 0;
  const requests = [];
  const badArgs = await runLocalAgent({
    ...base,
    fetchImpl: async (_url, opts) => {
      requests.push(JSON.parse(opts.body));
      n += 1;
      if (n === 1) return chatResponse({ role: "assistant", content: "", tool_calls: [toolCall("bad", "Read", "{not json")] });
      return chatResponse({ role: "assistant", content: "다시 시도했어요" });
    },
  });
  assert.equal(badArgs.ok, true);
  assert.equal(badArgs.text, "다시 시도했어요");
  assert.deepEqual(badArgs.denied, []);
  const errMsg = requests[1].messages.find((m) => m.role === "tool");
  assert.match(errMsg.content, /invalid tool arguments/);
  assert.equal(requests[0].tools.length, 1);
});

// ── 로컬 모드 봇 설정 ─────────────────────────────────
const repo = path.resolve(import.meta.dirname, "..");
const botDir = path.join(tmp, "bot-copy");
fs.mkdirSync(botDir);
for (const f of ["bot.js", "security.js", "remote.js", "local-agent.js", "ui.js", "version.js", "package.json"]) {
  fs.copyFileSync(path.join(repo, f), path.join(botDir, f));
}
const NAMES = fs
  .readFileSync(path.join(repo, ".env.example"), "utf8")
  .split(/\r?\n/)
  .map((l) => /^#?\s?([A-Z][A-Z0-9_]+)=/.exec(l)?.[1])
  .filter(Boolean);
mkdir("ws-bot");
mkdir("memory-bot");
function loadLocalBot(more = {}) {
  const env = { ...process.env };
  for (const k of [...NAMES, "NODE_TEST_CONTEXT"]) delete env[k];
  Object.assign(env, {
    DISCORD_BOT_TOKEN: "test-token",
    ALLOWED_USER_IDS: "1",
    AGENT_BACKEND: "local",
    LOCAL_BASE_URL: "http://127.0.0.1:8080",
    LOCAL_MODEL: "qwen4",
    LOCAL_CONTEXT_WINDOW: "262144",
    LOCAL_MEMORY_DIR: path.join(tmp, "memory-bot"),
    WORKING_DIR: path.join(tmp, "ws-bot"),
    STATE_DIR: path.join(tmp, "state-bot"),
    ...more,
  });
  const code =
    `const b = await import(${JSON.stringify(pathToFileURL(path.join(botDir, "bot.js")).href)});` +
    `console.log("REPORT " + JSON.stringify({ backend: b.AGENT_BACKEND, status: String(b.statusReport("x")), settings: b.settingsSummary(), slash: b.slashCommands() }));` +
    "process.exit(0);";
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: tmp, env, encoding: "utf8", windowsHide: true, timeout: 60_000 });
  const line = (r.stdout || "").split(/\r?\n/).find((l) => l.startsWith("REPORT "));
  return { status: r.status, out: `${r.stdout || ""}${r.stderr || ""}`, info: line ? JSON.parse(line.slice(7)) : null };
}

test("로컬 모드 봇: Claude 없이 켜지고 상태·설정·슬래시 명령에 로컬 모델을 보여 준다", () => {
  const r = loadLocalBot({ CLAUDE_BIN: path.join(tmp, "no-such-claude") });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.info.backend, "local");
  assert.match(r.info.status, /로컬 `qwen4` \(모든 역할 공통\) · 서버 `http:\/\/127\.0\.0\.1:8080\/v1` · 한 번에 읽는 양 262\.1k/);
  assert.match(r.info.status, /모델\*\* 로컬/);
  assert.ok(!r.info.status.includes("Claude Code"));
  assert.ok(r.info.settings.includes("에이전트         로컬 모델(qwen4) · 서버 http://127.0.0.1:8080/v1 · 한 번에 읽는 양 262144 토큰"), r.info.settings);
  assert.ok(!r.info.settings.includes("Claude Code"));

  const slash = Object.fromEntries(r.info.slash.map((c) => [c.name, c.description]));
  assert.equal(slash["작업"], "로컬 모델에게 일을 맡겨요 (그냥 메시지를 보내는 것과 같아요)");
  assert.equal(slash["사용량"], "오늘과 최근 며칠의 모델 사용량을 보여줘요");
});

test("로컬 모드 봇: 잘못된 로컬 설정과 샌드박스 조합은 켜지 않고 이유를 알려 준다", () => {
  // 지원하지 않는 도구는 경고만 하고 나머지로 켠다
  const warned = loadLocalBot({ ALLOWED_TOOLS: "Read,TaskCreate,WebSearch" });
  assert.equal(warned.status, 0, warned.out);
  assert.match(warned.out, /로컬 에이전트는 TaskCreate, WebSearch 도구를 지원하지 않아 무시합니다/);

  // 샌드박스는 Claude Code 전용
  const sandbox = loadLocalBot({ SANDBOX: "true" });
  assert.equal(sandbox.status, 1, sandbox.out);
  assert.match(sandbox.out, /SANDBOX=true는 Claude Code 백엔드에서만/);
  assert.match(sandbox.out, /ALLOWED_TOOLS와 APPROVALS/);

  // 잘못된 주소·백엔드 이름
  const badUrl = loadLocalBot({ LOCAL_BASE_URL: "ftp://127.0.0.1:8080" });
  assert.equal(badUrl.status, 1, badUrl.out);
  assert.match(badUrl.out, /LOCAL_BASE_URL/);
  const badBackend = loadLocalBot({ AGENT_BACKEND: "locl" });
  assert.equal(badBackend.status, 1, badBackend.out);
  assert.match(badBackend.out, /AGENT_BACKEND/);
  assert.match(badBackend.out, /claude, local/);

  // 작업 폴더가 봇 폴더와 같으면 거부 (로컬에서도 .env·상태 보호)
  const sameDir = loadLocalBot({ WORKING_DIR: botDir, STATE_DIR: path.join(tmp, "state-bot") });
  assert.equal(sameDir.status, 1, sameDir.out);
  assert.match(sameDir.out, /WORKING_DIR/);
});
