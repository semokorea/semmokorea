-- 세금계산서 (홈택스 일괄발급 엑셀 작성용) — 2026-12-02
-- ERP에서 계산서를 작성 → 월별로 홈택스 '엑셀 업로드 양식'(일반/영세율, 100건 이하)으로 내려받아 홈택스에 올린다.
-- 홈택스에 올린 뒤 '발행완료 처리'를 누르면 status='issued' + 연결된 OEM 주문 invoice_issued=true.

-- 거래처: 계산서에 필요한 업태·종목·두 번째 이메일
ALTER TABLE oem_clients ADD COLUMN IF NOT EXISTS biz_type  VARCHAR(40);
ALTER TABLE oem_clients ADD COLUMN IF NOT EXISTS biz_item  VARCHAR(60);
ALTER TABLE oem_clients ADD COLUMN IF NOT EXISTS email2    VARCHAR(100);

-- 공급자(우리 회사) 정보 등 설정값
CREATE TABLE IF NOT EXISTS app_settings (
    key        TEXT PRIMARY KEY,
    value      JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tax_invoices (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind          CHAR(2) NOT NULL DEFAULT '01',          -- 01 일반, 02 영세율
    write_date    DATE NOT NULL,                          -- 작성일자 (이 달 = inv_month)
    inv_month     CHAR(7) NOT NULL,                       -- YYYY-MM
    client_id     UUID REFERENCES oem_clients(id) ON DELETE SET NULL,
    buyer         JSONB NOT NULL DEFAULT '{}'::jsonb,     -- {biz_no, sub_no, name, rep, addr, biz_type, biz_item, email1, email2}
    items         JSONB NOT NULL DEFAULT '[]'::jsonb,     -- 최대 4개 [{day, name, spec, qty, unit_price, supply, tax, note}]
    supply_total  NUMERIC(15,0) NOT NULL DEFAULT 0,
    tax_total     NUMERIC(15,0) NOT NULL DEFAULT 0,
    note          TEXT,
    receipt_type  CHAR(2) NOT NULL DEFAULT '02',          -- 01 영수, 02 청구
    order_ids     UUID[] NOT NULL DEFAULT '{}',           -- 연결된 OEM 주문
    status        VARCHAR(10) NOT NULL DEFAULT 'draft',   -- draft | issued
    exported_at   TIMESTAMPTZ,                            -- 마지막으로 엑셀 받은 때
    issued_at     TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS tax_invoices_month_idx ON tax_invoices (inv_month);

-- 공급자 기본값 (업태·종목·이메일은 화면에서 입력)
INSERT INTO app_settings (key, value) VALUES
  ('tax_supplier', '{"biz_no":"1317200034","sub_no":"","name":"세모코리아","rep":"김현석","addr":"경기도 김포시 김포한강10로133번길 107","biz_type":"","biz_item":"","email":""}')
ON CONFLICT (key) DO NOTHING;
