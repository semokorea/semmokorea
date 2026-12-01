// utils/oemProposals.js — OEM 제안서 (api/oem/quotes.js 에서 ?type=proposal 로 호출. 서버 함수 개수 제한 때문에 따로 함수 파일을 만들지 않음)
//
// POST   /api/oem/quotes?type=proposal                 — 제안서 저장 (주문관리에 '제안단계'(proposed) 주문도 생성)
// PUT    /api/oem/quotes?type=proposal&id=...          — 제안서 수정 (연결 주문이 아직 제안단계면 같이 수정)
// PATCH  /api/oem/quotes?type=proposal&id=...          — 상태 변경 { status: 'draft'|'sent' }
// DELETE /api/oem/quotes?type=proposal&id=...          — 삭제 (연결 주문이 아직 제안단계면 같이 삭제, 사진도 삭제)
// POST   /api/oem/quotes?type=proposal&action=photo    — 사진 1장 올리기 { data: 'data:image/jpeg;base64,...' } → { url, path }
// POST   /api/oem/quotes?type=proposal&action=adopt&id=... { items?: [{ quantity, unit_price }] } — 채택: 품목은 그대로, 수량·단가는 채택 창에서 고친 값으로 견적서를 만들고 주문을 '견적서발행'으로
//
// body(저장·수정): { client_id, title, valid_until, notes, items: [{ product_name, quantity, unit_price, features, photos: [{url, path}] }] }
const crypto = require('crypto');
const { supabase } = require('./supabase');
const { normCurrency, roundC, vatOf, toMoney } = require('./money');   // KRW만 부가세 10%, USD·CNY는 부가세 없음·소수점 2자리

const BUCKET = 'oem-proposals';
const MAX_ITEMS = 5;
const MAX_PHOTOS = 6;
const MAX_AMT = 999999999999;   // NUMERIC(14,2) 한도
const STATUSES = ['draft', 'sent'];

const kstToday = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
const toInt = v => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? Math.round(n) : NaN; };

async function nextNo(table, col, prefix) {
  const { data, error } = await supabase.from(table).select(col).like(col, prefix + '%').order(col, { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  const last = data && data[0] ? parseInt(data[0][col].slice(prefix.length), 10) || 0 : 0;
  return prefix + String(last + 1).padStart(3, '0');
}

// 우리 저장소에 올린 사진만 받는다 (다른 주소를 PDF에 끼워 넣지 못하게)
function cleanPhotos(list) {
  const base = String(process.env.SUPABASE_URL || '').replace(/\/$/, '') + `/storage/v1/object/public/${BUCKET}/`;
  const out = [];
  for (const p of Array.isArray(list) ? list : []) {
    const path = String(p?.path || '');
    if (!/^proposals\/[\w-]+\.(jpg|png|webp)$/.test(path)) continue;
    out.push({ path, url: base + path });
  }
  return out;
}

function parseBody(b) {
  if (!b.client_id) return { error: '거래처를 선택하세요.' };
  const currency = normCurrency(b.currency);
  const valid_until = b.valid_until ? String(b.valid_until).slice(0, 10) : null;
  if (valid_until && !/^\d{4}-\d{2}-\d{2}$/.test(valid_until)) return { error: '유효기간이 올바르지 않습니다.' };
  const title = String(b.title || '').trim().slice(0, 200) || null;
  const notes = String(b.notes || '').trim() || null;
  if (notes && notes.length > 3000) return { error: '메모는 3,000자 이하로 입력하세요.' };
  const items = [];
  for (const it of Array.isArray(b.items) ? b.items : []) {
    const name = String(it.product_name || '').trim();
    const features = String(it.features || '').trim() || null;
    const photos = cleanPhotos(it.photos);
    if (!name && !features && !photos.length && !it.quantity && !it.unit_price) continue;   // 빈 제품은 건너뜀
    if (!name) return { error: '제품명이 비어 있는 제품이 있습니다.' };
    if (name.length > 200) return { error: '제품명은 200자 이하로 입력하세요.' };
    const quantity = toInt(it.quantity), unit_price = toMoney(it.unit_price || 0, currency);
    if (!(quantity > 0)) return { error: `"${name}" 수량을 1 이상 입력하세요.` };
    if (!(unit_price >= 0)) return { error: `"${name}" 단가가 올바르지 않습니다.` };
    if (features && features.length > 3000) return { error: `"${name}" 제품 특징은 3,000자 이하로 입력하세요.` };
    if (photos.length > MAX_PHOTOS) return { error: `"${name}" 사진은 최대 ${MAX_PHOTOS}장입니다.` };
    if (quantity * unit_price > MAX_AMT) return { error: `"${name}" 금액이 너무 큽니다.` };
    items.push({ product_name: name, quantity, unit_price, total_price: roundC(quantity * unit_price, currency), features, photos });
  }
  if (!items.length) return { error: '제품을 1개 이상 입력하세요.' };
  if (items.length > MAX_ITEMS) return { error: `제품은 최대 ${MAX_ITEMS}개까지입니다.` };
  const total_amount = roundC(items.reduce((s, i) => s + i.total_price, 0), currency);
  const vat_amount = vatOf(total_amount, currency);
  if (total_amount + vat_amount > MAX_AMT) return { error: '제안 금액이 너무 큽니다.' };
  return { client_id: b.client_id, currency, title, valid_until, notes, items, total_amount, vat_amount };
}

const orderTitle = (p) => (p.title || (p.items[0].product_name + (p.items.length > 1 ? ` 외 ${p.items.length - 1}종` : ''))).slice(0, 200);
const orderItems = (orderId, items) => items.map(it => ({ oem_order_id: orderId, product_name: it.product_name, quantity: it.quantity, unit_price: it.unit_price, total_price: it.total_price }));

async function clientExists(id) {
  const { data, error } = await supabase.from('oem_clients').select('id').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return !!data;
}

async function saveItems(proposalId, items) {
  const { error } = await supabase.from('oem_proposal_items')
    .insert(items.map((it, i) => ({ ...it, proposal_id: proposalId, sort_order: i + 1 })));
  if (error) throw new Error(error.message);
}

// 더 이상 쓰지 않는 사진 파일 지우기 (실패해도 저장은 그대로)
async function removePhotos(paths) {
  const list = [...new Set(paths.filter(Boolean))];
  if (!list.length) return;
  const { error } = await supabase.storage.from(BUCKET).remove(list);
  if (error) console.error('[PROPOSAL] 사진 삭제 실패', error.message);
}

async function create(req, res) {
  const p = parseBody(req.body || {});
  if (p.error) return res.status(400).json({ error: p.error });
  if (!(await clientExists(p.client_id))) return res.status(400).json({ error: '거래처를 찾을 수 없습니다.' });
  const today = kstToday();
  const prefix = `PR-${today.slice(2, 4)}${today.slice(5, 7)}-`;
  let prop = null;
  for (let a = 0; a < 3 && !prop; a++) {
    const proposal_no = await nextNo('oem_proposals', 'proposal_no', prefix);
    const { data, error } = await supabase.from('oem_proposals').insert({
      proposal_no, client_id: p.client_id, currency: p.currency, status: 'draft', title: p.title, valid_until: p.valid_until, notes: p.notes,
      total_amount: p.total_amount, vat_amount: p.vat_amount
    }).select().single();
    if (!error) prop = data;
    else if (error.code !== '23505') throw new Error(error.message);
  }
  if (!prop) return res.status(409).json({ error: '제안번호 생성에 실패했습니다. 다시 시도하세요.' });
  try { await saveItems(prop.id, p.items); }
  catch (e) { await supabase.from('oem_proposals').delete().eq('id', prop.id); throw e; }

  // 주문관리에 '제안단계' 주문을 만들어 연결 (실패해도 제안서는 남기고 경고만)
  let warning = null;
  try {
    const oprefix = `OEM-${today.slice(2, 4)}${today.slice(5, 7)}-`;
    let order = null;
    for (let a = 0; a < 3 && !order; a++) {
      const order_no = await nextNo('oem_orders', 'order_no', oprefix);
      const { data, error } = await supabase.from('oem_orders').insert({
        order_no, client_id: p.client_id, currency: p.currency, status: 'proposed', title: orderTitle(p),
        total_amount: p.total_amount, vat_amount: p.vat_amount, shipping_fee: 0, order_dt: today, memo: `제안서 ${prop.proposal_no}`
      }).select().single();
      if (!error) order = data;
      else if (error.code !== '23505') throw new Error(error.message);
    }
    if (!order) throw new Error('주문번호 생성 실패');
    const { error: iErr } = await supabase.from('oem_order_items').insert(orderItems(order.id, p.items));
    if (iErr) { await supabase.from('oem_orders').delete().eq('id', order.id); throw new Error(iErr.message); }
    await supabase.from('oem_proposals').update({ oem_order_id: order.id }).eq('id', prop.id);
    prop.oem_order_id = order.id;
  } catch (e) {
    warning = '제안서는 저장됐지만 주문관리 연결에 실패했습니다: ' + e.message;
    console.error('[PROPOSAL→ORDER]', e.message);
  }
  return res.status(201).json({ ...prop, warning });
}

async function edit(req, res) {
  const id = req.query.id;
  if (!id) return res.status(400).json({ error: 'id가 필요합니다.' });
  const p = parseBody(req.body || {});
  if (p.error) return res.status(400).json({ error: p.error });
  if (!(await clientExists(p.client_id))) return res.status(400).json({ error: '거래처를 찾을 수 없습니다.' });
  const { data: old, error: oErr } = await supabase.from('oem_proposals').select('id, status, oem_order_id, oem_proposal_items ( photos )').eq('id', id).maybeSingle();
  if (oErr) throw new Error(oErr.message);
  if (!old) return res.status(404).json({ error: '제안서를 찾을 수 없습니다.' });

  const { data: prop, error } = await supabase.from('oem_proposals').update({
    client_id: p.client_id, currency: p.currency, title: p.title, valid_until: p.valid_until, notes: p.notes, total_amount: p.total_amount, vat_amount: p.vat_amount
  }).eq('id', id).select().single();
  if (error) throw new Error(error.message);
  const { error: dErr } = await supabase.from('oem_proposal_items').delete().eq('proposal_id', id);
  if (dErr) throw new Error(dErr.message);
  await saveItems(id, p.items);

  // 빠진 사진 파일 정리
  const keep = new Set(p.items.flatMap(it => it.photos.map(x => x.path)));
  await removePhotos((old.oem_proposal_items || []).flatMap(it => (it.photos || []).map(x => x.path)).filter(x => !keep.has(x)));

  let orderNote = null;
  if (old.oem_order_id) {
    const { data: o } = await supabase.from('oem_orders').select('id, order_no, status').eq('id', old.oem_order_id).maybeSingle();
    if (o && o.status === 'proposed') {
      await supabase.from('oem_orders').update({ client_id: p.client_id, currency: p.currency, title: orderTitle(p), total_amount: p.total_amount, vat_amount: p.vat_amount }).eq('id', o.id);
      await supabase.from('oem_order_items').delete().eq('oem_order_id', o.id);
      await supabase.from('oem_order_items').insert(orderItems(o.id, p.items));
    } else if (o) {
      orderNote = `주문관리 ${o.order_no}는 이미 다음 단계라 바꾸지 않았습니다.`;
    }
  }
  return res.status(200).json({ ...prop, orderNote });
}

async function setStatus(req, res) {
  const id = req.query.id, status = (req.body || {}).status;
  if (!id) return res.status(400).json({ error: 'id가 필요합니다.' });
  if (!STATUSES.includes(status)) return res.status(400).json({ error: '상태가 올바르지 않습니다.' });
  const { data: cur } = await supabase.from('oem_proposals').select('status').eq('id', id).maybeSingle();
  if (!cur) return res.status(404).json({ error: '제안서를 찾을 수 없습니다.' });
  if (cur.status === 'adopted') return res.status(400).json({ error: '이미 채택된 제안서입니다. 견적서를 지우면 되돌아갑니다.' });
  const upd = { status, ...(status === 'sent' ? { sent_at: new Date().toISOString() } : {}) };
  const { data, error } = await supabase.from('oem_proposals').update(upd).eq('id', id).select().single();
  if (error) throw new Error(error.message);
  return res.status(200).json(data);
}

async function remove(req, res) {
  const id = req.query.id;
  if (!id) return res.status(400).json({ error: 'id가 필요합니다.' });
  const { data: prop, error } = await supabase.from('oem_proposals').select('id, proposal_no, oem_order_id, quotation_id, oem_proposal_items ( photos )').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!prop) return res.status(404).json({ error: '제안서를 찾을 수 없습니다.' });
  let orderNote = null, deleteOrderId = null;
  if (prop.oem_order_id) {
    const { data: o } = await supabase.from('oem_orders').select('id, order_no, status').eq('id', prop.oem_order_id).maybeSingle();
    if (o && o.status === 'proposed') { deleteOrderId = o.id; orderNote = `주문관리 ${o.order_no}(제안단계)도 같이 삭제했습니다.`; }
    else if (o) orderNote = `주문관리 ${o.order_no}는 다음 단계로 넘어가 있어 남겨 두었습니다.`;
  }
  const { error: dErr } = await supabase.from('oem_proposals').delete().eq('id', id);   // 품목은 CASCADE
  if (dErr) throw new Error(dErr.message);
  if (deleteOrderId) {
    await supabase.from('oem_order_items').delete().eq('oem_order_id', deleteOrderId);
    const { error: e2 } = await supabase.from('oem_orders').delete().eq('id', deleteOrderId);
    if (e2) orderNote = '제안서는 삭제됐지만 주문관리 주문 삭제에 실패했습니다: ' + e2.message;
  }
  await removePhotos((prop.oem_proposal_items || []).flatMap(it => (it.photos || []).map(x => x.path)));
  return res.status(200).json({ ok: true, proposal_no: prop.proposal_no, orderNote });
}

// 사진 1장: 화면에서 줄여서(긴 변 1600px JPEG) base64로 보낸다 → 저장소에 올리고 공개 주소를 돌려줌
async function uploadPhoto(req, res) {
  const m = /^data:(image\/(jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String((req.body || {}).data || ''));
  if (!m) return res.status(400).json({ error: '사진 형식이 올바르지 않습니다 (JPG·PNG·WEBP).' });
  const buf = Buffer.from(m[3], 'base64');
  if (buf.length > 4 * 1024 * 1024) return res.status(400).json({ error: '사진이 너무 큽니다 (4MB 이하).' });
  const ext = m[2] === 'jpeg' ? 'jpg' : m[2];
  const path = `proposals/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, buf, { contentType: m[1], cacheControl: '31536000', upsert: false });
  if (error) return res.status(500).json({ error: '사진 저장 실패: ' + error.message });
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
  return res.status(201).json({ path, url: data.publicUrl });
}

// 채택: 제안서 품목(제품명·수량·단가)으로 견적서를 만들고, 연결 주문을 '견적서발행'으로 넘긴다
// createQuoteRecord(row, items, prefix) 는 quotes.js 의 견적서 저장 함수 (번호 생성 + 품목 저장)
async function adopt(req, res, createQuoteRecord) {
  const id = req.query.id;
  if (!id) return res.status(400).json({ error: 'id가 필요합니다.' });
  const { data: prop, error } = await supabase.from('oem_proposals')
    .select('*, oem_proposal_items ( product_name, quantity, unit_price, total_price, sort_order )').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!prop) return res.status(404).json({ error: '제안서를 찾을 수 없습니다.' });
  if (prop.status === 'adopted' && prop.quotation_id) return res.status(200).json({ quote_id: prop.quotation_id, already: true });

  // 채택할 때 품목별 수량·단가를 바꿀 수 있다: body.items[i] = { quantity, unit_price } (제안서 품목 순서대로, 없으면 제안서 값)
  const over = Array.isArray((req.body || {}).items) ? req.body.items : [];
  const items = [];
  const src = (prop.oem_proposal_items || []).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const currency = normCurrency(prop.currency);   // 견적서·주문도 제안서와 같은 통화
  for (let i = 0; i < src.length; i++) {
    const it = src[i], o = over[i] || {};
    const quantity = o.quantity != null && o.quantity !== '' ? toInt(o.quantity) : it.quantity;
    const unit_price = o.unit_price != null && o.unit_price !== '' ? toMoney(o.unit_price, currency) : Number(it.unit_price);
    if (!(quantity > 0)) return res.status(400).json({ error: `"${it.product_name}" 수량을 1 이상 입력하세요.` });
    if (!(unit_price >= 0)) return res.status(400).json({ error: `"${it.product_name}" 단가가 올바르지 않습니다.` });
    if (quantity * unit_price > MAX_AMT) return res.status(400).json({ error: `"${it.product_name}" 금액이 너무 큽니다.` });
    items.push({ product_name: it.product_name, quantity, unit_price, total_price: roundC(quantity * unit_price, currency) });
  }
  if (!items.length) return res.status(400).json({ error: '제안서에 제품이 없습니다.' });
  const total_amount = roundC(items.reduce((s2, x) => s2 + x.total_price, 0), currency), vat_amount = vatOf(total_amount, currency);
  if (total_amount + vat_amount > MAX_AMT) return res.status(400).json({ error: '견적 금액이 너무 큽니다.' });
  const today = kstToday();
  const valid = new Date(Date.now() + 9 * 3600e3 + 14 * 864e5).toISOString().slice(0, 10);   // 견적 유효기간 기본 2주
  const quote = await createQuoteRecord({
    client_id: prop.client_id, currency, status: 'draft', valid_until: valid, total_amount, vat_amount,
    shipping_fee: 0, notes: `제안서 ${prop.proposal_no} 기준`
  }, items, `QT-${today.slice(2, 4)}${today.slice(5, 7)}-`);

  // 같은 주문을 이어서 쓴다: 제안단계 → 견적서발행. 주문이 없으면(지워졌으면) 견적서발행 주문을 새로 만든다
  let orderId = null;
  if (prop.oem_order_id) {
    const { data: o } = await supabase.from('oem_orders').select('id, status').eq('id', prop.oem_order_id).maybeSingle();
    if (o) {
      orderId = o.id;
      const upd = { memo: `제안서 ${prop.proposal_no} → 견적서 ${quote.quote_no}` };
      if (o.status === 'proposed') {
        // 아직 제안단계면 주문도 견적 수량·금액으로 맞춘다
        Object.assign(upd, { status: 'quoted', currency, total_amount, vat_amount });
        await supabase.from('oem_order_items').delete().eq('oem_order_id', o.id);
        await supabase.from('oem_order_items').insert(orderItems(o.id, items));
      }
      await supabase.from('oem_orders').update(upd).eq('id', o.id);
    }
  }
  if (!orderId) {
    const oprefix = `OEM-${today.slice(2, 4)}${today.slice(5, 7)}-`;
    const order_no = await nextNo('oem_orders', 'order_no', oprefix);
    const { data: o, error: e } = await supabase.from('oem_orders').insert({
      order_no, client_id: prop.client_id, currency, status: 'quoted', title: orderTitle({ title: prop.title, items }),
      total_amount, vat_amount, shipping_fee: 0, order_dt: today, memo: `제안서 ${prop.proposal_no} → 견적서 ${quote.quote_no}`
    }).select().single();
    if (e) throw new Error(e.message);
    orderId = o.id;
    await supabase.from('oem_order_items').insert(orderItems(o.id, items));
  }
  await supabase.from('oem_quotations').update({ oem_order_id: orderId }).eq('id', quote.id);
  await supabase.from('oem_proposals').update({ status: 'adopted', adopted_at: new Date().toISOString(), quotation_id: quote.id, oem_order_id: orderId }).eq('id', id);
  return res.status(201).json({ quote_id: quote.id, quote_no: quote.quote_no });
}

// 견적서를 지울 때: 제안서에서 채택해 만든 견적서면, 주문을 지우지 않고 '제안단계'로 되돌리고 제안서도 '전달완료'로
async function onQuoteDeleted(quoteId) {
  const { data: prop } = await supabase.from('oem_proposals').select('id, proposal_no, oem_order_id').eq('quotation_id', quoteId).maybeSingle();
  if (!prop) return null;
  await supabase.from('oem_proposals').update({ status: 'sent', quotation_id: null, adopted_at: null }).eq('id', prop.id);
  return prop;
}

async function handle(req, res, createQuoteRecord) {
  const action = req.query.action;
  try {
    if (req.method === 'POST' && action === 'photo') return await uploadPhoto(req, res);
    if (req.method === 'POST' && action === 'adopt') return await adopt(req, res, createQuoteRecord);
    if (req.method === 'POST') return await create(req, res);
    if (req.method === 'PUT') return await edit(req, res);
    if (req.method === 'PATCH') return await setStatus(req, res);
    if (req.method === 'DELETE') return await remove(req, res);
    return res.status(405).json({ error: 'Method Not Allowed' });
  } catch (e) {
    console.error('[PROPOSAL]', req.method, action, e.message);
    return res.status(500).json({ error: e.message });
  }
}

module.exports = { handle, onQuoteDeleted };
