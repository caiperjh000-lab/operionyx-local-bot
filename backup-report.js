// 자동 백업 데이터 보고 카드: 백업 파일·크기·포함 항목·보관 정리·실패 원인을 비밀값 없이 정리한다.
import { Card } from "./ui.js";

const KST_OFFSET_MS = 9 * 3600_000;
const pad2 = (n) => String(n).padStart(2, "0");

function kstText(date) {
  const d = date instanceof Date ? date : new Date(date ?? Date.now());
  if (!Number.isFinite(d.getTime())) return "시각 없음";
  const k = new Date(d.getTime() + KST_OFFSET_MS);
  return `${k.getUTCFullYear()}-${pad2(k.getUTCMonth() + 1)}-${pad2(k.getUTCDate())} ${pad2(k.getUTCHours())}:${pad2(k.getUTCMinutes())}`;
}

function cleanText(value, max = 200) {
  const s = String(value ?? "").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function formatBackupBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)}MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${n}B`;
}

const INCLUDE_LABELS = [
  ["env", ".env"],
  ["state", "상태 파일"],
  ["memory", "기억"],
  ["workspace", "작업 폴더"],
];
const SKIP_LABELS = [
  ["oversize", "큰 파일"],
  ["symlinks", "심볼릭 링크"],
  ["ignored", "제외 규칙"],
  ["special", "특수 파일"],
  ["skippedDirs", "건너뛴 폴더"],
];
const PRUNE_REASON_LABELS = { keep: "보관 개수 초과", age: "보관 기간 초과", size: "전체 용량 초과" };

function skippedText(skipped) {
  if (!skipped || typeof skipped !== "object") return "확인하지 못함";
  const parts = SKIP_LABELS.map(([key, label]) => {
    const n = Number(skipped[key]) || 0;
    return n > 0 ? `${label} ${n}` : "";
  }).filter(Boolean);
  const missing = Array.isArray(skipped.missing) ? skipped.missing.length : 0;
  if (missing) parts.push(`없는 항목 ${missing}`);
  return parts.length ? parts.join(" · ") : "없음";
}

function prunedText(pruned) {
  if (!pruned || typeof pruned !== "object") return "정리 정보 없음";
  const kept = Array.isArray(pruned.kept) ? pruned.kept.length : 0;
  const removed = Array.isArray(pruned.removed) ? pruned.removed : [];
  const lines = [`남긴 백업: ${kept}개`, `정리한 백업: ${removed.length}개`];
  for (const r of removed.slice(0, 3)) {
    const name = cleanText(r?.name || (r?.archive ? String(r.archive).split(/[\\/]/).pop() : "(이름 없음)"), 70);
    const reasons = String(r?.reason || "")
      .split("+")
      .map((x) => PRUNE_REASON_LABELS[x] || x)
      .filter(Boolean)
      .join(" · ");
    lines.push(`• ${name}${reasons ? ` (${reasons})` : ""}`);
  }
  if (removed.length > 3) lines.push(`… 외 ${removed.length - 3}개`);
  return lines.join("\n");
}

/** 자동 백업 성공·실패 보고 카드. result/state는 backup-core가 넘겨주는 실제 값만 사용한다. */
export function backupReport({ ok = false, result = null, error = "", state = null, intervalHours = 24, keep = 0, maxAgeDays = 0, maxTotalBytes = 0, now = new Date() } = {}) {
  const at = now instanceof Date ? now : new Date(now ?? Date.now());
  const st = state && typeof state === "object" ? state : {};
  if (!ok) {
    const fields = [
      {
        name: "📦 최종 결과 요약",
        value: `상태: 실패\n시각: ${kstText(at)} KST\n오류: ${cleanText(error || "알 수 없는 오류", 300)}`,
      },
    ];
    if (st.lastAt) {
      const remoteLine = st.lastRemoteOk === false && st.lastRemoteError ? `\n원격 오류: ${cleanText(st.lastRemoteError, 180)}` : "";
      fields.push({
        name: "🕘 최근 성공",
        value: `최근 성공: ${kstText(st.lastAt)} KST\n파일: ${cleanText(st.lastArchive || "(기록 없음)", 100)}\n크기: ${st.lastBytes !== undefined ? formatBackupBytes(st.lastBytes) : "확인하지 못함"}${remoteLine}`,
      });
    } else {
      fields.push({ name: "🕘 최근 성공", value: "최근 성공 기록 없음" });
    }
    fields.push({
      name: "🔁 다음 조치",
      value: "자동 백업은 실패 후 1시간 뒤 다시 시도합니다.\n로그와 백업 폴더 권한·디스크 공간을 확인해 주세요.",
    });
    return new Card({
      title: "⚠️ 백업 데이터 보고 (실패)",
      tone: "error",
      body: "자동 백업에 실패했어요. 아래 원인을 확인해 주세요.",
      fields,
      footer: `출처: 자동 백업 실행 결과 · 확인 시각 ${kstText(at)} KST`,
    });
  }
  const r = result && typeof result === "object" ? result : {};
  const archiveName = cleanText(r.archive ? String(r.archive).split(/[\\/]/).pop() : "(이름 없음)", 120);
  const includes = r.includes && typeof r.includes === "object" ? r.includes : {};
  const includeText = INCLUDE_LABELS.filter(([key]) => includes[key] === true).map(([, label]) => label).join(", ") || "확인하지 못함";
  const createdAt = r.createdAt ? kstText(r.createdAt) : kstText(at);
  const keepN = Math.max(0, Math.floor(Number(keep) || 0));
  const ageN = Math.max(0, Math.floor(Number(maxAgeDays) || 0));
  const capN = Math.max(0, Math.floor(Number(maxTotalBytes) || 0));
  const quota = capN ? ` · 전체 최대 ${formatBackupBytes(capN)}` : "";
  const policy = keepN || ageN || capN ? `보관 기준: 최근 ${keepN}개 · ${ageN}일${quota}` : "보관 기준: 제한 없음";
  const interval = Math.max(0, Math.floor(Number(intervalHours) || 0));
  const remote = r.remote && typeof r.remote === "object" ? r.remote : null;
  const remoteText = remote
    ? remote.ok === false
      ? `오프사이트: 실패 — ${cleanText(remote.error || "원격 업로드 실패", 180)}`
      : `오프사이트: 완료 (${cleanText(`${remote.bucket || ""}/${remote.key || ""}`, 140)})`
    : st.lastRemoteOk === false && st.lastRemoteError
      ? `오프사이트: 최근 실패 — ${cleanText(st.lastRemoteError, 180)}`
      : st.lastRemote
        ? `오프사이트: 최근 성공 (${cleanText(st.lastRemote, 140)})`
        : "오프사이트: 설정 안 함";
  const shaLine = r.sha256 ? `\nSHA-256: ${cleanText(r.sha256, 64)}` : "";
  const fields = [
    {
      name: "📦 최종 결과 요약",
      value: `상태: 완료\n파일: ${archiveName}\n생성: ${createdAt} KST\n크기: ${formatBackupBytes(r.bytes)}${r.contentBytes !== undefined ? ` (원본 데이터 ${formatBackupBytes(r.contentBytes)})` : ""}${shaLine}\n무결성: 생성 직후 검사 통과`,
    },
    {
      name: "🗂️ 백업 데이터",
      value:
        `파일 ${Math.max(0, Number(r.files) || 0)}개 · 폴더 ${Math.max(0, Number(r.dirs) || 0)}개\n` +
        `포함: ${includeText}\n` +
        `암호화: ${r.encrypted ? "적용 (AES-256-GCM)" : "안 함"}\n` +
        `건너뜀: ${skippedText(r.skipped)}`,
    },
    {
      name: "🧹 보관 정리",
      value: `${prunedText(r.pruned)}\n${policy}`,
    },
    {
      name: "⚙️ 운영 상태",
      value:
        `자동 백업: ${interval > 0 ? `${interval}시간마다` : "예약 꺼짐"}\n` +
        `상태 파일: backup.json\n` +
        `최근 성공: ${st.lastAt ? `${kstText(st.lastAt)} KST` : `${createdAt} KST`}\n` +
        remoteText,
    },
  ];
  return new Card({
    title: "💾 백업 데이터 보고",
    tone: "ok",
    body: "자동 백업이 완료됐어요.",
    fields,
    footer: `출처: 자동 백업 실행 결과 · 확인 시각 ${kstText(at)} KST · ${archiveName}`,
  });
}
