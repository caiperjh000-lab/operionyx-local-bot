// 한자 제거 시험: 로컬 모델 답변·검색 결과·학습 보고 카드에 한자가 섞이지 않게 한다.
import test from "node:test";
import assert from "node:assert/strict";
import { hasHanja, stripHanja } from "../ui.js";
import { buildLocalSystemPrompt, runLocalAgent } from "../local-agent.js";
import { emptyLearning, learningReportCard } from "../learning.js";
import { learnFromWeb } from "../web-learning.js";

const jsonResponse = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });

test("한자 제거: 한자·중국어·일본어 표의문자만 지우고 한국어와 영문은 남긴다", () => {
  assert.equal(hasHanja("안녕하세요"), false);
  assert.equal(hasHanja("漢字"), true);
  assert.equal(hasHanja("中文と日本語"), true);
  assert.equal(stripHanja("한국어와 English 123!"), "한국어와 English 123!");
  const cleaned = stripHanja("안녕하세요 世界 반갑습니다 汉字");
  assert.equal(cleaned, "안녕하세요 반갑습니다");
  assert.equal(stripHanja("안녕世界하세요"), "안녕하세요");
});

test("로컬 모델 답변: 한자가 섞여 나와도 지우고 대화 기록에도 남기지 않는다", async () => {
  const prompt = buildLocalSystemPrompt({ workingDir: process.cwd() });
  assert.match(prompt, /Hangul only/);
  assert.match(prompt, /never mix Chinese characters/);
  const events = [];
  const res = await runLocalAgent({
    connection: { baseUrl: "http://127.0.0.1:8080", model: "qwen4" },
    messages: [{ role: "system", content: "sys" }, { role: "user", content: "인사해" }],
    toolSpec: "",
    workspace: { workingDir: process.cwd() },
    onEvent: (ev) => events.push(ev),
    fetchImpl: async () =>
      jsonResponse({
        choices: [{ message: { role: "assistant", content: "안녕하세요 世界 반갑습니다 汉字" }, finish_reason: "stop" }],
        usage: {},
      }),
  });
  assert.equal(res.ok, true);
  assert.ok(!hasHanja(res.text));
  assert.equal(res.text, "안녕하세요 반갑습니다");
  assert.equal(events.find((e) => e.type === "text")?.text, res.text);
  assert.equal(res.messages.find((m) => m.role === "assistant")?.content, res.text);
});

test("한자 검색 결과 제외와 학습 보고: 중국어 제목은 저장·보고하지 않는다", async () => {
  const state = emptyLearning();
  const r = await learnFromWeb(state, "리눅스 배포판", {
    requireRelevance: true,
    maxResults: 3,
    maxPages: 1,
    searchImpl: async () => ({
      provider: "T",
      results: [
        { title: "Linux 배포판 - 知乎", url: "https://zhihu.example/1", snippet: "中文 설명" },
        { title: "Linux 배포판 안내", url: "https://linux.example/1", snippet: "리눅스 배포판 종류" },
      ],
    }),
    fetchPageImpl: async (u) => ({
      url: u,
      title: "Linux 배포판 안내",
      text: "리눅스 배포판을 설명하는 긴 본문입니다. ".repeat(5),
    }),
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(state.knowledge.length, 1);
  assert.equal(state.knowledge[0].source, "https://linux.example/1");
  assert.ok(!state.knowledge.some((k) => hasHanja(JSON.stringify(k))));

  const now = new Date();
  state.knowledge.push({
    title: "한자 漢字 제목",
    text: "내용",
    source: "https://hanja.example/1",
    kind: "web",
    public: false,
    at: now.toISOString(),
    updatedAt: now.toISOString(),
  });
  const card = String(learningReportCard(state, { since: new Date(now.getTime() - 3600_000), now, limit: 5 }));
  assert.ok(!hasHanja(card));
  assert.match(card, /한자 제목/);
});
