// WebGL2 port of post.wgsl: depth of field, bloom, vignette, grain, tone map.

uniform vec4 uP[3]; // the Post struct of post.wgsl
uniform highp sampler2D uScene;
out vec4 outColor;

#define P_RES uP[0].xy
#define P_DOF uP[0].z
#define P_FADE uP[0].w
#define P_TILT uP[1].xy
#define P_FOCUS uP[1].z
#define P_TIME uP[1].w
#define P_GRAIN uP[2].x
#define P_BLOOM uP[2].y
#define P_CENTRE uP[2].zw

float hash2(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

vec3 fetchScene(vec2 px) {
  return textureLod(uScene, px / P_RES, 0.0).rgb;
}

const float GOLDEN = 2.39996323;
const int TAPS = 32;

void main() {
  vec2 frag = gl_FragCoord.xy;
  float minRes = min(P_RES.x, P_RES.y);
  vec2 q = (frag - 0.5 * P_RES) / (0.5 * minRes);

  float coc = min(P_DOF * minRes * abs(dot(q - P_CENTRE, P_TILT) - P_FOCUS), 0.012 * minRes);
  vec3 col = fetchScene(frag);
  if (coc > 0.6) {
    float rot = hash2(frag) * 6.2831853;
    vec3 acc = col;
    float wsum = 1.0;
    for (int i = 1; i < TAPS; i++) {
      float fi = float(i);
      float a = fi * GOLDEN + rot;
      float r = sqrt(fi / float(TAPS)) * coc;
      vec3 c = fetchScene(frag + vec2(cos(a), sin(a)) * r);
      float w = 1.0 + 2.0 * max(dot(c, vec3(0.333)) - 0.6, 0.0);
      acc += c * w;
      wsum += w;
    }
    col = acc / wsum;
  }

  if (P_BLOOM > 0.0) {
    vec3 glow = vec3(0.0);
    float rot = hash2(frag + 17.0) * 6.2831853;
    for (int i = 0; i < 16; i++) {
      float fi = float(i);
      float a = fi * GOLDEN + rot;
      float r = (0.004 + 0.03 * sqrt(fi / 16.0)) * minRes;
      vec3 c = fetchScene(frag + vec2(cos(a), sin(a)) * r);
      glow += max(c - vec3(0.55), vec3(0.0));
    }
    col += glow / 16.0 * P_BLOOM;
  }

  col *= 1.0 - 0.35 * smoothstep(0.7, 1.9, length(q));
  col *= P_FADE;
  float g = hash2(frag + P_TIME) - 0.5;
  col += g * P_GRAIN * (0.4 + sqrt(max(dot(col, vec3(0.333)), 0.0)));
  col = col / (1.0 + col * 0.6);
  outColor = vec4(pow(max(col, vec3(0.0)), vec3(1.0 / 1.1)), 1.0);
}
