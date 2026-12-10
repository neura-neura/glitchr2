import type { OutputSettings } from "@/types";

export function recordingAudioSource(output: Pick<OutputSettings, "recordAudioSource" | "recordSystemAudio">) {
  if (["song", "system", "silence"].includes(output.recordAudioSource ?? "")) return output.recordAudioSource!;
  return output.recordSystemAudio ? "system" : "silence";
}
