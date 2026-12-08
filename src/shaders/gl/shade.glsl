// WebGL2 port of shade.wgsl (see there for the photographic model). gl_FragCoord
// is y-up here, so q needs no flip.

uniform vec4 uV[4]; // the View struct of shade.wgsl
uniform highp sampler2D uHeight;
out vec4 outColor;

#define V_RES uV[0].xy
#define V_N uV[0].z
#define V_VIEW_RADIUS uV[0].w
#define V_MASS_REF uV[1].x
#define V_RELIEF uV[1].y
#define V_HUE uV[1].z
#define V_ROT uV[1].w
#define V_SEED uV[2].x
#define V_FILM uV[2].y
#define V_BOKEH uV[2].z
#define V_RING_W uV[2].w
#define V_RINGS uV[3]

vec4 texel(ivec2 c) {
  int n = int(V_N);
  return texelFetch(uHeight, clamp(c, ivec2(0), ivec2(n - 1)), 0);
}

vec4 sampleFlake(vec2 p) {
  float r = p.y / 0.8660254;
  float q = p.x - 0.5 * r;
  vec2 a = vec2(q, r) + vec2(floor(V_N * 0.5));
  ivec2 b = ivec2(floor(a));
  vec2 f = a - floor(a);
  if (f.x + f.y < 1.0) {
    return texel(b) * (1.0 - f.x - f.y) + texel(b + ivec2(1, 0)) * f.x + texel(b + ivec2(0, 1)) * f.y;
  }
  return texel(b + ivec2(1, 1)) * (f.x + f.y - 1.0) + texel(b + ivec2(0, 1)) * (1.0 - f.x)
    + texel(b + ivec2(1, 0)) * (1.0 - f.y);
}

float ridges(float stp) {
  float h = 0.0;
  for (int i = 0; i < 4; i++) {
    float R = V_RINGS[i];
    if (R > 0.0) {
      float w = 20.0 + 0.035 * R;
      float t = (stp - R) / w;
      h += exp(-t * t);
    }
  }
  return h;
}

float surf(vec2 p) {
  vec4 s = sampleFlake(p);
  float ridge = ridges(s.g) * V_RING_W * smoothstep(0.75, 1.0, s.a);
  return (0.35 + s.r / V_MASS_REF + ridge) * s.a;
}

vec3 hueRot(vec3 c, float a) {
  vec3 k = vec3(0.57735);
  float ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}

float hash1(float x) {
  return fract(sin(x * 12.9898 + V_SEED * 0.0137) * 43758.5453);
}

vec3 bokeh(vec2 q) {
  vec3 c = vec3(0.0);
  for (int i = 0; i < 12; i++) {
    float fi = float(i);
    vec2 centre = vec2(hash1(fi * 3.1) * 3.6 - 1.8, hash1(fi * 5.7 + 1.0) * 2.4 - 1.2);
    float rad = 0.06 + 0.16 * hash1(fi * 7.3 + 2.0);
    float d = length(q - centre) / rad;
    float disc = 1.0 - smoothstep(0.88, 1.0, d);
    float rim = smoothstep(0.6, 0.97, d) * disc;
    vec3 tint = mix(vec3(0.35, 0.6, 1.0), vec3(1.0, 0.75, 0.45), hash1(fi * 11.1 + 3.0));
    float lum = 0.02 + 0.05 * hash1(fi * 13.7 + 4.0);
    c += tint * lum * (disc * 0.7 + rim * 0.6);
  }
  return c;
}

vec3 background(vec2 q) {
  vec2 a = q - vec2(-0.18, 0.22);
  vec2 b = q - vec2(0.95, -0.85);
  vec2 d = q - vec2(-1.0, -0.7);
  vec3 c = vec3(0.004, 0.010, 0.025);
  c += vec3(0.06, 0.20, 0.42) * exp(-dot(a, a) * 1.1);
  c += vec3(0.55, 0.26, 0.08) * exp(-dot(b, b) * 1.6) * 0.55;
  c += vec3(0.05, 0.32, 0.30) * exp(-dot(d, d) * 2.0) * 0.45;
  c += bokeh(q) * V_BOKEH;
  return max(hueRot(c, V_HUE), vec3(0.0));
}

void main() {
  float minRes = min(V_RES.x, V_RES.y);
  vec2 q = (gl_FragCoord.xy - 0.5 * V_RES) / (0.5 * minRes);

  float cr = cos(V_ROT);
  float sr = sin(V_ROT);
  vec2 qr = vec2(cr * q.x - sr * q.y, sr * q.x + cr * q.y);
  vec2 p = qr * V_VIEW_RADIUS;
  float px = V_VIEW_RADIUS / (0.5 * minRes);

  vec4 s = sampleFlake(p);
  float cov = smoothstep(0.08, 0.6, s.a);
  vec3 bg = background(q);
  vec3 col = bg;

  if (cov > 0.0) {
    float e = max(px, 0.55);
    float hx = surf(p + vec2(e, 0.0)) - surf(p - vec2(e, 0.0));
    float hy = surf(p + vec2(0.0, e)) - surf(p - vec2(0.0, e));
    vec2 grad = vec2(hx, hy) / (2.0 * e);
    vec3 nrm = normalize(vec3(-grad * V_RELIEF, 1.0));

    float thick = clamp(s.r / V_MASS_REF, 0.0, 2.0);
    float slope = length(grad * V_RELIEF);
    vec3 refr = background(q + nrm.xy * 0.18);
    vec2 lightDir = normalize(vec2(-0.6, 0.8));
    float emboss = dot(-grad * V_RELIEF, lightDir);
    float edge = smoothstep(0.04, 0.9, slope);
    float rim = 4.0 * s.a * (1.0 - s.a);
    vec3 L = normalize(vec3(-0.45, 0.55, 0.7));
    vec3 Hv = normalize(L + vec3(0.0, 0.0, 1.0));
    float spec = pow(max(dot(nrm, Hv), 0.0), 80.0);
    float fres = pow(1.0 - nrm.z, 2.5);
    float filmPhase = thick * 1.7 + slope * 0.35;
    vec3 filmCol = 0.5 + 0.5 * cos(6.2831853 * (filmPhase + vec3(0.0, 0.33, 0.67)));

    vec3 iceTint = hueRot(vec3(0.55, 0.72, 0.92), V_HUE * 0.35);
    vec3 ice = refr * (1.05 + 0.25 * thick);
    ice += iceTint * (0.05 + 0.14 * thick);
    ice += iceTint * emboss * 0.22;
    ice += vec3(0.80, 0.90, 1.0) * edge * 0.30;
    ice += vec3(0.85, 0.93, 1.0) * rim * 0.35;
    ice += vec3(1.0) * spec * 0.7 + iceTint * fres * 0.5;
    ice += (filmCol - 0.5) * V_FILM * (0.25 + 0.5 * thick + edge);
    col = mix(bg, max(ice, vec3(0.0)), cov);
  }
  outColor = vec4(col, 1.0);
}
