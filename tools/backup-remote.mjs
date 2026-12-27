// 서버급 백업의 선택 기능: S3 호환 오브젝트 스토리지에 백업 파일을 올린다.
// Node.js 내장 fetch·crypto만 사용하며, 자격 증명은 요청 서명에만 쓰고 로그·반환값에 넣지 않는다.
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";

export const DEFAULT_S3_REGION = "us-east-1";

function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}
function hmac(key, data) {
  return crypto.createHmac("sha256", key).update(data).digest();
}
function uriEncode(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}
function encodeKeyPath(key) {
  return String(key).split("/").map(uriEncode).join("/");
}
function amzDates(date) {
  const d = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date(date ?? Date.now());
  const amzDate = d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return { amzDate, dateStamp: amzDate.slice(0, 8) };
}

/** 환경변수에서 S3 호환 원격 저장소 설정을 읽는다. 버킷이 비어 있으면 null. */
export function resolveRemoteConfig(env = {}) {
  const bucket = String(env.BACKUP_S3_BUCKET ?? "").trim();
  if (!bucket) return null;
  const region = String(env.BACKUP_S3_REGION ?? "").trim() || DEFAULT_S3_REGION;
  if (!/^[a-z0-9-]{2,32}$/i.test(region)) throw new Error("BACKUP_S3_REGION 값이 올바르지 않습니다");
  const endpointRaw = String(env.BACKUP_S3_ENDPOINT ?? "").trim();
  const endpoint = (endpointRaw || `https://s3.${region}.amazonaws.com`).replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new Error("BACKUP_S3_ENDPOINT 주소가 올바르지 않습니다");
  }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error("BACKUP_S3_ENDPOINT는 http:// 또는 https:// 주소여야 합니다");
  const loopback = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)$/i.test(parsed.hostname);
  if (parsed.protocol === "http:" && !loopback) throw new Error("BACKUP_S3_ENDPOINT는 https:// 주소여야 합니다 (로컬 테스트 주소만 http 허용)");
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/i.test(bucket)) throw new Error("BACKUP_S3_BUCKET 이름이 올바르지 않습니다");
  const prefixRaw = String(env.BACKUP_S3_PREFIX ?? "").trim();
  const prefix = prefixRaw || "operionyx/";
  if (/[\x00-\x1f\x7f\\]/.test(prefix) || prefix.split("/").some((seg) => seg === "..")) {
    throw new Error("BACKUP_S3_PREFIX 값이 올바르지 않습니다");
  }
  const pathStyleRaw = String(env.BACKUP_S3_PATH_STYLE ?? "").trim().toLowerCase();
  const pathStyle = pathStyleRaw ? !["0", "false", "off", "no"].includes(pathStyleRaw) : !/(^|\.)amazonaws\.com$/i.test(parsed.hostname);
  const allowRaw = String(env.BACKUP_S3_ALLOW_UNENCRYPTED ?? "").trim().toLowerCase();
  const allowUnencrypted = ["1", "true", "on", "yes"].includes(allowRaw);
  return {
    endpoint,
    region,
    bucket,
    prefix,
    accessKey: String(env.BACKUP_S3_ACCESS_KEY ?? "").trim(),
    secretKey: String(env.BACKUP_S3_SECRET_KEY ?? "").trim(),
    pathStyle,
    allowUnencrypted,
  };
}

/** S3 PUT용 주소를 만든다. 경로 스타일(기본: MinIO 등)과 가상 호스트 스타일을 지원한다. */
export function buildS3ObjectUrl(config, key) {
  let ep;
  try {
    ep = new URL(config.endpoint);
  } catch {
    throw new Error("BACKUP_S3_ENDPOINT 주소가 올바르지 않습니다");
  }
  const basePath = ep.pathname.replace(/\/+$/, "");
  const encodedKey = encodeKeyPath(key);
  if (config.pathStyle) {
    return new URL(`${ep.protocol}//${ep.host}${basePath}/${uriEncode(config.bucket)}/${encodedKey}`);
  }
  const host = `${config.bucket}.${ep.hostname}${ep.port ? `:${ep.port}` : ""}`;
  return new URL(`${ep.protocol}//${host}${basePath}/${encodedKey}`);
}

/**
 * AWS Signature Version 4로 요청 헤더에 서명한다.
 * 반환하는 headers에는 authorization과 서명에 쓴 헤더가 모두 들어 있다.
 */
export function signS3Request({
  method = "PUT",
  url,
  headers = {},
  payloadHash,
  accessKey,
  secretKey,
  region = DEFAULT_S3_REGION,
  service = "s3",
  now = new Date(),
}) {
  if (!accessKey || !secretKey) throw new Error("BACKUP_S3_ACCESS_KEY와 BACKUP_S3_SECRET_KEY가 필요합니다");
  const u = new URL(url);
  const { amzDate, dateStamp } = amzDates(now);
  const lower = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = String(v).replace(/\s+/g, " ").trim();
  lower.host = u.host;
  lower["x-amz-content-sha256"] = payloadHash;
  lower["x-amz-date"] = amzDate;
  const names = Object.keys(lower).sort();
  const canonicalHeaders = names.map((n) => `${n}:${lower[n]}\n`).join("");
  const signedHeaders = names.join(";");
  const query = [...u.searchParams.entries()]
    .map(([k, v]) => [uriEncode(k), uriEncode(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonicalRequest = [method.toUpperCase(), u.pathname || "/", query, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256Hex(canonicalRequest)}`;
  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return {
    ...lower,
    authorization,
    amzDate,
  };
}

/**
 * 백업 파일을 S3 호환 저장소에 업로드한다. 5xx·429·네트워크 오류는 지수 백오프로 재시도한다.
 * 반환값에는 자격 증명을 넣지 않는다.
 */
export async function uploadBackupToS3(archivePath, config, {
  fetchImpl = globalThis.fetch,
  now = new Date(),
  sha256 = "",
  retries = 2,
  retryDelayMs = 300,
} = {}) {
  if (!config || typeof config !== "object" || !config.bucket) throw new Error("BACKUP_S3_BUCKET이 비어 있습니다");
  if (!config.accessKey || !config.secretKey) throw new Error("BACKUP_S3_ACCESS_KEY와 BACKUP_S3_SECRET_KEY가 필요합니다");
  if (typeof fetchImpl !== "function") throw new Error("fetch를 사용할 수 없습니다");
  const name = path.basename(archivePath);
  if (!name.endsWith(".enc") && config.allowUnencrypted !== true) {
    throw new Error("원격(S3)에는 암호화된 백업만 올릴 수 있습니다. BACKUP_PASSWORD 또는 --encrypt를 쓰세요 (평문 허용: BACKUP_S3_ALLOW_UNENCRYPTED=true)");
  }
  const data = await fsp.readFile(archivePath);
  const actualSha = sha256Hex(data);
  if (sha256 && String(sha256).toLowerCase() !== actualSha) throw new Error("백업 파일의 SHA-256이 일치하지 않습니다");
  const prefix = String(config.prefix ?? "").replace(/^\/+/, "");
  const key = `${prefix}${prefix && !prefix.endsWith("/") ? "/" : ""}${name}`;
  const url = buildS3ObjectUrl(config, key);
  const baseHeaders = {
    "content-type": "application/octet-stream",
    "content-length": String(data.length),
    "x-amz-meta-sha256": actualSha,
    "x-amz-meta-encrypted": String(name.endsWith(".enc")),
  };
  const signed = signS3Request({
    method: "PUT",
    url: url.href,
    headers: baseHeaders,
    payloadHash: actualSha,
    accessKey: config.accessKey,
    secretKey: config.secretKey,
    region: config.region,
    now,
  });
  const maxRetries = Math.max(0, Math.min(5, Math.floor(Number(retries) || 0)));
  let lastError = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetchImpl(url.href, { method: "PUT", headers: signed, body: data });
      const status = Number(res?.status) || 0;
      const ok = res?.ok ?? (status >= 200 && status < 300);
      if (ok) {
        const etag = String(res?.headers?.get?.("etag") ?? res?.headers?.get?.("ETag") ?? "").replace(/^"|"$/g, "");
        return {
          ok: true,
          provider: "s3",
          bucket: config.bucket,
          key,
          location: `s3://${config.bucket}/${key}`,
          bytes: data.length,
          sha256: actualSha,
          etag,
        };
      }
      const bodyText = typeof res?.text === "function" ? await res.text().catch(() => "") : "";
      const err = new Error(`S3 업로드 실패 (HTTP ${status})${bodyText ? `: ${String(bodyText).replace(/\s+/g, " ").slice(0, 160)}` : ""}`);
      err.status = status;
      if (!(status === 429 || status >= 500) || attempt === maxRetries) throw err;
      lastError = err;
    } catch (e) {
      lastError = e;
      if (e?.status && !(e.status === 429 || e.status >= 500)) throw e;
      if (attempt === maxRetries) throw e;
    }
    if (retryDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
  }
  throw lastError || new Error("S3 업로드 실패");
}
