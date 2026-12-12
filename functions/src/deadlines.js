// Deadline ("cases") logic, kept in step with index.html so that changes made
// through Claude look exactly like changes made in the app.
// Data lives at users/{uid}/cases/{id}; the app listens to it in real time.

export const FIELDS = ['caseNo', 'client', 'task', 'assignee', 'memo', 'reportDue', 'submitDue', 'extendedDue',
  'extendable', 'reportDrafted', 'submitDrafted', 'reportDone', 'submitDone'];

export const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

export const isYmd = s => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

export const diff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const dLabel = d => d === 0 ? 'D-Day' : d > 0 ? 'D-' + d : 'D+' + (-d);

// Same as the app: nearest deadline that is not yet done.
export const keyDate = x => [x.reportDone ? null : x.reportDue, x.submitDone ? null : (x.submitDue || x.extendedDue)]
  .filter(isYmd).sort()[0] || '9999-12-31';

// Same id rule as the app's chat input (idFor in index.html).
export const idFor = c => String(c).split(' / ')[0].trim().replace(/[\/\s]+/g, '-').replace(/[^A-Za-z0-9가-힣_-]/g, '') || ('case-' + Date.now());

// Same as finish() in index.html: stamps *On dates, keeps status/extendable consistent.
export function finish(prev, patch, today = kstToday()) {
  const m = {...prev, ...patch};
  for (const k of ['reportDrafted', 'submitDrafted', 'reportDone', 'submitDone']) {
    if (k in patch && !!patch[k] !== !!prev[k]) patch[k + 'On'] = patch[k] ? today : null;
  }
  if (m.extendedDue) patch.extendable = true;
  const hasSubmit = isYmd(m.submitDue) || isYmd(m.extendedDue);
  if (['reportDone', 'submitDone', 'reportDue', 'submitDue', 'extendedDue'].some(k => k in patch)) {
    patch.status = (m.submitDone || (!hasSubmit && m.reportDone)) ? 'done' : 'open';
  }
  patch.updatedAt = new Date().toISOString();
  return patch;
}

// Same as clean() in index.html, but reports bad dates instead of silently dropping them.
export function clean(d) {
  const o = {};
  for (const k of FIELDS) if (d && typeof d === 'object' && k in d && d[k] !== undefined) {
    const v = d[k];
    if (/Due$/.test(k)) {
      if (v === null || v === '') o[k] = null;
      else if (isYmd(v)) o[k] = v;
      else throw new UserError(`${k}: 날짜는 YYYY-MM-DD 형식의 실제 날짜여야 합니다 (받은 값: ${v}).`);
    } else if (/Drafted$|Done$|^extendable$/.test(k)) o[k] = !!v;
    else o[k] = String(v ?? '').slice(0, 500);
  }
  return o;
}

export class UserError extends Error {}

// What Claude sees for one row.
export function view(id, x, today = kstToday()) {
  const pending = [];
  if (isYmd(x.reportDue) && !x.reportDone) pending.push({kind: 'report', label: '보고기한', date: x.reportDue});
  const sub = x.submitDue || x.extendedDue;
  if (isYmd(sub) && !x.submitDone) pending.push({kind: 'submit', label: x.submitDue ? '제출기한' : '연장 만료일', date: sub});
  pending.sort((a, b) => a.date.localeCompare(b.date));
  const next = pending[0];
  return {
    id,
    caseNo: x.caseNo || '',
    client: x.client || '',
    task: x.task || '',
    assignee: x.assignee || '',
    memo: x.memo || '',
    reportDue: x.reportDue || null,
    submitDue: x.submitDue || null,
    extendedDue: x.extendedDue || null,
    extendable: !!x.extendable,
    reportDrafted: !!x.reportDrafted,
    submitDrafted: !!x.submitDrafted,
    reportDone: !!x.reportDone,
    submitDone: !!x.submitDone,
    status: x.status || 'open',
    archived: !!x.archived,
    next: x.status === 'done' || !next ? null : {...next, dday: dLabel(diff(today, next.date)), daysLeft: diff(today, next.date)},
    updatedAt: x.updatedAt || null,
  };
}

export function deadlineStore(db, uid) {
  const col = db.collection('users').doc(uid).collection('cases');

  async function all() {
    const snap = await col.get();
    return snap.docs.map(d => ({id: d.id, data: d.data()}));
  }

  async function getOne(id) {
    if (!id || typeof id !== 'string' || id.includes('/')) throw new UserError('id가 올바르지 않습니다.');
    const s = await col.doc(id).get();
    if (!s.exists) throw new UserError(`id "${id}"인 기한을 찾을 수 없습니다. list_deadlines로 id를 먼저 확인하세요.`);
    return s.data();
  }

  return {
    async list({status = 'open', query, client, withinDays, includeArchived = false, limit = 100} = {}) {
      const today = kstToday();
      const q = query ? String(query).toLowerCase() : '';
      const cl = client ? String(client).toLowerCase() : '';
      let rows = (await all()).filter(({data: x}) => {
        const isDone = x.status === 'done';
        if (status === 'open' && isDone) return false;
        if (status === 'done' && !isDone) return false;
        if (!includeArchived && x.archived) return false;
        if (cl && !String(x.client || '').toLowerCase().includes(cl)) return false;
        if (q && ![x.caseNo, x.client, x.task, x.memo, x.assignee].some(v => String(v || '').toLowerCase().includes(q))) return false;
        if (withinDays != null) {
          if (isDone) return false;
          const k = keyDate(x);
          if (k === '9999-12-31' || k > addDays(today, withinDays)) return false;
        }
        return true;
      });
      rows.sort((a, b) => {
        const ad = a.data.status === 'done', bd = b.data.status === 'done';
        if (ad !== bd) return ad ? 1 : -1;
        if (ad) return String(b.data.updatedAt || '').localeCompare(String(a.data.updatedAt || ''));
        return keyDate(a.data).localeCompare(keyDate(b.data));
      });
      const total = rows.length;
      rows = rows.slice(0, Math.max(1, Math.min(500, limit)));
      return {today, total, returned: rows.length, deadlines: rows.map(r => view(r.id, r.data, today))};
    },

    async get(id) {
      return view(id, await getOne(id));
    },

    async add(input, {allowDuplicate = false} = {}) {
      const data = clean(input);
      if (!data.caseNo || !data.caseNo.trim()) throw new UserError('caseNo(관리번호)는 꼭 넣어야 합니다.');
      const existing = await all();
      if (!allowDuplicate) {
        const dup = existing.find(({data: x}) => x.status !== 'done' && !x.archived
          && String(x.caseNo || '').trim() === data.caseNo.trim() && String(x.task || '').trim() === String(data.task || '').trim());
        if (dup) {
          throw new UserError(`같은 관리번호·업무 단계의 진행 중 기한이 이미 있습니다 (id "${dup.id}"). `
            + '고치려면 update_deadline을 쓰고, 정말 별도 줄로 추가하려면 allow_duplicate를 true로 하세요.');
        }
      }
      const key = idFor(data.caseNo);
      const ids = new Set(existing.map(r => r.id));
      let id = key, n = 2;
      while (ids.has(id)) id = key + '-' + n++;
      const base = {assignee: '', client: '', task: '', memo: '', reportDue: null, submitDue: null, extendedDue: null, extendable: false, status: 'open'};
      const doc = finish(base, {...base, ...data});
      // create() fails instead of overwriting if the id was taken in the meantime.
      await col.doc(id).create(doc);
      return view(id, doc);
    },

    async update(id, input) {
      const prev = await getOne(id);
      const data = clean(input);
      if (!Object.keys(data).length) throw new UserError('바꿀 필드를 하나 이상 넣으세요.');
      const patch = finish(prev, data);
      await col.doc(id).update(patch);
      return view(id, {...prev, ...patch});
    },

    async complete(id, step, undo = false) {
      const prev = await getOne(id);
      const key = {report: 'reportDone', submit: 'submitDone', report_draft: 'reportDrafted', submit_draft: 'submitDrafted'}[step];
      if (!key) throw new UserError('step은 report, submit, report_draft, submit_draft 중 하나여야 합니다.');
      if (step === 'submit' && !isYmd(prev.submitDue) && !isYmd(prev.extendedDue) && !undo) {
        throw new UserError('이 기한에는 제출기한이 없습니다. 보고 완료라면 step을 report로 하세요.');
      }
      if (step === 'report' && !isYmd(prev.reportDue) && !undo) {
        throw new UserError('이 기한에는 보고기한이 없습니다. 제출 완료라면 step을 submit으로 하세요.');
      }
      const patch = finish(prev, {[key]: !undo});
      await col.doc(id).update(patch);
      return view(id, {...prev, ...patch});
    },
  };
}
