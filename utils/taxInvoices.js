// 세금계산서 (홈택스 일괄발급 엑셀 작성용) — api/oem/orders.js?type=tax 로 들어온다 (서버 함수 개수 제한 때문에 같이 처리)
// GET    ?type=tax&month=YYYY-MM           — 그 달 계산서 + 미발행 OEM 주문 + 공급자 정보 + 월별 건수
// POST   ?type=tax                         — 작성 (body 아래 parseBody 참고)
// PUT    ?type=tax&id=                     — 수정 (발행완료 건은 수정 불가)
// DELETE ?type=tax&id=                     — 삭제 (발행완료 건은 '발행취소' 먼저)
// POST   ?type=tax&action=exported {ids}   — 엑셀 받은 시각 기록
// POST   ?type=tax&action=issued {ids}     — 홈택스 발급 완료 → status=issued, 연결 주문 invoice_issued=true(invoice_dt=작성일자)
// POST   ?type=tax&action=unissue {id}     — 발행완료 되돌리기 (연결 주문도 발행전으로)
// PUT    ?type=tax&action=supplier {...}   — 공급자(우리 회사) 정보 저장 (app_settings 'tax_supplier')
// 금액은 원 단위 정수. 품목은 홈택스 양식대로 최대 4개. 종류 01(일반)=세액 입력, 02(영세율)=세액 0.
const { supabase } = require('./supabase');

const MAX_ITEMS = 4;
const MAX_AMT = 999999999999999;
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s);
const digits = v => String(v ?? '').replace(/[^0-9]/g, '');
const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const num = v => { const s = String(v ?? '').replace(/,/g, '').trim(); if (s === '') return null; const n = Number(s); return Number.isFinite(n) ? n : NaN; };
const ORDER_SKIP = ['proposed', 'quoted', 'cancelled'];   // 계산서 대상이 아닌 주문 상태
const SUPPLIER_KEYS = { biz_no: 10, sub_no: 4, name: 70, rep: 30, addr: 150, biz_type: 40, biz_item: 60, email: 40 };
const BUYER_KEYS = { biz_no: 13, sub_no: 4, name: 70, rep: 30, addr: 150, biz_type: 40, biz_item: 60, email1: 40, email2: 40 };

function parseBody(b) {
  const kind = b.kind === '02' ? '02' : '01';
  const write_date = String(b.write_date || '').slice(0, 10);
  if (!isDate(write_date)) return { error: '작성일자를 입력하세요.' };
  const buyer = {};
  for (const [k, n] of Object.entries(BUYER_KEYS)) buyer[k] = k === 'biz_no' || k === 'sub_no' ? digits(b.buyer && b.buyer[k]).slice(0, n) : str(b.buyer && b.buyer[k], n * 2);
  if (!buyer.name) return { error: '공급받는자 상호를 입력하세요.' };
  const items = [];
  for (const it of Array.isArray(b.items) ? b.items : []) {
    const name = str(it.name, 200), spec = str(it.spec, 120), note = str(it.note, 200);
    const qty = num(it.qty), unit_price = num(it.unit_price), supply = num(it.supply), tax = num(it.tax);
    if (!name && supply === null) continue;   // 빈 줄
    if ([qty, unit_price, supply, tax].some(Number.isNaN)) return { error: `${items.length + 1}번 품목 숫자가 올바르지 않습니다.` };
    const day = Math.min(31, Math.max(1, parseInt(it.day, 10) || Number(write_date.slice(8, 10))));
    items.push({
      day, name, spec, note,
      qty: qty === null ? null : Math.round(qty * 100) / 100,
      unit_price: unit_price === null ? null : Math.round(unit_price * 100) / 100,
      supply: Math.round(supply || 0),
      tax: kind === '02' ? 0 : Math.round(tax || 0),
    });
  }
  if (!items.length) return { error: '품목을 1개 이상 입력하세요.' };
  if (items.length > MAX_ITEMS) return { error: `홈택스 양식은 품목이 최대 ${MAX_ITEMS}개입니다.` };
  const supply_total = items.reduce((s, i) => s + i.supply, 0);
  const tax_total = items.reduce((s, i) => s + i.tax, 0);
  if (Math.abs(supply_total) > MAX_AMT || Math.abs(tax_total) > MAX_AMT) return { error: '금액이 너무 큽니다.' };
  const order_ids = (Array.isArray(b.order_ids) ? b.order_ids : []).map(String).filter(s => /^[0-9a-f-]{36}$/i.test(s)).slice(0, 50);
  return {
    kind, write_date, inv_month: write_date.slice(0, 7),
    client_id: b.client_id || null, buyer, items, supply_total, tax_total,
    note: str(b.note, 300) || null,
    receipt_type: b.receipt_type === '01' ? '01' : '02',
    order_ids,
  };
}

// 거래처 정보도 같이 갱신 (체크했을 때) — 계산서 화면에서 고친 업태·종목·이메일 등을 다음에도 쓰게
async function syncClient(row, b) {
  if (!row.client_id || !b.update_client) return;
  const u = {};
  const bz = row.buyer;
  if (bz.biz_no) u.biz_no = bz.biz_no.length === 10 ? `${bz.biz_no.slice(0, 3)}-${bz.biz_no.slice(3, 5)}-${bz.biz_no.slice(5)}` : bz.biz_no;
  if (bz.rep) u.rep_name = bz.rep.slice(0, 50);
  if (bz.addr) u.address = bz.addr;
  if (bz.biz_type) u.biz_type = bz.biz_type.slice(0, 40);
  if (bz.biz_item) u.biz_item = bz.biz_item.slice(0, 60);
  if (bz.email1) u.email = bz.email1.slice(0, 100);
  u.email2 = bz.email2 ? bz.email2.slice(0, 100) : null;
  const { error } = await supabase.from('oem_clients').update(u).eq('id', row.client_id);
  if (error) console.error('[TAX] client sync', error.message);
}

async function getSupplier() {
  const { data, error } = await supabase.from('app_settings').select('value').eq('key', 'tax_supplier').maybeSingle();
  if (error) throw new Error(error.message);
  return (data && data.value) || {};
}

async function list(req, res) {
  let month = String(req.query.month || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) month = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 7);
  const [inv, orders, sup, months] = await Promise.all([
    supabase.from('tax_invoices').select('*').eq('inv_month', month).order('write_date').order('created_at'),
    supabase.from('oem_orders')
      .select('id, order_no, client_id, status, title, total_amount, vat_amount, shipping_fee, currency, order_dt, delivered_dt, settled_dt, created_at, oem_clients(id, name, biz_no, rep_name, address, email, email2, biz_type, biz_item), oem_order_items(product_name, spec, quantity, unit_price, total_price)')
      .eq('invoice_issued', false).not('status', 'in', `(${ORDER_SKIP.join(',')})`)
      .order('order_dt', { ascending: true }),
    getSupplier(),
    supabase.from('tax_invoices').select('inv_month, status'),
  ]);
  for (const r of [inv, orders, months]) if (r.error) throw new Error(r.error.message);
  // 미발행 주문이 어느 계산서(아직 발행 전)에 들어가 있는지 표시
  const { data: drafts, error: de } = await supabase.from('tax_invoices').select('id, inv_month, order_ids').eq('status', 'draft');
  if (de) throw new Error(de.message);
  const linked = {};
  for (const d of drafts || []) for (const oid of d.order_ids || []) linked[oid] = { id: d.id, month: d.inv_month };
  const pending = (orders.data || []).map(o => ({ ...o, client: o.oem_clients || null, items: o.oem_order_items || [], oem_clients: undefined, oem_order_items: undefined, draft: linked[o.id] || null }));
  const byMonth = {};
  for (const m of months.data || []) { const x = byMonth[m.inv_month] || (byMonth[m.inv_month] = { month: m.inv_month, draft: 0, issued: 0 }); x[m.status === 'issued' ? 'issued' : 'draft']++; }
  return res.status(200).json({
    month, supplier: sup, invoices: inv.data || [], pending,
    months: Object.values(byMonth).sort((a, b) => a.month < b.month ? 1 : -1),
  });
}

async function create(req, res) {
  const b = req.body || {};
  const row = parseBody(b);
  if (row.error) return res.status(400).json(row);
  const { data, error } = await supabase.from('tax_invoices').insert(row).select().single();
  if (error) return res.status(500).json({ error: error.message });
  await syncClient(row, b);
  return res.status(201).json(data);
}

async function edit(req, res) {
  const id = req.query.id;
  if (!id) return res.status(400).json({ error: 'id가 필요합니다.' });
  const b = req.body || {};
  const row = parseBody(b);
  if (row.error) return res.status(400).json(row);
  const { data: cur, error: ce } = await supabase.from('tax_invoices').select('id, status').eq('id', id).maybeSingle();
  if (ce) return res.status(500).json({ error: ce.message });
  if (!cur) return res.status(404).json({ error: '계산서를 찾을 수 없습니다.' });
  if (cur.status === 'issued') return res.status(409).json({ error: '발행완료된 계산서는 고칠 수 없습니다. 먼저 발행취소하세요.' });
  const { data, error } = await supabase.from('tax_invoices').update({ ...row, updated_at: new Date().toISOString() }).eq('id', id).select().single();
  if (error) return res.status(500).json({ error: error.message });
  await syncClient(row, b);
  return res.status(200).json(data);
}

async function remove(req, res) {
  const id = req.query.id;
  if (!id) return res.status(400).json({ error: 'id가 필요합니다.' });
  const { data: cur, error: ce } = await supabase.from('tax_invoices').select('id, status').eq('id', id).maybeSingle();
  if (ce) return res.status(500).json({ error: ce.message });
  if (!cur) return res.status(404).json({ error: '계산서를 찾을 수 없습니다.' });
  if (cur.status === 'issued') return res.status(409).json({ error: '발행완료된 계산서는 삭제할 수 없습니다. 먼저 발행취소하세요.' });
  const { error } = await supabase.from('tax_invoices').delete().eq('id', id);
  if (error) return res.status(500).json({ error: error.message });
  return res.status(200).json({ ok: true });
}

const idList = b => (Array.isArray(b.ids) ? b.ids : []).map(String).filter(s => /^[0-9a-f-]{36}$/i.test(s)).slice(0, 500);

async function markExported(req, res) {
  const ids = idList(req.body || {});
  if (!ids.length) return res.status(400).json({ error: 'ids가 필요합니다.' });
  const { error } = await supabase.from('tax_invoices').update({ exported_at: new Date().toISOString() }).in('id', ids);
  if (error) return res.status(500).json({ error: error.message });
  return res.status(200).json({ ok: true, count: ids.length });
}

async function markIssued(req, res) {
  const ids = idList(req.body || {});
  if (!ids.length) return res.status(400).json({ error: 'ids가 필요합니다.' });
  const { data: rows, error } = await supabase.from('tax_invoices').select('id, write_date, order_ids, status').in('id', ids);
  if (error) return res.status(500).json({ error: error.message });
  const now = new Date().toISOString();
  const todo = (rows || []).filter(r => r.status !== 'issued');
  const { error: ue } = await supabase.from('tax_invoices').update({ status: 'issued', issued_at: now }).in('id', todo.map(r => r.id));
  if (ue) return res.status(500).json({ error: ue.message });
  let orders = 0;
  for (const r of todo) {
    if (!(r.order_ids || []).length) continue;
    const { error: oe } = await supabase.from('oem_orders').update({ invoice_issued: true, invoice_dt: r.write_date }).in('id', r.order_ids);
    if (oe) return res.status(500).json({ error: oe.message });
    orders += r.order_ids.length;
  }
  return res.status(200).json({ ok: true, issued: todo.length, orders });
}

async function unissue(req, res) {
  const id = String((req.body || {}).id || req.query.id || '');
  if (!id) return res.status(400).json({ error: 'id가 필요합니다.' });
  const { data: r, error } = await supabase.from('tax_invoices').select('id, order_ids').eq('id', id).maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!r) return res.status(404).json({ error: '계산서를 찾을 수 없습니다.' });
  const { error: ue } = await supabase.from('tax_invoices').update({ status: 'draft', issued_at: null }).eq('id', id);
  if (ue) return res.status(500).json({ error: ue.message });
  if ((r.order_ids || []).length) {
    const { error: oe } = await supabase.from('oem_orders').update({ invoice_issued: false, invoice_dt: null }).in('id', r.order_ids);
    if (oe) return res.status(500).json({ error: oe.message });
  }
  return res.status(200).json({ ok: true });
}

async function saveSupplier(req, res, user) {
  if (user && user.role === 'manager') return res.status(403).json({ error: '공급자 정보는 대표 계정만 바꿀 수 있습니다.' });
  const b = req.body || {};
  const v = {};
  for (const [k, n] of Object.entries(SUPPLIER_KEYS)) v[k] = k === 'biz_no' || k === 'sub_no' ? digits(b[k]).slice(0, n) : str(b[k], n * 2);
  if (v.biz_no.length !== 10) return res.status(400).json({ error: '공급자 사업자번호 10자리를 입력하세요.' });
  if (!v.name || !v.rep) return res.status(400).json({ error: '상호와 대표자 성명을 입력하세요.' });
  if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) return res.status(400).json({ error: '이메일 형식이 올바르지 않습니다.' });
  const { error } = await supabase.from('app_settings').upsert({ key: 'tax_supplier', value: v, updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) return res.status(500).json({ error: error.message });
  return res.status(200).json(v);
}

async function handle(req, res, user) {
  const action = req.query.action || '';
  try {
    if (req.method === 'GET') return await list(req, res);
    if (req.method === 'POST' && action === 'exported') return await markExported(req, res);
    if (req.method === 'POST' && action === 'issued') return await markIssued(req, res);
    if (req.method === 'POST' && action === 'unissue') return await unissue(req, res);
    if (req.method === 'PUT' && action === 'supplier') return await saveSupplier(req, res, user);
    if (req.method === 'POST') return await create(req, res);
    if (req.method === 'PUT') return await edit(req, res);
    if (req.method === 'DELETE') return await remove(req, res);
    return res.status(405).json({ error: 'Method Not Allowed' });
  } catch (e) {
    console.error('[TAX]', req.method, action, e.message);
    return res.status(500).json({ error: e.message });
  }
}

module.exports = { handle, parseBody };
