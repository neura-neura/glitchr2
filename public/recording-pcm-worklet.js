// Runs on the audio rendering thread, independently of VJ rendering/UI work.
class RecordingPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = sampleRate * 2;
    this.left = new Float32Array(this.capacity);
    this.right = new Float32Array(this.capacity);
    this.read = 0;
    this.write = 0;
    this.count = 0;
    this.started = false;
    this.debt = 0;
    this.dropped = 0;
    this.underrun = 0;
    this.reportFrames = 0;
    this.port.onmessage = ({ data }) => {
      if (!(data.samples instanceof Int16Array) || data.sampleRate !== sampleRate) return;
      const channels = data.channels;
      if (!Number.isInteger(channels) || channels < 1) return;
      const frames = Math.floor(data.samples.length / channels);
      // Late packets belong to silence already emitted: never stretch the song
      // by replaying them later or changing its playback rate.
      const skip = Math.min(this.debt, frames);
      this.debt -= skip;
      this.dropped += skip;
      for (let frame = skip; frame < frames; frame++) {
        if (this.count === this.capacity) {
          this.read = (this.read + 1) % this.capacity;
          this.count--;
          this.dropped++;
        }
        this.left[this.write] = data.samples[frame * channels] / 32768;
        this.right[this.write] = data.samples[frame * channels + (channels > 1 ? 1 : 0)] / 32768;
        this.write = (this.write + 1) % this.capacity;
        this.count++;
      }
    };
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output?.length) return true;
    const frames = output[0].length;
    // Absorb packet delivery jitter before starting; no resampling or variable speed.
    if (!this.started && this.count >= Math.ceil(sampleRate * 0.2)) this.started = true;
    const available = this.started ? Math.min(frames, this.count) : 0;
    for (let frame = 0; frame < frames; frame++) {
      for (let channel = 0; channel < output.length; channel++) {
        output[channel][frame] = frame < available
          ? (channel === 0 ? this.left[this.read] : this.right[this.read]) : 0;
      }
      if (frame < available) this.read = (this.read + 1) % this.capacity;
    }
    this.count -= available;
    if (this.started) {
      this.debt += frames - available;
      this.underrun += frames - available;
    }
    this.reportFrames += frames;
    if (this.reportFrames >= sampleRate) {
      this.reportFrames = 0;
      this.port.postMessage({ queuedFrames: this.count, droppedFrames: this.dropped, underrunFrames: this.underrun });
    }
    return true;
  }
}

registerProcessor("recording-pcm", RecordingPcmProcessor);
