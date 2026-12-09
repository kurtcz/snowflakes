// WebGL2 port of shade.wgsl (see there for the photographic model). gl_FragCoord
// is y-up here, so q needs no flip.

uniform vec4 uV[5]; // the View struct of shade.wgsl
uniform highp sampler2D uHeight;
uniform highp sampler2D uDist; // dist.glsl: z = cells to the edge (Glacier light only)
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
#define V_LIGHT uV[4].x
#define V_RIME uV[4].y
#define V_CENTRE uV[4].zw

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

float distTexel(ivec2 c) {
  int n = int(V_N);
  return texelFetch(uDist, clamp(c, ivec2(0), ivec2(n - 1)), 0).z;
}

float sampleDist(vec2 p) {
  float r = p.y / 0.8660254;
  float q = p.x - 0.5 * r;
  vec2 a = vec2(q, r) + vec2(floor(V_N * 0.5));
  ivec2 b = ivec2(floor(a));
  vec2 f = a - floor(a);
  if (f.x + f.y < 1.0) {
    return distTexel(b) * (1.0 - f.x - f.y) + distTexel(b + ivec2(1, 0)) * f.x + distTexel(b + ivec2(0, 1)) * f.y;
  }
  return distTexel(b + ivec2(1, 1)) * (f.x + f.y - 1.0) + distTexel(b + ivec2(0, 1)) * (1.0 - f.x)
    + distTexel(b + ivec2(1, 0)) * (1.0 - f.y);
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

float rimeAt(vec2 p) {
  if (V_RIME <= 0.0) return 0.0;
  vec2 g = p / (V_VIEW_RADIUS * 0.011);
  vec2 c = floor(g);
  float h = fract(sin(dot(c, vec2(127.1, 311.7)) + V_SEED * 0.01) * 43758.5453);
  vec2 j = vec2(fract(h * 13.1), fract(h * 71.7)) - 0.5;
  float d = length(fract(g) - 0.5 - j * 0.5);
  return step(1.0 - V_RIME * 0.85, h) * smoothstep(0.42, 0.08, d) * (0.6 + 0.8 * fract(h * 7.3));
}

float surf(vec2 p) {
  vec4 s = sampleFlake(p);
  float ridge = ridges(s.g) * V_RING_W * smoothstep(0.75, 1.0, s.a);
  return (0.35 + s.r / V_MASS_REF + ridge + rimeAt(p) * 0.9) * s.a;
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

float hash2(vec2 c) {
  return fract(sin(dot(c, vec2(127.1, 311.7))) * 43758.5453);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), u.x), mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), u.x), u.y);
}

int lightMode() {
  return int(V_LIGHT + 0.5);
}

// Glacier light (see shade.wgsl).
vec3 glacierSkyD(vec2 q) {
  float t = clamp(0.5 + 0.2 * (q.x + q.y), 0.0, 1.0);
  vec3 lo = hueRot(vec3(0.25, 0.44, 0.54), V_HUE * 0.08);
  vec3 hi = hueRot(vec3(0.64, 0.83, 0.89), V_HUE * 0.08);
  return mix(lo, hi, t);
}

vec3 toScene(vec3 d) {
  vec3 t = pow(clamp(d, vec3(0.0), vec3(0.97)), vec3(1.1));
  return t / (1.0 - 0.6 * t);
}

float glacierBevel() {
  return V_N * 0.009;
}

float glacierSurf(vec2 p) {
  vec4 s = sampleFlake(p);
  float x = clamp((sampleDist(p) + 0.5) / glacierBevel(), 0.0, 1.0);
  float rim = smoothstep(0.05, 0.8, s.a);
  float ridge = ridges(s.g) * V_RING_W * smoothstep(0.75, 1.0, s.a);
  float body = sqrt(1.0 - (1.0 - x) * (1.0 - x));
  return (body + 0.5 * min(s.r / V_MASS_REF, 2.0) + 0.3 * ridge + 0.5 * rimeAt(p)) * rim;
}

vec3 glacierShade(vec2 q, vec2 p, float px, vec4 s) {
  float e = max(px, 0.55);
  float h = glacierSurf(p);
  vec2 gp = vec2(glacierSurf(p + vec2(e, 0.0)) - glacierSurf(p - vec2(e, 0.0)),
                 glacierSurf(p + vec2(0.0, e)) - glacierSurf(p - vec2(0.0, e))) / (2.0 * e);
  float cr = cos(V_ROT);
  float sr = sin(V_ROT);
  vec2 g = vec2(cr * gp.x + sr * gp.y, -sr * gp.x + cr * gp.y) * glacierBevel() * 0.5;
  vec3 nrm = normalize(vec3(-g, 1.0));

  float thick = clamp(s.r / V_MASS_REF, 0.0, 2.0);
  vec3 refr = glacierSkyD(q - nrm.xy * 0.1 * (0.6 + h + 0.3 * thick));
  float lum = dot(refr, vec3(0.2, 0.7, 0.1));
  vec3 deep = mix(vec3(lum), refr, 1.0 + lum) * 0.8;
  vec3 ice = mix(refr, deep, 0.6 + 0.15 * min(thick, 1.0));

  vec3 eye = vec3(0.0, 0.0, 1.0);
  vec2 ld = normalize(vec2(-0.5, -0.87)) * 0.8;
  float lit = pow(max(dot(reflect(-normalize(vec3(ld, -0.05)), nrm), eye), 0.0), 0.35);
  float shade = pow(max(dot(reflect(-normalize(vec3(-ld, -0.05)), nrm), eye), 0.0), 0.35);
  ice += vec3(0.95, 0.98, 1.0) * lit * 0.38 - shade * 0.22;

  float frost = (1.0 - smoothstep(0.0, 0.3, h)) * (0.3 + 0.4 * noise(p * 0.08));
  ice = mix(ice, vec3(1.0), frost * 0.12);
  return toScene(max(ice, vec3(0.0)));
}

vec3 stopColour() {
  return hueRot(vec3(0.02, 0.08, 0.26), V_HUE * 0.5);
}
vec3 ringColour() {
  return hueRot(vec3(1.0, 0.58, 0.16), V_HUE * 0.5);
}

vec3 background(vec2 q) {
  int mode = lightMode();
  if (mode == 4) return toScene(glacierSkyD(q));
  if (mode == 1) return vec3(0.0015, 0.002, 0.004) + bokeh(q) * V_BOKEH * 0.12;
  if (mode == 2) return stopColour() * (0.35 + 0.65 * exp(-dot(q, q) * 0.4)) + bokeh(q) * V_BOKEH * 0.25;
  if (mode == 3) {
    float frost = 0.6 * noise(q * 9.0) + 0.3 * noise(q * 23.0 + 5.0) + 0.1 * noise(q * 61.0 + 9.0);
    vec2 g = q - vec2(-0.3, 0.35);
    return vec3(0.78, 0.82, 0.87) * (0.75 + 0.45 * exp(-dot(g, g) * 0.45)) * (0.9 + 0.2 * frost);
  }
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
  vec2 q = (gl_FragCoord.xy - 0.5 * V_RES) / (0.5 * minRes) - V_CENTRE;

  float cr = cos(V_ROT);
  float sr = sin(V_ROT);
  vec2 qr = vec2(cr * q.x - sr * q.y, sr * q.x + cr * q.y);
  vec2 p = qr * V_VIEW_RADIUS;
  float px = V_VIEW_RADIUS / (0.5 * minRes);

  vec4 s = sampleFlake(p);
  float cov = smoothstep(0.08, 0.6, s.a);
  vec3 bg = background(q);
  vec3 col = bg;

  if (cov > 0.0 && lightMode() == 4) {
    col = mix(bg, glacierShade(q, p, px, s), cov);
    // A hairline of light along the outline, about a pixel wide at any zoom
    // (coverage changes by about a half per cell across the edge).
    float lineW = clamp(px * 0.6, 0.02, 0.2);
    float line = 1.0 - smoothstep(0.0, lineW, abs(s.a - 0.32));
    col = mix(col, toScene(vec3(0.88, 0.95, 1.0)), line * 0.45);
  } else if (cov > 0.0) {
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
    int mode = lightMode();
    vec3 ice;
    if (mode == 1) {
      float scatter = edge * 1.1 + rim * 0.8 + abs(emboss) * 0.35 + fres * 0.7;
      ice = bg + vec3(0.80, 0.88, 1.0) * (0.012 + 0.03 * thick + scatter * 0.75) + vec3(1.0) * spec * 0.5;
      ice += (filmCol - 0.5) * V_FILM * 2.0 * scatter;
    } else if (mode == 2) {
      float scatter = edge + rim * 0.8 + abs(emboss) * 0.4 + fres * 0.6;
      ice = refr * (1.0 + 0.3 * thick) + ringColour() * scatter * 0.7 + vec3(1.0) * spec * 0.4;
    } else if (mode == 3) {
      float shade = clamp(1.0 - 0.55 * edge - 0.35 * rim - 0.25 * max(-emboss, 0.0), 0.0, 1.0);
      ice = refr * (0.97 - 0.05 * thick) * mix(vec3(0.42, 0.52, 0.66), vec3(1.0), shade);
      ice += vec3(1.0) * spec * 0.45 + vec3(0.9, 0.95, 1.0) * max(emboss, 0.0) * 0.15;
      ice += (filmCol - 0.5) * V_FILM * (0.5 + edge);
    } else {
      ice = refr * (1.05 + 0.25 * thick);
      ice += iceTint * (0.05 + 0.14 * thick);
      ice += iceTint * emboss * 0.22;
      ice += vec3(0.80, 0.90, 1.0) * edge * 0.30;
      ice += vec3(0.85, 0.93, 1.0) * rim * 0.35;
      ice += vec3(1.0) * spec * 0.7 + iceTint * fres * 0.5;
      ice += (filmCol - 0.5) * V_FILM * (0.25 + 0.5 * thick + edge);
    }
    float milk = V_RIME * (0.25 + 0.75 * rimeAt(p));
    vec3 grains = mode == 3 ? vec3(0.55, 0.6, 0.68) : vec3(0.85, 0.9, 0.95);
    ice = mix(ice, grains * (0.5 + 0.5 * thick), clamp(milk * 0.6, 0.0, 0.7));
    col = mix(bg, max(ice, vec3(0.0)), cov);
  }
  outColor = vec4(col, 1.0);
}
