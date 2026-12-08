// WebGL2 port of sim.wgsl; compiled twice, with DIFFUSE or ATTACH defined.
// Each fragment is one lattice cell (texel (q, r)). The CPU's scissor is only a
// conservative bound: the exact simulation window comes from the control
// texture, so the result does not depend on how far behind the CPU is.

out vec4 outState;

const ivec2 NB[6] = ivec2[6](
  ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1), ivec2(1, -1), ivec2(-1, 1)
);

// Fixed-point neighbour sums keep exact hexagonal symmetry (see sim.wgsl).
const float FX = 67108864.0; // 2^26
int fx(float v) { return int(roundEven(v * FX)); }

uint hash(uint x) {
  uint h = x;
  h ^= h >> 16u;
  h *= 0x7feb352du;
  h ^= h >> 15u;
  h *= 0x846ca68bu;
  h ^= h >> 16u;
  return h;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(uState, p, 0);
  uvec4 c0 = ctrlTexel(0); // radius, activeR, done, growStep
  if (c0.z != 0u) {
    outState = s;
    return;
  }

  // Cells outside the window have never been touched since reset.
  int activeR = int(c0.y);
  int hn = int(uN / 2u);
  int origin = max(0, hn - activeR - 2);
  int size = min(int(uN) - origin, 2 * activeR + 5);
  if (any(lessThan(p, ivec2(origin))) || any(greaterThanEqual(p, ivec2(origin + size)))) {
    outState = vec4(0.0, 0.0, 0.0, uRho);
    return;
  }
  int reservoirR = min(hn - 2, activeR);

#ifdef DIFFUSE
  if (hexDist(p) >= reservoirR) {
    outState = vec4(0.0, 0.0, 0.0, uRho);
    return;
  }
  if (s.x > 0.0) {
    outState = s;
    return;
  }
  int own = fx(s.w);
  int sum = own;
  uint crystalNb = 0u;
  for (int i = 0; i < 6; i++) {
    vec4 t = texelFetch(uState, p + NB[i], 0);
    if (t.x > 0.0) {
      sum += own;
      crystalNb++;
    } else {
      sum += fx(t.w);
    }
  }
  float d = float(sum) / (7.0 * FX);
  float b = s.y;
  float c = s.z;
  if (crystalNb > 0u) {
    float kappa = ctrlParam(SL_BETA + 3);
    b += (1.0 - kappa) * d;
    c += kappa * d;
    d = 0.0;
  }
  outState = vec4(0.0, b, c, d);
#endif

#ifdef ATTACH
  if (s.x > 0.0 || hexDist(p) >= reservoirR) {
    outState = s;
    return;
  }
  uint crystalNb = 0u;
  int vapourFx = fx(s.w);
  for (int i = 0; i < 6; i++) {
    vec4 t = texelFetch(uState, p + NB[i], 0);
    if (t.x > 0.0) crystalNb++;
    vapourFx += fx(t.w);
  }
  float vapourNb = float(vapourFx) / FX;

  if (crystalNb == 0u) {
    float d = s.w;
    if (uSigma > 0.0) {
      uint k = uint(p.y) * uN + uint(p.x);
      uint h = hash(k ^ hash(uStep ^ uSeed));
      d *= (h & 1u) == 1u ? 1.0 + uSigma : 1.0 - uSigma;
    }
    outState = vec4(0.0, s.y, s.z, d);
    return;
  }

  float beta = ctrlParam(SL_BETA);
  float alpha = ctrlParam(SL_BETA + 1);
  float theta = ctrlParam(SL_BETA + 2);
  bool attach;
  if (crystalNb <= 2u) {
    attach = s.y >= beta;
  } else if (crystalNb == 3u) {
    attach = s.y >= 1.0 || (vapourNb < theta && s.y >= alpha);
  } else {
    attach = true;
  }
  if (attach && hexDist(p) <= int(uLimitR)) {
    uint held = ctrlTexel(SL_HELD / 4)[SL_HELD % 4]; // attach time in growth steps (see sim.wgsl)
    outState = vec4(float(uStep - held) + 1.0, s.y + s.z, 0.0, 0.0);
    return;
  }

  float mu = ctrlParam(SL_BETA + 4);
  float gamma = ctrlParam(SL_BETA + 5);
  outState = vec4(0.0, (1.0 - mu) * s.y, (1.0 - gamma) * s.z, s.w + mu * s.y + gamma * s.z);
#endif
}
