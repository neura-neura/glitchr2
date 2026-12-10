/** Read the final framebuffer asynchronously so projection never waits on the GPU. */
export function createOutputReadback(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl2");
  if (!gl) throw new Error("No se pudo acceder al lienzo de la vista previa");
  const buffer = gl.createBuffer();
  if (!buffer) throw new Error("No se pudo crear el búfer de salida");
  let fence: WebGLSync | null = null;
  let timer = 0;
  let bytes = new Uint8ClampedArray(0);

  return {
    capture(deliver: (width: number, height: number, pixels: Uint8ClampedArray<ArrayBuffer>) => void, fail: () => void) {
      const { width, height } = canvas;
      const size = width * height * 4;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      if (bytes.length !== size) {
        bytes = new Uint8ClampedArray(size);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_COPY);
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.flush();
      if (!fence) { fail(); return; }
      const poll = () => {
        if (!fence) return;
        const status = gl.clientWaitSync(fence, 0, 0);
        if (status === gl.TIMEOUT_EXPIRED) {
          timer = window.setTimeout(poll, 1);
          return;
        }
        gl.deleteSync(fence);
        fence = null;
        if (status === gl.WAIT_FAILED) { fail(); return; }
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, bytes);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        deliver(width, height, bytes);
      };
      timer = window.setTimeout(poll, 0);
    },
    dispose() {
      clearTimeout(timer);
      if (fence) gl.deleteSync(fence);
      fence = null;
      gl.deleteBuffer(buffer);
    },
  };
}
