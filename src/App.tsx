import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { AppContext, useApp } from './appContext';
import { isConfigured } from './config';
import { store } from './lib/store';
import { ImportsHome } from './imports/ui/ImportsHome';
import { ImportsHistory } from './imports/ui/ImportsHistory';
import { InvoiceCheck } from './imports/ui/InvoiceCheck';
import { canUseImports, deviceCode, type Place, type Profile, type Worker } from './lib/types';
import { Dashboard } from './ui/admin/Dashboard';
import { Drivers } from './ui/admin/Drivers';
import { PhotosBoard } from './ui/admin/PhotosBoard';
import { ImportChat } from './ui/admin/ImportChat';
import { Places } from './ui/admin/Places';
import { Users } from './ui/admin/Users';
import { Savings } from './ui/admin/Savings';
import { SavingsReport } from './ui/admin/SavingsReport';
import { Week } from './ui/admin/Week';
import { DayView } from './ui/DayView';
import { DriverHome } from './ui/DriverHome';
import { Home } from './ui/Home';
import { Launcher } from './ui/Launcher';
import { ROUTE_HOME } from './appContext';
import { Login } from './ui/Login';
import { Review } from './ui/Review';
import { BUILD_ID, useUpdateAvailable } from './version';

function currentPath(): string {
  return window.location.hash.replace(/^#/, '') || '/';
}

function useHashPath(): string {
  const [path, setPath] = useState(currentPath);
  useEffect(() => {
    const onChange = () => setPath(currentPath());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return path;
}

export function App({ demo }: { demo: boolean }) {
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [places, setPlaces] = useState<Place[]>([]);
  const [error, setError] = useState<string | null>(null);
  const path = useHashPath();

  const load = useCallback(async () => {
    try {
      const p = await store().getProfile();
      if (p && (p.role === 'admin' || p.role === 'planner' || p.role === 'driver')) {
        const [w, pl] = await Promise.all([store().loadWorkers(), store().loadPlaces()]);
        setWorkers(w);
        setPlaces(pl);
      }
      setProfile(p);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
    return store().onAuthChange(() => void load());
  }, [load]);

  const reloadPlaces = useCallback(async () => {
    setPlaces(await store().loadPlaces());
  }, []);

  if (!isConfigured && !demo) {
    return <CenteredMessage title="Trimaco Route" text="האפליקציה עוד לא מחוברת למסד הנתונים." />;
  }
  if (error) {
    return (
      <CenteredMessage title="משהו השתבש" text={`אין חיבור לשרת כרגע. ${error}`}>
        <button className="btn btn-primary" onClick={() => void load()}>
          לנסות שוב
        </button>
      </CenteredMessage>
    );
  }
  if (profile === undefined) return <CenteredMessage title="Trimaco Route" text="טוען…" />;
  if (profile === null) return <Login />;
  if (profile.role === 'blocked' || profile.role === 'pending') {
    return (
      <CenteredMessage title="אין גישה" text="למכשיר הזה אין כרגע גישה לאפליקציה.">
        <p className="muted small">
          קוד המכשיר: <span dir="ltr">{deviceCode(profile.id)}</span>
        </p>
      </CenteredMessage>
    );
  }

  return (
    <AppContext.Provider value={{ profile, workers, places, reloadPlaces, demo }}>
      <Shell path={path} />
    </AppContext.Provider>
  );
}

type App = 'launcher' | 'route' | 'imports';

function Shell({ path }: { path: string }) {
  const { profile, demo } = useApp();
  const isAdmin = profile.role === 'admin';
  const imports = canUseImports(profile);
  // Whoever has both apps starts on a screen with one square per app; everyone else goes straight to Route.
  const app: App = imports && path === '/' ? 'launcher' : imports && path.startsWith('/imports') ? 'imports' : 'route';
  const tabs =
    app === 'imports'
      ? [
          { path: '/imports', label: 'המלצה למשלוח' },
          { path: '/imports/invoice', label: 'בדיקת חשבונית' },
          { path: '/imports/history', label: 'היסטוריה' },
        ]
      : app === 'route'
        ? [
            { path: ROUTE_HOME, label: 'סידור יומי' },
            ...(isAdmin
              ? [
                  { path: '/admin', label: 'לוח מנהל' },
                  { path: '/admin/places', label: 'מקומות' },
                  { path: '/admin/import', label: 'ייבוא' },
                  { path: '/admin/users', label: 'משתמשים' },
                ]
              : []),
          ]
        : [];
  const here = path === '/' ? ROUTE_HOME : path;
  const active = tabs.reduce((best, t) => (here.startsWith(t.path) && t.path.length > best.length ? t.path : best), '');
  const updateAvailable = useUpdateAvailable();
  const title = app === 'imports' ? 'Trimaco Imports' : app === 'route' ? 'Trimaco Route' : 'Trimaco';

  return (
    <>
      {updateAvailable && (
        <button className="update-bar" onClick={() => window.location.reload()}>
          יש גרסה חדשה של האפליקציה. לחיצה כאן לרענון.
        </button>
      )}
      <header className="app-header">
        <div className="app-header-inner">
          <a className="brand" href={imports ? '#/' : `#${ROUTE_HOME}`}>
            <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width={28} height={28} />
            <span>{title}</span>
            {demo && <span className="chip chip-warn">דמו</span>}
          </a>
          {/* No sign-out: without passwords, coming back would register a new device. */}
          <div className="header-user">
            <span className="muted">{profile.display_name}</span>
          </div>
        </div>
        {tabs.length > 1 && (
          <nav className="tabs">
            {tabs.map((t) => (
              <a key={t.path} href={`#${t.path}`} className={t.path === active ? 'tab tab-active' : 'tab'}>
                {t.label}
              </a>
            ))}
          </nav>
        )}
      </header>
      <main className="container">
        {app === 'launcher' ? (
          <Launcher />
        ) : app === 'imports' ? (
          importsRoute(path)
        ) : profile.role === 'driver' ? (
          driverRoute(path)
        ) : (
          route(path, isAdmin)
        )}
      </main>
      <footer className="app-footer muted small" dir="ltr">
        {title} · {BUILD_ID}
      </footer>
    </>
  );
}

/** A driver opens the schedules and adds photos, nothing else. */
function driverRoute(path: string) {
  const day = path.match(/^\/day\/(\d{4}-\d{2}-\d{2})$/);
  if (day) return <DayView key={day[1]} date={day[1]} />;
  return <DriverHome />;
}

function route(path: string, isAdmin: boolean) {
  if (path === '/review') return <Review />;
  const day = path.match(/^\/day\/(\d{4}-\d{2}-\d{2})$/);
  if (day) return <DayView key={day[1]} date={day[1]} />;
  if (isAdmin && path === '/admin') return <Dashboard />;
  if (isAdmin && path === '/admin/places') return <Places />;
  if (isAdmin && path === '/admin/import') return <ImportChat />;
  if (isAdmin && path === '/admin/users') return <Users />;
  if (isAdmin && path === '/admin/savings') return <Savings />;
  if (isAdmin && path === '/admin/savings/report') return <SavingsReport />;
  if (isAdmin && path === '/admin/drivers') return <Drivers />;
  if (isAdmin && path === '/admin/photos') return <PhotosBoard />;
  const week = path.match(/^\/admin\/week(?:\/(\d{4}-\d{2}-\d{2}))?$/);
  if (isAdmin && week) return <Week key={week[1] ?? 'now'} date={week[1]} />;
  return <Home />;
}

function importsRoute(path: string) {
  if (path === '/imports/history') return <ImportsHistory />;
  if (path === '/imports/invoice') return <InvoiceCheck />;
  return <ImportsHome />;
}


function CenteredMessage({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className="centered">
      <div className="card narrow stack">
        <h1 className="h1">{title}</h1>
        <p className="muted">{text}</p>
        {children}
      </div>
    </div>
  );
}
