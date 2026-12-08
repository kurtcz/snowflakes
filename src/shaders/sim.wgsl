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

struct Params {
  n: u32,
  seed: u32,
  origin: u32,   // corner of the active window (same for q and r)
  activeR: u32,  // vapour reservoir radius; grows with the crystal

  rho: f32,
  beta: f32,
  alpha: f32,
  theta: f32,
  kappa: f32,
  mu: f32,
  gamma: f32,
  sigma: f32,
  limitR: u32,   // crystal never grows past this hex radius
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
};

struct Step {
  index: u32,
};

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> src: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> dst: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> stats: array<atomic<u32>, 4>;
@group(1) @binding(0) var<uniform> S: Step;

const NB = array<vec2i, 6>(
  vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1), vec2i(1, -1), vec2i(-1, 1)
);

fn idx(p: vec2i) -> u32 {
  return u32(p.y) * P.n + u32(p.x);
}

// Hex distance from the lattice centre.
fn hexDist(p: vec2i) -> i32 {
  let c = i32(P.n / 2u);
  let dq = p.x - c;
  let dr = p.y - c;
  return max(max(abs(dq), abs(dr)), abs(dq + dr));
}

// Cells on (or beyond) this hex radius form a vapour reservoir held at rho.
// Only a window around the crystal is simulated, which keeps early growth fast.
fn reservoirRadius() -> i32 {
  return min(i32(P.n / 2u) - 2, i32(P.activeR));
}

fn cellOf(gid: vec3u) -> vec2i {
  return vec2i(gid.xy + vec2u(P.origin));
}

fn inside(p: vec2i) -> bool {
  return p.x < i32(P.n) && p.y < i32(P.n);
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
    dst[k] = vec4f(0.0, 0.0, 0.0, P.rho);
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
    b += (1.0 - P.kappa) * d;
    c += P.kappa * d;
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
    if (P.sigma > 0.0) {
      let h = hash(k ^ hash(S.index ^ P.seed));
      d *= select(1.0 - P.sigma, 1.0 + P.sigma, (h & 1u) == 1u);
    }
    dst[k] = vec4f(0.0, s.y, s.z, d);
    return;
  }

  // Attachment.
  var attach = false;
  if (crystalNb <= 2u) {
    attach = s.y >= P.beta;
  } else if (crystalNb == 3u) {
    attach = s.y >= 1.0 || (vapourNb < P.theta && s.y >= P.alpha);
  } else {
    attach = true;
  }

  if (attach && hexDist(p) <= i32(P.limitR)) {
    dst[k] = vec4f(f32(S.index) + 1.0, s.y + s.z, 0.0, 0.0);
    atomicMax(&stats[0], u32(hexDist(p)));
    atomicAdd(&stats[1], 1u);
    return;
  }

  // Melting: boundary and quasi-liquid mass partially return to vapour.
  let b = (1.0 - P.mu) * s.y;
  let c = (1.0 - P.gamma) * s.z;
  let d = s.w + P.mu * s.y + P.gamma * s.z;
  dst[k] = vec4f(0.0, b, c, d);
}
