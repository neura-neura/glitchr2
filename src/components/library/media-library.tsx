import { Camera, Files, Film, FolderOpen, Image as ImageIcon, MonitorUp, Plus, Search, Trash2, X } from "lucide-react";
import { useMemo, useState, type DragEvent } from "react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { chooseMediaFiles, chooseMediaFolder } from "@/lib/desktop";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/use-app-store";
import type { MediaItem } from "@/types";

const mediaIcon = (kind: MediaItem["kind"]) => {
  if (kind === "video") return Film;
  if (kind === "image") return ImageIcon;
  if (kind === "camera") return Camera;
  return MonitorUp;
};

export function MediaLibrary() {
  const [search, setSearch] = useState("");
  const [dragging, setDragging] = useState(false);
  const {
    media,
    deckA,
    deckB,
    activeDeck,
    replaceMedia,
    addMedia,
    removeMedia,
    clearMedia,
    assignMedia,
    setActiveDeck,
    setStatus,
  } = useAppStore();

  const filtered = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return query ? media.filter((item) => item.name.toLocaleLowerCase().includes(query)) : media;
  }, [media, search]);

  const importFolder = async () => {
    try {
      const items = await chooseMediaFolder();
      if (!items.length) return;
      replaceMedia(items);
      setStatus(`${items.length} fuentes cargadas desde carpeta`);
    } catch (error) {
      setStatus(String(error));
    }
  };

  const importFiles = async () => {
    try {
      const items = await chooseMediaFiles();
      if (!items.length) return;
      addMedia(items);
      setStatus(`${items.length} clips añadidos`);
    } catch (error) {
      setStatus(String(error));
    }
  };

  const addLiveSource = (kind: "camera" | "screen") => {
    const item: MediaItem = {
      id: `${kind}://default`,
      path: `${kind}://default`,
      name: kind === "camera" ? "Cámara en vivo" : "Captura de pantalla",
      kind,
    };
    addMedia([item]);
    assignMedia(activeDeck, item.id);
    setStatus(`${item.name} → Deck ${activeDeck.toUpperCase()}`);
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const items = [...event.dataTransfer.files]
      .filter((file) => file.type.startsWith("video/") || file.type.startsWith("image/"))
      .map<MediaItem>((file) => ({
        id: `drop-${file.name}-${file.lastModified}-${file.size}`,
        path: URL.createObjectURL(file),
        name: file.name,
        kind: file.type.startsWith("video/") ? "video" : "image",
        sizeBytes: file.size,
        modifiedAt: file.lastModified,
      }));
    if (items.length) addMedia(items);
  };

  return (
    <aside
      className={cn("relative flex min-h-0 flex-col border-r border-white/[0.075] bg-[#0b0b0b]", dragging && "bg-white/[0.035]")}
      onDragEnter={(event) => { event.preventDefault(); setDragging(true); }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={(event) => { if (event.currentTarget === event.target) setDragging(false); }}
      onDrop={onDrop}
    >
      <div className="border-b border-white/[0.075] px-3 py-3">
        <div className="mb-2.5 flex items-center justify-between">
          <div>
            <h2 className="mono-label text-white/78">Media bin</h2>
            <p className="mt-1 text-[9px] text-white/30">{media.length} fuentes locales</p>
          </div>
          {media.length > 0 && (
            <Button variant="ghost" size="icon-sm" title="Vaciar biblioteca" onClick={clearMedia}><Trash2 /></Button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <Button variant="secondary" size="sm" onClick={importFolder}><FolderOpen /> Carpeta</Button>
          <Button variant="secondary" size="sm" onClick={importFiles}><Plus /> Archivos</Button>
          <Button variant="ghost" size="sm" onClick={() => addLiveSource("camera")}><Camera /> Cámara</Button>
          <Button variant="ghost" size="sm" onClick={() => addLiveSource("screen")}><MonitorUp /> Pantalla</Button>
        </div>
      </div>

      <div className="border-b border-white/[0.075] p-2.5">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 size-3 -translate-y-1/2 text-white/28" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar clip..."
            className="h-8 w-full rounded-md border border-white/8 bg-white/[0.025] pl-8 pr-7 text-[10px] text-white/76 outline-none placeholder:text-white/22 focus:border-white/20"
          />
          {search && <button type="button" onClick={() => setSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-white/30 hover:text-white"><X className="size-3" /></button>}
        </div>
      </div>

      <div className="flex items-center border-b border-white/[0.075] p-1.5">
        {(["a", "b"] as const).map((deck) => (
          <button
            type="button"
            key={deck}
            onClick={() => setActiveDeck(deck)}
            className={cn("h-7 flex-1 rounded text-[9px] font-bold tracking-[0.2em] transition", activeDeck === deck ? "bg-white text-black" : "text-white/36 hover:bg-white/5 hover:text-white/68")}
          >
            TARGET {deck.toUpperCase()}
          </button>
        ))}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        {filtered.length ? (
          <div className="p-1.5">
            {filtered.map((item, index) => {
              const Icon = mediaIcon(item.kind);
              const onA = deckA.mediaId === item.id;
              const onB = deckB.mediaId === item.id;
              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => assignMedia(activeDeck, item.id)}
                  onKeyDown={(event) => { if (event.key === "Enter") assignMedia(activeDeck, item.id); }}
                  className={cn(
                    "group mb-0.5 flex h-11 items-center gap-2 rounded px-2 text-left outline-none transition hover:bg-white/[0.055] focus-visible:ring-1 focus-visible:ring-white/35",
                    (onA || onB) && "bg-white/[0.045]",
                  )}
                >
                  <div className={cn("flex size-7 shrink-0 items-center justify-center rounded border border-white/8 bg-black text-white/32", (onA || onB) && "border-white/20 text-white/72")}>
                    <Icon className="size-3.5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[10px] font-medium text-white/69">{item.name}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[8px] uppercase tracking-wide text-white/25">
                      <span>{String(index + 1).padStart(2, "0")}</span>
                      <span>·</span>
                      <span>{item.kind}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {onA && <span className="flex size-4 items-center justify-center rounded-sm bg-white text-[8px] font-black text-black">A</span>}
                    {onB && <span className="flex size-4 items-center justify-center rounded-sm border border-white/35 text-[8px] font-black text-white">B</span>}
                    <button type="button" onClick={(event) => { event.stopPropagation(); removeMedia(item.id); }} className="ml-0.5 hidden text-white/22 hover:text-white/72 group-hover:block"><X className="size-3" /></button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex h-64 flex-col items-center justify-center px-7 text-center">
            <div className="mb-3 flex size-10 items-center justify-center rounded-full border border-dashed border-white/16 text-white/27"><Files className="size-4" /></div>
            <p className="text-[10px] font-medium text-white/45">Sin señal cargada</p>
            <p className="mt-1.5 text-[9px] leading-relaxed text-white/24">Arrastra media aquí o importa una carpeta de loops.</p>
          </div>
        )}
      </ScrollArea>

      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-md border border-dashed border-white/40 bg-black/82 backdrop-blur-sm">
          <div className="text-center"><Plus className="mx-auto mb-2 size-5 text-white/70" /><p className="mono-label text-white/75">Soltar en media bin</p></div>
        </div>
      )}
    </aside>
  );
}

