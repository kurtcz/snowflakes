// Lens and film: tilted-focal-plane depth of field, a soft bloom of the bright
// ice, vignette, fade, grain and a filmic tone map.

struct Post {
  res: vec2f,
  dof: f32,      // blur radius (fraction of the short side) per unit of distance from focus
  fade: f32,
  tilt: vec2f,   // direction across which focus falls off (screen units)
  focus: f32,    // offset of the sharp band along tilt
  time: f32,
  grain: f32,
  bloom: f32,
  centre: vec2f, // flake centre (screen units, y up)
};

@group(0) @binding(0) var<uniform> P: Post;
@group(0) @binding(1) var scene: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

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

fn hash2(p: vec2f) -> f32 {
  let h = dot(p, vec2f(127.1, 311.7));
  return fract(sin(h) * 43758.5453);
}

fn fetch(px: vec2f) -> vec3f {
  return textureSampleLevel(scene, samp, px / P.res, 0.0).rgb;
}

const GOLDEN = 2.39996323;
const TAPS = 32;

@fragment
fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
  let minRes = min(P.res.x, P.res.y);
  var q = (frag.xy - 0.5 * P.res) / (0.5 * minRes);
  q.y = -q.y;

  // Circle of confusion from distance to the (tilted) plane of focus.
  let coc = min(P.dof * minRes * abs(dot(q - P.centre, P.tilt) - P.focus), 0.012 * minRes);
  var col = fetch(frag.xy);
  if (coc > 0.6) {
    // Golden-angle disc gather; a per-pixel rotation hides the sampling pattern.
    let rot = hash2(frag.xy) * 6.2831853;
    var acc = col;
    var wsum = 1.0;
    for (var i = 1; i < TAPS; i++) {
      let fi = f32(i);
      let a = fi * GOLDEN + rot;
      let r = sqrt(fi / f32(TAPS)) * coc;
      let c = fetch(frag.xy + vec2f(cos(a), sin(a)) * r);
      // Bright taps weigh more: defocused highlights spread into discs.
      let w = 1.0 + 2.0 * max(dot(c, vec3f(0.333)) - 0.6, 0.0);
      acc += c * w;
      wsum += w;
    }
    col = acc / wsum;
  }

  // Bloom: a wide, sparse gather of the parts that exceed the paper white.
  if (P.bloom > 0.0) {
    var glow = vec3f(0.0);
    let rot = hash2(frag.xy + 17.0) * 6.2831853;
    for (var i = 0; i < 16; i++) {
      let fi = f32(i);
      let a = fi * GOLDEN + rot;
      let r = (0.004 + 0.03 * sqrt(fi / 16.0)) * minRes;
      let c = fetch(frag.xy + vec2f(cos(a), sin(a)) * r);
      glow += max(c - vec3f(0.55), vec3f(0.0));
    }
    col += glow / 16.0 * P.bloom;
  }

  // Vignette, fade and film grain.
  col *= 1.0 - 0.35 * smoothstep(0.7, 1.9, length(q));
  col *= P.fade;
  let g = hash2(frag.xy + P.time) - 0.5;
  col += g * P.grain * (0.4 + sqrt(max(dot(col, vec3f(0.333)), 0.0)));

  // Filmic tone map.
  col = col / (1.0 + col * 0.6);
  return vec4f(pow(max(col, vec3f(0.0)), vec3f(1.0 / 1.1)), 1.0);
}
