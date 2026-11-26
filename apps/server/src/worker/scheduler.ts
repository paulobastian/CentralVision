import { logger } from "../lib/logger.js";

type Task = { name: string; intervalMs: number; fn: () => Promise<unknown>; timer?: NodeJS.Timeout; running: boolean; failures: number };

const tasks: Task[] = [];
let stopped = false;

/** Runs a periodic job without overlap; a failing job is logged and retried, never crashing the worker. */
export function every(name: string, intervalMs: number, fn: () => Promise<unknown>, { runNow = true } = {}) {
  const task: Task = { name, intervalMs, fn, running: false, failures: 0 };
  tasks.push(task);
  const tick = async () => {
    if (stopped) return;
    if (!task.running) {
      task.running = true;
      const started = Date.now();
      try {
        await fn();
        if (task.failures > 0) logger.info({ task: name }, "Tarefa voltou a funcionar");
        task.failures = 0;
      } catch (err) {
        task.failures++;
        // Log the first failures in full, then only periodically to avoid flooding.
        if (task.failures <= 3 || task.failures % 20 === 0) logger.error({ err, task: name, failures: task.failures }, "Falha em tarefa periódica");
      } finally {
        task.running = false;
        const took = Date.now() - started;
        if (took > intervalMs * 2) logger.warn({ task: name, tookMs: took }, "Tarefa periódica lenta");
      }
    }
    if (!stopped) task.timer = setTimeout(tick, intervalMs);
  };
  task.timer = setTimeout(tick, runNow ? 0 : intervalMs);
}

export function stopAll() {
  stopped = true;
  for (const t of tasks) if (t.timer) clearTimeout(t.timer);
}
