// 두 argv-golden.json의 경우별 차이를 이름 단위로 보여준다.
import { readFileSync } from "node:fs";

const [oldPath, newPath] = process.argv.slice(2);
const oldCases = JSON.parse(readFileSync(oldPath, "utf8")).cases;
const newCases = JSON.parse(readFileSync(newPath, "utf8")).cases;

const changed = [];
const removed = [];
const added = [];
for (const [name, value] of Object.entries(oldCases)) {
  if (!Object.hasOwn(newCases, name)) removed.push(name);
  else if (JSON.stringify(value) !== JSON.stringify(newCases[name])) changed.push(name);
}
for (const name of Object.keys(newCases)) if (!Object.hasOwn(oldCases, name)) added.push(name);

console.log(`변경 ${changed.length}건:`);
for (const c of changed) console.log("  -", c);
console.log(`사라짐 ${removed.length}건:`, removed.join(", ") || "없음");
console.log(`새로 추가 ${added.length}건:`, added.join(", ") || "없음");
