import { COUPLET_SERIF, type layoutCard } from "./cardLayout.ts";

type CoupletLayout = Extract<ReturnType<typeof layoutCard>, { kind: "couplet" }>;
type Context = CanvasRenderingContext2D;
const tau = Math.PI * 2;
let fibres: Path2D | undefined;

function stroke(ctx: Context, d: string, color: string, width = 1) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke(new Path2D(d));
}

function circle(ctx: Context, x: number, y: number, radius: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, tau);
  ctx.fill();
}

function roundedRect(ctx: Context, x: number, y: number, w: number, h: number, r: number, color: string | CanvasGradient) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function drawFibres(ctx: Context) {
  if (!fibres) {
    fibres = new Path2D();
    for (let x = 0; x < 480; x += 13) {
      for (let y = 0; y < 536; y += 13) {
        fibres.moveTo(x, y + 5);
        fibres.lineTo(x + 5, y + 3);
        fibres.moveTo(x + 8, y + 11);
        fibres.lineTo(x + 12, y + 10);
        fibres.moveTo(x + 8, y + 7);
        fibres.lineTo(x + 7, y + 8);
      }
    }
  }
  ctx.strokeStyle = "rgba(133,89,37,.13)";
  ctx.lineWidth = 0.6;
  ctx.stroke(fibres);
}

function drawTwig(ctx: Context, motion: number) {
  ctx.save();
  ctx.lineCap = "round";
  stroke(ctx, "M-8 211Q27 174 41 126T99 62M28 165Q60 134 91 135M49 107Q39 77 47 59M73 76L75 50", "#674635", 3);
  stroke(ctx, "M-8 209Q26 171 41 126", "#674635", 6);
  for (const [x, y, angle, scale] of [[43, 101, -18, 1.12], [73, 76, 31, .83], [56, 141, 9, .82], [82, 135, 0, .59], [46, 63, 11, .58]]) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle * tau / 360 + motion * .18);
    ctx.scale(scale, scale);
    ctx.fillStyle = "#cb5945";
    for (let i = 0; i < 5; i++) {
      ctx.beginPath();
      ctx.ellipse(0, -6.5, 4.8, 6.6, 0, 0, tau);
      ctx.fill();
      ctx.rotate(tau / 5);
    }
    circle(ctx, 0, 0, 3.6, "#fbde92");
    circle(ctx, 0, 0, 1.2, "#8d3426");
    ctx.restore();
  }
  circle(ctx, 99, 62, 4, "#a83c33");
  circle(ctx, 75, 50, 3.4, "#b14c3e");
  ctx.restore();
}

function drawScroll(ctx: Context, x: number) {
  ctx.save();
  ctx.translate(x, 0);
  roundedRect(ctx, -54, 108, 114, 338, 3, "rgba(108,60,32,.16)");
  const silk = ctx.createLinearGradient(-55, 0, 55, 0);
  silk.addColorStop(0, "#6e1421");
  silk.addColorStop(.08, "#9b1929");
  silk.addColorStop(.48, "#b62b2d");
  silk.addColorStop(.92, "#951625");
  silk.addColorStop(1, "#751727");
  ctx.fillStyle = silk;
  ctx.fillRect(-55, 103, 110, 336);
  ctx.save();
  ctx.beginPath();
  ctx.rect(-55, 103, 110, 336);
  ctx.clip();
  ctx.translate(-x, 0);
  ctx.globalAlpha = .6;
  drawFibres(ctx);
  ctx.restore();
  stroke(ctx, "M-47 114H47V429H-47ZM-43 118H43V425H-43Z", "rgba(241,186,105,.86)", .85);
  stroke(ctx, "M-47 129H-32V114M47 129H32V114M47 414H32V429M-47 414H-32V429", "#ebc985");
  for (const y of [103, 439]) {
    ctx.save();
    ctx.translate(0, y);
    const gold = ctx.createLinearGradient(0, -5, 0, 7);
    gold.addColorStop(0, "#aa6730");
    gold.addColorStop(.38, "#f6d690");
    gold.addColorStop(1, "#855021");
    roundedRect(ctx, -66, -4, 132, 10, 3, "#57362a");
    roundedRect(ctx, -59, -5, 118, 12, 2, gold);
    stroke(ctx, "M-53 -4V6M53 -4V6", "#855424", 1.6);
    ctx.restore();
  }
  ctx.restore();
}

export function drawCouplet(ctx: Context, layout: CoupletLayout | null, progress: number) {
  const paper = ctx.createLinearGradient(0, 0, 130, 536);
  paper.addColorStop(0, "#fff6e3");
  paper.addColorStop(.56, "#f6e8c9");
  paper.addColorStop(1, "#e2cb9f");
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, 480, 536);
  drawFibres(ctx);
  circle(ctx, 240, 254, 152, "rgba(204,119,77,.11)");
  ctx.beginPath();
  ctx.arc(240, 254, 139, 0, tau);
  ctx.strokeStyle = "rgba(198,139,78,.44)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  for (const [color, shape] of [
    ["rgba(216,189,141,.59)", "M0 393L36 357L47 363L90 329L152 370L203 350L227 370L269 338L340 373L408 325L480 365V536H0Z"],
    ["rgba(156,150,121,.47)", "M0 367L23 391L44 388L64 410L96 415L159 460L227 406L271 422L327 387L343 398L436 350L480 377V536H0Z"],
    ["rgba(72,103,92,.53)", "M0 411Q50 417 100 447T241 461Q281 472 342 436T480 406V536H0Z"],
    ["rgba(39,78,69,.93)", "M0 464Q36 446 112 472T281 483Q361 466 391 471T480 450V536H0Z"],
  ]) {
    ctx.fillStyle = color;
    ctx.fill(new Path2D(shape));
  }
  const motion = Math.sin(tau * progress);
  ctx.save();
  ctx.translate(6 * motion, 0);
  stroke(ctx, "M35 475H129M88 482H168M310 489H366M340 482H439M353 497H404", "rgba(246,222,176,.72)", 1.25);
  ctx.restore();
  ctx.strokeStyle = "#bc9658";
  ctx.lineWidth = 1;
  ctx.strokeRect(15, 15, 450, 506);
  for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
    ctx.save();
    ctx.translate(sx < 0 ? 480 : 0, sy < 0 ? 536 : 0);
    ctx.scale(sx, sy);
    stroke(ctx, "M15 62V15H62M20 47V30H42V20H30V42H20M45 20H70", "#a87638", 1.5);
    ctx.restore();
  }
  drawTwig(ctx, motion);
  ctx.save();
  ctx.translate(485, 102);
  ctx.scale(-.91, .91);
  drawTwig(ctx, -motion);
  ctx.restore();
  stroke(ctx, "M170 79H230L240 73L250 79H310", "#ac733f");
  circle(ctx, 240, 79, 2.6, "#ac733f");
  drawScroll(ctx, 160);
  drawScroll(ctx, 320);
  if (!layout) return;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#7a2724";
  ctx.font = layout.heading.font;
  ctx.fillText(layout.title, 240, 48 + layout.heading.baseline);
  ctx.fillStyle = "#fff0bb";
  ctx.font = layout.type.font;
  for (const { text, x, y } of layout.words) ctx.fillText(text, x, y + layout.type.baseline);
  roundedRect(ctx, 223, 466, 34, 34, 4, "#91252a");
  ctx.strokeStyle = "#efbd77";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.roundRect(227, 470, 26, 26, 2);
  ctx.stroke();
  ctx.fillStyle = "#ffe0a3";
  ctx.font = `bold 17px ${COUPLET_SERIF}`;
  ctx.fillText(layout.initial, 240, 489, 22);
}
