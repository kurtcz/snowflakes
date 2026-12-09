// Photographic shading of the crystal as a thin plate of ice, back-lit in the
// style of snowflake macro photography (coloured, Rheinberg-like illumination).
// Writes linear HDR; post.wgsl adds depth of field, bloom, grain and tone mapping.

struct View {
  res: vec2f,
  n: f32,
  viewRadius: f32,
  massRef: f32,
  relief: f32,
  hue: f32,
  rot: f32,
  seed: f32,
  film: f32,     // thin-film interference strength
  bokeh: f32,    // out-of-focus highlight strength
  ringW: f32,    // growth ridge height
  rings: vec4f,  // attach steps of growth transitions (0 = unused)
  extra: vec4f,  // x: light (0 photograph, 1 dark field, 2 Rheinberg, 3 frosted glass, 4 glacier), y: rime (0–1), zw: flake centre (screen units, y up)
};

@group(0) @binding(0) var<uniform> V: View;
@group(0) @binding(1) var tex: texture_2d<f32>;
@group(0) @binding(2) var dist: texture_2d<f32>; // dist.wgsl: z = cells to the edge (Glacier light only)

struct VsOut {
  @builtin(position) pos: vec4f,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var o: VsOut;
  o.pos = vec4f(xy, 0.0, 1.0);
  return o;
}

fn texel(c: vec2i) -> vec4f {
  let n = i32(V.n);
  return textureLoad(tex, clamp(c, vec2i(0), vec2i(n - 1)), 0);
}

// Linear interpolation over the triangles of the hex lattice. Unlike bilinear
// filtering of the skewed axial texture, this is isotropic, so all six arms
// render identically.
fn sampleFlake(p: vec2f) -> vec4f {
  let r = p.y / 0.8660254;
  let q = p.x - 0.5 * r;
  let a = vec2f(q, r) + vec2f(floor(V.n * 0.5));
  let b = vec2i(floor(a));
  let f = a - floor(a);
  if (f.x + f.y < 1.0) {
    return texel(b) * (1.0 - f.x - f.y) + texel(b + vec2i(1, 0)) * f.x + texel(b + vec2i(0, 1)) * f.y;
  }
  return texel(b + vec2i(1, 1)) * (f.x + f.y - 1.0) + texel(b + vec2i(0, 1)) * (1.0 - f.x)
    + texel(b + vec2i(1, 0)) * (1.0 - f.y);
}

fn distTexel(c: vec2i) -> f32 {
  let n = i32(V.n);
  return textureLoad(dist, clamp(c, vec2i(0), vec2i(n - 1)), 0).z;
}

// Distance to the crystal's edge, in cells, interpolated as sampleFlake.
fn sampleDist(p: vec2f) -> f32 {
  let r = p.y / 0.8660254;
  let q = p.x - 0.5 * r;
  let a = vec2f(q, r) + vec2f(floor(V.n * 0.5));
  let b = vec2i(floor(a));
  let f = a - floor(a);
  if (f.x + f.y < 1.0) {
    return distTexel(b) * (1.0 - f.x - f.y) + distTexel(b + vec2i(1, 0)) * f.x + distTexel(b + vec2i(0, 1)) * f.y;
  }
  return distTexel(b + vec2i(1, 1)) * (f.x + f.y - 1.0) + distTexel(b + vec2i(0, 1)) * (1.0 - f.x)
    + distTexel(b + vec2i(1, 0)) * (1.0 - f.y);
}

// Growth rings: where the crystal's growth conditions changed, the front left a
// faint ridge in the ice (the attach-step iso-line at that moment).
fn ridges(step: f32) -> f32 {
  var h = 0.0;
  for (var i = 0; i < 4; i++) {
    let R = V.rings[i];
    if (R > 0.0) {
      let w = 20.0 + 0.035 * R;
      let t = (step - R) / w;
      h += exp(-t * t);
    }
  }
  return h;
}

// Rime: frozen cloud droplets stuck to the ice, small grains scattered over it,
// denser as V.extra.y rises. One jittered grain per cell of a grid scaled to the view.
fn rimeAt(p: vec2f) -> f32 {
  if (V.extra.y <= 0.0) {
    return 0.0;
  }
  let g = p / (V.viewRadius * 0.011);
  let c = floor(g);
  let h = fract(sin(dot(c, vec2f(127.1, 311.7)) + V.seed * 0.01) * 43758.5453);
  let j = vec2f(fract(h * 13.1), fract(h * 71.7)) - 0.5;
  let d = length(fract(g) - 0.5 - j * 0.5);
  return step(1.0 - V.extra.y * 0.85, h) * smoothstep(0.42, 0.08, d) * (0.6 + 0.8 * fract(h * 7.3));
}

// Surface height used for lighting: thickness inside the crystal, falling to 0 at the edge.
fn surf(p: vec2f) -> f32 {
  let s = sampleFlake(p);
  let ridge = ridges(s.g) * V.ringW * smoothstep(0.75, 1.0, s.a);
  return (0.35 + s.r / V.massRef + ridge + rimeAt(p) * 0.9) * s.a;
}

fn hueRot(c: vec3f, a: f32) -> vec3f {
  // Rodrigues rotation around the grey axis.
  let k = vec3f(0.57735);
  let ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}

fn hash1(x: f32) -> f32 {
  return fract(sin(x * 12.9898 + V.seed * 0.0137) * 43758.5453);
}

// Defocused specks of light behind the crystal: soft discs with a brighter rim.
fn bokeh(q: vec2f) -> vec3f {
  var c = vec3f(0.0);
  for (var i = 0; i < 12; i++) {
    let fi = f32(i);
    let centre = vec2f(hash1(fi * 3.1) * 3.6 - 1.8, hash1(fi * 5.7 + 1.0) * 2.4 - 1.2);
    let rad = 0.06 + 0.16 * hash1(fi * 7.3 + 2.0);
    let d = length(q - centre) / rad;
    let disc = 1.0 - smoothstep(0.88, 1.0, d);
    let rim = smoothstep(0.6, 0.97, d) * disc;
    let tint = mix(vec3f(0.35, 0.6, 1.0), vec3f(1.0, 0.75, 0.45), hash1(fi * 11.1 + 3.0));
    let lum = 0.02 + 0.05 * hash1(fi * 13.7 + 4.0);
    c += tint * lum * (disc * 0.7 + rim * 0.6);
  }
  return c;
}

fn hash2(c: vec2f) -> f32 {
  return fract(sin(dot(c, vec2f(127.1, 311.7))) * 43758.5453);
}

// Smooth value noise, for the frosted pane.
fn noise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2f(1.0, 0.0)), u.x), mix(hash2(i + vec2f(0.0, 1.0)), hash2(i + vec2f(1.0, 1.0)), u.x), u.y);
}

fn lightMode() -> i32 {
  return i32(V.extra.x + 0.5);
}

// ---- Glacier light: the flake as clear ice in front of a pale sky-blue backlight. ----
// The ice has no colour of its own: it shows the backlight bent by its surface,
// a little deeper and more saturated, and a low light from below catches the
// rounded edges on one side and shades them on the other.

// The backlight as display values (what ends up on screen), lower left to upper right.
fn glacierSkyD(q: vec2f) -> vec3f {
  let t = clamp(0.5 + 0.2 * (q.x + q.y), 0.0, 1.0);
  let lo = hueRot(vec3f(0.25, 0.44, 0.54), V.hue * 0.08);
  let hi = hueRot(vec3f(0.64, 0.83, 0.89), V.hue * 0.08);
  return mix(lo, hi, t);
}

// A display value to the scene value that post.wgsl's tone map turns back into it.
fn toScene(d: vec3f) -> vec3f {
  let t = pow(clamp(d, vec3f(0.0), vec3f(0.97)), vec3f(1.1));
  return t / (1.0 - 0.6 * t);
}

// Bevel width in cells: the same share of the lattice at every detail level.
fn glacierBevel() -> f32 {
  return V.n * 0.009;
}

// Height in units of the bevel: a quarter circle up from the edge, flat beyond the
// bevel, so arms are rounded with a crease down the middle and plates have rounded rims.
// The outline comes from coverage, as in surf(): smooth where the distance field's
// zero line would step along the lattice. The distance rounds the body further in,
// and mass adds the thickness detail the other lights show.
fn glacierSurf(p: vec2f) -> f32 {
  let s = sampleFlake(p);
  let x = clamp((sampleDist(p) + 0.5) / glacierBevel(), 0.0, 1.0);
  let rim = smoothstep(0.05, 0.8, s.a);
  let ridge = ridges(s.g) * V.ringW * smoothstep(0.75, 1.0, s.a);
  let body = sqrt(1.0 - (1.0 - x) * (1.0 - x));
  return (body + 0.5 * min(s.r / V.massRef, 2.0) + 0.3 * ridge + 0.5 * rimeAt(p)) * rim;
}

fn glacierShade(q: vec2f, p: vec2f, px: f32, s: vec4f) -> vec3f {
  let e = max(px, 0.55);
  let h = glacierSurf(p);
  let gp = vec2f(glacierSurf(p + vec2f(e, 0.0)) - glacierSurf(p - vec2f(e, 0.0)),
                 glacierSurf(p + vec2f(0.0, e)) - glacierSurf(p - vec2f(0.0, e))) / (2.0 * e);
  // Back to screen axes, so the light stays put when the flake turns.
  let cr = cos(V.rot);
  let sr = sin(V.rot);
  let g = vec2f(cr * gp.x + sr * gp.y, -sr * gp.x + cr * gp.y) * glacierBevel() * 0.5;
  let nrm = normalize(vec3f(-g, 1.0));

  // Refraction: thicker ice bends the backlight further.
  let thick = clamp(s.r / V.massRef, 0.0, 2.0);
  let refr = glacierSkyD(q - nrm.xy * 0.1 * (0.6 + h + 0.3 * thick));
  let lum = dot(refr, vec3f(0.2, 0.7, 0.1));
  let deep = mix(vec3f(lum), refr, 1.0 + lum) * 0.8;
  var ice = mix(refr, deep, 0.6 + 0.15 * min(thick, 1.0));

  // A low light from below left: slopes facing it shine, slopes facing away darken.
  let eye = vec3f(0.0, 0.0, 1.0);
  let ld = normalize(vec2f(-0.5, -0.87)) * 0.8;
  let lit = pow(max(dot(reflect(-normalize(vec3f(ld, -0.05)), nrm), eye), 0.0), 0.35);
  let shade = pow(max(dot(reflect(-normalize(vec3f(-ld, -0.05)), nrm), eye), 0.0), 0.35);
  ice += vec3f(0.95, 0.98, 1.0) * lit * 0.38 - shade * 0.22;

  // Frost on the very edges, patchy.
  let frost = (1.0 - smoothstep(0.0, 0.3, h)) * (0.3 + 0.4 * noise(p * 0.08));
  ice = mix(ice, vec3f(1.0), frost * 0.12);
  return toScene(max(ice, vec3f(0.0)));
}

// Rheinberg filter: a coloured central stop behind the crystal and a ring of
// the complementary colour around it, which reaches the lens only by scattering.
fn stopColour() -> vec3f {
  return hueRot(vec3f(0.02, 0.08, 0.26), V.hue * 0.5);
}
fn ringColour() -> vec3f {
  return hueRot(vec3f(1.0, 0.58, 0.16), V.hue * 0.5);
}

// Illumination behind the crystal. q is in screen units (-1..1 on the short axis).
fn background(q: vec2f) -> vec3f {
  let mode = lightMode();
  if (mode == 1) {
    // Dark field: the stage is black, only a little stray light.
    return vec3f(0.0015, 0.002, 0.004) + bokeh(q) * V.bokeh * 0.12;
  }
  if (mode == 2) {
    return stopColour() * (0.35 + 0.65 * exp(-dot(q, q) * 0.4)) + bokeh(q) * V.bokeh * 0.25;
  }
  if (mode == 4) {
    return toScene(glacierSkyD(q));
  }
  if (mode == 3) {
    // Frosted glass: a bright, diffuse pane with a fine frost on it.
    let frost = 0.6 * noise(q * 9.0) + 0.3 * noise(q * 23.0 + 5.0) + 0.1 * noise(q * 61.0 + 9.0);
    let glow = exp(-dot(q - vec2f(-0.3, 0.35), q - vec2f(-0.3, 0.35)) * 0.45);
    return vec3f(0.78, 0.82, 0.87) * (0.75 + 0.45 * glow) * (0.9 + 0.2 * frost);
  }
  let core = exp(-dot(q - vec2f(-0.18, 0.22), q - vec2f(-0.18, 0.22)) * 1.1);
  let warm = exp(-dot(q - vec2f(0.95, -0.85), q - vec2f(0.95, -0.85)) * 1.6);
  let cool = exp(-dot(q - vec2f(-1.0, -0.7), q - vec2f(-1.0, -0.7)) * 2.0);
  var c = vec3f(0.004, 0.010, 0.025);
  c += vec3f(0.06, 0.20, 0.42) * core;
  c += vec3f(0.55, 0.26, 0.08) * warm * 0.55;
  c += vec3f(0.05, 0.32, 0.30) * cool * 0.45;
  c += bokeh(q) * V.bokeh;
  return max(hueRot(c, V.hue), vec3f(0.0));
}

@fragment
fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
  let minRes = min(V.res.x, V.res.y);
  var q = (frag.xy - 0.5 * V.res) / (0.5 * minRes);
  q.y = -q.y;
  q -= V.extra.zw; // the flake, and the light behind it, sit where the layout puts them

  let cr = cos(V.rot);
  let sr = sin(V.rot);
  let qr = vec2f(cr * q.x - sr * q.y, sr * q.x + cr * q.y);
  let p = qr * V.viewRadius;
  let px = V.viewRadius / (0.5 * minRes);

  let s = sampleFlake(p);
  let cov = smoothstep(0.08, 0.6, s.a);

  let bg = background(q);
  var col = bg;

  if (cov > 0.0 && lightMode() == 4) {
    col = mix(bg, glacierShade(q, p, px, s), cov);
    // A hairline of light along the outline, about a pixel wide at any zoom
    // (coverage changes by about a half per cell across the edge).
    let lineW = clamp(px * 0.6, 0.02, 0.2);
    let line = 1.0 - smoothstep(0.0, lineW, abs(s.a - 0.32));
    col = mix(col, toScene(vec3f(0.88, 0.95, 1.0)), line * 0.45);
  } else if (cov > 0.0) {
    // Height-field normal.
    let e = max(px, 0.55);
    let hx = surf(p + vec2f(e, 0.0)) - surf(p - vec2f(e, 0.0));
    let hy = surf(p + vec2f(0.0, e)) - surf(p - vec2f(0.0, e));
    let grad = vec2f(hx, hy) / (2.0 * e);
    let nrm = normalize(vec3f(-grad * V.relief, 1.0));

    let thick = clamp(s.r / V.massRef, 0.0, 2.0);
    let slope = length(grad * V.relief);

    // Refraction: the ice acts as a weak lens over the coloured backlight.
    let refr = background(q + nrm.xy * 0.18);

    // Embossed relief from a key light at the upper left (side light in a microscope).
    let lightDir = normalize(vec2f(-0.6, 0.8));
    let emboss = dot(-grad * V.relief, lightDir);

    // Step edges and ridges scatter light towards the camera.
    let edge = smoothstep(0.04, 0.9, slope);

    // The outer boundary of the plate: bright rim with a darker inner band.
    let rim = 4.0 * s.a * (1.0 - s.a);

    // Specular glint and Fresnel.
    let L = normalize(vec3f(-0.45, 0.55, 0.7));
    let Hv = normalize(L + vec3f(0.0, 0.0, 1.0));
    let spec = pow(max(dot(nrm, Hv), 0.0), 80.0);
    let fres = pow(1.0 - nrm.z, 2.5);

    // Thin-film interference: thickness-dependent pastel tints, as in real plates.
    let filmPhase = thick * 1.7 + slope * 0.35;
    let filmCol = 0.5 + 0.5 * cos(6.2831853 * (filmPhase + vec3f(0.0, 0.33, 0.67)));

    let iceTint = hueRot(vec3f(0.55, 0.72, 0.92), V.hue * 0.35);
    let mode = lightMode();
    var ice: vec3f;
    if (mode == 1) {
      // Dark field: only what scatters shows, so edges, ridges and steps glow on black.
      let scatter = edge * 1.1 + rim * 0.8 + abs(emboss) * 0.35 + fres * 0.7;
      ice = bg + vec3f(0.80, 0.88, 1.0) * (0.012 + 0.03 * thick + scatter * 0.75) + vec3f(1.0) * spec * 0.5;
      ice += (filmCol - 0.5) * V.film * 2.0 * scatter;
    } else if (mode == 2) {
      // Rheinberg: flat ice passes the stop's colour, slopes scatter the ring's.
      let scatter = edge + rim * 0.8 + abs(emboss) * 0.4 + fres * 0.6;
      ice = refr * (1.0 + 0.3 * thick) + ringColour() * scatter * 0.7 + vec3f(1.0) * spec * 0.4;
    } else if (mode == 3) {
      // Frosted glass, bright field: the ice bends light away at its slopes and
      // edges, which show as soft grey-blue lines on the bright pane.
      let shade = clamp(1.0 - 0.55 * edge - 0.35 * rim - 0.25 * max(-emboss, 0.0), 0.0, 1.0);
      ice = refr * (0.97 - 0.05 * thick) * mix(vec3f(0.42, 0.52, 0.66), vec3f(1.0), shade);
      ice += vec3f(1.0) * spec * 0.45 + vec3f(0.9, 0.95, 1.0) * max(emboss, 0.0) * 0.15;
      ice += (filmCol - 0.5) * V.film * (0.5 + edge);
    } else {
      ice = refr * (1.05 + 0.25 * thick);
      ice += iceTint * (0.05 + 0.14 * thick);           // light scattered inside the plate
      ice += iceTint * emboss * 0.22;                   // relief
      ice += vec3f(0.80, 0.90, 1.0) * edge * 0.30;
      ice += vec3f(0.85, 0.93, 1.0) * rim * 0.35;
      ice += vec3f(1.0) * spec * 0.7 + iceTint * fres * 0.5;
      ice += (filmCol - 0.5) * V.film * (0.25 + 0.5 * thick + edge);
    }
    // Rime makes the ice milky: the grains scatter light whatever the lighting.
    let milk = V.extra.y * (0.25 + 0.75 * rimeAt(p));
    let grains = select(vec3f(0.85, 0.9, 0.95), vec3f(0.55, 0.6, 0.68), mode == 3);
    ice = mix(ice, grains * (0.5 + 0.5 * thick), clamp(milk * 0.6, 0.0, 0.7));
    col = mix(bg, max(ice, vec3f(0.0)), cov);
  }

  return vec4f(col, 1.0);
}
