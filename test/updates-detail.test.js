// 봇 업데이트 상세 시험: 커밋 설명(본문)과 바뀐 파일·줄 수를 읽되, 카드는 파일 이름·개수 없이 줄 수 통계만 보여 준다.
import test from "node:test";
import assert from "node:assert/strict";
import { fetchUpdateDetails, parseUpdateDetail, updateDetailCards } from "../updates.js";
import { hasHanja } from "../ui.js";

const SEP = "\x1f";
const REC = "\x1e";

test("업데이트 상세 읽기: 커밋 본문·바뀐 파일·줄 수를 파싱하고 실패한 커밋은 오류로 적는다", async () => {
  const raw = [
    `abc1234${SEP}2026-12-26T04:45:00+09:00${SEP}학습 기능 개선${SEP}첫 줄 설명\n둘째 줄 說明${REC}`,
    "",
    "12\t3\tsrc/a.js",
    "-\t-\timage.png",
    "5\t0\tdocs/한자漢字.md",
  ].join("\n");
  const parsed = parseUpdateDetail(raw, { hash: "abc1234", date: "2026-12-26T04:45:00+09:00", subject: "학습 기능 개선" });
  assert.equal(parsed.hash, "abc1234");
  assert.equal(parsed.subject, "학습 기능 개선");
  assert.match(parsed.body, /첫 줄 설명\n둘째 줄/);
  assert.equal(parsed.filesChanged, 3);
  assert.equal(parsed.added, 17);
  assert.equal(parsed.deleted, 3);
  assert.deepEqual(parsed.files[0], { path: "src/a.js", added: 12, deleted: 3, binary: false });
  assert.equal(parsed.files[1].binary, true);
  assert.ok(!hasHanja(JSON.stringify(parsed)), "한자는 상세 내용에서도 지운다");

  const calls = [];
  const runGit = async (args) => {
    calls.push(args);
    const hash = args[args.length - 1];
    if (hash === "abc1234") return { status: 0, stdout: raw, stderr: "" };
    return { status: 128, stdout: "", stderr: "fatal: bad object\n" };
  };
  const commits = [
    { hash: "abc1234", date: "2026-12-26T04:45:00.000Z", subject: "학습 기능 개선" },
    { hash: "def5678", date: "2026-12-26T03:00:00.000Z", subject: "실패 커밋" },
    { hash: "not-a-hash", date: "2026-12-26T02:00:00.000Z", subject: "버림" },
  ];
  const got = await fetchUpdateDetails({ cwd: "C:/repo", commits, runGit });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].slice(0, 7), ["-C", "C:/repo", "show", "--no-ext-diff", "--no-renames", "--numstat", "--date=iso-strict"]);
  assert.match(calls[0][7], /%h.*%cI.*%s.*%b/);
  assert.equal(got.length, 2);
  assert.equal(got[0].filesChanged, 3);
  assert.equal(got[0].detailError, "");
  assert.match(got[1].detailError, /fatal: bad object/);
  assert.equal(got[1].filesChanged, 0);

  const thrown = await fetchUpdateDetails({
    cwd: "C:/repo",
    commits: [{ hash: "abc1234", date: "2026-12-26T04:45:00.000Z", subject: "오류" }],
    runGit: async () => { throw new Error("git을 실행하지 못했어요 (ENOENT)"); },
  });
  assert.match(thrown[0].detailError, /ENOENT/);
  assert.deepEqual(await fetchUpdateDetails({ commits: [] }), []);
});

test("업데이트 상세 카드: 커밋 설명·변경 통계를 보여 주고 파일 이름·개수는 보고하지 않으며 길면 나눠 보낸다", () => {
  const details = [
    {
      hash: "abc1234", date: "2026-12-26T04:45:00.000Z", subject: "학습 보고 상세 추가",
      body: "학습 보고 카드 뒤에 상세 카드를 보내 실제 학습 내용을 최대 800자까지 보여 줍니다.\n여러 장으로 나눠 보냅니다.",
      files: [{ path: "src/a.js", added: 12, deleted: 3, binary: false }, { path: "image.png", added: 0, deleted: 0, binary: true }],
      filesChanged: 2, added: 12, deleted: 3, detailError: "",
    },
    {
      hash: "def5678", date: "2026-12-26T03:00:00.000Z", subject: "설명 없는 커밋",
      body: "", files: [], filesChanged: 0, added: 0, deleted: 0, detailError: "",
    },
    {
      hash: "999aaaa", date: "2026-12-26T02:00:00.000Z", subject: "읽기 실패 커밋",
      body: "", files: [], filesChanged: 0, added: 0, deleted: 0, detailError: "fatal: bad object",
    },
  ];
  const cards = updateDetailCards(details, { fetchedAt: "2026-12-26T04:45:00.000Z" });
  assert.equal(cards.length, 1);
  assert.match(cards[0].title, /📋 업데이트 상세 1\/1 · 3건/);
  const text = String(cards[0]);
  assert.match(text, /1\. abc1234 · 2026-12-26 13:45 KST/);
  assert.match(text, /제목: 학습 보고 상세 추가/);
  assert.match(text, /설명:\n학습 보고 카드 뒤에 상세 카드를 보내/);
  assert.match(text, /변경 통계: \+12줄 · -3줄/);
  assert.ok(!text.includes("src/a.js"), "파일 이름을 보고하지 않는다");
  assert.ok(!text.includes("image.png"), "파일 이름을 보고하지 않는다");
  assert.ok(!text.includes("바뀐 파일"), "파일 이름·개수 표기를 남기지 않는다");
  assert.ok(!text.includes("파일 2개"), "파일 개수를 보고하지 않는다");
  assert.match(text, /설명: 커밋 메시지에 별도 설명이 없어 커밋 기록으로 정리했어요\./);
  assert.match(text, /변경 통계: 변경 없음/);
  assert.match(text, /변경 내용을 읽지 못했어요: fatal: bad object/);
  assert.match(text, /출처: 로컬 git 저장소 · 확인 시각 2026-12-26 13:45:00 KST · 커밋 설명과 변경 통계/);

  const many = Array.from({ length: 4 }, (_, i) => ({
    hash: `hash00${i + 1}`, date: `2026-12-26T0${i + 1}:00:00.000Z`, subject: `긴 업데이트 ${i + 1}`,
    body: `자세한 설명 ${i + 1}입니다. `.repeat(120),
    files: [{ path: `src/file${i + 1}.js`, added: 10, deleted: 2, binary: false }],
    filesChanged: 1, added: 10, deleted: 2, detailError: "",
  }));
  const split = updateDetailCards(many, { fetchedAt: "2026-12-26T04:45:00.000Z" });
  assert.ok(split.length >= 2, "긴 상세는 여러 카드로 나눈다");
  for (const c of split) assert.ok(c.body.length <= 3600, "카드 본문이 제한을 넘지 않는다");
  assert.deepEqual(updateDetailCards([]), []);
});
