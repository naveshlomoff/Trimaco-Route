import { describe, expect, it } from 'vitest';
import { photosByTask, taskKeys, type TaskPhoto } from './photos';
import type { TaskRow } from './types';

const task = (id: string, worker: string, seq: number, line: string): TaskRow => ({
  id,
  date: '2026-12-03',
  worker_id: worker,
  worker_label: worker,
  seq,
  place_id: null,
  location_text: null,
  description: null,
  task_types: [],
  is_field: true,
  window_start: null,
  window_end: null,
  address: null,
  flags: [],
  raw_line: line,
});
const photo = (task_key: string): TaskPhoto => ({
  id: task_key,
  date: '2026-12-03',
  task_key,
  path: 'x.jpg',
  created_by: null,
  created_at: '2026-12-03T10:00:00Z',
  url: '',
});

describe('taskKeys', () => {
  it('ties a task to its driver and line, so a new save of the same day keeps it', () => {
    const first = taskKeys([task('1', 'dani', 1, 'שיבא - אספקה'), task('2', 'roni', 1, 'איכילוב - איסוף')]);
    const again = taskKeys([task('9', 'roni', 1, 'איכילוב - איסוף'), task('8', 'dani', 1, 'שיבא - אספקה ')]);
    expect(first).toEqual(['dani|שיבא - אספקה', 'roni|איכילוב - איסוף']);
    expect(again).toEqual([first[1], first[0]]);
  });

  it('numbers a line repeated for the same driver by its place in the day', () => {
    const keys = taskKeys([task('1', 'dani', 3, 'שיבא'), task('2', 'dani', 1, 'שיבא'), task('3', 'roni', 2, 'שיבא')]);
    expect(keys).toEqual(['dani|שיבא#2', 'dani|שיבא', 'roni|שיבא']);
  });
});

describe('photosByTask', () => {
  it('puts each photo with its task, and keeps the ones whose line was edited away', () => {
    const { byKey, orphans } = photosByTask(['a', 'b'], [photo('a'), photo('gone'), photo('a')]);
    expect(byKey.get('a')).toHaveLength(2);
    expect(byKey.get('b')).toBeUndefined();
    expect(orphans.map((p) => p.task_key)).toEqual(['gone']);
  });
});
