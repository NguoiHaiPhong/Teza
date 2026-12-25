import { encodeAnimatedGif } from "./gifEncoder.ts";

import { drawCouplet } from "./coupletArt.ts";
import {
  cardIssueMessage, getCardDimensions, getCardIssue, layoutCard,
  type CardRenderSpec, type CardTemplateId,
} from "./cardLayout.ts";

export {
  cardIssueMessage, cardMessageText, coupletDedication, coupletWords, createCardSpec, getCardDimensions, getCardIssue,
  type CardIssue, type CardRenderSpec, type CardTemplateId,
} from "./cardLayout.ts";

export const CARD_GIF_FRAMES = 18;
export const CARD_GIF_FRAME_MS = 100;

export interface CardTemplateMeta {
  id: CardTemplateId;
  labelVi: string;
  labelEn: string;
  labelKo: string;
  swatch: string;
  accent: string;
}

export const CARD_TEMPLATES: readonly CardTemplateMeta[] = [
  {
    id: "birthday_gold",
    labelVi: "Sinh nhật Vàng",
    labelEn: "Golden Birthday",
    labelKo: "골든 생일",
    swatch: "linear-gradient(135deg, #1b1f3b 0%, #3b224f 50%, #7d4a1e 100%)",
    accent: "#facc15",
  },
  {
    id: "birthday_pastel",
    labelVi: "Sinh nhật Pastel",
    labelEn: "Pastel Birthday",
    labelKo: "파스텔 생일",
    swatch: "linear-gradient(135deg, #fff1f5 0%, #fce7f3 50%, #e0f2fe 100%)",
    accent: "#ec4899",
  },
  {
    id: "tet_couplet",
    labelVi: "Câu đối dọc",
    labelEn: "Vertical couplet",
    labelKo: "세로 대련",
    swatch: "linear-gradient(90deg, #f6e8c9 22%, #a02129 22% 45%, #f6e8c9 45% 55%, #a02129 55% 78%, #f6e8c9 78%)",
    accent: "#f1ba69",
  },
  {
    id: "celebration_fireworks",
    labelVi: "Pháo hoa Chúc mừng",
    labelEn: "Fireworks Celebration",
    labelKo: "불꽃 축하",
    swatch: "linear-gradient(135deg, #0f172a 0%, #1e1b4b 55%, #312e81 100%)",
    accent: "#38bdf8",
  },
  {
    id: "minimal_elegant",
    labelVi: "Tối giản Sang trọng",
    labelEn: "Minimal Elegant",
    labelKo: "미니멀 엘레강스",
    swatch: "linear-gradient(135deg, #fafaf9 0%, #f5f5f4 55%, #e7e5e4 100%)",
    accent: "#0f766e",
  },
  {
    id: "nature_fresh",
    labelVi: "Thiên nhiên Tươi mát",
    labelEn: "Fresh Nature",
    labelKo: "내추럴 프레시",
    swatch: "linear-gradient(135deg, #ecfdf5 0%, #d1fae5 55%, #e0f2fe 100%)",
    accent: "#059669",
  },
] as const;

function hashSeed(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function drawRoundedBorder(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawSparkle(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string, alpha: number) {
  if (alpha <= 0.02 || r <= 0.5) return;
  ctx.save();
  ctx.globalAlpha = Math.min(1, alpha);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 8; i += 1) {
    const angle = (i * Math.PI) / 4;
    const rad = i % 2 === 0 ? r : r * 0.28;
    const px = cx + Math.cos(angle) * rad;
    const py = cy + Math.sin(angle) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function drawCardFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  spec: CardRenderSpec,
  progress01: number,
): void {
  const t = ((progress01 % 1) + 1) % 1;
  const tau = Math.PI * 2;
  const tpl = spec.templateId;
  const layout = layoutCard(ctx, spec);
  ctx.save();
  ctx.clearRect(0, 0, width, height);
  if (tpl === "tet_couplet") {
    ctx.scale(width / 480, height / 536);
    drawCouplet(ctx, typeof layout !== "string" && layout.kind === "couplet" ? layout : null, t);
    ctx.restore();
    return;
  }
  const scale = width / 960;
  const hasAiBg = Boolean(spec.backgroundImage);
  if (spec.backgroundImage) {
    const img = spec.backgroundImage;
    const imgRatio = img.width / Math.max(1, img.height);
    const canvasRatio = width / Math.max(1, height);
    let drawW = width;
    let drawH = height;
    let drawX = 0;
    let drawY = 0;
    if (imgRatio > canvasRatio) {
      drawW = height * imgRatio;
      drawX = (width - drawW) / 2;
    } else {
      drawH = width / imgRatio;
      drawY = (height - drawH) / 2;
    }
    ctx.drawImage(img, drawX, drawY, drawW, drawH);
    if (!spec.artOnly) {
      const scrim = ctx.createRadialGradient(
        width * 0.5, height * 0.5, Math.min(width, height) * 0.1,
        width * 0.5, height * 0.5, Math.max(width, height) * 0.65,
      );
      scrim.addColorStop(0, "rgba(10, 14, 24, 0.58)");
      scrim.addColorStop(1, "rgba(10, 14, 24, 0.34)");
      ctx.fillStyle = scrim;
      ctx.fillRect(0, 0, width, height);
    }
  } else {
    const grad = ctx.createLinearGradient(0, 0, width, height);
    if (tpl === "birthday_gold") {
      grad.addColorStop(0, "#171c3a");
      grad.addColorStop(0.5, "#3a1f4a");
      grad.addColorStop(1, "#6b3e19");
    } else if (tpl === "birthday_pastel") {
      grad.addColorStop(0, "#fff1f5");
      grad.addColorStop(0.52, "#fce7f3");
      grad.addColorStop(1, "#e0f2fe");
    } else if (tpl === "celebration_fireworks") {
      grad.addColorStop(0, "#0b1120");
      grad.addColorStop(0.5, "#1e1b4b");
      grad.addColorStop(1, "#0f172a");
    } else if (tpl === "minimal_elegant") {
      grad.addColorStop(0, "#fdfcfb");
      grad.addColorStop(1, "#e7e5e4");
    } else {
      grad.addColorStop(0, "#ecfdf5");
      grad.addColorStop(0.55, "#d1fae5");
      grad.addColorStop(1, "#e0f2fe");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  const isDark = hasAiBg || tpl === "birthday_gold" || tpl === "celebration_fireworks";
  const primaryText = isDark ? "#fffbeb" : "#0f172a";
  const secondaryText = isDark ? "rgba(255,251,235,0.88)" : "#334155";
  const accentColor =
    hasAiBg
      ? "#fde047"
      : tpl === "birthday_gold"
        ? "#facc15"
        : tpl === "celebration_fireworks"
          ? "#38bdf8"
          : tpl === "birthday_pastel"
            ? "#be185d"
            : tpl === "nature_fresh"
              ? "#047857"
              : "#0f766e";

  if (tpl === "birthday_gold" || tpl === "birthday_pastel") {
    const confettiColors = isDark
      ? ["#facc15", "#f472b6", "#60a5fa", "#34d399", "#fb923c"]
      : ["#ec4899", "#f59e0b", "#38bdf8", "#8b5cf6", "#10b981"];
    for (let i = 0; i < 28; i += 1) {
      const sx = hashSeed(i + 1) * width;
      const baseY = hashSeed(i + 41) * height;
      const y = (baseY + t * height) % height;
      const sway = Math.sin(t * tau + i) * 14 * scale;
      ctx.save();
      ctx.translate(sx + sway, y);
      ctx.rotate(t * tau + i * 0.7);
      ctx.globalAlpha = isDark ? 0.58 : 0.48;
      ctx.fillStyle = confettiColors[i % confettiColors.length];
      ctx.fillRect(-5 * scale, -2.5 * scale, 10 * scale, 5 * scale);
      ctx.restore();
    }
    for (let i = 0; i < 10; i += 1) {
      const sx = hashSeed(i + 80) * width * 0.92 + width * 0.04;
      const sy = hashSeed(i + 110) * height * 0.85 + height * 0.06;
      const pulse = 0.35 + 0.65 * Math.pow(Math.sin(t * tau + i * 0.9) * 0.5 + 0.5, 2);
      drawSparkle(ctx, sx, sy, (8 + (i % 4) * 4) * scale, isDark ? "#fef08a" : "#fb7185", pulse);
    }
  } else if (tpl === "celebration_fireworks") {
    const centers = [
      { x: 0.16, y: 0.24, c: "#38bdf8", phase: 0 },
      { x: 0.84, y: 0.26, c: "#f472b6", phase: 0.33 },
      { x: 0.22, y: 0.78, c: "#facc15", phase: 0.66 },
      { x: 0.80, y: 0.74, c: "#4ade80", phase: 0.5 },
    ];
    for (const fw of centers) {
      const localT = (t + fw.phase) % 1;
      const rad = (24 + localT * 96) * scale;
      const alpha = localT < 0.75 ? 1 - localT * 0.7 : (1 - localT) * 1.2;
      const cx = fw.x * width;
      const cy = fw.y * height;
      for (let ray = 0; ray < 14; ray += 1) {
        const ang = (ray / 14) * tau;
        const px = cx + Math.cos(ang) * rad;
        const py = cy + Math.sin(ang) * rad;
        ctx.save();
        ctx.globalAlpha = Math.max(0, alpha * 0.85);
        ctx.fillStyle = fw.c;
        ctx.beginPath();
        ctx.arc(px, py, (3.2 - localT * 1.6) * scale, 0, tau);
        ctx.fill();
        ctx.restore();
      }
    }
  } else {
    for (let i = 0; i < 12; i += 1) {
      const sx = hashSeed(i + 15) * width;
      const sy = hashSeed(i + 55) * height + Math.sin(t * tau + i) * 10 * scale;
      const alpha = 0.22 + 0.18 * Math.sin(t * tau + i * 1.1);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = accentColor;
      ctx.beginPath();
      ctx.arc(sx, sy, (8 + (i % 4) * 5) * scale, 0, tau);
      ctx.fill();
      ctx.restore();
    }
  }

  if (hasAiBg && spec.artOnly) {
    ctx.restore();
    return;
  }

  const pad = 42 * scale;
  drawRoundedBorder(ctx, pad, pad, width - pad * 2, height - pad * 2, 26 * scale);
  ctx.fillStyle = hasAiBg
    ? "rgba(10, 14, 24, 0.32)"
    : isDark
      ? "rgba(15, 23, 42, 0.24)"
      : "rgba(255, 255, 255, 0.76)";
  ctx.fill();
  ctx.lineWidth = 2.5 * scale;
  ctx.strokeStyle = isDark ? "rgba(253, 224, 71, 0.65)" : accentColor;
  ctx.stroke();

  const innerPad = pad + 12 * scale;
  drawRoundedBorder(ctx, innerPad, innerPad, width - innerPad * 2, height - innerPad * 2, 18 * scale);
  ctx.lineWidth = 1.2 * scale;
  ctx.strokeStyle = isDark ? "rgba(255, 255, 255, 0.24)" : "rgba(15, 23, 42, 0.12)";
  ctx.stroke();

  if (typeof layout !== "string" && layout.kind === "message") {
    ctx.scale(scale, height / 640);
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    if (hasAiBg) {
      ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 2;
    }
    for (const row of layout.rows) {
      ctx.fillStyle = row.role === "headline" ? accentColor : row.role === "footer" ? secondaryText : primaryText;
      ctx.font = row.font;
      ctx.fillText(row.text, 480, row.baseline);
    }
    ctx.shadowColor = "transparent";
  }
  ctx.restore();
}

function exportCanvas(spec: CardRenderSpec, mode: "png" | "gif") {
  const { width, height } = getCardDimensions(spec.templateId, mode);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: mode === "gif" });
  if (!ctx) throw new Error("Không khởi tạo được bộ vẽ ảnh thiệp");
  const issue = getCardIssue(spec, ctx);
  if (issue) throw new Error(cardIssueMessage(issue));
  return { canvas, ctx, width, height };
}

export async function renderCardToPngFile(spec: CardRenderSpec): Promise<File> {
  const { canvas, ctx, width, height } = exportCanvas(spec, "png");
  drawCardFrame(ctx, width, height, spec, 0);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error("Không xuất được ảnh PNG"));
    }, "image/png");
  });
  return new File([blob], `teza-card-${spec.templateId}.png`, {
    type: "image/png",
    lastModified: Date.now(),
  });
}

export async function renderCardToAnimatedGifFile(
  spec: CardRenderSpec,
  onProgress?: (pct: number) => void,
): Promise<File> {
  const { ctx, width, height } = exportCanvas(spec, "gif");
  const frameCount = CARD_GIF_FRAMES;
  const frames = [];
  for (let i = 0; i < frameCount; i += 1) {
    drawCardFrame(ctx, width, height, spec, i / frameCount);
    const imgData = ctx.getImageData(0, 0, width, height);
    frames.push({
      width,
      height,
      rgba: imgData.data,
      delayCs: CARD_GIF_FRAME_MS / 10,
    });
    if (onProgress) {
      onProgress(Math.round(((i + 1) / frameCount) * 75));
    }
    if (i % 4 === 3) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  const bytes = encodeAnimatedGif(frames, 0);
  if (onProgress) onProgress(100);
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new File([buf], `teza-card-${spec.templateId}.gif`, {
    type: "image/gif",
    lastModified: Date.now(),
  });
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const b64 = result.includes(",") ? result.slice(result.indexOf(",") + 1) : result;
      resolve(b64);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Không đọc được dữ liệu ảnh"));
    reader.readAsDataURL(file);
  });
}
