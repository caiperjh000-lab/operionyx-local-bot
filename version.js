// 이 봇을 돌릴 수 있는 Node.js 버전인지 확인한다.
// 우분투·데비안의 apt 기본 nodejs처럼 오래된 버전에는 .env를 읽는 기능이 없어서,
// 설정을 다 해 놓고도 "토큰이 비어 있습니다" 같은 엉뚱한 오류가 난다. 그 전에 진짜 이유를 알려준다.
// (오래된 Node.js에서도 읽혀야 하므로 이 파일에는 새 문법이나 새 기능을 쓰지 않는다.)
export const NODE_MIN = [20, 12];

/** 버전이 너무 낮으면 안내 글을, 괜찮으면 ""를 돌려준다. */
export function nodeProblem(version = process.versions.node) {
  const [major = 0, minor = 0] = String(version)
    .replace(/^v/, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  if (major > NODE_MIN[0] || (major === NODE_MIN[0] && minor >= NODE_MIN[1])) return "";
  return [
    `[오류] 설치된 Node.js(${version})가 너무 오래돼서 봇을 켤 수 없습니다. ${NODE_MIN.join(".")} 이상이 필요합니다 (22.13 이상 권장 — 내장 SQLite 저장).`,
    "  · 우분투·데비안: apt로 설치한 nodejs는 오래된 버전입니다. https://nodejs.org/ko/download 의 안내대로 새 버전을 설치하세요.",
    "  · 윈도우·macOS: https://nodejs.org 에서 LTS 버전을 내려받아 설치하세요.",
    "설치한 뒤 터미널을 새로 열고 node --version 으로 확인하세요.",
  ].join("\n");
}

/** 버전이 너무 낮으면 안내하고 끝낸다. */
export function requireNode() {
  const problem = nodeProblem();
  if (!problem) return;
  console.error(problem);
  process.exit(1);
}
