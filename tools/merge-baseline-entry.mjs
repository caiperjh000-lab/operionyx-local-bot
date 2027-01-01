// 시험 사본에 등록된 기준선 항목(ejclaw-port-5-gitlab)을 실제 저장소 기준선 끝에 덧붙인다.
// 사용: node tools/merge-baseline-entry.mjs <사본 기준선> <작업 이름>
import { readFileSync, writeFileSync } from "node:fs";

const [, , copyPath, task] = process.argv;
if (!copyPath || !task) {
  console.error("쓰는 법: node tools/merge-baseline-entry.mjs <사본 기준선 파일> <작업 이름>");
  process.exit(2);
}
const copy = JSON.parse(readFileSync(copyPath, "utf8"));
const repoPath = new URL("../test/baseline.json", import.meta.url);
const repo = JSON.parse(readFileSync(repoPath, "utf8"));
const entry = copy.added.find((a) => a.task === task);
if (!entry) {
  console.error(`사본 기준선에 '${task}' 항목이 없습니다.`);
  process.exit(1);
}
if (repo.added.some((a) => a.task === task)) {
  console.error(`저장소 기준선에 '${task}' 항목이 이미 있습니다.`);
  process.exit(1);
}
repo.added.push(entry);
writeFileSync(repoPath, `${JSON.stringify(repo, null, 2)}\n`, "utf8");
console.log(`'${task}' 항목(${entry.tests.length}건)을 저장소 기준선에 덧붙였습니다.`);
