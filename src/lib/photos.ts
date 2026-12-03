// Photos a driver adds to a task once it's done (the goods at the customer, a
// signed delivery note). A day's tasks are rewritten on every save of the day,
// so a photo belongs to the line as written and its driver, not to the task's
// id: it stays with the task when the day is saved again with that line as is.

import type { TaskRow } from './types';

export interface TaskPhoto {
  id: string;
  date: string;
  task_key: string;
  path: string;
  created_by: string | null;
  created_at: string;
  /** A link to the image, valid for a few hours. */
  url: string;
}

/** The key of each task, in the order given; a line repeated for the same driver gets #2, #3 by its place in the day. */
export function taskKeys(tasks: TaskRow[]): string[] {
  const base = tasks.map((t) => `${t.worker_id ?? t.worker_label}|${t.raw_line.trim()}`);
  const same = new Map<string, number[]>();
  base.forEach((b, i) => same.set(b, [...(same.get(b) ?? []), i]));
  const keys = [...base];
  for (const [b, idx] of same) {
    if (idx.length < 2) continue;
    [...idx].sort((x, y) => tasks[x].seq - tasks[y].seq).forEach((i, n) => (keys[i] = n ? `${b}#${n + 1}` : b));
  }
  return keys;
}

/** The day's photos by task key, and those whose line is no longer in the day (edited since). */
export function photosByTask(keys: string[], photos: TaskPhoto[]): { byKey: Map<string, TaskPhoto[]>; orphans: TaskPhoto[] } {
  const known = new Set(keys);
  const byKey = new Map<string, TaskPhoto[]>();
  const orphans: TaskPhoto[] = [];
  for (const p of photos) {
    if (!known.has(p.task_key)) orphans.push(p);
    else byKey.set(p.task_key, [...(byKey.get(p.task_key) ?? []), p]);
  }
  return { byKey, orphans };
}
