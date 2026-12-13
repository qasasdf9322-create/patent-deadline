// Plain schedule items ("일정", no deadline), read-only for Claude.
// Data lives at users/{uid}/events/{id} = {title, date, time, memo, updatedAt}, same as index.html.
import {kstToday, isYmd, diff, UserError} from './deadlines.js';

const dLabel = d => d === 0 ? 'D-Day' : d > 0 ? 'D-' + d : 'D+' + (-d);

// Same match as the app's search box: title and memo, case ignored.
export const eventHit = (e, q) => !q || `${e.title || ''} ${e.memo || ''}`.toLowerCase().includes(q);

export function eventView(id, e, today = kstToday()) {
  const d = isYmd(e.date) ? diff(today, e.date) : null;
  return {
    id,
    title: e.title || '',
    date: e.date || null,
    time: e.time || '',
    memo: e.memo || '',
    dday: d === null ? null : dLabel(d),
    daysLeft: d,
    updatedAt: e.updatedAt || null,
  };
}

export function eventStore(db, uid) {
  const col = db.collection('users').doc(uid).collection('events');
  const sortKey = e => (e.date || '') + ' ' + (e.time || '');

  return {
    async list({query, from, to, when, limit = 100} = {}) {
      for (const [k, v] of [['from', from], ['to', to]]) {
        if (v != null && !isYmd(v)) throw new UserError(`${k}: 날짜는 YYYY-MM-DD 형식의 실제 날짜여야 합니다 (받은 값: ${v}).`);
      }
      if (from && to && from > to) throw new UserError('from이 to보다 늦습니다.');
      const today = kstToday();
      const range = when || (from || to ? 'all' : 'upcoming');
      const q = query ? String(query).toLowerCase() : '';
      const snap = await col.get();
      let rows = snap.docs.map(d => ({id: d.id, data: d.data()})).filter(({data: e}) => {
        if (!e.title || !isYmd(e.date)) return false;
        if (range === 'upcoming' && e.date < today) return false;
        if (range === 'past' && e.date >= today) return false;
        if (from && e.date < from) return false;
        if (to && e.date > to) return false;
        return eventHit(e, q);
      });
      // Past: most recent first. Otherwise: soonest first.
      rows.sort((a, b) => range === 'past'
        ? sortKey(b.data).localeCompare(sortKey(a.data))
        : sortKey(a.data).localeCompare(sortKey(b.data)));
      const total = rows.length;
      rows = rows.slice(0, Math.max(1, Math.min(500, limit)));
      return {today, total, returned: rows.length, events: rows.map(r => eventView(r.id, r.data, today))};
    },

    async get(id) {
      if (!id || typeof id !== 'string' || id.includes('/')) throw new UserError('id가 올바르지 않습니다.');
      const s = await col.doc(id).get();
      if (!s.exists) throw new UserError(`id "${id}"인 일정을 찾을 수 없습니다. list_events로 id를 먼저 확인하세요.`);
      return eventView(id, s.data());
    },
  };
}
