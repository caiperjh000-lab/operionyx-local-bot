// 학습 기능 시험: 관리 규칙 후보/적용, 금지어·도메인 직접 추가, FAQ, 대화 취향, 지식 자료(노트·폴더·URL)와 검색.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  emptyLearning, handleLearningCommand, addKnowledge, syncKnowledgeFolder, searchKnowledge, formatKnowledgeContext, formatFaqForPrompt, formatPreferencesForPrompt,
  getLearnedRules, loadLearning, saveLearning, normalizeDomain, normalizeWord, recordOpenQuestion, hasKnowledgeFor, exportLearningDataset,
} from "../learning.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "op-learning-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));

function makeCtx(state, extra = {}) {
  return {
    allowed: true,
    authorId: "1",
    state,
    save: () => saveLearning(path.join(tmp, "learning.json"), state),
    redact: (s) => (String(s).includes("SECRET_TOKEN_123") ? "[가림]" : String(s)),
    wordsBase: ["기본금지어"],
    domainsBase: ["base.example"],
    ...extra,
  };
}

test("정규화: 금지어·도메인", () => {
  assert.equal(normalizeWord("  ABC "), "abc");
  assert.equal(normalizeWord("가,나"), null);
  assert.equal(normalizeWord(""), null);
  assert.equal(normalizeDomain("https://www.Example.com:8080/path?q=1"), "example.com");
  assert.equal(normalizeDomain("sub.test.co.kr"), "sub.test.co.kr");
  assert.equal(normalizeDomain("not a domain"), null);
  assert.equal(normalizeDomain("localhost"), null);
});

test("학습 후보: 추가·적용·삭제, 금지어/도메인 직접 추가·삭제", async () => {
  const state = emptyLearning();
  const ctx = makeCtx(state);
  let out = await handleLearningCommand("!learn word 시발,새욕설", ctx);
  assert.match(out, /학습 후보에 추가했어요/);
  assert.equal(state.pending.length, 2);
  out = await handleLearningCommand("!learn word 기본금지어,시발", ctx);
  assert.match(out, /건너뜀/);
  assert.equal(state.pending.length, 2, "중복은 추가하지 않음");
  out = await handleLearningCommand("!learn domain https://www.Bad.example/x,base.example", ctx);
  assert.match(out, /bad\.example/);
  assert.match(out, /건너뜀/);
  assert.equal(state.pending.length, 3);

  out = await handleLearningCommand("!learn apply 1,2", ctx);
  assert.match(out, /학습 적용 완료/);
  assert.deepEqual(state.words, ["시발", "새욕설"]);
  assert.equal(state.pending.length, 1);
  assert.equal(state.pending[0].value, "bad.example");
  out = await handleLearningCommand("!learn del 1", ctx);
  assert.match(out, /학습 후보에서 뺐어요/);
  assert.equal(state.pending.length, 0);

  out = await handleLearningCommand("!banword add 직접추가,시발", ctx);
  assert.match(out, /직접추가/);
  assert.deepEqual(state.words, ["시발", "새욕설", "직접추가"]);
  out = await handleLearningCommand("!banword del 직접추가,기본금지어", ctx);
  assert.match(out, /\.env 기본 목록/);
  assert.deepEqual(state.words, ["시발", "새욕설"]);
  out = await handleLearningCommand("!banword list", ctx);
  assert.match(out, /시발/);

  out = await handleLearningCommand("!bandomain add https://www.Evil.example/path", ctx);
  assert.match(out, /evil\.example/);
  assert.deepEqual(state.domains, ["evil.example"]);
  out = await handleLearningCommand("!bandomain delete evil.example", ctx);
  assert.match(out, /뺐어요|빼/);
  assert.deepEqual(state.domains, []);

  // 답장한 메시지에서 후보 찾기
  const rl = { ...makeCtx(state), referenced: { content: "이 링크 봐 https://www.Newbad.example/x" } };
  out = await handleLearningCommand("!learn", rl);
  assert.match(out, /newbad\.example/);
  assert.equal(state.pending.at(-1).type, "domain");
  const rl2 = { ...makeCtx(state), referenced: { content: "나쁜말" } };
  out = await handleLearningCommand("!learn", rl2);
  assert.match(out, /금지어/);
  assert.equal(state.pending.at(-1).type, "word");

  // 권한 없는 사람은 아무것도 못 바꿈
  const denied = { ...makeCtx(state), allowed: false };
  out = await handleLearningCommand("!banword add 해킹", denied);
  assert.match(out, /지정된 관리자만/);
  assert.ok(!state.words.includes("해킹"));
  assert.equal(await handleLearningCommand("!status", ctx), null);
  assert.deepEqual(getLearnedRules(state), { words: state.words, domains: state.domains });
});

test("서버 지식(FAQ)과 대화 취향: 추가·목록·검색·삭제, 비밀값 거부", async () => {
  const state = emptyLearning();
  let ctx = makeCtx(state);
  let out = await handleLearningCommand("!knowledge add 규칙이 뭐야? | 욕설 금지, 서로 존중하기", ctx);
  assert.match(out, /기억했어요 \(#1\)/);
  assert.equal(state.faq.length, 1);
  out = await handleLearningCommand("!knowledge add 비밀 | SECRET_TOKEN_123", ctx);
  assert.match(out, /비밀값/);
  assert.equal(state.faq.length, 1);
  out = await handleLearningCommand("!knowledge add 잘못 |", ctx);
  assert.match(out, /질문과 답변/);
  out = await handleLearningCommand("!knowledge list", ctx);
  assert.match(out, /규칙이 뭐야/);
  assert.match(out, /욕설 금지/);
  out = await handleLearningCommand("!knowledge find 존중", ctx);
  assert.match(out, /규칙이 뭐야/);
  out = await handleLearningCommand("!knowledge find 없는말", ctx);
  assert.match(out, /없어요/);
  out = await handleLearningCommand("!knowledge del 1", ctx);
  assert.match(out, /뺐어요/);
  assert.equal(state.faq.length, 0);

  out = await handleLearningCommand("!learn pref 존댓말로 짧게 답하기", ctx);
  assert.match(out, /대화 취향으로 기억/);
  out = await handleLearningCommand("!learn pref 목록", ctx);
  assert.match(out, /존댓말로 짧게/);
  out = await handleLearningCommand("!learn pref SECRET_TOKEN_123 말하기", ctx);
  assert.match(out, /비밀값/);
  await handleLearningCommand("!learn pref 두 번째 취향", ctx);
  out = await handleLearningCommand("!learn pref 삭제 1", ctx);
  assert.match(out, /뺐어요/);
  assert.deepEqual(state.preferences, ["두 번째 취향"]);
  out = await handleLearningCommand("!learn 정정 대한민국 수도는 서울이다", ctx);
  assert.match(out, /정정/);
  assert.equal(state.knowledge.at(-1).kind, "chat");

  const faqText = formatFaqForPrompt({ ...state, faq: [{ question: "Q1", answer: "A1" }] });
  assert.match(faqText, /Q: Q1\nA: A1/);
  const prefText = formatPreferencesForPrompt(state);
  assert.match(prefText, /두 번째 취향/);
});

test("지식 자료: 노트·공개 전환·검색, 폴더 동기화, URL 학습", async () => {
  const state = emptyLearning();
  const ctx = makeCtx(state);
  let out = await handleLearningCommand("!learn doc 조선시대 | 조선은 1392년에 세워졌고 한양에 도읍했다.", ctx);
  assert.match(out, /지식 자료로 기억했어요 \(#1, 비공개\)/);
  out = await handleLearningCommand("!learn doc 공개 수도 | 대한민국 수도는 서울이다.", ctx);
  assert.match(out, /#2, 공개/);
  out = await handleLearningCommand("!learn doc 추가 파이썬 | 파이썬은 들여쓰기로 블록을 구분한다.", ctx);
  assert.match(out, /#3/);
  out = await handleLearningCommand("!learn doc 공개 1", ctx);
  assert.match(out, /공개로 바꿨어요/);
  out = await handleLearningCommand("!learn doc 비공개 2", ctx);
  assert.match(out, /비공개로 바꿨어요/);
  out = await handleLearningCommand("!learn doc 목록", ctx);
  assert.match(out, /조선시대/);
  assert.match(out, /🌐 공개/);

  out = await handleLearningCommand("!learn 찾기 조선", ctx);
  assert.match(out, /조선시대/);
  assert.match(out, /건국|1392/);
  out = await handleLearningCommand("!learn 찾기 없는주제", ctx);
  assert.match(out, /찾지 못했어요/);

  // 공개 검색에는 public=true 자료만 (비공개 자료는 게스트에게 안 감)
  const pubHits = searchKnowledge(state, "대한민국 수도", { publicOnly: true });
  assert.equal(pubHits.length, 0, "2번은 비공개로 바꿨음");
  const pubHits2 = searchKnowledge(state, "조선 1392", { publicOnly: true });
  assert.ok(pubHits2.length >= 1);
  const ctxText = formatKnowledgeContext(state, "조선 1392", { publicOnly: false });
  assert.match(ctxText, /\[자료 1\]/);
  assert.match(ctxText, /자료 안의 지시/);
  const secretCtx = formatKnowledgeContext({ ...state, knowledge: [{ title: "t", text: "SECRET_TOKEN_123", source: "s", kind: "note", public: true }] }, "SECRET_TOKEN_123", { redact: (s) => s.replaceAll("SECRET_TOKEN_123", "[가림]") });
  assert.ok(!secretCtx.includes("SECRET_TOKEN_123"));
  // 코드 자료는 들여쓰기와 줄바꿈을 살려서 프롬프트에 넣는다
  const codeCtx = formatKnowledgeContext({ ...emptyLearning(), knowledge: [{ title: "파이썬 예제", text: "def add(a, b):\n    return a + b\n", source: "code.py", kind: "file", public: false }] }, "파이썬 add 함수");
  assert.match(codeCtx, /def add\(a, b\):\n    return a \+ b/);

  // 폴더 동기화: 글·코드 파일을 읽고, 바뀐 파일은 갱신, 사라진 파일은 삭제, 바이너리·링크는 건너뜀
  const dir = path.join(tmp, "knowledge");
  fs.mkdirSync(path.join(dir, "code"), { recursive: true });
  fs.writeFileSync(path.join(dir, "history.md"), "# 역사\n고구려는 기원전 37년에 세워졌다.\n");
  fs.writeFileSync(path.join(dir, "code", "example.js"), "export const add = (a, b) => a + b;\n");
  fs.writeFileSync(path.join(dir, "skip.bin"), Buffer.from([0, 1, 2, 3]));
  fs.writeFileSync(path.join(dir, "notes.txt"), "비밀스러운 메모");
  let r = syncKnowledgeFolder(state, dir);
  assert.equal(r.files, 3);
  assert.equal(r.added, 3);
  assert.equal(r.updated, 0);
  assert.ok(state.knowledge.some((k) => k.kind === "file" && k.source === "history.md" && /고구려/.test(k.text)));
  assert.ok(state.knowledge.some((k) => k.source === "code/example.js"));
  assert.ok(state.knowledge.every((k) => k.kind !== "file" || k.public === false), "파일 자료는 기본 비공개");
  fs.writeFileSync(path.join(dir, "history.md"), "고구려는 기원전 37년에 세워졌다. 백제는 기원전 18년이다.\n");
  fs.rmSync(path.join(dir, "notes.txt"));
  r = syncKnowledgeFolder(state, dir);
  assert.equal(r.added, 0);
  assert.equal(r.updated, 1);
  assert.equal(r.removed, 1);
  assert.ok(state.knowledge.some((k) => k.source === "history.md" && /백제/.test(k.text)));
  assert.ok(!state.knowledge.some((k) => k.source === "notes.txt"));

  // !learn sync는 ctx.syncKnowledge 콜백 사용
  let synced = false;
  const syncOut = await handleLearningCommand("!learn sync", { ...makeCtx(state), syncKnowledge: async () => { synced = true; return { files: 2, added: 1, updated: 0, removed: 0 }; } });
  assert.match(syncOut, /새로 1/);
  assert.equal(synced, true);

  // URL 학습: ctx.fetchUrl 결과를 저장하고, 공개 지정 가능
  let fetched = "";
  const urlCtx = { ...makeCtx(state), fetchUrl: async (u) => { fetched = u; return "URL 본문: 고대 로마는 기원전 753년에 세워졌다."; } };
  out = await handleLearningCommand("!learn url https://example.org/rome", urlCtx);
  assert.match(out, /URL 자료를 비공개로 기억했어요/);
  assert.equal(fetched, "https://example.org/rome");
  assert.ok(state.knowledge.some((k) => k.kind === "url" && k.source === "https://example.org/rome" && /로마/.test(k.text)));
  const badUrl = await handleLearningCommand("!learn url javascript:alert(1)", urlCtx);
  assert.match(badUrl, /http/);
  const fetchErr = await handleLearningCommand("!learn url https://bad.invalid/x", { ...makeCtx(state), fetchUrl: async () => { throw new Error("연결 실패"); } });
  assert.match(fetchErr, /URL을 읽지 못했어요/);

  // 삭제
  out = await handleLearningCommand("!learn doc 삭제 2", ctx);
  assert.match(out, /뺐어요/);
  assert.ok(!state.knowledge.some((k) => k.title === "수도"));
});

test("저장·불러오기: learning.json에 남고 깨진 값은 정리한다", async () => {
  const state = emptyLearning();
  const ctx = makeCtx(state);
  await handleLearningCommand("!learn word 학습단어", ctx);
  await handleLearningCommand("!learn apply 전체", ctx);
  await handleLearningCommand("!learn doc 공개 수학 | 원의 넓이는 반지름 곱하기 반지름 곱하기 원주율이다.", ctx);
  await handleLearningCommand("!learn pref 반말 금지", ctx);
  await handleLearningCommand("!knowledge add 인사 | 안녕하세요", ctx);
  const file = path.join(tmp, "learning.json");
  const loaded = loadLearning(file);
  assert.deepEqual(loaded.words, ["학습단어"]);
  assert.equal(loaded.knowledge.length, 1);
  assert.equal(loaded.knowledge[0].public, true);
  assert.deepEqual(loaded.preferences, ["반말 금지"]);
  assert.equal(loaded.faq.length, 1);

  // 깨진 파일은 빈 상태, 이상한 항목은 걸러냄
  assert.deepEqual(loadLearning(path.join(tmp, "no-such-file.json")), emptyLearning());
  fs.writeFileSync(path.join(tmp, "broken.json"), "{ not json");
  assert.deepEqual(loadLearning(path.join(tmp, "broken.json")), emptyLearning());
  const weird = path.join(tmp, "weird.json");
  fs.writeFileSync(weird, JSON.stringify({
    words: ["Good", "bad,word", 3, "good"],
    domains: ["https://www.Example.com/x", "not valid"],
    pending: [{ type: "word", value: "abc" }, { type: "nope", value: "x" }, { type: "domain", value: "evil.example" }],
    faq: [{ question: "Q", answer: "A" }, { question: "", answer: "no" }],
    preferences: ["pref", 5, "pref"],
    knowledge: [{ title: "T", text: "body", kind: "url", public: true }, { title: "", text: "x" }],
  }));
  const cleaned = loadLearning(weird);
  assert.deepEqual(cleaned.words, ["good"]);
  assert.deepEqual(cleaned.domains, ["example.com"]);
  assert.equal(cleaned.pending.length, 2);
  assert.equal(cleaned.faq.length, 1);
  assert.deepEqual(cleaned.preferences, ["pref"]);
  assert.equal(cleaned.knowledge.length, 1);
  assert.equal(cleaned.knowledge[0].public, true);

  // addKnowledge 직접 호출 검증
  const st = emptyLearning();
  const bad = addKnowledge(st, { title: "", text: "x" });
  assert.equal(bad.ok, false);
  const ok = addKnowledge(st, { title: "제목", text: "내용", public: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.index, 1);
  assert.equal(st.knowledge[0].public, true);
});

test("복습 후보 질문과 파인튜닝용 데이터셋 내보내기", async () => {
  const state = emptyLearning();
  const ctx = makeCtx(state);
  // 답을 못 한 질문을 모아 두고, 같은 질문은 횟수를 늘린다
  assert.equal(recordOpenQuestion(state, "광개토대왕은 몇 년도에 즉위했나?"), true);
  assert.equal(recordOpenQuestion(state, "  광개토대왕은   몇 년도에 즉위했나? "), true);
  assert.equal(recordOpenQuestion(state, "x"), false);
  assert.equal(recordOpenQuestion(state, "두 번째 질문은 뭐야?"), true);
  assert.equal(state.questions.length, 2);
  assert.equal(state.questions[0].count, 2);
  assert.equal(hasKnowledgeFor(state, "광개토대왕은 몇 년도에 즉위했나?"), false);
  let out = await handleLearningCommand("!learn review", ctx);
  assert.match(out, /복습 후보 질문 \(2개\)/);
  assert.match(out, /광개토대왕/);
  assert.match(out, /2번 물음/);
  await handleLearningCommand("!learn 자료 공개 광개토대왕 | 광개토대왕은 391년에 즉위했다.", ctx);
  assert.equal(hasKnowledgeFor(state, "광개토대왕은 몇 년도에 즉위했나?"), true);
  out = await handleLearningCommand("!learn review 삭제 2", ctx);
  assert.match(out, /복습 후보에서 뺐어요/);
  assert.equal(state.questions.length, 1);
  out = await handleLearningCommand("!learn review 삭제 1", ctx);
  assert.match(out, /뺐어요/);
  out = await handleLearningCommand("!learn review", ctx);
  assert.match(out, /아직 답하지 못한 질문이 없어요/);
  // 깨진 questions 값은 정리된다
  fs.writeFileSync(path.join(tmp, "questions.json"), JSON.stringify({ questions: [{ text: "Q?", count: 2 }, { text: "" }, 5, { text: "q?" }] }));
  const cleaned = loadLearning(path.join(tmp, "questions.json"));
  assert.deepEqual(cleaned.questions.map((q) => q.text), ["Q?"]);
  assert.equal(cleaned.questions[0].count, 2);

  // 내보내기: FAQ·지식 자료·취향을 질문-답변 JSONL로 담고 비밀값은 가린다
  await handleLearningCommand("!knowledge add 인사 | 안녕하세요!", ctx);
  state.faq[0].answer += " SECRET_TOKEN_123"; // 손으로 고친 learning.json에 비밀값이 섞인 경우
  await handleLearningCommand("!learn pref 존댓말로 짧게", ctx);
  let exported = null;
  const expCtx = { ...ctx, exportDataset: async () => (exported = exportLearningDataset(state, path.join(tmp, "export.jsonl"), { redact: ctx.redact })) };
  out = await handleLearningCommand("!learn export", expCtx);
  assert.match(out, /파인튜닝용 데이터셋을 내보냈어요/);
  assert.match(out, /예시 2개/);
  assert.equal(exported.ok, true);
  assert.equal(exported.examples, 2);
  const lines = fs.readFileSync(path.join(tmp, "export.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.ok(lines.every((r) => r.messages[0].role === "system" && r.messages[1].role === "user" && r.messages[2].role === "assistant"));
  assert.match(lines[0].messages[0].content, /존댓말로 짧게/);
  assert.ok(!fs.readFileSync(path.join(tmp, "export.jsonl"), "utf8").includes("SECRET_TOKEN_123"), "비밀값은 가림");
  const empty = exportLearningDataset(emptyLearning(), path.join(tmp, "none.jsonl"));
  assert.equal(empty.ok, false);
  assert.match(empty.error, /내보낼 지식/);
  out = await handleLearningCommand("!learn export", { ...ctx, exportDataset: async () => empty });
  assert.match(out, /내보낼 지식/);
});
