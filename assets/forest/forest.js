// The landing page's forest: one aerial shot rebuilt in the browser for any day
// of the year, with time running fast so the seasons roll past.
//
// Weights (built by tools/build_forest.swift, about 1.8 MB):
//   colour.jpg       six keyframes' low-res colour, side by side (200x150 each)
//   detail-*.jpg     high-res luminance detail; the green seasons share one map
// A pixel of a keyframe is  colour(upsampled) * 2^(detail / logScale).
// Each pixel turns at its own time (noise at crown scale), so trees change one
// by one rather than the whole picture cross-fading.
(function () {
  'use strict';

  const BASE = 'assets/forest/';
  // A page can fix the day and speed on the script tag, e.g. a header frozen in autumn:
  //   <script src="assets/forest/forest.js" data-date="2026-10-15" data-speed="0"></script>
  // In the URL, ?date=2026-07-15 and ?speed=0 (days per second) override both.
  const tag = (document.currentScript && document.currentScript.dataset) || {};
  const params = new URLSearchParams(location.search);
  const speedParam = parseFloat(params.get('speed') ?? tag.speed);
  const DAYS_PER_SECOND = Number.isFinite(speedParam) ? speedParam : 6;   // a year in about a minute
  const MAX_PIXELS = 2.6e6;           // cap on the forest canvas' backing store
  // data-mode="quadrants": every corner of the screen in its own season, a quarter or half a year
  // apart, so neighbouring corners always differ. At the start the north-east is in winter, the
  // north-west in summer, the south-east in spring and the south-west in autumn; all move on together.
  const QUAD = tag.mode === 'quadrants';
  const QUAD_OFF = [0, 182, 273, 91];   // days added for NE, NW, SW, SE
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Days of the year (0 = 1 Jan) on which each keyframe is fully reached and
  // left again; between holds the forest moves on to the next keyframe.
  const HOLDS = [
    ['winter',     343,  55],   // 10 Dec – 25 Feb
    ['blossom',     94, 114],   //  5 Apr – 25 Apr
    ['fresh',      134, 155],   // 15 May –  5 Jun
    ['summer',     175, 242],   // 25 Jun – 31 Aug
    ['autumn',     277, 297],   //  5 Oct – 25 Oct
    ['lateautumn', 313, 325],   // 10 Nov – 22 Nov
  ];
  const ORIGIN = HOLDS[0][1];                       // shift so the year starts with winter
  const shift = d => ((d - ORIGIN) % 365 + 365) % 365;
  const holdS = HOLDS.map(h => shift(h[1]));
  const holdE = HOLDS.map(h => shift(h[2]) || 365);
  const nextS = holdS.map((_, i) => (i < holdS.length - 1 ? holdS[i + 1] : 365));

  // Keyframe weights for a (shifted) day: [a, b, t] means mix(a, b, t).
  function blendAt(d) {
    for (let i = 0; i < holdS.length; i++) {
      if (d >= holdS[i] && d < holdE[i]) return [i, i, 0];
      if (d >= holdE[i] && d < nextS[i]) {
        const t = (d - holdE[i]) / (nextS[i] - holdE[i]);
        return [i, (i + 1) % holdS.length, t * t * (3 - 2 * t)];
      }
    }
    return [0, 0, 0];
  }

  // ---- simulated clock -----------------------------------------------------

  const dateText = params.get('date') || tag.date;
  const dateParam = dateText && new Date(dateText + 'T12:00:00');
  const start = dateParam && !isNaN(dateParam) ? dateParam.getTime() : Date.now();
  let simDays = 0;                                   // days since page load
  const dateEl = document.querySelector('.clock .date');
  const seasonEl = document.querySelector('.clock .season');
  const fmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

  function simDate() { return new Date(start + simDays * 864e5); }
  function dayOfYear(date) {
    const y = date.getFullYear();
    const len = (new Date(y + 1, 0, 1) - new Date(y, 0, 1)) / 864e5;
    return (date - new Date(y, 0, 1)) / 864e5 * (365 / len);
  }
  function seasonName(date) {                       // meteorological, northern hemisphere
    return ['winter', 'spring', 'summer', 'autumn'][Math.floor(((date.getMonth() + 1) % 12) / 3)];
  }
  let lastLabel = '', lastSeason = '';
  function updateClock(date) {
    const label = fmt.format(date);
    if (label !== lastLabel) {
      lastLabel = label;
      if (dateEl) dateEl.textContent = label;          // pages without a clock just skip it
      const season = seasonName(date);
      if (season !== lastSeason) {
        if (seasonEl) seasonEl.textContent = season;
        // other scripts on the page (the quotes) follow the seasons too
        document.dispatchEvent(new CustomEvent('forest:season', { detail: { season, first: !lastSeason } }));
        lastSeason = season;
      }
    }
  }

  // ---- forest (WebGL) ------------------------------------------------------

  const canvas = document.getElementById('forest');
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false }) ||
             canvas.getContext('webgl', { antialias: false, alpha: false });
  const isGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;

  const VERT = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() { vUv = aPos * .5 + .5; gl_Position = vec4(aPos, 0., 1.); }`;

  const FRAG = `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D uColour, uD0, uD1, uD2;
    uniform vec2 uScale, uOffset, uColourTexel;
    uniform float uDay, uDetail, uLogScale, uAspect;
    uniform float uHoldS[6], uHoldE[6], uNextS[6];
    uniform float uQuad, uSeam;     // quadrant mode: each corner of the screen in its own season
    uniform vec4 uQuadOff;          // day offsets of the corners: north-east, north-west, south-west, south-east

    float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
    float noise(vec2 p) {
      vec2 i = floor(p), f = fract(p), u = f * f * (3. - 2. * f);
      return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
    }
    float fbm(vec2 p) { float s = 0., a = .5; for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 17.1; a *= .5; } return s; }

    vec3 colourAt(float k, vec2 uv) {
      vec2 c = clamp(uv, uColourTexel * .5, 1. - uColourTexel * .5);   // keep inside the tile
      return texture2D(uColour, vec2((k + c.x) / 6., c.y)).rgb;
    }
    float pick(float k, float d0, float d1, float d2) { return k < .5 ? d0 : (k > 4.5 ? d2 : d1); }

    // The forest at this spot on a given (shifted) day: the two keyframes around it, mixed.
    vec3 forestOn(float day, vec2 uv, float d0, float d1, float d2) {
      float d = mod(day, 365.);
      float ka = 0., kb = 0., t = 0.;
      for (int i = 0; i < 6; i++) {
        if (d >= uHoldS[i] && d < uHoldE[i]) { ka = float(i); kb = ka; t = 0.; }
        else if (d >= uHoldE[i] && d < uNextS[i]) {
          ka = float(i); kb = mod(ka + 1., 6.);
          t = smoothstep(0., 1., (d - uHoldE[i]) / (uNextS[i] - uHoldE[i]));
        }
      }
      float ra = exp2((pick(ka, d0, d1, d2) * 255. - 128.) / uLogScale * uDetail);
      float rb = exp2((pick(kb, d0, d1, d2) * 255. - 128.) / uLogScale * uDetail);
      return mix(colourAt(ka, uv) * ra, colourAt(kb, uv) * rb, t);
    }

    void main() {
      vec2 uv = uOffset + vec2(vUv.x, 1. - vUv.y) * uScale;

      // when this spot turns: broad patches, crown-sized jitter, and a slight sweep across
      float off = (fbm(uv * vec2(3., 2.25)) - .5) * 34. + (noise(uv * vec2(28., 21.)) - .5) * 14. + (uv.x - .5) * 8.;
      float d0 = texture2D(uD0, uv).r, d1 = texture2D(uD1, uv).r, d2 = texture2D(uD2, uv).r;

      vec3 col;
      if (uQuad < .5) {
        col = forestOn(uDay + off, uv, d0, d1, d2);
      } else {
        // Each corner of the screen has its own season; they melt into each other across a wide
        // seam that wanders with the forest, so the borders follow tree crowns, not straight lines.
        float wx = smoothstep(.5 - uSeam, .5 + uSeam, vUv.x + (fbm(uv * vec2(2.2, 1.7) + 3.1) - .5) * .35);
        float wy = smoothstep(.5 - uSeam, .5 + uSeam, vUv.y + (fbm(uv * vec2(1.9, 2.4) + 7.7) - .5) * .35);
        vec4 w = vec4(wx * wy, (1. - wx) * wy, (1. - wx) * (1. - wy), wx * (1. - wy));   // NE, NW, SW, SE
        col = vec3(0.);
        float sum = 0.;
        if (w.x > .003) { col += w.x * forestOn(uDay + uQuadOff.x + off, uv, d0, d1, d2); sum += w.x; }
        if (w.y > .003) { col += w.y * forestOn(uDay + uQuadOff.y + off, uv, d0, d1, d2); sum += w.y; }
        if (w.z > .003) { col += w.z * forestOn(uDay + uQuadOff.z + off, uv, d0, d1, d2); sum += w.z; }
        if (w.w > .003) { col += w.w * forestOn(uDay + uQuadOff.w + off, uv, d0, d1, d2); sum += w.w; }
        col /= max(sum, 1e-3);
      }

      // vignette, and a soft darkening behind the title so the text stays legible
      vec2 q = vUv - .5; q.x *= uAspect;
      col *= 1. - smoothstep(.4, 1.15, length(q)) * .5;
      col *= 1. - .3 * exp(-dot(q, q) * 7.);
      gl_FragColor = vec4(min(col, 1.), 1.);
    }`;

  let prog = null, uni = {}, manifest = null, detailAmt = 0, detailsLoaded = 0;

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }

  function makeTexture(unit, format, pixel) {
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, format, 1, 1, 0, format, gl.UNSIGNED_BYTE, pixel);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }

  function loadInto(tex, unit, format, url, mipmaps) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, format, format, gl.UNSIGNED_BYTE, img);
        if (mipmaps && isGL2) {                      // avoids shimmer when the screen is smaller than the map
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        }
        resolve();
      };
      img.onerror = reject;
      img.src = url;
    });
  }

  function initGL() {
    if (!gl) return false;
    try {
      prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    } catch (e) {
      console.warn('forest: shader failed', e);
      return false;
    }
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    ['uColour', 'uD0', 'uD1', 'uD2', 'uScale', 'uOffset', 'uColourTexel', 'uDay', 'uDetail',
     'uLogScale', 'uAspect', 'uHoldS', 'uHoldE', 'uNextS', 'uQuad', 'uSeam', 'uQuadOff']
      .forEach(n => { uni[n] = gl.getUniformLocation(prog, n); });
    gl.uniform1f(uni.uQuad, QUAD ? 1 : 0);
    gl.uniform1f(uni.uSeam, 0.17);
    gl.uniform4f(uni.uQuadOff, QUAD_OFF[0], QUAD_OFF[1], QUAD_OFF[2], QUAD_OFF[3]);
    gl.uniform1fv(uni.uHoldS, holdS);
    gl.uniform1fv(uni.uHoldE, holdE);
    gl.uniform1fv(uni.uNextS, nextS);
    gl.uniform1i(uni.uColour, 0);
    gl.uniform1i(uni.uD0, 1); gl.uniform1i(uni.uD1, 2); gl.uniform1i(uni.uD2, 3);

    // the maps are data, not photos: no colour management on upload
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const colourTex = makeTexture(0, gl.RGB, new Uint8Array([27, 42, 34]));
    const detailTex = [1, 2, 3].map(u => makeTexture(u, gl.LUMINANCE, new Uint8Array([128])));

    // colour first: the page shows a soft forest within ~150 KB, then sharpens
    fetch(BASE + 'forest.json').then(r => r.json()).then(m => {
      manifest = m;
      gl.useProgram(prog);
      gl.uniform1f(uni.uLogScale, m.logScale);
      gl.uniform2f(uni.uColourTexel, 1 / m.colourSize[0], 1 / m.colourSize[1]);
      return loadInto(colourTex, 0, gl.RGB, BASE + 'colour.jpg', false).then(() => {
        m.details.forEach((file, i) =>
          loadInto(detailTex[i], i + 1, gl.LUMINANCE, BASE + file, true).then(() => { detailsLoaded++; }));
      });
    }).catch(e => console.warn('forest: could not load weights', e));
    return true;
  }

  const hasGL = initGL();

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // the canvas' own box: the whole window on the landing page, a header elsewhere
    let w = Math.max(1, canvas.clientWidth) * dpr, h = Math.max(1, canvas.clientHeight) * dpr;
    const s = Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)));
    canvas.width = Math.round(w * s);
    canvas.height = Math.round(h * s);
    if (hasGL) gl.viewport(0, 0, canvas.width, canvas.height);
    resizeParticles();
  }

  // Cover-fit the 4:3 forest, slightly zoomed, drifting slowly like a hovering drone.
  function drawForest(time, day) {
    if (!hasGL || !manifest) return;
    const A = canvas.width / canvas.height, IA = manifest.detailSize[0] / manifest.detailSize[1];
    const zoom = 1.14 + 0.025 * Math.sin(time * 0.031);
    let sx = A > IA ? 1 : A / IA, sy = A > IA ? IA / A : 1;
    sx /= zoom; sy /= zoom;
    const px = 0.5 + 0.42 * Math.sin(time * 0.047), py = 0.5 + 0.42 * Math.sin(time * 0.037 + 1.3);
    gl.useProgram(prog);
    gl.uniform2f(uni.uScale, sx, sy);
    gl.uniform2f(uni.uOffset, (1 - sx) * px, (1 - sy) * py);
    gl.uniform1f(uni.uAspect, A);
    gl.uniform1f(uni.uDay, shift(day));
    gl.uniform1f(uni.uDetail, detailAmt);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  // ---- particles (2D canvas) -----------------------------------------------

  const pc = document.getElementById('particles');
  const ctx = pc.getContext('2d');
  let PW = 0, PH = 0, unit = 1;
  const particles = [];
  const MAX_PARTICLES = 420;

  function resizeParticles() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    PW = Math.max(1, pc.clientWidth); PH = Math.max(1, pc.clientHeight);
    pc.width = Math.round(PW * dpr); pc.height = Math.round(PH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // particle size follows the window, so leaves in a header are as big as on the landing page
    unit = Math.max(0.7, Math.min(1.4, Math.sqrt(innerWidth * innerHeight) / 1000));
  }

  function sprite(size, draw) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    draw(c.getContext('2d'), size);
    return c;
  }
  const glow = (rgb) => sprite(64, (g, s) => {
    const r = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    r.addColorStop(0, `rgba(${rgb},1)`); r.addColorStop(.35, `rgba(${rgb},.55)`); r.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = r; g.fillRect(0, 0, s, s);
  });
  const SNOW = glow('255,255,255');
  const MOTE = glow('255,228,160');
  const PETALS = ['#f9d3e0', '#f4b6cc', '#fbe4ec', '#eea6c1'].map(col => sprite(32, (g, s) => {
    g.translate(s / 2, s / 2);
    g.fillStyle = col;
    g.beginPath();
    g.moveTo(0, -s * .42);
    g.bezierCurveTo(s * .34, -s * .3, s * .3, s * .3, 0, s * .42);
    g.bezierCurveTo(-s * .3, s * .3, -s * .34, -s * .3, 0, -s * .42);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,.35)';
    g.beginPath(); g.ellipse(-s * .06, -s * .08, s * .07, s * .2, 0, 0, Math.PI * 2); g.fill();
  }));
  const LEAVES = ['#d9661f', '#e8a032', '#b8401c', '#c98a2b', '#8f4a1d'].map(col => sprite(48, (g, s) => {
    g.translate(s / 2, s / 2);
    g.fillStyle = col;
    g.beginPath();
    g.moveTo(0, -s * .44);
    g.quadraticCurveTo(s * .38, -s * .1, 0, s * .36);
    g.quadraticCurveTo(-s * .38, -s * .1, 0, -s * .44);
    g.fill();
    g.strokeStyle = 'rgba(60,25,10,.45)';
    g.lineWidth = s * .03;
    g.beginPath(); g.moveTo(0, -s * .36); g.lineTo(0, s * .46); g.stroke();
  }));

  const rand = (a, b) => a + Math.random() * (b - a);
  const pickOne = arr => arr[(Math.random() * arr.length) | 0];

  // region (quadrant mode): [x, y, w, h] to appear in, drift a little and fade out again
  function spawn(type, region) {
    if (particles.length >= MAX_PARTICLES) return;
    const p = { type, x: rand(-0.1, 1.1) * PW, y: -20, rot: rand(0, 6.28), phase: rand(0, 6.28), age: 0 };
    if (type === 'snow') {
      p.z = rand(0.35, 1);                                  // depth: near flakes are big and fast
      p.size = (2 + 5 * p.z * p.z) * unit; p.vy = (40 + 80 * p.z) * unit; p.alpha = .45 + .5 * p.z;
    } else if (type === 'petal') {
      p.img = pickOne(PETALS); p.size = rand(9, 16) * unit; p.vy = rand(38, 62) * unit;
      p.vr = rand(-1.5, 1.5); p.flip = rand(1.5, 3.5); p.alpha = rand(.75, 1);
    } else if (type === 'leaf') {
      p.img = pickOne(LEAVES); p.size = rand(16, 28) * unit; p.vy = rand(55, 95) * unit;
      p.vr = rand(-2.5, 2.5); p.flip = rand(1.5, 4); p.alpha = rand(.8, 1);
    } else if (type === 'mote') {                           // summer pollen, floating anywhere
      p.x = rand(0, PW); p.y = rand(0, PH); p.size = rand(3, 7) * unit;
      p.vy = rand(-8, 4) * unit; p.life = rand(5, 10); p.alpha = rand(.4, .9);
    }
    if (region) {
      p.x = region[0] + rand(0, region[2]); p.y = region[1] + rand(0, region[3]);
      if (!p.life) { p.life = rand(4, 7.5); p.fade = true; }
    }
    particles.push(p);
  }

  const RATES = { snow: 26, petal: 14, leaf: 11, mote: 14 };     // per second per 1000 px of width
  const owed = { snow: 0, petal: 0, leaf: 0, mote: 0 };

  // Particle strengths from the keyframe mix: [winter, blossom, fresh, summer, autumn, late autumn].
  function strengths(day) {
    const [a, b, t] = blendAt(shift(day));
    const w = [0, 0, 0, 0, 0, 0];
    w[a] += 1 - t; w[b] += t;
    return {
      snow: w[0] + 0.25 * w[5],
      petal: w[1] + 0.25 * w[2],
      leaf: w[4] + 0.6 * w[5],
      mote: w[3] + 0.5 * w[2],
      flare: w[3] + 0.35 * w[2],
    };
  }

  // Quadrant mode: one set of strengths per corner (NE, NW, SW, SE); the flare follows the
  // north-east, where the sun stands.
  function quadStrengths(day) {
    const quads = QUAD_OFF.map(o => strengths(day + o));
    return { quads, flare: quads[0].flare };
  }
  const QUAD_RATE = 0.6;                 // per corner: a quarter of the area, but particles live shorter
  const owedQ = {};

  function stepParticles(dt, time, s) {
    if (QUAD) {
      const hw = PW / 2, hh = PH / 2;
      const regions = [[hw, 0, hw, hh], [0, 0, hw, hh], [0, hh, hw, hh], [hw, hh, hw, hh]];
      s.quads.forEach((sq, qi) => {
        for (const k in RATES) {
          const key = k + qi;
          owedQ[key] = (owedQ[key] || 0) + RATES[k] * sq[k] * (k === 'mote' ? unit : PW / 1000) * QUAD_RATE * dt;
          while (owedQ[key] >= 1) { owedQ[key] -= 1; spawn(k, regions[qi]); }
        }
      });
    } else {
      for (const k in RATES) {
        owed[k] += RATES[k] * s[k] * (k === "mote" ? unit : PW / 1000) * dt;
        while (owed[k] >= 1) { owed[k] -= 1; spawn(k); }
      }
    }
    const wind = (14 + 18 * Math.sin(time * 0.21)) * unit;
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.age += dt;
      if (p.type === 'mote') {
        p.x += (wind * .3 + 6 * Math.sin(time * .7 + p.phase)) * dt;
        p.y += p.vy * dt;
      } else {
        const sway = p.type === 'snow' ? 10 : 26;
        p.x += (wind * (p.z || 1) + sway * Math.sin(time * 1.3 + p.phase) * unit) * dt;
        p.y += p.vy * dt;
        if (p.vr) p.rot += p.vr * dt;
      }
      const dead = p.life ? p.age > p.life : p.y > PH + 30;
      if (dead || p.x < -60 || p.x > PW + 60) particles.splice(i, 1);
    }
  }

  function drawFlare(time, k) {
    if (k < 0.02) return;
    // sun just beyond the top-right corner; ghosts on the line through the centre
    const sx = PW * (0.86 + 0.03 * Math.sin(time * 0.05)), sy = -PH * 0.08;
    const cx = PW / 2, cy = PH / 2, dx = cx - sx, dy = cy - sy;
    ctx.globalCompositeOperation = 'lighter';
    const R = Math.max(PW, PH);
    let g = ctx.createRadialGradient(sx, sy, 0, sx, sy, R * 0.6);
    g.addColorStop(0, `rgba(255,238,200,${0.85 * k})`);
    g.addColorStop(0.25, `rgba(255,205,130,${0.3 * k})`);
    g.addColorStop(1, 'rgba(255,190,110,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, PW, PH);
    const ghosts = [[0.45, 0.05, '255,210,140'], [0.75, 0.025, '150,220,255'], [1.15, 0.07, '200,170,255'],
                    [1.45, 0.035, '255,190,120'], [1.8, 0.11, '140,255,210']];
    for (const [t, r, rgb] of ghosts) {
      const x = sx + dx * t, y = sy + dy * t, rad = r * R;
      g = ctx.createRadialGradient(x, y, rad * 0.2, x, y, rad);
      g.addColorStop(0, `rgba(${rgb},${0.2 * k})`);
      g.addColorStop(0.8, `rgba(${rgb},${0.12 * k})`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawParticles(time, s) {
    ctx.clearRect(0, 0, PW, PH);
    drawFlare(time, s.flare);
    for (const p of particles) {
      if (p.type === 'snow' || p.type === 'mote') {
        let a = p.alpha;
        if (p.type === 'mote') a *= Math.min(1, p.age, p.life - p.age) * (.6 + .4 * Math.sin(time * 3 + p.phase));
        if (p.fade) a *= Math.min(1, p.age / .8, (p.life - p.age) / .8);
        ctx.globalAlpha = Math.max(0, a);
        ctx.drawImage(p.type === 'snow' ? SNOW : MOTE, p.x - p.size, p.y - p.size, p.size * 2, p.size * 2);
      } else {
        // tumbling: rotate, and squash one axis to fake the flip in 3D
        const c = Math.cos(p.rot), sn = Math.sin(p.rot), f = Math.cos(time * p.flip + p.phase);
        ctx.globalAlpha = Math.max(0, p.alpha * (.55 + .45 * Math.abs(f)) *
                                      (p.fade ? Math.min(1, p.age / .8, (p.life - p.age) / .8) : 1));
        ctx.setTransform(c * f * dprP(), sn * f * dprP(), -sn * dprP(), c * dprP(), p.x * dprP(), p.y * dprP());
        ctx.drawImage(p.img, -p.size / 2, -p.size / 2, p.size, p.size);
        ctx.setTransform(dprP(), 0, 0, dprP(), 0, 0);
      }
    }
    ctx.globalAlpha = 1;
  }
  function dprP() { return pc.width / PW; }

  // ---- main loop -----------------------------------------------------------

  // a header that has scrolled out of view costs nothing
  let onScreen = true;
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(entries => { onScreen = entries[entries.length - 1].isIntersecting; }).observe(canvas);
  }

  let time = 0, last = performance.now();
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);     // a hidden tab simply pauses time
    last = now;
    if (!onScreen && manifest) { requestAnimationFrame(frame); return; }
    time += dt;
    if (detailsLoaded === 3 && detailAmt < 1) detailAmt = Math.min(1, detailAmt + dt * 1.5);
    if (!reduceMotion) simDays += dt * DAYS_PER_SECOND;

    const date = simDate(), day = dayOfYear(date), s = QUAD ? quadStrengths(day) : strengths(day);
    updateClock(date);
    drawForest(reduceMotion ? 0 : time, day);
    if (!reduceMotion) {
      stepParticles(dt, time, s);
      drawParticles(time, s);
    }
    // with reduced motion: draw until the detail maps are in, then stop
    if (!reduceMotion || detailAmt < 1 || !manifest) requestAnimationFrame(frame);
  }

  function onResize() {
    resize();
    if (reduceMotion) { const d = simDate(); drawForest(0, dayOfYear(d)); }
  }
  if ('ResizeObserver' in window) new ResizeObserver(onResize).observe(canvas);   // the box, not just the window
  else addEventListener('resize', onResize);
  resize();
  if (!reduceMotion) {                               // start with the air already full, not a front at the top
    const d = dayOfYear(simDate()), s = QUAD ? quadStrengths(d) : strengths(d);
    for (let t = 0; t < 12; t += 0.1) stepParticles(0.1, t, s);
  }
  requestAnimationFrame(frame);
})();
