export type CardTemplateId =
  | "birthday_gold"
  | "birthday_pastel"
  | "tet_couplet"
  | "celebration_fireworks"
  | "minimal_elegant"
  | "nature_fresh";

export interface CardRenderSpec {
  templateId: CardTemplateId;
  headline: string;
  subtitle: string;
  bodyLines: string[];
  footer: string;
  recipientName?: string;
  backgroundImage?: ImageBitmap | null;
  artOnly?: boolean;
}

export function getCardDimensions(templateId: CardTemplateId, mode: "preview" | "png" | "gif") {
  const width = mode === "gif" ? 480 : 960;
  return { width, height: templateId === "tet_couplet" ? width * 67 / 60 : width * 2 / 3 };
}

export function coupletDedication(recipientName: string, lang = "vi") {
  const name = recipientName.trim().normalize("NFC");
  if (lang === "en") return name ? `For ${name}` : "For you";
  if (lang === "ko") return name ? `${name} 님께` : "당신에게";
  return name ? `Tặng ${name}` : "Đôi lời tặng bạn";
}

export function createCardSpec(
  preset: string,
  recipientName: string,
  composedText?: string,
  lang = "vi",
): CardRenderSpec {
  const pick = (vi: string, en: string, ko: string) => lang === "en" ? en : lang === "ko" ? ko : vi;
  const supplied = composedText !== undefined;
  let templateId: CardTemplateId = "minimal_elegant";
  let headline = "";
  let sample = "";
  switch (preset) {
    case "couplet":
      templateId = "tet_couplet";
      headline = coupletDedication(recipientName, lang);
      sample = "Sáng họp ba giờ chưa chốt việc\nTrưa ăn một phút đã xong cơm";
      break;
    case "birthday":
      templateId = "birthday_gold";
      headline = pick("Chúc mừng sinh nhật", "Happy birthday", "생일 축하해요");
      sample = pick("Chúc bạn tuổi mới thật nhiều sức khỏe và niềm vui!", "Wishing you a year of good health and joy!", "건강과 기쁨 가득한 한 해 보내세요!");
      break;
    case "congrats":
    case "celebration":
      templateId = "celebration_fireworks";
      headline = pick("Chúc mừng bạn!", "Congratulations!", "축하합니다!");
      sample = pick("Chúc bạn tiếp tục thành công trên chặng đường mới.", "Wishing you continued success in your next chapter.", "앞으로도 좋은 일만 가득하길 바랍니다.");
      break;
    case "thanks":
      templateId = "nature_fresh";
      headline = pick("Lời cảm ơn", "Thank you", "감사합니다");
      sample = pick("Cảm ơn bạn đã luôn đồng hành cùng mình.", "Thank you for always being there for me.", "항상 함께해 주셔서 감사합니다.");
      break;
    case "notice":
    case "announcement":
      headline = pick("Thông báo", "Notice", "공지사항");
      sample = pick("Vui lòng xác nhận thời gian tham dự.", "Please confirm your attendance time.", "참석 시간을 확인해 주세요.");
      break;
  }
  const bodyLines = (composedText ?? sample).split(/\r\n?|\n/u);
  const notice = preset === "announcement" || preset === "notice";
  if (supplied && preset !== "couplet") {
    headline = notice && bodyLines.length > 1 && bodyLines[0].trim() && bodyLines.slice(1).some(Boolean)
      ? bodyLines.shift()! : "";
  }
  return {
    templateId, recipientName, headline, bodyLines,
    subtitle: !supplied && !notice && preset !== "couplet" && sample ? recipientName : "",
    footer: "",
  };
}

export function cardMessageText(spec: CardRenderSpec): string {
  const body = spec.bodyLines.join("\n");
  if (spec.templateId === "tet_couplet") return body;
  return [spec.headline, spec.subtitle, body, spec.footer].filter(Boolean).join("\n");
}

const issueMessages = {
  pair: ["Hãy nhập đúng hai vế, mỗi vế một dòng.", "Enter exactly two lines, one per verse.", "각 구절을 한 줄씩, 두 줄로 입력하세요."],
  plain: ["Chỉ nhập lời của hai vế, không thêm nhãn, gạch ngang hay ký tự kẻ cột.", "Enter the two verses without labels, dashes or column dividers.", "제목, 대시, 구분선 없이 두 구절만 입력하세요."],
  unbalanced: ["Hai vế đang lệch số tiếng. Hãy chỉnh lại để các hàng cân nhau.", "Match the word counts to align the two columns.", "두 구절의 단어 수를 같게 맞춰 주세요."],
  tooMany: ["Mỗi vế tối đa 10 tiếng. Hãy rút ngắn lời hoặc dùng tin nhắn.", "Use up to 10 words per verse or switch to a text message.", "각 구절은 10단어까지입니다. 줄이거나 메시지로 보내세요."],
  word: ["Có tiếng quá dài cho khổ thiệp này. Hãy rút gọn hoặc dùng tin nhắn.", "A word is too wide for the scroll. Shorten it or use a text message.", "두루마리에 맞지 않는 단어가 있습니다. 줄이거나 메시지로 보내세요."],
  title: ["Tên người nhận quá dài cho khổ thiệp này. Hãy dùng tên ngắn hơn.", "The recipient’s name is too wide. Use a shorter name.", "받는 사람의 이름이 너무 깁니다. 짧게 입력하세요."],
  empty: ["Hãy nhập nội dung thiệp.", "Enter a message for the card.", "카드 내용을 입력하세요."],
  overflow: ["Nội dung không vừa thiệp. Hãy rút ngắn lời hoặc dùng tin nhắn.", "The full text won’t fit. Shorten it or use a text message.", "카드에 내용이 다 들어가지 않습니다. 줄이거나 메시지로 보내세요."],
};

export type CardIssue = keyof typeof issueMessages;

export function cardIssueMessage(issue: CardIssue, lang = "vi") {
  return issueMessages[issue][lang === "en" ? 1 : lang === "ko" ? 2 : 0];
}

export function coupletWords(line: string) {
  return line.normalize("NFC").trim().split(/\s+/u).filter(Boolean);
}

function contentIssue(spec: CardRenderSpec): CardIssue | null {
  if (spec.templateId !== "tet_couplet") {
    if (!spec.headline.trim() && !spec.bodyLines.some((s) => s.trim())) return "empty";
    return null;
  }
  const lines = spec.bodyLines;
  if (lines.length !== 2 || lines.some((s) => !s.trim() || /[\n\r\u2028\u2029]/u.test(s))) return "pair";
  if (spec.subtitle.trim() || spec.footer.trim() || lines.some((s) => /[|\u2500-\u257f]|^\s*(?:vế\s*(?:trên|dưới|[12])|[12])\s*[:.)]/iu.test(s))) return "plain";
  const [upper, lower] = lines.map(coupletWords);
  if (upper.length > 10 || lower.length > 10) return "tooMany";
  if ([...upper, ...lower].some((w) => !/[\p{L}\p{N}]/u.test(w))) return "plain";
  if (upper.length !== lower.length) return "unbalanced";
  return null;
}

export const COUPLET_SERIF = "'Times New Roman', Cambria, serif";

function measure(ctx: CanvasRenderingContext2D, text: string, size: number) {
  const m = ctx.measureText(text);
  return {
    width: Math.max(m.width, (m.actualBoundingBoxLeft || 0) * 2, (m.actualBoundingBoxRight || 0) * 2),
    ascent: m.actualBoundingBoxAscent ?? size,
    descent: m.actualBoundingBoxDescent ?? size * 0.25,
  };
}

function fitSerif(ctx: CanvasRenderingContext2D, texts: string[], initial: number, width: number, height: number, italic = false) {
  let size = initial;
  while (size >= 15) {
    ctx.font = `${italic ? "italic " : ""}bold ${size}px ${COUPLET_SERIF}`;
    const metrics = texts.map((text) => measure(ctx, text, size));
    const ascent = Math.max(...metrics.map((m) => m.ascent));
    const descent = Math.max(...metrics.map((m) => m.descent));
    const widest = Math.max(1, ...metrics.map((m) => m.width));
    const ratio = Math.min(width / widest, height / (ascent + descent));
    if (ratio >= 1) return { font: ctx.font, baseline: (ascent - descent) / 2 };
    if (size === 15) break;
    size = Math.max(15, Math.min(size - .1, Math.floor(size * ratio * 10) / 10));
  }
  return null;
}

function layoutCouplet(ctx: CanvasRenderingContext2D, spec: CardRenderSpec) {
  const name = spec.recipientName?.trim().normalize("NFC") ?? "";
  const title = spec.headline.trim().normalize("NFC") || coupletDedication(name);
  const heading = fitSerif(ctx, [title], 31, 276, 41, true);
  if (!heading || /[\n\r]/u.test(title)) return "title";
  const columns = spec.bodyLines.map(coupletWords);
  const n = Math.max(...columns.map((c) => c.length));
  const step = Math.min(44, 284 / n);
  const type = fitSerif(ctx, columns.flat(), Math.min(28, step * 0.72), 78, step - 4);
  if (!type) return "word";
  const words = columns.flatMap((verse, j) => verse.map((text, i) => ({
    text, x: j === 0 ? 320 : 160, y: 271 + (i - (n - 1) / 2) * step,
  })));
  const initial = new Intl.Segmenter("vi").segment(name)[Symbol.iterator]().next().value?.segment.toLocaleUpperCase("vi") || "✧";
  return { kind: "couplet" as const, heading, title, words, type, initial };
}

type TextRole = "headline" | "subtitle" | "body" | "footer";
interface CardRow { role: TextRole; text: string; font: string; baseline: number }

function layoutMessage(ctx: CanvasRenderingContext2D, spec: CardRenderSpec) {
  const sections: [TextRole, string, number, string][] = [
    ["headline", spec.headline, 46, "800"],
    ["subtitle", spec.subtitle, 28, "700"],
    ["body", spec.bodyLines.join("\n"), 28, "600"],
    ["footer", spec.footer, 22, "italic 600"],
  ];
  const rows: CardRow[] = [];
  for (let pct = 100; pct >= 65; pct -= 5) {
    let height = 0;
    rows.length = 0;
    for (const [role, text, nominal, weight] of sections) {
      if (!text.trim()) continue;
      const size = Math.round(nominal * pct / 100);
      ctx.font = `${weight} ${size}px 'Segoe UI', system-ui, sans-serif`;
      if (rows.length) height += size * 0.65;
      const addRow = (line: string) => {
        const m = measure(ctx, line, size);
        if (m.width > 780) height = Infinity;
        const step = Math.max(size * 1.4, m.ascent + m.descent + 4);
        rows.push({ role, text: line, font: ctx.font, baseline: height + (step + m.ascent - m.descent) / 2 });
        height += step;
      };
      for (const paragraph of text.trim().normalize("NFC").split(/\r\n?|\n/u)) {
        let line = "";
        for (const word of paragraph.trim().split(/\s+/u)) {
          const candidate = line ? `${line} ${word}` : word;
          if (line && measure(ctx, candidate, size).width > 780) {
            addRow(line);
            if (height > 484) break;
            line = word;
          } else line = candidate;
        }
        addRow(line);
        if (height > 484) break;
      }
      if (height > 484) break;
    }
    if (height <= 484) {
      for (const row of rows) row.baseline += (640 - height) / 2;
      return { kind: "message" as const, rows };
    }
  }
  return "overflow";
}

export function layoutCard(ctx: CanvasRenderingContext2D, spec: CardRenderSpec) {
  const issue = contentIssue(spec);
  if (issue) return issue;
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const layout = spec.templateId === "tet_couplet" ? layoutCouplet(ctx, spec) : layoutMessage(ctx, spec);
  ctx.restore();
  return layout;
}

export function getCardIssue(spec: CardRenderSpec, ctx?: CanvasRenderingContext2D): CardIssue | null {
  if (!ctx) return contentIssue(spec);
  const layout = layoutCard(ctx, spec);
  return typeof layout === "string" ? layout : null;
}
