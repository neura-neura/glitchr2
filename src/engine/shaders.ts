/*
 * Glitchr realtime shader pipeline.
 * Several ordered/artistic techniques are GPU reinterpretations of algorithms
 * catalogued by Dithering Studio (Apache-2.0); see THIRD_PARTY_NOTICES.md.
 */

export const VERTEX_SHADER = `#version 300 es
in vec2 a_position;
out vec2 v_uv;

void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}`;

export const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_texA;
uniform sampler2D u_texB;
uniform sampler2D u_overlay;
uniform vec2 u_resolution;
uniform vec2 u_sizeA;
uniform vec2 u_sizeB;
uniform vec2 u_overlaySize;
uniform float u_hasA;
uniform float u_hasB;
uniform float u_hasOverlay;
uniform float u_crossfader;
uniform float u_time;
uniform float u_audio;
uniform float u_low;
uniform float u_mid;
uniform float u_high;
uniform float u_peak;

uniform int u_ditherMode;
uniform float u_threshold;
uniform float u_pixelSize;
uniform int u_paletteCount;
uniform vec3 u_palette[16];
uniform float u_invert;
uniform float u_monochrome;
uniform float u_zoom;
uniform float u_audioZoom;
uniform float u_shake;
uniform float u_contrast;
uniform float u_brightness;
uniform float u_saturation;
uniform float u_rgbSplit;
uniform float u_glitch;
uniform float u_scanlines;
uniform float u_noise;
uniform float u_vignette;
uniform float u_feedback;

uniform float u_overlayEnabled;
uniform float u_overlayOpacity;
uniform float u_overlayScale;
uniform vec2 u_overlayPosition;
uniform float u_overlayNegative;
uniform float u_overlayMotion;

const float BAYER4[16] = float[16](
  0.0, 8.0, 2.0, 10.0,
  12.0, 4.0, 14.0, 6.0,
  3.0, 11.0, 1.0, 9.0,
  15.0, 7.0, 13.0, 5.0
);

const float BAYER8[64] = float[64](
  0.0, 48.0, 12.0, 60.0, 3.0, 51.0, 15.0, 63.0,
  32.0, 16.0, 44.0, 28.0, 35.0, 19.0, 47.0, 31.0,
  8.0, 56.0, 4.0, 52.0, 11.0, 59.0, 7.0, 55.0,
  40.0, 24.0, 36.0, 20.0, 43.0, 27.0, 39.0, 23.0,
  2.0, 50.0, 14.0, 62.0, 1.0, 49.0, 13.0, 61.0,
  34.0, 18.0, 46.0, 30.0, 33.0, 17.0, 45.0, 29.0,
  10.0, 58.0, 6.0, 54.0, 9.0, 57.0, 5.0, 53.0,
  42.0, 26.0, 38.0, 22.0, 41.0, 25.0, 37.0, 21.0
);

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float luminance(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec2 coverUv(vec2 uv, vec2 sourceSize) {
  float sourceAspect = sourceSize.x / max(1.0, sourceSize.y);
  float outputAspect = u_resolution.x / max(1.0, u_resolution.y);
  if (sourceAspect > outputAspect) {
    uv.x = (uv.x - 0.5) * (outputAspect / sourceAspect) + 0.5;
  } else {
    uv.y = (uv.y - 0.5) * (sourceAspect / outputAspect) + 0.5;
  }
  return uv;
}

vec2 performanceUv(vec2 uv) {
  float beat = u_audio * u_audioZoom + u_peak * min(0.06, u_audioZoom);
  float zoom = max(1.0, u_zoom + beat);
  uv = (uv - 0.5) / zoom + 0.5;

  float shakeEnergy = u_shake * (u_audio * 0.55 + u_peak * 0.8);
  vec2 shake = vec2(
    sin(u_time * 38.7 + u_high * 9.0),
    cos(u_time * 31.3 + u_mid * 7.0)
  ) * shakeEnergy * 0.012;
  uv += shake;

  float line = floor(uv.y * 52.0);
  float hit = step(0.82 - u_glitch * 0.35 - u_peak * 0.25, hash12(vec2(line, floor(u_time * 16.0))));
  uv.x += (hash12(vec2(line + 3.0, floor(u_time * 21.0))) - 0.5) * hit * u_glitch * (0.018 + u_audio * 0.035);
  return uv;
}

vec3 deckA(vec2 uv) {
  if (u_hasA < 0.5) return vec3(0.025);
  return texture(u_texA, coverUv(uv, u_sizeA)).rgb;
}

vec3 deckB(vec2 uv) {
  if (u_hasB < 0.5) return vec3(0.025);
  return texture(u_texB, coverUv(uv, u_sizeB)).rgb;
}

vec3 sourceColor(vec2 uv) {
  vec3 a = deckA(uv);
  vec3 b = deckB(uv);
  vec3 base = mix(a, b, smoothstep(0.0, 1.0, u_crossfader));

  float split = u_rgbSplit * (0.0015 + u_audio * 0.006 + u_peak * 0.008);
  if (split > 0.00001) {
    vec2 direction = vec2(1.0, sin(u_time * 3.1) * 0.2);
    vec3 left = mix(deckA(uv - direction * split), deckB(uv - direction * split), u_crossfader);
    vec3 right = mix(deckA(uv + direction * split), deckB(uv + direction * split), u_crossfader);
    base.r = right.r;
    base.b = left.b;
  }

  if (u_feedback > 0.001) {
    vec2 center = uv - 0.5;
    vec3 echo1 = mix(deckA(0.5 + center * 1.015), deckB(0.5 + center * 1.015), u_crossfader);
    vec3 echo2 = mix(deckA(0.5 + center * 1.035), deckB(0.5 + center * 1.035), u_crossfader);
    base = mix(base, max(echo1 * 0.68, echo2 * 0.44), u_feedback * 0.72);
  }
  return base;
}

vec3 tone(vec3 color) {
  color = (color - 0.5) * u_contrast + 0.5 + u_brightness;
  float luma = luminance(color);
  color = mix(vec3(luma), color, u_saturation);
  if (u_monochrome > 0.5) color = vec3(luma);
  return clamp(color, 0.0, 1.0);
}

vec3 nearestPalette(vec3 color) {
  if (u_paletteCount <= 0) return color;
  vec3 best = u_palette[0];
  float bestDistance = 999.0;
  for (int i = 0; i < 16; i++) {
    if (i < u_paletteCount) {
      vec3 delta = color - u_palette[i];
      float distanceSq = dot(delta, delta);
      if (distanceSq < bestDistance) {
        bestDistance = distanceSq;
        best = u_palette[i];
      }
    }
  }
  return best;
}

float bayer2(ivec2 p) {
  int index = (p.y & 1) * 2 + (p.x & 1);
  if (index == 0) return 0.125;
  if (index == 1) return 0.625;
  if (index == 2) return 0.875;
  return 0.375;
}

float bayer4(ivec2 p) {
  int x = p.x - (p.x / 4) * 4;
  int y = p.y - (p.y / 4) * 4;
  return (BAYER4[y * 4 + x] + 0.5) / 16.0;
}

float bayer8(ivec2 p) {
  int x = p.x - (p.x / 8) * 8;
  int y = p.y - (p.y / 8) * 8;
  return (BAYER8[y * 8 + x] + 0.5) / 64.0;
}

vec3 ditherColor(vec3 color, vec2 uv, float pixelSize) {
  float luma = luminance(color);
  ivec2 cell = ivec2(floor(gl_FragCoord.xy / pixelSize));
  float threshold = u_threshold;

  if (u_ditherMode == 1) {
    color = vec3(step(threshold, luma));
  } else if (u_ditherMode == 2) {
    color = vec3(step(clamp(threshold + bayer2(cell) - 0.5, 0.0, 1.0), luma));
  } else if (u_ditherMode == 3) {
    color = vec3(step(clamp(threshold + bayer4(cell) - 0.5, 0.0, 1.0), luma));
  } else if (u_ditherMode == 4) {
    color = vec3(step(clamp(threshold + bayer8(cell) - 0.5, 0.0, 1.0), luma));
  } else if (u_ditherMode == 5) {
    vec2 local = fract(gl_FragCoord.xy / max(3.0, pixelSize * 2.0)) - 0.5;
    float radius = sqrt(clamp(1.0 - luma, 0.0, 1.0)) * 0.68;
    color = vec3(step(length(local), radius));
  } else if (u_ditherMode == 6) {
    float randomThreshold = mix(threshold - 0.5, threshold + 0.5, hash12(vec2(cell)));
    color = vec3(step(randomThreshold, luma));
  } else if (u_ditherMode == 7) {
    float levels = max(2.0, floor(3.0 + (1.0 - threshold) * 7.0));
    color = floor(color * (levels - 1.0) + 0.5) / (levels - 1.0);
  } else if (u_ditherMode == 8) {
    vec2 grid = max(vec2(1.0), floor(u_resolution / max(4.0, pixelSize * 2.0)));
    vec2 local = fract(uv * grid);
    float density = floor(luma * 6.0);
    float glyph = 0.0;
    glyph += step(abs(local.x - 0.5), 0.07 + density * 0.018);
    glyph += step(abs(local.y - 0.5), 0.035 + density * 0.012);
    glyph += step(abs((local.x + local.y) - 1.0), 0.04) * step(2.5, density);
    color = vec3(step(0.5, glyph));
  } else if (u_ditherMode == 9) {
    float blue = hash12(vec2(float(cell.x) * 0.75487766 + float(cell.y) * 0.56984029, float(cell.y) * 0.438289));
    color = vec3(step(clamp(threshold + blue - 0.5, 0.0, 1.0), luma));
  } else if (u_ditherMode == 10) {
    vec2 texel = 1.0 / u_resolution * max(1.0, pixelSize);
    float gx = luminance(tone(sourceColor(performanceUv(uv + vec2(texel.x, 0.0))))) - luminance(tone(sourceColor(performanceUv(uv - vec2(texel.x, 0.0)))));
    float gy = luminance(tone(sourceColor(performanceUv(uv + vec2(0.0, texel.y))))) - luminance(tone(sourceColor(performanceUv(uv - vec2(0.0, texel.y)))));
    float edge = length(vec2(gx, gy));
    float grain = sin((gl_FragCoord.x + gl_FragCoord.y * 0.35) / max(1.0, pixelSize)) * 0.08;
    color = vec3(step(threshold - grain, luma - edge * 1.7));
  } else if (u_ditherMode == 11) {
    vec2 local = fract(gl_FragCoord.xy / max(3.0, pixelSize * 2.4)) - 0.5;
    vec2 offset = vec2(hash12(vec2(cell)) - 0.5, hash12(vec2(cell.yx + 17)) - 0.5) * 0.42;
    float radius = (1.0 - luma) * 0.68;
    color = vec3(step(length(local - offset), radius));
  }

  if (u_ditherMode > 0) color = nearestPalette(color);
  return color;
}

vec3 applyOverlay(vec3 color, vec2 uv) {
  if (u_hasOverlay < 0.5 || u_overlayEnabled < 0.5) return color;
  float motion = u_overlayMotion * u_audio;
  vec2 organicMotion = vec2(sin(u_time * 1.7), cos(u_time * 1.31)) * motion * 0.025;
  vec2 peakTremor = vec2(sin(u_time * 17.0), cos(u_time * 13.0)) * u_peak * u_overlayMotion * 0.035;
  vec2 position = u_overlayPosition + organicMotion + peakTremor;
  float scale = max(0.02, u_overlayScale * (1.0 + motion * 0.22 + u_peak * u_overlayMotion * 0.12));
  float overlayAspect = u_overlaySize.x / max(1.0, u_overlaySize.y);
  float outputAspect = u_resolution.x / max(1.0, u_resolution.y);
  float height = scale * outputAspect / overlayAspect;
  vec2 overlayUv = vec2((uv.x - position.x) / scale + 0.5, (uv.y - position.y) / height + 0.5);
  if (any(lessThan(overlayUv, vec2(0.0))) || any(greaterThan(overlayUv, vec2(1.0)))) return color;
  vec4 mark = texture(u_overlay, overlayUv);
  float mask = mark.a * u_overlayOpacity;
  if (u_overlayNegative > 0.5) return mix(color, vec3(1.0) - color, mask);
  return mix(color, mark.rgb, mask);
}

void main() {
  float px = max(1.0, u_pixelSize);
  vec2 grid = max(vec2(1.0), floor(u_resolution / px));
  vec2 pixelUv = u_ditherMode == 0 ? v_uv : (floor(v_uv * grid) + 0.5) / grid;
  vec2 uv = performanceUv(pixelUv);
  vec3 color = tone(sourceColor(uv));
  color = ditherColor(color, pixelUv, px);

  if (u_invert > 0.5) color = vec3(1.0) - color;

  float scan = sin(gl_FragCoord.y * 3.14159265) * 0.5 + 0.5;
  color *= 1.0 - u_scanlines * (0.07 + scan * 0.18);
  color += (hash12(gl_FragCoord.xy + floor(u_time * 24.0)) - 0.5) * u_noise * 0.22;

  vec2 centered = v_uv * 2.0 - 1.0;
  float vignette = smoothstep(1.25, 0.22, dot(centered, centered));
  color *= mix(1.0, vignette, u_vignette);
  color = applyOverlay(clamp(color, 0.0, 1.0), v_uv);
  outColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}`;

export const BLIT_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_blitTexture;

void main() {
  outColor = texture(u_blitTexture, v_uv);
}`;
