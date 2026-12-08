// Runs once (a single thread) before every model step. Reads the crystal radius
// left by the previous step and derives this step's parameters, simulation
// window and dispatch size. Being on the GPU, these decisions happen at exactly
// the same step on every run, whatever the frame rate.

@group(0) @binding(0) var<uniform> R: Recipe;
@group(0) @binding(1) var<storage, read_write> stats: array<u32, ST_COUNT>;
@group(0) @binding(2) var<storage, read_write> cur: Cur;
@group(0) @binding(3) var<storage, read_write> args: array<u32, 3>;
@group(1) @binding(0) var<uniform> S: Step;

fn blendParam(a: f32, b: f32, s: f32) -> f32 {
  // Parameters span orders of magnitude: blend in log space.
  if (a > 0.0 && b > 0.0) {
    return exp(log(a) * (1.0 - s) + log(b) * s);
  }
  return a * (1.0 - s) + b * s;
}

@compute @workgroup_size(1)
fn main() {
  let step = S.index;
  let r = stats[ST_RADIUS];

  if (stats[ST_DONE] == 0u) {
    if (r > stats[ST_LAST_R]) {
      stats[ST_LAST_R] = r;
      stats[ST_GROW_STEP] = step;
    }
    for (var i = 0u; i < 4u; i++) {
      if (stats[ST_RINGS + i] == 0u && f32(r) >= R.rings[i]) {
        stats[ST_RINGS + i] = step;
      }
    }
    if (r >= R.limitR && stats[ST_DONE_STEP] == 0u) {
      stats[ST_DONE_STEP] = step + R.grace;
    }
    let reachedLimit = stats[ST_DONE_STEP] != 0u && step >= stats[ST_DONE_STEP];
    let stalled = step - stats[ST_GROW_STEP] > R.stall;
    if (reachedLimit || stalled || step >= R.maxSteps) {
      stats[ST_DONE] = 1u;
      stats[ST_DONE_STEP] = step;
    }
  }
  if (stats[ST_DONE] != 0u) {
    args[0] = 0u;
    args[1] = 1u;
    args[2] = 1u;
    return;
  }

  // Stage parameters at this radius fraction.
  let f = min(1.0, f32(r) / f32(R.limitR));
  var i = 0u;
  while (i + 1u < R.stageCount && f > R.stageB[i].z) { i++; }
  var a = R.stageA[i];
  var b = R.stageB[i];
  if (i > 0u) {
    let t = min(1.0, (f - R.stageB[i - 1u].z) / R.blend);
    let s = t * t * (3.0 - 2.0 * t);
    let pa = R.stageA[i - 1u];
    let pb = R.stageB[i - 1u];
    a = vec4f(blendParam(pa.x, a.x, s), blendParam(pa.y, a.y, s), blendParam(pa.z, a.z, s), blendParam(pa.w, a.w, s));
    b = vec4f(blendParam(pb.x, b.x, s), blendParam(pb.y, b.y, s), b.z, 0.0);
  }
  cur.beta = a.x;
  cur.alpha = a.y;
  cur.theta = a.z;
  cur.kappa = a.w;
  cur.mu = b.x;
  cur.gamma = b.y;

  // Only a window around the crystal is simulated; the vapour reservoir sits
  // just beyond it, which keeps early growth fast.
  let activeR = clamp(u32(f32(r) * 1.4) + 40u, 8u, R.maxR);
  let origin = u32(max(0, i32(R.n / 2u) - i32(activeR) - 2));
  cur.activeR = activeR;
  cur.origin = origin;
  let wg = (min(R.n - origin, 2u * activeR + 5u) + 15u) / 16u;
  args[0] = wg;
  args[1] = wg;
  args[2] = 1u;
}
