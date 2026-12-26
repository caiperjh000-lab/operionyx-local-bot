// 디스코드에 보여줄 '카드'(색 띠가 있는 상자, 디스코드에서는 임베드라고 부름)와 버튼을 만드는 도구.
// 디스코드 라이브러리 없이 돌아가서 따로 시험할 수 있다.
//   - 카드를 쓸 수 없는 곳(권한이 없는 채널, 시험)에서는 String(card)로 같은 내용을 글로 쓴다.
//   - 디스코드의 글자 수 제한을 넘으면 보내지 못하므로, 여기서 제한에 맞게 자른다.

// 한국어 답변에 섞이는 한자(중국어·일본어 한자 포함 CJK 표의문자)를 걸러 낸다.
const HANJA_CLASS = "\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\u{20000}-\\u{2FA1F}";
const HANJA_RUN_RE = new RegExp(`[ \\t]*[${HANJA_CLASS}]+[ \\t]*`, "gu");
const HANJA_TEST = new RegExp(`[${HANJA_CLASS}]`, "u");

/** 글에 한자(CJK 표의문자)가 들어 있는지 확인한다. */
export function hasHanja(text) {
  return HANJA_TEST.test(String(text ?? ""));
}

/** 한자만 지우고 한국어·영문·숫자·문장부호·줄바꿈은 그대로 둔다. */
export function stripHanja(text) {
  const s = String(text ?? "");
  if (!HANJA_TEST.test(s)) return s;
  return s.replace(HANJA_RUN_RE, (match, offset, whole) => {
    const before = whole[offset - 1];
    const after = whole[offset + match.length];
    const betweenWords = Boolean(before && after && !/\s/.test(before) && !/\s/.test(after));
    return betweenWords && /[ \t]/.test(match) ? " " : "";
  });
}

/** 카드 왼쪽 띠의 색. 뜻에 따라 고른다. */
export const COLORS = {
  info: 0x4f8ef7, // 안내 (파랑)
  ok: 0x3ba55d, // 잘 됨 (초록)
  warn: 0xf0b232, // 확인 필요 (노랑)
  error: 0xed4245, // 문제 (빨강)
  muted: 0x8e9297, // 중립 (회색)
  owner: 0x4f8ef7, // 오너 (파랑)
  reviewer: 0x9b59b6, // 리뷰어 (보라)
  arbiter: 0xe67e22, // 중재자 (주황)
};

// 디스코드의 제한: https://discord.com/developers/docs/resources/message#embed-object-embed-limits
export const LIMITS = {
  content: 2000,
  title: 256,
  body: 4096,
  fields: 25,
  fieldName: 256,
  fieldValue: 1024,
  footer: 2048,
  total: 6000,
  buttons: 5,
  buttonLabel: 80,
  customId: 100,
};

const BUTTON_STYLE = { primary: 1, secondary: 2, success: 3, danger: 4 };

/** n자를 넘으면 자르고 …를 붙인다. 이모지 같은 2칸짜리 문자는 쪼개지 않는다. */
export function cut(text, n) {
  const s = String(text ?? "");
  if (s.length <= n) return s;
  let end = Math.max(0, n - 1);
  const c = s.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end -= 1;
  return s.slice(0, end) + "…";
}

export class Card {
  /**
   * @param {object} o
   * @param {string} [o.title]   제목 (굵게)
   * @param {string} [o.tone]    색: info | ok | warn | error | muted | owner | reviewer | arbiter
   * @param {string} [o.body]    본문
   * @param {{name: string, value: string, inline?: boolean}[]} [o.fields]  이름과 값으로 된 항목들. inline이면 옆으로 나란히
   * @param {string} [o.footer]  맨 아래 작은 글
   * @param {{id: string, label: string, style?: string, emoji?: string}[]} [o.buttons]  카드 아래 버튼
   * @param {string} [o.text]    카드를 쓸 수 없는 곳에 대신 올릴 글. 없으면 제목·본문·항목·꼬리말로 만든다
   */
  constructor(o = {}) {
    this.title = String(o.title ?? "");
    this.tone = Object.hasOwn(COLORS, o.tone ?? "") ? o.tone : "info";
    this.body = String(o.body ?? "");
    this.fields = (o.fields ?? [])
      .filter((f) => f && String(f.name ?? "").trim() && String(f.value ?? "").trim())
      .map((f) => ({ name: String(f.name), value: String(f.value), inline: !!f.inline }));
    this.footer = String(o.footer ?? "");
    this.buttons = (o.buttons ?? [])
      .filter((b) => b && b.id && b.label)
      .map((b) => ({ id: String(b.id), label: String(b.label), style: Object.hasOwn(BUTTON_STYLE, b.style ?? "") ? b.style : "secondary", emoji: b.emoji ? String(b.emoji) : "" }));
    this.text = o.text === undefined || o.text === null ? null : String(o.text);
  }

  /** 모든 글에 fn을 적용한 새 카드 (비밀값 가리기에 씀). 버튼의 id는 바꾸지 않는다. */
  map(fn) {
    return new Card({
      title: fn(this.title),
      tone: this.tone,
      body: fn(this.body),
      fields: this.fields.map((f) => ({ name: fn(f.name), value: fn(f.value), inline: f.inline })),
      footer: fn(this.footer),
      buttons: this.buttons.map((b) => ({ ...b, label: fn(b.label) })),
      text: this.text === null ? undefined : fn(this.text),
    });
  }

  /** 카드를 쓸 수 없는 곳에 올릴 글 */
  toString() {
    if (this.text !== null) return this.text;
    const lines = [];
    if (this.title) lines.push(`**${this.title}**`);
    if (this.body) lines.push(this.body);
    for (const f of this.fields) lines.push(f.value.includes("\n") ? `**${f.name}**\n${f.value}` : `**${f.name}** ${f.value}`);
    if (this.footer) lines.push(`-# ${this.footer.replace(/\n/g, " ")}`);
    return lines.join("\n");
  }

  /** 디스코드 임베드. 제한을 넘는 부분은 자른다. */
  toEmbed() {
    const e = { color: COLORS[this.tone] };
    if (this.title) e.title = cut(this.title, LIMITS.title);
    if (this.body) e.description = cut(this.body, LIMITS.body);
    const fields = this.fields.slice(0, LIMITS.fields).map((f) => ({
      name: cut(f.name, LIMITS.fieldName),
      value: cut(f.value, LIMITS.fieldValue),
      inline: f.inline,
    }));
    if (this.footer) e.footer = { text: cut(this.footer, LIMITS.footer) };

    // 전체 합계 제한: 넘으면 본문을 먼저 줄이고, 그래도 넘으면 뒤쪽 항목부터 뺀다
    const size = () => (e.title?.length || 0) + (e.description?.length || 0) + (e.footer?.text.length || 0) + fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
    let over = size() - LIMITS.total;
    if (over > 0 && e.description) {
      const keep = e.description.length - over;
      if (keep >= 200) e.description = cut(e.description, keep);
      else delete e.description;
    }
    while (size() > LIMITS.total && fields.length) fields.pop();
    if (fields.length) e.fields = fields;
    // 내용이 하나도 없는 임베드는 보낼 수 없다
    if (!e.title && !e.description && !e.fields && !e.footer) e.description = "​";
    return e;
  }

  /** 디스코드 버튼 줄 (없으면 빈 배열) */
  toComponents() {
    if (!this.buttons.length) return [];
    return [
      {
        type: 1,
        components: this.buttons.slice(0, LIMITS.buttons).map((b) => ({
          type: 2,
          style: BUTTON_STYLE[b.style],
          label: cut(b.label, LIMITS.buttonLabel),
          custom_id: b.id.slice(0, LIMITS.customId),
          ...(b.emoji ? { emoji: { name: b.emoji } } : {}),
        })),
      },
    ];
  }
}

export const isCard = (x) => x instanceof Card;

/**
 * 디스코드에 보낼 꼴로 바꾼다.
 *   글   → { content }
 *   카드 → { embeds: [..], components: [..] }  (버튼이 없으면 components는 빈 배열 = 있던 버튼을 지움)
 * mention(사용자 ID)이 있으면 그 사람을 불러 알림이 가게 한다.
 */
export function toDiscord(out, { mention = null } = {}) {
  const call = mention ? `<@${mention}>` : "";
  if (isCard(out)) {
    // content를 빈 글로 함께 보내야, 글이던 메시지를 카드로 고칠 때 예전 글이 남지 않는다
    return { content: call, embeds: [out.toEmbed()], components: out.toComponents() };
  }
  const text = String(out ?? "");
  return { content: call ? `${text}\n-# ${call}` : text };
}
