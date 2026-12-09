// Distance from each crystal cell to the edge of the crystal, for the Glacier light's
// rounded profile (shade.wgsl). A jump flood over the hex lattice: `seed` marks
// every cell outside the crystal as its own nearest outside cell, then `jump`
// passes with halving strides spread the nearest one inwards. Each texel holds
//   xy = axial coordinates of the nearest outside cell, z = distance to the edge
//   (cells, measured in the plane; half a cell is taken off so it is 0 midway
//   between the last crystal cell and the first outside one), w = 1 once found.
// A stride of 0 is a smoothing pass instead (see backend.ts DIST_STRIDES).

struct HeightParams {
  n: u32,
  step: u32,
  rho: f32,
  until: f32,
};

struct Jump {
  n: u32,
  stride: i32,
};

@group(0) @binding(0) var<uniform> H: HeightParams;
@group(0) @binding(1) var<storage, read> state: array<vec4f>;
@group(0) @binding(2) var out: texture_storage_2d<rgba32float, write>;
@group(0) @binding(3) var<uniform> J: Jump;
@group(0) @binding(4) var src: texture_2d<f32>;

const FAR = 1e6;

@compute @workgroup_size(16, 16)
fn seed(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= H.n || gid.y >= H.n) { return; }
  let s = state[gid.y * H.n + gid.x];
  let crystal = s.x > 0.0 && (H.until <= 0.0 || s.x <= H.until);
  let p = vec4f(vec2f(gid.xy), -0.5, 1.0);
  textureStore(out, vec2i(gid.xy), select(p, vec4f(0.0, 0.0, FAR, 0.0), crystal));
}

// Axial lattice coordinates to the plane (as sampleFlake in shade.wgsl).
fn plane(a: vec2f) -> vec2f {
  return vec2f(a.x + 0.5 * a.y, 0.8660254 * a.y);
}

const DIRS = array<vec2i, 7>(
  vec2i(0, 0), vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1), vec2i(1, -1), vec2i(-1, 1)
);

@compute @workgroup_size(16, 16)
fn jump(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= J.n || gid.y >= J.n) { return; }
  let p = vec2i(gid.xy);
  var best = textureLoad(src, p, 0);
  if (best.z < 0.0) {
    textureStore(out, p, best); // outside the crystal: its own seed
    return;
  }
  let n = i32(J.n);
  if (J.stride == 0) {
    // Smoothing pass: the distance follows a staircase where the edge runs across the
    // lattice; averaging with the crystal neighbours rounds it into a smooth bevel.
    // Outside cells are left out, or thin branches would average down to flat.
    var sum = best.z;
    var count = 1.0;
    for (var i = 1; i < 7; i++) {
      let z = textureLoad(src, clamp(p + DIRS[i], vec2i(0), vec2i(n - 1)), 0).z;
      if (z >= 0.0) {
        sum += z;
        count += 1.0;
      }
    }
    textureStore(out, p, vec4f(best.xy, sum / count, best.w));
    return;
  }
  let here = plane(vec2f(p));
  for (var i = 1; i < 7; i++) {
    let c = p + DIRS[i] * J.stride;
    if (any(c < vec2i(0)) || any(c >= vec2i(n))) { continue; }
    let t = textureLoad(src, c, 0);
    if (t.w > 0.0) {
      let d = length(plane(t.xy) - here) - 0.5;
      if (d < best.z) {
        best = vec4f(t.xy, d, 1.0);
      }
    }
  }
  textureStore(out, p, best);
}
