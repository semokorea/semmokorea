# 세모코리아 ERP (구 통합 어드민) — Claude Code 가이드

## 프로젝트 개요

**세모코리아** (사업자: 131-72-00034, 대표: 김현석, 연락처: 010-9959-8982)
경기도 김포시 김포한강10로133번길 107

멀티채널 쇼핑몰(네이버·쿠팡·에이블리·지그재그) 운영 관리 +
중국 OEM B2B 납품 사업 통합 어드민 시스템

---

## 현재 개발 상태 (2026-11-25 저녁 기준)

### 배포 정보
- 운영 주소: **https://semokorea.vercel.app** (`semo` — **m이 하나**. `semmokorea`는 틀린 주소 → 404 DEPLOYMENT_NOT_FOUND)
- GitHub: `semokorea/semmokorea` (main 푸시 → Vercel 자동 배포)
- Vercel 플랜: **Hobby** → 크론은 **하루 1회까지** (15분 크론을 vercel.json에 넣으면 배포가 Error)
- Supabase: 프로젝트 `semockorea-admin` (ID `qhuitkweccncoyevuqba`, Free 플랜 → 7일 미접속 시 일시정지, 재개에 1~3분)
- 환경변수는 전부 Vercel에만 둔다 (코드/문서/채팅에 키·시크릿 금지). 필요한 이름:
  `SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_KEY, JWT_SECRET, CRON_SECRET,
  NAVER_CLIENT_ID, NAVER_CLIENT_SECRET, COUPANG_ACCESS_KEY, COUPANG_SECRET_KEY, COUPANG_VENDOR_ID,
  ABLY_API_KEY, ZIGZAG_API_KEY, PROXY_URL` (+ 선택 `SYNC_CHANNELS`, 기본 `naver`)
  (`SUPABASE_ANON_KE` 오타 변수는 2026-11-25 삭제함. 코드는 ANON 키를 쓰지 않음)
  환경변수를 바꾸면 **Redeploy**해야 적용됨

### ✅ 운영 중 (2026-11-25 저녁, main `16ed787` 기준 — 모두 운영 사이트 반영됨)
| 영역 | 기능 | 위치 |
|------|------|------|
| 계정 | 로그인(bcrypt+JWT 7일), 비밀번호 변경 | `api/auth/login.js`, `api/auth/password.js` |
| 조회 | 화면 데이터 전부 실DB (`GET /api/data?type=shop\|stock\|sales\|oem`, shop은 `&days=`) | `api/data/index.js` |
| 쇼핑몰 | **네이버 주문 수집 운영 중**(버튼 + 기간 1~30일), 스토어별 집계표(주문·취소·반품·발송대기·순매출, 숫자 클릭 → 목록), 배송처리(→ 네이버 발송처리 API), 상품 등록·입고/출고/실사조정 | `sync/naver.js`, `api/sync`, `api/shipments/bulk.js`, `api/stock` |
| OEM | 거래처 등록·수정 / 주문 등록·상태 드롭다운(견적서발행→주문접수→샘플→메인→출고중→납품완료) / 해운진행 10단계 타임라인(자동 연동) / 주문번호 클릭 → 품목·단가 상세 | `api/oem/clients.js`, `api/oem/orders.js` |
| 견적서 | 작성·수정·삭제·PDF(직인, 브라우저 인쇄) / 저장 시 주문관리에 '견적서발행' 자동 생성 / **확정 ↔ 주문접수 양방향 연동** | `api/oem/quotes.js`, `frontend/quote_template.html` |
| 세금계산서 | 홈택스 일괄발급 엑셀 작성·내보내기, 미발행 주문 누락 방지 (아래 '세금계산서 탭') | `utils/taxInvoices.js`, `frontend/hometax_template.xlsx` |
| DB | 테이블 17개(+`sync_logs`). 네이버 주문 29건 수집됨(11/17~11/24) | Supabase |
- 서버리스 함수 개수: **Hobby 12개 제한 중 11개 사용** → 새 기능은 기존 파일에 메서드/action으로 붙일 것
- 테스트 방식: 이 PC엔 Node가 없음 → 로컬 정적 서버(`scratchpad/serve.ps1`, 포트 8765) + 브라우저에서 API 파일을 가짜 supabase로 실행해 검증. 실서버 확인은 Supabase MCP(SQL) + 중계 서버 Squid 로그 + Vercel Logs 화면

### 📱 PC 없이 휴대폰에서 작업 (클라우드 세션, 2026-12-01)
- 휴대폰 Claude 앱 → Code → 저장소 `semokorea/semmokorea`로 새 세션. 작업은 클라우드 컨테이너에서 돌아서 **사무실 PC가 꺼져 있어도 됨**
- 클라우드에서 되는 것: 코드 수정, git push(작업 브랜치 → 허락받으면 main 반영 = Vercel 자동 배포), Supabase MCP(SQL), Vercel MCP(배포 상태·로그)
- 클라우드 테스트: Node·Playwright가 있음 → `python3 -m http.server`로 frontend를 띄워 휴대폰 크기(390px) 화면 캡처, API 파일은 Node에서 가짜 supabase로 실행
- 안 되는 것: 중계 서버 SSH(키가 PC에만 있음), Vercel 환경변수 값 입력(대표님이 직접), 운영 사이트(semokorea.vercel.app) 직접 접속(클라우드 네트워크 허용 목록에 없음 → 배포 확인은 Vercel MCP로)
- 컨테이너는 세션이 끝나면 사라짐 → 작업은 반드시 commit + push

### ❌ 남은 작업
1. ~~쿠팡 Wing 연결 확인~~ (2026-11-29부터 자동 수집 정상, sync_logs 확인) + **서플라이어허브 발주 엑셀 업로드** — 아래 "쇼핑몰 연동 현황" 참고 (에이블리·지그재그는 연동 안 하기로 함)
2. 자동 수집: **매일 08:00 · 12:00 · 18:00(KST)** Vercel Cron 3개(`vercel.json`, UTC 23·3·9시, Hobby는 예약당 하루 1번·시간대 안에서 최대 59분 지연). `api/cron/sync.js` 한 번에 **네이버 주문 · 쿠팡 주문 · 네이버 광고 성과(3일)+비즈머니 · 네이버 상품 문의(14일)** 모두 수집 — 2026-12-01 확인: 매일 3번 오류 없이 실행(실제 시각 약 08:16 / 12:00 / 18:45). 새 수집 데이터를 추가하면 이 파일의 Promise.all에 넣을 것. 더 자주 하려면 cron-job.org 등이 `/api/cron/sync`를 `Authorization: Bearer <CRON_SECRET>`로 호출
3. 수집 속도 개선: 주문 1건당 DB 3회 호출이라 7일치에서 45초 제한에 걸림 → upsert/insert 일괄 처리로 바꿀 것
4. 초기 비밀번호 변경(admin·manager) 확인, 바탕화면 `클로드코드/PROXY_URL_for_vercel.txt` 삭제 확인
5. 주문 발송 시 재고 자동 차감(주문 상품 ↔ 등록 상품 매칭 필요), 상품 수정·삭제
6. 에이블리 57컬럼 송장 엑셀 (송장출력 탭은 아직 샘플 화면)
7. 보안: 모든 테이블 RLS 꺼져 있음(서버가 service key로만 접근, 프론트는 Supabase 직접 호출 안 함). Vercel의 `SUPABASE_SERVICE_KEY`가 실제 service_role 키인지 확인 권장
8. 기존 `backend/api/`(Express, 배포 안 됨) 정리

### ▶ 다음 작업: 네이버 쇼핑 광고(검색광고) 연동 (2026-11-27 예정)
- 목표: 대시보드의 TOP5 자리(삭제함)에 광고 성과를 보여주고, 광고비 대비 매출(ROAS)·낭비 키워드 등 운영에 도움 되는 것을 함께 검토
- 대표님 준비: searchad.naver.com 로그인 → 도구 → **API 사용 관리** → 네이버 검색광고 API 서비스 신청 → **CUSTOMER_ID · 액세스라이선스 · 비밀키** 확인 → Vercel 환경변수(값은 채팅 금지, 이름 예: NAVER_AD_CUSTOMER_ID / NAVER_AD_ACCESS_KEY / NAVER_AD_SECRET_KEY)
- 개발: 공식 문서(naver.github.io/searchad-apidoc) 기준으로 서명(HMAC-SHA256, timestamp.method.uri), 캠페인·광고그룹·키워드 목록, 일별 성과(노출·클릭·비용·전환) 조회 확인. 호출 IP 제한 여부 확인(필요하면 중계 서버 101.79.26.42 + Squid ALLOWED_DOMAINS에 api.searchad.naver.com 추가)
- 검토할 것: 일별 광고비/클릭/전환, 네이버 매출과 겹쳐 본 ROAS, 비용만 쓰고 전환 없는 키워드, 예산 소진 알림 등 — 서버 함수 12개 제한 때문에 새 API는 기존 파일(api/data 등)에 action으로 붙일 것
- 참고: 자동 수집은 매일 08·12·18시(KST) Vercel Cron — 내일 아침 첫 실행 기록(sync_logs) 확인
- (2026-11-29) 광고 성과 1년치(2025-11-29~) 백필 완료. 순위별 예상 입찰가: POST `/api/data?action=ads_estimate` `{type:'id', keywords:[nccAdId], positions:[1,2,3]}` → 네이버 `/npla-estimate/average-position-bid/id` (쇼핑검색은 type 'keyword'가 'invalid type'). 예상가는 상품 단위로 거의 같고 실제 필요한 입찰가보다 높게 나옴(실제 330~550원으로 1.6~2.2위) — 실제 순위(avg_rnk)를 기준으로 판단. 대표님 결정: 카본 프리미엄·가로바는 재고 없어 광고 보류, 파워링크는 11/29 대표님이 직접 수정
- (2026-12-01) **파워링크(WEB_SITE) 캠페인은 네이버 전환 추적이 연결 안 됨** — 1년 내내 전환 0(광고비 545만)인데 스토어 주문 유입경로엔 '광고>검색광고(SA)' 56건. 그래서 진단(효율 좋음·돈만 쓰고 전환 없음·확인 필요 표시)은 전환이 한 번이라도 잡힌 캠페인만 대상, 파워링크는 스토어 주문 기록(inflowPath)으로 따로 표시. 광고 진단 '확인 필요' = 최근 2주 vs 그 전 4주(worse: 전환 2건↑였다가 나빠짐 / still_bad: 두 기간 모두 전환 0·각 5,000원↑)
- 주문 유입경로: `orders.raw_data->productOrder->>inflowPath` (네이버가 주문마다 기록). 월별 추이 카드가 5그룹(광고/네이버 검색/찜·장바구니·재방문/네이버페이·MY/외부)으로 묶어 표시 — `api/data/index.js` `inflowGroup()`
- 입찰가 변경: 제안은 `ad_bid_changes` 테이블에 status='proposed'로 넣으면 대시보드 광고 카드에 "적용하기" 버튼으로 뜬다. 적용 = `action=ads_bid_apply` → 네이버 GET/PUT `/ncc/ads/{id}?fields=adAttr` 후 다시 읽어 확인 (50~3,000원, 지금의 절반~2배 안, 제안 뒤 입찰가가 바뀌었으면 멈춤, manager 계정 불가). `ads_bid_revert`로 원래 값(그룹 입찰가 사용 여부까지) 복원. 제가 혼자 적용하지 않음 — 대표님이 누르거나 채팅으로 승인한 것만

### ▶ 쇼핑몰 연동 현황 (2026-11-26)
**공통 방식**: ① 공식 문서 확보 ② `sync/<채널>.js`를 공식 규격으로 작성 ③ 요청은 `utils/proxy.js`(PROXY_URL)로 ④ Squid `ALLOWED_DOMAINS`에 API 도메인 추가 ⑤ 수집 채널 켜기 ⑥ 1일 수집 → DB 필드 확인. 스토어별 집계표·배송처리는 채널만 들어오면 자동으로 채워짐

**쿠팡 Wing (OPEN API) — 연결 완료, 자동 수집 중 (2026-11-29~)**
- `sync/coupang.js`: 공식 문서(developers.coupang.com) 기준. 서명 날짜 yyMMdd'T'HHmmss'Z', v5 ordersheets(상태별·일단위·nextToken), 30일 전체 상태 스캔, 상품준비중 처리 후 송장 업로드, shipmentBoxId는 문자열 유지(2^53 초과)
- 키 3개(COUPANG_ACCESS_KEY/SECRET_KEY/VENDOR_ID)가 있으면 수집에 자동 포함(SYNC_CHANNELS 불필요). 키 앞뒤 공백 자동 제거, Access/Secret이 바뀌어 저장돼도 자동으로 맞바꿈(Access=36자 UUID)
- Wing 계정: 업체코드 A01300533, **OPEN API 키 유효기간 2027-05-25** → 그 전에 Wing에서 재발급 후 Vercel 교체 필요
- Wing 연동정보 허용 IP: 58.127.206.110 + **101.79.26.42**(2026-11-26 추가, 반영 최대 30분). 오류 이력: 401 not registered(옛 키) → 401 Hmac key is expired(만료 키) → 403 IP not allowed(IP 미등록)
- 쿠팡 서플라이어허브(로켓배송 납품): 공개 API 확인 안 됨 → 필요하면 발주 엑셀 업로드 방식으로

**에이블리 — 연동 안 함 (2026-11-26 결정)**
- 공개 API 없음. 셀러센터 API Token은 승인된 제휴 솔루션 전용, 셀러스 계정만 가능. 쇼핑몰 탭 스토어 목록에서 제외함(`sync/ably.js`는 남아 있으나 수집에 안 켜짐)

**지그재그(카카오스타일) — 연동 안 함 (2026-11-26 결정)**
- 공개 API 문서 없음(파트너센터 인증키는 제휴 솔루션용으로 보임). 쇼핑몰 탭 스토어 목록에서 제외함(`sync/zigzag.js`는 남아 있으나 수집에 안 켜짐)

**쿠팡 서플라이어허브(로켓배송 납품) — 진행 중**
- 공개 API 없음 → 서플라이어허브 발주 엑셀을 어드민에 올리는 방식으로 구현 예정

### 쇼핑몰 API 연동 구조 (2026-11-25)
- 네이버·쿠팡은 **API 호출 IP 등록 필수** → Vercel(유동 IP) 대신 **고정 IP 중계 서버**를 거쳐 호출
  - 네이버 클라우드 `semo-proxy` (Micro, Ubuntu 24.04, 2027-11까지 무료) / **공인 IP 101.79.26.42** (월 4,032원)
  - Squid 포워드 프록시 **포트 8080** (3128은 사무실 네트워크에서 막혀 있음), Basic 인증 + 허용 도메인(api.commerce.naver.com, api-gateway.coupang.com)만 통과. 설치: `infra/proxy/setup-squid.sh`
  - ACG: 22 = 사무실 IP(58.127.206.131)만, 8080 = 전체. SSH는 키 로그인(`~/.ssh/semo_proxy_ed25519`, 이 PC)
  - Vercel 환경변수 `PROXY_URL`(http://semo:비번@101.79.26.42:8080) → `utils/proxy.js`가 CONNECT 터널로 사용
  - 새 쇼핑몰 도메인을 쓰려면 setup-squid.sh의 ALLOWED_DOMAINS에 추가 후 재실행
- 네이버 커머스API 공식 문서는 `https://apicenter.commerce.naver.com/llms/llms.txt` (md 문서, curl로 받기 가능)
- 수집 채널은 환경변수 `SYNC_CHANNELS`(기본 `naver`)로 켠다. 연동 안 된 채널은 넣지 말 것
- 네이버: 커머스API센터 애플리케이션의 API호출 IP에 101.79.26.42 등록됨

### 카드 단말기 매출 (2026-12-02)
- 단말기는 신화포스. 단말기 회사 API는 확인 안 됨 → **여신금융협회 cardsales.or.kr 승인내역(매입내역) 엑셀**을 쇼핑몰 탭 '카드 단말기 매출' 카드에서 올림 (`.xlsx` 내장 읽기 / `.xls` SheetJS(cdnjs, 필요할 때만) / `.csv` UTF-8·EUC-KR)
- **실제 받은 파일(2026-12-02) = 여신협회 '일별 승인내역' .xls** (시트 '기간별승인내역'): 위 5줄 정보(회원ID·가맹점그룹·카드사·조회일) + 머리글 `거래일자|거래합계|거래건수|승인소계|승인건수|취소소계|취소건수` + 마지막 '총계'. → `parseCardDaily`(`CS_DAILY`)가 하루를 승인 합계 줄 + 취소 합계 줄(음수)로 저장(`is_summary`, `tx_count`=건수). 같은 날·카드사 다시 올리면 **덮어씀**(dedupe_key `일자|daily|카드사|A/C`). 건별 승인내역과 같은 기간을 둘 다 올리면 두 번 잡히니 한 가지 양식만 쓸 것
- 칸은 머리글 이름으로 자동 찾기(`CS_FIELDS`: 승인일자·거래일자·매출일자 / 승인금액·거래금액·금액 / 카드사·매입사 / 승인번호 / 구분(취소) 등) → 미리보기에서 찾은 칸 확인 후 저장. 실제 파일 양식을 아직 못 받았음 — 안 읽히면 파일 받아 `CS_FIELDS` 보강
- 표 `card_sales`(`db/add_card_sales.sql`): 취소는 음수 금액, `dedupe_key`(일자|시간|카드사|승인번호|금액) UNIQUE라 같은 파일 다시 올려도 중복 없음, `upload_id`로 올린 파일 단위 삭제. API: `GET /api/data?type=card_sales`, `POST action=card_sales_save|card_sales_delete`
- 대시보드 출처 `card`('카드 단말기', 보라 #6a4ce2) — 일자별 순매출(취소 차감)을 월·연 합계에 포함. ⚠️ OEM 대금을 카드로 받으면 OEM과 겹쳐 두 번 잡힐 수 있음

### 세금계산서 탭 (2026-12-02)
- 상단 탭/하단 '계산서'. **홈택스 일괄발급 엑셀**로 내보내는 방식(대행 API 아님). 대표님이 보낸 홈택스 양식(.xls, 읽기 암호 VelvetSweatshop라 LibreOffice로 xlsx 변환) = `frontend/hometax_template.xlsx` — 시트 '엑셀업로드양식' 6행 머리글, **7행부터 데이터**, 59칸(A~BG), 품목 최대 4개, 한 파일 100건(홈택스 발급은 50건씩). 모든 칸 텍스트 서식(@)
- 엑셀 만들기는 화면에서: 양식 zip을 풀어(`unzipAll`, DecompressionStream) `sheet1.xml`의 7행~ 빈 칸 `<c r="X7" s=".."/>`에 inlineStr 값만 넣고 STORE zip으로 다시 묶음(`zipStore`, crc32) → 서식·다른 시트 그대로. 칸 순서 `taxRowValues()`. 파일명은 ASCII(`hometax_tax_invoice_YYYY-MM.xlsx`, 한글명은 일부 브라우저에서 'download'가 됨)
- 표 `tax_invoices`(`db/add_tax_invoices.sql`): kind 01일반/02영세율, write_date(=작성일자, inv_month), buyer jsonb, items jsonb(≤4: day,name,spec,qty,unit_price,supply,tax,note), receipt_type 01영수/02청구, order_ids uuid[], status draft|issued, exported_at. 공급자 정보는 `app_settings` key `tax_supplier`(업태·종목·이메일은 대표님 입력 필요). 거래처에 `biz_type`·`biz_item`·`email2` 추가
- API: `api/oem/orders.js?type=tax` → `utils/taxInvoices.js` (함수 개수 그대로 11개). GET month= / POST / PUT id= / DELETE id= / action=exported|issued|unissue|supplier
- 흐름: 미발행 OEM 주문(invoice_issued=false, 제안·견적·취소 제외; 납품완료 먼저, 기한=공급한 달 다음 달 10일 지나면 빨강) → [작성] = 거래처·품목 자동(주문 여러 개 합치기 가능, 외화면 영세율·원화 금액 직접 입력, 배송비는 VAT 포함으로 보고 '운송비' 줄) → [홈택스 엑셀 받기] → 홈택스 일괄발급 → [발행완료 처리] = 계산서 issued + 연결 주문 invoice_issued=true(invoice_dt=작성일자). 사업자번호 체크섬 검사(`bizNoValid`)

### 대시보드 · 데이터 메모 (2026-11-26)
- (2026-12-03) **OEM 매출은 어디서나 VAT 포함(공급가액+부가세, 배송비 제외)** — 대시보드·OEM 탭 '매출' 카드·거래처 이달 금액·주문 목록 금액 모두 같은 기준(대표님 결정). 화면 `oemSales(o)`, 서버 `api/data` yearAmount/monthAmount. 거래처 월 목표도 VAT 포함으로 비교
- 대시보드(`GET /api/data?type=dashboard`) 금액은 모두 VAT 포함: 쇼핑몰 결제금액(취소·반품 제외) / 쿠팡 로켓 입고금액 / OEM 공급가+VAT(견적서발행·취소 제외). 연도·월은 주문일(로켓은 입고예정일) 기준
- OEM 과거 데이터 32건은 일괄 입력 때 주문일이 11월로 들어가 있어 **1~11월에 균등 분산**함(대표님 요청, 총액 동일). 원래 날짜는 DB 표 `oem_orders_dt_backup_20261126`. 이후 주문은 실제 주문일 그대로
- 네이버 과거 주문: 쇼핑몰 탭 "네이버 과거 주문 가져오기" → `POST /api/sync {backfill_from}` 가 하루씩 약 35초 처리 후 `next`를 돌려주고 화면이 이어서 호출

### 알려진 함정
- `vercel.json`은 **zero-config**(`outputDirectory: frontend`, `api/`는 자동 함수). 예전 `builds/routes` 방식은 `/api/*`가 404였음
- 다른 도메인에서 API를 호출하면 CORS로 막힘 (같은 도메인 `/api/...`로 호출할 것)
- 로컬 테스트: `npm install` 후 `node -e "require('./sync/scheduler')"`는 NODE_ENV≠production이면 15분 타이머를 켜서 종료되지 않음(정상)
- 과거 GitHub 웹 업로드로 파일명/내용이 뒤바뀐 사고가 있었음 → 웹 업로드 대신 git 사용
- `shipments.order_id`에는 UNIQUE가 없어 `upsert(onConflict:'order_id')`가 실패함 → `api/shipments/bulk.js`는 조회 후 update/insert
- `oem_orders.status` 값 규칙(프론트 `OEM_STATUS`/`OEM_FLOW`): `quoted`(견적서발행, 견적서 저장 시 자동 생성) → `received`(주문접수) → `sample`(샘플진행중) → `production`(메인진행중) → `factory, china, sea, customs, cleared`(= 주문관리의 '출고중', 해운 세부 단계) → `delivered`(납품완료) → `settled`(정산완료), `cancelled`. 주문관리 드롭다운과 해운진행 타임라인이 같은 값을 써서 자동 연동. quoted→진행으로 바뀌면 연결된 견적서가 confirmed. 단계별 날짜 이력 테이블은 아직 없음
- 견적서 상태: `draft | sent | confirmed`
- (2026-12-01) **OEM 제안서**: 표 `oem_proposals`·`oem_proposal_items`(제품당 features 긴 글 + photos jsonb [{url,path}] 최대 6장), 사진은 Supabase Storage 공개 버킷 `oem-proposals`(`db/add_oem_proposals.sql`). API는 `api/oem/quotes.js?type=proposal`(로직 `utils/oemProposals.js`, 함수 개수 그대로 11개): 저장·수정·상태·삭제, `action=photo`(화면에서 긴 변 1600px JPEG로 줄여 1장씩), `action=adopt`(품목은 그대로, 채택 창에서 고친 수량·단가 `{items:[{quantity,unit_price}]}`로 견적서 생성 → 같은 주문을 quoted로 + 주문 금액·품목도 맞춤. 제안서 원래 수량은 그대로 둠. 제안서 품목 수량 기본값 1). 제안서 저장 시 주문관리에 **`proposed`(제안단계)** 주문 생성 — 상태 흐름 맨 앞. 채택해 만든 견적서를 지우면 주문은 삭제 대신 proposed로, 제안서는 sent로 되돌림
- 제안서 PDF는 '내용 맞춤'(`renderProposalPages`): 표지 다음에 제품을 이어 배치(제품은 쪽을 넘겨 자르지 않음), 특징 칸은 글 길이만큼. **사진은 정사각형 칸에 한 줄 2장, 잘리지 않게(contain)** — 한 변 최대 88.5mm, 쪽에 안 들어가면 50mm까지 줄임(2026-12-01 대표님 요청). 표지에 제품이 못 들어가면 '제안 제품 한눈에 보기'(대표 사진, 정사각형)로 채움. 보내기 창: PDF·쪽별 JPG를 미리 만들고 카카오톡/위챗(휴대폰 공유 창)·저장 선택
- (2026-12-01) **OEM 통화**: 제안서·견적서·OEM 주문에 `currency`(KRW|USD|CNY, 기본 KRW, `db/add_oem_currency.sql`). **KRW만 부가세 10%**, USD·CNY는 vat_amount=0·소수점 2자리(금액 칸 NUMERIC(14,2)). 규칙은 서버 `utils/money.js` / 화면 `CUR`·`money()`·`hasVat()`. 채택 시 제안서 통화가 견적서·주문으로 그대로. 대시보드·OEM 매출 합계는 **원화 주문만**(환율 변환 없음). 견적서 PDF 템플릿은 `{{total_label}} {{grand_display}} {{cur_unit}} {{vat_row}} {{final_label}}` 자리표시자 사용
- 견적서·제안서 PDF 모두 **웹 글꼴 안 씀**(기기 한글 글꼴) — html2canvas가 구글 폰트 로딩 전에 그리면 띄어쓰기가 사라짐 (2026-12-01 수정)
- (2026-12-01) OEM 세금계산서: `oem_orders.invoice_issued`(기본 false)·`invoice_dt` (`db/add_oem_invoice.sql`). 주문관리 모든 주문에 [발행전|발행완료] 버튼 → `PATCH /api/oem/orders?id= {invoice_issued}`. 필터 '계산서 발행전'은 견적서발행·취소 제외

---

## 기술 스택

```
Frontend:  순수 HTML/CSS/JS (단일 파일, 프레임워크 없음)
Backend:   Node.js + Express (권장) 또는 Python FastAPI
Database:  PostgreSQL (Supabase 호스팅)
배포:      Vercel (프론트) + Supabase (DB)
PDF:       wkhtmltopdf (서버) 또는 puppeteer
Excel:     xlsx 라이브러리 (Node.js)
```

---

## 로그인 계정

| 아이디 | 권한 |
|--------|------|
| admin | 대표 관리자 (owner) |
| manager | 운영 매니저 (manager) |

> 비밀번호는 `admin_users` 테이블에 bcrypt 해시로만 저장된다 (`db/seed_admin_users.sql` 참고).
> 로그인은 `POST /api/auth/login` → JWT. 문서/코드에 평문 비밀번호를 적지 말 것.
> 초기 비밀번호는 로그인 후 반드시 변경한다.

---

## 디렉토리 구조

```
semmokorea/
├── CLAUDE.md                  ← 이 파일
├── vercel.json                ← zero-config + 일 1회 크론
├── package.json
├── api/                       ← Vercel 서버리스 함수 (배포됨)
│   ├── auth/login.js
│   ├── orders/index.js
│   ├── sync/index.js
│   ├── shipments/bulk.js
│   └── cron/sync.js
├── sync/                      ← 플랫폼별 수집/배송처리 모듈
│   ├── naver.js  coupang.js  ably.js  zigzag.js  scheduler.js
├── utils/                     ← supabase.js, auth.js
├── frontend/                  ← index.html(메인), admin_v2.html(참고), quote_template.html
├── backend/api/               ← 이전 Express 구현 (배포 안 됨, 정리 대상)
├── db/                        ← schema.sql, add_sync_logs.sql, seed_admin_users.sql
├── assets/                    ← stamp_semockorea.png
└── docs/                      ← FEATURES / API_SPEC / INVOICE_COLUMNS / DEPLOYMENT
```

---

## Claude Code 작업 시작 방법

### 1단계: Supabase 연동부터 시작

```bash
# 패키지 초기화
npm init -y
npm install @supabase/supabase-js express cors dotenv xlsx
```

`.env` 파일 생성:
```
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_KEY=your-service-key
PORT=3000
```

### 2단계: 추천 작업 순서

1. `backend/api/auth.js` — 로그인 API (bcrypt + JWT)
2. `backend/api/orders.js` — 주문 CRUD API
3. `backend/api/invoice.js` — 에이블리 57컬럼 엑셀 생성
4. `backend/api/quote-pdf.js` — 견적서 PDF 생성
5. `backend/api/sync/` — 플랫폼별 API 수집 스케줄러

### 3단계: 프론트엔드 API 연동

`frontend/index.html` 상단에 환경변수 추가:
```javascript
const API_BASE = 'https://your-api.vercel.app/api';
const SUPABASE_URL = 'https://your-project.supabase.co';
const SUPABASE_KEY = 'your-anon-key';
```

---

## 주요 비즈니스 규칙

### 쇼핑몰 운영
- 플랫폼: 네이버 스마트스토어, 쿠팡, 에이블리, 지그재그
- 주문 수집: 각 플랫폼 API 자동 수집 (15분 간격 권장)
- 택배사: CJ대한통운 (기본)
- 송장 양식: 에이블리 57컬럼 (사용자 직접 제작 양식)
- 컬럼 매핑: DB `invoice_column_mappings` 테이블에 저장됨

### OEM 사업
- 거래 방식: 국내 B2B 도매 납품
- 배송 경로: 중국 공장 → 해운 → 한국 통관 → 거래처 납품
- 해운 진행 6단계:
  1. 공장 출고 준비중
  2. 중국 물류 대기중
  3. 한국 운송중 (해운)
  4. 통관중
  5. 통관 완료
  6. 고객 출고 완료
- 견적서: 최대 10개 품목, VAT 10% 자동 계산, PDF + 직인 포함

### 색 · 로고 (2026-12-01)
- (2026-12-02) 시스템 이름은 **세모코리아 ERP** (탭 제목·로그인·홈 화면 앱 이름 '세모 ERP'. 상단바에는 ERP 표시 없음 — 2026-12-02 대표님 요청으로 뺌)
- 화면·문서 색은 **원래 초록(#1A6B3C) 유지** — 로고 색(#81131D 와인)으로 바꿔 봤다가 대표님이 "보기 편하게 원래 색으로, 로고만" 요청해 되돌림. 색은 바꾸지 말 것
- **예외: 거래명세서(`frontend/statement_template.html`)는 와인색(#81131D) 유지** — 다른 세션(PR #11)에서 바꾼 것을 대표님이 2026-12-02 "그대로 둬"라고 결정. 초록으로 되돌리지 말 것
- 로고 파일(투명 배경, 대표님이 보낸 원본 536×414 PNG에서 잘라 3배 확대): `frontend/logo_semokorea(_white).png` = SEMO KOREA 글자만(상단바·제안서 2쪽 머리), `logo_semokorea_full(_white).png` = '중국 무역의 중심' 문구 포함(로그인=원래 로고 색, 견적서/제안서 표지 머리=흰색), `logo_mark.png` = 큰 S 마크 → 앱 아이콘(초록 바탕 + 흰 마크)
- 더 큰 원본(AI·SVG)을 받으면 같은 이름으로 교체

### 견적서 PDF 구성
- 공급자: 세모코리아
- 사업자: 131-72-00034
- 대표: 김현석
- 연락처: 010-9959-8982
- 주소: 경기도 김포시 김포한강10로133번길 107
- 직인: `assets/stamp_semockorea.png` (빨간색 원형 직인)
- 생성 방식: HTML 템플릿 → wkhtmltopdf 변환

---

## 참고: 에이블리 57컬럼 순서 (송장 양식)

`docs/INVOICE_COLUMNS.md` 참고
