#!/usr/bin/env node
// 시험용 가짜 Claude. 받은 환경변수와 인자를 FAKE_CLAUDE_DIR 폴더에 적고,
// 지시에 "HANG"이 있으면 멈춰 있고, 아니면 "ok"라고 답한다.
// 윈도우에서는 스크립트를 바로 실행할 수 없어서, 확인 워크플로가 이것을 실행 파일(.exe)로 묶어 쓴다.
const fs = require("fs");
const path = require("path");
const dir = process.env.FAKE_CLAUDE_DIR;
const flag = process.argv.indexOf("--disallowedTools");
if (dir) {
  fs.writeFileSync(path.join(dir, "child-env.json"), JSON.stringify(process.env));
  fs.writeFileSync(path.join(dir, "child-args.json"), JSON.stringify(process.argv.slice(flag > 0 ? 1 : 2)));
}
const p = fs.readFileSync(0, "utf8");
if (p.includes("HANG")) setTimeout(() => {}, 60000);
else console.log(JSON.stringify({ result: "ok", session_id: "s", num_turns: 1, usage: {} }));
