// ml.js — 미니 ML/DL 기본 구조(순수 JS, 외부 라이브러리 없음).
// G:\ai\ml-basics\01_ml_basic.py(행렬·선형 회귀)와 02_dl_basic.py(활성화 함수·다층 망)를 포팅했다.
// Python random.Random과 호환되는 MT19937을 직접 구현해 같은 시드면 같은 결과가 나온다.
// 검증: ml_ref.json(Python 3.12 참고값 12개 키)과 교차 검증 — test/ml.test.js.
import fs from "node:fs";
import path from "node:path";

export const ML_MODEL_FILE_NAME = "ml-model.json";

// ── MT19937: Python random.Random 호환 난수 발생기 ─────────────────────────
// 시드 정수 → 리틀엔디안 32비트 청크로 나눠 init_by_array에 넣는다(파이썬과 동일).
const MT_N = 624;
const MT_M = 397;
const MT_MATRIX_A = 0x9908b0df;
const MT_UPPER_MASK = 0x80000000;
const MT_LOWER_MASK = 0x7fffffff;

export function seedToWords(seed) {
  if (!Number.isSafeInteger(seed)) throw new TypeError("시드는 정수여야 합니다.");
  let s = Math.abs(seed);
  let bits = 0;
  for (let m = s; m > 0; m = Math.floor(m / 2)) bits += 1;
  const keyused = bits === 0 ? 1 : Math.floor((bits - 1) / 32) + 1;
  const words = new Array(keyused);
  for (let i = 0; i < keyused; i += 1) {
    words[i] = s % 2 ** 32;
    s = Math.floor(s / 2 ** 32);
  }
  return words;
}

export class PyRandom {
  constructor(seed = 0) {
    this.mt = new Array(MT_N).fill(0);
    this.mti = MT_N;
    this.gaussNext = null;
    this.initByArray(seedToWords(seed));
  }

  initByArray(key) {
    const keyLength = key.length;
    this.mt[0] = 19650218;
    for (let i = 1; i < MT_N; i += 1) {
      this.mt[i] = (Math.imul(1812433253, this.mt[i - 1] ^ (this.mt[i - 1] >>> 30)) + i) >>> 0;
    }
    let i = 1;
    let j = 0;
    for (let k = Math.max(MT_N, keyLength); k > 0; k -= 1) {
      this.mt[i] = ((this.mt[i] ^ Math.imul(1664525, this.mt[i - 1] ^ (this.mt[i - 1] >>> 30))) + key[j] + j) >>> 0;
      i += 1;
      j += 1;
      if (i >= MT_N) { this.mt[0] = this.mt[MT_N - 1]; i = 1; }
      if (j >= keyLength) j = 0;
    }
    for (let k = MT_N - 1; k > 0; k -= 1) {
      this.mt[i] = ((this.mt[i] ^ Math.imul(1566083941, this.mt[i - 1] ^ (this.mt[i - 1] >>> 30))) - i) >>> 0;
      i += 1;
      if (i >= MT_N) { this.mt[0] = this.mt[MT_N - 1]; i = 1; }
    }
    this.mt[0] = 0x80000000;
    this.mti = MT_N;
    this.gaussNext = null;
  }

  /** 다음 32비트 난수 하나( tempering 포함). */
  genrandUint32() {
    if (this.mti >= MT_N) {
      for (let i = 0; i < MT_N; i += 1) {
        const y = (this.mt[i] & MT_UPPER_MASK) | (this.mt[(i + 1) % MT_N] & MT_LOWER_MASK);
        this.mt[i] = this.mt[(i + MT_M) % MT_N] ^ (y >>> 1) ^ ((-(y & 1)) & MT_MATRIX_A);
      }
      this.mti = 0;
    }
    let y = this.mt[this.mti];
    this.mti += 1;
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }

  /** 0~1 사이 실수 (파이썬 random()과 동일: 53비트). */
  random() {
    const a = this.genrandUint32() >>> 5;
    const b = this.genrandUint32() >>> 6;
    return (a * 67108864 + b) * (1 / 9007199254740992);
  }

  /** [a, b) 균등 분포 (파이썬 uniform과 동일). */
  uniform(a, b) {
    return a + (b - a) * this.random();
  }

  /**
   * 가우시안 분포 (파이썬 3.12 gauss와 동일: Box-Muller).
   * 첫 호출은 cos 부분, sin 부분은 다음 호출에서 돌려준다(캐싱).
   */
  gauss(mu, sigma) {
    if (this.gaussNext !== null) {
      const r = this.gaussNext;
      this.gaussNext = null;
      return mu + sigma * r;
    }
    const u1 = this.random();
    const u2 = this.random();
    const mag = Math.sqrt(-2 * Math.log(1 - u2));
    const angle = 2 * Math.PI * u1;
    this.gaussNext = Math.sin(angle) * mag;
    return mu + sigma * Math.cos(angle) * mag;
  }

  /**
   * k비트 정수 (파이썬 getrandbits와 동일: 워드의 상위 비트를 사용).
   * k<=32: 워드 1개의 상위 k비트. k>32: 첫 워드가 하위 32비트 전체,
   * 이후 워드들은 상위 비트부터 (k=40 → (w1>>24)<<32 | w0, k=64 → (w1<<32)|w0).
   */
  getrandbits(k) {
    if (!Number.isInteger(k) || k < 0) throw new RangeError("k는 0 이상의 정수여야 합니다.");
    if (k === 0) return 0;
    if (k > 53) throw new RangeError("k는 53 이하만 지원합니다.");
    if (k <= 32) return this.genrandUint32() >>> (32 - k);
    let ret = this.genrandUint32();  // 첫 워드 = 하위 32비트 전체
    let shift = 32;
    let bits = k - 32;
    while (bits > 0) {
      const r = this.genrandUint32();
      const masked = bits < 32 ? r >>> (32 - bits) : r;
      ret += masked * 2 ** shift;
      shift += 32;
      bits -= 32;
    }
    return ret;
  }

  /** 0~n-1 균등 정수 (파이썬 _randbelow와 동일: k = n.bit_length()). */
  randbelow(n) {
    if (!Number.isInteger(n) || n <= 0) throw new RangeError("n은 1 이상의 정수여야 합니다.");
    let bits = 0;
    for (let m = n; m > 0; m = Math.floor(m / 2)) bits += 1;
    let r = this.getrandbits(bits);
    while (r >= n) r = this.getrandbits(bits);
    return r;
  }

  /** 파이썬 random.shuffle과 동일: 뒤에서 앞으로, i+1개 중 하나와 교환. */
  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = this.randbelow(i + 1);
      const t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
    return arr;
  }
}

// ── 01_ml_basic.py 포팅: 자료 → 분리 → 선형 회귀 → 경사 하강법 ─────────────

/** 숨은 규칙 y = 3x + 2 + 소음(시드 42로 재현 가능). */
export function makeData(n = 60) {
  const rng = new PyRandom(42);
  const data = [];
  for (let i = 0; i < n; i += 1) {
    const x = rng.uniform(0.0, 10.0);
    const noise = rng.gauss(0.0, 2.0);
    const y = 3.0 * x + 2.0 + noise;
    data.push([x, y]);
  }
  return data;
}

/** 훈련/시험 분리(시드 7로 섞은 뒤 8:2). */
export function splitData(data, testRatio = 0.2) {
  const arr = Array.from(data);
  new PyRandom(7).shuffle(arr);
  const cut = Math.floor(arr.length * (1.0 - testRatio));
  return [arr.slice(0, cut), arr.slice(cut)];
}

/** 직선 모델 y = w·x + b. 배울 것은 w, b 두 숫자. */
export class LinearModel {
  constructor() {
    this.w = 0.0;
    this.b = 0.0;
  }

  predict(x) {
    return this.w * x + this.b;
  }
}

/** 평균 제곱 오차(MSE) — Loss(점수). 작을수록 좋다. */
export function mseLoss(model, data) {
  let total = 0.0;
  for (const [x, y] of data) {
    const diff = model.predict(x) - y;
    total += diff * diff;
  }
  return total / data.length;
}

/** 경사 하강법 훈련. onEpoch가 있으면 200에폭마다 호출(기본: 조용히). */
export function trainLinear(model, data, { epochs = 2000, lr = 0.01, onEpoch = null } = {}) {
  const n = data.length;
  for (let epoch = 1; epoch <= epochs; epoch += 1) {
    let gradW = 0.0;
    let gradB = 0.0;
    for (const [x, y] of data) {
      const diff = model.predict(x) - y;
      gradW += 2.0 * diff * x;
      gradB += 2.0 * diff;
    }
    model.w -= (lr * gradW) / n;
    model.b -= (lr * gradB) / n;
    if (onEpoch && (epoch % 200 === 0 || epoch === 1)) onEpoch(epoch, mseLoss(model, data), model);
  }
  return model;
}

/** 평가 — 시험 자료로 실력 확인(= MSE). */
export function evaluate(model, data) {
  return mseLoss(model, data);
}

// ── 02_dl_basic.py 포팅: 활성화 함수 → Dense 층 → 다층 망 ─────────────────

/** 활성화 함수: 어떤 값이든 0~1 사이로 눌러 준다. */
export function sigmoid(z) {
  return 1.0 / (1.0 + Math.exp(-z));
}

/** 완전연결층: a = sigmoid(W·x + b). W[i][j] = 출력 유닛 i ← 입력 j. */
export class Dense {
  constructor(nIn, nOut, seed) {
    const rng = new PyRandom(seed);
    const limit = Math.sqrt(6.0 / (nIn + nOut));
    this.W = [];
    for (let i = 0; i < nOut; i += 1) {
      const row = [];
      for (let j = 0; j < nIn; j += 1) row.push(rng.uniform(-limit, limit));
      this.W.push(row);
    }
    this.b = new Array(nOut).fill(0.0);
    this._x = null;
    this._a = null;
  }

  /** 순전파: 입력을 받아 출력(활성화 후)을 돌려준다. */
  forward(x) {
    this._x = x;
    const out = [];
    for (let i = 0; i < this.W.length; i += 1) {
      let z = this.b[i];
      for (let j = 0; j < x.length; j += 1) z += this.W[i][j] * x[j];
      out.push(sigmoid(z));
    }
    this._a = out;
    return out;
  }

  /** 역전파: 출력 기울기를 받아 ① W,b 기울기 ② 이전 층으로 보낼 기울기를 돌려준다. */
  backward(dOut) {
    const nIn = this._x.length;
    const dZ = dOut.map((d, i) => d * this._a[i] * (1.0 - this._a[i]));
    const gradW = dZ.map((d) => this._x.map((xj) => d * xj));
    const gradB = dZ.slice();
    const dIn = new Array(nIn).fill(0.0);
    for (let i = 0; i < dZ.length; i += 1) {
      for (let j = 0; j < nIn; j += 1) dIn[j] += this.W[i][j] * dZ[i];
    }
    return [gradW, gradB, dIn];
  }
}

/** Dense 층들을 쌓은 신경망. sizes 예: [2, 6, 1]. */
export class NeuralNetwork {
  constructor(sizes, seed = 0) {
    this.layers = [];
    for (let i = 0; i < sizes.length - 1; i += 1) {
      this.layers.push(new Dense(sizes[i], sizes[i + 1], seed + i));
    }
    this.sizes = sizes;
  }

  forward(x) {
    let v = x;
    for (const layer of this.layers) v = layer.forward(v);
    return v;
  }

  /** 출력층부터 거꾸로 전달하며 각 층 기울기를 모은다(입력층→출력층 순서로 정렬). */
  backward(dOut) {
    const grads = [];
    let d = dOut;
    for (let i = this.layers.length - 1; i >= 0; i -= 1) {
      const [gradW, gradB, next] = this.layers[i].backward(d);
      grads.push([gradW, gradB]);
      d = next;
    }
    grads.reverse();
    return grads;
  }

  /** 한 번의 학습: 순전파 → Loss 기울기 → 역전파 → W, b 갱신. */
  trainStep(x, y, lr) {
    const out = this.forward(x);
    const dOut = out.map((o, i) => 2.0 * (o - y[i]));
    const grads = this.backward(dOut);
    for (let li = 0; li < this.layers.length; li += 1) {
      const layer = this.layers[li];
      const [gradW, gradB] = grads[li];
      for (let i = 0; i < layer.W.length; i += 1) {
        for (let j = 0; j < layer.W[i].length; j += 1) layer.W[i][j] -= lr * gradW[i][j];
        layer.b[i] -= lr * gradB[i];
      }
    }
    return out;
  }
}

/** XOR 자료: 두 입력이 서로 다를 때만 1. */
export function xorData() {
  return [
    [[0.0, 0.0], [0.0]],
    [[0.0, 1.0], [1.0]],
    [[1.0, 0.0], [1.0]],
    [[1.0, 1.0], [0.0]],
  ];
}

/** XOR 훈련+평가: 4개 모두 맞히면 성공. { preds, correct } 반환. */
export function runXor(sizes, epochs, lr, seed) {
  const data = xorData();
  const net = new NeuralNetwork(sizes, seed);
  for (let e = 0; e < epochs; e += 1) {
    for (const [x, y] of data) net.trainStep(x, y, lr);
  }
  const preds = [];
  let correct = 0;
  for (const [x, y] of data) {
    const out = net.forward(x);
    const guess = out[0] >= 0.5 ? 1 : 0;
    const want = Math.round(y[0]);
    if (guess === want) correct += 1;
    preds.push(out[0]);
  }
  return { preds, correct };
}

// ── ml-model.json: 신호 기록 저장/로드(saveLearning과 동일한 안전 저장) ────

const RECENT_LIMIT = 20;

export function emptyMlModel() {
  return {
    version: 1,
    signals: { teach: 0, feedbackGood: 0, feedbackBad: 0, lastSignalAt: "" },
    // auto: 자율 학습이 남기는 기계적 결과 신호(fill·gapMiss). 가치 판단 신호(signals)와 따로 센다.
    auto: { fill: 0, gapMiss: 0 },
    recent: [],
  };
}

function clampCount(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(9999, Math.floor(n)));
}

/** 깨진 필드는 정리한다. 저장본과 로드본이 항상 같은 모양이게. */
export function sanitizeMlModel(data) {
  const d = data && typeof data === "object" && !Array.isArray(data) ? data : {};
  const s = d.signals && typeof d.signals === "object" ? d.signals : {};
  const recent = [];
  for (const r of Array.isArray(d.recent) ? d.recent : []) {
    if (!r || typeof r !== "object") continue;
    const kind = r.kind === "teach" || r.kind === "feedback" ? r.kind : null;
    if (!kind) continue;
    recent.push({
      kind,
      verdict: kind === "feedback" && (r.verdict === "good" || r.verdict === "bad") ? r.verdict : "",
      at: typeof r.at === "string" ? r.at.slice(0, 40) : "",
    });
  }
  return {
    version: 1,
    signals: {
      teach: clampCount(s.teach),
      feedbackGood: clampCount(s.feedbackGood),
      feedbackBad: clampCount(s.feedbackBad),
      lastSignalAt: typeof s.lastSignalAt === "string" ? s.lastSignalAt.slice(0, 40) : "",
    },
    auto: {
      fill: clampCount(d.auto?.fill),
      gapMiss: clampCount(d.auto?.gapMiss),
    },
    recent: recent.slice(-RECENT_LIMIT),
  };
}

/** ml-model.json을 읽는다. 없거나 깨졌으면 빈 상태로 시작한다. */
export function loadMlModel(file) {
  try {
    return sanitizeMlModel(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return emptyMlModel();
  }
}

/** ml-model.json에 저장한다. 임시 파일에 쓴 뒤 바꿔 끼운다(saveLearning과 동일 패턴). */
export function saveMlModel(file, state) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(sanitizeMlModel(state), null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 대화 학습 신호: teach 블록 저장 성공 뒤에 기록한다. */
export function recordTeachSignal(state, { at = "" } = {}) {
  const s = sanitizeMlModel(state);
  s.signals.teach = Math.min(9999, s.signals.teach + 1);
  s.signals.lastSignalAt = at || new Date().toISOString();
  s.recent.push({ kind: "teach", verdict: "", at: s.signals.lastSignalAt });
  s.recent = s.recent.slice(-RECENT_LIMIT);
  return s;
}

/** !학습 피드백 신호: good/bad를 저장 성공 뒤에 기록한다. */
export function recordFeedbackSignal(state, { verdict, at = "" } = {}) {
  const s = sanitizeMlModel(state);
  if (verdict === "good") s.signals.feedbackGood = Math.min(9999, s.signals.feedbackGood + 1);
  else if (verdict === "bad") s.signals.feedbackBad = Math.min(9999, s.signals.feedbackBad + 1);
  else return s;
  s.signals.lastSignalAt = at || new Date().toISOString();
  s.recent.push({ kind: "feedback", verdict, at: s.signals.lastSignalAt });
  s.recent = s.recent.slice(-RECENT_LIMIT);
  return s;
}

/**
 * 자율 학습 한 주기 결과에서 기계적 신호를 추린다 (순수 함수, side effect 없음).
 * 복습 후보 질문(source === "question")만 본다:
 *  - fill: 학습에 성공하고 새 지식을 더하거나 갱신했다 (모르는 질문을 스스로 채움)
 *  - gapMiss: 학습에 실패했다 (모르는 질문을 채우지 못함)
 * 다른 출처(관심 주제 등)의 성공·실패는 신호로 바꾸지 않는다 — 공백 메우기가 아니라 평시의 학습이기 때문이다.
 */
export function mlCycleAutoSignals(cycleResult) {
  const out = { fill: 0, gapMiss: 0 };
  const processed = cycleResult && Array.isArray(cycleResult.processed) ? cycleResult.processed : [];
  for (const item of processed) {
    if (!item || typeof item !== "object" || item.source !== "question") continue;
    if (item.ok === false) out.gapMiss += 1;
    else if ((Number(item.added) || 0) + (Number(item.updated) || 0) > 0) out.fill += 1;
  }
  return out;
}

/** 자율 학습 기계 신호를 누적한다 (저장 성공 뒤에 호출). signals.lastSignalAt은 건드리지 않는다. */
export function recordAutoSignals(state, { fill = 0, gapMiss = 0 } = {}) {
  const s = sanitizeMlModel(state);
  const f = clampCount(fill);
  const g = clampCount(gapMiss);
  if (f > 0) s.auto.fill = Math.min(9999, s.auto.fill + f);
  if (g > 0) s.auto.gapMiss = Math.min(9999, s.auto.gapMiss + g);
  return s;
}

// ── 폐루프: 피드백 신호 → 검색 동작 반영 ────────────────────────────────────
// !학습 피드백(good/bad)과 자율 학습 기계 신호(auto.fill·auto.gapMiss) 누적을 신뢰도로
// 환산해 지식 검색의 최소 커버리지(minCoverage)를 조정한다. 신뢰도가 높으면(좋은 신호 많음)
// 검색을 더 엄격게 해 관련 있는 조각만 인용하고, 낮으면(나쁜 신호 많음) 너그럽게 해 누락을
// 줄인다. 신호가 충분하지 않으면 조정하지 않는다.

/**
 * 신호에서 검색 조정값을 만든다 (순수 함수, side effect 없음).
 * @param {object} mlModel ml-model.json 상태 (loadMlModel/recordFeedbackSignal 결과)
 * @param {{ minSamples?: number, maxDelta?: number }} [opts] 최소 표본·최대 조정폭
 * @returns {{ coverageDelta: number, trust: number, samples: number }}
 *   coverageDelta: minCoverage에 더할 값(음수=너그럽게, 양수=엄격하게), trust: 0~1 신뢰도, samples: good+bad(자동 신호 포함)
 */
export function mlFeedbackBias(mlModel, { minSamples = 3, maxDelta = 0.15 } = {}) {
  const clean = sanitizeMlModel(mlModel);
  // 자율 학습 기계 신호도 함께 환산한다: fill은 good으로, gapMiss는 bad으로 센다.
  const good = clean.signals.feedbackGood + clean.auto.fill;
  const bad = clean.signals.feedbackBad + clean.auto.gapMiss;
  const samples = good + bad;
  const min = Number.isFinite(Number(minSamples)) ? Number(minSamples) : 3;
  const max = Number.isFinite(Number(maxDelta)) ? Number(maxDelta) : 0.15;
  if (samples < min) return { coverageDelta: 0, trust: 0.5, samples };
  const trust = good / samples; // 0~1, 높을수록 좋은 피드백 비율이 큼
  // trust=0.5 → 0, trust=1 → +max, trust=0 → -max (선형)
  const coverageDelta = Math.max(-max, Math.min(max, (trust - 0.5) * 2 * max));
  return { coverageDelta, trust, samples };
}
