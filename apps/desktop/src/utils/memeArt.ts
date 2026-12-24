import type { MemeTemplate } from "./memeRenderer.ts";

type Scene = Exclude<MemeTemplate, "photo">;
const ink = "#271e35";
const white = "#fffbee";
const tau = Math.PI * 2;

function brushes(ctx: CanvasRenderingContext2D) {
  function paint(path: Path2D, fill: string, stroke: string, width: number) {
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill(path);
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.stroke(path);
    }
  }
  function shape(d: string, fill: string, stroke = ink, width = 5) {
    paint(new Path2D(d), fill, stroke, width);
  }
  function oval(x: number, y: number, rx: number, ry: number, fill: string, stroke = "", width = 5) {
    const path = new Path2D();
    path.ellipse(x, y, rx, ry, 0, 0, tau);
    paint(path, fill, stroke, width);
  }
  function pair(draw: () => void) {
    draw();
    ctx.save();
    ctx.scale(-1, 1);
    draw();
    ctx.restore();
  }
  function spark(x: number, y: number, radius: number, color = white) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(radius, radius);
    shape("M0 -1 Q.11 -.13 .8 0 Q.11 .12 0 1 Q-.11 .12 -.8 0 Q-.11 -.13 0 -1Z", color, "");
    ctx.restore();
  }
  return { shape, oval, pair, spark };
}

function backdrop(ctx: CanvasRenderingContext2D, scene: Scene) {
  const { shape, oval, pair, spark } = brushes(ctx);
  const colors = {
    panic: ["#fff287", "#ff8f45", "#ec255e"],
    chill: ["#4ad5d0", "#a0f4da", "#149bbb"],
    wow: ["#f6b3fa", "#a878ed", "#4c3cc5"],
  }[scene];
  const sky = ctx.createRadialGradient(0, 0, 30, 0, 0, 314);
  colors.forEach((color, i) => sky.addColorStop(i / 2, color));
  ctx.fillStyle = sky;
  ctx.fillRect(-240, -240, 480, 480);
  if (scene === "chill") {
    oval(0, -6, 142, 142, "#fff599");
    shape("M-142 -3H142L141 10H-141Z M-140 18H140L136 34H-136Z M-132 45H132L126 59H-126Z", "#ffb35a", "");
    pair(() => {
      shape("M240 -160Q169 -151 146 -94Q166 -108 193 -111Q166 -88 168 -70Q194 -94 211 -91Q183 -69 185 -48Q212 -76 226 -72Q202 -48 201 -19L240 -56Z", "#077b92", "");
      shape("M240 -50Q197 -42 177 -3Q207 -17 215 -14Q191 5 190 26L240 0Z", "#17acaa", "");
    });
    shape("M-240 58Q-180 37 -107 54T33 50T180 46T240 53V240H-240Z", "#27c6d3", "");
    shape("M-240 99Q-144 85 -75 100T65 101T240 91V240H-240Z", "#169cc1", "");
    shape("M-218 68h48M146 77h61M-220 123h63M117 136h101", "", "#9df6e7", 6);
    spark(159, -26, 24);
    spark(-174, 10, 15);
    return;
  }
  if (scene === "panic") {
    ctx.save();
    for (let i = 0; i < 21; i++) {
      ctx.rotate(tau / 21);
      shape("M0 -92L-31 -350H32Z", "#fff59862", "");
    }
    ctx.restore();
    pair(() => {
      shape("M129 -76L159 -111L147 -63L179 -74L132 -22L147 -57L119 -45Z", "#fff879", ink, 4);
      shape("M151 -7L207 -34M168 14L217 7M169 33L197 37", "", ink, 6);
      spark(173, 80, 20);
    });
  } else {
    pair(() => {
      shape("M240 6Q210 -2 202 28Q170 16 161 54Q112 43 95 91H240Z", "#efd9ff", "");
      shape("M240 41Q204 26 194 63Q160 56 146 86Q113 80 99 126H240Z", "#c8a3ff", "");
      spark(154, -67, 34, "#fff382");
      spark(190, -35, 14);
      spark(178, 70, 28);
      spark(116, -107, 12);
      shape("M135 -19l18 -10M153 3l28 10M104 94l20 17", "", "#ff80a2", 9);
    });
    spark(-194, -90, 15);
    spark(214, -5, 20, "#fff382");
  }
}

function panicCat(ctx: CanvasRenderingContext2D) {
  const { shape, oval, pair } = brushes(ctx);
  const head = "M-98 -36Q-114 -110 -94 -104Q-72 -101 -43 -74Q0 -85 43 -74Q72 -101 94 -104Q114 -110 98 -36Q143 54 62 81Q0 100 -62 81Q-143 54 -98 -36Z";
  shape(head, "#45435e", white, 15);
  shape(head, "", ink);
  pair(() => {
    shape("M-88 -47Q-95 -73 -90 -86L-62 -65Z", "#ff8e97", "");
    oval(-46, -4, 39, 40, white, ink);
    oval(-41, -1, 14, 18, ink);
    oval(-45, -7, 4, 5, white);
    shape("M-63 -50Q-43 -48 -30 -62", "", ink, 7);
    oval(-74, 37, 17, 7, "#ff8d9a");
    shape("M-89 31L-125 17M-88 41L-133 45M-84 51L-114 65", "", ink, 4);
  });
  shape("M-10 -64Q0 -74 10 -64L3 -30L13 16Q74 27 55 60Q43 81 0 81T-55 60Q-74 27 -13 16L-3 -30Z", white, "");
  shape("M-9 14Q0 9 9 14L0 22Z", "#fe7384", ink, 4);
  oval(0, 52, 21, 24, ink, ink);
  shape("M-17 60Q0 43 17 60Q12 73 0 73T-17 60Z", "#ff6f83", "");
  pair(() => {
    shape("M-91 85Q-98 61 -73 54Q-44 44 -41 68Q-36 98 -62 102Q-84 106 -91 85Z", white);
    shape("M-79 60l5 12M-63 55l4 13", "", ink, 4);
  });
  shape("M98 -77Q138 -36 115 -20Q100 -12 91 -27Q85 -39 98 -77Z", "#59edff", ink, 4);
  oval(100, -36, 4, 7, white);
}

function chillCapybara(ctx: CanvasRenderingContext2D) {
  const { shape, oval, pair, spark } = brushes(ctx);
  oval(0, 88, 143, 20, "#0a829b", "#9df6e7", 5);
  pair(() => {
    oval(-66, -60, 21, 24, "#cb7740", ink);
    oval(-66, -61, 10, 13, "#874032");
  });
  shape("M-105 78C-111 38 -97 -47 -56 -63Q0 -88 55 -63C89 -49 116 28 105 78Q0 100 -105 78Z", "#e79b52");
  shape("M-83 73Q-93 -7 -44 -49Q-98 -20 -101 73Z", "#ffbe63", "");
  oval(0, 47, 66, 39, "#ffce83", ink, 4);
  oval(0, 33, 44, 23, "#a45837");
  shape("M0 45V56M-18 54Q0 68 18 54", "", ink, 4);
  shape("M-94 -31Q0 -22 94 -31L92 -18Q85 -18 80 1C76 23 28 25 18 5Q7 -22 0 -18Q-7 -22 -18 5C-28 25 -76 23 -80 1Q-85 -18 -92 -18Z", ink);
  pair(() => {
    shape("M-75 -19L-50 -18L-67 3Q-74 -3 -75 -19Z M-41 -18L-33 -18L-56 9H-64Z", "#59efd9", "");
    oval(-14, 30, 5, 7, ink);
    shape("M-126 79Q-70 94 -40 87M-158 92h20", "", "#d9fff1", 7);
  });
  oval(5, -86, 29, 23, "#ff852b", ink, 4);
  shape("M4 -107Q-3 -125 -28 -115Q-17 -98 4 -107Z", "#82e644", ink, 4);
  oval(-8, -90, 6, 5, "#ffda68");
  spark(74, -26, 18);
}

function starChick(ctx: CanvasRenderingContext2D) {
  const { shape, oval, pair, spark } = brushes(ctx);
  pair(() => {
    shape("M-65 69Q-115 88 -134 33Q-143 -1 -108 13Q-88 23 -72 36Z", "#ffcb35");
    oval(-51, 91, 27, 12, "#ff8036", ink);
  });
  shape("M-99 20Q-103 -57 -23 -74Q-42 -89 -32 -99Q-24 -106 -6 -87Q-5 -113 10 -111Q24 -111 14 -86Q39 -104 40 -91Q42 -83 25 -74Q102 -58 99 20C98 87 57 96 0 96S-98 87 -99 20Z", "#ffde4a");
  oval(0, 65, 58, 27, "#fff39e");
  pair(() => {
    oval(-44, -3, 35, 39, ink, white, 4);
    oval(-42, 13, 23, 14, "#663565");
    shape("M-44 -32L-37 -13L-16 -12L-32 1L-27 21L-44 9L-61 21L-56 1L-72 -12L-51 -13Z", "#fff481", "");
    spark(-29, -22, 11);
    oval(-66, 9, 4, 5, white);
    oval(-70, 40, 15, 8, "#ff9080");
  });
  shape("M-20 34Q0 12 20 34Q15 60 0 61Q-15 60 -20 34Z", "#ff7656");
  shape("M-20 34Q0 11 20 34Q0 45 -20 34Z", "#ff9435", ink, 4);
}

export function drawMemeArt(ctx: CanvasRenderingContext2D, scene: Scene, dx: number, dy: number, scale: number) {
  ctx.save();
  ctx.translate(240, 240);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  backdrop(ctx, scene);
  ctx.translate(dx, dy);
  ctx.scale(scale, scale);
  if (scene === "panic") panicCat(ctx);
  else if (scene === "chill") chillCapybara(ctx);
  else starChick(ctx);
  ctx.restore();
}
