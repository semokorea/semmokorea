-- OEM 제안서 (2026-12-01)
-- 고객에게 제품을 제안하는 문서. 저장하면 주문관리에 '제안단계'(oem_orders.status = 'proposed') 주문이 같이 생기고,
-- 채택하면 같은 내용으로 견적서(oem_quotations)를 만들어 주문을 '견적서발행'(quoted)으로 넘긴다.
CREATE TABLE IF NOT EXISTS oem_proposals (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    proposal_no   VARCHAR(30) UNIQUE NOT NULL,              -- PR-YYMM-NNN
    client_id     UUID NOT NULL REFERENCES oem_clients(id),
    oem_order_id  UUID REFERENCES oem_orders(id) ON DELETE SET NULL,
    quotation_id  UUID REFERENCES oem_quotations(id) ON DELETE SET NULL,   -- 채택해서 만든 견적서
    status        VARCHAR(20) NOT NULL DEFAULT 'draft',     -- draft(작성중) | sent(전달완료) | adopted(채택)
    title         VARCHAR(200),
    valid_until   DATE,
    notes         TEXT,
    total_amount  INTEGER NOT NULL DEFAULT 0,               -- 공급가액 (Σ수량×단가)
    vat_amount    INTEGER NOT NULL DEFAULT 0,
    sent_at       TIMESTAMP,
    adopted_at    TIMESTAMP,
    created_at    TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS oem_proposal_items (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    proposal_id   UUID NOT NULL REFERENCES oem_proposals(id) ON DELETE CASCADE,
    sort_order    INTEGER NOT NULL DEFAULT 1,
    product_name  VARCHAR(200) NOT NULL,
    quantity      INTEGER NOT NULL DEFAULT 0,
    unit_price    INTEGER NOT NULL DEFAULT 0,
    total_price   INTEGER NOT NULL DEFAULT 0,
    features      TEXT,                                     -- 제품 특징 (긴 글)
    photos        JSONB NOT NULL DEFAULT '[]'::jsonb        -- [{ url, path }] 최대 6장, 첫 장이 대표
);
CREATE INDEX IF NOT EXISTS oem_proposal_items_proposal_idx ON oem_proposal_items (proposal_id);

-- 사진 저장소: 공개 읽기(제안서 PDF에 그대로 넣기 위해), 쓰기는 서버(service key)만
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('oem-proposals', 'oem-proposals', true, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;
