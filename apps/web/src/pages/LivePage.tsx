import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowUpToLine, ChevronLeft, ChevronRight, Cctv, Expand, Keyboard, LayoutGrid, Square, StarOff } from "lucide-react";
import { api, errorMessage } from "../api/client";
import { useCameras, useGroups } from "../api/queries";
import type { Camera } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { CameraTile } from "../components/CameraTile";
import { useToast } from "../components/toast";
import { Button, cx, Dialog, EmptyState, ErrorBox, Spinner } from "../components/ui";
import { applyOrder, columnsFor, LAYOUTS, moveItem, paginate, type Layout } from "../lib/grid";
import { isTypingTarget, useLocalStorage } from "../lib/hooks";
import { useRealtime } from "../lib/realtime";

const gridClass: Record<Layout, string> = {
  1: "grid-cols-1",
  4: "grid-cols-1 sm:grid-cols-2",
  9: "grid-cols-2 md:grid-cols-3",
  16: "grid-cols-2 md:grid-cols-3 lg:grid-cols-4",
  25: "grid-cols-2 md:grid-cols-3 lg:grid-cols-5",
};

function SortableTile(props: { camera: Camera; layout: Layout; onHighlight: () => void; serverOffsetMs: number; canRestart: boolean; onRestart: () => Promise<void> }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: props.camera.id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cx("aspect-video min-h-0", props.layout === 1 && "lg:aspect-auto lg:h-[calc(100dvh-8.5rem)]", isDragging && "z-10 opacity-80")}
    >
      <CameraTile
        camera={props.camera}
        quality={props.layout === 1 ? "main" : "sub"}
        onToggleHighlight={props.onHighlight}
        dragHandle={{ ...attributes, ...listeners }}
        compact={props.layout >= 16}
        serverOffsetMs={props.serverOffsetMs}
        canRestart={props.canRestart}
        onRestart={props.onRestart}
      />
    </div>
  );
}

export function LivePage() {
  const { user, hasRole } = useAuth();
  const cameras = useCameras();
  const groups = useGroups();
  const { serverOffsetMs } = useRealtime();
  const notify = useToast();
  const [layout, setLayout] = useLocalStorage<Layout>("cv.live.layout", 4);
  const [order, setOrder] = useLocalStorage<string[]>(`cv.live.order.${user?.id}`, []);
  const [onlineFirst, setOnlineFirst] = useLocalStorage<boolean>(`cv.live.onlineFirst.${user?.id}`, true);
  const [selectedGroups, setSelectedGroups] = useLocalStorage<string[]>("cv.live.groups", []);
  const [page, setPage] = useState(0);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const wallRef = useRef<HTMLDivElement>(null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

  const filtered = useMemo(() => {
    const list = (cameras.data ?? []).filter((c) => c.permissions.view && (selectedGroups.length === 0 || (c.groupId && selectedGroups.includes(c.groupId))));
    const ordered = applyOrder(list, order);
    // Stable sort: keeps the drag order within each group, just moves online cameras ahead of the rest.
    return onlineFirst ? [...ordered].sort((a, b) => Number(b.status === "online") - Number(a.status === "online")) : ordered;
  }, [cameras.data, selectedGroups, order, onlineFirst]);

  const paged = paginate(filtered, layout, page);
  const highlighted = filtered.find((c) => c.id === highlightId);
  const others = highlighted ? filtered.filter((c) => c.id !== highlightId) : [];

  useEffect(() => {
    if (page !== paged.page) setPage(paged.page);
  }, [page, paged.page]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey || document.querySelector("dialog[open]")) return;
      const idx = ["1", "2", "3", "4", "5"].indexOf(e.key);
      if (idx >= 0) {
        setLayout(LAYOUTS[idx]!);
        setHighlightId(null);
      } else if (e.key === "Escape" && highlightId) setHighlightId(null);
      else if (e.key === "PageDown" || e.key === "]") setPage((p) => Math.min(p + 1, paged.pages - 1));
      else if (e.key === "PageUp" || e.key === "[") setPage((p) => Math.max(p - 1, 0));
      else if (e.key.toLowerCase() === "f" && e.target === document.body) void toggleWallFullscreen();
      else if (e.key === "?") setHelpOpen(true);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const toggleWallFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await wallRef.current?.requestFullscreen();
    } catch {
      notify("Tela cheia não é suportada neste dispositivo", "warning");
    }
  };

  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const ids = filtered.map((c) => c.id);
    setOrder(moveItem(ids, String(e.active.id), String(e.over.id)));
  };

  const restart = (id: string) => async () => {
    try {
      await api.post(`/api/cameras/${id}/restart-stream`);
      notify("Stream reiniciado", "success");
    } catch (err) {
      notify(errorMessage(err), "error");
    }
  };
  const canRestart = hasRole("admin", "operator");

  if (cameras.isLoading) return <Spinner label="Carregando câmeras…" />;
  if (cameras.error) return <ErrorBox message={errorMessage(cameras.error)} onRetry={() => void cameras.refetch()} />;

  const online = filtered.filter((c) => c.status === "online").length;

  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Layout da grade" className="flex rounded-lg border border-border bg-surface p-0.5">
          {LAYOUTS.map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={layout === l && !highlighted}
              onClick={() => {
                setLayout(l);
                setHighlightId(null);
              }}
              className={cx("flex h-8 min-w-10 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium", layout === l && !highlighted ? "bg-primary text-primary-fg" : "text-muted hover:bg-surface-2")}
              title={`Layout ${l} (${columnsFor(l)}×${columnsFor(l)})`}
            >
              {l === 1 ? <Square className="size-3.5" aria-hidden /> : <LayoutGrid className="size-3.5" aria-hidden />}
              {l}
            </button>
          ))}
        </div>

        {(groups.data?.length ?? 0) > 0 && (
          <div role="group" aria-label="Filtrar por grupos" className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              aria-pressed={selectedGroups.length === 0}
              onClick={() => setSelectedGroups([])}
              className={cx("h-8 rounded-full border px-3 text-xs font-medium", selectedGroups.length === 0 ? "border-primary bg-primary-soft text-primary" : "border-border text-muted hover:bg-surface-2")}
            >
              Todas
            </button>
            {groups.data!.map((g) => {
              const active = selectedGroups.includes(g.id);
              return (
                <button
                  key={g.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedGroups((s) => (active ? s.filter((x) => x !== g.id) : [...s, g.id]))}
                  className={cx("flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium", active ? "border-primary bg-primary-soft text-primary" : "border-border text-muted hover:bg-surface-2")}
                >
                  <span className="size-2 rounded-full" style={{ background: g.color }} aria-hidden />
                  {g.name}
                </button>
              );
            })}
          </div>
        )}

        <button
          type="button"
          aria-pressed={onlineFirst}
          onClick={() => setOnlineFirst((v) => !v)}
          className={cx(
            "flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium",
            onlineFirst ? "border-primary bg-primary-soft text-primary" : "border-border text-muted hover:bg-surface-2",
          )}
          title="Mostrar câmeras online primeiro"
        >
          <ArrowUpToLine className="size-3.5" aria-hidden />
          Online no topo
        </button>

        <div className="flex-1" />
        <span className="text-xs text-muted" aria-live="polite">
          {online}/{filtered.length} online
        </span>
        {!highlighted && paged.pages > 1 && (
          <div className="flex items-center gap-1" aria-label="Páginas">
            <Button size="sm" variant="ghost" onClick={() => setPage(page - 1)} disabled={paged.page === 0} aria-label="Página anterior">
              <ChevronLeft className="size-4" />
            </Button>
            <span className="tabular text-xs">
              {paged.page + 1}/{paged.pages}
            </span>
            <Button size="sm" variant="ghost" onClick={() => setPage(page + 1)} disabled={paged.page >= paged.pages - 1} aria-label="Próxima página">
              <ChevronRight className="size-4" />
            </Button>
          </div>
        )}
        {highlighted && (
          <Button size="sm" icon={<StarOff className="size-4" />} onClick={() => setHighlightId(null)}>
            Sair do destaque
          </Button>
        )}
        <Button size="sm" icon={<Expand className="size-4" />} onClick={toggleWallFullscreen}>
          Tela cheia
        </Button>
        <Button size="sm" variant="ghost" aria-label="Atalhos de teclado" onClick={() => setHelpOpen(true)}>
          <Keyboard className="size-4" />
        </Button>
      </div>

      <div ref={wallRef} className="min-h-0 flex-1 overflow-auto bg-bg">
        {filtered.length === 0 ? (
          <EmptyState
            icon={<Cctv className="size-10" />}
            title="Nenhuma câmera para exibir"
            description={cameras.data?.length ? "Nenhuma câmera nos grupos selecionados." : "Cadastre câmeras ou peça ao administrador acesso às câmeras."}
            action={hasRole("admin") ? <Link to="/cameras" className="text-sm font-medium text-primary underline">Cadastrar câmera</Link> : undefined}
          />
        ) : highlighted ? (
          <div className="flex h-full flex-col gap-2 lg:flex-row">
            <div className="aspect-video min-h-0 lg:aspect-auto lg:flex-1">
              <CameraTile camera={highlighted} quality="main" highlighted onToggleHighlight={() => setHighlightId(null)} serverOffsetMs={serverOffsetMs} canRestart={canRestart} onRestart={restart(highlighted.id)} />
            </div>
            {others.length > 0 && (
              <div className="grid grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3 lg:w-72 lg:grid-cols-1 lg:content-start">
                {others.map((c) => (
                  <div key={c.id} className="aspect-video">
                    <CameraTile camera={c} quality="sub" compact onToggleHighlight={() => setHighlightId(c.id)} serverOffsetMs={serverOffsetMs} />
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd} accessibility={{ screenReaderInstructions: { draggable: "Pressione espaço para pegar a câmera, use as setas para mover e espaço novamente para soltar." } }}>
            <SortableContext items={paged.items.map((c) => c.id)} strategy={rectSortingStrategy}>
              <div className={cx("grid gap-2", gridClass[layout])}>
                {paged.items.map((c) => (
                  <SortableTile key={c.id} camera={c} layout={layout} onHighlight={() => setHighlightId(c.id)} serverOffsetMs={serverOffsetMs} canRestart={canRestart} onRestart={restart(c.id)} />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        )}
      </div>

      <Dialog open={helpOpen} onClose={() => setHelpOpen(false)} title="Atalhos de teclado" size="sm">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          {[
            ["1 a 5", "Layout 1, 4, 9, 16 ou 25 câmeras"],
            ["F", "Tela cheia da grade"],
            ["PageUp / PageDown", "Página anterior / próxima"],
            ["Tab", "Navegar entre as câmeras"],
            ["Enter", "Destacar a câmera em foco"],
            ["Esc", "Sair do destaque"],
            ["+ / − / 0", "Zoom digital (aproximar, afastar, restaurar)"],
            ["M", "Ativar/silenciar áudio"],
            ["S", "Capturar imagem"],
            ["Espaço + setas", "Mover a câmera (pela alça de arrastar)"],
          ].map(([k, v]) => (
            <div key={k} className="contents">
              <dt>
                <kbd className="rounded border border-border bg-surface-2 px-1.5 py-0.5 text-xs">{k}</kbd>
              </dt>
              <dd className="text-muted">{v}</dd>
            </div>
          ))}
        </dl>
      </Dialog>
    </div>
  );
}
