// 편집 파일 오염 검사: 한국어(한글)·러시아어·기본 기호 외 한자/CJK·일본 가나·U+FFFD가 있으면 실패.
import { readFileSync } from "node:fs";

const files = process.argv.slice(2);
const bad = [];
for (const f of files) {
  const text = readFileSync(f, "utf8");
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const ch of line) {
      const cp = ch.codePointAt(0);
      const isHangul = (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f) || cp === 0x2022 || cp === 0x00b7;
      const isHan = (cp >= 0x3400 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff);
      const isKana = (cp >= 0x3041 && cp <= 0x30fa) || (cp >= 0x30fc && cp <= 0x30ff); // 0x30FB(・)는 저장소 관례 구분 문자라 허용
      const isFFFD = cp === 0xfffd;
      if (isFFFD || isHan || isKana) {
        bad.push(`${f}:${i + 1} U+${cp.toString(16).toUpperCase().padStart(4, "0")} ${ch} | ${line.slice(0, 80)}`);
      }
    }
  });
}
if (bad.length) {
  console.log(`오염 ${bad.length}건:`);
  for (const b of bad.slice(0, 50)) console.log(b);
  process.exit(1);
}
console.log(`오염 0건 · 검사 파일 ${files.length}개`);