// 로컬 음성 대화 시험: 오디오 변환, 말로 읽기 좋은 글 정리, Whisper 인식기, 로컬 모델 두뇌,
// Windows TTS 호출, 끼어들기·실패 처리를 실제 마이크·모델·디스코드 없이 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createVoiceBrain, createVoiceSession, createWhisperTranscriber, createWindowsTts, parseWav, pcm48kStereoTo16kFloat, speechText,
  trimPcmSilence, wavToDiscordRawPcm,
} from "../voice.js";

function makeWav({ sampleRate = 48000, channels = 1, samples }) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(samples[i], i * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
function tone(seconds, sampleRate, amplitude, freq = 440) {
  const n = Math.round(seconds * sampleRate);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * amplitude);
  return out;
}
const concat = (...arrays) => {
  const total = arrays.reduce((n, a) => n + a.length, 0);
  const out = new Int16Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
};

test("음성 오디오 변환: WAV 읽기·무음 자르기·48kHz 스테레오 PCM·16kHz 모노 변환", () => {
  const wav = makeWav({ sampleRate: 16000, channels: 1, samples: concat(new Int16Array(800), tone(0.2, 16000, 8000), new Int16Array(800)) });
  const parsed = parseWav(wav);
  assert.equal(parsed.sampleRate, 16000);
  assert.equal(parsed.channels, 1);
  assert.equal(parsed.bitsPerSample, 16);
  assert.equal(parsed.pcm.length, (800 + 3200 + 800) * 2);
  assert.throws(() => parseWav(Buffer.from("not a wav")), /WAV 형식이 올바르지 않습니다/);

  const raw = wavToDiscordRawPcm(wav, { trimSilence: true });
  const frames = raw.length / 4;
  assert.equal(raw.length % 4, 0);
  assert.ok(frames >= 0.25 * 48000 && frames <= 0.3 * 48000, `앞뒤 무음을 자른 48kHz 프레임 수: ${frames}`);
  assert.equal(raw.readInt16LE(0), raw.readInt16LE(2), "모노는 좌우 채널이 같다");
  const full = wavToDiscordRawPcm(wav, { trimSilence: false });
  assert.equal(full.length / 4, 4800 * 3, "16kHz 4800프레임 → 48kHz 14400프레임");

  const silent = makeWav({ sampleRate: 16000, channels: 1, samples: new Int16Array(1600) });
  assert.equal(trimPcmSilence(parseWav(silent).pcm, 1, 16000).length, 0, "완전한 무음은 빈 버퍼");
  assert.equal(wavToDiscordRawPcm(silent).length, 0);

  // 48kHz 스테레오 → 16kHz 모노 (3프레임 평균)
  const stereo = Buffer.alloc(480 * 4);
  for (let i = 0; i < 480; i++) {
    stereo.writeInt16LE(1000, i * 4);
    stereo.writeInt16LE(3000, i * 4 + 2);
  }
  const mono = pcm48kStereoTo16kFloat(stereo);
  assert.equal(mono.length, 160);
  for (const v of mono) assert.ok(Math.abs(v - 2000 / 32768) < 1e-6);
});

test("말로 읽기 좋은 글: 마크다운·이모지·URL을 정리하고 길이를 제한한다", () => {
  assert.equal(speechText("**안녕** `코드` 😊 https://example.com"), "안녕 코드 링크");
  assert.equal(speechText("  여러   줄\n\n입니다  "), "여러 줄 입니다");
  assert.equal(speechText("```js\nconsole.log(1)\n``` 결과"), "결과");
  const long = "첫 번째 문장입니다. " + "아주 긴 문장 ".repeat(80);
  const cut = speechText(long, 60);
  assert.ok(cut.length <= 61, String(cut.length));
  assert.ok(cut.endsWith(".") || cut.endsWith("…"), cut);
  assert.equal(speechText("   "), "");
});

test("Whisper 인식기: 처음 한 번만 모델을 불러오고 한국어로 인식하며 실패하면 다시 시도한다", async () => {
  const loads = [];
  const calls = [];
  let failNext = false;
  const transcriber = createWhisperTranscriber({
    model: "Xenova/whisper-small",
    cacheDir: "C:/cache",
    loadPipeline: async (opts) => {
      loads.push(opts);
      if (failNext) {
        failNext = false;
        throw new Error("모델 로드 실패");
      }
      return async (audio, options) => {
        calls.push({ audio, options });
        return { text: "  안녕하세요 반갑습니다  " };
      };
    },
  });
  assert.equal(await transcriber.transcribe(new Float32Array(100)), "", "너무 짧은 소리는 무시");
  assert.equal(loads.length, 0);
  const audio = new Float32Array(16000);
  assert.equal(await transcriber.transcribe(audio), "안녕하세요 반갑습니다");
  assert.equal(await transcriber.transcribe(audio), "안녕하세요 반갑습니다");
  assert.equal(loads.length, 1, "파이프라인은 한 번만 로드");
  assert.equal(loads[0].model, "Xenova/whisper-small");
  assert.equal(loads[0].dtype, "q8");
  assert.equal(calls[0].options.language, "ko");
  assert.equal(calls[0].options.task, "transcribe");

  // 로드 실패 뒤 다음 호출에서 다시 시도한다
  const retry = createWhisperTranscriber({
    loadPipeline: async () => {
      loads.push("retry");
      if (loads.filter((x) => x === "retry").length === 1) throw new Error("첫 로드 실패");
      return async () => ({ text: "다시 성공" });
    },
  });
  await assert.rejects(() => retry.transcribe(audio), /첫 로드 실패/);
  assert.equal(await retry.transcribe(audio), "다시 성공");
});

test("로컬 모델 두뇌: 짧은 대화 맥락을 이어 가고 실패·빈 답변은 오류로 알린다", async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url: String(url), opts, body: JSON.parse(opts.body) });
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: " **대구는 맑아요** 😊 " } }] }) };
  };
  const brain = createVoiceBrain({ baseUrl: "http://127.0.0.1:8080/v1/", model: "qwen4", apiKey: "test-key", maxHistory: 4, fetchImpl });
  assert.equal(brain.endpoint, "http://127.0.0.1:8080/v1/chat/completions");
  const a1 = await brain.ask("대구 날씨 어때?");
  assert.match(a1, /대구는 맑아요/);
  assert.equal(calls[0].url, "http://127.0.0.1:8080/v1/chat/completions");
  assert.equal(calls[0].opts.headers.Authorization, "Bearer test-key");
  assert.equal(calls[0].body.model, "qwen4");
  assert.equal(calls[0].body.stream, false);
  assert.equal(calls[0].body.messages[0].role, "system");
  assert.match(calls[0].body.messages[0].content, /한국어/);
  assert.deepEqual(calls[0].body.messages.slice(1), [{ role: "user", content: "대구 날씨 어때?" }]);

  await brain.ask("내일은?");
  assert.deepEqual(calls[1].body.messages.slice(1).map((m) => m.role), ["user", "assistant", "user"], "대화 맥락을 함께 보낸다");
  assert.equal(brain.history.length, 4, "maxHistory만큼만 보관");
  await brain.ask("또?");
  assert.ok(brain.history.length <= 4);
  brain.reset();
  assert.equal(brain.history.length, 0);

  const fail = createVoiceBrain({ baseUrl: "http://127.0.0.1:8080/v1", fetchImpl: async () => ({ ok: false, status: 503 }) });
  await assert.rejects(() => fail.ask("질문"), /HTTP 503/);
  const empty = createVoiceBrain({ baseUrl: "http://127.0.0.1:8080/v1", fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "  " } }] }) }) });
  await assert.rejects(() => empty.ask("질문"), /빈 답변/);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(() => brain.ask("취소", { signal: aborted.signal }), "이미 취소된 요청");
  assert.throws(() => createVoiceBrain({ baseUrl: "" }), /LOCAL_BASE_URL/);
});

test("Windows TTS 호출: 한국어 텍스트를 base64로 안전하게 넘기고 WAV를 Discord PCM으로 바꾼다", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-tts-test-"));
  const spawns = [];
  const wavFor = () => makeWav({ sampleRate: 48000, channels: 1, samples: concat(new Int16Array(2400), tone(0.15, 48000, 6000), new Int16Array(2400)) });
  const makeSpawn = (fail = false) => (cmd, args, opts) => {
    spawns.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    queueMicrotask(() => {
      if (fail) {
        child.stderr.emit("data", "voice not found");
        child.emit("exit", 1);
      } else {
        fs.writeFileSync(args[6], wavFor());
        child.emit("exit", 0);
      }
    });
    return child;
  };
  const tts = createWindowsTts({ voice: "Microsoft Heami Desktop", rate: 1, tmpDir, spawnImpl: makeSpawn(false) });
  const raw = await tts.synthesize("**안녕하세요** 😊");
  assert.ok(raw.length > 0);
  assert.equal(raw.length % 4, 0);
  assert.equal(spawns[0].cmd, "powershell.exe");
  assert.ok(spawns[0].args.includes("-NoProfile") && spawns[0].args.includes("-NonInteractive"));
  const outWav = spawns[0].args[6];
  assert.equal(Buffer.from(spawns[0].args[7], "base64").toString("utf8"), "안녕하세요", "마크다운·이모지를 정리한 글을 전달");
  assert.equal(Buffer.from(spawns[0].args[8], "base64").toString("utf8"), "Microsoft Heami Desktop");
  assert.equal(spawns[0].args[9], "1");
  assert.equal(fs.existsSync(outWav), false, "임시 WAV는 지운다");

  const bad = createWindowsTts({ tmpDir, spawnImpl: makeSpawn(true) });
  await assert.rejects(() => bad.synthesize("안녕"), /음성 합성 실패.*voice not found/);
  const empty = createWindowsTts({ tmpDir, spawnImpl: makeSpawn(false) });
  await assert.rejects(() => empty.synthesize("   "), /읽을 답변이 비어 있습니다/);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("음성 대화 세션: 인식→답변→합성→재생, 말 끼어들기, 실패 처리", async () => {
  const logs = [];
  const played = [];
  const synthesized = [];
  const stopped = [];
  const transcribe = async (audio) => (audio[0] === 1 ? "대구 날씨 어때?" : "");
  const ask = async (text, { signal }) => {
    if (text === "대구 날씨 어때?") return "**맑고** 영하 5도예요 😊";
    if (text === "실패") throw new Error("모델 오류");
    return "두 번째 답";
  };
  const synthesize = async (text) => {
    synthesized.push(text);
    return Buffer.from(`pcm:${text}`);
  };
  const play = async (audio) => {
    played.push(String(audio));
  };
  const session = createVoiceSession({
    transcribe,
    ask,
    synthesize,
    play,
    stop: () => stopped.push(1),
    log: (level, msg) => logs.push(`${level}:${msg}`),
  });

  await session.enqueueUtterance(new Float32Array(2000).fill(0)); // 인식 결과 빈 문자열 → 아무것도 안 함
  assert.equal(played.length, 0);
  await session.enqueueUtterance(new Float32Array(100).fill(1)); // 너무 짧음 → 무시
  assert.equal(played.length, 0);

  await session.enqueueUtterance(new Float32Array(2000).fill(1));
  assert.equal(synthesized[0], "맑고 영하 5도예요");
  assert.equal(played[0], "pcm:맑고 영하 5도예요");
  assert.ok(logs.some((l) => l.includes("음성 질문 인식:")), "인식 결과는 글자 수만 로그에 남긴다");
  assert.ok(!logs.some((l) => l.includes("대구 날씨 어때")), "질문 내용은 로그에 남기지 않는다");

  // 모델 실패 → 미리 정한 안내 문구를 대신 읽어 준다
  const failSession = createVoiceSession({
    transcribe: async () => "실패",
    ask,
    synthesize: async (t) => {
      synthesized.push(t);
      return Buffer.from(`pcm:${t}`);
    },
    play,
    log: (level, msg) => logs.push(`${level}:${msg}`),
  });
  await failSession.enqueueUtterance(new Float32Array(2000));
  assert.match(synthesized[1], /죄송해요/);
  assert.ok(logs.some((l) => l.includes("답변 생성 실패")));

  // 말 끼어들기: 처리 중에 새 발화가 시작되면 이전 요청을 취소하고 새 답만 재생한다
  let firstReject = null;
  let startedFirst = null;
  const firstStarted = new Promise((resolve) => {
    startedFirst = resolve;
  });
  const played2 = [];
  let transcribeCount = 0;
  const bargeSession = createVoiceSession({
    transcribe: async () => {
      transcribeCount++;
      return transcribeCount === 1 ? "첫 질문" : "두 번째 질문";
    },
    ask: (text, { signal }) => {
      if (text === "첫 질문") {
        startedFirst();
        return new Promise((_resolve, reject) => {
          firstReject = reject;
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      return new Promise((resolve) => setTimeout(() => resolve("두 번째 답"), 5));
    },
    synthesize: async (t) => Buffer.from(t),
    play: async (audio) => {
      played2.push(String(audio));
    },
    stop: () => stopped.push(2),
    log: () => {},
  });
  const p1 = bargeSession.enqueueUtterance(new Float32Array(2000));
  await firstStarted;
  bargeSession.bargeIn();
  await p1;
  const p2 = bargeSession.enqueueUtterance(new Float32Array(2000));
  await p2;
  assert.equal(played2.length, 1);
  assert.equal(played2[0], "두 번째 답");
  assert.ok(firstReject);
  assert.ok(stopped.length >= 1);
});
