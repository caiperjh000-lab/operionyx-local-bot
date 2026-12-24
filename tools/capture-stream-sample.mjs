// 실제 Claude Code의 스트림 출력을 채집하는 수동 도구 (OPX 0-2b). 시험은 이 도구로 실제 Claude를 부르지 않는다.
// 사람이 직접, 미리 승인을 받은 뒤에만 돌린다: 실제 Claude 호출은 구독 사용량을 쓴다 (실제 봇과 같은 한도).
// 모든 실행은 임시 폴더에서, 가장 가벼운 모델(--model haiku)과 실행당 금액 상한(--max-budget-usd 0.05)으로 한다.
//
// 쓰는 법:
//   node tools/capture-stream-sample.mjs --list                       채집할 경우의 목록 (아무것도 실행하지 않음)
//   node tools/capture-stream-sample.mjs <경우...|all> --out <폴더>     채집 (all = 이 PC에서 돌리는 12개. nologin은 자동 확인에서만)
//        --dry-run           실행하지 않고 넘길 인자만 보여 준다
//        --report <파일>     정리한 줄의 모양과 남은 개인 정보 검사 결과를 그 파일 끝에 덧붙인다 (자동 확인의 작업 요약)
//   <폴더>에는 원본(*.raw.jsonl · *.stderr.txt — 이 PC의 정보가 들어 있다)과 정리한 것(*.jsonl · *.stderr.sanitized.txt)이 생긴다.
//   원본은 저장소 밖에만 둔다: 저장소 안의 폴더는 거부한다. 정리한 것도 사용자에게 보여 드리고 답을 받은 뒤에만 저장소로 옮긴다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { newContext, sanitizeLines, sanitizeStderr, sampleProblems, shapeOf } from "./sanitize-stream.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODEL = "haiku";
const BUDGET = "0.05";
const STREAM = ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];
// 봇이 오너를 띄울 때와 같은 모양의 인자 (test/fixtures/argv-golden.json의 '진행 표시 있음/work'). 글 내용만 짧게 바꿨다.
const BOT_OWNER = [
  "--permission-mode", "acceptEdits", "--permission-prompts", "none", "--max-turns", "30",
  "--tools", "Read,Edit,Write,Glob,Grep", "--strict-mcp-config", "--no-chrome",
  "--disallowedTools", "Read(./.env),Edit(./.env),Write(./.env)",
  "--append-system-prompt", "작업이 끝나면 한 줄로 보고해라.",
];
// 할 일 목록 도구: 이 버전부터 TodoWrite는 기본으로 꺼져 있고 이 넷으로 바뀌었다 (--tools에 적으면 켜진다)
const TASK_TOOLS = "Read,TaskCreate,TaskGet,TaskList,TaskUpdate";
// 04 · 05는 echo 같은 읽기 전용 명령을 쓰면 안 된다: Claude Code가 묻지 않고 바로 허용해서 거부 · 승인 요청이 생기지 않는다
const QUIET = ["--permission-mode", "default", "--permission-prompts", "none", "--strict-mcp-config", "--no-chrome"];

// 경우: args(모델 · 금액 상한 앞의 인자), prompt, files(작업 폴더에 미리 만들 파일),
//       answer(승인 요청에 차례로 할 답: { allow: { tool, command } }은 도구와 명령이 그것과 똑같을 때만 허용, 그 밖에는 모두 거부),
//       stream(입력도 stream-json으로 줄지), resumeFrom(그 경우의 대화를 이어 감), ciOnly(자동 확인에서만)
export const CASES = {
  "01-text-only": { about: "도구 없이 답만", stream: true, args: [...STREAM, ...QUIET, "--tools", ""], prompt: "도구를 쓰지 말고 '안녕하세요'라고만 답해." },
  "02-read-file": { about: "파일 하나 읽기", stream: true, files: { "a.txt": "첫 줄\n둘째 줄\n" }, args: [...STREAM, ...QUIET, "--tools", "Read", "--allowedTools", "Read"], prompt: "a.txt를 읽고 첫 줄만 그대로 말해." },
  "03-write-file": { about: "파일 하나 만들기", stream: true, args: [...STREAM, "--permission-mode", "acceptEdits", "--permission-prompts", "none", "--strict-mcp-config", "--no-chrome", "--tools", "Write"], prompt: "b.txt 파일을 만들고 내용은 '확인' 한 단어만 써." },
  "04-denied-tool": { about: "허용되지 않은 도구를 쓰려다 거부됨", stream: true, args: [...STREAM, ...QUIET, "--tools", "Bash"], prompt: "Bash 도구로 'mkdir d'를 실행해 봐. 거부되면 다시 시도하지 말고 그렇다고만 말해." },
  "05-approval": { about: "승인 요청이 오고 허용 · 거부로 답함", stream: true, answer: [{ allow: { tool: "Bash", command: "mkdir one" } }, "deny"], args: [...STREAM, "--permission-mode", "default", "--permission-prompts", "host", "--permission-prompt-tool", "stdio", "--strict-mcp-config", "--no-chrome", "--tools", "Bash"], prompt: "Bash 도구로 'mkdir one'을 실행하고, 그다음 'mkdir two'를 실행해. 거부되면 다시 시도하지 말고 결과만 말해." },
  "06-max-turns": { about: "최대 턴에 걸림", stream: true, files: { "a.txt": "a\n", "b.txt": "b\n" }, args: [...STREAM, ...QUIET, "--tools", "Read", "--allowedTools", "Read", "--max-turns", "1"], prompt: "a.txt를 읽고, 그다음 b.txt를 읽은 뒤, 두 파일의 내용을 말해." },
  "07-missing-session": { about: "없는 대화를 이어가려 함", stream: true, args: [...STREAM, ...QUIET, "--tools", "", "--resume", "00000000-0000-4000-8000-000000000000"], prompt: "안녕" },
  "08-unknown-option": { about: "모르는 옵션", stream: true, args: [...STREAM, ...QUIET, "--no-such-option-for-test"], prompt: "안녕" },
  "09-todo-list": { about: "여러 단계짜리 요청 (Claude가 스스로 적는 할 일 목록의 도구 이름과 모양)", stream: true, files: { "a.txt": "a\n" }, args: [...STREAM, ...QUIET, "--tools", TASK_TOOLS, "--allowedTools", TASK_TOOLS], prompt: "먼저 TaskCreate 도구로 세 단계(읽기, 세기, 보고)를 할 일로 적은 뒤, a.txt를 읽고 글자 수를 세어 보고해." },
  "10-nologin": { about: "로그인 안 됨 (자동 확인의 기계에서만)", stream: true, ciOnly: true, args: [...STREAM, ...QUIET, "--tools", ""], prompt: "안녕" },
  "11-bot-new": { about: "봇과 같은 인자로 새 대화 (이어가기 한 쌍의 첫째)", stream: true, args: [...STREAM, ...BOT_OWNER], prompt: "도구를 쓰지 말고 숫자 1만 답해." },
  "12-bot-resume": { about: "11의 대화를 이어 감 (금액 · 모델별 사용량이 대화 누계인지)", stream: true, resumeFrom: "11-bot-new", args: [...STREAM, ...BOT_OWNER], prompt: "도구를 쓰지 말고 숫자 2만 답해." },
  "13-bot-json": { about: "한 번에 받는 방식 (진행 표시를 끈 실행 · 요약 실행의 모양), 11의 대화를 이어 감", stream: false, resumeFrom: "11-bot-new", args: ["--output-format", "json", ...BOT_OWNER], prompt: "도구를 쓰지 말고 숫자 3만 답해." },
};
export const LOCAL_CASES = Object.keys(CASES).filter((k) => !CASES[k].ciOnly);

/** 그 경우에 넘길 인자 전체 (resume은 채집할 때 앞 경우의 대화 번호로 채운다) */
export function argvFor(name, session = "<앞 경우의 대화 번호>") {
  const c = CASES[name];
  return ["-p", ...c.args, ...(c.resumeFrom ? ["--resume", session] : []), "--model", MODEL, "--max-budget-usd", BUDGET];
}

// 아직 없는 폴더도, 있는 데까지는 실제 경로(링크 · 정션을 따라간 곳)로 바꿔서 본다
function realish(p) {
  const abs = path.resolve(p);
  for (let cur = abs, rest = ""; ; rest = path.join(path.basename(cur), rest), cur = path.dirname(cur)) {
    if (fs.existsSync(cur)) return path.join(fs.realpathSync.native(cur), rest);
    if (path.dirname(cur) === cur) return abs;
  }
}
function inside(child, parent) {
  const rel = path.relative(realish(parent), realish(child));
  const win = process.platform === "win32";
  const r = win ? rel.toLowerCase() : rel;
  return r === "" || (r !== ".." && !r.startsWith(".." + path.sep) && !path.isAbsolute(r));
}

// 그 프로세스와 그것이 띄운 프로세스까지 끝낸다 (윈도우는 taskkill /T, 그 밖은 프로세스 그룹)
function killTree(child) {
  if (process.platform === "win32") {
    spawnSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
  }
}

function runOne(name, argv, { bin, work, onSession }) {
  const c = CASES[name];
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY; // 구독 대신 API로 과금되지 않게 (봇과 같음)
    if (c.ciOnly) env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "capture-nologin-")); // 로그인 정보가 없는 설정 폴더
    const child = spawn(bin, argv, { cwd: work, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
    const out = [], err = [];
    let pending = "";
    const answers = [...(c.answer || [])];
    const timer = setTimeout(() => killTree(child), 180_000);
    child.stdout.on("data", (d) => {
      out.push(d);
      if (!c.stream) return;
      pending += d.toString("utf8");
      let nl;
      while ((nl = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, nl).trim();
        pending = pending.slice(nl + 1);
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        if (ev.type === "system" && ev.subtype === "init") onSession?.(ev.session_id);
        if (ev.type === "control_request") {
          const want = (answers.shift() || "deny").allow;
          const rq = ev.request || {};
          const allow = Boolean(want) && rq.subtype === "can_use_tool" && rq.tool_name === want.tool && rq.input?.command === want.command;
          const response = allow ? { behavior: "allow", updatedInput: ev.request?.input || {} } : { behavior: "deny", message: "채집 도구가 거부함" };
          child.stdin.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: ev.request_id, response } }) + "\n");
        }
        if (ev.type === "result") child.stdin.end();
      }
    });
    child.stderr.on("data", (d) => err.push(d));
    child.stdin.on("error", () => {});
    child.on("error", (e) => err.push(Buffer.from(String(e.message))));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    });
    if (c.stream) child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: c.prompt } }) + "\n");
    else child.stdin.end(c.prompt);
  });
}

async function main(args) {
  if (args.includes("--list") || !args.length) {
    for (const [k, c] of Object.entries(CASES)) console.log(`${k}  ${c.about}${c.ciOnly ? " (자동 확인에서만)" : ""}`);
    if (!args.length) console.log("\n쓰는 법: node tools/capture-stream-sample.mjs <경우...|all> --out <저장소 밖의 폴더> [--dry-run] [--report <파일>]");
    return 0;
  }
  const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const out = opt("--out");
  const report = opt("--report");
  const flags = new Set(["--out", "--report"]);
  const names = args.filter((a, i) => !a.startsWith("--") && !flags.has(args[i - 1]));
  const list = names.includes("all") ? LOCAL_CASES : names;
  const unknown = list.filter((n) => !CASES[n]);
  if (unknown.length) return fail(`모르는 경우: ${unknown.join(", ")} (--list로 목록을 보세요)`);
  if (!out) return fail("--out <폴더>를 주세요. 원본에는 이 PC의 정보가 들어 있으므로 저장소 밖의 폴더여야 합니다.");
  if (inside(path.resolve(out), REPO)) return fail("--out이 저장소 안입니다. 원본은 저장소 밖에만 둡니다.");
  if (fs.existsSync(out) && (!fs.lstatSync(out).isDirectory() || fs.readdirSync(out).length)) return fail("--out은 새 폴더나 빈 폴더여야 합니다 (있던 파일이나 링크에 원본을 쓰지 않으려고).");
  for (const n of list) if (CASES[n].ciOnly && process.env.CI !== "true") return fail(`${n}은(는) 자동 확인(CI)에서만 돌립니다. 이 PC는 로그인되어 있어 실제 사용량을 씁니다.`);
  for (const n of list) {
    const from = CASES[n].resumeFrom;
    if (from && !list.includes(from)) return fail(`${n}은(는) ${from}의 대화를 이어 가므로 함께 골라야 합니다.`);
  }

  if (args.includes("--dry-run")) {
    for (const n of list) console.log(`${n}: claude ${argvFor(n).map((a) => (/[\s'"]|^$/.test(a) ? JSON.stringify(a) : a)).join(" ")}`);
    return 0;
  }

  const bin = process.env.CLAUDE_BIN || "claude";
  fs.mkdirSync(out, { recursive: true });
  const put = (name, text) => fs.writeFileSync(path.join(out, name), text, { flag: "wx" }); // 새 파일로만
  const sessions = {};
  const ctxFor = {}; // 이어 가는 경우는 같은 자리 표시를 쓰도록 정리 상태를 함께 쓴다
  const lines = [];
  let leaked = false;
  for (const n of list) {
    const c = CASES[n];
    const work = c.resumeFrom ? ctxFor[c.resumeFrom].work : fs.mkdtempSync(path.join(os.tmpdir(), "capture-stream-"));
    for (const [f, text] of Object.entries(c.files || {})) fs.writeFileSync(path.join(work, f), text);
    const argv = argvFor(n, sessions[c.resumeFrom]);
    console.log(`▶ ${n}: ${c.about}`);
    const r = await runOne(n, argv, { bin, work, onSession: (id) => (sessions[n] ??= id) });
    if (!c.stream) {
      try {
        sessions[n] ??= JSON.parse(r.stdout).session_id;
      } catch {}
    }
    const ctx = c.resumeFrom ? ctxFor[c.resumeFrom].ctx : newContext({ work });
    ctxFor[n] = { work, ctx };
    put(`${n}.raw.jsonl`, r.stdout);
    put(`${n}.stderr.txt`, r.stderr);
    const clean = sanitizeLines(r.stdout, { ctx });
    const cleanErr = r.stderr.trim() ? sanitizeStderr(r.stderr, { ctx }) : "";
    put(`${n}.jsonl`, clean);
    if (cleanErr) put(`${n}.stderr.sanitized.txt`, cleanErr);
    const problems = sampleProblems(clean + cleanErr);
    if (problems.length) leaked = true;
    console.log(`  끝난 값 ${r.code} · 출력 ${r.stdout.split("\n").filter(Boolean).length}줄 · ${problems.length ? `✖ ${problems.join(" / ")}` : "✔ 남은 개인 정보 없음"}`);
    lines.push(`### ${n} — ${c.about}`, `끝난 값 ${r.code} · ${problems.length ? `✖ ${problems.join(" / ")}` : "✔ 남은 개인 정보 없음"}`, "```");
    for (const l of clean.split("\n").filter(Boolean)) {
      try {
        const ev = JSON.parse(l);
        lines.push(`[${ev.type}${ev.subtype ? `/${ev.subtype}` : ""}] ${shapeOf(ev).split("\n").join(" · ")}`);
      } catch {
        lines.push(l);
      }
    }
    if (cleanErr) lines.push(`(오류 출력) ${cleanErr.trim().split("\n").join(" | ")}`);
    lines.push("```", "");
  }
  if (report) {
    // 정리한 것에서도 개인 정보로 보이는 것이 나오면, 모양도 싣지 않는다 (칸 이름에 섞여 있을 수 있다)
    const body = leaked ? ["정리한 출력에서 개인 정보로 보이는 것이 나와 모양을 싣지 않습니다. 원본은 이 기계의 임시 폴더에만 있습니다."] : lines;
    fs.appendFileSync(report, ["## 실제 Claude Code의 출력 모양 (정리한 것)", "", ...body].join("\n") + "\n");
  }
  return leaked ? 1 : 0;
}

function fail(msg) {
  console.error(msg);
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
