/**
 * 원격 기기 관리 보조 기능 (디스코드나 Claude Code에 의존하지 않아 따로 시험할 수 있다).
 *
 * - 기기 등록 값 검사 (이름, user@주소[:포트])
 * - Claude가 실행하려는 ssh 명령이 '등록한 기기에, 정해진 꼴로' 가는지 검사
 * - Claude에게 알려줄 원격 작업 지침
 * - 기기 상태 조회 명령과 그 출력 읽기
 */
import os from "node:os";

const NAME_RE = /^[\p{L}\p{N}_-]{1,20}$/u;
const USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/;
const ADDR_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,252}[A-Za-z0-9])?$/;

/** 기기 이름 검사. 문제가 있으면 이유를, 없으면 null. */
export function hostNameProblem(name) {
  if (!NAME_RE.test(name || "")) return "이름은 한글·영문·숫자·`-`·`_`로 20자까지 쓸 수 있어요.";
  return null;
}

/**
 * 'user@주소' 또는 'user@주소:포트'를 읽는다.
 * 돌려주는 값: { user, addr, port } 또는 { error }
 * 옵션처럼 보이는 값(-로 시작)이나 셸에서 뜻을 갖는 글자는 받지 않는다.
 */
export function parseTarget(text) {
  const m = /^([^@\s]+)@([^:\s]+)(?::(\d{1,5}))?$/.exec(text || "");
  if (!m) return { error: "`사용자@주소` 또는 `사용자@주소:포트` 꼴로 적어 주세요. 예: `me@100.101.102.103`" };
  const [, user, addr, portText] = m;
  if (!USER_RE.test(user)) return { error: "사용자 이름은 영문 소문자·숫자·`_`·`-`만 쓸 수 있어요." };
  if (!ADDR_RE.test(addr)) return { error: "주소는 IP나 호스트 이름(영문·숫자·`.`·`-`)만 쓸 수 있어요." };
  const port = portText ? Number(portText) : 22;
  if (port < 1 || port > 65535) return { error: "포트는 1~65535 사이여야 해요." };
  return { user, addr, port };
}

export const targetOf = (h) => `${h.user}@${h.addr}`;

/** 그 기기에 접속할 때 쓰는 명령의 앞부분 (Claude에게 알려주고, 봇이 상태를 볼 때도 같은 옵션을 쓴다). */
export function sshPrefix(h) {
  return ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", ...(h.port !== 22 ? ["-p", String(h.port)] : []), targetOf(h)];
}

/**
 * 명령 줄을 로컬 셸이 나누는 방식대로 낱말로 나눈다. 단, 로컬 셸에서 뜻을 갖는 글자가
 * 따옴표 밖에 있거나(; | & < > ( ) $ ` 줄바꿈), 큰따옴표 안에 $ 나 ` 가 있으면 거부한다.
 * 그런 글자가 있으면 ssh 말고 다른 명령이 이 PC에서 함께 실행될 수 있기 때문이다.
 * 돌려주는 값: { words } 또는 { error }
 */
export function splitPlain(command) {
  const words = [];
  let cur = "";
  let has = false; // 지금 낱말이 시작됐는지 (빈 따옴표도 낱말)
  let quote = null;
  const s = String(command ?? "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "$" || ch === "`") return { error: "큰따옴표 안의 `$`와 백틱은 이 PC에서 먼저 풀립니다" };
      else if (ch === "\\") return { error: "큰따옴표 안의 `\\`는 쓸 수 없습니다" };
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      has = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (has || cur) words.push(cur);
      cur = "";
      has = false;
      continue;
    }
    if (ch === "\\") {
      // 작은따옴표 안에 작은따옴표를 넣는 '\'' 꼴만 허용
      if (s[i + 1] === "'") {
        cur += "'";
        has = true;
        i += 1;
        continue;
      }
      return { error: "따옴표 밖의 `\\`는 쓸 수 없습니다" };
    }
    if (";|&<>()$`\n\r#*?~{}[]!".includes(ch)) {
      return { error: `따옴표 밖에 \`${ch === "\n" || ch === "\r" ? "줄바꿈" : ch}\`가 있습니다` };
    }
    cur += ch;
    has = true;
  }
  if (quote) return { error: "따옴표가 닫히지 않았습니다" };
  if (has || cur) words.push(cur);
  return { words };
}

const REMOTE_TOOLS = new Set(["ssh", "scp", "sftp", "rsync", "ssh-copy-id", "sshpass", "mosh", "telnet"]);

/** 명령의 첫 낱말이 다른 기기에 접속하는 도구인지 (대략적으로). */
export function looksRemote(command) {
  const first = String(command ?? "").trim().split(/\s+/)[0] || "";
  return REMOTE_TOOLS.has(first.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase());
}

// 명령이 시작되는 자리: 맨 앞, 명령을 잇는 기호 뒤, 다른 명령을 대신 실행해 주는 낱말 뒤, 셸의 -c 뒤
// 윈도우에서는 ssh.exe로도, 역슬래시 경로로도, 빈칸이 든 경로를 따옴표로 감싸서도 부른다. 대소문자도 가리지 않는다.
const REMOTE_NAME = "(?:ssh|scp|sftp|rsync|ssh-copy-id|sshpass|mosh|telnet)(?:\\.exe)?";
const REMOTE_ANYWHERE = new RegExp(
  "(?:(?:^|[;&|(){}\\n`]|\\$\\()\\s*(?:\\w+=\\S*\\s+)*" + // 맨 앞이거나 명령을 잇는 기호 뒤 (앞에 붙인 환경변수 지정 포함)
    "|\\b(?:sudo|env|exec|nohup|command|xargs|time|setsid|stdbuf|nice|timeout)(?:\\s+(?:-\\S+|\\d\\S*|\\w+=\\S*))*\\s" + // 대신 실행해 주는 낱말(과 그 옵션) 뒤
    "|\\s(?:-l?c|-command|/{1,2}c)\\s+['\"]?)" + // 셸의 -c 뒤 (윈도우: cmd /c, powershell -Command)
    `\\s*(?:(?:[\\w.:/\\\\~-]*[/\\\\])?${REMOTE_NAME}|"(?:[^"]*[/\\\\])?${REMOTE_NAME}"|'(?:[^']*[/\\\\])?${REMOTE_NAME}')(?=\\s|$)`,
  "i",
);

/**
 * 명령 어딘가에서 다른 기기에 접속하는 도구를 실행하는지 (대략적으로).
 * `sudo ssh …`, `cd x && ssh …`, `bash -c 'ssh …'`처럼 ssh를 다른 명령 뒤에 숨긴 경우도 잡는다.
 * 파일 이름이나 서비스 이름에 들어 있는 ssh(`ls ~/.ssh`, `systemctl status ssh`)는 잡지 않는다.
 */
export function mentionsRemote(command) {
  return REMOTE_ANYWHERE.test(String(command ?? ""));
}

// 그 기기가 꺼지거나, 연결이 끊기거나, 되돌리기 어려운 명령 (완전한 목록이 아니라 눈에 띄게 알려주기 위한 것)
const RISKY_REMOTE = [
  [/\b(?:reboot|shutdown|poweroff|halt)\b|\binit\s+[06]\b|\bsystemctl\s+(?:reboot|poweroff|halt|suspend|hibernate)\b/, "기기가 꺼지거나 다시 시작돼요"],
  [/\b(?:ufw|iptables|nft|nmcli|netplan|ip\s+(?:link|addr|route))\b|\btailscale\s+(?:down|logout)\b|\bsystemctl\s+(?:stop|disable|restart|mask)\s+(?:ssh|sshd|tailscaled|networking|NetworkManager|systemd-networkd)\b/, "네트워크나 접속 설정을 바꿔서 연결이 끊길 수 있어요"],
  [/\brm\s+(?:-[A-Za-z]*[rRf]|--recursive|--force)|\b(?:mkfs\S*|dd|wipefs|fdisk|parted|shred)\b/, "파일이나 디스크를 지워서 되돌릴 수 없어요"],
  [/\b(?:userdel|usermod|passwd|chpasswd|visudo)\b|authorized_keys|sudoers/, "계정이나 접속 권한을 바꿔요"],
  [/\b(?:curl|wget)\b[^|;&]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/, "인터넷에서 받은 스크립트를 바로 실행해요"],
];

/** 원격 명령이 위험해 보이면 그 이유들을, 아니면 빈 배열을 돌려준다. */
export function remoteRisks(remote) {
  const t = String(remote ?? "");
  return RISKY_REMOTE.filter(([re]) => re.test(t)).map(([, why]) => why);
}

/**
 * Claude가 실행하려는 원격 접속 명령을 검사한다.
 * 받아들이는 꼴은 하나뿐이다:
 *   ssh [-o BatchMode=yes] [-o ConnectTimeout=N] [-p 포트] 사용자@주소 '원격에서 실행할 명령'
 * 돌려주는 값: { ok: true, host, remote } 또는 { ok: false, reason }
 */
export function checkSsh(command, hosts) {
  const first = String(command ?? "").trim().split(/\s+/)[0] || "";
  if (first !== "ssh") {
    return { ok: false, reason: `\`${first}\`은(는) 지원하지 않습니다. 다른 기기에는 \`ssh 사용자@주소 '명령'\` 꼴로만 접속할 수 있습니다` };
  }
  const sp = splitPlain(command);
  if (sp.error) return { ok: false, reason: `${sp.error}. 원격에서 실행할 명령 전체를 작은따옴표로 감싸고, ssh 앞뒤에 다른 명령을 붙이지 마세요` };
  const w = sp.words;
  let i = 1;
  let port = null;
  while (i < w.length && w[i].startsWith("-")) {
    if (w[i] === "-o" && /^(BatchMode=yes|ConnectTimeout=\d{1,3})$/.test(w[i + 1] || "")) i += 2;
    else if (w[i] === "-p" && /^\d{1,5}$/.test(w[i + 1] || "")) {
      port = Number(w[i + 1]);
      i += 2;
    } else if (w[i] === "-T" || w[i] === "-q") i += 1;
    else return { ok: false, reason: `ssh 옵션 \`${w[i]}${w[i] === "-o" && w[i + 1] ? " " + w[i + 1] : ""}\`은(는) 쓸 수 없습니다. 쓸 수 있는 옵션: -o BatchMode=yes, -o ConnectTimeout=초, -p 포트` };
  }
  const target = w[i];
  if (!target) return { ok: false, reason: "접속할 기기가 없습니다" };
  const host = hosts.find((h) => targetOf(h) === target);
  if (!host) return { ok: false, reason: `\`${target}\`은(는) 등록되지 않은 기기입니다. 사용자가 \`!기기 추가\`로 등록한 기기에만 접속할 수 있습니다` };
  if ((port ?? 22) !== host.port) return { ok: false, reason: `'${host.name}'의 포트는 ${host.port}입니다${host.port !== 22 ? ` (\`-p ${host.port}\`를 붙이세요)` : ""}` };
  const rest = w.slice(i + 1);
  if (rest.length !== 1 || !rest[0].trim()) {
    return { ok: false, reason: "원격에서 실행할 명령을 작은따옴표로 감싼 한 덩어리로 주세요. 명령 없이 접속만 하는 것은 할 수 없습니다" };
  }
  // ssh는 기기 이름 뒤에 오는 '-'로 시작하는 인자도 자기 옵션으로 읽는다.
  // 그러면 '원격 명령'처럼 보이는 것이 이 PC에서 실행될 수 있으므로(-oProxyCommand=… 등) 받지 않는다.
  if (rest[0].startsWith("-")) {
    return { ok: false, reason: "원격 명령이 `-`로 시작하면 ssh가 자기 옵션으로 읽습니다. 명령 이름으로 시작하게 쓰세요" };
  }
  return { ok: true, host, remote: rest[0] };
}

/** 이 봇이 돌아가는 기기 (이름, 사용자, 사설·Tailscale 주소). */
export function selfInfo({ hostname = os.hostname(), user = os.userInfo().username, nets = os.networkInterfaces() } = {}) {
  const addrs = [];
  for (const list of Object.values(nets)) {
    for (const a of list || []) {
      if (a.family === "IPv4" && !a.internal) addrs.push(a.address);
    }
  }
  return { hostname, user, addrs };
}

/** Claude에게 알려줄 원격 작업 지침. 등록한 기기가 없으면 빈 문자열. */
export function remoteGuide(hosts, self) {
  if (!hosts.length) return "";
  const list = hosts
    .map((h) => `- ${h.name}: ${sshPrefix(h).join(" ")} '원격 명령'${h.note ? `   (${h.note})` : ""}`)
    .join("\n");
  return `
다른 기기에서 일하기:
- 너는 '${self.hostname}'(${self.addrs.join(", ") || "주소 모름"}, 사용자 ${self.user})에서 돌아가고 있다. 사용자가 등록한 다른 기기는 아래와 같고, 여기 없는 기기에는 접속하지 마라.
${list}
- 다른 기기에서 일할 때는 반드시 위에 적힌 꼴 그대로, ssh 명령 하나로 실행해라. 원격에서 실행할 명령 전체를 작은따옴표 하나로 감싸라. ssh 앞뒤에 다른 명령을 붙이지 마라(파이프, &&, ;, 리다이렉트 금지). 따옴표 안의 원격 명령에서는 &&나 파이프를 써도 된다.
- 다른 ssh 옵션, scp, rsync는 쓸 수 없다. 파일을 보내야 하면 원격 쪽에서 내려받거나 만들게 해라.
- ssh 명령은 하나하나 사용자의 승인을 받는다. 사용자는 휴대폰에서 명령을 읽고 판단하니, 한 번에 한 가지 일을 하는 짧은 명령으로 나눠라. 먼저 상태를 조회하고, 무언가를 바꾸는 명령은 그 다음에 해라.
- 재부팅, 네트워크·방화벽·ssh·tailscale 설정 변경, 서비스 중지처럼 그 기기나 이 봇과의 연결이 끊길 수 있는 작업은, 실행하기 전에 무엇이 끊길 수 있는지 먼저 알려라. 이 봇이 돌아가는 기기('${self.hostname}') 자체를 멈추거나 재부팅하는 일은 사용자가 분명히 지시했을 때만 해라.
- sudo는 비밀번호를 물을 수 없으니 \`sudo -n\`으로 실행해라. 비밀번호가 필요해서 실패하면 우회하지 말고 그 사실을 알려라.
- 작업이 끝나면 어느 기기에서 무엇을 했고 지금 상태가 어떤지 보고해라. 표는 디스코드에서 깨지니 목록이나 코드 블록으로 써라.`;
}

/** 기기 상태를 볼 때 원격에서 실행하는 명령 (조회만 한다). */
export const STATUS_COMMAND =
  "hostname; uptime -p 2>/dev/null || uptime; df -h / | tail -n 1; free -m | sed -n 2p; (systemctl is-system-running 2>/dev/null || true)";

/** STATUS_COMMAND의 출력을 읽어 한 줄 요약으로 만든다. 읽을 수 없으면 원문 앞부분. */
export function summarizeStatus(stdout) {
  const lines = String(stdout || "").split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 4) return lines.join(" / ").slice(0, 200) || "(출력 없음)";
  const [hostname, up, disk, mem] = lines;
  const d = disk.split(/\s+/); // Filesystem Size Used Avail Use% Mounted
  const m = mem.split(/\s+/); // Mem: total used free ...
  const parts = [hostname, up.replace(/^up\s+/, "가동 ")];
  if (d.length >= 5) parts.push(`디스크 ${d[4]} (${d[2]}/${d[1]})`);
  if (m.length >= 3 && Number(m[1]) > 0) parts.push(`메모리 ${Math.round((Number(m[2]) / Number(m[1])) * 100)}%`);
  if (lines[4] && lines[4] !== "running") parts.push(`서비스 상태 ${lines[4]}`);
  return parts.join(" · ");
}
