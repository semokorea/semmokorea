-- 네이버 광고 입찰가 변경 제안·기록 (어드민 "적용하기" 버튼)
-- status: proposed(제안) → applied(적용됨) / failed(실패) / reverted(되돌림) / dismissed(안 함)
create table if not exists ad_bid_changes (
  id          bigserial primary key,
  ad_id       text not null,            -- 쇼핑검색 소재 ID (nad-...)
  group_name  text,
  ad_name     text,
  old_bid     integer,                  -- 제안 당시 실제 입찰가
  new_bid     integer not null,
  reason      text,
  status      text not null default 'proposed',
  error       text,
  applied_bid_before integer,           -- 적용 직전 네이버에서 확인한 입찰가 (되돌리기 기준)
  applied_use_group  boolean,           -- 적용 직전 "그룹 입찰가 사용" 이었는지 (되돌릴 때 복원)
  proposed_at timestamptz not null default now(),
  applied_at  timestamptz,
  applied_by  text,
  reverted_at timestamptz
);
create index if not exists ad_bid_changes_status_idx on ad_bid_changes (status);
