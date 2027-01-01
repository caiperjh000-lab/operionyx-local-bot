// 긴 명령의 전체 출력(한국어 포함)을 파일에 남기고 마지막 줄만 보여준다: node tools/run-capture.mjs <인자...>
// PowerShell 리다이렉션의 인코딩 깨짐을 피하려고 Node가 직접 자식 프로세스 출력을 UTF-8로 받아 쓴다.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
if (!args.length) {
  console.error("쓰는 법: node tools/run-capture.mjs <실행할 명령과 인자...>");
  process.exit(2);
}
const outFile = args[0] === "--out" ? args[1] : "last-run-output.txt";
const cmd = args[0] === "--out" ? args.slice(2) : args;
const r = spawnSync(cmd[0], cmd.slice(1), { encoding: "utf8", maxBuffer: 128 * 1024 * 1024, windowsHide: true });
const out = (r.stdout || "") + (r.stderr || "");
writeFileSync(outFile, out, "utf8");
const lines = out.split("\n");
console.log(lines.slice(-40).join("\n"));
console.log(`EXIT=${r.status ?? "없음"} · 전체 ${lines.length}줄 → ${outFile}`);