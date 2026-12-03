import { useEffect, useState } from 'react';
import { ROUTE_HOME, navigate, useApp } from '../appContext';
import { formatDayLong } from '../lib/dates';
import { writeDraft } from '../lib/draft';
import { store } from '../lib/store';
import { adviseDay } from '../lib/advisor';
import { photosByTask, taskKeys, type TaskPhoto } from '../lib/photos';
import { toAdviceTasks } from '../lib/shadow';
import type { DayRow, TaskRow } from '../lib/types';
import { AdviceMoves, fmtHm, stopsLabel } from './Advice';
import { TaskLine } from './components';
import { PhotoViewer, shrinkPhoto, TaskPhotos } from './Photos';
import { SAVED_FLAG } from './Review';

function readFlag(): string | null {
  try {
    return sessionStorage.getItem(SAVED_FLAG);
  } catch {
    return null;
  }
}

function clearFlag(): void {
  try {
    sessionStorage.removeItem(SAVED_FLAG);
  } catch {
    /* ignore */
  }
}

export function DayView({ date }: { date: string }) {
  const { workers, places, profile } = useApp();
  const [data, setData] = useState<{ day: DayRow; tasks: TaskRow[] } | null | undefined>(undefined);
  const [justSaved] = useState(() => readFlag() === date);
  const [showRaw, setShowRaw] = useState(false);
  const [photos, setPhotos] = useState<TaskPhoto[]>([]);
  const [uploading, setUploading] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<TaskPhoto | null>(null);
  const isDriver = profile.role === 'driver';
  // drivers add the photos; admins can too, and planners see them
  const canAddPhotos = isDriver || profile.role === 'admin';

  useEffect(() => clearFlag(), []);

  useEffect(() => {
    store()
      .getDay(date)
      .then(setData)
      .catch(() => setData(null));
    store()
      .listPhotos(date, date)
      .then(setPhotos)
      .catch(() => setPhotos([])); // before the photos are set up in the database
  }, [date]);

  if (data === undefined) return <p className="muted">טוען…</p>;
  if (data === null) {
    return (
      <div className="card stack">
        <p>לא נמצא סידור ליום הזה.</p>
        <a href={`#${ROUTE_HOME}`}>חזרה</a>
      </div>
    );
  }

  const { day, tasks } = data;
  const order = new Map(workers.map((w, i) => [w.id, i]));
  const groups = new Map<string, TaskRow[]>();
  for (const t of tasks) {
    const k = t.worker_id ?? t.worker_label;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const sorted = [...groups].sort((a, b) => (order.get(a[0]) ?? 99) - (order.get(b[0]) ?? 99));
  const fieldStops = tasks.filter((t) => t.is_field).length;
  const advice = profile.role === 'admin' ? adviseDay(toAdviceTasks(tasks, places), { places, workers }) : null;
  const workerName = (id: string) => workers.find((w) => w.id === id)?.name ?? id;
  const keys = taskKeys(tasks);
  const keyOf = new Map(tasks.map((t, i) => [t.id, keys[i]]));
  const { byKey, orphans } = photosByTask(keys, photos);
  const photoTitle = (p: TaskPhoto) => {
    const t = tasks.find((x) => keyOf.get(x.id) === p.task_key);
    if (!t) return 'תמונה מהיום הזה';
    const place = t.place_id ? places.find((x) => x.id === t.place_id)?.name : null;
    const who = t.worker_id ? workerName(t.worker_id) : t.worker_label;
    return [who, place ?? t.location_text ?? t.description].filter(Boolean).join(' · ');
  };

  async function addPhoto(key: string, file: File) {
    setFailed(null);
    setUploading((s) => new Set(s).add(key));
    try {
      const added = await store().addPhoto(date, key, await shrinkPhoto(file));
      setPhotos((list) => [...list, added]);
    } catch {
      setFailed(key);
    } finally {
      setUploading((s) => {
        const next = new Set(s);
        next.delete(key);
        return next;
      });
    }
  }

  async function deletePhoto(p: TaskPhoto) {
    setOpen(null);
    try {
      await store().deletePhoto(p);
      setPhotos((list) => list.filter((x) => x.id !== p.id));
    } catch (e) {
      window.alert(`המחיקה לא הצליחה. ${e instanceof Error ? e.message : ''}`);
    }
  }

  function edit() {
    writeDraft({ text: day.raw_text, date: day.date });
    navigate('/review');
  }

  async function remove() {
    if (!window.confirm(`למחוק את הסידור של ${formatDayLong(date)}?`)) return;
    await store().deleteDay(date);
    navigate(ROUTE_HOME);
  }

  return (
    <div className="stack-lg">
      {justSaved && <div className="notice notice-ok">✓ הסידור נשמר</div>}
      <section className="card stack-sm">
        <h1 className="h1">{formatDayLong(date)}</h1>
        <p className="muted small">
          {groups.size} עובדים · {fieldStops} עצירות בשטח ·{' '}
          {day.source === 'whatsapp_export' ? 'יובא מהווטסאפ' : 'הודבק'}
          {day.version > 1 ? ` · עודכן ${day.version - 1}×` : ''}
        </p>
        {isDriver ? (
          <p className="notice notice-ok">אחרי כל מסירה לוחצים על "הוספת תמונה" ליד המשימה, ומצלמים או בוחרים מהגלריה.</p>
        ) : (
          <div className="row wrap">
            <button className="btn btn-small" onClick={edit}>
              עדכון הסידור
            </button>
            {profile.role === 'admin' && (
              <button className="btn btn-small btn-danger" onClick={() => void remove()}>
                מחיקה
              </button>
            )}
          </div>
        )}
      </section>

      {advice && advice.before.length > 0 && (
        <section className="card stack-sm">
          <h2 className="h2">מה המנוע היה מציע</h2>
          <AdviceMoves advice={advice} workerName={workerName} />
          <h3 className="h3">יום משוער לכל נהג (נהיגה ועצירות)</h3>
          <ul className="plain">
            {advice.before.map((p) => {
              const after = advice.after.find((q) => q.workerId === p.workerId);
              const changed = advice.moves.length > 0 && after && Math.round(after.totalMin) !== Math.round(p.totalMin);
              return (
                <li key={p.workerId}>
                  {p.name}: {fmtHm(p.totalMin)}
                  {changed && ` ← ${after.stops.length ? fmtHm(after.totalMin) : 'בלי שטח'}`}
                  <span className="muted small">
                    {' '}
                    · {stopsLabel(p.stops.length)}, {Math.round(p.route.km)} ק"מ
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="muted small">הערכה לפי מרחק על המפה, בלי פקקים. רק מנהלים רואים את זה.</p>
        </section>
      )}

      {sorted.map(([key, list]) => {
        const worker = workers.find((w) => w.id === key);
        return (
          <section key={key} className="card stack-sm">
            <h2 className="h2">{worker?.name ?? list[0].worker_label}</h2>
            <ul className="tasks">
              {list.map((t) => {
                const place = t.place_id ? places.find((p) => p.id === t.place_id) : undefined;
                const state = !t.is_field
                  ? 'inhouse'
                  : place
                    ? 'known'
                    : t.location_text
                      ? 'unknown'
                      : 'none';
                return (
                  <TaskLine
                    key={t.id}
                    state={state}
                    placeName={place?.name ?? null}
                    region={place?.region ?? null}
                    locationText={t.location_text}
                    description={t.description ?? ''}
                    types={t.task_types}
                    windowStart={t.window_start}
                    windowEnd={t.window_end}
                    flags={t.flags}
                    address={t.address}
                  >
                    <TaskPhotos
                      photos={byKey.get(keyOf.get(t.id) ?? '') ?? []}
                      canAdd={canAddPhotos}
                      busy={uploading.has(keyOf.get(t.id) ?? '')}
                      failed={failed === keyOf.get(t.id)}
                      onAdd={(file) => void addPhoto(keyOf.get(t.id) ?? '', file)}
                      onOpen={setOpen}
                    />
                  </TaskLine>
                );
              })}
            </ul>
          </section>
        );
      })}

      {orphans.length > 0 && (
        <section className="card stack-sm">
          <h2 className="h2">תמונות נוספות מהיום</h2>
          <p className="muted small">המשימות שלהן שונו בסידור אחרי שהתמונות נוספו.</p>
          <TaskPhotos photos={orphans} canAdd={false} busy={false} failed={false} onAdd={() => undefined} onOpen={setOpen} />
        </section>
      )}

      {(day.vehicle_notes.length > 0 || day.notes.length > 0) && (
        <section className="card stack-sm">
          {day.vehicle_notes.length > 0 && (
            <>
              <h2 className="h2">סידור רכב</h2>
              <ul className="plain">
                {day.vehicle_notes.map((v, i) => (
                  <li key={i}>{v}</li>
                ))}
              </ul>
            </>
          )}
          {day.notes.length > 0 && (
            <>
              <h2 className="h2">הערות</h2>
              <ul className="plain">
                {day.notes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      <section className="card stack-sm">
        <button className="link" onClick={() => setShowRaw(!showRaw)}>
          {showRaw ? 'הסתרת ההודעה המקורית' : 'ההודעה המקורית'}
        </button>
        {showRaw && <pre className="raw">{day.raw_text}</pre>}
      </section>

      {open && (
        <PhotoViewer
          photo={open}
          title={photoTitle(open)}
          onClose={() => setOpen(null)}
          onDelete={profile.role === 'admin' || open.created_by === profile.id ? () => void deletePhoto(open) : undefined}
        />
      )}
    </div>
  );
}
