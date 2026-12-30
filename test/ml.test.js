// ml.js 교차 검증 시험: Python 3.12 참고값(test/fixtures/ml-ref.json, ml_ref.py로 생성)과 비교한다.
// RNG·Dense 초기 가중치는 비트 단위 일치, 자료(makeData)는 1e-12, 학습 결과(XOR·선형 훈련)는 1e-9 허용 오차로 비교한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PyRandom, makeData, splitData, LinearModel, mseLoss, trainLinear, evaluate,
  sigmoid, Dense, NeuralNetwork, xorData, runXor,
  emptyMlModel, sanitizeMlModel, loadMlModel, saveMlModel, recordTeachSignal, recordFeedbackSignal,
  mlFeedbackBias,
  ML_MODEL_FILE_NAME,
} from "../ml.js";

const ref = JSON.parse(fs.readFileSync(new URL("./fixtures/ml-ref.json", import.meta.url), "utf8"));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "op-ml-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));

function assertClose(got, want, msg, eps = 1e-9) {
  assert.ok(Math.abs(got - want) <= eps, `${msg}: got ${got}, want ${want}`);
}

function assertCloseArr(got, want, msg, eps = 1e-9) {
  assert.equal(got.length, want.length, `${msg}: 길이`);
  for (let i = 0; i < want.length; i += 1) assertClose(got[i], want[i], `${msg}[${i}]`, eps);
}

test("RNG: random·uniform·gauss가 Python random.Random과 비트 단위로 같다", () => {
  const r = new PyRandom(42);
  const randoms = [];
  for (let i = 0; i < 5; i += 1) randoms.push(r.random());
  assert.deepEqual(randoms, ref.random42);

  const u = new PyRandom(42);
  const uniforms = [];
  for (let i = 0; i < 3; i += 1) uniforms.push(u.uniform(0.0, 10.0));
  assert.deepEqual(uniforms, ref.uniform42);

  const g = new PyRandom(42);
  const gauss = [];
  for (let i = 0; i < 5; i += 1) gauss.push(g.gauss(0.0, 2.0));
  assert.deepEqual(gauss, ref.gauss42);
});

test("RNG: getrandbits·shuffle이 Python과 비트 단위로 같다", () => {
  const r = new PyRandom(7);
  const bits = [];
  for (let i = 0; i < 12; i += 1) bits.push(r.getrandbits(6));
  assert.deepEqual(bits, ref.getrandbits6);

  const arr = Array.from({ length: 60 }, (_, i) => i);
  new PyRandom(7).shuffle(arr);
  assert.deepEqual(arr, ref.shuffle7);
});

// 자료(makeData) 비교 허용 오차 근거: gauss의 log 단계에서 Math.log(V8)와 CPython
// libm이 서로 다른 지점에서 1ulp씩 어긋난다(입력 0.19287…·0.31828…에서 Decimal
// 참값 비교로 확인). u·angle·mag·cos·sin·noise·y 수식과 결합 순서는 전부 비트 단위
// 일치라 최종 차이도 1ulp 수준 — 1e-12는 여유를 크게 두면서도 RNG·결합 순서 같은
// 구조적 오류는 전부 잡아내는 값이다.
const DATA_EPS = 1e-12;

test("자료: makeData(시드 42)와 splitData(시드 7, 8:2)가 참고값과 같다", () => {
  const data = makeData(60);
  assert.equal(data.length, 60);
  assert.equal(data.length, ref.make_data.length);
  for (let i = 0; i < ref.make_data.length; i += 1) {
    assertClose(data[i][0], ref.make_data[i][0], `make_data[${i}].x`, DATA_EPS);
    assertClose(data[i][1], ref.make_data[i][1], `make_data[${i}].y`, DATA_EPS);
  }

  const [train, testSet] = splitData(makeData(60));
  assert.deepEqual([train.length, testSet.length], ref.split_len);
  assert.equal(train.length + testSet.length, 60);
});

test("선형 회귀: 경사 하강법 훈련 결과가 참고값과 같다 (w·b·mse·예측 3개)", () => {
  const [train] = splitData(makeData(60));
  const model = new LinearModel();
  trainLinear(model, train); // 기본: 2000 에폭, lr 0.01 (01 원문과 동일)
  assertClose(model.w, ref.linear.w, "w");
  assertClose(model.b, ref.linear.b, "b");
  const [, testSet] = splitData(makeData(60));
  assertClose(evaluate(model, testSet), ref.linear.mse, "mse");
  assertCloseArr([1.0, 5.0, 7.0].map((x) => model.predict(x)), ref.linear.preds, "preds");
  assert.ok(mseLoss(model, train) > 0, "MSE는 0보다 커야 한다");
});

test("Dense: 초기 가중치 W가 참고값과 비트 단위로 같다 (W[i][j] = 출력 i ← 입력 j)", () => {
  const d1 = new Dense(2, 6, 3);
  assert.deepEqual(d1.W, ref.dense_2_6_s3);
  const d2 = new Dense(6, 1, 4);
  assert.deepEqual(d2.W, ref.dense_6_1_s4);
});

test("XOR: 2-1 망(3000 에폭)과 2-6-1 망(5000 에폭) 훈련 결과가 참고값과 같다", () => {
  const small = runXor([2, 1], 3000, 1.0, 1);
  assert.equal(small.correct, ref.xor_2_1.correct);
  assertCloseArr(small.preds, ref.xor_2_1.preds, "xor_2_1 preds");

  const big = runXor([2, 6, 1], 5000, 0.5, 3);
  assert.equal(big.correct, ref.xor_2_6_1.correct);
  assert.equal(big.correct, 4, "작은 다층 망은 XOR 네 개를 다 맞혀야 한다");
  assertCloseArr(big.preds, ref.xor_2_6_1.preds, "xor_2_6_1 preds");

  const data = xorData();
  assert.equal(data.length, 4);
  assert.equal(sigmoid(0), 0.5);
});

test("신호 기록: teach·피드백 신호가 카운트와 최근 목록에 남는다", () => {
  let s = emptyMlModel();
  assert.equal(s.version, 1);
  assert.deepEqual(s.signals, { teach: 0, feedbackGood: 0, feedbackBad: 0, lastSignalAt: "" });

  s = recordTeachSignal(s, { at: "2026-12-30T00:00:00.000Z" });
  assert.equal(s.signals.teach, 1);
  s = recordFeedbackSignal(s, { verdict: "good", at: "2026-12-30T00:01:00.000Z" });
  s = recordFeedbackSignal(s, { verdict: "bad", at: "2026-12-30T00:02:00.000Z" });
  assert.equal(s.signals.feedbackGood, 1);
  assert.equal(s.signals.feedbackBad, 1);
  assert.equal(s.signals.lastSignalAt, "2026-12-30T00:02:00.000Z");
  assert.equal(s.recent.length, 3);
  assert.deepEqual(s.recent.map((r) => r.kind), ["teach", "feedback", "feedback"]);

  const before = JSON.parse(JSON.stringify(s));
  const ignored = recordFeedbackSignal(s, { verdict: "중간" });
  assert.deepEqual(ignored, before, "good/bad 아닌 판정은 기록하지 않음");
});

test("저장/로드: ml-model.json이 왕복하고, 깨진 파일은 빈 상태로 시작한다", () => {
  const file = path.join(tmp, ML_MODEL_FILE_NAME);
  assert.equal(ML_MODEL_FILE_NAME, "ml-model.json");

  let s = recordTeachSignal(emptyMlModel(), { at: "2026-12-30T00:00:00.000Z" });
  s = recordFeedbackSignal(s, { verdict: "bad", at: "2026-12-30T00:00:01.000Z" });
  saveMlModel(file, s);
  const loaded = loadMlModel(file);
  assert.deepEqual(loaded, s);
  assert.equal(fs.existsSync(`${file}.tmp-${process.pid}`), false, "임시 파일은 남아 있지 않음");

  // 최근 목록은 20개로 자른다.
  let many = emptyMlModel();
  for (let i = 0; i < 25; i += 1) many = recordTeachSignal(many, { at: `t${i}` });
  assert.equal(many.recent.length, 20);
  assert.equal(many.recent.at(-1).at, "t24");

  // 카운트 제한과 깨진 입력 정리.
  const clamped = sanitizeMlModel({ signals: { teach: 99999, feedbackGood: -5 }, recent: [null, { kind: "알수없음" }, { kind: "teach" }] });
  assert.equal(clamped.signals.teach, 9999);
  assert.equal(clamped.signals.feedbackGood, 0);
  assert.deepEqual(clamped.recent, [{ kind: "teach", verdict: "", at: "" }]);

  fs.writeFileSync(path.join(tmp, "broken.json"), "{ 깨진 JSON", "utf8");
  assert.deepEqual(loadMlModel(path.join(tmp, "broken.json")), emptyMlModel());
  assert.deepEqual(loadMlModel(path.join(tmp, "없음.json")), emptyMlModel());
});

test("폐루프: 피드백 신호가 검색 조정값(coverageDelta·trust)으로 환산된다", () => {
  // 신호가 부족하면(minSamples 미만) 조정 없음.
  const few = recordFeedbackSignal(recordFeedbackSignal(emptyMlModel(), { verdict: "good" }), { verdict: "good" });
  const none = mlFeedbackBias(few);
  assert.equal(none.coverageDelta, 0, "표본 2개는 조정하지 않음");
  assert.equal(none.trust, 0.5);
  assert.equal(none.samples, 2);

  // 좋은 피드백만 있으면(신뢰 1) 엄격 방향(+maxDelta).
  let goodOnly = emptyMlModel();
  for (let i = 0; i < 5; i += 1) goodOnly = recordFeedbackSignal(goodOnly, { verdict: "good" });
  const g = mlFeedbackBias(goodOnly, { maxDelta: 0.15 });
  assert.equal(g.samples, 5);
  assert.equal(g.trust, 1);
  assertClose(g.coverageDelta, 0.15, "신뢰 1 → +maxDelta");

  // 나쁜 피드백만 있으면(신뢰 0) 너그러운 방향(-maxDelta).
  let badOnly = emptyMlModel();
  for (let i = 0; i < 4; i += 1) badOnly = recordFeedbackSignal(badOnly, { verdict: "bad" });
  const b = mlFeedbackBias(badOnly, { maxDelta: 0.15 });
  assert.equal(b.trust, 0);
  assertClose(b.coverageDelta, -0.15, "신뢰 0 → -maxDelta");

  // good:bad = 1:1 이면 신뢰 0.5 → 조정 0.
  let mixed = emptyMlModel();
  mixed = recordFeedbackSignal(mixed, { verdict: "good" });
  mixed = recordFeedbackSignal(mixed, { verdict: "bad" });
  mixed = recordFeedbackSignal(mixed, { verdict: "good" });
  mixed = recordFeedbackSignal(mixed, { verdict: "bad" });
  const m = mlFeedbackBias(mixed, { maxDelta: 0.15 });
  assert.equal(m.trust, 0.5);
  assertClose(m.coverageDelta, 0, "신뢰 0.5 → 조정 0");

  // teach 신호만으로는 피드백 조정에 영향 없음(samples는 good+bad만 셈).
  const taught = recordTeachSignal(emptyMlModel());
  const t = mlFeedbackBias(taught);
  assert.equal(t.samples, 0);
  assert.equal(t.coverageDelta, 0);

  // 빈 상태에서도 안전.
  const empty = mlFeedbackBias(emptyMlModel());
  assert.equal(empty.coverageDelta, 0);
  assert.equal(empty.samples, 0);
});

// 자율 학습 자동 신호(폐루프 배선): 위 import 블록은 기준선 지킴이(기존 줄 보존) 때문에 그대로 두고
// 새 함수만 따로 받아 쓴다.
import { mlCycleAutoSignals, recordAutoSignals } from "../ml.js";

test("자동 신호: 복습 후보 질문에서만 추출한다 (fill·gapMiss)", () => {
  // fill: 복습 질문 학습에 성공하고 더하거나 갱신한 것이 있다.
  // gapMiss: 복습 질문 학습에 실패했다.
  // 다른 출처(관심 주제)와 증분이 없는 성공은 신호가 아니다.
  const cycle = {
    processed: [
      { query: "q1", source: "question", ok: true, added: 2, updated: 0 },   // fill
      { query: "q2", source: "question", ok: false, added: 0, updated: 0 },  // gapMiss
      { query: "q3", source: "question", ok: true, added: 0, updated: 0 },   // 증분 없음 → 신호 0
      { query: "q4", source: "topic", ok: false, added: 0, updated: 0 },     // 질문 아님 → 무시
      { query: "q5", source: "topic", ok: true, added: 1, updated: 1 },      // 질문 아님 → 무시
    ],
  };
  assert.deepEqual(mlCycleAutoSignals(cycle), { fill: 1, gapMiss: 1 });
  // 잘못된 입력에도 안전하다.
  assert.deepEqual(mlCycleAutoSignals(null), { fill: 0, gapMiss: 0 });
  assert.deepEqual(mlCycleAutoSignals({ processed: "망가짐" }), { fill: 0, gapMiss: 0 });
  assert.deepEqual(mlCycleAutoSignals({ processed: [null, 3, "x"] }), { fill: 0, gapMiss: 0 });
});

test("자동 신호: recordAutoSignals가 auto 섹션에 누적하고 사람 신호는 그대로 둔다", () => {
  let s = emptyMlModel();
  assert.deepEqual(s.auto, { fill: 0, gapMiss: 0 });
  const beforeSignals = JSON.parse(JSON.stringify(s.signals));
  s = recordAutoSignals(s, { fill: 2, gapMiss: 1 });
  assert.deepEqual(s.auto, { fill: 2, gapMiss: 1 });
  assert.deepEqual(s.signals, beforeSignals, "signals(teach·feedback)는 그대로");
  s = recordAutoSignals(s, { fill: 1, gapMiss: 0 });
  assert.deepEqual(s.auto, { fill: 3, gapMiss: 1 });
  // 카운트 제한과 잘못된 입력: 음수·NaN은 0으로 센다.
  const clamped = recordAutoSignals(emptyMlModel(), { fill: -5, gapMiss: Number.NaN });
  assert.deepEqual(clamped.auto, { fill: 0, gapMiss: 0 });
  // 저장/로드 왕복에서 auto 카운트가 보존된다.
  const file = path.join(tmp, "ml-auto-roundtrip.json");
  saveMlModel(file, s);
  assert.deepEqual(loadMlModel(file).auto, { fill: 3, gapMiss: 1 });
});

test("폐루프: 자동 신호도 환산에 참여한다 — fill은 엄격 방향, gapMiss는 너그러운 방향", () => {
  // 사람 피드백 0 + fill 3 → 신뢰 1 → +maxDelta.
  const filled = recordAutoSignals(emptyMlModel(), { fill: 3 });
  const f = mlFeedbackBias(filled, { maxDelta: 0.15 });
  assert.equal(f.samples, 3);
  assert.equal(f.trust, 1);
  assertClose(f.coverageDelta, 0.15, "fill 3 → +maxDelta");

  // gapMiss 4 → 신뢰 0 → -maxDelta.
  const missed = recordAutoSignals(emptyMlModel(), { gapMiss: 4 });
  const b = mlFeedbackBias(missed, { maxDelta: 0.15 });
  assert.equal(b.trust, 0);
  assertClose(b.coverageDelta, -0.15, "gapMiss 4 → -maxDelta");

  // 사람 good 1 + fill 3 → 신뢰 1(표본 4) → 엄격 방향 유지.
  let mix = recordFeedbackSignal(emptyMlModel(), { verdict: "good" });
  mix = recordAutoSignals(mix, { fill: 3 });
  const m = mlFeedbackBias(mix, { maxDelta: 0.15 });
  assert.equal(m.samples, 4);
  assert.equal(m.trust, 1);

  // teach만 있고 자동 신호 0이면 여전히 조정 없음(samples는 good+bad만 셈).
  const taught = recordAutoSignals(recordTeachSignal(emptyMlModel()));
  assert.equal(mlFeedbackBias(taught).samples, 0);
});
