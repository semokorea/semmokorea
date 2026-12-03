// api/data/index.js
// GET  /api/data?type=shop|stock|sales|oem|qna|rocket|dashboard|ads|ads_monthly|card_sales — 어드민 화면용 조회 API
// POST /api/data (action=collect_qna|answer_qna|rocket_po_save|ads_sync|card_sales_save|card_sales_delete) — Q&A 수집/답변, 로켓 발주서 저장, 네이버 광고 수집 (Vercel 함수 개수 제한 때문에 여기에 묶음)
const { supabase } = require('../../utils/supabase');
const { verifyRequest } = require('../../utils/auth');

// 주문 상태 그룹
const PENDING = ['new', 'confirmed', 'preparing', 'ready'];

// KST 기준 날짜 문자열 (YYYY-MM-DD). DB의 order_dt는 timezone 없는 TIMESTAMP라 KST 날짜로 비교한다.
function kstDate(offsetDays = 0) {
  const d = new Date(Date.now() + 9 * 3600 * 1000 + offsetDays * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

const won = n => Math.round(Number(n) || 0).toLocaleString('ko-KR');

function check(error) {
  if (error) throw new Error(error.message);
}

// Supabase(PostgREST)는 한 번에 최대 1,000행만 돌려준다 → 1,000행씩 끝까지 읽는다.
// build는 매번 새 쿼리를 만드는 함수여야 하고, 순서가 고정되도록 .order()를 붙여서 넘길 것
async function fetchAll(build, pageSize = 1000) {
  const out = [];
  for (let from = 0; from < 500000; from += pageSize) {
    const { data, error } = await build().range(from, from + pageSize - 1);
    if (error) return { data: null, error };
    out.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return { data: out, error: null };
}

// ── 쇼핑몰: 오늘 현황 + 기간 내 주문(스토어별 집계용) + 발송 대기 ──
// days: 주문일 기준 최근 며칠 (1=오늘, 기본 7, 최대 90)
async function getShop({ days } = {}) {
  const today = kstDate();
  const nDays = Math.max(1, Math.min(90, parseInt(days, 10) || 7));
  const since = kstDate(-(nDays - 1));

  const monthStart = today.slice(0, 8) + '01';
  const [recent, pending, todayOrders, shippedToday, shipping, delivered, monthOrders] = await Promise.all([
    supabase
      .from('orders')
      .select(`
        id, channel_order_no, channel_item_no, status, buyer_name, receiver_name,
        address_full, delivery_message, total_amount, shipping_fee, order_dt,
        channels ( code, name ),
        order_items ( product_name, option_info, quantity ),
        shipments ( tracking_no, carrier, status )
      `)
      .gte('order_dt', since)
      .order('order_dt', { ascending: false, nullsFirst: false })
      .limit(5000),
    supabase
      .from('orders')
      .select(`
        id, channel_order_no, status, receiver_name, delivery_message,
        channels ( code, name ),
        order_items ( product_name, option_info, quantity )
      `)
      .in('status', PENDING)
      .order('order_dt', { ascending: true })
      .limit(200),
    supabase
      .from('orders')
      .select('total_amount, status')
      .gte('order_dt', today)
      .lt('order_dt', kstDate(1)),
    supabase
      .from('shipments')
      .select('id', { count: 'exact', head: true })
      .gte('shipped_dt', today),
    // 배송중: 현재 발송돼서 아직 도착 안 한 주문 (status='shipped')
    supabase
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'shipped'),
    // 배송완료: 도착했지만 아직 구매확정 전인 주문 전체 (네이버 판매자센터와 같은 기준)
    supabase
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'delivered'),
    // 이번 달 주문 (주문일 기준, 취소·반품 제외는 아래에서)
    supabase
      .from('orders')
      .select('total_amount, status')
      .gte('order_dt', monthStart)
      .lt('order_dt', kstDate(1))
      .limit(20000)
  ]);
  [recent, pending, todayOrders, shippedToday, shipping, delivered, monthOrders].forEach(r => check(r.error));

  const todayRows = todayOrders.data || [];
  const live = todayRows.filter(o => o.status !== 'cancelled');
  const monthLive = (monthOrders.data || []).filter(o => o.status !== 'cancelled' && o.status !== 'returned');
  return {
    metrics: {
      today_orders:    live.length,
      new_orders:      (pending.data || []).filter(o => o.status === 'new').length,   // 신규주문(발주확인 전)
      pending:         (pending.data || []).filter(o => o.status !== 'new').length,   // 배송준비중(발주확인 후)
      month_orders:    monthLive.length,
      month_amount:    monthLive.reduce((s, o) => s + (o.total_amount || 0), 0),
      shipped_today:   shippedToday.count || 0,
      today_sales:     live.reduce((s, o) => s + (o.total_amount || 0), 0),
      shipping:        shipping.count || 0,          // 전체 배송중(아직 도착 전)
      delivered:       delivered.count || 0          // 배송완료(구매확정 전)
    },
    period:  { days: nDays, from: since, to: today },
    orders:  recent.data || [],
    pending: pending.data || []
  };
}

// ── 재고 ──
async function getStock() {
  const { data, error } = await supabase
    .from('product_options')
    .select('id, option_code, option_info, stock_qty, alert_qty, products ( name, seller_code, is_active )')
    .order('stock_qty', { ascending: true });
  check(error);

  const rows = (data || []).filter(r => r.products?.is_active !== false);
  const { data: outLogs, error: logErr } = await supabase
    .from('stock_logs')
    .select('change_qty')
    .eq('reason', 'out')   // 실사 조정(adjust)은 출고로 세지 않음
    .lt('change_qty', 0)
    .gte('created_at', kstDate());
  check(logErr);

  return {
    metrics: {
      sku:     rows.length,
      danger:  rows.filter(r => r.stock_qty < r.alert_qty).length,
      warning: rows.filter(r => r.stock_qty >= r.alert_qty && r.stock_qty < r.alert_qty * 2).length,
      out_today: (outLogs || []).reduce((s, l) => s - l.change_qty, 0)
    },
    items: rows
  };
}

// ── 매출 ──
async function getSales() {
  const today = kstDate();
  const monthStart = today.slice(0, 8) + '01';
  const [y, m] = monthStart.split('-').map(Number);
  const prevMonthStart = (m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`) + '-01';
  const weekStart = kstDate(-6);
  const fromDate = prevMonthStart < weekStart ? prevMonthStart : weekStart;

  const { data, error } = await supabase
    .from('orders')
    .select('total_amount, status, order_dt, channels ( code, name )')
    .gte('order_dt', fromDate)
    .limit(10000);
  check(error);

  const rows = data || [];
  const sold = o => o.status !== 'cancelled' && o.status !== 'returned';
  const inRange = (o, a, b) => o.order_dt && o.order_dt.slice(0, 10) >= a && (!b || o.order_dt.slice(0, 10) < b);

  const thisMonth = rows.filter(o => inRange(o, monthStart));
  const prevMonth = rows.filter(o => inRange(o, prevMonthStart, monthStart));
  const thisSold = thisMonth.filter(sold);
  const sum = list => list.reduce((s, o) => s + (o.total_amount || 0), 0);

  // 지난달 같은 기간 대비 증감
  const day = Number(today.slice(8, 10));
  const prevSameRange = prevMonth.filter(sold).filter(o => Number(o.order_dt.slice(8, 10)) <= day);

  const channels = {};
  for (const o of thisSold) {
    const code = o.channels?.code || 'etc';
    channels[code] = channels[code] || { code, name: o.channels?.name || code, amount: 0, count: 0 };
    channels[code].amount += o.total_amount || 0;
    channels[code].count++;
  }

  const daily = [];
  for (let i = 6; i >= 0; i--) {
    const d = kstDate(-i);
    daily.push({ date: d, amount: sum(rows.filter(o => sold(o) && o.order_dt && o.order_dt.slice(0, 10) === d)) });
  }

  return {
    month_sales:      sum(thisSold),
    prev_same_period: sum(prevSameRange),
    month_orders:     thisSold.length,
    return_rate:      thisMonth.length ? thisMonth.filter(o => o.status === 'returned').length / thisMonth.length : 0,
    channels:         Object.values(channels).sort((a, b) => b.amount - a.amount),
    daily
  };
}

// ── OEM: 주문 + 견적서 + 거래처 ──
async function getOem() {
  const today     = kstDate();
  const monthStart = today.slice(0, 8) + '01';
  const yearStart  = today.slice(0, 4) + '-01-01';
  const [orders, quotes, clients, proposals] = await Promise.all([
    supabase
      .from('oem_orders')
      .select(`
        id, order_no, status, title, total_amount, vat_amount, shipping_fee,
        order_dt, expected_dt, delivered_dt, settled_dt, memo, client_id, invoice_issued, invoice_dt, currency,
        oem_clients ( name ),
        oem_order_items ( product_name, spec, quantity, unit_price, total_price ),
        oem_shipments ( carrier, tracking_no, shipped_dt, delivered_dt, memo )
      `)
      .order('created_at', { ascending: false })
      .limit(200),
    supabase
      .from('oem_quotations')
      .select(`
        id, quote_no, status, currency, valid_until, total_amount, vat_amount, shipping_fee,
        notes, created_at, client_id, oem_order_id,
        statement_no, statement_issued_at,
        oem_clients ( name, address ),
        oem_quotation_items ( product_name, spec, quantity, unit_price, total_price, sort_order )
      `)
      .order('created_at', { ascending: false })
      .limit(100),
    supabase
      .from('oem_clients')
      .select('id, name, biz_no, rep_name, phone, email, email2, biz_type, biz_item, address, memo, monthly_goal')
      .eq('is_active', true)
      .order('name'),
    supabase
      .from('oem_proposals')
      .select(`
        id, proposal_no, status, currency, title, valid_until, notes, total_amount, vat_amount, created_at, sent_at, adopted_at,
        client_id, oem_order_id, quotation_id,
        oem_clients ( name, address, biz_no, rep_name, phone, email ),
        oem_proposal_items ( product_name, quantity, unit_price, total_price, features, photos, sort_order )
      `)
      .order('created_at', { ascending: false })
      .limit(100)
  ]);
  [orders, quotes, clients].forEach(r => check(r.error));
  if (proposals.error) console.error('[OEM] 제안서 조회 실패', proposals.error.message);   // 제안서 표가 없어도 나머지 화면은 뜨게

  const orderRows = orders.data || [];
  // 견적서발행(quoted)은 아직 확정 주문이 아니므로 수주·진행 집계에서 뺀다
  const NOT_ACTIVE = ['proposed', 'quoted', 'delivered', 'settled', 'cancelled'];
  const monthAmount = {};
  const yearAmount  = {};
  for (const o of orderRows) {
    if (['proposed', 'quoted', 'cancelled'].includes(o.status)) continue;
    if ((o.currency || 'KRW') !== 'KRW') continue;   // 매출 합계는 원화만 (USD·CNY는 환율 변환 없이 따로)
    if (!o.order_dt) continue;
    const amt = Number(o.total_amount || 0) + Number(o.vat_amount || 0);   // 매출은 부가세 포함 (대시보드와 같은 기준, 배송비 제외)
    if (o.order_dt >= yearStart) {
      yearAmount[o.client_id] = (yearAmount[o.client_id] || 0) + amt;
    }
    if (o.order_dt >= monthStart) {
      monthAmount[o.client_id] = (monthAmount[o.client_id] || 0) + amt;
    }
  }

  return {
    orders:  orderRows,
    quotes:  quotes.data || [],
    proposals: proposals.data || [],
    clients: (clients.data || []).map(c => ({ ...c, month_amount: monthAmount[c.id] || 0, year_amount: yearAmount[c.id] || 0 })),
    metrics: {
      year:         Number(yearStart.slice(0, 4)),
      year_amount:  Object.values(yearAmount).reduce((s, v) => s + v, 0),
      month_amount: Object.values(monthAmount).reduce((s, v) => s + v, 0),
      in_progress:  orderRows.filter(o => !NOT_ACTIVE.includes(o.status)).length,
      quoted:       orderRows.filter(o => o.status === 'quoted').length,
      proposed:     orderRows.filter(o => o.status === 'proposed').length,
      due_this_month: orderRows.filter(o => o.expected_dt && o.expected_dt.slice(0, 7) === monthStart.slice(0, 7)
                                        && !NOT_ACTIVE.includes(o.status)).length,
      unsettled:    orderRows.filter(o => o.status === 'delivered').length,
      // 계산서 발행전: 견적 단계(quoted)·취소는 아직/더는 계산서 대상이 아니라 뺀다
      invoice_pending: orderRows.filter(o => !o.invoice_issued && !['proposed', 'quoted', 'cancelled'].includes(o.status)).length
    }
  };
}

// ── 상품 Q&A (네이버 커머스 API) ──
// days: 최근 며칠간 (기본 14, 최대 90) · onlyUnanswered: 미답변만
async function getQna({ days, onlyUnanswered } = {}) {
  const nDays = Math.max(1, Math.min(90, parseInt(days, 10) || 14));
  const since = kstDate(-(nDays - 1)) + 'T00:00:00';

  let q = supabase
    .from('product_qnas')
    .select(`
      id, channel_question_id, product_no, product_name, product_order_id,
      question_type, question_title, question_content,
      questioner_nickname, is_secret, asked_at,
      answer_content, answered_at, answered_by, answer_source,
      channels ( code, name )
    `)
    .gte('asked_at', since)
    .order('asked_at', { ascending: false, nullsFirst: false })
    .limit(500);
  if (onlyUnanswered === '1' || onlyUnanswered === 'true') q = q.is('answered_at', null);
  const { data, error } = await q;
  check(error);

  const rows = data || [];
  const unansweredAll = await supabase
    .from('product_qnas')
    .select('id', { count: 'exact', head: true })
    .is('answered_at', null);
  check(unansweredAll.error);

  return {
    metrics: {
      total:        rows.length,
      unanswered:   rows.filter(r => !r.answered_at).length,
      unanswered_total: unansweredAll.count || 0
    },
    period: { days: nDays, from: since.slice(0, 10) },
    qnas:   rows
  };
}

// ── 쿠팡 로켓(서플라이어허브) 발주 ──
async function getRocket() {
  const monthStart = kstDate().slice(0, 8) + '01';
  const yearStart  = kstDate().slice(0, 5) + '01-01';
  const { data, error } = await supabase
    .from('rocket_pos')
    .select(`id, po_no, po_type, manager, center, expected_dt, unloaded_dt, sku_count, order_qty, deliverable_qty,
             received_qty, order_amount, received_amount, status, file_name, updated_at,
             rocket_po_items ( line_no, sku_id, product_name, barcode, order_qty, received_qty, unit_price, order_amount, received_amount )`)
    .order('expected_dt', { ascending: false, nullsFirst: false })
    .limit(500);
  check(error);
  const pos = data || [];
  const day = r => String(r.expected_dt || '').slice(0, 10);
  const inMonth = pos.filter(p => day(p) >= monthStart);
  const inYear  = pos.filter(p => day(p) >= yearStart);
  const sum = (list, k) => list.reduce((s, p) => s + Number(p[k] || 0), 0);
  return {
    metrics: {
      month_count:    inMonth.length,
      month_amount:   sum(inMonth, 'order_amount'),
      month_received: sum(inMonth, 'received_amount'),
      pending:        pos.filter(p => p.status !== 'received').length,
      year_amount:    sum(inYear, 'received_amount') || sum(inYear, 'order_amount')
    },
    pos
  };
}

// 발주서 저장: 브라우저가 엑셀을 읽어 보낸 발주서(들)를 발주번호 기준으로 덮어쓴다
async function saveRocketPos(list, user) {
  if (!Array.isArray(list) || !list.length) throw new Error('저장할 발주서가 없습니다.');
  const toInt = v => Math.round(Number(String(v ?? '').replace(/[^0-9.-]/g, '')) || 0);
  const saved = [];
  for (const p of list.slice(0, 50)) {
    const poNo = String(p.po_no || '').trim();
    if (!/^\d+$/.test(poNo)) throw new Error(`발주번호를 읽지 못했습니다 (${p.file_name || '파일'})`);
    const items = (p.items || []).map((it, i) => ({
      line_no:         toInt(it.line_no) || i + 1,
      sku_id:          String(it.sku_id || '').trim() || null,
      product_name:    String(it.product_name || '').trim() || null,
      barcode:         String(it.barcode || '').trim() || null,
      buy_type:        it.buy_type || null,
      tax_type:        it.tax_type || null,
      order_qty:       toInt(it.order_qty),
      deliverable_qty: toInt(it.deliverable_qty),
      received_qty:    toInt(it.received_qty),
      unit_price:      toInt(it.unit_price),
      supply_price:    toInt(it.supply_price),
      order_amount:    toInt(it.order_amount),
      received_amount: toInt(it.received_amount)
    }));
    const tot = k => items.reduce((s, it) => s + it[k], 0);
    const orderQty = tot('order_qty'), receivedQty = tot('received_qty');
    const status = receivedQty <= 0 ? 'pending' : receivedQty < orderQty ? 'partial' : 'received';
    const row = {
      po_no:           poNo,
      po_type:         p.po_type || null,
      manager:         p.manager || null,
      center:          p.center || null,
      center_address:  p.center_address || null,
      expected_dt:     p.expected_dt || null,
      unloaded_dt:     p.unloaded_dt || null,
      sku_count:       items.length,
      order_qty:       orderQty,
      deliverable_qty: tot('deliverable_qty'),
      received_qty:    receivedQty,
      order_amount:    tot('order_amount'),
      received_amount: tot('received_amount'),
      status,
      file_name:       p.file_name || null,
      uploaded_by:     user?.username || 'admin',
      updated_at:      new Date().toISOString()
    };
    const { data: po, error } = await supabase.from('rocket_pos').upsert(row, { onConflict: 'po_no' }).select('id').single();
    check(error);
    const del = await supabase.from('rocket_po_items').delete().eq('po_id', po.id);
    check(del.error);
    if (items.length) {
      const ins = await supabase.from('rocket_po_items').insert(items.map(it => ({ po_id: po.id, ...it })));
      check(ins.error);
    }
    saved.push({ po_no: poNo, status, sku_count: items.length, order_amount: row.order_amount });
  }
  return { ok: true, saved };
}

// ── 메인 대시보드: 매출원별(네이버·쿠팡·쿠팡 로켓·OEM) 연도/월 매출 + 처리할 일 ──
// 금액 기준은 모두 "VAT 포함 실제 거래 금액"으로 맞춘다
//  - 쇼핑몰: orders.total_amount (결제금액), 취소·반품 제외, 주문일 기준
//  - 쿠팡 로켓: rocket_pos.received_amount (입고금액, 없으면 발주금액), 입고예정일 기준
//  - OEM: oem_orders.total_amount + vat_amount, 견적서발행·취소 제외, 주문일 기준
const DASH_SOURCES = ['naver', 'coupang', 'rocket', 'oem', 'card'];   // card = 카드 단말기 매출(엑셀 업로드)
const DASH_FROM_YEAR = 2026;   // 대시보드는 2026년부터 (그 전 데이터는 DB에 있어도 표시 안 함)
async function getDashboard({ year } = {}) {
  const thisYear = Number(kstDate().slice(0, 4));
  const selYear = Number(year) || thisYear;
  const [shop, oem, rocket, qna, card] = await Promise.all([
    fetchAll(() => supabase.from('orders').select('order_dt, total_amount, status, channels ( code )').order('id')),
    // 대시보드 금액은 원화 기준 → USD·CNY 주문은 합계에서 뺀다 (환율 변환 없음)
    fetchAll(() => supabase.from('oem_orders').select('order_dt, total_amount, vat_amount, status, currency').eq('currency', 'KRW').order('id')),
    fetchAll(() => supabase.from('rocket_pos').select('expected_dt, order_amount, received_amount, status').order('id')),
    supabase.from('product_qnas').select('id', { count: 'exact', head: true }).is('answer_content', null),
    fetchAll(() => supabase.from('card_sales').select('sale_date, amount').order('id'))
  ]);
  [shop, oem, rocket].forEach(r => check(r.error));
  if (card.error) console.error('[DASH] 카드 매출 조회 실패', card.error.message);   // 표가 없어도 나머지는 표시

  const months = {};                                        // 'YYYY-MM' → { naver, coupang, rocket, oem }
  const add = (dt, src, amt) => {
    const ym = String(dt || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym) || !amt || Number(ym.slice(0, 4)) < DASH_FROM_YEAR) return;
    (months[ym] ||= { naver: 0, coupang: 0, rocket: 0, oem: 0, card: 0 })[src] += amt;
  };
  const sold = o => !['cancelled', 'returned'].includes(o.status);
  for (const o of shop.data || []) {
    const code = o.channels?.code;
    if (!sold(o) || !DASH_SOURCES.includes(code)) continue;
    add(o.order_dt, code, Number(o.total_amount || 0));
  }
  for (const r of rocket.data || []) add(r.expected_dt, 'rocket', Number(r.received_amount || 0) || Number(r.order_amount || 0));
  for (const c of card.data || []) add(c.sale_date, 'card', Number(c.amount || 0));   // 취소는 음수라 그대로 더하면 순매출
  for (const o of oem.data || []) {
    if (['proposed', 'quoted', 'cancelled'].includes(o.status)) continue;
    add(o.order_dt, 'oem', Number(o.total_amount || 0) + Number(o.vat_amount || 0));
  }

  // 연도별 합계 (올해는 데이터가 없어도 항상 포함)
  const years = {};
  for (const [ym, v] of Object.entries(months)) {
    const y = ym.slice(0, 4);
    const t = (years[y] ||= { naver: 0, coupang: 0, rocket: 0, oem: 0, card: 0 });
    DASH_SOURCES.forEach(s => { t[s] += v[s]; });
  }
  // 2026년부터 내년까지는 데이터가 없어도 탭(연도)을 보여준다
  for (let y = DASH_FROM_YEAR; y <= thisYear + 1; y++) years[y] ||= { naver: 0, coupang: 0, rocket: 0, oem: 0, card: 0 };

  // 올해 같은 기간(1월 1일~오늘의 월·일) 대비 작년
  const md = kstDate().slice(5);
  const ytdPrev = { naver: 0, coupang: 0, rocket: 0, oem: 0, card: 0 };
  const prevY = thisYear - 1 >= DASH_FROM_YEAR ? String(thisYear - 1) : 'none';   // 2026년 이전은 비교하지 않음
  for (const o of shop.data || []) if (sold(o) && String(o.order_dt || '').startsWith(prevY) && String(o.order_dt).slice(5, 10) <= md && DASH_SOURCES.includes(o.channels?.code)) ytdPrev[o.channels.code] += Number(o.total_amount || 0);
  for (const r of rocket.data || []) if (String(r.expected_dt || '').startsWith(prevY) && String(r.expected_dt).slice(5, 10) <= md) ytdPrev.rocket += Number(r.received_amount || 0) || Number(r.order_amount || 0);
  for (const o of oem.data || []) if (!['proposed', 'quoted', 'cancelled'].includes(o.status) && String(o.order_dt || '').startsWith(prevY) && String(o.order_dt).slice(5, 10) <= md) ytdPrev.oem += Number(o.total_amount || 0) + Number(o.vat_amount || 0);
  for (const c of card.data || []) if (String(c.sale_date || '').startsWith(prevY) && String(c.sale_date).slice(5, 10) <= md) ytdPrev.card += Number(c.amount || 0);

  const shopRows = shop.data || [], oemRows = oem.data || [];
  const unsettled = oemRows.filter(o => o.status === 'delivered');
  return {
    this_year: thisYear,
    year: selYear,
    years: Object.keys(years).sort().map(y => ({ year: Number(y), ...years[y] })),
    months: Object.keys(months).filter(ym => ym.startsWith(String(selYear))).sort().map(ym => ({ month: ym, ...months[ym] })),
    ytd_prev: ytdPrev,
    todo: {
      new_orders:    shopRows.filter(o => o.status === 'new').length,
      to_ship:       shopRows.filter(o => ['confirmed', 'preparing', 'ready'].includes(o.status)).length,
      shipping:      shopRows.filter(o => o.status === 'shipped').length,
      qna:           qna.error ? null : (qna.count || 0),
      oem_quoted:    oemRows.filter(o => o.status === 'quoted').length,
      oem_progress:  oemRows.filter(o => !['proposed', 'quoted', 'delivered', 'settled', 'cancelled'].includes(o.status)).length,
      oem_unsettled: unsettled.length,
      oem_unsettled_amount: unsettled.reduce((s, o) => s + Number(o.total_amount || 0) + Number(o.vat_amount || 0), 0),
      rocket_pending: (rocket.data || []).filter(r => r.status !== 'received').length
    },
  };
}

// ── 네이버 광고(파워링크·쇼핑검색): 기간 성과 + 진단 ──
// days: 최근 며칠 (7/30/90, 기본 30). 광고비(cost)는 네이버 광고 기준 금액
const AD_TYPE = { WEB_SITE: '파워링크', SHOPPING: '쇼핑검색' };

// ── 입찰가 변경 효과: 적용일 기준 "전 14일" vs "후 14일" (적용 당일은 빼고, 하루 평균으로 비교) ──
// 판정: 후 7일 미만이면 '지켜보는 중', 순위가 1~2위로 가거나 0.2 이상 오르고 전환당 비용이 20% 넘게 나빠지지 않으면 '좋아짐',
//       전환당 비용이 30% 넘게 나빠지거나(또는 전환이 끊김) 순위도 안 오르면 '나빠짐', 나머지는 '비슷'
const EFFECT_DAYS = 14;
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const kstDay = ts => new Date(Date.parse(ts) + 9 * 3600e3).toISOString().slice(0, 10);
async function bidEffects(changes) {
  const done = (changes || []).filter(c => c.applied_at && ['applied', 'reverted'].includes(c.status));
  if (!done.length) return {};
  const today = kstDate();
  const minDay = addDays(done.map(c => kstDay(c.applied_at)).sort()[0], -EFFECT_DAYS);
  const rows = await fetchAll(() => supabase.from('ad_stats_daily').select('stat_date, entity_id, imp_cnt, clk_cnt, cost, conv_cnt, avg_rnk')
    .eq('entity_type', 'ad').in('entity_id', [...new Set(done.map(c => c.ad_id))]).gte('stat_date', minDay).order('stat_date').order('entity_id'));
  check(rows.error);
  const sum = (list, days) => {
    const t = list.reduce((a, s) => { a.imp += +s.imp_cnt; a.clk += +s.clk_cnt; a.cost += +s.cost; a.conv += +s.conv_cnt;
      if (s.avg_rnk != null) { a.rw += +s.avg_rnk * +s.imp_cnt; a.ri += +s.imp_cnt; } return a; }, { imp: 0, clk: 0, cost: 0, conv: 0, rw: 0, ri: 0 });
    return { days, imp: t.imp, clk: t.clk, cost: t.cost, conv: t.conv,
      rank: t.ri ? +(t.rw / t.ri).toFixed(1) : null, cpc: t.clk ? Math.round(t.cost / t.clk) : null,
      cpa: t.conv ? Math.round(t.cost / t.conv) : null, cost_day: days ? Math.round(t.cost / days) : 0, clk_day: days ? +(t.clk / days).toFixed(1) : 0 };
  };
  const out = {};
  for (const c of done) {
    const d0 = kstDay(c.applied_at);
    const bFrom = addDays(d0, -EFFECT_DAYS), bTo = addDays(d0, -1);
    const aFrom = addDays(d0, 1);
    let aTo = addDays(d0, EFFECT_DAYS);
    const yday = addDays(today, -1);
    if (aTo > yday) aTo = yday;                                            // 오늘은 아직 덜 쌓였으니 어제까지
    if (c.reverted_at && addDays(kstDay(c.reverted_at), -1) < aTo) aTo = addDays(kstDay(c.reverted_at), -1);
    const mine = (rows.data || []).filter(s => s.entity_id === c.ad_id);
    const aDays = aTo >= aFrom ? Math.round((Date.parse(aTo) - Date.parse(aFrom)) / 86400e3) + 1 : 0;
    const before = sum(mine.filter(s => s.stat_date >= bFrom && s.stat_date <= bTo), EFFECT_DAYS);
    const after  = sum(mine.filter(s => s.stat_date >= aFrom && s.stat_date <= aTo), aDays);
    let verdict = 'watching', note = `${aDays}일째 · ${EFFECT_DAYS}일 뒤 확정`;
    if (aDays >= 7) {
      const rankUp = before.rank != null && after.rank != null && (after.rank <= 2 || before.rank - after.rank >= 0.2);
      const cpaB = before.cpa, cpaA = after.cpa;
      const cpaWorse = (cpaB && cpaA && cpaA > cpaB * 1.3) || (before.conv > 0 && after.conv === 0 && after.cost > 0);
      const cpaOk = !(cpaB && cpaA && cpaA > cpaB * 1.2) && !(before.conv > 0 && after.conv === 0);
      verdict = rankUp && cpaOk ? 'better' : cpaWorse && !rankUp ? 'worse' : 'same';
      note = aDays >= EFFECT_DAYS ? `${EFFECT_DAYS}일 확정` : `${aDays}일째 (중간 결과)`;
    }
    out[c.id] = { before, after, verdict, note, final: aDays >= EFFECT_DAYS };
  }
  return out;
}

async function getAds({ days } = {}) {
  const nDays = Math.max(1, Math.min(90, parseInt(days, 10) || 30));
  const since = kstDate(-(nDays - 1)), today = kstDate();
  const [camps, units, stats, meta, orders, bidChanges] = await Promise.all([
    supabase.from('ad_campaigns').select('id, name, campaign_tp, status, daily_budget'),
    fetchAll(() => supabase.from('ad_units').select('id, unit_type, name, campaign_id, adgroup_id, bid_amt, status').order('id')),
    fetchAll(() => supabase.from('ad_stats_daily').select('stat_date, entity_type, entity_id, campaign_id, imp_cnt, clk_cnt, cost, conv_cnt, conv_amt, avg_rnk')
      .gte('stat_date', since).lte('stat_date', today).order('stat_date').order('entity_type').order('entity_id')),
    supabase.from('ad_meta').select('key, value, updated_at'),
    fetchAll(() => supabase.from('orders').select('total_amount, status, order_dt, inflow:raw_data->productOrder->>inflowPath, channels!inner ( code )').eq('channels.code', 'naver').gte('order_dt', since).order('id')),
    supabase.from('ad_bid_changes').select('id, ad_id, group_name, ad_name, old_bid, new_bid, reason, status, error, applied_bid_before, proposed_at, applied_at, reverted_at').order('id', { ascending: false }).limit(40)
  ]);
  [camps, units, stats, meta, orders].forEach(r => check(r.error));
  // 진단 경고용: 기간 선택과 상관없이 최근 6주 광고단위 성과 + 전환이 한 번이라도 잡힌 캠페인(= 전환 추적이 연결된 캠페인)
  const [recentUnits, convCamps] = await Promise.all([
    fetchAll(() => supabase.from('ad_stats_daily').select('stat_date, entity_id, campaign_id, imp_cnt, clk_cnt, cost, conv_cnt')
      .neq('entity_type', 'campaign').gte('stat_date', kstDate(-42)).lt('stat_date', today).order('stat_date').order('entity_id')),
    fetchAll(() => supabase.from('ad_stats_daily').select('campaign_id').eq('entity_type', 'campaign').gt('conv_cnt', 0).order('stat_date'))
  ]);
  [recentUnits, convCamps].forEach(r => check(r.error));
  const tracked = new Set((convCamps.data || []).map(r => r.campaign_id));
  const effects = bidChanges.error ? {} : await bidEffects(bidChanges.data).catch(e => { console.error('[ADS] 효과 계산 실패', e.message); return {}; });

  const zero = () => ({ imp: 0, clk: 0, cost: 0, conv: 0, conv_amt: 0 });
  const addTo = (t, s) => { t.imp += +s.imp_cnt; t.clk += +s.clk_cnt; t.cost += +s.cost; t.conv += +s.conv_cnt; t.conv_amt += +s.conv_amt; return t; };
  const campRows = (stats.data || []).filter(s => s.entity_type === 'campaign');
  const unitRows = (stats.data || []).filter(s => s.entity_type !== 'campaign');
  const campInfo = Object.fromEntries((camps.data || []).map(c => [c.id, c]));
  const unitInfo = Object.fromEntries((units.data || []).map(u => [u.id, u]));

  // 전체 / 유형별 / 캠페인별 / 일별
  const total = zero(), byType = {}, byCamp = {}, daily = {};
  for (const s of campRows) {
    const tp = AD_TYPE[campInfo[s.campaign_id]?.campaign_tp] || campInfo[s.campaign_id]?.campaign_tp || '기타';
    addTo(total, s); addTo(byType[tp] ||= zero(), s); addTo(byCamp[s.campaign_id] ||= zero(), s); addTo(daily[s.stat_date] ||= zero(), s);
  }
  const rate = t => ({ ...t, ctr: t.imp ? t.clk / t.imp : 0, cpc: t.clk ? t.cost / t.clk : 0, roas: t.cost ? t.conv_amt / t.cost : 0 });

  // 광고단위(키워드·소재)별 합계 → 진단
  const byUnit = {};
  for (const s of unitRows) addTo(byUnit[s.entity_id] ||= zero(), s);
  const unitList = Object.entries(byUnit).map(([id, t]) => {
    const u = unitInfo[id] || {}, c = campInfo[u.campaign_id] || {};
    const g = unitInfo[u.adgroup_id];   // 같은 상품이 차종별 광고그룹 여러 곳에 있어서 그룹명을 같이 보여준다
    return { id, name: u.name || id, group: g?.name || null, unit_type: u.unit_type, campaign: c.name || '-', type: AD_TYPE[c.campaign_tp] || c.campaign_tp || '-', bid_amt: u.bid_amt, ...rate(t) };
  });
  // 전환 추적이 안 된 캠페인(1년 내내 전환 0, 예: 파워링크)은 '전환 0'이 '측정 안 됨'이라 전환 기준 판단에서 뺀다
  const isTracked = u => tracked.has(unitInfo[u.id]?.campaign_id);
  const spent = unitList.filter(u => u.cost > 0);
  const waste = spent.filter(u => isTracked(u) && u.conv === 0 && u.cost >= 5000).sort((a, b) => b.cost - a.cost).slice(0, 15);
  const lowCtr = unitList.filter(u => u.imp >= 1000 && u.ctr < 0.003).sort((a, b) => b.imp - a.imp).slice(0, 10);
  const best = spent.filter(u => isTracked(u) && u.conv > 0 && u.cost >= 3000).sort((a, b) => b.roas - a.roas).slice(0, 10);

  // ── 확인 필요 표시: 최근 2주(어제까지) vs 그 전 4주, 하루 평균으로 비교 ──
  //   worse: 전에는 전환이 2건 이상 있었는데, 최근 2주에 예전 전환당 비용 이상을 쓰고 전환 0 → '진단 필요'
  //          또는 전환당 비용이 1.5배 넘게 오름
  //   still_bad: 전 4주·최근 2주 모두 전환 0인데 두 기간 다 5,000원 넘게 씀 → '조치 필요' (하루 광고비가 늘었으면 '더 나빠짐')
  const win = {};
  const recentFrom = kstDate(-14);
  for (const r of recentUnits.data || []) {
    const w = (win[r.entity_id] ||= { r: zero(), b: zero() });
    addTo(String(r.stat_date).slice(0, 10) >= recentFrom ? w.r : w.b, r);
  }
  const unitBrief = id => {
    const u = unitInfo[id] || {}, c = campInfo[u.campaign_id] || {}, g = unitInfo[u.adgroup_id];
    return { id, name: u.name || id, group: g?.name || null, type: AD_TYPE[c.campaign_tp] || c.campaign_tp || '-', campaign: c.name || '-', bid_amt: u.bid_amt };
  };
  const per = (t, days) => ({ cost: t.cost, conv: t.conv, clk: t.clk, cost_day: Math.round(t.cost / days), cpa: t.conv ? Math.round(t.cost / t.conv) : null });
  const alerts = { worse: [], still_bad: [] };
  for (const [id, w] of Object.entries(win)) {
    if (!tracked.has(unitInfo[id]?.campaign_id)) continue;
    const b = per(w.b, 28), r = per(w.r, 14);
    if (b.conv >= 2 && ((r.conv === 0 && r.cost >= Math.max(5000, b.cpa)) || (r.conv > 0 && r.cpa > b.cpa * 1.5)))
      alerts.worse.push({ ...unitBrief(id), before: b, after: r, why: r.conv === 0 ? `예전엔 ${won(b.cpa)}원에 전환 1건이었는데, 최근 2주 ${won(r.cost)}원 쓰고 전환 0` : `전환당 비용 ${won(b.cpa)}원 → ${won(r.cpa)}원` });
    else if (b.conv === 0 && r.conv === 0 && b.cost >= 5000 && r.cost >= 5000)
      alerts.still_bad.push({ ...unitBrief(id), before: b, after: r, getting_worse: r.cost_day > b.cost_day, why: `6주째 전환 0 · 최근 2주 ${won(r.cost)}원` + (r.cost_day > b.cost_day ? ` (하루 ${won(b.cost_day)}원 → ${won(r.cost_day)}원으로 늘어남)` : '') });
  }
  alerts.worse.sort((a, b) => b.after.cost - a.after.cost);
  alerts.still_bad.sort((a, b) => b.after.cost - a.after.cost);
  // 전환 추적이 안 된 캠페인: 스토어 주문 기록(유입경로)으로 실제 판매를 대신 보여준다
  const untracked = (camps.data || []).filter(c => !tracked.has(c.id) && byCamp[c.id]?.cost > 0).map(c => {
    const re = c.campaign_tp === 'WEB_SITE' ? /^광고>검색광고/ : c.campaign_tp === 'SHOPPING' ? /^광고>쇼핑검색광고/ : null;
    const os = re ? (orders.data || []).filter(o => !['cancelled', 'returned'].includes(o.status) && re.test(String(o.inflow || ''))) : [];
    return { id: c.id, name: c.name, type: AD_TYPE[c.campaign_tp] || c.campaign_tp, cost: byCamp[c.id].cost,
      store_orders: re ? os.length : null, store_sales: re ? os.reduce((s2, o) => s2 + Number(o.total_amount || 0), 0) : null };
  });

  // 실제 스마트스토어 매출(취소·반품 제외)과 광고비 비교
  const storeSales = (orders.data || []).filter(o => !['cancelled', 'returned'].includes(o.status)).reduce((s, o) => s + Number(o.total_amount || 0), 0);

  // 비즈머니 잔액 → 최근 7일 평균 광고비로 며칠 버티는지
  const bm = (meta.data || []).find(m => m.key === 'bizmoney');
  const last7 = Object.entries(daily).filter(([d]) => d >= kstDate(-6)).reduce((s, [, t]) => s + t.cost, 0) / 7;
  const balance = bm ? Number(bm.value?.bizmoney ?? bm.value?.bizMoney ?? 0) : null;

  return {
    period: { days: nDays, from: since, to: today },
    total: rate(total),
    by_type: Object.entries(byType).map(([type, t]) => ({ type, ...rate(t) })),
    campaigns: Object.entries(byCamp).map(([id, t]) => ({ id, name: campInfo[id]?.name || id, type: AD_TYPE[campInfo[id]?.campaign_tp] || campInfo[id]?.campaign_tp || '-',
      status: campInfo[id]?.status, daily_budget: campInfo[id]?.daily_budget, ...rate(t) })).sort((a, b) => b.cost - a.cost),
    daily: Object.keys(daily).sort().map(d => ({ date: d, ...rate(daily[d]) })),
    store_sales: storeSales,
    store_roas: total.cost ? storeSales / total.cost : 0,
    bizmoney: bm ? { balance, updated_at: bm.updated_at, days_left: last7 > 0 ? balance / last7 : null } : null,
    diagnosis: { waste, low_ctr: lowCtr, best, alerts, untracked, alert_window: { recent_from: recentFrom, base_from: kstDate(-42) } },
    bid_changes: (bidChanges.error ? [] : (bidChanges.data || [])).map(c => ({ ...c, effect: effects[c.id] || null })),   // 입찰가 변경 제안·기록 + 전후 2주 효과
    ads_diagnosis: (meta.data || []).find(m => m.key === 'ads_diagnosis')?.value || null,   // 2주마다 자동 진단 기록 { at, summary, next_at }
    has_data: (camps.data || []).length > 0
  };
}

// 네이버 주문의 유입경로(productOrder.inflowPath, 네이버가 주문마다 기록) → 5개 그룹
//   ad: 광고(쇼핑검색광고·파워링크·DA, 플러스스토어 검색 광고) / search: 네이버 검색(광고 아님) /
//   revisit: 찜·장바구니·최근 본 상품·톡톡·알림·구매내역 등 다시 찾아온 손님 / pay: 네이버페이·네이버MY /
//   external: '네이버쇼핑 외'(블로그·SNS·직접 링크 등) + 모르는 문구
const INFLOW_GROUPS = ['ad', 'search', 'revisit', 'pay', 'external'];
function inflowGroup(path) {
  const p = String(path || '').trim();
  if (!p) return 'external';
  if (/^광고>|^네이버광고|>광고(>|$)/.test(p)) return 'ad';
  if (/^검색>|^네이버플러스스토어/.test(p)) return 'search';
  if (/^마이쇼핑|^톡톡|^알림|^쇼핑웹|^스마트스토어/.test(p)) return 'revisit';
  if (/^네이버페이|^네이버MY/.test(p)) return 'pay';
  return 'external';
}

// ── 월별 추이 (성수기 파악용): 한 해의 네이버 광고(캠페인 합계) + 실제 네이버 스토어 매출을 월별로 ──
// GET /api/data?type=ads_monthly&year=2026 — 매출은 결제금액(취소·반품 제외, VAT 포함), 월은 KST 주문일 기준
async function getAdsMonthly({ year } = {}) {
  const thisYear = Number(kstDate().slice(0, 4));
  const y = Math.max(2020, Math.min(thisYear, parseInt(year, 10) || thisYear));
  const from = `${y}-01-01`, to = `${y + 1}-01-01`;
  const [stats, orders, first] = await Promise.all([
    fetchAll(() => supabase.from('ad_stats_daily').select('stat_date, imp_cnt, clk_cnt, cost, conv_cnt')
      .eq('entity_type', 'campaign').gte('stat_date', from).lt('stat_date', to).order('stat_date').order('entity_id')),
    fetchAll(() => supabase.from('orders').select('id, total_amount, status, order_dt, inflow:raw_data->productOrder->>inflowPath, channels!inner ( code )')
      .eq('channels.code', 'naver').gte('order_dt', from).lt('order_dt', to).order('id')),
    supabase.from('ad_stats_daily').select('stat_date').eq('entity_type', 'campaign').order('stat_date').limit(1)
  ]);
  [stats, orders, first].forEach(r => check(r.error));
  const months = Array.from({ length: 12 }, (_, i) => ({ month: `${y}-${String(i + 1).padStart(2, '0')}`,
    imp: 0, clk: 0, cost: 0, conv: 0, orders: 0, sales: 0, ad_days: new Set(),
    by_src: Object.fromEntries(INFLOW_GROUPS.map(g => [g, { orders: 0, sales: 0 }])) }));
  const paths = {};   // 실제 유입경로 문구별 합계 (어떤 문구가 어느 그룹인지 화면에서 확인용)
  for (const s of stats.data || []) {
    const m = months[Number(String(s.stat_date).slice(5, 7)) - 1];
    m.imp += +s.imp_cnt; m.clk += +s.clk_cnt; m.cost += +s.cost; m.conv += +s.conv_cnt; m.ad_days.add(String(s.stat_date).slice(0, 10));
  }
  for (const o of orders.data || []) {
    if (['cancelled', 'returned'].includes(o.status)) continue;
    const m = months[Number(String(o.order_dt).slice(5, 7)) - 1];
    const amt = Number(o.total_amount || 0), g = inflowGroup(o.inflow);
    m.orders++; m.sales += amt;
    m.by_src[g].orders++; m.by_src[g].sales += amt;
    const k = String(o.inflow || '(없음)').trim();
    (paths[k] ||= { path: k, group: g, orders: 0, sales: 0 }); paths[k].orders++; paths[k].sales += amt;
  }
  const today = kstDate();
  return {
    year: y,
    first_ad_date: first.data?.[0]?.stat_date || null,   // 광고 데이터가 시작된 날 (그 전 달은 비어 있음)
    today,
    months: months.map(m => ({ month: m.month, imp: m.imp, clk: m.clk, cost: m.cost, conv: m.conv,
      cvr: m.clk ? m.conv / m.clk : null, ctr: m.imp ? m.clk / m.imp : null, orders: m.orders, sales: m.sales,
      ad_days: m.ad_days.size, partial: m.month === today.slice(0, 7), future: m.month > today.slice(0, 7), by_src: m.by_src })),
    inflow_paths: Object.values(paths).sort((a, b) => b.sales - a.sales)
  };
}

// ── 카드 단말기 매출 (엑셀 업로드) ──
// GET /api/data?type=card_sales — 올해 월별 합계, 최근 60일 일별, 카드사별(이번 달), 최근 올린 파일, 최근 거래 100건
async function getCardSales() {
  const today = kstDate(), year = today.slice(0, 4), month = today.slice(0, 7);
  const [rows, recent] = await Promise.all([
    fetchAll(() => supabase.from('card_sales').select('sale_date, card_company, amount, is_cancel, tx_count, upload_id, file_name, uploaded_at').gte('sale_date', `${Number(year) - 1}-01-01`).order('id')),
    supabase.from('card_sales').select('id, sale_date, sale_time, card_company, approval_no, card_last4, installment, amount, is_cancel, tx_count, is_summary').order('sale_date', { ascending: false }).order('sale_time', { ascending: false }).limit(100)
  ]);
  check(rows.error); check(recent.error);
  const months = {}, days = {}, byCompany = {}, uploads = {};
  const since = kstDate(-59);
  let lastDate = null;
  for (const r of rows.data || []) {
    const amt = Number(r.amount || 0), d = String(r.sale_date).slice(0, 10), n = Number(r.tx_count || 1);   // 일별 합계 줄은 여러 건
    if (!lastDate || d > lastDate) lastDate = d;
    if (d.startsWith(year)) { const m = (months[d.slice(0, 7)] ||= { month: d.slice(0, 7), amount: 0, count: 0, cancels: 0 }); m.amount += amt; if (r.is_cancel) m.cancels += n; else m.count += n; }
    if (d >= since) { const x = (days[d] ||= { date: d, amount: 0, count: 0 }); x.amount += amt; if (!r.is_cancel) x.count += n; }
    if (d.startsWith(month)) { const c = (byCompany[r.card_company || '기타'] ||= { company: r.card_company || '기타', amount: 0, count: 0 }); c.amount += amt; if (!r.is_cancel) c.count += n; }
    if (r.upload_id) { const u = (uploads[r.upload_id] ||= { upload_id: r.upload_id, file_name: r.file_name, uploaded_at: r.uploaded_at, rows: 0, amount: 0, from: d, to: d }); u.rows += n; u.amount += amt; if (d < u.from) u.from = d; if (d > u.to) u.to = d; }
  }
  const sum = list => list.reduce((s2, x) => s2 + x.amount, 0);
  return {
    today, year: Number(year),
    this_month: months[month] || { month, amount: 0, count: 0, cancels: 0 },
    year_total: sum(Object.values(months)),
    last_date: lastDate,
    months: Object.values(months).sort((a, b) => a.month.localeCompare(b.month)),
    days: Object.values(days).sort((a, b) => a.date.localeCompare(b.date)),
    by_company: Object.values(byCompany).sort((a, b) => b.amount - a.amount),
    uploads: Object.values(uploads).sort((a, b) => String(b.uploaded_at).localeCompare(String(a.uploaded_at))).slice(0, 10),
    recent: recent.data || []
  };
}

// POST action=card_sales_save { file_name, rows: [{ sale_date, sale_time, card_company, approval_no, card_last4, installment, amount, is_cancel, tx_count?, summary? }] }
// summary=true 줄은 여신협회 '일별 승인내역'(하루 합계)에서 온 것: 같은 날·카드사를 다시 올리면 최신 값으로 덮어씀
// 화면이 엑셀에서 읽어 정리한 줄을 받는다. 같은 거래(일자|시간|카드사|승인번호|금액)는 다시 올려도 한 번만 저장
async function saveCardSales({ file_name, rows } = {}) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('저장할 카드 매출이 없습니다');
  if (rows.length > 20000) throw new Error('한 번에 2만 건까지 올릴 수 있어요');
  const upload_id = require('crypto').randomUUID();
  const clean = [], keys = new Set();
  let bad = 0, dupInFile = 0;
  for (const r of rows) {
    const sale_date = String(r.sale_date || '').slice(0, 10);
    const amount = Math.round(Number(String(r.amount ?? '').replace(/,/g, '')));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sale_date) || !Number.isFinite(amount) || amount === 0) { bad++; continue; }
    const is_cancel = !!r.is_cancel || amount < 0;
    const signed = is_cancel ? -Math.abs(amount) : amount;
    const sale_time = String(r.sale_time || '').replace(/[^0-9:]/g, '').slice(0, 8) || null;
    const card_company = String(r.card_company || '').trim().slice(0, 40) || null;
    const approval_no = String(r.approval_no || '').trim().slice(0, 40) || null;
    const summary = !!r.summary;
    const tx_count = Math.max(0, Math.min(100000, parseInt(r.tx_count, 10) || 1));
    const dedupe_key = summary ? [sale_date, 'daily', card_company || '전체', is_cancel ? 'C' : 'A'].join('|')
      : [sale_date, sale_time || '', card_company || '', approval_no || '', signed].join('|');
    if (keys.has(dedupe_key)) { dupInFile++; continue; }
    keys.add(dedupe_key);
    clean.push({ sale_date, sale_time, card_company, approval_no, amount: signed, is_cancel, dedupe_key, upload_id, tx_count, is_summary: summary,
      card_last4: String(r.card_last4 || '').replace(/\D/g, '').slice(-4) || null,
      installment: String(r.installment || '').trim().slice(0, 10) || null,
      file_name: String(file_name || '').slice(0, 200) || null });
  }
  if (!clean.length) throw new Error('읽을 수 있는 거래가 없습니다 (일자·금액 칸을 확인하세요)');
  // 건별 거래: 이미 있으면 건너뜀 / 일별 합계: 이미 있으면 새 값으로 덮어씀(월 중간에 받은 파일을 월말 파일로 갱신)
  let saved = 0, updated = 0;
  const tx = clean.filter(r => !r.is_summary), sm = clean.filter(r => r.is_summary);
  if (sm.length) {
    const { data: ex, error: exErr } = await supabase.from('card_sales').select('dedupe_key').in('dedupe_key', sm.map(r => r.dedupe_key));
    if (exErr) throw new Error(exErr.message);
    const had = new Set((ex || []).map(r => r.dedupe_key));
    for (let i = 0; i < sm.length; i += 500) {
      const { error } = await supabase.from('card_sales').upsert(sm.slice(i, i + 500), { onConflict: 'dedupe_key' });
      if (error) throw new Error(error.message);
    }
    updated = sm.filter(r => had.has(r.dedupe_key)).length; saved += sm.length - updated;
  }
  for (let i = 0; i < tx.length; i += 500) {
    const { data, error } = await supabase.from('card_sales').upsert(tx.slice(i, i + 500), { onConflict: 'dedupe_key', ignoreDuplicates: true }).select('id');
    if (error) throw new Error(error.message);
    saved += (data || []).length;
  }
  return { saved, updated, skipped: tx.length - (saved - (sm.length - updated)) + dupInFile, bad, upload_id };
}

const HANDLERS = { shop: getShop, stock: getStock, sales: getSales, oem: getOem, qna: getQna, rocket: getRocket, dashboard: getDashboard, ads: getAds, ads_monthly: getAdsMonthly, card_sales: getCardSales };

// ── POST 액션: Q&A 수집 / 답변 등록 ──
async function postAction(req, payload) {
  const naver = require('../../sync/naver');
  const action = req.query.action || payload.action;

  if (action === 'ads_sync') {
    // 네이버 광고 성과 가져오기: { from: 'YYYY-MM-DD' } 또는 { days }. 시간 안에 다 못 하면 next를 돌려줌
    return await require('../../sync/naverads').syncAds({ from: payload.from, days: payload.days });
  }

  if (action === 'ads_group_terms') {
    // 광고그룹에 걸린 키워드·제외키워드 조회 (읽기 전용): { adgroupId }
    const na = require('../../sync/naverads');
    const id = String(payload.adgroupId || '');
    if (!/^grp-[a-z0-9-]+$/.test(id)) throw new Error('adgroupId 형식 오류');
    const safe = p => na.call('get', p.uri, p.q).then(d => d, e => ({ error: e.response?.status + ' ' + JSON.stringify(e.response?.data || e.message).slice(0, 200) }));
    const [keywords, restricted] = await Promise.all([
      safe({ uri: '/ncc/keywords', q: { nccAdgroupId: id } }),
      safe({ uri: `/ncc/adgroups/${id}/restricted-keywords`, q: { type: 'KEYWORD_PLUS_RESTRICT' } })
    ]);
    return { keywords, restricted };
  }

  if (action === 'ads_keywords') {
    // 키워드 월간 검색량 (읽기 전용): { keywords: [...], related: false }
    return await require('../../sync/naverads').keywordVolumes({ keywords: payload.keywords || [], related: !!payload.related });
  }

  if (action === 'ads_estimate') {
    // 순위(1·2·3위)별 예상 입찰가 조회 — 읽기 전용: { keywords: [...], kind: 'shopping'|'powerlink' }
    return await require('../../sync/naverads').estimateBids({ keywords: payload.keywords, positions: payload.positions, kind: payload.kind, type: payload.type });
  }

  // 입찰가 변경 제안 적용 / 되돌리기 / 안 함 — manager 계정은 불가
  if (['ads_bid_apply', 'ads_bid_revert', 'ads_bid_dismiss'].includes(action)) {
    if (req.user?.role === 'manager') throw new Error('대표(관리자) 계정만 광고 입찰가를 바꿀 수 있어요');
    const na = require('../../sync/naverads');
    if (action === 'ads_bid_apply') return await na.applyBidChanges({ ids: (payload.ids || []).map(Number), user: req.user?.username });
    if (action === 'ads_bid_revert') return await na.revertBidChange({ id: Number(payload.id) });
    const { error } = await supabase.from('ad_bid_changes').update({ status: 'dismissed' }).in('id', (payload.ids || []).map(Number)).eq('status', 'proposed');
    check(error);
    return { ok: true };
  }

  if (action === 'card_sales_save') {
    return await saveCardSales(payload);
  }

  if (action === 'card_sales_delete') {
    // 잘못 올린 파일 묶음 지우기 { upload_id } (manager 계정 불가)
    if (req.user?.role === 'manager') throw new Error('대표 계정만 삭제할 수 있어요');
    if (!/^[0-9a-f-]{36}$/.test(String(payload.upload_id || ''))) throw new Error('upload_id가 올바르지 않습니다');
    const { data, error } = await supabase.from('card_sales').delete().eq('upload_id', payload.upload_id).select('id');
    if (error) throw new Error(error.message);
    return { deleted: (data || []).length };
  }

  if (action === 'rocket_po_save') {
    return await saveRocketPos(payload.pos, req.user);
  }

  if (action === 'collect_qna') {
    return await naver.syncQnas({ days: payload.days });
  }

  if (action === 'answer_qna') {
    const { id, question_id, commentContent } = payload;
    if (!id && !question_id) throw new Error('id 또는 question_id가 필요합니다.');
    if (!commentContent || !commentContent.trim()) throw new Error('답변 내용을 입력하세요.');

    // DB row 조회 (channel_question_id 확인)
    let row;
    if (id) {
      const r = await supabase.from('product_qnas').select('id, channel_question_id').eq('id', id).maybeSingle();
      if (r.error) throw new Error(r.error.message);
      row = r.data;
    } else {
      row = { id: null, channel_question_id: String(question_id) };
    }
    if (!row || !row.channel_question_id) throw new Error('문의를 찾을 수 없습니다.');

    // 네이버에 답변 전송
    await naver.answerQna({ questionId: row.channel_question_id, commentContent });

    // DB 업데이트
    const update = {
      answer_content: commentContent.trim().slice(0, 1000),
      answered_at:    new Date().toISOString(),
      answered_by:    req.user?.username || 'admin',
      answer_source:  'api'
    };
    const { error } = await supabase
      .from('product_qnas')
      .update(update)
      .eq('channel_question_id', row.channel_question_id);
    if (error) throw new Error(error.message);
    return { ok: true, ...update };
  }

  throw new Error('지원하지 않는 action');
}

module.exports = async (req, res) => {
  const payload = verifyRequest(req);
  if (!payload) return res.status(401).json({ error: '인증 필요' });
  req.user = payload;

  try {
    if (req.method === 'GET') {
      const handler = HANDLERS[req.query.type];
      if (!handler) return res.status(400).json({ error: 'type은 shop|stock|sales|oem|qna|rocket|dashboard|ads 중 하나' });
      return res.status(200).json(await handler(req.query));
    }
    if (req.method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      return res.status(200).json(await postAction(req, body));
    }
    return res.status(405).json({ error: 'Method Not Allowed' });
  } catch (err) {
    console.error('[DATA]', req.method, req.query.type || req.query.action, err.message);
    return res.status(500).json({ error: err.message });
  }
};
