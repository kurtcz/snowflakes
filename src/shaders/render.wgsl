// Photographic rendering of the crystal as a thin plate of ice, back-lit in the
// style of snowflake macro photography (coloured, Rheinberg-like illumination).

struct View {
  res: vec2f,
  n: f32,
  viewRadius: f32,
  massRef: f32,
  relief: f32,
  hue: f32,
  fade: f32,
  rot: f32,
  time: f32,
  _p0: f32,
  _p1: f32,
};

@group(0) @binding(0) var<uniform> V: View;
@group(0) @binding(1) var tex: texture_2d<f32>;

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

// Surface height used for lighting: thickness inside the crystal, falling to 0 at the edge.
fn surf(p: vec2f) -> f32 {
  let s = sampleFlake(p);
  return (0.35 + s.r / V.massRef) * s.a;
}

fn hueRot(c: vec3f, a: f32) -> vec3f {
  // Rodrigues rotation around the grey axis.
  let k = vec3f(0.57735);
  let ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}

// Illumination behind the crystal. q is in screen units (-1..1 on the short axis).
fn background(q: vec2f) -> vec3f {
  let core = exp(-dot(q - vec2f(-0.18, 0.22), q - vec2f(-0.18, 0.22)) * 1.1);
  let warm = exp(-dot(q - vec2f(0.95, -0.85), q - vec2f(0.95, -0.85)) * 1.6);
  let cool = exp(-dot(q - vec2f(-1.0, -0.7), q - vec2f(-1.0, -0.7)) * 2.0);
  var c = vec3f(0.004, 0.010, 0.025);
  c += vec3f(0.06, 0.20, 0.42) * core;
  c += vec3f(0.55, 0.26, 0.08) * warm * 0.55;
  c += vec3f(0.05, 0.32, 0.30) * cool * 0.45;
  return max(hueRot(c, V.hue), vec3f(0.0));
}

fn hash2(p: vec2f) -> f32 {
  let h = dot(p, vec2f(127.1, 311.7));
  return fract(sin(h) * 43758.5453);
}

@fragment
fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
  let minRes = min(V.res.x, V.res.y);
  var q = (frag.xy - 0.5 * V.res) / (0.5 * minRes);
  q.y = -q.y;

  let cr = cos(V.rot);
  let sr = sin(V.rot);
  let qr = vec2f(cr * q.x - sr * q.y, sr * q.x + cr * q.y);
  let p = qr * V.viewRadius;
  let px = V.viewRadius / (0.5 * minRes);

  let s = sampleFlake(p);
  let cov = smoothstep(0.08, 0.6, s.a);

  // Height-field normal.
  let e = max(px, 0.55);
  let hx = surf(p + vec2f(e, 0.0)) - surf(p - vec2f(e, 0.0));
  let hy = surf(p + vec2f(0.0, e)) - surf(p - vec2f(0.0, e));
  let grad = vec2f(hx, hy) / (2.0 * e);
  let nrm = normalize(vec3f(-grad * V.relief, 1.0));

  let bg = background(q);
  var col = bg;

  if (cov > 0.0) {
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

    let iceTint = hueRot(vec3f(0.55, 0.72, 0.92), V.hue * 0.35);
    var ice = refr * (1.05 + 0.25 * thick);
    ice += iceTint * (0.05 + 0.14 * thick);           // light scattered inside the plate
    ice += iceTint * emboss * 0.22;                   // relief
    ice += vec3f(0.80, 0.90, 1.0) * edge * 0.30;
    ice += vec3f(0.85, 0.93, 1.0) * rim * 0.35;
    ice += vec3f(1.0) * spec * 0.7 + iceTint * fres * 0.5;
    col = mix(bg, max(ice, vec3f(0.0)), cov);
  }

  // Vignette, fade and film grain.
  col *= 1.0 - 0.35 * smoothstep(0.7, 1.9, length(q));
  col *= V.fade;
  col += (hash2(frag.xy + V.time) - 0.5) * 0.012;

  // Filmic tone map.
  col = col / (1.0 + col * 0.6);
  return vec4f(pow(max(col, vec3f(0.0)), vec3f(1.0 / 1.1)), 1.0);
}
