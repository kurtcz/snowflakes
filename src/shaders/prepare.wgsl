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

fn blend4(a: vec4f, b: vec4f, s: f32) -> vec4f {
  return vec4f(blendParam(a.x, b.x, s), blendParam(a.y, b.y, s), blendParam(a.z, b.z, s), blendParam(a.w, b.w, s));
}

@compute @workgroup_size(1)
fn main() {
  let step = S.index;
  let r = stats[ST_RADIUS];
  // Steered flakes read the weather table at fraction f, interpolating between
  // buckets i0 and i1 (steer.ts bucketAhead mirrors this).
  let f = min(1.0, f32(r) / f32(R.limitR));
  let x = clamp(f * f32(R.steerCount) - 0.5, 0.0, f32(max(R.steerCount, 1u) - 1u));
  let i0 = u32(floor(x));
  let i1 = min(i0 + 1u, max(R.steerCount, 1u) - 1u);

  // Waiting for the player to set the weather ahead: a step that does nothing,
  // and does not count towards the stall or step limits.
  if (stats[ST_DONE] == 0u && R.steerCount > 0u && R.steerCommitted < R.steerCount && i1 >= R.steerCommitted) {
    if (R.steerFinal != 0u) {
      stats[ST_DONE] = 1u;
      stats[ST_DONE_STEP] = step - stats[ST_HELD];
    } else {
      stats[ST_HELD] += 1u;
    }
    args[0] = 0u;
    args[1] = 1u;
    args[2] = 1u;
    return;
  }
  // Growth time: identical to the step index unless a steered flake was held.
  let grown = step - stats[ST_HELD];

  if (stats[ST_DONE] == 0u) {
    if (r > stats[ST_LAST_R]) {
      stats[ST_LAST_R] = r;
      stats[ST_GROW_STEP] = grown;
    }
    for (var i = 0u; i < 4u; i++) {
      if (stats[ST_RINGS + i] == 0u && f32(r) >= R.rings[i]) {
        stats[ST_RINGS + i] = grown;
      }
    }
    if (r >= R.limitR && stats[ST_DONE_STEP] == 0u) {
      stats[ST_DONE_STEP] = grown + R.grace;
    }
    let reachedLimit = stats[ST_DONE_STEP] != 0u && grown >= stats[ST_DONE_STEP];
    let stalled = grown - stats[ST_GROW_STEP] > R.stall;
    if (reachedLimit || stalled || grown >= R.maxSteps) {
      stats[ST_DONE] = 1u;
      stats[ST_DONE_STEP] = grown;
    }
  }
  if (stats[ST_DONE] != 0u) {
    args[0] = 0u;
    args[1] = 1u;
    args[2] = 1u;
    return;
  }

  if (R.steerCount > 0u) {
    let w = x - f32(i0);
    let a = blend4(R.steer[i0 * 2u], R.steer[i1 * 2u], w);
    let b = blend4(R.steer[i0 * 2u + 1u], R.steer[i1 * 2u + 1u], w);
    cur.beta = a.x;
    cur.alpha = a.y;
    cur.theta = a.z;
    cur.kappa = a.w;
    cur.mu = b.x;
    cur.gamma = b.y;
    // A path that carries vapour (rho > 0) moves the air around the crystal too.
    cur.rho = select(R.rho, b.z, b.z > 0.0);
  } else {
    // Stage parameters at this radius fraction.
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
    cur.rho = R.rho;
  }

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
