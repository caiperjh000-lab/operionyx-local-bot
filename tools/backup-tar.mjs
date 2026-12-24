// OPERIONYX 백업용 tar.gz 쓰기·읽기 (Node.js 내장 기능만 사용, 외부 tar 명령 불필요).
// ustar 형식 + PAX 확장 헤더(path)로 한글·공백·긴 경로를 안전하게 담는다.
import fs from "node:fs";
import fsp from "node:fs/promises";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";

export class TarError extends Error {}

const BLOCK = 512;
const MAX_PAX_BYTES = 1024 * 1024;

function byteLength(s) {
  return Buffer.byteLength(s, "utf8");
}

function octalField(value, length) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new TarError("tar에 적을 수 없는 숫자입니다");
  const s = n.toString(8);
  if (s.length > length - 1) throw new TarError("항목이 tar 형식 한도를 넘었습니다");
  return s.padStart(length - 1, "0") + "\0";
}

function parseOctal(buf, start, end) {
  let s = buf.subarray(start, end).toString("ascii").replace(/\0.*$/s, "").trim();
  if (!s) return 0;
  if (!/^[0-7]+$/.test(s)) throw new TarError("tar 숫자 칸이 올바르지 않습니다");
  return parseInt(s, 8);
}

function makePaxRecord(key, value) {
  const body = `${key}=${value}\n`;
  let len = Buffer.byteLength(body, "utf8") + 2; // "N " + body
  for (;;) {
    const next = Buffer.byteLength(String(len), "ascii") + 1 + Buffer.byteLength(body, "utf8");
    if (next === len) return `${len} ${body}`;
    len = next;
  }
}

function makeHeader({ name, type, mode, size, mtime }) {
  const buf = Buffer.alloc(BLOCK, 0);
  const nameBytes = Buffer.from(name, "utf8");
  if (nameBytes.length > 100) throw new TarError("tar 헤더 이름이 너무 깁니다");
  nameBytes.copy(buf, 0);
  buf.write(octalField(mode & 0o7777, 8), 100, "ascii");
  buf.write(octalField(0, 8), 108, "ascii"); // uid
  buf.write(octalField(0, 8), 116, "ascii"); // gid
  buf.write(octalField(size, 12), 124, "ascii");
  buf.write(octalField(Math.max(0, Math.floor(mtime)), 12), 136, "ascii");
  buf.fill(0x20, 148, 156); // 체크섬 계산 전에는 공백
  buf.write(type, 156, "ascii");
  buf.write("ustar\0", 257, "ascii");
  buf.write("00", 263, "ascii");
  let sum = 0;
  for (const b of buf) sum += b;
  buf.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return buf;
}

/** tar 항목: { path, type: "file"|"dir", mode?, mtime?, size?, source? (파일 경로), data? (Buffer|string) } */
async function* tarBlocks(entries) {
  let index = 0;
  for (const entry of entries) {
    index += 1;
    const type = entry.type === "dir" ? "dir" : "file";
    const arcPath = type === "dir" ? `${String(entry.path).replace(/\/+$/, "")}/` : String(entry.path);
    if (!arcPath || arcPath.includes("\0")) throw new TarError("tar에 담을 수 없는 경로입니다");
    const mtime = entry.mtime ?? Math.floor(Date.now() / 1000);
    const mode = entry.mode ?? (type === "dir" ? 0o755 : 0o644);
    const data = type === "dir" ? null : entry.data !== undefined ? Buffer.from(entry.data) : null;
    const size = type === "dir" ? 0 : data ? data.length : Number(entry.size);
    if (!Number.isSafeInteger(size) || size < 0) throw new TarError(`파일 크기를 알 수 없습니다: ${entry.path}`);

    // 경로가 100바이트를 넘거나 제어 문자가 있으면 PAX 확장 헤더에 전체 경로를 적는다.
    const needPax = byteLength(arcPath) > 100 || /[\x00-\x1f\x7f]/.test(arcPath);
    let headerName = arcPath;
    if (needPax) {
      const pax = Buffer.from(makePaxRecord("path", arcPath), "utf8");
      yield makeHeader({ name: `PaxHeaders/${index}`, type: "x", mode: 0o644, size: pax.length, mtime });
      yield pax;
      const pad = (BLOCK - (pax.length % BLOCK)) % BLOCK;
      if (pad) yield Buffer.alloc(pad, 0);
      headerName = `entry-${index}`;
    }
    yield makeHeader({ name: headerName, type: type === "dir" ? "5" : "0", mode, size, mtime });
    if (size > 0) {
      if (data) {
        yield data;
      } else {
        if (!entry.source) throw new TarError(`파일 원본이 없습니다: ${entry.path}`);
        const fh = await fsp.open(entry.source, "r");
        try {
          let left = size;
          const buf = Buffer.allocUnsafe(Math.min(1024 * 1024, size));
          while (left > 0) {
            const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, left), null);
            if (bytesRead <= 0) throw new TarError(`파일이 백업 도중에 줄어들었습니다: ${entry.path}`);
            yield Buffer.from(buf.subarray(0, bytesRead));
            left -= bytesRead;
          }
        } finally {
          await fh.close();
        }
      }
      const pad = (BLOCK - (size % BLOCK)) % BLOCK;
      if (pad) yield Buffer.alloc(pad, 0);
    }
  }
  yield Buffer.alloc(BLOCK * 2, 0);
}

/** entries를 tar.gz 파일로 쓴다. 크기가 number인 파일은 두 번째 읽기에서 크기가 달라지면 실패한다. */
export async function writeTarGz(destPath, entries) {
  await pipeline(tarBlocks(entries), zlib.createGzip({ level: 9 }), fs.createWriteStream(destPath, { mode: 0o600 }));
}

class ByteQueue {
  constructor(iterable) {
    this.it = iterable[Symbol.asyncIterator]();
    this.buf = Buffer.alloc(0);
    this.done = false;
  }
  async _pull() {
    if (this.done) return false;
    const r = await this.it.next();
    if (r.done) {
      this.done = true;
      return false;
    }
    if (r.value && r.value.length) this.buf = this.buf.length ? Buffer.concat([this.buf, Buffer.from(r.value)]) : Buffer.from(r.value);
    return true;
  }
  async ensure(n) {
    while (this.buf.length < n && !this.done) await this._pull();
    return this.buf.length >= n;
  }
  async readExact(n) {
    if (!(await this.ensure(n))) throw new TarError("tar 파일이 중간에 끝났습니다");
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }
  async readExactOrEof(n) {
    if (this.buf.length === 0 && !(await this._pull())) return null;
    return this.readExact(n);
  }
  async readSome(max) {
    if (this.buf.length === 0 && !(await this._pull())) return null;
    if (this.buf.length === 0) return null;
    const n = Math.min(max, this.buf.length);
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }
  async skip(n) {
    let left = n;
    while (left > 0) {
      const chunk = await this.readSome(Math.min(left, 256 * 1024));
      if (!chunk) throw new TarError("tar 파일이 중간에 끝났습니다");
      left -= chunk.length;
    }
  }
}

async function* gunzipChunks(filePath) {
  const src = fs.createReadStream(filePath);
  const gunzip = zlib.createGunzip();
  src.on("error", (e) => gunzip.destroy(e));
  gunzip.on("error", (e) => src.destroy(e));
  src.pipe(gunzip);
  try {
    for await (const chunk of gunzip) yield chunk;
  } catch (e) {
    throw new TarError(`tar.gz 파일을 읽지 못했습니다: ${e.message}`);
  }
}

function parsePax(data) {
  const out = {};
  let i = 0;
  while (i < data.length) {
    const sp = data.indexOf(0x20, i);
    if (sp < 0) throw new TarError("PAX 헤더 형식이 올바르지 않습니다");
    const lenText = data.subarray(i, sp).toString("ascii");
    if (!/^\d+$/.test(lenText)) throw new TarError("PAX 헤더 길이가 올바르지 않습니다");
    const len = Number(lenText);
    if (!Number.isSafeInteger(len) || len <= sp - i || i + len > data.length) throw new TarError("PAX 헤더 길이가 올바르지 않습니다");
    const rec = data.subarray(sp + 1, i + len).toString("utf8");
    if (!rec.endsWith("\n")) throw new TarError("PAX 헤더 끝이 올바르지 않습니다");
    const eq = rec.indexOf("=");
    if (eq <= 0) throw new TarError("PAX 헤더 항목이 올바르지 않습니다");
    out[rec.slice(0, eq)] = rec.slice(eq + 1, -1);
    i += len;
  }
  return out;
}

function headerPath(buf, pax) {
  if (pax.path !== undefined) return pax.path;
  const cstr = (start, end) => {
    const raw = buf.subarray(start, end);
    const z = raw.indexOf(0);
    return raw.subarray(0, z < 0 ? raw.length : z).toString("utf8");
  };
  const name = cstr(0, 100);
  const prefix = cstr(345, 500);
  return prefix ? `${prefix}/${name}` : name;
}

/** tar.gz을 순서대로 읽는다. 항목마다 { path, type, mode, mtime, size, read() }를 낸다. read()는 파일 내용 Buffer를 내는 async generator다. */
export async function* readTarGz(filePath) {
  let st;
  try {
    st = await fsp.stat(filePath);
  } catch {
    throw new TarError(`백업 파일을 열 수 없습니다: ${filePath}`);
  }
  if (!st.isFile()) throw new TarError(`백업 파일이 아닙니다: ${filePath}`);
  const q = new ByteQueue(gunzipChunks(filePath));
  let globalPax = {};
  let nextPax = null;
  for (;;) {
    const header = await q.readExactOrEof(BLOCK);
    if (header === null) return;
    if (header.every((b) => b === 0)) return;
    const expected = parseOctal(header, 148, 156);
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
    if (sum !== expected) throw new TarError("tar 헤더 체크섬이 맞지 않습니다");
    const typeflag = String.fromCharCode(header[156] || 0x30);
    if (typeflag === "x" || typeflag === "g" || typeflag === "L") {
      const size = parseOctal(header, 124, 136);
      if (!Number.isSafeInteger(size) || size < 0 || size > MAX_PAX_BYTES) throw new TarError("PAX 헤더가 너무 큽니다");
      const data = Buffer.from(await q.readExact(size));
      const pad = (BLOCK - (size % BLOCK)) % BLOCK;
      if (pad) await q.skip(pad);
      if (typeflag === "L") {
        nextPax = { ...(nextPax || {}), path: data.toString("utf8").replace(/\0+$/, "") };
      } else if (typeflag === "g") {
        globalPax = { ...globalPax, ...parsePax(data) };
      } else {
        nextPax = { ...(nextPax || {}), ...parsePax(data) };
      }
      continue;
    }
    const pax = { ...globalPax, ...(nextPax || {}) };
    nextPax = null;
    let rawPath = headerPath(header, pax);
    const type = typeflag === "5" ? "dir" : typeflag === "0" ? "file" : typeflag === "2" ? "symlink" : typeflag === "1" ? "link" : "other";
    if (type === "dir") rawPath = rawPath.replace(/\/+$/, "");
    else if (rawPath.endsWith("/") && type === "file") {
      // 디렉터리 표시가 붙은 일반 파일 항목은 tar 도구에 따라 있다. 경로만 정리한다.
      rawPath = rawPath.replace(/\/+$/, "");
    }
    let size = parseOctal(header, 124, 136);
    if (pax.size !== undefined) {
      if (!/^\d+$/.test(pax.size) || !Number.isSafeInteger(Number(pax.size))) throw new TarError("PAX 파일 크기가 올바르지 않습니다");
      size = Number(pax.size);
    }
    const rawSize = size;
    let left = rawSize;
    let started = false;
    let padSkipped = false;
    const pad = (BLOCK - (rawSize % BLOCK)) % BLOCK;
    const entry = {
      path: rawPath,
      type,
      mode: parseOctal(header, 100, 108),
      mtime: parseOctal(header, 136, 148),
      size: type === "file" ? rawSize : 0,
      read: async function* () {
        if (started) throw new TarError("이미 읽은 항목입니다");
        started = true;
        if (type !== "file") return;
        while (left > 0) {
          const chunk = await q.readSome(Math.min(left, 256 * 1024));
          if (!chunk) throw new TarError("tar 파일이 중간에 끝났습니다");
          left -= chunk.length;
          yield chunk;
        }
        if (!padSkipped) {
          if (pad) await q.skip(pad);
          padSkipped = true;
        }
      },
    };
    yield entry;
    // 소비자가 내용을 다 읽지 않았으면 다음 항목을 읽기 전에 건너뛴다.
    if (left > 0) {
      await q.skip(left);
      left = 0;
    }
    if (!padSkipped) {
      if (pad) await q.skip(pad);
      padSkipped = true;
    }
  }
}
