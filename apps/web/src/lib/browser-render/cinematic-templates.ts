/**
 * Cinematic Studio templates — self-contained HTML scenes rendered via
 * the browser-render pipeline. All animation uses native Canvas 2D and CSS;
 * no external resources, so the renderer's network sandbox is not an issue.
 *
 * Frame protocol (same as explainer templates):
 *   window.__IMAGINEER_FRAME__ = frame;
 *   document.dispatchEvent(new CustomEvent('imagineer:frame', { detail: { frame } }));
 */

export type CinematicTemplateId =
  "star-warp" | "neon-tunnel" | "particle-burst" | "cinematic-title";

export interface CinematicTemplateField {
  key: string;
  label: string;
  type: "text" | "color" | "number";
  defaultValue: string;
  min?: number;
  max?: number;
}

export interface CinematicTemplateConfig {
  id: CinematicTemplateId;
  label: string;
  description: string;
  fields: CinematicTemplateField[];
  width: number;
  height: number;
  fps: number;
  defaultDurationSeconds: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function esc(s: string | undefined): string {
  return (s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function defaultCinematicValues(t: CinematicTemplateConfig): Record<string, string> {
  return Object.fromEntries(t.fields.map((f) => [f.key, f.defaultValue]));
}

// ---------------------------------------------------------------------------
// Template registry
// ---------------------------------------------------------------------------

export const CINEMATIC_TEMPLATES: CinematicTemplateConfig[] = [
  {
    id: "star-warp",
    label: "Star Warp",
    description: "Cinematic warp-speed star field flythrough with title reveal.",
    fields: [
      { key: "title", label: "Title", type: "text", defaultValue: "WARP SPEED" },
      { key: "subtitle", label: "Subtitle", type: "text", defaultValue: "To infinity and beyond" },
      { key: "starColor", label: "Star Colour", type: "color", defaultValue: "#ffffff" },
      { key: "bgColor", label: "Background", type: "color", defaultValue: "#000814" },
      { key: "accentColor", label: "Accent Glow", type: "color", defaultValue: "#4fc3f7" },
      {
        key: "starCount",
        label: "Star Count",
        type: "number",
        defaultValue: "600",
        min: 100,
        max: 2000,
      },
    ],
    width: 1920,
    height: 1080,
    fps: 30,
    defaultDurationSeconds: 5,
  },
  {
    id: "neon-tunnel",
    label: "Neon Tunnel",
    description: "Retro cyberpunk perspective grid tunnel with glow lines.",
    fields: [
      { key: "title", label: "Title", type: "text", defaultValue: "INTO THE GRID" },
      { key: "lineColor", label: "Grid Colour", type: "color", defaultValue: "#00e5ff" },
      { key: "glowColor", label: "Glow Colour", type: "color", defaultValue: "#7c4dff" },
      { key: "bgColor", label: "Background", type: "color", defaultValue: "#050010" },
      { key: "speed", label: "Speed (1–10)", type: "number", defaultValue: "5", min: 1, max: 10 },
    ],
    width: 1920,
    height: 1080,
    fps: 30,
    defaultDurationSeconds: 5,
  },
  {
    id: "particle-burst",
    label: "Particle Burst",
    description: "Explosive particle system with floating text reveal.",
    fields: [
      { key: "title", label: "Title", type: "text", defaultValue: "BIG BANG" },
      { key: "subtitle", label: "Tagline", type: "text", defaultValue: "Energy unleashed" },
      { key: "primaryColor", label: "Primary Colour", type: "color", defaultValue: "#ff6d00" },
      { key: "secondaryColor", label: "Secondary Colour", type: "color", defaultValue: "#ffd600" },
      { key: "bgColor", label: "Background", type: "color", defaultValue: "#0a0005" },
      {
        key: "particleCount",
        label: "Particles (50–500)",
        type: "number",
        defaultValue: "250",
        min: 50,
        max: 500,
      },
    ],
    width: 1920,
    height: 1080,
    fps: 30,
    defaultDurationSeconds: 6,
  },
  {
    id: "cinematic-title",
    label: "Cinematic Title",
    description: "Film-noir letter-by-letter title reveal with god rays and vignette.",
    fields: [
      { key: "title", label: "Main Title", type: "text", defaultValue: "IMAGINEER" },
      { key: "tagline", label: "Tagline", type: "text", defaultValue: "Create the impossible." },
      { key: "titleColor", label: "Title Colour", type: "color", defaultValue: "#f5f0e8" },
      { key: "rayColor", label: "Ray Colour", type: "color", defaultValue: "#c8a84b" },
      { key: "bgColor", label: "Background", type: "color", defaultValue: "#080808" },
    ],
    width: 1920,
    height: 1080,
    fps: 30,
    defaultDurationSeconds: 6,
  },
];

export function getCinematicTemplate(id: string): CinematicTemplateConfig | undefined {
  return CINEMATIC_TEMPLATES.find((t) => t.id === id);
}

// ---------------------------------------------------------------------------
// Template builders
// ---------------------------------------------------------------------------

function buildStarWarp(v: Record<string, string>): string {
  const title = esc(v.title);
  const subtitle = esc(v.subtitle);
  const starColor = esc(v.starColor ?? "#ffffff");
  const bgColor = esc(v.bgColor ?? "#000814");
  const accentColor = esc(v.accentColor ?? "#4fc3f7");
  const starCount = Math.max(100, Math.min(2000, parseInt(v.starCount ?? "600") || 600));

  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>*{margin:0;padding:0;box-sizing:border-box;}body{background:${bgColor};overflow:hidden;width:1920px;height:1080px;}</style>
</head><body>
<canvas id="c" width="1920" height="1080" style="position:absolute;top:0;left:0;"></canvas>
<div id="overlay" style="position:absolute;top:0;left:0;width:1920px;height:1080px;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none;">
  <h1 id="ttl" style="font-family:system-ui,sans-serif;font-size:120px;font-weight:900;letter-spacing:0.08em;color:${esc(v.titleColor ?? starColor)};text-transform:uppercase;opacity:0;transition:opacity 0.6s;text-shadow:0 0 60px ${accentColor},0 0 120px ${accentColor};">${title}</h1>
  <p id="sub" style="font-family:system-ui,sans-serif;font-size:48px;font-weight:300;letter-spacing:0.2em;color:${accentColor};margin-top:24px;opacity:0;transition:opacity 0.8s;">${subtitle}</p>
</div>
<script>
(function(){
  var W=1920,H=1080,cx=W/2,cy=H/2;
  var canvas=document.getElementById('c'),ctx=canvas.getContext('2d');
  var ttl=document.getElementById('ttl'),sub=document.getElementById('sub');
  var TOTAL_FRAMES=0,currentFrame=0,rafId=null;
  var speed=0;

  // Build star pool
  var N=${starCount};
  var stars=[];
  function resetStar(s){
    s.x=(Math.random()-0.5)*W*2;
    s.y=(Math.random()-0.5)*H*2;
    s.z=Math.random()*W;
    s.pz=s.z;
  }
  for(var i=0;i<N;i++){var s={x:0,y:0,z:0,pz:0};resetStar(s);stars.push(s);}

  function hexToRgb(hex){
    var r=parseInt(hex.slice(1,3),16),g=parseInt(hex.slice(3,5),16),b=parseInt(hex.slice(5,7),16);
    return r+','+g+','+b;
  }
  var starRgb=hexToRgb('${starColor}');
  var accentRgb=hexToRgb('${accentColor}');

  function draw(frame){
    var t=TOTAL_FRAMES>0?frame/TOTAL_FRAMES:frame/150;
    // Warp speed ramps up 0→0.3, holds, then fades 0.85→1
    var warpT=t<0.3?t/0.3:(t>0.85?(1-(t-0.85)/0.15):1);
    speed=W*(0.02+warpT*0.3);

    ctx.fillStyle='${bgColor}';
    ctx.fillRect(0,0,W,H);

    // Draw stars
    for(var i=0;i<N;i++){
      var s=stars[i];
      s.pz=s.z;
      s.z-=speed;
      if(s.z<=0){resetStar(s);s.pz=s.z=Math.random()*W+W*0.5;}
      var sx=cx+(s.x/s.z)*cx*2;
      var sy=cy+(s.y/s.z)*cy*2;
      var px=cx+(s.x/s.pz)*cx*2;
      var py=cy+(s.y/s.pz)*cy*2;
      var radius=Math.max(0.5,(1-s.z/W)*3);
      var alpha=Math.min(1,(1-s.z/W)*1.5);
      // Streak line for warp
      if(warpT>0.1){
        ctx.strokeStyle='rgba('+starRgb+','+alpha*warpT+')';
        ctx.lineWidth=radius;
        ctx.beginPath();ctx.moveTo(px,py);ctx.lineTo(sx,sy);ctx.stroke();
      } else {
        ctx.fillStyle='rgba('+starRgb+','+alpha+')';
        ctx.beginPath();ctx.arc(sx,sy,radius,0,Math.PI*2);ctx.fill();
      }
    }

    // Central glow burst at warp peak
    if(warpT>0.4){
      var g=ctx.createRadialGradient(cx,cy,0,cx,cy,300*warpT);
      g.addColorStop(0,'rgba('+accentRgb+','+(warpT*0.4)+')');
      g.addColorStop(1,'rgba('+accentRgb+',0)');
      ctx.fillStyle=g;
      ctx.beginPath();ctx.arc(cx,cy,400*warpT,0,Math.PI*2);ctx.fill();
    }

    // Title fades in at 60% mark
    var titleA=t>0.6?Math.min(1,(t-0.6)/0.15):0;
    ttl.style.opacity=titleA;
    sub.style.opacity=t>0.72?Math.min(1,(t-0.72)/0.15):0;
  }

  function tick(){
    currentFrame++;
    draw(currentFrame);
    rafId=requestAnimationFrame(tick);
  }

  document.addEventListener('imagineer:frame',function(e){
    if(rafId){cancelAnimationFrame(rafId);rafId=null;}
    var f=e.detail&&e.detail.frame!=null?e.detail.frame:(window.__IMAGINEER_FRAME__||0);
    TOTAL_FRAMES=e.detail&&e.detail.totalFrames?e.detail.totalFrames:TOTAL_FRAMES;
    draw(f);
  });

  // Auto-play preview
  if(!window.__IMAGINEER_FRAME__){
    TOTAL_FRAMES=150;
    rafId=requestAnimationFrame(tick);
  }
})();
</script></body></html>`;
}

function buildNeonTunnel(v: Record<string, string>): string {
  const title = esc(v.title);
  const lineColor = esc(v.lineColor ?? "#00e5ff");
  const glowColor = esc(v.glowColor ?? "#7c4dff");
  const bgColor = esc(v.bgColor ?? "#050010");
  const speed = Math.max(1, Math.min(10, parseFloat(v.speed ?? "5") || 5));

  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>*{margin:0;padding:0;box-sizing:border-box;}body{background:${bgColor};overflow:hidden;width:1920px;height:1080px;}</style>
</head><body>
<canvas id="c" width="1920" height="1080" style="position:absolute;top:0;left:0;"></canvas>
<div style="position:absolute;top:0;left:0;width:1920px;height:1080px;display:flex;align-items:center;justify-content:center;pointer-events:none;">
  <h1 id="ttl" style="font-family:'Courier New',monospace;font-size:110px;font-weight:700;letter-spacing:0.15em;color:${lineColor};text-transform:uppercase;opacity:0;text-shadow:0 0 40px ${lineColor},0 0 80px ${glowColor},0 0 160px ${glowColor};">${title}</h1>
</div>
<script>
(function(){
  var W=1920,H=1080;
  var canvas=document.getElementById('c'),ctx=canvas.getContext('2d');
  var ttl=document.getElementById('ttl');
  var TOTAL_FRAMES=0,currentFrame=0,rafId=null;
  var Z_OFFSET=0;
  var GRID_LINES=12;
  var DEPTH=20;
  var SPEED=${speed}*2;

  function hexToRgb(hex){
    var r=parseInt(hex.slice(1,3),16),g=parseInt(hex.slice(3,5),16),b=parseInt(hex.slice(5,7),16);
    return r+','+g+','+b;
  }
  var lineRgb=hexToRgb('${lineColor}');
  var glowRgb=hexToRgb('${glowColor}');

  function project(x,y,z){
    var fov=W*0.6;
    var px=W/2+(x/z)*fov;
    var py=H/2+(y/z)*fov;
    return {x:px,y:py};
  }

  function draw(frame){
    var t=TOTAL_FRAMES>0?frame/TOTAL_FRAMES:frame/150;
    Z_OFFSET=(frame*SPEED)%100;

    ctx.fillStyle='${bgColor}';
    ctx.fillRect(0,0,W,H);

    // Floor/ceiling/wall grid lines converging to vanishing point
    for(var depth=1;depth<=DEPTH;depth++){
      var z=depth*100-Z_OFFSET%100+(depth-1)*100;
      if(z<=0)continue;
      var alpha=Math.min(1,(1-z/(DEPTH*100+100))*2);
      if(alpha<=0)continue;

      // Horizontal lines
      for(var row=-GRID_LINES;row<=GRID_LINES;row++){
        var y=row*(H*0.5/GRID_LINES);
        var p1=project(-W*0.6,y,z);
        var p2=project(W*0.6,y,z);
        var glow=Math.abs(row)<2?2:0.5;
        ctx.strokeStyle='rgba('+lineRgb+','+(alpha*glow*0.5)+')';
        ctx.lineWidth=glow;
        if(Math.abs(row)<2){
          ctx.shadowBlur=20*alpha;
          ctx.shadowColor='rgba('+glowRgb+','+alpha+')';
        } else {ctx.shadowBlur=0;}
        ctx.beginPath();ctx.moveTo(p1.x,p1.y);ctx.lineTo(p2.x,p2.y);ctx.stroke();
      }
      // Vertical lines
      for(var col=-GRID_LINES;col<=GRID_LINES;col++){
        var x=col*(W*0.6/GRID_LINES);
        var p3=project(x,-H*0.5,z);
        var p4=project(x,H*0.5,z);
        var glow2=Math.abs(col)<2?2:0.5;
        ctx.strokeStyle='rgba('+lineRgb+','+(alpha*glow2*0.5)+')';
        ctx.lineWidth=glow2;
        if(Math.abs(col)<2){ctx.shadowBlur=20*alpha;ctx.shadowColor='rgba('+glowRgb+','+alpha+')';}
        else{ctx.shadowBlur=0;}
        ctx.beginPath();ctx.moveTo(p3.x,p3.y);ctx.lineTo(p4.x,p4.y);ctx.stroke();
      }
    }
    ctx.shadowBlur=0;

    // Scanline overlay for retro feel
    for(var sy=0;sy<H;sy+=4){
      ctx.fillStyle='rgba(0,0,0,0.12)';
      ctx.fillRect(0,sy,W,2);
    }

    // Central glow
    var cg=ctx.createRadialGradient(W/2,H/2,0,W/2,H/2,400);
    cg.addColorStop(0,'rgba('+glowRgb+',0.08)');
    cg.addColorStop(1,'rgba('+glowRgb+',0)');
    ctx.fillStyle=cg;
    ctx.fillRect(0,0,W,H);

    // Title reveal at 50%
    ttl.style.opacity=t>0.5?Math.min(1,(t-0.5)/0.2):0;
  }

  document.addEventListener('imagineer:frame',function(e){
    if(rafId){cancelAnimationFrame(rafId);rafId=null;}
    var f=e.detail&&e.detail.frame!=null?e.detail.frame:(window.__IMAGINEER_FRAME__||0);
    TOTAL_FRAMES=e.detail&&e.detail.totalFrames?e.detail.totalFrames:TOTAL_FRAMES;
    draw(f);
  });

  if(!window.__IMAGINEER_FRAME__){
    TOTAL_FRAMES=150;
    function tick(){currentFrame++;draw(currentFrame);rafId=requestAnimationFrame(tick);}
    rafId=requestAnimationFrame(tick);
  }
})();
</script></body></html>`;
}

function buildParticleBurst(v: Record<string, string>): string {
  const title = esc(v.title);
  const subtitle = esc(v.subtitle);
  const primaryColor = esc(v.primaryColor ?? "#ff6d00");
  const secondaryColor = esc(v.secondaryColor ?? "#ffd600");
  const bgColor = esc(v.bgColor ?? "#0a0005");
  const particleCount = Math.max(50, Math.min(500, parseInt(v.particleCount ?? "250") || 250));

  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>*{margin:0;padding:0;box-sizing:border-box;}body{background:${bgColor};overflow:hidden;width:1920px;height:1080px;}</style>
</head><body>
<canvas id="c" width="1920" height="1080" style="position:absolute;top:0;left:0;"></canvas>
<div style="position:absolute;top:0;left:0;width:1920px;height:1080px;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none;">
  <h1 id="ttl" style="font-family:system-ui,sans-serif;font-size:130px;font-weight:900;letter-spacing:0.06em;color:#ffffff;text-transform:uppercase;opacity:0;text-shadow:0 0 60px ${primaryColor},0 0 120px ${secondaryColor};">${title}</h1>
  <p id="sub" style="font-family:system-ui,sans-serif;font-size:44px;font-weight:300;letter-spacing:0.25em;color:${secondaryColor};margin-top:20px;opacity:0;">${subtitle}</p>
</div>
<script>
(function(){
  var W=1920,H=1080,cx=W/2,cy=H/2;
  var canvas=document.getElementById('c'),ctx=canvas.getContext('2d');
  var ttl=document.getElementById('ttl'),sub=document.getElementById('sub');
  var TOTAL_FRAMES=0,currentFrame=0,rafId=null;
  var N=${particleCount};
  var particles=[];
  var BURST_FRAME=30; // frame at which explosion happens (1 second in)

  function hexToRgb(hex){
    var r=parseInt(hex.slice(1,3),16),g=parseInt(hex.slice(3,5),16),b=parseInt(hex.slice(5,7),16);
    return r+','+g+','+b;
  }
  var primRgb=hexToRgb('${primaryColor}');
  var secRgb=hexToRgb('${secondaryColor}');

  // Initialise particles in dormant state
  for(var i=0;i<N;i++){
    var angle=Math.random()*Math.PI*2;
    var speed=(0.5+Math.random()*2.5)*15;
    var size=1+Math.random()*4;
    var color=Math.random()>0.5?primRgb:secRgb;
    particles.push({
      x:cx,y:cy,
      vx:Math.cos(angle)*speed,
      vy:Math.sin(angle)*speed-(Math.random()*8),
      ax:0,ay:0.3+Math.random()*0.3,
      size:size,life:1,
      color:color,
      delay:Math.random()*20
    });
  }

  function draw(frame){
    var t=TOTAL_FRAMES>0?frame/TOTAL_FRAMES:frame/180;

    // Composite with fade trail
    ctx.fillStyle='rgba('+('${bgColor}'.startsWith('#')?
      parseInt('${bgColor}'.slice(1,3),16)+','+parseInt('${bgColor}'.slice(3,5),16)+','+parseInt('${bgColor}'.slice(5,7),16)
      :'0,0,0')+',0.15)';
    ctx.fillRect(0,0,W,H);

    var framesSinceBurst=frame-BURST_FRAME;

    for(var i=0;i<N;i++){
      var p=particles[i];
      if(framesSinceBurst<p.delay)continue;
      var pf=framesSinceBurst-p.delay;
      var px=p.x+p.vx*pf;
      var py=p.y+p.vy*pf+0.5*p.ay*pf*pf;
      var life=Math.max(0,1-pf/(TOTAL_FRAMES*0.7||120));
      if(life<=0)continue;
      ctx.globalAlpha=life;
      ctx.shadowBlur=p.size*4;
      ctx.shadowColor='rgba('+p.color+','+life+')';
      ctx.fillStyle='rgba('+p.color+',1)';
      ctx.beginPath();ctx.arc(px,py,p.size*life,0,Math.PI*2);ctx.fill();
    }
    ctx.globalAlpha=1;ctx.shadowBlur=0;

    // Shockwave ring at burst
    if(frame>=BURST_FRAME&&frame<BURST_FRAME+40){
      var rf=(frame-BURST_FRAME)/40;
      var radius=rf*600;
      var alpha=(1-rf)*0.6;
      ctx.strokeStyle='rgba(255,255,255,'+alpha+')';
      ctx.lineWidth=4*(1-rf)+1;
      ctx.shadowBlur=30*(1-rf);
      ctx.shadowColor='rgba('+primRgb+','+alpha+')';
      ctx.beginPath();ctx.arc(cx,cy,radius,0,Math.PI*2);ctx.stroke();
      ctx.shadowBlur=0;
    }

    // Central flash at burst
    if(frame>=BURST_FRAME-2&&frame<BURST_FRAME+15){
      var bf=Math.max(0,1-Math.abs(frame-BURST_FRAME)/12);
      var bg2=ctx.createRadialGradient(cx,cy,0,cx,cy,300);
      bg2.addColorStop(0,'rgba(255,255,255,'+(bf*0.9)+')');
      bg2.addColorStop(0.3,'rgba('+primRgb+','+(bf*0.5)+')');
      bg2.addColorStop(1,'rgba('+primRgb+',0)');
      ctx.fillStyle=bg2;ctx.fillRect(0,0,W,H);
    }

    // Title fades in after burst settles
    var titleT=t>0.45?Math.min(1,(t-0.45)/0.15):0;
    ttl.style.opacity=titleT;
    sub.style.opacity=t>0.6?Math.min(1,(t-0.6)/0.15):0;
  }

  document.addEventListener('imagineer:frame',function(e){
    if(rafId){cancelAnimationFrame(rafId);rafId=null;}
    var f=e.detail&&e.detail.frame!=null?e.detail.frame:(window.__IMAGINEER_FRAME__||0);
    TOTAL_FRAMES=e.detail&&e.detail.totalFrames?e.detail.totalFrames:TOTAL_FRAMES;
    draw(f);
  });

  if(!window.__IMAGINEER_FRAME__){
    TOTAL_FRAMES=180;
    // Clear canvas before preview loop
    ctx.fillStyle='${bgColor}';ctx.fillRect(0,0,W,H);
    function tick(){currentFrame++;draw(currentFrame);rafId=requestAnimationFrame(tick);}
    rafId=requestAnimationFrame(tick);
  }
})();
</script></body></html>`;
}

function buildCinematicTitle(v: Record<string, string>): string {
  const title = esc(v.title);
  const tagline = esc(v.tagline);
  const titleColor = esc(v.titleColor ?? "#f5f0e8");
  const rayColor = esc(v.rayColor ?? "#c8a84b");
  const bgColor = esc(v.bgColor ?? "#080808");

  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>
*{margin:0;padding:0;box-sizing:border-box;}
body{background:${bgColor};overflow:hidden;width:1920px;height:1080px;}
</style>
</head><body>
<canvas id="c" width="1920" height="1080" style="position:absolute;top:0;left:0;"></canvas>
<div id="scene" style="position:absolute;top:0;left:0;width:1920px;height:1080px;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none;">
  <div id="ttl-wrap" style="overflow:hidden;position:relative;">
    <h1 id="ttl" style="font-family:'Georgia',serif;font-size:160px;font-weight:700;letter-spacing:0.12em;color:${titleColor};text-transform:uppercase;transform:translateY(100%);transition:transform 0.8s cubic-bezier(0.16,1,0.3,1);text-shadow:0 0 80px ${rayColor}66;">${title}</h1>
  </div>
  <div id="line" style="width:0;height:2px;background:${rayColor};margin:20px 0;transition:width 1s;box-shadow:0 0 20px ${rayColor};"></div>
  <p id="tag" style="font-family:'Georgia',serif;font-size:40px;font-weight:300;letter-spacing:0.4em;color:${rayColor};text-transform:uppercase;opacity:0;transition:opacity 0.8s;">${tagline}</p>
</div>
<script>
(function(){
  var W=1920,H=1080,cx=W/2,cy=H/2;
  var canvas=document.getElementById('c'),ctx=canvas.getContext('2d');
  var ttl=document.getElementById('ttl');
  var line=document.getElementById('line');
  var tag=document.getElementById('tag');
  var TOTAL_FRAMES=0,currentFrame=0,rafId=null;
  var revealed=false,lineDrawn=false,tagShown=false;

  function hexToRgb(hex){
    var r=parseInt(hex.slice(1,3),16),g=parseInt(hex.slice(3,5),16),b=parseInt(hex.slice(5,7),16);
    return r+','+g+','+b;
  }
  var rayRgb=hexToRgb('${rayColor}');

  function drawRays(frame,alpha){
    var NUM_RAYS=8;
    for(var i=0;i<NUM_RAYS;i++){
      var angle=(i/NUM_RAYS)*Math.PI*2+(frame*0.005);
      var len=600+Math.sin(frame*0.07+i)*100;
      ctx.save();
      ctx.translate(cx,cy);ctx.rotate(angle);
      var rg=ctx.createLinearGradient(0,0,len,0);
      rg.addColorStop(0,'rgba('+rayRgb+','+(alpha*0.15)+')');
      rg.addColorStop(1,'rgba('+rayRgb+',0)');
      ctx.fillStyle=rg;
      ctx.beginPath();
      ctx.moveTo(0,-4);ctx.lineTo(len,-2);ctx.lineTo(len,2);ctx.lineTo(0,4);
      ctx.closePath();ctx.fill();
      ctx.restore();
    }
  }

  function draw(frame){
    var t=TOTAL_FRAMES>0?frame/TOTAL_FRAMES:frame/180;

    // Dark background with subtle vignette
    ctx.fillStyle='${bgColor}';
    ctx.fillRect(0,0,W,H);

    // God rays grow in
    var rayAlpha=t>0.1?Math.min(1,(t-0.1)/0.3):0;
    if(rayAlpha>0)drawRays(frame,rayAlpha);

    // Vignette overlay
    var vg=ctx.createRadialGradient(cx,cy,H*0.2,cx,cy,H*0.8);
    vg.addColorStop(0,'rgba(0,0,0,0)');
    vg.addColorStop(1,'rgba(0,0,0,0.75)');
    ctx.fillStyle=vg;ctx.fillRect(0,0,W,H);

    // Film grain effect
    if(frame%3===0){
      var id=ctx.getImageData(0,0,W,H);
      var d=id.data;
      for(var p=0;p<d.length;p+=16){
        var n=(Math.random()-0.5)*20;
        d[p]= Math.min(255,Math.max(0,d[p]+n));
        d[p+1]=Math.min(255,Math.max(0,d[p+1]+n));
        d[p+2]=Math.min(255,Math.max(0,d[p+2]+n));
      }
      ctx.putImageData(id,0,0);
    }

    // Drive DOM animations via frame thresholds
    var revealFrame=Math.round((TOTAL_FRAMES||180)*0.25);
    var lineFrame=Math.round((TOTAL_FRAMES||180)*0.45);
    var tagFrame=Math.round((TOTAL_FRAMES||180)*0.55);

    if(frame>=revealFrame&&!revealed){
      revealed=true;
      ttl.style.transform='translateY(0)';
    }
    if(frame>=lineFrame&&!lineDrawn){
      lineDrawn=true;
      line.style.width='600px';
    }
    if(frame>=tagFrame&&!tagShown){
      tagShown=true;
      tag.style.opacity='1';
    }
  }

  document.addEventListener('imagineer:frame',function(e){
    if(rafId){cancelAnimationFrame(rafId);rafId=null;}
    var f=e.detail&&e.detail.frame!=null?e.detail.frame:(window.__IMAGINEER_FRAME__||0);
    var prev=TOTAL_FRAMES;
    TOTAL_FRAMES=e.detail&&e.detail.totalFrames?e.detail.totalFrames:TOTAL_FRAMES;
    // Reset animation state on seek back
    if(f<(TOTAL_FRAMES||180)*0.25&&revealed){
      revealed=false;lineDrawn=false;tagShown=false;
      ttl.style.transform='translateY(100%)';
      line.style.width='0';tag.style.opacity='0';
    }
    draw(f);
  });

  if(!window.__IMAGINEER_FRAME__){
    TOTAL_FRAMES=180;
    function tick(){currentFrame++;draw(currentFrame);rafId=requestAnimationFrame(tick);}
    rafId=requestAnimationFrame(tick);
  }
})();
</script></body></html>`;
}

// ---------------------------------------------------------------------------
// Public render function
// ---------------------------------------------------------------------------

export function renderCinematicTemplate(
  id: CinematicTemplateId,
  values: Record<string, string>,
): string {
  switch (id) {
    case "star-warp":
      return buildStarWarp(values);
    case "neon-tunnel":
      return buildNeonTunnel(values);
    case "particle-burst":
      return buildParticleBurst(values);
    case "cinematic-title":
      return buildCinematicTitle(values);
    default:
      throw new Error(`Unknown cinematic template: ${id}`);
  }
}
