import type { ChaosModulation } from "@/lib/chaos";
import type { TonalMotion } from "@/lib/tonal-motion";
import type { MusicalTremor } from "@/lib/music-tremor";
import { AUDIO_JITTER_GLSL, VERTEX_SHADER } from "./shaders";

// Memory stays bounded: twelve half-resolution frames, plus one feedback frame.
const FRAMES = 12;
export const CHAOS_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp sampler2DArray;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_image;
uniform sampler2D u_feedback;
uniform sampler2DArray u_history;
uniform vec2 u_resolution;
uniform vec4 u_shape; // kaleidoscope, distortion, rotation, zoom
uniform vec4 u_color; // color, RGB split, inversion, pixels
uniform vec4 u_memory; // feedback, temporal, history layer, history ready
uniform float u_time;
uniform float u_strobe;
uniform vec4 u_tones; // tonal x, y, treble, reaction blend
uniform vec3 u_musicTremor;
uniform float u_tremorEnergy;
uniform float u_tremorRate;
uniform float u_tremorDistance;
uniform float u_jitterTime;
${AUDIO_JITTER_GLSL}
vec2 wrapUv(vec2 p) { return 1.0 - abs(mod(p, 2.0) - 1.0); }
void main() {
  vec2 uv = v_uv - audioJitter(u_jitterTime, u_tremorEnergy, 519.1, u_resolution, vec2(u_tremorRate, u_tremorDistance));
  if (u_color.w > 1.0) {
    vec2 grid = max(vec2(1.0), floor(u_resolution / u_color.w / 2.0) * 2.0 + 1.0);
    uv = (floor(uv * grid) + .5) / grid;
  }
  uv = wrapUv(uv);
  vec3 current = texture(u_image, uv).rgb;
  if (u_memory.w > .5 && u_memory.y > .01) {
    vec3 past = texture(u_history, vec3(uv, u_memory.z)).rgb;
    current = mix(current, past, min(.9, u_memory.y));
  }
  if (u_color.y > .001) {
    vec2 split = vec2(u_color.y * .045, 0.0);
    current.r = texture(u_image, wrapUv(uv + split)).r;
    current.b = texture(u_image, wrapUv(uv - split)).b;
  }
  current = mix(current, current.gbr, u_color.x * .65);
  current = mix(current, 1.0 - current, u_color.z);
  if (u_memory.w > .5 && u_memory.x > .01) {
    vec2 echoUv = (uv - .5) / 1.04 + .5;
    vec3 echo = texture(u_feedback, wrapUv(echoUv)).rgb;
    // Difference modulation makes the existing processed pixels drive recursion.
    vec3 interaction = mix(echo, abs(current - echo) * 1.5, u_shape.y * .45);
    current = mix(current, interaction, min(.82, u_memory.x));
  }
  current = mix(current, 1.0 - current, u_strobe);
  outColor = vec4(clamp(current, 0.0, 1.0), 1.0);
}`;

export class ChaosGpu {
  private program: WebGLProgram;
  private feedback: WebGLTexture;
  private history: WebGLTexture;
  private framebuffer: WebGLFramebuffer;
  private locations = new Map<string, WebGLUniformLocation | null>();
  private size = "";
  private width = 1;
  private height = 1;
  private cursor = 0;
  private count = 0;
  private nextCapture = 0;
  private feedbackReady = false;
  constructor(private gl: WebGL2RenderingContext) {
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX_SHADER], [gl.FRAGMENT_SHADER, CHAOS_FRAGMENT_SHADER]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "Shader Caos VJ");
      gl.attachShader(program, shader); gl.deleteShader(shader);
    }
    gl.bindAttribLocation(program, 0, "a_position"); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "Programa Caos VJ");
    this.program = program;
    this.feedback = gl.createTexture()!;
    this.history = gl.createTexture()!;
    this.framebuffer = gl.createFramebuffer()!;
  }
  reset() { this.count = 0; this.cursor = 0; this.nextCapture = 0; this.feedbackReady = false; }
  private location(name: string) {
    if (!this.locations.has(name)) this.locations.set(name, this.gl.getUniformLocation(this.program, name));
    return this.locations.get(name)!;
  }
  render(input: WebGLTexture, inputFramebuffer: WebGLFramebuffer, width: number, height: number, now: number, m: ChaosModulation, motion = .5, motionTime = now, tonal?: TonalMotion, reaction = 0, tremor?: MusicalTremor, tremorAmount = 0, tremorRate = 4, tremorDistance = .16) {
    const gl = this.gl;
    const key = `${width}:${height}`;
    if (key !== this.size) {
      this.size = key; this.reset();
      const scale = Math.min(.5, 960 / width, 540 / height);
      this.width = Math.max(1, Math.round(width * scale)); this.height = Math.max(1, Math.round(height * scale));
      for (const [target, texture] of [[gl.TEXTURE_2D, this.feedback], [gl.TEXTURE_2D_ARRAY, this.history]] as const) {
        gl.activeTexture(gl.TEXTURE5); gl.bindTexture(target, texture);
        gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (target === gl.TEXTURE_2D) gl.texImage2D(target, 0, gl.RGBA, this.width, this.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        else gl.texImage3D(target, 0, gl.RGBA8, this.width, this.height, FRAMES, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      }
    }
    // Save processed pixels rather than seeking the source videos for temporal FX.
    if (now >= this.nextCapture) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, inputFramebuffer);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.framebuffer);
      gl.framebufferTextureLayer(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.history, 0, this.cursor);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, this.width, this.height, gl.COLOR_BUFFER_BIT, gl.LINEAR);
      this.cursor = (this.cursor + 1) % FRAMES; this.count = Math.min(FRAMES, this.count + 1); this.nextCapture = now + 1 / 24;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, width, height); gl.useProgram(this.program);
    for (const [unit, target, texture, name] of [[0, gl.TEXTURE_2D, input, "u_image"], [5, gl.TEXTURE_2D, this.feedback, "u_feedback"], [6, gl.TEXTURE_2D_ARRAY, this.history, "u_history"]] as const) {
      gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target, texture); gl.uniform1i(this.location(name), unit);
    }
    const time = motionTime * (.15 + Math.min(1, Math.max(0, motion)) * 2.85);
    // Alternate short forward loops, reverse loops and two-frame stutters.
    const span = Math.max(1, this.count - 1);
    const phase = (time * (2 + m.temporal * 6)) % 1;
    const mode = Math.floor(time * .7) % 3;
    const age = mode === 0 ? Math.floor((1 - phase) * span)
      : mode === 1 ? Math.floor(phase * span)
      : Math.min(span, Math.floor(time * 8) % 2 * Math.ceil(span * .6));
    const layer = (this.cursor - 1 - age + FRAMES) % FRAMES;
    gl.uniform2f(this.location("u_resolution"), width, height);
    // This pass includes the protected foreground and all tracks. Spatial
    // deformation belongs to each opted-in track, never to the final image.
    gl.uniform4f(this.location("u_shape"), 0, m.distortion, m.rotation, m.zoom);
    gl.uniform4f(this.location("u_color"), m.color, m.rgbSplit, m.invert, m.pixelSize);
    gl.uniform4f(this.location("u_memory"), this.feedbackReady ? m.feedback : 0, m.temporal, layer, this.count > 1 ? 1 : 0);
    gl.uniform1f(this.location("u_time"), time); gl.uniform1f(this.location("u_strobe"), m.strobe);
    gl.uniform4f(this.location("u_tones"), tonal?.x ?? 0, tonal?.y ?? 0, tonal?.detail ?? 0, tonal ? reaction : 0);
    gl.uniform3f(this.location("u_musicTremor"), (tremor?.x ?? 0) * tremorAmount, (tremor?.y ?? 0) * tremorAmount, (tremor?.rotation ?? 0) * tremorAmount);
    gl.uniform1f(this.location("u_tremorEnergy"), (tremor?.energy ?? 0) * tremorAmount);
    gl.uniform1f(this.location("u_tremorRate"), tremorRate);
    gl.uniform1f(this.location("u_tremorDistance"), tremorDistance);
    gl.uniform1f(this.location("u_jitterTime"), now);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.feedback, 0);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, this.width, this.height, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    this.feedbackReady = true; gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  dispose() { this.gl.deleteProgram(this.program); this.gl.deleteTexture(this.feedback); this.gl.deleteTexture(this.history); this.gl.deleteFramebuffer(this.framebuffer); }
}
