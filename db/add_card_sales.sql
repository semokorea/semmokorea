-- 카드 단말기 매출 (2026-12-02): 여신금융협회 cardsales.or.kr 등에서 받은 승인내역 엑셀을 쇼핑몰 탭에서 올린다
-- 같은 파일을 다시 올려도 dedupe_key(일자|시간|카드사|승인번호|금액)로 중복 저장되지 않음. 취소는 음수 금액
CREATE TABLE IF NOT EXISTS card_sales (
    id            BIGSERIAL PRIMARY KEY,
    sale_date     DATE NOT NULL,
    sale_time     VARCHAR(8),
    card_company  VARCHAR(40),
    approval_no   VARCHAR(40),
    card_last4    VARCHAR(4),            -- 카드번호는 끝 4자리만 저장
    installment   VARCHAR(10),
    amount        NUMERIC(14,0) NOT NULL, -- 결제금액(VAT 포함). 취소는 음수
    is_cancel     BOOLEAN NOT NULL DEFAULT FALSE,
    dedupe_key    TEXT NOT NULL UNIQUE,
    upload_id     UUID,                   -- 한 번 올린 파일 묶음 (잘못 올렸을 때 통째로 삭제)
    file_name     TEXT,
    uploaded_at   TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS card_sales_date_idx ON card_sales (sale_date);
CREATE INDEX IF NOT EXISTS card_sales_upload_idx ON card_sales (upload_id);

-- (2026-12-02 추가) 여신협회 '일별 승인내역' 엑셀(하루 1줄: 거래일자·승인소계·승인건수·취소소계·취소건수)도 받기 위해
--  하루를 승인 합계 1줄 + 취소 합계 1줄(음수)로 저장. tx_count = 그 줄이 나타내는 결제 건수, is_summary = 일별 합계 줄
--  일별 합계는 같은 날을 다시 올리면 최신 값으로 덮어씀 (dedupe_key: 일자|daily|카드사|A 또는 C)
ALTER TABLE card_sales ADD COLUMN IF NOT EXISTS tx_count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE card_sales ADD COLUMN IF NOT EXISTS is_summary BOOLEAN NOT NULL DEFAULT FALSE;
