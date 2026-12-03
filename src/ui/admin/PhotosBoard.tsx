import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../../appContext';
import { formatDayLong, toISODate } from '../../lib/dates';
import { taskKeys, type TaskPhoto } from '../../lib/photos';
import { store } from '../../lib/store';
import type { TaskRow } from '../../lib/types';
import { addDays } from '../../lib/week';
import { PhotoViewer } from '../Photos';

const RANGES = [
  { days: 7, label: 'שבוע' },
  { days: 30, label: '30 יום' },
  { days: 90, label: '3 חודשים' },
];

/** Every photo the drivers added, by day, with the driver and the place of its task. */
export function PhotosBoard() {
  const { workers, places } = useApp();
  const today = toISODate(new Date());
  const [range, setRange] = useState(30);
  const [data, setData] = useState<{ photos: TaskPhoto[]; tasks: TaskRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<TaskPhoto | null>(null);

  useEffect(() => {
    let alive = true;
    const from = addDays(today, -range);
    setData(null);
    Promise.all([store().listPhotos(from, today), store().tasksBetween(from, today)])
      .then(([photos, tasks]) => alive && setData({ photos, tasks }))
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [range, today]);

  // what each photo shows: the driver, and the place (or the task) as written
  const label = useMemo(() => {
    const out = new Map<string, { who: string; what: string }>();
    if (!data) return out;
    const byDate = new Map<string, TaskRow[]>();
    data.tasks.forEach((t) => byDate.set(t.date, [...(byDate.get(t.date) ?? []), t]));
    for (const [date, list] of byDate) {
      const keys = taskKeys(list);
      list.forEach((t, i) => {
        const place = t.place_id ? places.find((p) => p.id === t.place_id)?.name : null;
        out.set(`${date}|${keys[i]}`, {
          who: (t.worker_id && workers.find((w) => w.id === t.worker_id)?.name) || t.worker_label,
          what: place ?? t.location_text ?? t.description ?? '',
        });
      });
    }
    return out;
  }, [data, places, workers]);

  const days = useMemo(() => {
    const out = new Map<string, TaskPhoto[]>();
    data?.photos.forEach((p) => out.set(p.date, [...(out.get(p.date) ?? []), p]));
    return [...out];
  }, [data]);

  const about = (p: TaskPhoto) => label.get(`${p.date}|${p.task_key}`) ?? { who: '', what: 'משימה ששונתה בסידור' };

  async function remove(p: TaskPhoto) {
    setOpen(null);
    try {
      await store().deletePhoto(p);
      setData((d) => d && { ...d, photos: d.photos.filter((x) => x.id !== p.id) });
    } catch (e) {
      window.alert(`המחיקה לא הצליחה. ${e instanceof Error ? e.message : ''}`);
    }
  }

  return (
    <div className="stack-lg">
      <section className="stack-sm">
        <div className="row between wrap">
          <h1 className="h1">תמונות {data && <span className="muted">{data.photos.length}</span>}</h1>
          <div className="segmented">
            {RANGES.map((r) => (
              <button key={r.days} className={r.days === range ? 'seg seg-active' : 'seg'} onClick={() => setRange(r.days)}>
                {r.label}
              </button>
            ))}
          </div>
        </div>
        <p className="muted small">
          התמונות שהנהגים הוסיפו למשימות בסידור. לוחצים על תמונה כדי לפתוח אותה, ועל היום כדי לראות את כל הסידור.
        </p>
      </section>

      {error && <p className="error">{error}</p>}
      {!data && !error && <p className="muted">טוען…</p>}
      {data && days.length === 0 && (
        <p className="notice">עוד לא נוספו תמונות בתקופה הזו. כשנהג יוסיף תמונה למשימה בסידור, היא תופיע כאן.</p>
      )}

      {days.map(([date, list]) => (
        <section key={date} className="card stack">
          <div className="row between wrap">
            <a className="h2 day-link" href={`#/day/${date}`}>
              {formatDayLong(date)}
            </a>
            <span className="muted small">{list.length === 1 ? 'תמונה אחת' : `${list.length} תמונות`}</span>
          </div>
          <div className="photo-grid">
            {list.map((p) => {
              const a = about(p);
              return (
                <button key={p.id} className="photo-card" onClick={() => setOpen(p)}>
                  <img src={p.url} alt="" loading="lazy" />
                  <span className="photo-card-text">
                    <strong>{a.what}</strong>
                    <span className="muted small">
                      {[a.who, new Date(p.created_at).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ))}

      {open && (
        <PhotoViewer
          photo={open}
          title={[about(open).who, about(open).what].filter(Boolean).join(' · ')}
          onClose={() => setOpen(null)}
          onDelete={() => void remove(open)}
        />
      )}
    </div>
  );
}
