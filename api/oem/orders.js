// api/oem/orders.js
// POST  /api/oem/orders        — OEM 주문 등록
// PATCH /api/oem/orders?id=... — 진행 단계 업데이트 (아래 updateStage 참고)
// PATCH /api/oem/orders?id=... { invoice_issued: true|false } — 세금계산서 발행 여부만 변경 (아래 updateInvoice)
// body: { client_id, expected_dt, memo, items: [{ product_name, quantity, unit_price }] (최대 10개) }
//   (예전 형식 { title, quantity, unit_price } 도 품목 1개로 받는다)
// ?type=tax 는 세금계산서 (utils/taxInvoices.js)
// 주문번호는 OEM-YYMM-NNN (KST 기준 월별 일련번호), 상태는 'received'(주문 접수)로 시작.
// total_amount = 공급가액(품목 수량×단가 합), vat_amount = 10%, title = 첫 품목명 (+ ' 외 N건')
const { supabase } = require('../../utils/supabase');
const { verifyRequest } = require('../../utils/auth');
const taxInvoices = require('../../utils/taxInvoices');   // ?type=tax → 세금계산서 (함수 개수 제한 때문에 여기서 같이 처리)

const MAX_INT = 2147483647;

function kstToday() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function toInt(v) {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? Math.round(n) : NaN;
}

async function nextOrderNo(prefix) {
  const { data, error } = await supabase
    .from('oem_orders')
    .select('order_no')
    .like('order_no', prefix + '%')
    .order('order_no', { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  const last = data && data[0] ? parseInt(data[0].order_no.slice(prefix.length), 10) || 0 : 0;
  return prefix + String(last + 1).padStart(3, '0');
}

module.exports = async (req, res) => {
  const user = verifyRequest(req);
  if (!user) return res.status(401).json({ error: '인증 필요' });
  if (req.query && req.query.type === 'tax') return taxInvoices.handle(req, res, user);
  if (req.method === 'POST') return createOrder(req, res);
  if (req.method === 'PATCH') return typeof (req.body || {}).invoice_issued === 'boolean' ? updateInvoice(req, res) : updateStage(req, res);
  if (req.method === 'DELETE') return deleteOrder(req, res);
  return res.status(405).json({ error: 'Method Not Allowed' });
};

// ── DELETE /api/oem/orders?id=... — 주문 삭제 ──
// 주문 자체와 품목(oem_order_items), 배송(oem_shipments)은 지우고,
// 연결된 견적서·제안서는 남겨 두되 oem_order_id만 null로 끊는다 (고아 참조 방지).
async function deleteOrder(req, res) {
  const id = req.query.id;
  if (!id) return res.status(400).json({ error: 'id가 필요합니다.' });
  try {
    const { data: o, error } = await supabase
      .from('oem_orders').select('id, order_no, status').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!o) return res.status(404).json({ error: '주문을 찾을 수 없습니다.' });

    const refs = [];
    const { data: qs } = await supabase.from('oem_quotations').select('quote_no').eq('oem_order_id', id);
    (qs || []).forEach(q => refs.push('견적서 ' + q.quote_no));
    const { data: ps } = await supabase.from('oem_proposals').select('proposal_no').eq('oem_order_id', id);
    (ps || []).forEach(p => refs.push('제안서 ' + p.proposal_no));

    await supabase.from('oem_quotations').update({ oem_order_id: null }).eq('oem_order_id', id);
    await supabase.from('oem_proposals').update({ oem_order_id: null }).eq('oem_order_id', id);
    await supabase.from('oem_order_items').delete().eq('oem_order_id', id);
    await supabase.from('oem_shipments').delete().eq('oem_order_id', id);
    const { error: oErr } = await supabase.from('oem_orders').delete().eq('id', id);
    if (oErr) throw new Error(oErr.message);

    const linkNote = refs.length ? `연결된 ${refs.join(', ')}는 남겨두고 연결만 해제했습니다.` : null;
    return res.status(200).json({ ok: true, order_no: o.order_no, status: o.status, linkNote });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}

// ── PATCH: 세금계산서 발행 여부 { invoice_issued, date? } — 발행완료면 발행일(기본 오늘 KST), 발행전이면 발행일 지움 ──
async function updateInvoice(req, res) {
  const id = req.query.id;
  const b = req.body || {};
  const date = b.date ? String(b.date).slice(0, 10) : kstToday();
  if (!id) return res.status(400).json({ error: 'id가 필요합니다.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: '발행일이 올바르지 않습니다.' });
  const upd = b.invoice_issued ? { invoice_issued: true, invoice_dt: date } : { invoice_issued: false, invoice_dt: null };
  const { data, error } = await supabase.from('oem_orders').update(upd).eq('id', id).select('id, invoice_issued, invoice_dt').maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: '주문을 찾을 수 없습니다.' });
  return res.status(200).json(data);
}

// ── PATCH /api/oem/orders?id=... — 진행 단계 업데이트 ──
// body: { status, date, eta, memo }
// 단계별 이력 테이블이 없어서, 기존 컬럼에 담을 수 있는 것만 저장한다:
//   eta → oem_orders.expected_dt, memo → oem_shipments.memo,
//   중국 물류 이후 첫 진입 날짜 → oem_shipments.shipped_dt,
//   납품완료 → delivered_dt, 정산완료 → settled_dt
// 주문관리 상태: 제안단계(proposed, 제안서 저장 시 자동 생성) → 견적서발행(quoted, 견적서 저장 시 자동 생성) → 주문접수(received) → 샘플진행중(sample)
//               → 메인진행중(production) → 출고중(factory~cleared, 해운 5단계) → 납품완료(delivered/settled)
const STAGE_ORDER = ['proposed', 'quoted', 'received', 'sample', 'production', 'factory', 'china', 'sea', 'customs', 'cleared', 'delivered', 'settled'];
const VALID_STATUS = [...STAGE_ORDER, 'cancelled'];
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s);

async function updateStage(req, res) {
  const id = req.query.id;
  const b = req.body || {};
  const status = String(b.status || '');
  const date = b.date ? String(b.date).slice(0, 10) : kstToday();
  const eta = b.eta ? String(b.eta).slice(0, 10) : null;
  const memo = b.memo === undefined ? undefined : (String(b.memo || '').trim() || null);

  if (!id) return res.status(400).json({ error: 'id가 필요합니다.' });
  if (!VALID_STATUS.includes(status)) return res.status(400).json({ error: '단계가 올바르지 않습니다.' });
  if (!isDate(date)) return res.status(400).json({ error: '날짜가 올바르지 않습니다.' });
  if (eta && !isDate(eta)) return res.status(400).json({ error: '예상 도착일이 올바르지 않습니다.' });
  if (memo && memo.length > 500) return res.status(400).json({ error: '메모는 500자 이하로 입력하세요.' });

  const { data: order, error } = await supabase
    .from('oem_orders').select('id, status, delivered_dt').eq('id', id).maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!order) return res.status(404).json({ error: '주문을 찾을 수 없습니다.' });

  const idx = STAGE_ORDER.indexOf(status);
  const upd = { status };
  if (eta) upd.expected_dt = eta;
  if (status === 'delivered') upd.delivered_dt = date;
  if (status === 'settled') { upd.settled_dt = date; if (!order.delivered_dt) upd.delivered_dt = date; }
  // 이전 단계로 되돌리면 완료 날짜를 지운다
  if (idx >= 0 && idx < STAGE_ORDER.indexOf('delivered')) { upd.delivered_dt = null; upd.settled_dt = null; }
  if (status === 'delivered') upd.settled_dt = null;
  // 견적서발행 → 실제 진행으로 바뀌는 순간: 주문일을 그날로, 연결된 견적서는 '확정'
  // (제안단계에서 바로 넘어온 경우도 같은 처리)
  const becameOrder = ['quoted', 'proposed'].includes(order.status) && !['quoted', 'proposed', 'cancelled'].includes(status);
  if (becameOrder) upd.order_dt = date;

  const { data: updated, error: upErr } = await supabase
    .from('oem_orders').update(upd).eq('id', id).select().single();
  if (upErr) return res.status(500).json({ error: upErr.message });

  if (becameOrder) {
    const { error: qErr } = await supabase.from('oem_quotations')
      .update({ status: 'confirmed', confirmed_at: new Date().toISOString() })
      .eq('oem_order_id', id);
    if (qErr) console.error('[OEM] 견적서 확정 반영 실패:', qErr.message);
  }

  // 배송 정보(oem_shipments)는 주문당 한 줄로 유지
  const { data: ships, error: shErr } = await supabase
    .from('oem_shipments').select('id, shipped_dt').eq('oem_order_id', id).limit(1);
  if (shErr) return res.status(500).json({ error: shErr.message });
  const ship = ships && ships[0];
  const shipUpd = {};
  if (memo !== undefined) shipUpd.memo = memo;
  if (idx >= STAGE_ORDER.indexOf('china') && !(ship && ship.shipped_dt)) shipUpd.shipped_dt = date;
  if (status === 'delivered' || status === 'settled') shipUpd.delivered_dt = upd.delivered_dt || order.delivered_dt;
  else if (upd.delivered_dt === null && ship && ship.delivered_dt) shipUpd.delivered_dt = null;

  if (Object.keys(shipUpd).length) {
    const { error: e2 } = ship
      ? await supabase.from('oem_shipments').update(shipUpd).eq('id', ship.id)
      : await supabase.from('oem_shipments').insert({ oem_order_id: id, ...shipUpd });
    if (e2) return res.status(500).json({ error: e2.message });
  }

  return res.status(200).json(updated);
}

// ── POST: 주문 등록 ──
async function createOrder(req, res) {
  const b = req.body || {};
  const expected_dt = b.expected_dt ? String(b.expected_dt).slice(0, 10) : null;
  const rawItems = Array.isArray(b.items) ? b.items : [{ product_name: b.title, quantity: b.quantity, unit_price: b.unit_price }];

  if (!b.client_id) return res.status(400).json({ error: '거래처를 선택하세요.' });
  if (!rawItems.length) return res.status(400).json({ error: '품목을 1개 이상 입력하세요.' });
  if (rawItems.length > 10) return res.status(400).json({ error: '품목은 최대 10개까지 입력할 수 있습니다.' });
  const items = [];
  for (const it of rawItems) {
    const product_name = String(it?.product_name || '').trim();
    const quantity = toInt(it?.quantity);
    const unit_price = toInt(it?.unit_price);
    if (!product_name) return res.status(400).json({ error: '품목명이 비어 있는 줄이 있습니다.' });
    if (product_name.length > 200) return res.status(400).json({ error: '품목명은 200자 이하로 입력하세요.' });
    if (!(quantity > 0)) return res.status(400).json({ error: `"${product_name}" 수량을 1 이상 입력하세요.` });
    if (!(unit_price >= 0)) return res.status(400).json({ error: `"${product_name}" 단가가 올바르지 않습니다.` });
    if (quantity * unit_price > MAX_INT) return res.status(400).json({ error: `"${product_name}" 금액이 너무 큽니다.` });
    items.push({ product_name, quantity, unit_price, total_price: quantity * unit_price });
  }
  if (expected_dt && !/^\d{4}-\d{2}-\d{2}$/.test(expected_dt)) return res.status(400).json({ error: '납품예정일이 올바르지 않습니다.' });

  const total_amount = items.reduce((s, it) => s + it.total_price, 0);
  if (total_amount > MAX_INT) return res.status(400).json({ error: '주문 금액이 너무 큽니다.' });
  const first = items[0].product_name;
  const title = (items.length > 1 ? `${first.slice(0, 180)} 외 ${items.length - 1}건` : first);

  const { data: client, error: clErr } = await supabase
    .from('oem_clients').select('id').eq('id', b.client_id).maybeSingle();
  if (clErr) return res.status(500).json({ error: clErr.message });
  if (!client) return res.status(400).json({ error: '거래처를 찾을 수 없습니다.' });

  const today = kstToday();
  const prefix = `OEM-${today.slice(2, 4)}${today.slice(5, 7)}-`;
  const row = {
    client_id:    b.client_id,
    status:       'received',
    title,
    total_amount,
    vat_amount:   Math.round(total_amount * 0.1),
    order_dt:     today,
    expected_dt,
    memo:         String(b.memo || '').trim() || null
  };

  // 동시에 등록하면 같은 번호가 나올 수 있어 UNIQUE 충돌(23505) 시 번호를 다시 뽑는다
  let order = null;
  for (let attempt = 0; attempt < 3 && !order; attempt++) {
    let order_no;
    try {
      order_no = await nextOrderNo(prefix);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
    const { data, error } = await supabase.from('oem_orders').insert({ ...row, order_no }).select().single();
    if (!error) order = data;
    else if (error.code !== '23505') return res.status(500).json({ error: error.message });
  }
  if (!order) return res.status(409).json({ error: '주문번호 생성에 실패했습니다. 다시 시도하세요.' });

  const { error: itemErr } = await supabase.from('oem_order_items')
    .insert(items.map(it => ({ oem_order_id: order.id, ...it })));
  if (itemErr) {
    // 품목 저장 실패 시 주문도 되돌려 반쪽 데이터가 남지 않게 한다
    await supabase.from('oem_orders').delete().eq('id', order.id);
    return res.status(500).json({ error: itemErr.message });
  }

  return res.status(201).json(order);
}
