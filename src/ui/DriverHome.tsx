import { useEffect, useState } from 'react';
import { useApp } from '../appContext';
import { formatDayLong, toISODate } from '../lib/dates';
import { store, type DaySummary } from '../lib/store';
import { addDays } from '../lib/week';

/** A driver's start screen: the schedules up to today, to open one and add photos to its tasks. */
export function DriverHome() {
  const { profile } = useApp();
  const today = toISODate(new Date());
  const [days, setDays] = useState<DaySummary[] | null>(null);
  const [counts, setCounts] = useState<Map<string, number>>(new Map());

  useEffect(() => {
    const from = addDays(today, -45);
    store()
      .daysBetween(from, today)
      .then((d) => setDays([...d].sort((a, b) => b.date.localeCompare(a.date))))
      .catch(() => setDays([]));
    store()
      .listPhotos(from, today)
      .then((photos) => {
        const n = new Map<string, number>();
        photos.forEach((p) => n.set(p.date, (n.get(p.date) ?? 0) + 1));
        setCounts(n);
      })
      .catch(() => undefined);
  }, [today]);

  return (
    <div className="stack-lg">
      <section className="stack-sm">
        <h1 className="h1">שלום {profile.display_name}</h1>
        <p className="muted">בוחרים את היום, ואחרי כל מסירה מוסיפים תמונה ליד המשימה.</p>
      </section>

      <section className="stack">
        <h2 className="h2">הסידורים</h2>
        {days === null && <p className="muted">טוען…</p>}
        {days?.length === 0 && <p className="muted">עוד אין סידורים.</p>}
        {days && days.length > 0 && (
          <ul className="list card flush">
            {days.map((d) => {
              const n = counts.get(d.date) ?? 0;
              return (
                <li key={d.date}>
                  <a className="list-link" href={`#/day/${d.date}`}>
                    <span>
                      {formatDayLong(d.date)} {d.date === today && <span className="chip chip-ok">היום</span>}
                    </span>
                    <span className="muted small">{n === 0 ? 'אין תמונות' : n === 1 ? 'תמונה אחת' : `${n} תמונות`}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
