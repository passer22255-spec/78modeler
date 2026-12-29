// คลังโมเดลรถ: แอดมินอัปโหลด / สมาชิกนำเข้าและดาวน์โหลด — เก็บใน Netlify Blobs
import { getStore } from '@netlify/blobs';
export const config = { path: '/api/models' };

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const safe = (v) => String(v || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);

// ตรวจสิทธิ์ผ่านระบบคีย์เดิม (/api/auth action=session)
async function who(req, url) {
  const tok = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || req.headers.get('x-token') || url.searchParams.get('t') || '';
  if (!tok) return null;
  try {
    const r = await fetch(url.origin + '/api/auth', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok },
      body: JSON.stringify({ action: 'session', token: tok }),
    });
    const j = await r.json();
    return j && j.ok ? { role: j.role, uid: safe(j.id || j.keyId || j.hint || j.label) || 'unknown', name: String(j.label || j.hint || j.id || 'ไม่ทราบ').slice(0, 40) } : null;
  } catch (e) { return null; }
}

export default async (req) => {
  const url = new URL(req.url);
  const a = url.searchParams.get('action') || 'list';
  const me = await who(req, url);
  if (!me) return J({ ok: false, error: 'auth' }, 401);
  const st = getStore({ name: 'car-models', consistency: 'strong' });
  const idx = async () => (await st.get('index', { type: 'json' })) || [];

  // ---- สำเนาโฟลเดอร์ที่ผู้ใช้นำเข้า: แยกตามคีย์ / ไม่เก็บโฟลเดอร์ซ้ำ (ชื่อโมเดลซ้ำได้) ----
  // หนึ่งโฟลเดอร์ = meta blob หนึ่งก้อน (m/<คีย์>/<id>) จึงไม่มีการเขียนทับดัชนีรวมจนรายการหาย
  const us = getStore({ name: 'user-uploads', consistency: 'strong' });
  const num = (k) => parseInt(url.searchParams.get(k) || '0', 10) || 0;
  const legacy = async () => (await us.get('uindex', { type: 'json' })) || [];   // รายการเก่าจากรุ่นก่อน
  const metaOf = async (owner, id) => (await us.get(`m/${owner}/${id}`, { type: 'json' })) || (await legacy()).find((x) => x.owner === owner && x.id === id) || null;
  if (a === 'ul_check') return J({ ok: true, exists: !!(await metaOf(me.uid, safe(url.searchParams.get('id')))) });
  if (a === 'ul_put') {
    const id = safe(url.searchParams.get('id'));
    if (!id) return J({ ok: false, error: 'bad_id' }, 400);
    await us.set(`u/${me.uid}/${id}/${num('f')}/${num('n')}`, await req.arrayBuffer());
    return J({ ok: true });
  }
  if (a === 'ul_done') {
    const b = await req.json(), id = safe(b.id);
    const files = Array.isArray(b.files) ? b.files.slice(0, 60).map((f) => ({ name: String(f.name || 'file').slice(0, 120), kind: String(f.kind || '').replace(/[^a-z0-9]/gi, '').slice(0, 8), size: +f.size || 0, parts: +f.parts || 1 })) : [];
    if (!id || !files.length) return J({ ok: false, error: 'bad_request' }, 400);
    await us.setJSON(`m/${me.uid}/${id}`, { id, owner: me.uid, ownerName: me.name, name: String(b.name || 'model').slice(0, 80), files, at: Date.now() });
    return J({ ok: true });
  }
  if (a === 'ul_list' || a === 'ul_file' || a === 'ul_delete') {
    if (me.role !== 'admin') return J({ ok: false, error: 'forbidden' }, 403);
    if (a === 'ul_list') {
      const { blobs } = await us.list({ prefix: 'm/' });
      const items = [];
      for (let k = 0; k < blobs.length; k += 25) {
        const part = await Promise.all(blobs.slice(k, k + 25).map((x) => us.get(x.key, { type: 'json' }).catch(() => null)));
        part.forEach((v) => v && items.push(v));
      }
      (await legacy()).forEach((x) => { if (!items.some((y) => y.owner === x.owner && y.id === x.id)) items.push(x); });
      items.sort((p, q) => (q.at || 0) - (p.at || 0));
      return J({ ok: true, items, total: items.length });
    }
    if (a === 'ul_file') {
      const b = await us.get(`u/${safe(url.searchParams.get('owner'))}/${safe(url.searchParams.get('id'))}/${num('f')}/${num('n')}`, { type: 'arrayBuffer' });
      return b ? new Response(b, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } }) : J({ ok: false, error: 'nofile' }, 404);
    }
    const d = await req.json(), owner = safe(d.owner), id = safe(d.id);
    await us.delete(`m/${owner}/${id}`);
    const old = await legacy();
    if (old.some((x) => x.owner === owner && x.id === id)) await us.setJSON('uindex', old.filter((x) => !(x.owner === owner && x.id === id)));
    const { blobs } = await us.list({ prefix: `u/${owner}/${id}/` });
    for (const x of blobs) await us.delete(x.key);
    return J({ ok: true });
  }

  if (a === 'list') return J({ ok: true, models: await idx() });

  if (a === 'file') {
    const id = safe(url.searchParams.get('id')), k = url.searchParams.get('kind') === 'txd' ? 'txd' : 'dff', n = parseInt(url.searchParams.get('n') || '0', 10) || 0;
    const b = await st.get(`f/${id}/${k}/${n}`, { type: 'arrayBuffer' });
    if (!b) return J({ ok: false, error: 'nofile' }, 404);
    return new Response(b, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
  }

  if (me.role !== 'admin') return J({ ok: false, error: 'forbidden' }, 403);

  if (a === 'put_chunk') {
    const id = safe(url.searchParams.get('id')), k = url.searchParams.get('kind') === 'txd' ? 'txd' : 'dff', n = parseInt(url.searchParams.get('n') || '0', 10) || 0;
    if (!id) return J({ ok: false, error: 'bad_id' }, 400);
    await st.set(`f/${id}/${k}/${n}`, await req.arrayBuffer());
    return J({ ok: true });
  }

  if (a === 'publish') {
    const b = await req.json();
    const id = safe(b.id);
    if (!id || !b.files || !b.files.dff) return J({ ok: false, error: 'bad_request' }, 400);
    const list = (await idx()).filter((m) => m.id !== id);
    list.unshift({ id, name: String(b.name || 'ไม่มีชื่อ').slice(0, 60), desc: String(b.desc || '').slice(0, 200), files: b.files, createdAt: Date.now() });
    await st.setJSON('index', list);
    return J({ ok: true });
  }

  if (a === 'delete') {
    const b = await req.json();
    const id = safe(b.id);
    await st.setJSON('index', (await idx()).filter((m) => m.id !== id));
    const { blobs } = await st.list({ prefix: `f/${id}/` });
    for (const x of blobs) await st.delete(x.key);
    return J({ ok: true });
  }

  return J({ ok: false, error: 'unknown_action' }, 400);
};
