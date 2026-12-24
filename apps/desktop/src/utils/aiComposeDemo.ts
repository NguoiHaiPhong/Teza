import type { AiCardDesignDto, AiComposedMessageDto } from "./automationHelpers.ts";

interface DemoRequest {
  instruction: string;
  preset?: string;
  recipientName?: string;
  lang?: string;
}

export function demoCardDesign(params: DemoRequest): AiCardDesignDto {
  const lang = params.lang === "ko" || params.lang === "en" ? params.lang : "vi";
  const name = params.recipientName?.trim();
  const greeting = name ? { vi: `Tặng ${name}`, en: `For ${name}`, ko: `${name} 님께` }[lang] : "";
  const fill = (headline: string, body: string, template: string): AiCardDesignDto => ({
    headline, subtitle: "", body_lines: body.split("\n"), footer: "", template_id: template, animate: false,
  });
  if (params.preset === "couplet") {
    return fill(greeting, {
      vi: "Sáng họp ba giờ chưa chốt việc\nTrưa ăn một phút đã xong cơm",
      en: "Sunrise paints the hills in gold\nMoonlight turns the streams to silver",
      ko: "아침 햇살 따라 피는 희망\n저녁 달빛 따라 오는 평안",
    }[lang], "tet_couplet");
  }
  if (params.preset === "birthday") {
    return fill({ vi: "Chúc mừng sinh nhật", en: "Happy birthday", ko: "생일 축하해요" }[lang] + (name ? `, ${name}!` : "!"), {
      vi: "Chúc bạn tuổi mới nhiều niềm vui và những chuyến đi đáng nhớ.",
      en: "Wishing you a year of joy and unforgettable adventures.",
      ko: "즐겁고 기억에 남는 한 해가 되길 바라요.",
    }[lang], "birthday_gold");
  }
  if (params.preset === "thanks") {
    return fill(greeting, { vi: "Cảm ơn bạn đã luôn ở bên mình.", en: "Thank you for being there for me.", ko: "늘 곁에 있어 줘서 고마워요." }[lang], "nature_fresh");
  }
  if (params.preset === "celebration") {
    return fill(greeting, { vi: "Chúc mừng bạn đã đạt được cột mốc mới!", en: "Congratulations on this milestone!", ko: "새로운 성취를 축하해요!" }[lang], "celebration_fireworks");
  }
  return fill(params.preset === "announcement" ? { vi: "Thông báo", en: "Notice", ko: "공지" }[lang] : "", params.instruction.trim(), "minimal_elegant");
}

export function demoComposedMessage(params: DemoRequest): AiComposedMessageDto {
  const { headline, body_lines } = demoCardDesign(params);
  const heading = params.preset === "couplet" ? "" : headline;
  return {
    text: [heading, ...body_lines].filter(Boolean).join("\n"),
    text_styles: heading ? [{ start: 0, len: heading.length, st: "b" }] : [],
  };
}
