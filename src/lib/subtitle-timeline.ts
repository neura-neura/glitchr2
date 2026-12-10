import type { SubtitleClock, SubtitleCue, SubtitleSettings, SubtitleTransition } from "@/types";

export const MAX_SUBTITLE_DURATION = 7_200;
export const MIN_SUBTITLE_DURATION = 1;

export const DEFAULT_SUBTITLE_SETTINGS: SubtitleSettings = {
  enabled: false,
  duration: 30,
  cues: [],
};

const transitions = new Set<SubtitleTransition>(["none", "fade", "slide", "typewriter"]);
const validColor = (value: string) => /^(#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8})$/i.test(value);
const finiteOr = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const normalizeDuration = (duration: unknown) =>
  clamp(finiteOr(duration, DEFAULT_SUBTITLE_SETTINGS.duration), MIN_SUBTITLE_DURATION, MAX_SUBTITLE_DURATION);

export const normalizeSubtitleCue = (
  cue: Partial<SubtitleCue>,
  duration = DEFAULT_SUBTITLE_SETTINGS.duration,
  fallbackId = "subtitle",
): SubtitleCue => {
  const boundedDuration = normalizeDuration(duration);
  const start = clamp(finiteOr(cue.start, 0), 0, boundedDuration - 0.05);
  const end = clamp(finiteOr(cue.end, Math.min(boundedDuration, start + 3)), start + 0.05, boundedDuration);
  const transition = typeof cue.transition === "string" && transitions.has(cue.transition as SubtitleTransition)
    ? cue.transition as SubtitleTransition
    : "none";

  return {
    id: typeof cue.id === "string" && cue.id ? cue.id : fallbackId,
    text: typeof cue.text === "string" ? cue.text.slice(0, 4_000) : "Nuevo subtítulo",
    start,
    end,
    fontFamily: typeof cue.fontFamily === "string" && cue.fontFamily.trim() ? cue.fontFamily.slice(0, 120) : "Arial",
    fontSize: clamp(finiteOr(cue.fontSize, 5), 1, 30),
    color: typeof cue.color === "string" && validColor(cue.color) ? cue.color : "#ffffff",
    x: clamp(finiteOr(cue.x, 0.5), 0, 1),
    y: clamp(finiteOr(cue.y, 0.82), 0, 1),
    transition,
  };
};

const parseSrtTime = (value: string): number | null => {
  const match = value.trim().match(/^(\d{2,}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!match) return null;
  const [, hours, minutes, seconds, milliseconds] = match;
  return Number(hours) * 3_600 + Number(minutes) * 60 + Number(seconds) + Number(milliseconds.padEnd(3, "0")) / 1_000;
};

/** Parse SubRip text into editable cues, retaining caption text and timing. */
export const parseSrt = (source: string): SubtitleCue[] => {
  const normalizedSource = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const blocks = normalizedSource.trim().split(/\n\s*\n/);
  const cues: SubtitleCue[] = [];

  for (const [blockIndex, block] of blocks.entries()) {
    const lines = block.split("\n");
    const timeIndex = lines.findIndex((line) => line.includes("-->"));
    if (timeIndex < 0) continue;
    const [rawStart, rawEnd] = lines[timeIndex].split("-->").map((part) => part.trim().split(/\s+/)[0]);
    const start = parseSrtTime(rawStart ?? "");
    const end = parseSrtTime(rawEnd ?? "");
    if (start === null || end === null || end <= start) continue;
    const text = lines.slice(timeIndex + 1).join("\n").trim();
    if (!text) continue;
    const index = /^\d+$/.test(lines[0]?.trim() ?? "") ? lines[0].trim() : `${blockIndex + 1}`;
    cues.push(normalizeSubtitleCue({ id: `srt-${index}`, text, start, end }, Math.max(end, DEFAULT_SUBTITLE_SETTINGS.duration), `srt-${index}`));
  }

  return cues.sort((left, right) => left.start - right.start);
};

const formatSrtTime = (time: number) => {
  const milliseconds = Math.max(0, Math.round(time * 1_000));
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor(milliseconds / 60_000) % 60;
  const seconds = Math.floor(milliseconds / 1_000) % 60;
  const remainder = milliseconds % 1_000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(remainder).padStart(3, "0")}`;
};

/** Export cues as standard SubRip, preserving multi-line caption text. */
export const exportSrt = (cues: SubtitleCue[]): string => [...cues]
  .filter((cue) => Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start && cue.text.trim())
  .sort((left, right) => left.start - right.start)
  .map((cue, index) => `${index + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${cue.text.trim()}`)
  .join("\n\n");

export const normalizeSubtitleSettings = (settings: Partial<SubtitleSettings> | null | undefined): SubtitleSettings => {
  const duration = normalizeDuration(settings?.duration);
  const cues = Array.isArray(settings?.cues)
    ? settings.cues.slice(0, 500).map((cue, index) => normalizeSubtitleCue(cue, duration, `subtitle-${index + 1}`))
    : [];
  return {
    enabled: typeof settings?.enabled === "boolean" ? settings.enabled : DEFAULT_SUBTITLE_SETTINGS.enabled,
    duration,
    cues,
  };
};

/** Derive the live timeline position without writing on each animation frame. */
export const subtitleTimeAt = (clock: SubtitleClock, nowMs: number, duration: number): number => {
  const maxTime = normalizeDuration(duration);
  const anchoredTime = clamp(finiteOr(clock.time, 0), 0, maxTime);
  if (!clock.playing) return anchoredTime;
  const elapsed = Math.max(0, finiteOr(nowMs, clock.updatedAtMs) - finiteOr(clock.updatedAtMs, 0)) / 1_000;
  return clamp(anchoredTime + elapsed, 0, maxTime);
};

interface DrawableSubtitle {
  cue: SubtitleCue;
  text: string;
  opacity: number;
  offsetY: number;
}

const clamp01 = (value: number) => clamp(value, 0, 1);
const smoothstep = (value: number) => {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
};

const drawableSubtitles = (settings: SubtitleSettings, time: number, height: number): DrawableSubtitle[] => {
  if (!settings.enabled || !Number.isFinite(time)) return [];

  return settings.cues.flatMap((cue) => {
    if (cue.start > time || time >= cue.end || cue.end <= cue.start) return [];

    const elapsed = time - cue.start;
    const remaining = cue.end - time;
    const cueDuration = cue.end - cue.start;
    const transitionWindow = Math.min(0.35, cueDuration / 2);
    let text = cue.text;
    let opacity = 1;
    let offsetY = 0;

    if (cue.transition === "fade") {
      opacity = Math.min(1, elapsed / transitionWindow, remaining / transitionWindow);
    } else if (cue.transition === "slide") {
      const entering = smoothstep(elapsed / 0.28);
      const leaving = smoothstep(remaining / 0.28);
      offsetY = ((1 - entering) - (1 - leaving)) * height * 0.035;
    } else if (cue.transition === "typewriter") {
      const characters = Array.from(cue.text);
      const visibleCount = Math.min(characters.length, Math.floor(elapsed * 36));
      text = characters.slice(0, visibleCount).join("");
      if (!text) return [];
    }

    return [{ cue, text, opacity: clamp01(opacity), offsetY }];
  });
};

const rounded = (value: number) => Math.round(value * 1_000) / 1_000;

/** Stable for static cues and changes only when the rendered subtitle frame changes. */
export const getSubtitleFrameSignature = (
  settings: SubtitleSettings,
  time: number,
  width: number,
  height: number,
): string => {
  const safeWidth = Math.max(0, Math.floor(finiteOr(width, 0)));
  const safeHeight = Math.max(0, Math.floor(finiteOr(height, 0)));
  const drawable = drawableSubtitles(settings, time, safeHeight);
  const frame = drawable.map(({ cue, text, opacity, offsetY }) => ({
    id: cue.id,
    text,
    fontFamily: cue.fontFamily,
    fontSize: cue.fontSize,
    color: cue.color,
    x: cue.x,
    y: cue.y,
    opacity: rounded(opacity),
    offsetY: rounded(offsetY),
  }));
  return JSON.stringify([safeWidth, safeHeight, frame]);
};

const wrapText = (context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] => {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push("");
      continue;
    }
    let line = words[0];
    for (const word of words.slice(1)) {
      const candidate = `${line} ${word}`;
      if (context.measureText(candidate).width <= maxWidth) {
        line = candidate;
      } else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
};

const canvasFontFamily = (fontFamily: string) => `"${fontFamily.replace(/["\\]/g, "\\$&")}", sans-serif`;
const lastSignatureByContext = new WeakMap<CanvasRenderingContext2D, string>();

/**
 * Draw active subtitles onto a transparent, output-sized canvas. The returned
 * signature can be used by the compositor to avoid uploading an unchanged frame.
 */
export const drawSubtitleFrame = (
  context: CanvasRenderingContext2D,
  settings: SubtitleSettings,
  time: number,
  width: number,
  height: number,
): string => {
  const signature = getSubtitleFrameSignature(settings, time, width, height);
  if (lastSignatureByContext.get(context) === signature) return signature;
  lastSignatureByContext.set(context, signature);

  const safeWidth = Math.max(0, Math.floor(finiteOr(width, 0)));
  const safeHeight = Math.max(0, Math.floor(finiteOr(height, 0)));
  const drawable = drawableSubtitles(settings, time, safeHeight);

  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, safeWidth, safeHeight);
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.lineJoin = "round";

  for (const { cue, text, opacity, offsetY } of drawable) {
    if (!text) continue;
    const fontSize = Math.max(1, safeHeight * cue.fontSize / 100);
    context.font = `${fontSize}px ${canvasFontFamily(cue.fontFamily)}`;
    const lines = wrapText(context, text, safeWidth * 0.9);
    const lineHeight = fontSize * 1.2;
    const centerY = cue.y * safeHeight + offsetY;
    const firstY = centerY - (lines.length - 1) * lineHeight / 2;

    context.globalAlpha = opacity;
    context.lineWidth = Math.max(1, fontSize * 0.12);
    context.strokeStyle = "rgba(0, 0, 0, 0.82)";
    context.fillStyle = cue.color;
    lines.forEach((line, index) => {
      const y = firstY + index * lineHeight;
      context.strokeText(line, cue.x * safeWidth, y, safeWidth * 0.9);
      context.fillText(line, cue.x * safeWidth, y, safeWidth * 0.9);
    });
  }

  context.restore();
  return signature;
};
