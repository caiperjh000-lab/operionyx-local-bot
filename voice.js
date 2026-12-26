// 로컬 음성 대화: Discord 음성 수신(Opus→PCM) → 로컬 Whisper(STT) → Basalt/Qwen4(LLM) → Windows SAPI 한국어 TTS → Discord 재생.
// 클라우드 API나 유료 키 없이 동작한다. 음성은 파일로 저장하지 않고, 대화 맥락은 메모리에만 둔다.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

export const VOICE_DEFAULT_STT_MODEL = "Xenova/whisper-small";
export const VOICE_DEFAULT_TTS_VOICE = "Microsoft Heami Desktop";
export const VOICE_SILENCE_MS = 900;
export const VOICE_MAX_UTTERANCE_MS = 30_000;
export const VOICE_VAD_RMS = 500;
export const VOICE_END_SILENCE_MS = 800;
export const VOICE_MIN_SPEECH_MS = 150;
export const VOICE_MIN_PEAK_RMS = 800;
export const VOICE_BARGE_MIN_MS = 400;
export const VOICE_BARGE_RMS = 900;
export const VOICE_SAMPLE_RATE = 48_000;
export const VOICE_FALLBACK_TEXT = "죄송해요. 지금은 답변을 만들지 못했어요.";
export const VOICE_SYSTEM_PROMPT =
  "너는 디스코드 음성 대화 비서다. 반드시 한국어로, 자연스럽고 짧게 1~3문장으로 답해라. " +
  "말로 읽을 것이므로 마크다운, 목록, 이모지, URL, 코드 블록은 쓰지 마라. 모르면 모른다고 솔직하게 말해라.";

/** WAV(PCM 16-bit) 파일을 읽어 fmt와 data를 돌려준다. 지원하지 않는 형식이면 오류. */
export function parseWav(buffer) {
  const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
  if (b.length < 44 || b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("WAV 형식이 올바르지 않습니다.");
  }
  let off = 12;
  let fmt = null;
  let data = null;
  while (off + 8 <= b.length) {
    const id = b.toString("ascii", off, off + 4);
    const size = b.readUInt32LE(off + 4);
    const start = off + 8;
    if (id === "fmt ") {
      if (size < 16 || start + size > b.length) throw new Error("WAV 형식이 올바르지 않습니다.");
      fmt = {
        audioFormat: b.readUInt16LE(start),
        channels: b.readUInt16LE(start + 2),
        sampleRate: b.readUInt32LE(start + 4),
        bitsPerSample: b.readUInt16LE(start + 14),
      };
    } else if (id === "data") {
      data = b.subarray(start, Math.min(b.length, start + size));
      break;
    }
    off = start + size + (size % 2);
  }
  if (!fmt || !data) throw new Error("WAV 형식이 올바르지 않습니다.");
  if (fmt.audioFormat !== 1 || fmt.bitsPerSample !== 16 || fmt.channels < 1 || fmt.channels > 2 || !fmt.sampleRate) {
    throw new Error("WAV 형식이 올바르지 않습니다 (PCM 16-bit만 지원).");
  }
  return { ...fmt, pcm: data };
}

/** PCM 16-bit에서 앞뒤 무음을 잘라 낸다. 소리가 전혀 없으면 빈 Buffer. */
export function trimPcmSilence(pcm, channels, sampleRate, { threshold = 180, padMs = 30 } = {}) {
  const frameBytes = channels * 2;
  const frames = Math.floor(pcm.length / frameBytes);
  if (!frames) return Buffer.alloc(0);
  const isLoud = (frame) => {
    let peak = 0;
    for (let c = 0; c < channels; c++) peak = Math.max(peak, Math.abs(pcm.readInt16LE(frame * frameBytes + c * 2)));
    return peak >= threshold;
  };
  let first = -1;
  let last = -1;
  for (let i = 0; i < frames; i++) {
    if (isLoud(i)) {
      if (first < 0) first = i;
      last = i;
    }
  }
  if (first < 0) return Buffer.alloc(0);
  const pad = Math.round((sampleRate * padMs) / 1000);
  const start = Math.max(0, first - pad);
  const end = Math.min(frames, last + 1 + pad);
  return Buffer.from(pcm.subarray(start * frameBytes, end * frameBytes));
}

function resampleChannel(pcm, channels, channel, srcRate, dstRate) {
  const frames = Math.floor(pcm.length / (channels * 2));
  const outFrames = Math.max(0, Math.floor((frames * dstRate) / srcRate));
  const out = new Int16Array(outFrames);
  const ratio = srcRate / dstRate;
  for (let i = 0; i < outFrames; i++) {
    const pos = i * ratio;
    const i0 = Math.min(frames - 1, Math.floor(pos));
    const i1 = Math.min(frames - 1, i0 + 1);
    const frac = pos - i0;
    const a = pcm.readInt16LE((i0 * channels + channel) * 2);
    const b = pcm.readInt16LE((i1 * channels + channel) * 2);
    out[i] = Math.round(a + (b - a) * frac);
  }
  return out;
}

/** WAV(PCM 16-bit)를 Discord 재생용 48kHz 스테레오 16-bit PCM으로 바꾼다. TTS 앞뒤 무음은 기본으로 자른다. */
export function wavToDiscordRawPcm(wavBuffer, { trimSilence = true, gain = 1 } = {}) {
  const wav = parseWav(wavBuffer);
  let pcm = wav.pcm;
  if (trimSilence) pcm = trimPcmSilence(pcm, wav.channels, wav.sampleRate);
  if (!pcm.length) return Buffer.alloc(0);
  const left = resampleChannel(pcm, wav.channels, 0, wav.sampleRate, VOICE_SAMPLE_RATE);
  const right = wav.channels === 2 ? resampleChannel(pcm, wav.channels, 1, wav.sampleRate, VOICE_SAMPLE_RATE) : left;
  const g = Number.isFinite(gain) && gain > 0 ? gain : 1;
  const amp = (v) => Math.max(-32768, Math.min(32767, Math.round(v * g)));
  const out = Buffer.alloc(left.length * 4);
  for (let i = 0; i < left.length; i++) {
    out.writeInt16LE(amp(left[i]), i * 4);
    out.writeInt16LE(amp(right[i]), i * 4 + 2);
  }
  return out;
}

/** Discord 수신 PCM(48kHz 스테레오 16-bit)을 Whisper 입력(16kHz 모노 Float32)으로 바꾼다. */
export function pcm48kStereoTo16kFloat(pcm) {
  const frames = Math.floor(pcm.length / 4);
  const out = new Float32Array(Math.floor(frames / 3));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let k = 0; k < 3; k++) {
      const f = i * 3 + k;
      const l = pcm.readInt16LE(f * 4) / 32768;
      const r = pcm.readInt16LE(f * 4 + 2) / 32768;
      sum += (l + r) / 2;
    }
    out[i] = sum / 3;
  }
  return out;
}

/** TTS로 읽기 좋게 마크다운·이모지·URL을 정리하고 길이를 제한한다. */
export function speechText(text, maxChars = 350) {
  let s = String(text ?? "");
  s = s.replace(/```[\s\S]*?```/g, " ").replace(/`([^`]*)`/g, "$1");
  s = s.replace(/https?:\/\/\S+/gi, " 링크 ");
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, " ");
  s = s.replace(/[*_~#>|]/g, "");
  s = s.replace(/\p{Extended_Pictographic}/gu, " ");
  s = s.replace(/\s+/g, " ").trim();
  if (s.length <= maxChars) return s;
  const slice = s.slice(0, maxChars);
  const cutAt = Math.max(slice.lastIndexOf("."), slice.lastIndexOf("?"), slice.lastIndexOf("!"), slice.lastIndexOf("다 "), slice.lastIndexOf("요 "));
  if (cutAt >= Math.floor(maxChars * 0.5)) return slice.slice(0, cutAt + 1).trim();
  return `${slice.trim()}…`;
}

/** 로컬 Whisper(@huggingface/transformers) 음성 인식기. 모델은 처음 쓸 때 한 번만 불러온다. */
export function createWhisperTranscriber({ model = VOICE_DEFAULT_STT_MODEL, cacheDir = "", dtype = "q8", language = "ko", loadPipeline } = {}) {
  let pipePromise = null;
  const load = async () => {
    if (typeof loadPipeline === "function") return loadPipeline({ model, cacheDir, dtype });
    const mod = await import("@huggingface/transformers");
    const { pipeline, env } = mod;
    if (cacheDir) {
      fs.mkdirSync(cacheDir, { recursive: true });
      env.cacheDir = cacheDir;
    }
    env.allowLocalModels = false;
    return pipeline("automatic-speech-recognition", model, { dtype });
  };
  const getPipe = () => {
    if (!pipePromise) {
      pipePromise = Promise.resolve()
        .then(load)
        .catch((e) => {
          pipePromise = null;
          throw e;
        });
    }
    return pipePromise;
  };
  return {
    model,
    async load() {
      await getPipe();
    },
    async transcribe(audioFloat32) {
      if (!audioFloat32 || audioFloat32.length < VOICE_SAMPLE_RATE * 0.1) return "";
      const pipe = await getPipe();
      const output = await pipe(audioFloat32, { language, task: "transcribe", chunk_length_s: 30, stride_length_s: 5, max_new_tokens: 96 });
      const text = typeof output === "string" ? output : output?.text;
      const cleaned = String(text ?? "").replace(/\s+/g, " ").trim();
      return isLikelyHallucination(cleaned) ? "" : cleaned;
    },
  };
}

// Whisper가 무음·잡음에서 자주 지어내는 방송/자막 문구는 실제 발화로 보지 않는다.
const HALLUCINATION_PATTERNS = [
  /^(?:MBC|KBS|SBS|EBS|JTBC|YTN|MBN|TV조선|채널A)\s*(?:뉴스|스포츠)/i,
  /자막\s*(?:제공|제작|번역|편집)/,
  /구독과\s*좋아요|좋아요와\s*구독|시청해\s*주셔서\s*감사/,
  /^(?:Thank you for watching|Thanks for watching|Subtitles?\s*(?:by|provided)|Amara\.org)/i,
  /^\[?(?:음악|박수|웃음|웅성거림)\]?$/,
];
export function isLikelyHallucination(text) {
  const s = String(text ?? "").trim();
  if (!s) return false;
  return HALLUCINATION_PATTERNS.some((re) => re.test(s));
}

const WINDOWS_TTS_SCRIPT = [
  "param([string]$OutPath, [string]$TextB64, [string]$VoiceB64, [int]$Rate = 0)",
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Speech",
  "$text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($TextB64))",
  "$voice = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($VoiceB64))",
  "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
  "$s.SelectVoice($voice)",
  "$s.Rate = $Rate",
  "$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)",
  "$s.SetOutputToWaveFile($OutPath, $fmt)",
  "$s.Speak($text)",
  "$s.Dispose()",
  "",
].join("\r\n");

/** Windows 내장 음성(SAPI)으로 한국어 TTS를 만들어 48kHz 스테레오 PCM으로 돌려준다. */
export function createWindowsTts({ voice = VOICE_DEFAULT_TTS_VOICE, rate = 0, powershell = "powershell.exe", timeoutMs = 30_000, spawnImpl = spawn, tmpDir = "" } = {}) {
  let dir = tmpDir;
  let scriptPath = null;
  const ensureScript = () => {
    if (scriptPath) return scriptPath;
    if (!dir) dir = fs.mkdtempSync(path.join(os.tmpdir(), "operionyx-voice-"));
    else fs.mkdirSync(dir, { recursive: true });
    scriptPath = path.join(dir, "tts.ps1");
    fs.writeFileSync(scriptPath, WINDOWS_TTS_SCRIPT, "ascii");
    return scriptPath;
  };
  const clampedRate = Math.max(-10, Math.min(10, Math.round(Number(rate) || 0)));
  return {
    voice,
    async synthesize(text) {
      const cleaned = speechText(text, 600);
      if (!cleaned) throw new Error("읽을 답변이 비어 있습니다.");
      const script = ensureScript();
      const wavPath = path.join(dir, `tts-${randomUUID()}.wav`);
      const textB64 = Buffer.from(cleaned, "utf8").toString("base64");
      const voiceB64 = Buffer.from(String(voice), "utf8").toString("base64");
      try {
        await new Promise((resolve, reject) => {
          let stderr = "";
          let settled = false;
          const done = (fn, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            fn(value);
          };
          const child = spawnImpl(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, wavPath, textB64, voiceB64, String(clampedRate)], {
            windowsHide: true,
            stdio: ["ignore", "ignore", "pipe"],
          });
          const timer = setTimeout(() => {
            try {
              child.kill();
            } catch {
              /* 이미 끝났을 수 있음 */
            }
            done(reject, new Error("음성 합성 시간 초과"));
          }, timeoutMs);
          timer.unref?.();
          child.stderr?.on("data", (d) => {
            if (stderr.length < 2000) stderr += String(d);
          });
          child.on("error", (e) => done(reject, new Error(`음성 합성 실행 실패: ${e?.code || e?.message || e}`)));
          child.on("exit", (code) => {
            if (code === 0) done(resolve);
            else done(reject, new Error(`음성 합성 실패: ${stderr.replace(/\s+/g, " ").trim().slice(0, 160) || `exit ${code}`}`));
          });
        });
        // Windows TTS 음량이 작게 들릴 수 있어 조금 키운다 (1.8배, 클리핑 방지)
        const raw = wavToDiscordRawPcm(fs.readFileSync(wavPath), { trimSilence: true, gain: 1.8 });
        if (!raw.length) throw new Error("음성 합성 결과가 비어 있습니다.");
        return raw;
      } finally {
        try {
          fs.rmSync(wavPath, { force: true });
        } catch {
          /* 임시 파일 정리 실패는 무시 */
        }
      }
    },
  };
}

/** 로컬 Qwen4(OpenAI 호환 chat completions)와 짧은 음성 대화를 이어 가는 두뇌. */
export function createVoiceBrain({ baseUrl, model = "qwen4", apiKey = "", systemPrompt = VOICE_SYSTEM_PROMPT, maxHistory = 8, maxTokens = 256, temperature = 0.6, timeoutMs = 60_000, fetchImpl = globalThis.fetch } = {}) {
  const root = String(baseUrl ?? "").replace(/\/+$/, "");
  if (!root) throw new Error("음성 대화에 쓸 로컬 모델 주소(LOCAL_BASE_URL)가 비어 있습니다.");
  const endpoint = `${root}/chat/completions`;
  const history = [];
  return {
    endpoint,
    get history() {
      return history.slice();
    },
    reset() {
      history.length = 0;
    },
    async ask(text, { signal } = {}) {
      const question = String(text ?? "").trim();
      if (!question) throw new Error("음성 질문이 비어 있습니다.");
      if (signal?.aborted) throw new Error("요청이 취소되었습니다.");
      const messages = [{ role: "system", content: systemPrompt }, ...history.slice(-maxHistory), { role: "user", content: question }];
      const ac = new AbortController();
      const onAbort = () => ac.abort(signal?.reason);
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }
      const timer = setTimeout(() => ac.abort(new Error("timeout")), timeoutMs);
      timer.unref?.();
      try {
        const res = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
          body: JSON.stringify({ model: model || undefined, messages, max_tokens: maxTokens, temperature, stream: false }),
          signal: ac.signal,
        });
        if (!res?.ok) throw new Error(`로컬 모델 응답 오류 (HTTP ${res?.status ?? "?"})`);
        let data;
        try {
          data = await res.json();
        } catch {
          throw new Error("로컬 모델 응답을 읽지 못했어요");
        }
        const content = data?.choices?.[0]?.message?.content;
        const answer = String(Array.isArray(content) ? content.map((c) => c?.text ?? "").join(" ") : (content ?? ""))
          .replace(/\s+/g, " ")
          .trim();
        if (!answer) throw new Error("로컬 모델이 빈 답변을 보냈습니다.");
        history.push({ role: "user", content: question }, { role: "assistant", content: answer });
        while (history.length > maxHistory) history.shift();
        return answer;
      } catch (e) {
        if (signal?.aborted) throw e;
        if (ac.signal.aborted) throw new Error("로컬 모델 응답 시간 초과");
        throw e;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}

/** 한 번의 음성 발화(16kHz 모노 Float32)를 인식→답변→합성→재생까지 처리하는 대화 세션. */
export function createVoiceSession({
  transcribe, ask, synthesize, play, stop = () => {}, log = () => {},
  fallbackText = VOICE_FALLBACK_TEXT, minAudioSamples = 1600,
} = {}) {
  let epoch = 0;
  let currentAbort = null;
  let chain = Promise.resolve();
  const warn = (msg, e) => log("warn", `음성 대화: ${msg}${e ? ` (${e?.message || e})` : ""}`);

  const bargeIn = () => {
    epoch++;
    if (currentAbort) {
      try {
        currentAbort.abort();
      } catch {
        /* 무시 */
      }
      currentAbort = null;
    }
    try {
      stop();
    } catch {
      /* 무시 */
    }
  };

  const enqueueUtterance = (audioFloat32) => {
    const token = epoch;
    const task = chain
      .then(async () => {
        if (token !== epoch) return;
        if (!audioFloat32 || audioFloat32.length < minAudioSamples) return;
        let text;
        try {
          log("info", `음성 인식 시작 (${(audioFloat32.length / 16000).toFixed(1)}초)`);
          text = String((await transcribe(audioFloat32)) ?? "").trim();
        } catch (e) {
          warn("음성 인식 실패", e);
          return;
        }
        if (!text) {
          log("info", "음성 인식 결과가 비어 있음");
          return;
        }
        if (token !== epoch) return;
        log("info", `음성 질문 인식: ${text.length}자`);
        let answer;
        const ac = new AbortController();
        currentAbort = ac;
        try {
          answer = await ask(text, { signal: ac.signal });
        } catch (e) {
          if (token !== epoch || ac.signal.aborted) return;
          warn("답변 생성 실패", e);
          answer = fallbackText;
        } finally {
          if (currentAbort === ac) currentAbort = null;
        }
        if (token !== epoch) return;
        const speech = speechText(answer);
        if (!speech) return;
        let audio;
        try {
          audio = await synthesize(speech);
        } catch (e) {
          warn("음성 합성 실패", e);
          return;
        }
        if (token !== epoch) return;
        log("info", `음성 답변 재생 (${(audio.length / (48000 * 4)).toFixed(1)}초)`);
        const playStart = Date.now();
        try {
          await play(audio);
          log("info", `음성 답변 재생 완료 (${((Date.now() - playStart) / 1000).toFixed(1)}초)`);
        } catch (e) {
          warn("음성 재생 실패", e);
        }
      })
      .catch((e) => warn("처리 오류", e));
    chain = task;
    return task;
  };

  return {
    get epoch() {
      return epoch;
    },
    bargeIn,
    enqueueUtterance,
    waitIdle: () => chain,
  };
}

/** Discord 수신 Opus 패킷을 48kHz 스테레오 16-bit PCM으로 디코딩하는 스트림. */
export async function createOpusPcmDecoder() {
  const mod = await import("prism-media");
  const prism = mod.default ?? mod;
  return new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
}

/**
 * 지정한 음성 채널 하나에만 접속해 허용된 사용자의 말을 듣고 답한다.
 * 1단계(질문→답변)와 2단계(계속 듣기·말 끊기·대화 맥락)를 함께 제공한다.
 */
export async function startVoiceBot({
  client, channelId, transcriber, brain, tts, isAllowedUser, allowedUserIds = [], log = () => {},
  silenceMs = VOICE_SILENCE_MS, maxUtteranceMs = VOICE_MAX_UTTERANCE_MS,
  vadRms = VOICE_VAD_RMS, endSilenceMs = VOICE_END_SILENCE_MS, minSpeechMs = VOICE_MIN_SPEECH_MS,
  minPeakRms = VOICE_MIN_PEAK_RMS,
}) {
  if (!client || !channelId) throw new Error("음성 채널 설정이 비어 있습니다.");
  const [{ AudioPlayerStatus, EndBehaviorType, StreamType, VoiceConnectionStatus, createAudioPlayer, createAudioResource, entersState, joinVoiceChannel }, prismModule] = await Promise.all([
    import("@discordjs/voice"),
    import("prism-media"),
  ]);
  const prism = prismModule.default ?? prismModule;
  const channel = await client.channels.fetch(String(channelId)).catch(() => null);
  if (!channel) throw new Error("음성 채널을 찾지 못했어요.");
  const isVoice = typeof channel.isVoiceBased === "function" ? channel.isVoiceBased() : channel.type === 2;
  if (!isVoice) throw new Error("지정한 채널이 음성 채널이 아닙니다.");
  const guild = channel.guild ?? (await client.guilds.fetch(channel.guildId).catch(() => null));
  if (!guild || typeof guild.voiceAdapterCreator !== "function") throw new Error("음성 채널의 서버를 찾지 못했어요.");

  // selfDeaf: false 여야 상대 음성을 받을 수 있다. (자기 소리는 Discord가 다시 보내지 않는다)
  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: false,
  });
  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
  } catch {
    try {
      connection.destroy();
    } catch {
      /* 무시 */
    }
    throw new Error("음성 채널 연결 시간 초과");
  }

  const listeners = new Map();
  let ignoreUntil = 0; // 봇이 말한 직후 스피커 울림이 남는 동안은 듣지 않는다
  const player = createAudioPlayer();
  connection.subscribe(player);
  let playDone = null;
  const finishPlay = () => {
    if (playDone) {
      const resolve = playDone;
      playDone = null;
      resolve();
    }
  };
  player.on(AudioPlayerStatus.Idle, finishPlay);
  player.on("stateChange", (_oldState, newState) => {
    if (newState.status === AudioPlayerStatus.Playing) {
      // 봇이 말하는 동안 들어오는 소리(특히 스피커 울림)는 사용자 발화로 처리하지 않는다.
      for (const entry of listeners.values()) entry.resetCapture?.();
    } else if (newState.status === AudioPlayerStatus.Idle) {
      ignoreUntil = Date.now() + 1000;
      for (const entry of listeners.values()) entry.resetCapture?.();
    }
    if (newState.status === AudioPlayerStatus.Playing || newState.status === AudioPlayerStatus.Idle || newState.status === AudioPlayerStatus.AutoPaused) {
      log("info", `음성 재생 상태: ${newState.status}`);
    }
  });
  player.on("error", (e) => {
    log("warn", `음성 재생 오류: ${e?.message || e}`);
    finishPlay();
  });
  const playRawPcm = (pcm) =>
    new Promise((resolve) => {
      if (playDone) finishPlay();
      playDone = resolve;
      try {
        player.play(createAudioResource(Readable.from([pcm]), { inputType: StreamType.Raw }));
      } catch (e) {
        log("warn", `음성 재생 시작 실패: ${e?.message || e}`);
        finishPlay();
      }
    });

  const session = createVoiceSession({
    transcribe: (audio) => transcriber.transcribe(audio),
    ask: (text, opts) => brain.ask(text, opts),
    synthesize: (text) => tts.synthesize(text),
    play: playRawPcm,
    stop: () => {
      try {
        player.stop(true);
      } catch {
        /* 재생 중이 아닐 수 있음 */
      }
    },
    log,
  });

  const receiver = connection.receiver;
  const maxBytes = Math.floor((48_000 * 2 * 2 * maxUtteranceMs) / 1000);
  const bytesPerSec = 48_000 * 4; // 48kHz 스테레오 16-bit = 초당 192,000 bytes
  const maxPreRollBytes = Math.round(bytesPerSec * 0.3);

  // 사용자별 스트림을 한 번만 구독해 계속 듣는다.
  // (Discord speaking 이벤트는 연속 패킷이 오면 다시 오지 않을 수 있어 그것에만 기대면 몇 번 듣고 멈춘다)
  const setupListener = (rawUserId) => {
    const userId = String(rawUserId);
    if (!userId || listeners.has(userId)) return;
    if (client.user?.id && userId === String(client.user.id)) return;
    if (typeof isAllowedUser === "function" && !isAllowedUser(userId)) return;
    const stream = receiver.subscribe(userId, { end: { behavior: EndBehaviorType.Manual } });
    const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
    let noiseFloor = 180; // 조용한 구간의 음량을 조금씩 익혀 배경 소음보다 큰 소리만 말로 본다
    let capturing = false;
    let chunks = [];
    let preRoll = [];
    let preRollBytes = 0;
    let totalBytes = 0;
    let firstLoud = -1;
    let lastLoud = -1;
    let peakRms = 0;
    let loudSum = 0;
    let loudCount = 0;
    let bargeLoudMs = 0;
    let bargeTriggered = false;
    let silenceTimer = null;
    // 재생 중에는 충분히 크고 긴 소리(0.4초 이상, 음량 900 이상)일 때만 끼어들기로 본다.
    // 짧은 잡음·스피커 울림 때문에 답변이 중간에 끊기지 않게 하기 위해서다.
    const maybeBargeIn = (rms, chunk) => {
      if (player.state?.status !== AudioPlayerStatus.Playing || bargeTriggered) return;
      if (rms >= Math.max(vadRms * 2, VOICE_BARGE_RMS)) {
        bargeLoudMs += (chunk.length / bytesPerSec) * 1000;
        if (bargeLoudMs >= VOICE_BARGE_MIN_MS) {
          bargeTriggered = true;
          session.bargeIn();
          log("info", "음성 끼어들기: 재생 중지");
        }
      } else {
        bargeLoudMs = Math.max(0, bargeLoudMs - 20);
      }
    };
    const resetCapture = () => {
      if (silenceTimer) {
        clearTimeout(silenceTimer);
        silenceTimer = null;
      }
      capturing = false;
      chunks = [];
      preRoll = [];
      preRollBytes = 0;
      totalBytes = 0;
      firstLoud = -1;
      lastLoud = -1;
      peakRms = 0;
      loudSum = 0;
      loudCount = 0;
      bargeLoudMs = 0;
      bargeTriggered = false;
    };
    const finishCapture = () => {
      if (silenceTimer) {
        clearTimeout(silenceTimer);
        silenceTimer = null;
      }
      if (!capturing) return;
      capturing = false;
      bargeLoudMs = 0;
      bargeTriggered = false;
      const all = Buffer.concat(chunks);
      const speechBytes = firstLoud >= 0 ? Math.max(0, lastLoud - firstLoud) : 0;
      const speechMs = (speechBytes / bytesPerSec) * 1000;
      const avgLoud = loudCount ? Math.round(loudSum / loudCount) : 0;
      const peak = Math.round(peakRms);
      // 말한 구간이 너무 짧거나 음량이 작으면 잡음·울림으로 보고 Whisper에 보내지 않는다.
      if (speechMs >= minSpeechMs && peak >= minPeakRms) {
        const padBefore = Math.round(bytesPerSec * 0.15);
        const padAfter = Math.round(bytesPerSec * 0.25);
        const pcm = all.subarray(Math.max(0, firstLoud - padBefore), Math.min(all.length, lastLoud + padAfter));
        log("info", `음성 수신 완료 (말한 구간 ${(speechMs / 1000).toFixed(1)}초 · 음량 평균 ${avgLoud} 최대 ${peak})`);
        try {
          session.enqueueUtterance(pcm48kStereoTo16kFloat(pcm));
        } catch (e) {
          log("warn", `음성 처리 오류: ${e?.message || e}`);
        }
      } else {
        log("info", `음성 수신 오디오가 너무 짧거나 작음 (말한 구간 ${Math.round(speechMs)}ms, 최대 음량 ${peak})`);
      }
      chunks = [];
      totalBytes = 0;
      firstLoud = -1;
      lastLoud = -1;
      peakRms = 0;
      loudSum = 0;
      loudCount = 0;
    };
    decoder.on("data", (chunk) => {
      // 봇이 재생 중이거나 재생 직후 울림이 남은 동안은 마이크 입력을 버린다 (혼잣말/자기 목소리 재인식 방지)
      if (player.state?.status === AudioPlayerStatus.Playing || Date.now() < ignoreUntil) {
        if (capturing || preRoll.length) resetCapture();
        return;
      }
      let sumSq = 0;
      const samples = Math.floor(chunk.length / 2);
      for (let i = 0; i < samples; i++) {
        const v = chunk.readInt16LE(i * 2);
        sumSq += v * v;
      }
      const rms = samples ? Math.sqrt(sumSq / samples) : 0;
      const threshold = Math.max(vadRms, noiseFloor * 1.5);
      if (!capturing) {
        if (rms >= threshold) {
          capturing = true;
          chunks = [...preRoll, chunk];
          totalBytes = preRollBytes + chunk.length;
          firstLoud = preRollBytes;
          lastLoud = totalBytes;
          preRoll = [];
          preRollBytes = 0;
          peakRms = rms;
          loudSum = rms;
          loudCount = 1;
          maybeBargeIn(rms, chunk);
          silenceTimer = setTimeout(finishCapture, endSilenceMs);
          silenceTimer.unref?.();
        } else {
          noiseFloor = noiseFloor * 0.95 + rms * 0.05;
          preRoll.push(chunk);
          preRollBytes += chunk.length;
          while (preRollBytes > maxPreRollBytes && preRoll.length > 1) preRollBytes -= preRoll.shift().length;
        }
        return;
      }
      chunks.push(chunk);
      totalBytes += chunk.length;
      if (rms >= threshold) {
        lastLoud = totalBytes;
        peakRms = Math.max(peakRms, rms);
        loudSum += rms;
        loudCount++;
        maybeBargeIn(rms, chunk);
        if (silenceTimer) clearTimeout(silenceTimer);
        silenceTimer = setTimeout(finishCapture, endSilenceMs);
        silenceTimer.unref?.();
      }
      if (totalBytes >= maxBytes) finishCapture();
    });
    decoder.on("error", (e) => log("warn", `음성 디코딩 오류: ${e?.message || e}`));
    stream.on("error", (e) => log("warn", `음성 수신 오류: ${e?.message || e}`));
    stream.pipe(decoder);
    listeners.set(userId, {
      stream,
      decoder,
      resetCapture,
      destroy() {
        if (silenceTimer) clearTimeout(silenceTimer);
        try {
          stream.destroy();
        } catch {
          /* 무시 */
        }
        try {
          decoder.destroy();
        } catch {
          /* 무시 */
        }
      },
    });
  };
  const allowedList = allowedUserIds && typeof allowedUserIds[Symbol.iterator] === "function" ? [...allowedUserIds] : [];
  for (const id of allowedList) setupListener(id);
  // 목록에 없는 사용자도 speaking 이벤트가 오면 허용 여부를 확인한 뒤 한 번만 구독한다.
  const onSpeakingStart = (rawUserId) => {
    const userId = String(rawUserId);
    if (!listeners.has(userId)) setupListener(userId);
  };
  receiver.speaking.on("start", onSpeakingStart);
  connection.on("error", (e) => log("warn", `음성 연결 오류: ${e?.message || e}`));
  connection.on("stateChange", (_oldState, newState) => {
    if (newState.status === VoiceConnectionStatus.Disconnected) log("warn", "음성 채널 연결이 끊어졌습니다.");
  });

  return {
    channel,
    connection,
    player,
    session,
    destroy() {
      try {
        receiver.speaking.off("start", onSpeakingStart);
      } catch {
        /* 무시 */
      }
      for (const entry of listeners.values()) {
        try {
          entry.destroy();
        } catch {
          /* 무시 */
        }
      }
      listeners.clear();
      try {
        player.stop(true);
      } catch {
        /* 무시 */
      }
      try {
        connection.destroy();
      } catch {
        /* 무시 */
      }
    },
  };
}
