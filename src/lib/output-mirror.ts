import { createOutputReadback } from "./output-pixels";
import type { AudioMeter, OutputSettings, VisualSettings } from "@/types";

const CHANNEL = "glitchr-output-mirror-v1";
const HEARTBEAT = 2_000;
const EXPIRY = 8_000;
const localPeer = () => new RTCPeerConnection({ iceServers: [] });

export interface MirrorSettings {
  safeArea: boolean;
  showHud: boolean;
  level: AudioMeter["level"];
  dither: VisualSettings["ditherMode"];
  crossfader: number;
}

type Message =
  | { type: "hello" | "close"; id: string }
  | { type: "direct" | "ack"; id: string }
  | { type: "frame"; id: string; sequence: number; width: number; height: number; pixels: Uint8ClampedArray<ArrayBuffer> }
  | { type: "offer" | "answer"; id: string; description: RTCSessionDescriptionInit }
  | { type: "ice"; id: string; candidate: RTCIceCandidateInit }
  | { type: "settings"; settings: MirrorSettings }
  | { type: "error"; id: string; message: string };

function negotiate(peer: RTCPeerConnection, channel: BroadcastChannel, id: string) {
  let candidates: RTCIceCandidateInit[] = [];
  peer.onicecandidate = event => {
    if (event.candidate && peer.signalingState !== "closed") {
      channel.postMessage({ type: "ice", id, candidate: event.candidate.toJSON() } satisfies Message);
    }
  };
  return {
    async description(description: RTCSessionDescriptionInit) {
      await peer.setRemoteDescription(description);
      const pending = candidates;
      candidates = [];
      for (const candidate of pending) await peer.addIceCandidate(candidate);
    },
    async candidate(candidate: RTCIceCandidateInit) {
      if (peer.remoteDescription) await peer.addIceCandidate(candidate);
      else candidates.push(candidate);
    },
  };
}

export function publishOutput(canvas: HTMLCanvasElement, settings: () => MirrorSettings) {
  const channel = new BroadcastChannel(CHANNEL);
  type Session = {
    id: string;
    peer: RTCPeerConnection;
    setup: ReturnType<typeof negotiate>;
    track: CanvasCaptureMediaStreamTrack;
    sender: RTCRtpSender;
    lastSeen: number;
    format?: string;
  };
  let session: Session | undefined;
  type Readback = ReturnType<typeof createOutputReadback>;
  let direct: { id: string; lastSeen: number; inFlight: number; sequence: number } | undefined;
  const readbacks: { reader: Readback; busy: boolean }[] = [];
  const closeDirect = () => {
    direct = undefined;
    for (const { reader } of readbacks.splice(0)) reader.dispose();
  };
  let lastSettings = "";
  let settingsAt = 0;

  const close = () => {
    session?.peer.close();
    session?.track.stop();
    session = undefined;
  };
  const fail = (id: string, error: unknown) => {
    if (session?.id !== id) return;
    close();
    channel.postMessage({ type: "error", id, message: String(error) } satisfies Message);
  };
  const start = async (id: string) => {
    close();
    let peer: RTCPeerConnection | undefined;
    let track: CanvasCaptureMediaStreamTrack | undefined;
    try {
      peer = localPeer();
      const stream = canvas.captureStream(0);
      track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
      track.contentHint = "detail";
      const sender = peer.addTrack(track, stream);
      const current = { id, peer, track, sender, setup: negotiate(peer, channel, id), lastSeen: performance.now() };
      session = current;
      const offer = await peer.createOffer();
      // Start above the internet-oriented default. This connection stays on
      // the same machine and otherwise opens a HD canvas at a low resolution.
      const bitrate = Math.round(Math.min(18_000, Math.max(4_000, canvas.width * canvas.height * 0.005)));
      if (offer.sdp) {
        const lines = offer.sdp.trimEnd().split(/\r?\n/);
        const payloads = lines.flatMap(line => /^a=rtpmap:(\d+) (?:VP8|VP9|H264|AV1)\//i.exec(line)?.[1] ?? []);
        for (const payload of payloads) {
          const prefix = `a=fmtp:${payload} `;
          const index = lines.findIndex(line => line.startsWith(prefix));
          if (index >= 0) lines[index] += `;x-google-start-bitrate=${bitrate}`;
          else lines.push(`${prefix}x-google-start-bitrate=${bitrate}`);
        }
        offer.sdp = lines.join("\r\n") + "\r\n";
      }
      await peer.setLocalDescription(offer);
      if (session !== current || !peer.localDescription) return;
      channel.postMessage({ type: "offer", id, description: peer.localDescription.toJSON() } satisfies Message);
    } catch (error) {
      peer?.close();
      track?.stop();
      if (session?.peer === peer) session = undefined;
      channel.postMessage({ type: "error", id, message: String(error) } satisfies Message);
    }
  };

  channel.onmessage = ({ data }: MessageEvent<Message>) => {
    if (data.type === "direct") {
      if (direct?.id !== data.id) {
        close();
        closeDirect();
        direct = { id: data.id, lastSeen: performance.now(), inFlight: 0, sequence: 0 };
      } else {
        direct.lastSeen = performance.now();
      }
      channel.postMessage({ type: "settings", settings: settings() } satisfies Message);
      return;
    }
    if ("id" in data && direct?.id === data.id) {
      if (data.type === "ack") direct.inFlight = Math.max(0, direct.inFlight - 1);
      if (data.type === "hello" || data.type === "close") closeDirect();
    }
    if (data.type === "hello") {
      closeDirect();
      if (session?.id === data.id) session.lastSeen = performance.now();
      else void start(data.id);
      channel.postMessage({ type: "settings", settings: settings() } satisfies Message);
      return;
    }
    const current = session;
    if (!current || !("id" in data) || data.id !== current.id) return;
    if (data.type === "close") close();
    if (data.type === "answer") void current.setup.description(data.description).catch(error => fail(current.id, error));
    if (data.type === "ice") void current.setup.candidate(data.candidate).catch(() => undefined);
  };
  const timer = window.setInterval(() => {
    if (session && performance.now() - session.lastSeen > EXPIRY) close();
    if (direct && performance.now() - direct.lastSeen > EXPIRY) closeDirect();
  }, HEARTBEAT);

  const publishSettings = () => {
    const now = performance.now();
    if (now - settingsAt < 125) return;
    settingsAt = now;
    const options = settings();
    const key = JSON.stringify(options);
    if (key !== lastSettings) {
      lastSettings = key;
      channel.postMessage({ type: "settings", settings: options } satisfies Message);
    }
  };

  return {
    frame(fps: OutputSettings["fps"]) {
      if (direct) {
        // Keep at most two frames in transit even if the display stops drawing.
        if (direct.inFlight >= 2) return;
        const current = direct;
        const failDirect = () => {
          closeDirect();
          channel.postMessage({ type: "error", id: current.id, message: "La copia directa no está disponible" } satisfies Message);
        };
        // Limit uncompressed transfer to Full HD. A larger canvas would move
        // multiple gigabytes per second through the cross-window message queue.
        if (canvas.width * canvas.height > 1920 * 1080) { failDirect(); return; }
        try {
          let slot = readbacks.find(entry => !entry.busy);
          if (!slot) {
            slot = { reader: createOutputReadback(canvas), busy: false };
            readbacks.push(slot);
          }
          const activeSlot = slot;
          const sequence = ++current.sequence;
          activeSlot.busy = true;
          current.inFlight++;
          activeSlot.reader.capture((width, height, pixels) => {
            activeSlot.busy = false;
            if (direct !== current) return;
            try {
              channel.postMessage({ type: "frame", id: current.id, sequence, width, height, pixels } satisfies Message);
              publishSettings();
            } catch { failDirect(); }
          }, failDirect);
        } catch { failDirect(); }
        return;
      }
      const current = session;
      if (!current || current.peer.connectionState !== "connected") return;
      const format = `${canvas.width}x${canvas.height}@${fps}`;
      if (format !== current.format) {
        current.format = format;
        const parameters = current.sender.getParameters();
        if (parameters.encodings.length) {
          parameters.encodings[0].maxFramerate = fps;
          parameters.encodings[0].maxBitrate = Math.min(45_000_000, Math.max(4_000_000, canvas.width * canvas.height * fps * 0.18));
          parameters.encodings[0].scaleResolutionDownBy = 1;
          parameters.degradationPreference = "maintain-resolution";
          void current.sender.setParameters(parameters).catch(() => undefined);
        }
      }
      current.track.requestFrame();
      publishSettings();
    },
    dispose() {
      clearInterval(timer);
      closeDirect();
      close();
      channel.close();
    },
  };
}

export function receiveOutput(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  onSettings: (settings: MirrorSettings) => void,
  onStatus: (message: string | null) => void,
  onDirect: (active: boolean) => void,
) {
  const channel = new BroadcastChannel(CHANNEL);
  const context = canvas.getContext("2d", { alpha: false });
  let direct = Boolean(context);
  let latestSequence = 0;
  let id = crypto.randomUUID();
  let peer: RTCPeerConnection | undefined;
  let setup: ReturnType<typeof negotiate> | undefined;
  let pending: RTCIceCandidateInit[] = [];
  const reset = () => {
    channel.postMessage({ type: "close", id } satisfies Message);
    peer?.close();
    peer = setup = undefined;
    pending = [];
    video.srcObject = null;
    onDirect(false);
    id = crypto.randomUUID();
  };
  const hello = () => channel.postMessage({ type: direct ? "direct" : "hello", id } satisfies Message);
  let lastPlaying = performance.now();
  const frame = () => { lastPlaying = performance.now(); onStatus(null); };
  video.addEventListener("playing", frame);
  video.addEventListener("timeupdate", frame);
  const timer = window.setInterval(() => {
    if (performance.now() - lastPlaying > (direct ? 3_000 : EXPIRY)) {
      direct = false;
      reset();
      lastPlaying = performance.now();
      onStatus("Reconectando con la vista previa…");
    }
    hello();
  }, HEARTBEAT);

  const offer = async (description: RTCSessionDescriptionInit, request: string) => {
    const current = localPeer();
    peer = current;
    const connection = negotiate(current, channel, request);
    setup = connection;
    current.ontrack = event => {
      if (peer !== current) return;
      if ("jitterBufferTarget" in event.receiver) event.receiver.jitterBufferTarget = 25;
      video.srcObject = new MediaStream([event.track]);
      void video.play().catch(() => {
        if (peer === current) onStatus("Haz clic en el video para reanudar la salida");
      });
    };
    await connection.description(description);
    for (const candidate of pending.splice(0)) await connection.candidate(candidate).catch(() => undefined);
    await current.setLocalDescription(await current.createAnswer());
    if (peer === current && current.localDescription) {
      channel.postMessage({ type: "answer", id: request, description: current.localDescription.toJSON() } satisfies Message);
    }
  };
  channel.onmessage = ({ data }: MessageEvent<Message>) => {
    if (data.type === "settings") onSettings(data.settings);
    if (data.type === "frame") {
      try {
        if (data.id !== id || !direct || !context) return;
        channel.postMessage({ type: "ack", id } satisfies Message);
        if (data.sequence <= latestSequence) return;
        latestSequence = data.sequence;
        if (canvas.width !== data.width || canvas.height !== data.height) {
          canvas.width = data.width;
          canvas.height = data.height;
        }
        context.putImageData(new ImageData(data.pixels, data.width, data.height), 0, 0);
        onDirect(true);
        lastPlaying = performance.now();
        onStatus(null);
      } catch {
        direct = false;
        reset();
        hello();
      }
      return;
    }
    if (!("id" in data) || data.id !== id) return;
    if (data.type === "offer" && !peer) void offer(data.description, id).catch(error => {
      if (id !== data.id) return;
      onStatus(`No se pudo conectar la salida: ${String(error)}`);
      reset();
    });
    if (data.type === "ice") {
      if (setup) void setup.candidate(data.candidate).catch(() => undefined);
      else pending.push(data.candidate);
    }
    if (data.type === "error") {
      if (direct) {
        direct = false;
        reset();
        hello();
      } else onStatus(data.message);
    }
  };
  // An unreadable structured-clone message must not leave the receiver stalled.
  channel.onmessageerror = () => {
    if (!direct) return;
    direct = false;
    reset();
    hello();
  };
  hello();
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearInterval(timer);
    window.removeEventListener("pagehide", dispose);
    video.removeEventListener("playing", frame);
    video.removeEventListener("timeupdate", frame);
    reset();
    channel.close();
  };
  window.addEventListener("pagehide", dispose, { once: true });
  return dispose;
}
