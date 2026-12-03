import { createClient } from '@supabase/supabase-js';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../config';
import { fromRow, toRow } from '../imports/invoice/stored';
import type { ImportRequest, Shipment } from '../imports/model';
import type { TaskPhoto } from './photos';
import type { DaySummary, Store } from './store';
import type { AdviceDecision, DayRow, Place, Profile, TaskRow, Worker } from './types';

interface Result<T> {
  data: T | null;
  error: { message: string } | null;
}

function check<T>(res: Result<T>): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
}

const PAGE = 1000; // PostgREST returns at most 1000 rows per request
const PHOTOS = 'task-photos'; // private storage bucket
const LINK_SECONDS = 6 * 60 * 60;

async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<Result<T[]>>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const rows = check(await page(from, from + PAGE - 1)) ?? [];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

export function createSupabaseStore(): Store {
  const sb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

  return {
    async getProfile() {
      const { data } = await sb.auth.getSession();
      const user = data.session?.user;
      if (!user) return null;
      const res = await sb
        .from('profiles')
        .select('*') // '*' keeps working before a new column (imports) is added
        .eq('id', user.id)
        .maybeSingle();
      const profile = check(res) as Profile | null;
      const name = (user.user_metadata?.name as string | undefined) ?? '';
      return profile ?? { id: user.id, username: '', display_name: name, role: 'pending' };
    },

    async enter(name) {
      const { error } = await sb.auth.signInAnonymously({ options: { data: { name: name.trim() } } });
      if (!error) return null;
      if (/anonymous/i.test(error.message)) return 'הכניסה עוד לא הופעלה בשרת. פנו למנהל המערכת.';
      return `הכניסה נכשלה: ${error.message}`;
    },

    onAuthChange(cb) {
      const { data } = sb.auth.onAuthStateChange((event) => {
        if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') cb();
      });
      return () => data.subscription.unsubscribe();
    },

    async listProfiles() {
      return check(
        await sb.from('profiles').select('*').order('created_at', { ascending: false }),
      ) as Profile[];
    },

    async updateProfile(id, patch) {
      check(await sb.from('profiles').update(patch).eq('id', id));
    },

    async loadWorkers() {
      return check(await sb.from('workers').select('*').eq('active', true).order('sort_order')) as Worker[];
    },

    async loadPlaces() {
      return fetchAll<Place>((from, to) => sb.from('places').select('*').order('name').range(from, to));
    },

    async createPlace(p) {
      const row = {
        name: p.name.trim(),
        region: p.region,
        kind: p.kind,
        aliases: p.aliases ?? [],
        city: p.city ?? null,
        address: p.address ?? null,
        lat: p.lat ?? null,
        lng: p.lng ?? null,
      };
      return check(await sb.from('places').insert(row).select('*').single()) as Place;
    },

    async updatePlace(id, patch) {
      check(await sb.from('places').update(patch).eq('id', id));
    },

    async deletePlace(id) {
      check(await sb.from('places').delete().eq('id', id));
    },

    async addPlaceAlias(id, alias) {
      check(await sb.rpc('add_place_alias', { p_place: id, p_alias: alias }));
    },

    async mergePlaces(sourceId, targetId) {
      check(await sb.rpc('merge_places', { p_source: sourceId, p_target: targetId }));
    },

    async resolveLocationText(text, placeId) {
      check(await sb.rpc('resolve_location_text', { p_text: text, p_place: placeId }));
    },

    async saveDay(input) {
      const day = {
        raw_text: input.rawText,
        intro: input.intro,
        vehicle_notes: input.vehicleNotes,
        notes: input.notes,
        source: input.source,
        message_sent_at: input.messageSentAt,
      };
      check(await sb.rpc('save_day', { p_date: input.date, p_day: day, p_tasks: input.tasks }));
    },

    async deleteDay(date) {
      check(await sb.from('days').delete().eq('date', date));
    },

    async listDays(limit) {
      return check(
        await sb.from('days').select('date, saved_at, source, version').order('date', { ascending: false }).limit(limit),
      ) as { date: string; saved_at: string; source: DayRow['source']; version: number }[];
    },

    async daysBetween(from, to) {
      return check(
        await sb
          .from('days')
          .select('date, saved_at, source, version, saved_by')
          .gte('date', from)
          .lte('date', to)
          .order('date'),
      ) as DaySummary[];
    },

    async getDay(date) {
      const day = check(await sb.from('days').select('*').eq('date', date).maybeSingle()) as DayRow | null;
      if (!day) return null;
      const tasks = check(await sb.from('tasks').select('*').eq('date', date).order('seq')) as TaskRow[];
      return { day, tasks };
    },

    async existingDates(dates) {
      const found = new Set<string>();
      for (let i = 0; i < dates.length; i += 100) {
        const chunk = dates.slice(i, i + 100);
        const rows = check(await sb.from('days').select('date').in('date', chunk)) as { date: string }[];
        rows.forEach((r) => found.add(r.date));
      }
      return found;
    },

    async tasksBetween(from, to) {
      return fetchAll<TaskRow>((a, b) =>
        sb.from('tasks').select('*').gte('date', from).lte('date', to).order('date').order('id').range(a, b),
      );
    },

    async unresolvedTasks() {
      return fetchAll<TaskRow>((a, b) =>
        sb
          .from('tasks')
          .select('*')
          .is('place_id', null)
          .not('location_text', 'is', null)
          .order('date', { ascending: false })
          .order('id')
          .range(a, b),
      );
    },

    async recordAdvice(rows, opts) {
      if (rows.length === 0) return;
      const { data } = await sb.auth.getSession();
      const now = new Date().toISOString();
      const payload = rows.map((r) => ({ ...r, decided_by: data.session?.user.id ?? null, decided_at: now }));
      check(
        await sb.from('advice_decisions').upsert(payload, {
          onConflict: 'date,place_id,from_worker,to_worker',
          ignoreDuplicates: opts?.keepExisting ?? false,
        }),
      );
    },

    async listImportShipments() {
      return fetchAll<Shipment>((a, b) => sb.from('import_shipments').select('*').order('month').range(a, b));
    },

    async recordImportRequest(r) {
      // without a number the row doesn't need the column (added later)
      const { reference, ...rest } = r;
      check(await sb.from('import_requests').insert(reference ? r : rest));
    },

    async listImportRequests(limit) {
      return check(
        await sb.from('import_requests').select('*').order('created_at', { ascending: false }).limit(limit),
      ) as ImportRequest[];
    },

    async listImportInvoices() {
      const rows = await fetchAll<Record<string, unknown>>((a, b) =>
        sb.from('import_invoices').select('*').order('invoice_date', { ascending: false }).range(a, b),
      );
      return rows.map(fromRow);
    },

    async saveImportInvoice(inv) {
      check(await sb.from('import_invoices').upsert(toRow(inv), { onConflict: 'carrier,invoice_no' }));
    },

    async listAdvice(from, to) {
      return fetchAll<AdviceDecision>((a, b) =>
        sb
          .from('advice_decisions')
          .select('date, place_id, place_name, from_worker, to_worker, saved_min, saved_km, decision, decided_by, decided_at')
          .gte('date', from)
          .lte('date', to)
          .order('date', { ascending: false })
          .order('decided_at', { ascending: false })
          .range(a, b),
      );
    },

    async listPhotos(from, to) {
      const rows = await fetchAll<Omit<TaskPhoto, 'url'>>((a, b) =>
        sb
          .from('task_photos')
          .select('*')
          .gte('date', from)
          .lte('date', to)
          .order('date', { ascending: false })
          .order('created_at')
          .range(a, b),
      );
      if (!rows.length) return [];
      const links = check(await sb.storage.from(PHOTOS).createSignedUrls(rows.map((r) => r.path), LINK_SECONDS));
      const url = new Map(links.map((l) => [l.path, l.signedUrl]));
      return rows.map((r) => ({ ...r, url: url.get(r.path) ?? '' }));
    },

    async addPhoto(date, taskKey, image) {
      const path = `${date}/${crypto.randomUUID()}.jpg`;
      check(await sb.storage.from(PHOTOS).upload(path, image, { contentType: 'image/jpeg' }));
      const res = await sb.from('task_photos').insert({ date, task_key: taskKey, path }).select().single();
      if (res.error) {
        await sb.storage.from(PHOTOS).remove([path]);
        throw new Error(res.error.message);
      }
      const link = check(await sb.storage.from(PHOTOS).createSignedUrl(path, LINK_SECONDS));
      return { ...(res.data as Omit<TaskPhoto, 'url'>), url: link.signedUrl };
    },

    async deletePhoto(photo) {
      check(await sb.from('task_photos').delete().eq('id', photo.id));
      check(await sb.storage.from(PHOTOS).remove([photo.path]));
    },
  };
}
