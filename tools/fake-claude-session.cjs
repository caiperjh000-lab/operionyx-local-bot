#!/usr/bin/env node
// 적어 준 출력을 그대로 내는 가짜 Claude. 이어 가던 대화가 사라졌을 때의 처리를 시험할 때 쓴다 (test/session-retry.test.js).
//
// FAKE_STEPS : 단계 목록이 든 JSON 파일. 불릴 때마다 차례로 하나씩 쓴다.
//              단계 = { "out": [표준 출력에 한 줄씩 낼 값...], "stderr": "오류 출력", "exit": 끝나는 값 }
//              "write": { "파일 이름": "내용" } 답하기 전에 작업 폴더에 파일을 쓴다
//              "commit": true이면 그다음 작업 폴더의 변경을 git에 커밋한다
//              "wait": true이면 FAKE_GO 파일이 생길 때까지 답하지 않는다 (일하는 도중을 흉내 낸다. 그래도 30초 뒤에는 스스로 끝난다)
//              "early": [값...] 기다리기 전에 먼저 낼 줄들 (일하는 도중에 나오는 진행 기록을 흉내 낸다)
// FAKE_CALLS : 불릴 때마다 받은 --resume 값을 한 줄씩 적는 파일 (없으면 null)
// FAKE_INPUT : (선택) 불릴 때마다 표준 입력으로 받은 글을 JSON 문자열로 한 줄씩 적는 파일
// FAKE_ENV   : (선택) 불릴 때마다 받은 환경변수 가운데 역할마다 다르게 주는 것을 한 줄씩 적는 파일
//
// 스트림 경로 시험용 대본 (test/stream-path.test.js). 단계에 "do"가 있으면 위의 out·stderr·exit 대신 그 동작을 차례로 한다:
//   { "emit": 값 }             표준 출력에 JSON 한 줄          { "raw": "글" }          표준 출력에 글을 그대로 (줄바꿈도 적은 대로)
//   { "chunks": ["글"...] }    글들을 하나씩 따로 써서 바이트 조각 경계를 만든다. 조각마다 { "hex": "e3 85" }처럼 바이트로도 적을 수 있다
//   { "stderr": "글" }         오류 출력에 그대로             { "sleep": 밀리초 }
//   { "big": 바이트 }          그 크기의 파일 경로로 Read 도구를 쓰는 assistant 줄 하나 (봇이 그 줄을 읽었는지 진행 카드로 보인다)
//   { "waitControl": "ID" }    봇이 그 요청 ID에 답할 때까지 기다린다 (30초 넘으면 끝난 값 7)
//   { "spawn": 깊이 }          자식을 띄우고, 자식이 또 자식을 띄운다 (깊이만큼). 띄운 것들은 멈출 때까지 기다리다가 60초 뒤 스스로 끝난다
//   { "ignoreTerm": true }     정상 종료 요청(SIGTERM)을 무시한다
//   { "hang": true }           표준 입력이 닫혀도 끝나지 않고 기다린다 (60초 뒤에는 스스로 끝난다)
//   { "exit": 값 }             그 값으로 끝난다. 동작을 다 하고도 exit이 없으면 0으로 끝난다
// FAKE_LINES : (선택) 첫 줄 뒤에 표준 입력으로 받은 줄(승인 응답 등)을 받은 그대로 한 줄씩 적는 파일
// FAKE_ARGS  : (선택) 불릴 때마다 { argv, cwd }를 한 줄씩 적는 파일
// FAKE_PIDS  : (선택) 자기와 자식·손자의 프로세스 번호를 한 줄씩 적는 파일 ({ pid, depth })
//
// 윈도우에서는 스크립트를 바로 실행할 수 없어서, 시험이 이것을 실행 파일(.exe)로 묶어 쓴다.
const fs = require("fs");

// 대본의 "spawn"이 띄운 자식이면: 번호를 적고, 남은 깊이만큼 또 띄운 뒤, 멈출 때까지 기다린다 (60초 뒤에는 스스로 끝난다)
const child = process.env.FAKE_CHILD_DEPTH !== undefined;
if (child) {
  const depth = Number(process.env.FAKE_CHILD_DEPTH);
  if (process.env.FAKE_PIDS) fs.appendFileSync(process.env.FAKE_PIDS, JSON.stringify({ pid: process.pid, depth }) + "\n");
  if (depth > 1) spawnSelf(depth - 1);
  setTimeout(() => process.exit(0), 60_000);
}

// 이 프로그램 자신을 자식으로 다시 띄운다. 윈도우에서 실행 파일(.exe)로 묶였으면 그 실행 파일이 곧 이 프로그램이다.
// 윈도우에서는 떼어서(detached) 띄운다: Node가 띄운 자식은 부모가 끝날 때 함께 끝나므로, 그대로면 봇이 Claude만 끝내도
// 자식이 따라 끝나 버려 "봇이 아래 프로세스까지 끝내는지"를 시험할 수 없다. 리눅스에서는 같은 프로세스 그룹에 둔다.
function spawnSelf(depth) {
  let sea = false;
  try {
    sea = require("node:sea").isSea();
  } catch {}
  require("child_process").spawn(process.execPath, sea ? [] : [__filename], {
    env: { ...process.env, FAKE_CHILD_DEPTH: String(depth) },
    stdio: "ignore",
    windowsHide: true,
    detached: process.platform === "win32",
  });
}

const args = process.argv.slice(2);
const streamIn = args.includes("--input-format");

let answered = false;
let input = "";
function answer() {
  if (answered) return;
  answered = true;
  const file = process.env.FAKE_CALLS;
  const n = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").length : 0;
  fs.appendFileSync(file, JSON.stringify(args.includes("--resume") ? args[args.indexOf("--resume") + 1] : null) + "\n");
  if (process.env.FAKE_INPUT) fs.appendFileSync(process.env.FAKE_INPUT, JSON.stringify(input) + "\n");
  if (process.env.FAKE_ENV) fs.appendFileSync(process.env.FAKE_ENV, JSON.stringify({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY }) + "\n");
  if (process.env.FAKE_ARGS) fs.appendFileSync(process.env.FAKE_ARGS, JSON.stringify({ argv: args, cwd: process.cwd() }) + "\n");
  const step = JSON.parse(fs.readFileSync(process.env.FAKE_STEPS, "utf8"))[n] || { stderr: "(단계 없음)", exit: 9 };
  if (step.do) return play(step.do);
  for (const ev of step.early || []) fs.writeSync(1, JSON.stringify(ev) + "\n");
  if (step.wait && !fs.existsSync(process.env.FAKE_GO)) {
    const until = Date.now() + 30_000;
    const timer = setInterval(() => {
      if (Date.now() > until) process.exit(8);
      if (!fs.existsSync(process.env.FAKE_GO)) return;
      clearInterval(timer);
      finish(step);
    }, 20);
    return;
  }
  finish(step);
}

function finish(step) {
  for (const [name, text] of Object.entries(step.write || {})) fs.writeFileSync(name, text);
  if (step.commit) for (const a of [["add", "-A"], ["commit", "-q", "-m", "fake"]]) require("child_process").execFileSync("git", a, { stdio: "ignore", windowsHide: true });
  for (const ev of step.out || []) fs.writeSync(1, JSON.stringify(ev) + "\n");
  if (step.stderr) fs.writeSync(2, step.stderr + "\n");
  process.exit(step.exit || 0);
}

// 대본의 동작을 차례로 한다. 쓰기는 모두 동기로 해서, 적은 순서와 조각이 그대로 나가게 한다.
const lines = []; // 첫 줄 뒤에 받은 줄
async function play(actions) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  setTimeout(() => process.exit(0), 60_000); // 무엇을 하든 60초 뒤에는 끝난다 (이 타이머가 "hang"일 때 붙잡아 둔다)
  if (process.env.FAKE_PIDS) fs.appendFileSync(process.env.FAKE_PIDS, JSON.stringify({ pid: process.pid, depth: 0 }) + "\n");
  for (const a of actions) {
    if ("emit" in a) fs.writeSync(1, JSON.stringify(a.emit) + "\n");
    else if ("raw" in a) fs.writeSync(1, a.raw);
    else if ("chunks" in a) {
      for (const c of a.chunks) {
        fs.writeSync(1, typeof c === "string" ? Buffer.from(c, "utf8") : Buffer.from(c.hex.replace(/\s+/g, ""), "hex"));
        await wait(40);
      }
    } else if ("stderr" in a) fs.writeSync(2, a.stderr);
    else if ("sleep" in a) await wait(a.sleep);
    else if ("big" in a) fs.writeSync(1, JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "big-1", name: "Read", input: { file_path: "가".repeat(Math.ceil(a.big / 3)) } }] } }) + "\n");
    else if ("waitControl" in a) {
      const until = Date.now() + 30_000;
      const answered = (l) => {
        try {
          return JSON.parse(l).response?.request_id === a.waitControl;
        } catch {
          return false;
        }
      };
      while (!lines.some(answered)) {
        if (Date.now() > until) process.exit(7);
        await wait(20);
      }
    } else if ("spawn" in a) spawnSelf(a.spawn);
    else if ("ignoreTerm" in a) process.on("SIGTERM", () => {});
    else if ("hang" in a) return;
    else if ("exit" in a) process.exit(a.exit);
  }
  process.exit(0);
}

// stream-json 입력이면 첫 줄을 받자마자 답한다. 봇은 결과가 나올 때까지 표준 입력을 열어 둔다.
// 그 뒤에 오는 줄(승인 응답 등)은 모아 두고, FAKE_LINES가 있으면 받은 그대로 적는다.
if (!child) process.stdin.setEncoding("utf8");
if (!child) process.stdin.on("data", (d) => {
  input += d;
  if (!answered) {
    if (streamIn && d.includes("\n")) answer();
    if (!answered) return;
  }
  const rest = input.slice(input.indexOf("\n") + 1).split("\n").slice(0, -1);
  while (lines.length < rest.length) {
    const l = rest[lines.length];
    lines.push(l);
    if (process.env.FAKE_LINES) fs.appendFileSync(process.env.FAKE_LINES, l + "\n");
  }
});
if (!child) process.stdin.on("end", answer);
