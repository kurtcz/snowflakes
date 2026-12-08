// Gravner–Griffeath snow crystal model (Physica D 237, 2008) on a hexagonal lattice.
//
// The lattice uses axial coordinates (q, r) stored row-major in an n×n buffer.
// The six neighbours of (q, r) are (q±1, r), (q, r±1), (q+1, r-1), (q-1, r+1).
//
// Cell layout (vec4f):
//   x = attachment step (0 = not part of the crystal yet)
//   y = b, boundary mass (becomes crystal mass on attachment)
//   z = c, quasi-liquid mass
//   w = d, diffusive (vapour) mass
//
// One model step = two dispatches:
//   diffuseFreeze : A -> B   (diffusion, then freezing on boundary cells)
//   attachMelt    : B -> A   (attachment, melting, noise)

// Recipe, Cur, Step and the stats slots are defined in common.wgsl; prepare.wgsl
// fills Cur before each step.

@group(0) @binding(0) var<uniform> R: Recipe;
@group(0) @binding(1) var<storage, read> src: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> dst: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> stats: array<atomic<u32>, ST_COUNT>;
@group(0) @binding(4) var<storage, read> C: Cur;
@group(1) @binding(0) var<uniform> S: Step;

const NB = array<vec2i, 6>(
  vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1), vec2i(1, -1), vec2i(-1, 1)
);

fn idx(p: vec2i) -> u32 {
  return u32(p.y) * R.n + u32(p.x);
}

// Hex distance from the lattice centre.
fn hexDist(p: vec2i) -> i32 {
  let c = i32(R.n / 2u);
  let dq = p.x - c;
  let dr = p.y - c;
  return max(max(abs(dq), abs(dr)), abs(dq + dr));
}

// Cells on (or beyond) this hex radius form a vapour reservoir held at the step's rho.
// Only a window around the crystal is simulated, which keeps early growth fast.
fn reservoirRadius() -> i32 {
  return min(i32(R.n / 2u) - 2, i32(C.activeR));
}

fn cellOf(gid: vec3u) -> vec2i {
  return vec2i(gid.xy + vec2u(C.origin));
}

fn inside(p: vec2i) -> bool {
  return p.x < i32(R.n) && p.y < i32(R.n);
}

// Neighbour sums are accumulated in fixed point: integer addition is
// order-independent, so rotated/mirrored cells get bit-identical results and the
// lattice keeps exact hexagonal symmetry (float sums would drift apart and the
// dendritic instability amplifies that into lopsided arms).
const FX = 67108864.0; // 2^26
fn fx(v: f32) -> i32 { return i32(round(v * FX)); }

fn hash(x: u32) -> u32 {
  var h = x;
  h ^= h >> 16u;
  h *= 0x7feb352du;
  h ^= h >> 15u;
  h *= 0x846ca68bu;
  h ^= h >> 16u;
  return h;
}

@compute @workgroup_size(16, 16)
fn diffuseFreeze(@builtin(global_invocation_id) gid: vec3u) {
  let p = cellOf(gid);
  if (!inside(p)) { return; }
  let k = idx(p);
  let s = src[k];

  if (hexDist(p) >= reservoirRadius()) {
    dst[k] = vec4f(0.0, 0.0, 0.0, C.rho);
    return;
  }
  if (s.x > 0.0) {
    dst[k] = s;
    return;
  }

  // Discrete diffusion with reflecting crystal boundary: a crystal neighbour
  // contributes the cell's own vapour instead of its (zero) vapour.
  let own = fx(s.w);
  var sum = own;
  var crystalNb = 0u;
  for (var i = 0; i < 6; i++) {
    let t = src[idx(p + NB[i])];
    if (t.x > 0.0) {
      sum += own;
      crystalNb++;
    } else {
      sum += fx(t.w);
    }
  }
  var d = f32(sum) / (7.0 * FX);
  var b = s.y;
  var c = s.z;

  // Freezing: on boundary cells, 1-kappa of the vapour becomes boundary mass,
  // kappa becomes quasi-liquid.
  if (crystalNb > 0u) {
    b += (1.0 - C.kappa) * d;
    c += C.kappa * d;
    d = 0.0;
  }
  dst[k] = vec4f(0.0, b, c, d);
}

@compute @workgroup_size(16, 16)
fn attachMelt(@builtin(global_invocation_id) gid: vec3u) {
  let p = cellOf(gid);
  if (!inside(p)) { return; }
  let k = idx(p);
  let s = src[k];

  if (s.x > 0.0 || hexDist(p) >= reservoirRadius()) {
    dst[k] = s;
    return;
  }

  var crystalNb = 0u;
  var vapourFx = fx(s.w);
  for (var i = 0; i < 6; i++) {
    let t = src[idx(p + NB[i])];
    if (t.x > 0.0) { crystalNb++; }
    vapourFx += fx(t.w);
  }
  let vapourNb = f32(vapourFx) / FX;

  if (crystalNb == 0u) {
    // Interior vapour: only noise.
    var d = s.w;
    if (R.sigma > 0.0) {
      let h = hash(k ^ hash(S.index ^ R.seed));
      d *= select(1.0 - R.sigma, 1.0 + R.sigma, (h & 1u) == 1u);
    }
    dst[k] = vec4f(0.0, s.y, s.z, d);
    return;
  }

  // Attachment.
  var attach = false;
  if (crystalNb <= 2u) {
    attach = s.y >= C.beta;
  } else if (crystalNb == 3u) {
    attach = s.y >= 1.0 || (vapourNb < C.theta && s.y >= C.alpha);
  } else {
    attach = true;
  }

  if (attach && hexDist(p) <= i32(R.limitR)) {
    // Attach time in growth steps (held steps excluded), so a steered flake's
    // rings and ages match its regrowth from the link.
    dst[k] = vec4f(f32(S.index - atomicLoad(&stats[ST_HELD])) + 1.0, s.y + s.z, 0.0, 0.0);
    atomicMax(&stats[ST_RADIUS], u32(hexDist(p)));
    atomicAdd(&stats[ST_CELLS], 1u);
    return;
  }

  // Melting: boundary and quasi-liquid mass partially return to vapour.
  let b = (1.0 - C.mu) * s.y;
  let c = (1.0 - C.gamma) * s.z;
  let d = s.w + C.mu * s.y + C.gamma * s.z;
  dst[k] = vec4f(0.0, b, c, d);
}
