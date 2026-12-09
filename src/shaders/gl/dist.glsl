// WebGL2 port of dist.wgsl: distance to the crystal's edge for the Glacier light, by a
// jump flood over the hex lattice. Built twice: with SEED it marks the cells
// outside the crystal; without, it is one jump pass (stride 0: a smoothing pass).
// Texel: xy = axial coordinates of the nearest outside cell, z = distance to the
// edge in cells (-0.5 outside), w = 1 once found.

uniform int uN;
out vec4 outDist;

#ifdef SEED
uniform highp sampler2D uState;
uniform float uUntil;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(uState, p, 0);
  bool crystal = s.x > 0.0 && (uUntil <= 0.0 || s.x <= uUntil);
  outDist = crystal ? vec4(0.0, 0.0, 1e6, 0.0) : vec4(vec2(p), -0.5, 1.0);
}
#else
uniform highp sampler2D uSrc;
uniform int uStride;

const ivec2 DIRS[6] = ivec2[6](
  ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1), ivec2(1, -1), ivec2(-1, 1)
);

vec2 plane(vec2 a) {
  return vec2(a.x + 0.5 * a.y, 0.8660254 * a.y);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 best = texelFetch(uSrc, p, 0);
  if (best.z < 0.0) {
    outDist = best;
    return;
  }
  if (uStride == 0) {
    // Crystal neighbours only (see dist.wgsl).
    float sum = best.z;
    float count = 1.0;
    for (int i = 0; i < 6; i++) {
      float z = texelFetch(uSrc, clamp(p + DIRS[i], ivec2(0), ivec2(uN - 1)), 0).z;
      if (z >= 0.0) {
        sum += z;
        count += 1.0;
      }
    }
    outDist = vec4(best.xy, sum / count, best.w);
    return;
  }
  vec2 here = plane(vec2(p));
  for (int i = 0; i < 6; i++) {
    ivec2 c = p + DIRS[i] * uStride;
    if (any(lessThan(c, ivec2(0))) || any(greaterThanEqual(c, ivec2(uN)))) continue;
    vec4 t = texelFetch(uSrc, c, 0);
    if (t.w > 0.0) {
      float d = length(plane(t.xy) - here) - 0.5;
      if (d < best.z) best = vec4(t.xy, d, 1.0);
    }
  }
  outDist = best;
}
#endif
