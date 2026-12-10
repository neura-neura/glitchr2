const HISTORY_FRAMES = 12;
const HISTORY_FPS = 30;

/** A short rolling copy of the finished mix, held still while it is replayed. */
export class StutterBuffer {
  private readonly framebuffer: WebGLFramebuffer;
  private readonly textures: WebGLTexture[] = [];
  private width = 0;
  private height = 0;
  private next = 0;
  private count = 0;
  private lastFrame = -Infinity;
  private pressedAt: number | null = null;
  private phase = 0;
  private rate = 4;
  private active = false;

  constructor(private readonly gl: WebGL2RenderingContext) {
    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) throw new Error("No se pudo crear el búfer de Trabar");
    this.framebuffer = framebuffer;
  }

  set(active: boolean, repetitionsPerSecond: number) {
    if (this.active !== active) {
      this.pressedAt = null;
      this.phase = 0;
      if (!active) {
        this.count = 0;
        this.lastFrame = -Infinity;
      }
    }
    this.active = active;
    this.rate = repetitionsPerSecond;
  }

  draw(width: number, height: number, time: number) {
    const { gl } = this;
    const scale = Math.min(1, 960 / width, 540 / height);
    const frameWidth = Math.max(1, Math.round(width * scale));
    const frameHeight = Math.max(1, Math.round(height * scale));
    if (this.width !== frameWidth || this.height !== frameHeight) {
      this.textures.splice(0).forEach(texture => gl.deleteTexture(texture));
      this.width = frameWidth;
      this.height = frameHeight;
      this.next = 0;
      this.count = 0;
      this.lastFrame = -Infinity;
    }
    if (this.active && this.count > 0) {
      this.phase = (this.phase + Math.max(0, time - (this.pressedAt ?? time)) * this.rate) % 1;
      this.pressedAt = time;
      const index = (this.next + HISTORY_FRAMES - this.count + Math.floor(this.phase * this.count)) % HISTORY_FRAMES;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.framebuffer);
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.textures[index], 0);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, frameWidth, frameHeight, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    } else if (time - this.lastFrame + 0.0005 >= 1 / HISTORY_FPS) {
      let target = this.textures[this.next];
      if (!target) {
        target = gl.createTexture()!;
        this.textures[this.next] = target;
        gl.bindTexture(gl.TEXTURE_2D, target);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, frameWidth, frameHeight);
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.framebuffer);
      gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, frameWidth, frameHeight, gl.COLOR_BUFFER_BIT, gl.LINEAR);
      this.next = (this.next + 1) % HISTORY_FRAMES;
      this.count = Math.min(this.count + 1, HISTORY_FRAMES);
      this.lastFrame = time;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  dispose() {
    this.textures.forEach(texture => this.gl.deleteTexture(texture));
    this.gl.deleteFramebuffer(this.framebuffer);
  }
}
