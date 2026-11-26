import { useMemo, useRef, type KeyboardEvent, type MouseEvent } from "react";
import { cx } from "../../components/ui";

export type TimelineSpan = { start: string; end: string };
export type TimelineEvent = { id: number; type: string; severity: string; message: string; startedAt: string; endedAt: string | null };

type Props = {
  dayStart: Date;
  windowHours: number;
  windowStart: Date;
  spans: TimelineSpan[];
  protectedSpans: TimelineSpan[];
  events: TimelineEvent[];
  cursor: Date | null;
  onSeek: (time: Date) => void;
  onWindowChange: (start: Date) => void;
};

const MIN = 60_000;
const eventColor: Record<string, string> = { motion: "bg-warning", camera_offline: "bg-danger", signal_lost: "bg-danger", recording_manual: "bg-primary" };

export function Timeline({ dayStart, windowHours, windowStart, spans, protectedSpans, events, cursor, onSeek, onWindowChange }: Props) {
  const barRef = useRef<HTMLDivElement>(null);
  const windowMs = windowHours * 3600_000;
  const from = windowStart.getTime();
  const to = from + windowMs;
  const pct = (t: number) => ((Math.min(Math.max(t, from), to) - from) / windowMs) * 100;

  const ticks = useMemo(() => {
    const step = windowHours >= 12 ? 2 * 3600_000 : windowHours >= 6 ? 3600_000 : windowHours >= 2 ? 15 * MIN : 5 * MIN;
    const out: Date[] = [];
    for (let t = Math.ceil(from / step) * step; t <= to; t += step) out.push(new Date(t));
    return out;
  }, [from, to, windowHours]);

  const timeAt = (clientX: number) => {
    const rect = barRef.current!.getBoundingClientRect();
    return new Date(from + ((clientX - rect.left) / rect.width) * windowMs);
  };

  const onClick = (e: MouseEvent) => onSeek(timeAt(e.clientX));

  const onKeyDown = (e: KeyboardEvent) => {
    const base = cursor?.getTime() ?? from;
    const step = e.shiftKey ? 10 * MIN : MIN;
    let next: number | null = null;
    if (e.key === "ArrowRight") next = base + step;
    else if (e.key === "ArrowLeft") next = base - step;
    else if (e.key === "Home") next = from;
    else if (e.key === "End") next = to - MIN;
    if (next === null) return;
    e.preventDefault();
    const dayEnd = dayStart.getTime() + 24 * 3600_000;
    next = Math.min(Math.max(next, dayStart.getTime()), dayEnd - 1000);
    if (next < from || next > to) onWindowChange(new Date(Math.min(Math.max(next - windowMs / 2, dayStart.getTime()), dayEnd - windowMs)));
    onSeek(new Date(next));
  };

  const recordedMinutes = spans.reduce((acc, s) => acc + Math.max(0, Math.min(new Date(s.end).getTime(), to) - Math.max(new Date(s.start).getTime(), from)), 0) / MIN;
  const fmt = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="flex flex-col gap-1.5">
      <div
        ref={barRef}
        role="slider"
        tabIndex={0}
        aria-label="Linha do tempo das gravações. Use as setas para navegar (Shift acelera) e clique para reproduzir."
        aria-valuemin={from}
        aria-valuemax={to}
        aria-valuenow={cursor?.getTime() ?? from}
        aria-valuetext={cursor ? `Posição ${cursor.toLocaleTimeString("pt-BR")}` : "Nenhuma posição selecionada"}
        onClick={onClick}
        onKeyDown={onKeyDown}
        className="relative h-14 cursor-pointer overflow-hidden rounded-lg border border-border bg-surface-2"
      >
        {spans.map((s, i) => (
          <div key={i} className="absolute inset-y-3 bg-success/70" style={{ left: `${pct(new Date(s.start).getTime())}%`, width: `${Math.max(0.15, pct(new Date(s.end).getTime()) - pct(new Date(s.start).getTime()))}%` }} />
        ))}
        {protectedSpans.map((s, i) => (
          <div key={`p${i}`} className="absolute top-3 h-1.5 bg-primary" style={{ left: `${pct(new Date(s.start).getTime())}%`, width: `${Math.max(0.15, pct(new Date(s.end).getTime()) - pct(new Date(s.start).getTime()))}%` }} title="Protegido contra exclusão" />
        ))}
        {events.map((ev) => {
          const t = new Date(ev.startedAt).getTime();
          if (t < from || t > to) return null;
          return <div key={ev.id} className={cx("absolute bottom-0 h-3 w-0.5", eventColor[ev.type] ?? "bg-muted")} style={{ left: `${pct(t)}%` }} title={`${new Date(ev.startedAt).toLocaleTimeString("pt-BR")} — ${ev.message}`} />;
        })}
        {ticks.map((t) => (
          <div key={t.getTime()} className="pointer-events-none absolute top-0 h-2 w-px bg-border" style={{ left: `${pct(t.getTime())}%` }} />
        ))}
        {cursor && cursor.getTime() >= from && cursor.getTime() <= to && (
          <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-danger shadow-[0_0_0_1px_rgba(0,0,0,0.3)]" style={{ left: `${pct(cursor.getTime())}%` }} />
        )}
      </div>
      <div className="relative h-4 text-[10px] text-muted">
        {ticks.map((t) => (
          <span key={t.getTime()} className="tabular absolute -translate-x-1/2" style={{ left: `${pct(t.getTime())}%` }}>
            {fmt(t)}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-4 rounded bg-success/70" aria-hidden /> Gravado ({Math.round(recordedMinutes)} min nesta janela)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-4 rounded bg-primary" aria-hidden /> Protegido
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-0.5 bg-warning" aria-hidden /> Movimento
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-0.5 bg-danger" aria-hidden /> Desconexão
        </span>
      </div>
    </div>
  );
}
