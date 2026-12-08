// WebGL2 port of common.wgsl: the flake's recipe and the control texture that
// replaces the WebGPU stats/Cur buffers. Prepended to prepare.glsl and sim.glsl.
//
// Control texture: 2×2 RGBA32UI = 16 u32 slots, rewritten by prepare.glsl before
// every step (ping-ponged, as a texture cannot be read and written at once).

uniform uint uN;
uniform uint uSeed;
uniform uint uLimitR;
uniform uint uMaxR;
uniform uint uStageCount;
uniform uint uMaxSteps;
uniform uint uStall;
uniform uint uGrace;
uniform uint uStep;
uniform float uRho;
uniform float uSigma;
uniform float uBlend;
uniform vec4 uRings;
uniform vec4 uStageA[3];  // beta, alpha, theta, kappa
uniform vec4 uStageB[3];  // mu, gamma, until, -
uniform uint uSteerCount;     // > 0: a steered flake (parameters from uSteer)
uniform uint uSteerCommitted; // buckets set so far; growth holds at the next one
uniform uint uSteerFinal;     // 1: no more buckets are coming, so stop there instead of holding
uniform vec4 uSteer[96];      // per bucket: (beta, alpha, theta, kappa), (mu, gamma, -, -)

uniform highp sampler2D uState;
uniform highp usampler2D uCtrl;

const int SL_RADIUS = 0;
const int SL_ACTIVE_R = 1;
const int SL_DONE = 2;       // 1 = frozen, 2 = this step held for a steered flake
const int SL_GROW_STEP = 3;
const int SL_DONE_STEP = 4;
const int SL_RINGS = 5;    // 4 slots
const int SL_BETA = 9;     // then alpha, theta, kappa, mu, gamma (float bits)
const int SL_HELD = 15;    // steps spent waiting for the player

uvec4 ctrlTexel(int t) {
  return texelFetch(uCtrl, ivec2(t % 2, t / 2), 0);
}

float ctrlParam(int slot) {
  return uintBitsToFloat(ctrlTexel(slot / 4)[slot % 4]);
}

int hexDist(ivec2 p) {
  int c = int(uN / 2u);
  int dq = p.x - c;
  int dr = p.y - c;
  return max(max(abs(dq), abs(dr)), abs(dq + dr));
}
