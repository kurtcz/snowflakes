// WebGL2 port of prepare.wgsl: runs over the 2×2 control texture before every
// step. Each fragment derives the whole control state and keeps its 4 slots.
//
// Without atomics the crystal radius is found by looking at the next hex ring:
// a cell can only attach next to the crystal, so the radius grows by at most
// one cell per step and checking ring r+1 each step tracks it exactly.

out uvec4 outCtrl;

const ivec2 DIRS[6] = ivec2[6](
  ivec2(1, 0), ivec2(1, -1), ivec2(0, -1), ivec2(-1, 0), ivec2(-1, 1), ivec2(0, 1)
);

bool ringHasCrystal(int d) {
  ivec2 h = ivec2(int(uN / 2u)) + DIRS[4] * d;
  for (int i = 0; i < 6; i++) {
    for (int j = 0; j < d; j++) {
      if (texelFetch(uState, h, 0).x > 0.0) return true;
      h += DIRS[i];
    }
  }
  return false;
}

float blendParam(float a, float b, float s) {
  if (a > 0.0 && b > 0.0) return exp(log(a) * (1.0 - s) + log(b) * s);
  return a * (1.0 - s) + b * s;
}

void main() {
  uint s[16];
  for (int t = 0; t < 4; t++) {
    uvec4 v = ctrlTexel(t);
    s[t * 4] = v.x;
    s[t * 4 + 1] = v.y;
    s[t * 4 + 2] = v.z;
    s[t * 4 + 3] = v.w;
  }
  uint stp = uStep;

  if (s[SL_DONE] == 0u) {
    uint r = s[SL_RADIUS];
    if (r < uLimitR && ringHasCrystal(int(r) + 1)) {
      r++;
      s[SL_RADIUS] = r;
      s[SL_GROW_STEP] = stp;
    }
    for (int i = 0; i < 4; i++) {
      if (s[SL_RINGS + i] == 0u && float(r) >= uRings[i]) s[SL_RINGS + i] = stp;
    }
    if (r >= uLimitR && s[SL_DONE_STEP] == 0u) s[SL_DONE_STEP] = stp + uGrace;
    bool reachedLimit = s[SL_DONE_STEP] != 0u && stp >= s[SL_DONE_STEP];
    bool stalled = stp - s[SL_GROW_STEP] > uStall;
    if (reachedLimit || stalled || stp >= uMaxSteps) {
      s[SL_DONE] = 1u;
      s[SL_DONE_STEP] = stp;
    }
  }

  if (s[SL_DONE] == 0u) {
    uint r = s[SL_RADIUS];
    float f = min(1.0, float(r) / float(uLimitR));
    int i = 0;
    while (uint(i + 1) < uStageCount && f > uStageB[i].z) i++;
    vec4 a = uStageA[i];
    vec4 b = uStageB[i];
    if (i > 0) {
      float t = min(1.0, (f - uStageB[i - 1].z) / uBlend);
      float sm = t * t * (3.0 - 2.0 * t);
      vec4 pa = uStageA[i - 1];
      vec4 pb = uStageB[i - 1];
      a = vec4(blendParam(pa.x, a.x, sm), blendParam(pa.y, a.y, sm), blendParam(pa.z, a.z, sm), blendParam(pa.w, a.w, sm));
      b = vec4(blendParam(pb.x, b.x, sm), blendParam(pb.y, b.y, sm), b.z, 0.0);
    }
    s[SL_BETA] = floatBitsToUint(a.x);
    s[SL_BETA + 1] = floatBitsToUint(a.y);
    s[SL_BETA + 2] = floatBitsToUint(a.z);
    s[SL_BETA + 3] = floatBitsToUint(a.w);
    s[SL_BETA + 4] = floatBitsToUint(b.x);
    s[SL_BETA + 5] = floatBitsToUint(b.y);
    s[SL_ACTIVE_R] = clamp(uint(float(r) * 1.4) + 40u, 8u, uMaxR);
  }

  int k = (int(gl_FragCoord.y) * 2 + int(gl_FragCoord.x)) * 4;
  outCtrl = uvec4(s[k], s[k + 1], s[k + 2], s[k + 3]);
}
