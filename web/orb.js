// MISORA orb: a plexus sphere, a living network of glowing nodes and fine filaments with
// sparks travelling along them. Original MISORA code (three.js). All motion runs on the GPU
// from static geometry, so it stays smooth while the LLM uses the card.
//   pulse(amount)   short burst, e.g. one per streamed reply chunk
//   setLevel(0..1)  continuous loudness, e.g. from an AnalyserNode on voice output
//   setThinking(on) faster churn while waiting for a reply
//   setPalette(name) 'crimson' (default) or 'cyan'
// Pointer: tilts toward the cursor, brightens on hover, click sends a shockwave over the
// sphere, drag spins it with inertia.
import * as THREE from 'three';

export const PALETTES = {
  crimson: { accent: '#B11226', hot: '#ff3b55', white: '#ffe1e5', glow: '#B11226' },
  cyan: { accent: '#0b6e94', hot: '#33d3ff', white: '#dcfbff', glow: '#0e86b3' },
};

const NOISE = /* glsl */ `
  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float vnoise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
`;

// Shared by nodes, links and filaments so everything moves together.
const DISPLACE = /* glsl */ `
  uniform float uTime, uLevel, uRipple, uBurst;
  uniform vec3 uRippleDir;
  ${NOISE}
  vec3 displace(vec3 p, float seed, out float wave) {
    float r = length(p);
    vec3 n = p / max(r, 1e-4);
    float wob = (vnoise(n * 2.3 + vec3(uTime * 0.21, -uTime * 0.17, uTime * 0.13)) - 0.5) * (0.12 + 0.30 * uLevel);
    float ang = acos(clamp(dot(n, uRippleDir), -1.0, 1.0));
    wave = exp(-pow((ang - uRipple * 2.6) * 4.5, 2.0)) * exp(-uRipple * 1.4) * step(0.0001, uRipple);
    float breathe = 1.0 + uLevel * 0.14 + uBurst * 0.10 + sin(uTime * 1.3 + seed * 6.2831) * 0.01;
    return n * r * (breathe + wob) + n * wave * 0.22;
  }
  // 1 on the side facing the camera, 0 at the back: depth haze.
  float facing(vec3 local) {
    vec3 w = (modelMatrix * vec4(local, 1.0)).xyz;
    vec3 toCam = normalize(cameraPosition - w);
    return 0.5 + 0.5 * dot(normalize(w), toCam);
  }
`;

const LINK_VS = /* glsl */ `
  attribute vec2 aSeed;   // x: link phase, y: 0..1 along a filament (links use 0)
  varying float vFace, vSpark, vAlong, vWave;
  ${DISPLACE}
  void main() {
    float wave;
    vec3 p = displace(position, aSeed.x, wave);
    vFace = facing(p);
    vAlong = aSeed.y;
    vWave = wave;
    // A spark runs through each link every few seconds.
  #ifdef ARC
    float ph = fract(uTime * (0.22 + uLevel * 0.6) + aSeed.x - aSeed.y * 0.9); // spark travels along the arc
  #else
    float ph = fract(uTime * (0.16 + uLevel * 0.5) + aSeed.x);
  #endif
    vSpark = pow(max(0.0, 1.0 - abs(ph - 0.5) * 7.0), 3.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;
const LINK_FS = /* glsl */ `
  uniform vec3 uAccent, uHot, uWhite;
  uniform float uLevel, uHover, uOpacity;
  varying float vFace, vSpark, vAlong, vWave;
  void main() {
    float depth = mix(0.22, 1.0, pow(vFace, 1.4));
  #ifdef ARC
    float tip = sin(3.14159 * vAlong) * 0.85;       // arcs fade in and out at both ends
  #else
    float tip = 1.0 - vAlong;                       // filaments fade toward their tips
  #endif
    float energy = 1.3 + uLevel * 0.8 + uHover * 0.3;
    vec3 col = mix(uAccent, uHot, vFace * 0.8 + vSpark * 0.5);
    col = mix(col, uWhite, clamp(vSpark * 0.8 + vWave, 0.0, 1.0));
    float a = (0.55 + vSpark * 1.4 + vWave * 1.0) * depth * tip * energy * uOpacity;
    gl_FragColor = vec4(col * a, a);
  }
`;

const NODE_VS = /* glsl */ `
  attribute vec2 aSeed;   // x: phase, y: size
  uniform float uPixel;
  varying float vFace, vTw, vWave;
  ${DISPLACE}
  void main() {
    float wave;
    vec3 p = displace(position, aSeed.x, wave);
    vFace = facing(p);
    vWave = wave;
    vTw = pow(0.5 + 0.5 * sin(uTime * (1.6 + aSeed.x * 2.0) + aSeed.x * 40.0), 4.0);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = uPixel * (1.3 + aSeed.y * 2.2 + vTw * 1.4 + uLevel * 1.2 + wave * 2.0) * (6.0 / -mv.z) * mix(0.55, 1.0, vFace);
    gl_Position = projectionMatrix * mv;
  }
`;
const NODE_FS = /* glsl */ `
  uniform vec3 uHot, uWhite;
  uniform float uLevel, uHover;
  varying float vFace, vTw, vWave;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float core = 1.0 - smoothstep(0.0, 0.18, d);
    float soft = 1.0 - smoothstep(0.0, 0.5, d);
    vec3 col = mix(uHot, uWhite, core * 0.8 + vTw * 0.3);
    float a = (soft * 0.7 + core * 1.3) * mix(0.3, 1.0, vFace) * (1.1 + vTw * 0.9 + uLevel * 0.5 + uHover * 0.25 + vWave);
    gl_FragColor = vec4(col * a, a);
  }
`;

const DUST_VS = /* glsl */ `
  uniform float uTime, uLevel, uBurst, uPixel;
  attribute vec3 aSeed; // radius, angle, tilt
  varying float vFade;
  void main() {
    float r = aSeed.x * (1.0 + uBurst * 0.5 + uLevel * 0.08);
    float a = aSeed.y + uTime * 0.12 / (0.5 + aSeed.x);
    vec3 p = vec3(cos(a) * r, sin(a * 1.3 + aSeed.z * 5.0) * 0.35 * r, sin(a) * r);
    float c = cos(aSeed.z), s = sin(aSeed.z);
    p = vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vFade = (1.0 - smoothstep(1.6, 3.4, aSeed.x)) * (0.5 + 0.5 * sin(uTime * 2.0 + aSeed.y * 30.0));
    gl_PointSize = uPixel * (0.8 + uLevel * 0.8) * (6.0 / -mv.z);
    gl_Position = projectionMatrix * mv;
  }
`;
const DUST_FS = /* glsl */ `
  uniform vec3 uColor;
  varying float vFade;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = (1.0 - smoothstep(0.0, 0.5, d)) * vFade * 0.8;
    gl_FragColor = vec4(uColor * a, a);
  }
`;

const BILLBOARD_VS = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const GLOW_FS = /* glsl */ `
  uniform vec3 uColor;
  uniform float uStrength, uFalloff;
  varying vec2 vUv;
  void main() {
    float r = length(vUv - 0.5) * 2.0;
    float g = pow(max(1.0 - r, 0.0), uFalloff) * uStrength;
    gl_FragColor = vec4(uColor * g, g);
  }
`;

// Pure additive light: colour is added, but the canvas alpha is left at 0. Plain
// AdditiveBlending also adds alpha, and faint glow then darkens whatever is behind the
// canvas (a dark ring on the page, a grey box on the desktop overlay).
const additive = extra => ({
  transparent: true, depthWrite: false, depthTest: false,
  blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
  blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  ...extra,
});

// Points mostly on a shell, a few inside, so it reads as a sphere with depth.
function makeNodes(count) {
  const pts = [];
  for (let i = 0; i < count; i++) {
    const v = new THREE.Vector3().randomDirection();
    const r = Math.random() < 0.9 ? 0.94 + Math.random() * 0.12 : 0.45 + Math.pow(Math.random(), 0.6) * 0.45;
    pts.push(v.multiplyScalar(r));
  }
  return pts;
}

// Each node links to its few nearest neighbours (computed once).
function makeLinks(pts, k, maxDist) {
  const pairs = new Set(), out = [];
  for (let i = 0; i < pts.length; i++) {
    const near = [];
    for (let j = 0; j < pts.length; j++) {
      if (i === j) continue;
      const d = pts[i].distanceTo(pts[j]);
      if (d < maxDist) near.push([d, j]);
    }
    near.sort((a, b) => a[0] - b[0]);
    for (const [, j] of near.slice(0, k)) {
      const key = i < j ? i + ':' + j : j + ':' + i;
      if (!pairs.has(key)) { pairs.add(key); out.push([i, j]); }
    }
  }
  return out;
}

export class MisoraOrb {
  constructor(canvas) {
    this.canvas = canvas;
    this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.1, 60);
    this.camera.position.set(0, 0, 6);
    this.clock = new THREE.Clock();

    this.level = 0; this.target = 0; this.energy = 0; this.thinking = false;
    this.hover = 0; this.hovering = false; this.burst = 0;
    this.tilt = new THREE.Vector2(); this.tiltTarget = new THREE.Vector2();
    this.spin = 0; this.spinVel = 0; this.dragging = false; this.moved = false; this.lastX = 0; this.downX = 0;
    this._raf = null;

    this.colors = { accent: new THREE.Color(), hot: new THREE.Color(), white: new THREE.Color(), glow: new THREE.Color() };
    const u = this.u = {
      uTime: { value: 0 }, uLevel: { value: 0 }, uHover: { value: 0 }, uBurst: { value: 0 },
      uRipple: { value: 0 }, uRippleDir: { value: new THREE.Vector3(0, 0, 1) }, uOpacity: { value: 1 },
      uPixel: { value: 1 },
      uAccent: { value: this.colors.accent }, uHot: { value: this.colors.hot }, uWhite: { value: this.colors.white },
    };

    this.group = new THREE.Group();
    this.scene.add(this.group);

    // Glow behind and inside the sphere.
    const glow = (size, color, strength, falloff, z) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.ShaderMaterial(additive({
        uniforms: { uColor: { value: color }, uStrength: { value: strength }, uFalloff: { value: falloff } },
        vertexShader: BILLBOARD_VS, fragmentShader: GLOW_FS,
      })));
      m.position.z = z;
      this.scene.add(m);
      return m;
    };
    this.halo = glow(7, this.colors.glow, 0.6, 2.4, -1.2);
    this.innerGlow = glow(2.8, this.colors.hot, 0.5, 1.8, 0);
    // On the desktop overlay the page is see-through: a wide halo would grey out light wallpapers.
    if (document.documentElement.classList.contains('overlay')) this.halo.visible = false;

    // Nodes and links.
    const pts = makeNodes(this.reducedMotion ? 600 : 1100);
    const links = makeLinks(pts, 4, 0.42);
    const nodePos = new Float32Array(pts.length * 3), nodeSeed = new Float32Array(pts.length * 2);
    pts.forEach((p, i) => { nodePos.set([p.x, p.y, p.z], i * 3); nodeSeed.set([Math.random(), Math.pow(Math.random(), 3)], i * 2); });
    const ng = new THREE.BufferGeometry();
    ng.setAttribute('position', new THREE.BufferAttribute(nodePos, 3));
    ng.setAttribute('aSeed', new THREE.BufferAttribute(nodeSeed, 2));
    this.nodes = new THREE.Points(ng, new THREE.ShaderMaterial(additive({ uniforms: u, vertexShader: NODE_VS, fragmentShader: NODE_FS })));

    // Filaments: fine strands reaching out from the surface, fading at the tip.
    const strands = this.reducedMotion ? 90 : 260;
    const linkCount = links.length;
    const lp = new Float32Array((linkCount + strands) * 6), ls = new Float32Array((linkCount + strands) * 4);
    links.forEach(([a, b], i) => {
      const s = Math.random();
      lp.set([pts[a].x, pts[a].y, pts[a].z, pts[b].x, pts[b].y, pts[b].z], i * 6);
      ls.set([s, 0, s, 0], i * 4);
    });
    for (let i = 0; i < strands; i++) {
      const base = pts[Math.floor(Math.random() * pts.length)];
      const dir = base.clone().normalize().add(new THREE.Vector3().randomDirection().multiplyScalar(0.35)).normalize();
      const tip = base.clone().add(dir.multiplyScalar(0.25 + Math.pow(Math.random(), 2) * 0.9));
      const o = linkCount + i, s = Math.random();
      lp.set([base.x, base.y, base.z, tip.x, tip.y, tip.z], o * 6);
      ls.set([s, 0, s, 1], o * 4);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(lp, 3));
    lg.setAttribute('aSeed', new THREE.BufferAttribute(ls, 2));
    this.links = new THREE.LineSegments(lg, new THREE.ShaderMaterial(additive({ uniforms: u, vertexShader: LINK_VS, fragmentShader: LINK_FS })));
    // Long arcs sweeping over the surface: the flowing strands.
    const arcCount = this.reducedMotion ? 30 : 70, SEG = 28;
    const ap = new Float32Array(arcCount * SEG * 6), as = new Float32Array(arcCount * SEG * 4);
    for (let a = 0, o = 0; a < arcCount; a++) {
      const axis = new THREE.Vector3().randomDirection();
      const u0 = new THREE.Vector3().randomDirection().cross(axis).normalize();
      const v0 = axis.clone().cross(u0);
      const len = 0.7 + Math.random() * 1.9, start = Math.random() * Math.PI * 2;
      const R = 0.98 + Math.random() * 0.12, k = Math.random() * 6, s0 = Math.random();
      const at = i => {
        const th = start + (i / SEG) * len;
        const r = R * (1 + 0.035 * Math.sin(th * 5 + k));
        return u0.clone().multiplyScalar(Math.cos(th)).add(v0.clone().multiplyScalar(Math.sin(th))).multiplyScalar(r);
      };
      for (let i = 0; i < SEG; i++, o++) {
        const p0 = at(i), p1 = at(i + 1);
        ap.set([p0.x, p0.y, p0.z, p1.x, p1.y, p1.z], o * 6);
        as.set([s0, i / SEG, s0, (i + 1) / SEG], o * 4);
      }
    }
    const ag = new THREE.BufferGeometry();
    ag.setAttribute('position', new THREE.BufferAttribute(ap, 3));
    ag.setAttribute('aSeed', new THREE.BufferAttribute(as, 2));
    this.arcs = new THREE.LineSegments(ag, new THREE.ShaderMaterial(additive({
      uniforms: u, vertexShader: LINK_VS, fragmentShader: LINK_FS, defines: { ARC: 1 },
    })));
    [this.nodes, this.links, this.arcs].forEach(o => { o.frustumCulled = false; this.group.add(o); });

    // Faint dust drifting around it.
    const dust = this.reducedMotion ? 300 : 900;
    const seeds = new Float32Array(dust * 3);
    for (let i = 0; i < dust; i++) {
      seeds[i * 3] = 1.15 + Math.pow(Math.random(), 1.4) * 2.2;
      seeds[i * 3 + 1] = Math.random() * Math.PI * 2;
      seeds[i * 3 + 2] = (Math.random() - 0.5) * 2.4;
    }
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(dust * 3), 3));
    dg.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));
    this.dust = new THREE.Points(dg, new THREE.ShaderMaterial(additive({
      uniforms: { uTime: u.uTime, uLevel: u.uLevel, uBurst: u.uBurst, uPixel: u.uPixel, uColor: { value: this.colors.hot } },
      vertexShader: DUST_VS, fragmentShader: DUST_FS,
    })));
    this.dust.frustumCulled = false;
    this.scene.add(this.dust);

    let saved = 'crimson';
    try { saved = localStorage.getItem('misora.orbColor') || 'crimson'; } catch (_) {}
    this.setPalette(saved);

    this._bindPointer();
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(canvas.parentElement);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { this._pausedByTab = !!this._raf; this.stop(); }
      else if (this._pausedByTab) { this._pausedByTab = false; this.start(); }
    });
    this.resize();
  }

  setPalette(name) {
    const p = PALETTES[name] || PALETTES.crimson;
    this.palette = PALETTES[name] ? name : 'crimson';
    for (const k of Object.keys(this.colors)) this.colors[k].set(p[k]);
    try { localStorage.setItem('misora.orbColor', this.palette); } catch (_) {}
  }

  _bindPointer() {
    const c = this.canvas;
    c.style.cursor = 'grab';
    c.style.touchAction = 'none';
    const toNdc = e => {
      const r = c.getBoundingClientRect();
      return [((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1)];
    };
    c.addEventListener('pointerenter', () => { this.hovering = true; });
    c.addEventListener('pointerleave', () => { this.hovering = false; this.tiltTarget.set(0, 0); });
    c.addEventListener('pointermove', e => {
      const [x, y] = toNdc(e);
      this.tiltTarget.set(-y * 0.3, x * 0.4);
      if (this.dragging) {
        const dx = e.clientX - this.lastX;
        this.lastX = e.clientX;
        this.spinVel = dx * 0.01;
        this.spin += this.spinVel;
        if (Math.abs(e.clientX - this.downX) > 4) this.moved = true;
      }
    });
    c.addEventListener('pointerdown', e => {
      this.dragging = true; this.moved = false; this.lastX = this.downX = e.clientX;
      try { c.setPointerCapture(e.pointerId); } catch (_) {}
      c.style.cursor = 'grabbing';
    });
    const end = e => {
      if (!this.dragging) return;
      this.dragging = false; c.style.cursor = 'grab';
      if (!this.moved && e.type === 'pointerup') this._shockwave(toNdc(e));
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  _shockwave([x, y]) {
    // Point on the sphere under the click, in the sphere's own space.
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(x, y), this.camera);
    const hit = ray.ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(), 1.05), new THREE.Vector3());
    const dir = hit ? this.group.worldToLocal(hit).normalize() : new THREE.Vector3(0, 0, 1);
    this.u.uRippleDir.value.copy(dir);
    this.u.uRipple.value = 0.0001;
    this.burst = 1;
    this.pulse(0.6);
  }

  resize() {
    const el = this.canvas.parentElement;
    const w = el.clientWidth || 1, h = el.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    const halfFov = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    // Keep the sphere and its filaments inside the stage; smaller in the HUD.
    this.camera.position.z = Math.max(document.body.classList.contains('hud') ? 7.4 : 5.0, 2.15 / (halfFov * Math.min(w / h, 1)));
    this.camera.updateProjectionMatrix();
    this.u.uPixel.value = this.renderer.getPixelRatio() * Math.min(h, 900) / 300;
  }

  setLevel(value) { this.target = Math.max(0, Math.min(1, value)); }
  pulse(amount = 0.35) { this.energy = Math.min(1, this.energy + amount); }
  setThinking(on) { this.thinking = !!on; }

  start() {
    if (this._raf) return;
    this.clock.getDelta();
    const tick = () => { this._raf = requestAnimationFrame(tick); this._frame(this.clock.getDelta()); };
    this._raf = requestAnimationFrame(tick);
  }

  stop() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
  }

  _frame(dt) {
    dt = Math.min(dt, 0.05);
    const calm = this.reducedMotion ? 0.3 : 1;
    // Frame-rate independent easing everywhere, so motion is smooth at any refresh rate.
    const ease = rate => 1 - Math.exp(-dt * rate);
    this.energy *= Math.exp(-dt * 2.4);
    this.burst *= Math.exp(-dt * 2.0);
    this.hover += ((this.hovering ? 1 : 0) - this.hover) * ease(5);
    const goal = Math.max(this.target, this.energy, this.thinking ? 0.25 : 0);
    this.level += (goal - this.level) * ease(goal > this.level ? 10 : 4);

    const speed = (0.6 + this.level * 1.6 + (this.thinking ? 0.9 : 0) + this.hover * 0.2) * calm;
    const u = this.u;
    u.uTime.value += dt * speed;
    u.uLevel.value = this.level;
    u.uHover.value = this.hover;
    u.uBurst.value = this.burst;
    if (u.uRipple.value > 0) {
      u.uRipple.value += dt;
      if (u.uRipple.value > 2.4) u.uRipple.value = 0;
    }

    this.tilt.x += (this.tiltTarget.x - this.tilt.x) * ease(3);
    this.tilt.y += (this.tiltTarget.y - this.tilt.y) * ease(3);
    if (!this.dragging) { this.spinVel *= Math.exp(-dt * 1.6); this.spin += this.spinVel + dt * (0.09 + this.level * 0.12) * calm; }
    this.group.rotation.set(this.tilt.x + Math.sin(this.clock.elapsedTime * 0.21) * 0.08 * calm, this.spin + this.tilt.y, 0);
    this.dust.rotation.y -= dt * 0.03 * speed;

    this.halo.material.uniforms.uStrength.value = 0.6 + this.level * 0.45 + this.hover * 0.12 + this.burst * 0.25;
    this.innerGlow.material.uniforms.uStrength.value = 0.5 + this.level * 0.5 + this.burst * 0.3;
    this.innerGlow.scale.setScalar(1 + this.level * 0.25);
    this.renderer.render(this.scene, this.camera);
  }
}
