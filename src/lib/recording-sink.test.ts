import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRecordingSink, exportRecordingRecovery, listRecordingRecoveries } from "@/lib/recording-sink";

const { fs, dialogs, invoke } = vi.hoisted(() => ({
  invoke: vi.fn(),
  fs: {
    copyFile: vi.fn(),
    mkdir: vi.fn(),
    open: vi.fn(),
    readDir: vi.fn(),
    readTextFile: vi.fn(),
    writeTextFile: vi.fn(),
    remove: vi.fn(),
    stat: vi.fn(),
  },
  dialogs: { save: vi.fn() },
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { AppCache: 16 },
  copyFile: fs.copyFile,
  mkdir: fs.mkdir,
  open: fs.open,
  readDir: fs.readDir,
  readTextFile: fs.readTextFile,
  writeTextFile: fs.writeTextFile,
  remove: fs.remove,
  stat: fs.stat,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: dialogs.save }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

describe("recording sink", () => {
  let fileHandle: { write: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    fileHandle = { write: vi.fn(async (bytes: Uint8Array) => bytes.byteLength), close: vi.fn() };
    fs.open.mockResolvedValue(fileHandle);
    fs.mkdir.mockResolvedValue(undefined);
    fs.remove.mockResolvedValue(undefined);
    fs.copyFile.mockResolvedValue(undefined);
    fs.readDir.mockResolvedValue([]);
    fs.readTextFile.mockRejectedValue(new Error("Missing metadata"));
    fs.writeTextFile.mockResolvedValue(undefined);
    fs.stat.mockResolvedValue({ size: 0, mtime: new Date() });
    dialogs.save.mockResolvedValue(null);
  });

  it("streams long recordings in ordered disk writes without keeping completed chunks", async () => {
    const sink = await createRecordingSink();
    const chunkBytes = new Uint8Array(32 * 1024);

    for (let index = 0; index < 120; index += 1) {
      await sink.append(new Blob([chunkBytes]));
    }
    const recovery = await sink.preserve("glitchr-long.webm");

    expect(fileHandle.write).toHaveBeenCalledTimes(120);
    expect(fileHandle.write.mock.calls.every(([bytes]) => bytes.byteLength === chunkBytes.byteLength)).toBe(true);
    expect(fileHandle.close).toHaveBeenCalledOnce();
    expect(recovery).toMatchObject({ suggestedName: "glitchr-long.webm", sizeBytes: 120 * chunkBytes.byteLength });
    expect("blob" in (recovery ?? {})).toBe(false);
  });

  it("caps pending native chunks and preserves the written portion", async () => {
    let releaseFirstWrite!: () => void;
    let firstWriteStarted!: () => void;
    const writeStarted = new Promise<void>((resolve) => { firstWriteStarted = resolve; });
    const blocked = new Promise<void>((resolve) => { releaseFirstWrite = resolve; });
    fileHandle.write.mockImplementationOnce(async (bytes: Uint8Array) => {
      firstWriteStarted();
      await blocked;
      return bytes.byteLength;
    });

    const sink = await createRecordingSink();
    const largeChunk = new Blob([new Uint8Array(8 * 1024 * 1024)]);
    const first = sink.append(largeChunk);
    await writeStarted;
    const second = sink.append(largeChunk);
    await expect(sink.append(new Blob([new Uint8Array([1])]))).rejects.toThrow("no alcanza el ritmo");

    releaseFirstWrite();
    await Promise.all([first, second]);
    const recovery = await sink.preserve("glitchr-partial.webm");
    expect(recovery?.sizeBytes).toBe(16 * 1024 * 1024);
    expect(fileHandle.close).toHaveBeenCalledOnce();
  });

  it("loops on partial file writes and copies a finished cache file to the save-dialog destination", async () => {
    fileHandle.write
      .mockResolvedValueOnce(2)
      .mockImplementationOnce(async (bytes: Uint8Array) => bytes.byteLength);
    dialogs.save.mockResolvedValue("C:/Users/test/Videos/glitchr.webm");
    const sink = await createRecordingSink();

    await sink.append(new Blob([new Uint8Array([1, 2, 3, 4, 5])]));
    const result = await sink.finish("glitchr.webm",58000);
    expect(invoke).toHaveBeenCalledWith('finalize_recording',{id:sink.id,durationMs:58000});

    expect(fileHandle.write).toHaveBeenCalledTimes(2);
    expect(fileHandle.write.mock.calls[1]?.[0]).toHaveLength(3);
    expect(fs.copyFile).toHaveBeenCalledWith(expect.stringMatching(/^glitchr-recordings\/recording-.+\.webm$/), "C:/Users/test/Videos/glitchr.webm", { fromPathBaseDir: 16 });
    expect(fs.remove).toHaveBeenCalledOnce();
    expect(result).toEqual({ saved: true, recovery: null });
  });

  it("lists retained native clips and keeps them when recovery export is canceled", async () => {
    const id = `recording-${Date.now()}-recoverable`;
    fs.readDir.mockResolvedValue([{ name: `${id}.webm`, isFile: true }]);
    fs.stat.mockResolvedValue({ size: 4096, mtime: new Date(1234) });

    const recoveries = await listRecordingRecoveries();
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]).toMatchObject({ id, sizeBytes: 4096, savedAt: 1234 });
    expect(await exportRecordingRecovery(id)).toBe(false);
    expect(fs.remove).not.toHaveBeenCalled();
  });
  it("preserves the separate soundtrack and timing when the save dialog is canceled", async () => {
    const sink = await createRecordingSink();
    sink.setSound?.({ kind: "system", skipSeconds: 0.25 });
    await sink.append(new Blob([new Uint8Array([1, 2, 3])]));
    expect((await sink.finish("clip.webm", 2000)).recovery?.id).toBe(sink.id);
    expect(fs.writeTextFile).toHaveBeenCalledWith(
      `glitchr-recordings/${sink.id}.json`,
      JSON.stringify({ sound: { kind: "system", skipSeconds: 0.25 }, durationMs: 2000 }),
      { baseDir: 16 },
    );
    expect(fs.remove).not.toHaveBeenCalled();
  });
  it('retains original data if container finalization fails',async()=>{
    const sink=await createRecordingSink();await sink.append(new Blob([new Uint8Array([1,2,3])]));
    dialogs.save.mockResolvedValue('clip.webm');invoke.mockRejectedValueOnce(new Error('Invalid WebM'));
    await expect(sink.finish('clip.webm',1000)).rejects.toThrow('Invalid WebM');
    expect(fs.copyFile).not.toHaveBeenCalled();expect(fs.remove).not.toHaveBeenCalled();
    expect(await sink.preserve('clip.webm')).toMatchObject({sizeBytes:3});
  });
});
