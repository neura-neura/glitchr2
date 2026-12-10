import { Camera, Files, Film, FolderOpen, Image as ImageIcon, MonitorUp, Plus, Search, Trash2, X } from "lucide-react";
import { useMemo, useState, type DragEvent } from "react";
import { useShallow } from "zustand/react/shallow";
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
    tracks,
    activeDeck,
    addMedia,
    removeMedia,
    clearMedia,
    assignMedia,
    setStatus,
  } = useAppStore(useShallow((state) => ({
    media: state.media,
    tracks: state.tracks,
    activeDeck: state.activeDeck,
    addMedia: state.addMedia,
    removeMedia: state.removeMedia,
    clearMedia: state.clearMedia,
    assignMedia: state.assignMedia,
    setStatus: state.setStatus,
  })));
  const activeTrack = tracks.find((track) => track.id === activeDeck) ?? tracks[0];
  const trackName = activeTrack?.name ?? "Pista";
  const trackMediaIds = activeTrack?.mediaIds ?? [];

  const filtered = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const trackMedia = media.filter((item) => trackMediaIds.includes(item.id));
    return query ? trackMedia.filter((item) => item.name.toLocaleLowerCase().includes(query)) : trackMedia;
  }, [media, search, trackMediaIds]);

  const importFolder = async () => {
    if (!activeTrack) return;
    try {
      const items = await chooseMediaFolder();
      if (!items.length) return;
      addMedia(items, activeTrack.id);
      setStatus(`${items.length} fuentes cargadas en ${activeTrack.name}`);
    } catch (error) {
      setStatus(String(error));
    }
  };

  const importFiles = async () => {
    if (!activeTrack) return;
    try {
      const items = await chooseMediaFiles();
      if (!items.length) return;
      addMedia(items, activeTrack.id);
      setStatus(`${items.length} clips añadidos a ${activeTrack.name}`);
    } catch (error) {
      setStatus(String(error));
    }
  };

  const addLiveSource = (kind: "camera" | "screen") => {
    if (!activeTrack) return;
    const item: MediaItem = {
      id: `${kind}://default`,
      path: `${kind}://default`,
      name: kind === "camera" ? "Cámara en vivo" : "Captura de pantalla",
      kind,
    };
    addMedia([item], activeTrack.id);
    const canonical = useAppStore.getState().media.find((candidate) => candidate.path === item.path);
    if (canonical) assignMedia(activeTrack.id, canonical.id);
    setStatus(`${item.name} · ${activeTrack.name}`);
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
    if (items.length && activeTrack) addMedia(items, activeTrack.id);
  };

  return (
    <aside
      id="library-panel"
      className={cn("relative flex min-h-0 min-w-0 flex-col overflow-hidden border-r border-white/[0.075] bg-[#0b0b0b]", dragging && "bg-white/[0.035]")}
      onDragEnter={(event) => { event.preventDefault(); setDragging(true); }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={(event) => { if (event.currentTarget === event.target) setDragging(false); }}
      onDrop={onDrop}
    >
      <div className="min-w-0 border-b border-white/[0.075] px-3 py-3">
        <div className="mb-2.5 flex min-w-0 items-center justify-between gap-1.5">
          <div className="min-w-0 flex-1">
            <h2 className="mono-label truncate text-white/78" title={`Biblioteca · ${trackName}`}>Biblioteca · {trackName}</h2>
            <p className="mt-1 truncate text-[9px] text-white/45">{trackMediaIds.length} clips en esta pista</p>
          </div>
          {trackMediaIds.length > 0 && (
            <Button variant="ghost" size="icon-sm" aria-label={`Vaciar biblioteca de ${trackName}`} title={`Vaciar ${trackName}`} onClick={() => activeTrack && clearMedia(activeTrack.id)}><Trash2 /></Button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <Button variant="secondary" size="sm" onClick={importFolder}><FolderOpen /> Carpeta</Button>
          <Button variant="secondary" size="sm" onClick={importFiles}><Plus /> Archivos</Button>
          <Button variant="ghost" size="sm" onClick={() => addLiveSource("camera")}><Camera /> Cámara</Button>
          <Button variant="ghost" size="sm" onClick={() => addLiveSource("screen")}><MonitorUp /> Pantalla</Button>
        </div>
      </div>

      <div className="min-w-0 border-b border-white/[0.075] p-2.5">
        <div className="relative min-w-0">
          <Search className="absolute left-2.5 top-1/2 size-3 -translate-y-1/2 text-white/40" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label={`Buscar en la biblioteca de ${trackName}`}
            placeholder="Buscar clip..."
            className="h-9 w-full min-w-0 rounded-md border border-white/10 bg-white/[0.025] pl-8 pr-7 text-[12px] text-white/85 outline-none placeholder:text-white/45 focus:border-white/30"
          />
          {search && <button type="button" aria-label="Borrar búsqueda" onClick={() => setSearch("")} className="absolute right-1 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center text-white/45 hover:text-white"><X className="size-3.5" /></button>}
        </div>
      </div>

      <p className="library-hint">Importa una carpeta para esta pista. Selecciona otra pista para ver su biblioteca.</p>

      <ScrollArea className="library-scroll min-h-0 min-w-0 flex-1">
        {filtered.length ? (
          <div className="min-w-0 p-1.5">
            {filtered.map((item, index) => {
              const Icon = mediaIcon(item.kind);
              const isSelected = activeTrack?.deck.mediaId === item.id;
              return (
                <div key={item.id} className={cn("media-item-row group mb-0.5 flex h-11 min-w-0 items-center gap-1 rounded px-1.5 transition hover:bg-white/[0.055]", isSelected && "bg-white/[0.045]")}>
                  <button type="button" onClick={() => assignMedia(activeDeck, item.id)} className="media-item-select flex min-w-0 flex-1 items-center gap-2 rounded text-left outline-none focus-visible:ring-1 focus-visible:ring-white/35" aria-pressed={isSelected}>
                    <span className={cn("flex size-7 shrink-0 items-center justify-center rounded border border-white/8 bg-black text-white/55", isSelected && "border-white/30 text-white/90")}>
                      <Icon className="size-3.5" />
                    </span>
                    <span className="min-w-0 flex-1 overflow-hidden">
                      <span className="block truncate text-[10px] font-medium text-white/85" title={item.name}>{item.name}</span>
                      <span className="mt-0.5 flex items-center gap-1.5 font-mono text-[8px] uppercase tracking-wide text-white/45">
                        <span>{String(index + 1).padStart(2, "0")}</span><span>·</span><span>{item.kind}</span>
                      </span>
                    </span>
                    {isSelected && <span className="track-active-badge">ACTIVA</span>}
                  </button>
                  <button type="button" aria-label={`Quitar ${item.name} de ${trackName}`} title="Quitar de esta pista" onClick={() => activeTrack && removeMedia(item.id, activeTrack.id)} className="media-item-remove flex size-8 shrink-0 items-center justify-center rounded text-white/45 hover:text-white/90">
                    <X className="size-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex h-64 flex-col items-center justify-center px-6 text-center">
            <div className="mb-3 flex size-10 items-center justify-center rounded-full border border-dashed border-white/24 text-white/45"><Files className="size-4" /></div>
            <p className="text-[12px] font-medium text-white/70">{search ? "Sin resultados" : `Sin medios en ${trackName}`}</p>
            <p className="mt-1.5 text-[11px] leading-relaxed text-white/50">{search ? "Prueba con otro nombre." : "Arrastra medios aquí o importa una carpeta para esta pista."}</p>
          </div>
        )}
      </ScrollArea>

      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-md border border-dashed border-white/50 bg-black/90 backdrop-blur-sm">
          <div className="text-center"><Plus className="mx-auto mb-2 size-5 text-white/85" /><p className="mono-label text-white/85">Soltar en {trackName}</p></div>
        </div>
      )}
    </aside>
  );
}
