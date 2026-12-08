// WebGL2 port of height.wgsl: simulation state -> render texture
// (r = mass, g = attach step, b = vapour / rho, a = coverage).

uniform highp sampler2D uState;
uniform int uN;
uniform float uRho;
uniform float uUntil; // > 0: show the crystal as it was at this growth step
out vec4 outHeight;

const ivec2 NB[6] = ivec2[6](
  ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1), ivec2(1, -1), ivec2(-1, 1)
);

vec4 cell(ivec2 p) {
  return texelFetch(uState, clamp(p, ivec2(0), ivec2(uN - 1)), 0);
}

bool isCrystal(vec4 s) { return s.x > 0.0 && (uUntil <= 0.0 || s.x <= uUntil); }
float mass(vec4 s) { return isCrystal(s) ? s.y : 0.0; }

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 s = cell(p);
  float m = mass(s) * 2.0;
  bool own = isCrystal(s);
  float cov = (own ? 1.0 : 0.0) * 2.0;
  float stepSum = 0.0;
  for (int i = 0; i < 6; i++) {
    vec4 t = cell(p + NB[i]);
    m += mass(t);
    bool c = isCrystal(t);
    cov += c ? 1.0 : 0.0;
    stepSum += c ? t.x : 0.0;
  }
  m /= 8.0;
  cov /= 8.0;
  float nbCount = round(cov * 8.0) - (own ? 2.0 : 0.0);
  float age = own ? s.x : stepSum / max(nbCount, 1.0);
  outHeight = vec4(m, age, s.w / max(uRho, 1e-4), cov);
}
