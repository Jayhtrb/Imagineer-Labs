/**
 * Explainer Studio templates.
 *
 * Each template is a function that returns a self-contained HTML document.
 * The browser-renderer sets window.__IMAGINEER_FRAME__ before each screenshot,
 * and dispatches "imagineer:frame" for frame-driven animations.
 *
 * All assets must be inlined (data: URIs or CSS). No external network requests.
 */

export type TemplateId = "title-reveal" | "bullet-points" | "split-stat" | "gradient-countdown";

export interface TemplateConfig {
  id: TemplateId;
  label: string;
  description: string;
  defaultDurationSeconds: number;
  fps: number;
  width: number;
  height: number;
  fields: TemplateField[];
}

export interface TemplateField {
  key: string;
  label: string;
  type: "text" | "textarea" | "color" | "number";
  defaultValue: string;
  placeholder?: string;
  min?: number;
  max?: number;
}

export const TEMPLATES: TemplateConfig[] = [
  {
    id: "title-reveal",
    label: "Title Reveal",
    description: "Bold headline with an animated underline sweep and fade-in subtitle.",
    defaultDurationSeconds: 4,
    fps: 30,
    width: 1920,
    height: 1080,
    fields: [
      {
        key: "title",
        label: "Title",
        type: "text",
        defaultValue: "Your Big Idea",
        placeholder: "Main headline",
      },
      {
        key: "subtitle",
        label: "Subtitle",
        type: "text",
        defaultValue: "A one-line description",
        placeholder: "Supporting text",
      },
      { key: "bg", label: "Background color", type: "color", defaultValue: "#0f0f1a" },
      { key: "accent", label: "Accent color", type: "color", defaultValue: "#ff6b1a" },
      { key: "textColor", label: "Text color", type: "color", defaultValue: "#ffffff" },
    ],
  },
  {
    id: "bullet-points",
    label: "Bullet Points",
    description: "Up to five animated bullet points that cascade in one by one.",
    defaultDurationSeconds: 6,
    fps: 30,
    width: 1920,
    height: 1080,
    fields: [
      {
        key: "title",
        label: "Section title",
        type: "text",
        defaultValue: "Key Features",
        placeholder: "Section heading",
      },
      {
        key: "bullet1",
        label: "Bullet 1",
        type: "text",
        defaultValue: "First important point",
        placeholder: "",
      },
      {
        key: "bullet2",
        label: "Bullet 2",
        type: "text",
        defaultValue: "Second important point",
        placeholder: "",
      },
      {
        key: "bullet3",
        label: "Bullet 3",
        type: "text",
        defaultValue: "Third important point",
        placeholder: "",
      },
      {
        key: "bullet4",
        label: "Bullet 4 (optional)",
        type: "text",
        defaultValue: "",
        placeholder: "Leave blank to hide",
      },
      {
        key: "bullet5",
        label: "Bullet 5 (optional)",
        type: "text",
        defaultValue: "",
        placeholder: "Leave blank to hide",
      },
      { key: "bg", label: "Background color", type: "color", defaultValue: "#0f1623" },
      { key: "accent", label: "Accent color", type: "color", defaultValue: "#6366f1" },
      { key: "textColor", label: "Text color", type: "color", defaultValue: "#f1f5f9" },
    ],
  },
  {
    id: "split-stat",
    label: "Split Stat",
    description:
      "Two-column layout with a big number counter on the left and context text on the right.",
    defaultDurationSeconds: 5,
    fps: 30,
    width: 1920,
    height: 1080,
    fields: [
      {
        key: "stat",
        label: "Big number / stat",
        type: "text",
        defaultValue: "10×",
        placeholder: "e.g. 10×, 99%, $4M",
      },
      {
        key: "statLabel",
        label: "Stat label",
        type: "text",
        defaultValue: "faster than before",
        placeholder: "Short descriptor",
      },
      {
        key: "heading",
        label: "Heading",
        type: "text",
        defaultValue: "Why It Matters",
        placeholder: "Right-side heading",
      },
      {
        key: "body",
        label: "Body text",
        type: "textarea",
        defaultValue:
          "Explain the impact in one or two sentences. Keep it punchy and benefit-focused.",
        placeholder: "Supporting copy",
      },
      { key: "bg", label: "Background color", type: "color", defaultValue: "#0a0e1a" },
      { key: "accent", label: "Accent / stat color", type: "color", defaultValue: "#22d3ee" },
      { key: "textColor", label: "Text color", type: "color", defaultValue: "#e2e8f0" },
    ],
  },
  {
    id: "gradient-countdown",
    label: "Gradient Countdown",
    description:
      "Animated countdown timer with a full-screen gradient background — great as an intro.",
    defaultDurationSeconds: 5,
    fps: 30,
    width: 1920,
    height: 1080,
    fields: [
      { key: "startFrom", label: "Count from", type: "number", defaultValue: "5", min: 1, max: 60 },
      {
        key: "label",
        label: "Label below counter",
        type: "text",
        defaultValue: "Starting soon…",
        placeholder: "",
      },
      { key: "colorA", label: "Gradient start", type: "color", defaultValue: "#7c3aed" },
      { key: "colorB", label: "Gradient end", type: "color", defaultValue: "#db2777" },
      { key: "textColor", label: "Text color", type: "color", defaultValue: "#ffffff" },
    ],
  },
];

export function getTemplate(id: TemplateId): TemplateConfig | undefined {
  return TEMPLATES.find((t) => t.id === id);
}

/** Build defaults map from a template's fields. */
export function defaultValues(template: TemplateConfig): Record<string, string> {
  return Object.fromEntries(template.fields.map((f) => [f.key, f.defaultValue]));
}

/** Render a template to a self-contained HTML string. */
export function renderTemplate(id: TemplateId, values: Record<string, string>): string {
  switch (id) {
    case "title-reveal":
      return titleRevealHtml(values);
    case "bullet-points":
      return bulletPointsHtml(values);
    case "split-stat":
      return splitStatHtml(values);
    case "gradient-countdown":
      return gradientCountdownHtml(values);
  }
}

// ---------------------------------------------------------------------------
// Template implementations
// ---------------------------------------------------------------------------

function esc(s: string | undefined): string {
  return (s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function titleRevealHtml(v: Record<string, string>): string {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:1920px;height:1080px;overflow:hidden;background:${esc(v.bg)};font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:24px}
.title{font-size:96px;font-weight:800;color:${esc(v.textColor)};text-align:center;opacity:0;transform:translateY(32px);transition:opacity 0.6s ease,transform 0.6s ease}
.underline{width:0;height:6px;border-radius:3px;background:${esc(v.accent)};margin:0 auto;transition:width 0.5s ease 0.5s}
.subtitle{font-size:40px;font-weight:400;color:${esc(v.textColor)};opacity:0.72;text-align:center;opacity:0;transform:translateY(16px);transition:opacity 0.5s ease 0.8s,transform 0.5s ease 0.8s}
.show .title{opacity:1;transform:none}
.show .underline{width:600px}
.show .subtitle{opacity:0.72;transform:none}
</style></head>
<body>
<div class="title" id="title">${esc(v.title)}</div>
<div class="underline" id="line"></div>
<div class="subtitle" id="sub">${esc(v.subtitle)}</div>
<script>
(function(){
  var fps=30,totalFrames=120,triggered=false;
  function tick(frame){
    if(frame>=6&&!triggered){
      triggered=true;
      document.body.classList.add('show');
    }
  }
  window.__IMAGINEER_FRAME__=0;
  document.addEventListener('imagineer:frame',function(e){
    tick(e.detail.frame);
    window.__IMAGINEER_FRAME__=e.detail.frame;
  });
  tick(0);
})();
</script>
</body></html>`;
}

function bulletPointsHtml(v: Record<string, string>): string {
  const bullets = [v.bullet1, v.bullet2, v.bullet3, v.bullet4, v.bullet5].filter(Boolean);
  const bulletItems = bullets
    .map(
      (b, i) =>
        `<li class="bullet" id="b${i}" style="transition-delay:${0.4 + i * 0.3}s">${esc(b)}</li>`,
    )
    .join("\n");

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:1920px;height:1080px;overflow:hidden;background:${esc(v.bg)};font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center}
.card{max-width:1400px;width:100%;padding:80px}
h2{font-size:72px;font-weight:700;color:${esc(v.textColor)};margin-bottom:48px;opacity:0;transform:translateY(24px);transition:opacity 0.5s ease,transform 0.5s ease}
ul{list-style:none;display:flex;flex-direction:column;gap:28px}
.bullet{font-size:44px;font-weight:500;color:${esc(v.textColor)};opacity:0;transform:translateX(-24px);transition:opacity 0.45s ease,transform 0.45s ease;display:flex;align-items:center;gap:20px}
.bullet::before{content:'';display:inline-block;width:14px;height:14px;border-radius:50%;background:${esc(v.accent)};flex-shrink:0}
.show h2{opacity:1;transform:none}
.show .bullet{opacity:1;transform:none}
</style></head>
<body>
<div class="card">
<h2>${esc(v.title)}</h2>
<ul>${bulletItems}</ul>
</div>
<script>
(function(){
  document.addEventListener('imagineer:frame',function(e){
    if(e.detail.frame>=6) document.body.classList.add('show');
  });
  document.body.classList.add('show');
})();
</script>
</body></html>`;
}

function splitStatHtml(v: Record<string, string>): string {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:1920px;height:1080px;overflow:hidden;background:${esc(v.bg)};font-family:system-ui,sans-serif;display:flex}
.left{width:50%;display:flex;flex-direction:column;align-items:center;justify-content:center;border-right:2px solid rgba(255,255,255,0.08);padding:80px}
.stat{font-size:160px;font-weight:900;color:${esc(v.accent)};line-height:1;opacity:0;transform:scale(0.85);transition:opacity 0.6s ease,transform 0.6s ease}
.stat-label{font-size:40px;color:${esc(v.textColor)};opacity:0.6;margin-top:16px;text-align:center;opacity:0;transition:opacity 0.5s ease 0.4s}
.right{width:50%;display:flex;flex-direction:column;justify-content:center;padding:80px}
h3{font-size:60px;font-weight:700;color:${esc(v.textColor)};margin-bottom:28px;opacity:0;transform:translateX(24px);transition:opacity 0.5s ease 0.3s,transform 0.5s ease 0.3s}
p{font-size:36px;line-height:1.6;color:${esc(v.textColor)};opacity:0.72;opacity:0;transform:translateX(24px);transition:opacity 0.5s ease 0.5s,transform 0.5s ease 0.5s}
.show .stat{opacity:1;transform:none}
.show .stat-label{opacity:0.6}
.show h3{opacity:1;transform:none}
.show p{opacity:0.72;transform:none}
</style></head>
<body>
<div class="left">
  <div class="stat">${esc(v.stat)}</div>
  <div class="stat-label">${esc(v.statLabel)}</div>
</div>
<div class="right">
  <h3>${esc(v.heading)}</h3>
  <p>${esc(v.body)}</p>
</div>
<script>
(function(){
  document.addEventListener('imagineer:frame',function(e){
    if(e.detail.frame>=6) document.body.classList.add('show');
  });
  document.body.classList.add('show');
})();
</script>
</body></html>`;
}

function gradientCountdownHtml(v: Record<string, string>): string {
  const startFrom = Math.max(1, Math.min(60, parseInt(v.startFrom ?? "5") || 5));
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:1920px;height:1080px;overflow:hidden;background:linear-gradient(135deg,${esc(v.colorA)},${esc(v.colorB)});font-family:system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:32px}
#num{font-size:280px;font-weight:900;color:${esc(v.textColor)};line-height:1;text-shadow:0 8px 40px rgba(0,0,0,0.3)}
#lbl{font-size:48px;font-weight:400;color:${esc(v.textColor)};opacity:0.85;letter-spacing:0.04em}
</style></head>
<body>
<div id="num">${startFrom}</div>
<div id="lbl">${esc(v.label)}</div>
<script>
(function(){
  var fps=30,start=${startFrom};
  var el=document.getElementById('num');
  document.addEventListener('imagineer:frame',function(e){
    var frame=e.detail.frame;
    var totalFrames=start*fps;
    var secondsLeft=Math.ceil((totalFrames-frame)/fps);
    el.textContent=Math.max(0,secondsLeft);
  });
})();
</script>
</body></html>`;
}
