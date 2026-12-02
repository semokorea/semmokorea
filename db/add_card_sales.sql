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
