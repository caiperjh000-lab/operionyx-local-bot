#!/usr/bin/env node
// 대본대로 답하는 가짜 Claude. 검토·중재 흐름을 Claude 사용량 없이, 매번 같은 결과로 시험할 때 쓴다.
//
// FAKE_SCRIPT : 대본 JSON 파일. { "owner": [단계...], "review": [...], "arbiter": [...], "verify": [...] }
//               단계 = { "text": "답변", "write": { "파일 이름": "내용" } }  (write는 작업 폴더에 파일을 쓴다)
//               역할마다 차례로 하나씩 꺼내 쓰고, 다 쓰면 마지막 단계를 되풀이한다.
//               고장을 흉내 내는 단계 (실패 문구 시험에 쓴다):
//                 "result": { ... }            결과 줄에 덮어쓸 값. 예: { "subtype": "error_max_turns" }, { "is_error": true }
//                 "exit": 3, "stderr": "글"    답하지 않고, 오류 글을 남긴 뒤 그 값으로 끝난다
//                 "hang": true                 답하지 않고 기다린다 (봇이 멈출 때까지. 그래도 1분 뒤에는 스스로 끝난다)
//               표준 입력이 언제 닫히는지 보는 단계:
//                 "watchStdin": 5000           첫 줄을 받고 1.5초 기다린 뒤 답하고, 표준 입력이 닫힐 때까지 그 시간(밀리초)만큼 기다려
//                                              본 것을 FAKE_STATE의 stdin-watch.json에 적고 끝난다
// FAKE_STATE  : 몇 번째 차례인지와 호출 기록(calls.jsonl)을 남기는 폴더
//               기록 한 줄 = { role, n, tools, allowed, denied, mode,   ← 인자에서 뽑은 값 몇 가지
//                              argv: 받은 인자 전체 (순서 그대로),
//                              env: 받은 환경변수의 이름들 (값은 적지 않는다),
//                              stdin: { bytes: 표준 입력으로 받은 바이트 수, sha256: 그 지문 } }
// FAKE_NEEDLE : (선택) 이 글자가 어디에 들어 있었는지도 기록에 적는다
//               → needle: { argv: 인자에 있었는지, env: 값에 그것이 든 환경변수의 이름들, stdin: 표준 입력에 있었는지 }
//
// 역할은 봇이 넘긴 지시문의 첫머리로 알아낸다 (bot.js의 reviewPrompt, arbiterPrompt, verifyPrompt).
// 윈도우에서는 스크립트를 바로 실행할 수 없어서, 시험이 이것을 실행 파일(.exe)로 묶어 쓴다.
const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");

const args = process.argv.slice(2);
const streamIn = args.includes("--input-format") && args[args.indexOf("--input-format") + 1] === "stream-json";

function roleOf(prompt) {
  const p = prompt.replace(/^\s*\[참고:[\s\S]*?\[참고 끝\]\s*/, "");
  if (p.startsWith("너는 코드 검토자(리뷰어)다")) return "review";
  if (p.startsWith("너는 중재자다. 네가 내린 FIX")) return "verify";
  if (p.startsWith("너는 중재자다.")) return "arbiter";
  return "owner";
}

// raw: 표준 입력으로 받은 바이트 그대로 (stream-json이면 첫 줄과 그 줄바꿈까지), prompt: 거기서 읽어 낸 지시문
function answer(raw, prompt) {
  const role = roleOf(prompt);
  const stateDir = process.env.FAKE_STATE;
  const script = JSON.parse(fs.readFileSync(process.env.FAKE_SCRIPT, "utf8"));
  const countFile = path.join(stateDir, `count-${role}`);
  const n = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) : 0;
  fs.writeFileSync(countFile, String(n + 1));
  const steps = script[role] || [{ text: "(대본 없음)" }];
  const step = steps[Math.min(n, steps.length - 1)];
  for (const [name, content] of Object.entries(step.write || {})) {
    fs.writeFileSync(path.resolve(process.cwd(), name), content);
  }
  const at = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
  const record = {
    role, n, tools: at("--tools"), allowed: at("--allowedTools"), denied: at("--disallowedTools"), mode: at("--permission-mode"),
    argv: args,
    env: Object.keys(process.env).sort(),
    stdin: { bytes: raw.length, sha256: createHash("sha256").update(raw).digest("hex") },
  };
  const needle = process.env.FAKE_NEEDLE;
  if (needle) {
    record.needle = {
      argv: args.some((a) => a.includes(needle)),
      env: Object.keys(process.env).filter((k) => k !== "FAKE_NEEDLE" && String(process.env[k]).includes(needle)).sort(),
      stdin: raw.includes(Buffer.from(needle, "utf8")),
    };
  }
  fs.appendFileSync(path.join(stateDir, "calls.jsonl"), JSON.stringify(record) + "\n");

  if (step.hang) {
    setTimeout(() => process.exit(0), 60_000);
    return;
  }
  if (step.exit !== undefined) {
    if (step.stderr) fs.writeSync(2, String(step.stderr));
    process.exit(Number(step.exit));
  }
  const result = { type: "result", subtype: "success", is_error: false, result: step.text, session_id: "fake-session", num_turns: 1, usage: {}, ...(step.result || {}) };
  if (step.watchStdin) {
    watchStdin(raw.length, Number(step.watchStdin), result);
    return;
  }
  process.stdout.write(JSON.stringify(result) + "\n");
  process.exit(0);
}

// 답하기 전과 뒤에 표준 입력으로 더 온 것이 있는지, 답한 뒤 limit 안에 닫히는지 적는다. used: 첫 줄의 바이트 수
function watchStdin(used, limit, result) {
  const more = () => chunks.reduce((n, c) => n + c.length, 0) - used;
  setTimeout(() => {
    const before = more();
    const seen = { "결과 전에 더 받은 바이트": before, "결과 전에 닫힘": process.stdin.readableEnded };
    const finish = (closed) => {
      Object.assign(seen, { "결과 뒤에 더 받은 바이트": more() - before, "결과 뒤에 닫힘": closed });
      fs.writeFileSync(path.join(process.env.FAKE_STATE, "stdin-watch.json"), JSON.stringify(seen));
      process.exit(0);
    };
    const timer = setTimeout(() => finish(false), limit);
    process.stdin.once("end", () => {
      clearTimeout(timer);
      finish(true);
    });
    process.stdout.write(JSON.stringify(result) + "\n");
    if (process.stdin.readableEnded) finish(true);
  }, 1500);
}

// stream-json 입력이면 첫 줄(사용자 메시지)만 읽고 바로 답한다. 봇은 결과가 나올 때까지 표준 입력을 열어 둔다.
const chunks = [];
let answered = false;
function once(raw, prompt) {
  if (answered) return;
  answered = true;
  answer(raw, prompt);
}
process.stdin.on("data", (d) => {
  chunks.push(d);
  if (!streamIn) return;
  const buf = Buffer.concat(chunks);
  const nl = buf.indexOf(0x0a);
  if (nl < 0) return;
  let text = buf.subarray(0, nl).toString("utf8");
  try {
    const ev = JSON.parse(text);
    const c = ev.message?.content;
    text = typeof c === "string" ? c : (c || []).map((b) => b.text || "").join("");
  } catch {}
  once(buf.subarray(0, nl + 1), text);
});
process.stdin.on("end", () => {
  const buf = Buffer.concat(chunks);
  once(buf, buf.toString("utf8"));
});
