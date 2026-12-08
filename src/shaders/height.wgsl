// Converts the simulation state into a texture for rendering.
//   r = crystal mass (thickness proxy), lightly smoothed over the hex neighbourhood
//   g = attachment step (0 = not crystal); drives growth-ring ridges
//   b = vapour density relative to rho
//   a = crystal coverage (0..1), smoothed for anti-aliased edges

struct HeightParams {
  n: u32,
  step: u32,
  rho: f32,
  _pad: f32,
};

@group(0) @binding(0) var<uniform> H: HeightParams;
@group(0) @binding(1) var<storage, read> state: array<vec4f>;
@group(0) @binding(2) var out: texture_storage_2d<rgba32float, write>;

const NB = array<vec2i, 6>(
  vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1), vec2i(1, -1), vec2i(-1, 1)
);

fn cell(p: vec2i) -> vec4f {
  let n = i32(H.n);
  let q = clamp(p, vec2i(0), vec2i(n - 1));
  return state[u32(q.y) * H.n + u32(q.x)];
}

fn mass(s: vec4f) -> f32 {
  return select(0.0, s.y, s.x > 0.0);
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= H.n || gid.y >= H.n) { return; }
  let p = vec2i(gid.xy);
  let s = cell(p);

  var m = mass(s) * 2.0;
  var cov = select(0.0, 1.0, s.x > 0.0) * 2.0;
  var stepSum = 0.0;
  for (var i = 0; i < 6; i++) {
    let t = cell(p + NB[i]);
    m += mass(t);
    cov += select(0.0, 1.0, t.x > 0.0);
    stepSum += select(0.0, t.x, t.x > 0.0);
  }
  m /= 8.0;
  cov /= 8.0;

  // Outside the crystal, borrow the neighbours' step so interpolation across the
  // edge does not sweep through every ring value.
  let nbCount = round(cov * 8.0) - select(0.0, 2.0, s.x > 0.0);
  let age = select(stepSum / max(nbCount, 1.0), s.x, s.x > 0.0);
  textureStore(out, p, vec4f(m, age, s.w / max(H.rho, 1e-4), cov));
}
