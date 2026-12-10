import { ALL_FORMATS, AudioBufferSink, EncodedPacketSink, EncodedVideoPacketSource, Input } from "mediabunny";
import { audioSlice, createExportAudio, createWebmOutput, decodeSong, EXPORT_CACHE, openCachedSource } from "./export-media";

export type RecordingSound =
  | { kind: "system"; skipSeconds: number }
  | { kind: "song"; path: string; loop: boolean };

export async function muxRecordedAudio(id: string, destination: string, duration: number, sound: RecordingSound) {
  const recording = await openCachedSource(`${EXPORT_CACHE}/${id}.webm`);
  const video = new Input({ source: recording.source, formats: ALL_FORMATS });
  let audio: Input | undefined;
  let capture: Awaited<ReturnType<typeof openCachedSource>> | undefined;
  let target: Awaited<ReturnType<typeof createWebmOutput>> | undefined;
  try {
    const track = await video.getPrimaryVideoTrack();
    const codec = await track?.getCodec();
    const config = await track?.getDecoderConfig();
    if (!track || !config || (codec !== "vp8" && codec !== "vp9" && codec !== "av1")) {
      throw new Error("No se pudo leer el video temporal");
    }
    const song = sound.kind === "song" ? await decodeSong(sound.path) : undefined;
    let audioTrack = null;
    if (sound.kind === "system") {
      capture = await openCachedSource(`${EXPORT_CACHE}/${id}.wav`);
      audio = new Input({ source: capture.source, formats: ALL_FORMATS });
      audioTrack = await audio.getPrimaryAudioTrack();
    }
    const start = await track.getFirstTimestamp();
    const clipDuration = duration > 0 ? duration : await track.computeDuration() - start;
    target = await createWebmOutput(destination);
    const { output } = target;
    const picture = new EncodedVideoPacketSource(codec);
    const soundtrack = createExportAudio();
    output.addVideoTrack(picture);
    output.addAudioTrack(soundtrack);
    await output.start();

    const writeVideo = async () => {
      let previous = -0.001;
      for await (const packet of new EncodedPacketSink(track).packets()) {
        const timestamp = Math.max(previous + 0.001, packet.timestamp - start);
        await picture.add(packet.clone({ timestamp }), { decoderConfig: config });
        previous = timestamp;
      }
      picture.close();
    };
    const writeAudio = async () => {
      const rate = audioTrack ? await audioTrack.getSampleRate() : 48_000;
      const channels = song ? Math.min(song.numberOfChannels, 2) : 2;
      const length = Math.max(1, Math.round(clipDuration * rate));
      let written = 0;
      const add = async (buffer: AudioBuffer) => {
        await soundtrack.add(buffer);
        written += buffer.length;
      };
      if (sound.kind === "song" && song) {
        while (written < length) await add(audioSlice(song, written, Math.min(rate, length - written), sound.loop));
      } else if (sound.kind === "system" && audioTrack) {
        let skip = Math.max(0, Math.round(sound.skipSeconds * rate));
        for await (const { buffer } of new AudioBufferSink(audioTrack).buffers()) {
          const offset = Math.min(skip, buffer.length);
          skip -= offset;
          const count = Math.min(length - written, buffer.length - offset);
          if (count > 0) await add(audioSlice(buffer, offset, count));
          if (written >= length) break;
        }
      }
      while (written < length) {
        await add(new AudioBuffer({ length: Math.min(rate, length - written), sampleRate: rate, numberOfChannels: channels }));
      }
      soundtrack.close();
    };
    const tasks = [writeVideo(), writeAudio()];
    try {
      await Promise.all(tasks);
      await target.save("grabacion.webm");
    } catch (error) {
      await output.cancel().catch(() => undefined);
      await Promise.allSettled(tasks);
      throw error;
    }
  } finally {
    video.dispose();
    audio?.dispose();
    await Promise.allSettled([recording.close(), capture?.close(), target?.dispose()]);
  }
}
