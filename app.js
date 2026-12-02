'use strict';
/* TabiLog v2.31 - 旅行計画・管理アプリ（ログイン必須・サーバー保存）
   仕様: 旅行CRUD / 予定と移動の分離 / 時刻の自動計算（手動時刻は保護）/
         費用・予算集計 / 持ち物チェック / 宿泊 / 天気 / 印刷 /
         Google Maps連携（サーバー経由） / 共有 / 通知 / 遅延時の調整提案 / 航空便情報 */
const TRANSPORTS = ['電車', '車', 'バス', '飛行機', '徒歩', '自転車'];
const CATEGORIES = ['交通費', '宿泊費', '食費', '施設・観光費', 'その他'];
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
/* 予定（stay）のジャンル。未設定の既存予定は「その他」扱い */
const GENRES = [
  { id: '観光', icon: 'camera' },
  { id: '食事', icon: 'fork' },
  { id: '宿泊', icon: 'bed' },
  { id: '買い物', icon: 'bag' },
  { id: '体験', icon: 'star' },
  { id: 'その他', icon: 'pin' }
];
function genreOf(it) { return (it && GENRES.some(g => g.id === it.genre)) ? it.genre : 'その他'; }
function genreIcon(it) { const g = GENRES.find(x => x.id === genreOf(it)); return g ? g.icon : 'pin'; }

/* ---------- ユーティリティ ---------- */
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
/* v2.27：onclick の JS 文字列リテラル内に埋める値専用のエスケープ。
   esc() の &#39; は属性値のデコードで ' に戻り JS 文字列を抜けられるため、こちらを使う */
function jsstr(s) { return String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '\\n'); }
function yen(n) { n = Number(n || 0); return (n < 0 ? '-¥' : '¥') + Math.abs(n).toLocaleString('ja-JP'); }
/* v2.27：金額入力のパース。「1,000」のようなカンマ区切りを許容し、数字以外は null を返す */
function parseMoney(s) { const v = String(s == null ? '' : s).replace(/[,\s¥円]/g, ''); if (v === '') return ''; return /^\d+$/.test(v) ? v : null; }
/* v2.27：URL の正規化。スキームなしのドメインらしい入力には https:// を補う */
function normUrl(s) { s = String(s || '').trim(); if (!s) return ''; if (/^https?:\/\//i.test(s)) return s; if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s)) return 'https://' + s; return s; }
function todayStr() { return toStr(new Date()); }
function toStr(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function parseDate(s) { const p = String(s || '').split('-').map(Number); return new Date(p[0] || 1970, (p[1] || 1) - 1, p[2] || 1); }
function addDays(s, n) { const d = parseDate(s); d.setDate(d.getDate() + n); return toStr(d); }
function diffDays(a, b) { return Math.round((parseDate(b) - parseDate(a)) / 86400000); }
function fmtDate(s) { if (!s) return ''; const d = parseDate(s); return (d.getMonth() + 1) + '月' + d.getDate() + '日（' + WEEK[d.getDay()] + '）'; }
function fmtMin(m) { if (m == null || isNaN(m)) return '--:--'; m = Math.round(m); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'); }
function timeToMin(t) { if (!t) return null; const p = String(t).split(':').map(Number); if (isNaN(p[0])) return null; return p[0] * 60 + (p[1] || 0); }
function minToTime(m) { if (m == null) return ''; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }
function mapsSearchUrl(q) { return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q); }
function mapsDirUrl(places) {
  if (!places.length) return '#';
  let u = 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(places[0]) + '&destination=' + encodeURIComponent(places[places.length - 1]) + '&travelmode=transit';
  if (places.length > 2) u += '&waypoints=' + encodeURIComponent(places.slice(1, -1).join('|'));
  return u;
}
function validEmail(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim()); }

/* ---------- アイコン（単色の線画SVG） ---------- */
const ICON_PATHS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V21h13V9.5"/><path d="M9.5 21v-6h5v6"/>',
  map: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Z"/><path d="M9 4v14"/><path d="M15 6v14"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5Z"/>',
  bag: '<rect x="3.5" y="7.5" width="17" height="12.5" rx="2"/><path d="M9 7.5V6a3 3 0 0 1 6 0v1.5"/><path d="M3.5 12.5h17"/>',
  sliders: '<path d="M5 7h14M5 12h14M5 17h14"/><circle cx="9" cy="7" r="2" fill="#fff"/><circle cx="15" cy="12" r="2" fill="#fff"/><circle cx="8" cy="17" r="2" fill="#fff"/>',
  chevL: '<path d="m14.5 5.5-6.5 6.5 6.5 6.5"/>',
  chevR: '<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>',
  chevU: '<path d="m5.5 14.5 6.5-6.5 6.5 6.5"/>',
  chevD: '<path d="m5.5 9.5 6.5 6.5 6.5-6.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  camera: '<rect x="3" y="7" width="18" height="13" rx="2.5"/><circle cx="12" cy="13.5" r="3.6"/><path d="M8.5 7 10 4h4l1.5 3"/>',
  fork: '<path d="M7 3v7a2 2 0 0 0 2 2v9"/><path d="M7 3v4M11 3v4"/><path d="M11 3v7a2 2 0 0 1-2 2"/><path d="M17.5 3c-1.8 1.6-2.6 4-2.6 6.4 0 1.7 1 2.6 2.6 2.6v9"/><path d="M17.5 3v9"/>',
  bed: '<path d="M3 18v-7"/><path d="M3 14h18v4"/><path d="M3 16h18"/><path d="M6.5 11.5a1.8 1.8 0 1 0 0-.01"/><path d="M11 13.5h6.5a3.5 3.5 0 0 1 3.5 3.5"/>',
  star: '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9Z"/>',
  pin: '<path d="M12 21s-6.8-5.6-6.8-11A6.8 6.8 0 0 1 12 3.2 6.8 6.8 0 0 1 18.8 10c0 5.4-6.8 11-6.8 11Z"/><circle cx="12" cy="10" r="2.5"/>',
  link: '<path d="M10.5 13.5a4.2 4.2 0 0 0 6 .4l3-3a4.24 4.24 0 1 0-6-6l-1.5 1.5"/><path d="M13.5 10.5a4.2 4.2 0 0 0-6-.4l-3 3a4.24 4.24 0 1 0 6 6l1.5-1.5"/>',
  copy: '<rect x="9" y="9" width="11.5" height="11.5" rx="2"/><path d="M5.5 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v.5"/>',
  users: '<circle cx="9" cy="8.5" r="3.5"/><path d="M3.5 20c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><path d="M16 5.4a3.5 3.5 0 0 1 0 6.2"/><path d="M17.8 15.4c1.6.8 2.5 2.3 2.8 4.6"/>',
  dots: '<circle cx="12" cy="5" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.6" fill="currentColor" stroke="none"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>'
};
function icon(name, size) {
  const s = size || 22;
  return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICON_PATHS[name] || '') + '</svg>';
}
document.querySelectorAll('.tab-ico[data-icon]').forEach(el => { el.innerHTML = icon(el.getAttribute('data-icon')); });

/* ---------- カバーテーマ（旅行カード／詳細の帯） ----------
   cover は旅行オブジェクト直下のプロパティとして扱い、保存時は trips の
   data JSON 内に含めて既存の保存フローに乗せる（サーバー変更不要）。
   未設定の旅行は id のハッシュで自動選択されるため、既存データでも壊れない。 */
const COVER_THEMES = [
  { id: 'sora', label: '空' },
  { id: 'umi', label: '海' },
  { id: 'yama', label: '山' },
  { id: 'machi', label: '街' },
  { id: 'onsen', label: '温泉' },
  { id: 'tetsudo', label: '鉄道' }
];
const COVER_ART = {
  sora: '<circle cx="84" cy="22" r="9"/><path d="M84 5v5M84 34v5M67 22h5M96 22h5M72 10l3.5 3.5M96 10l-3.5 3.5"/><path d="M14 56c1-8 9-13 16-10 3-6 12-8 17-3 6-2 13 2 14 8 4 1 6 3 6 6H16c-2 0-2.5-.5-2-1Z"/>',
  umi: '<path d="M6 28c8-8 16-8 24 0s16 8 24 0 16-8 24 0 14 6 20 2"/><path d="M6 47c8-8 16-8 24 0s16 8 24 0 16-8 24 0 14 6 20 2"/><path d="M6 66c8-8 16-8 24 0s16 8 24 0 16-8 24 0 14 6 20 2"/>',
  yama: '<path d="M2 70 36 24l14 19 12-15 32 42Z"/><path d="M36 24l-6 10h12Z"/><circle cx="90" cy="18" r="7"/>',
  machi: '<path d="M14 70V32h16v38"/><path d="M30 70V16h22v54"/><path d="M52 70V38h17v32"/><path d="M20 40h4M20 50h4M38 26h6M38 37h6M38 48h6M58 47h5M58 57h5"/><path d="M76 70V26"/><path d="M70 34h12"/>',
  onsen: '<path d="M32 38c-4-6 4-9 0-15M50 38c-4-6 4-9 0-15M68 38c-4-6 4-9 0-15"/><path d="M12 50h80"/><path d="M18 50v5c0 7 5 11 12 11h44c7 0 12-4 12-11v-5"/>',
  tetsudo: '<rect x="28" y="8" width="46" height="44" rx="10"/><path d="M28 33h46"/><circle cx="41" cy="44" r="3"/><circle cx="61" cy="44" r="3"/><path d="M37 52 28 68M65 52l9 16"/><path d="M20 72h62"/>'
};
function coverArt(theme) {
  return '<svg class="cover-art" viewBox="0 0 104 80" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (COVER_ART[theme] || '') + '</svg>';
}
function coverOf(t) {
  if (t && COVER_THEMES.some(x => x.id === t.cover)) return t.cover;
  const s = String((t && t.id) || (t && t.name) || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return COVER_THEMES[h % COVER_THEMES.length].id;
}

/* ---------- 状態 ---------- */
const TOKEN_LS = 'tabilog_token';
const USER_LS = 'tabilog_user';
const SELECTED_TRIP_LS = 'tabilog_trip';
let authToken = '';
let account = null;
try {
  authToken = localStorage.getItem(TOKEN_LS) || '';
  account = JSON.parse(localStorage.getItem(USER_LS) || 'null');
} catch (e) { authToken = ''; account = null; }
let trips = [];              /* サーバーから取得した旅行（data を内包） */
let appConfig = { googleEnabled: false, mapsEnabled: false, flightsEnabled: false, transitEnabled: false, yahooEnabled: false, aiEnabled: false };
let membersCache = {};
let state = { tab: 'home', tripId: null, day: null, sub: 'schedule' };
let booted = false;

const view = document.getElementById('view');

/* ---------- トースト ---------- */
let toastTimer = null;
function showToast(msg, long) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.style.display = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.style.display = 'none'; }, long ? 5200 : 3200);
}

/* ---------- モーダル ---------- */
let modalOnClose = null;
let modalSeq = 0;
let calState = null;   /* v2.26：カスタムカレンダーの状態 { id, ym, min, max } */
function openModal(html, onClose) {
  modalSeq++;
  modalOnClose = onClose || null;
  modalSaved = false;
  document.getElementById('modal-root').innerHTML =
    '<div class="modal-bg" onclick="if(event.target===this)closeModal()"><div class="modal">' + html + '</div></div>';
}
function closeModal() {
  if (calState) closeCalendar();   /* v2.26：カレンダーが開いたまま編集モーダルだけ閉じないように */
  if (modalOnClose) { const f = modalOnClose; modalOnClose = null; f(); }
  document.getElementById('modal-root').innerHTML = '';
  /* v2.27：保存競合が残っていれば、モーダルが閉じたタイミングで解決モーダルを出す */
  const cid = Object.keys(pendingConflicts)[0];
  if (cid) setTimeout(() => { const mr = document.getElementById('modal-root'); if (mr && !mr.innerHTML) openConflictModal(cid); }, 60);
}
/* v2.27：Esc と Android の戻るボタンでカレンダー/モーダルを閉じられるようにする */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (calState) { closeCalendar(); return; }
  const mr = document.getElementById('modal-root');
  if (mr && mr.innerHTML) closeModal();
});
try { history.pushState({ tabilog: 1 }, ''); } catch (e) { /* ignore */ }
window.addEventListener('popstate', () => {
  if (calState) { closeCalendar(); try { history.pushState({ tabilog: 1 }, ''); } catch (e) { /* ignore */ } return; }
  const mr = document.getElementById('modal-root');
  if (mr && mr.innerHTML) { closeModal(); try { history.pushState({ tabilog: 1 }, ''); } catch (e) { /* ignore */ } }
});
function modalHead(title) {
  return '<div class="m-head"><h3>' + esc(title) + '</h3><button class="m-close" onclick="closeModal()" aria-label="閉じる">' + icon('x') + '</button></div>';
}
/* 破壊的操作などの確認はすべて画面内モーダルで統一する */
let confirmAction = null;
function confirmModal(opts) {
  confirmAction = opts.onOk || null;
  openModal(modalHead(opts.title || '確認') +
    '<div class="body-text">' + (opts.body || '') + '</div>' +
    '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button>' +
    '<button class="btn' + (opts.danger ? ' danger-text' : '') + '" id="cf-ok" onclick="runConfirm()">' + esc(opts.okLabel || '実行') + '</button></div>');
}
async function runConfirm() {
  const btn = document.getElementById('cf-ok');
  if (btn) btn.disabled = true;
  const f = confirmAction; confirmAction = null;
  const seqAtStart = modalSeq;
  try { if (f) await f(); } finally { if (modalSeq === seqAtStart) closeModal(); }
}
function val(id) { const el = document.getElementById(id); return el ? el.value.trim() : ''; }
function num(id) { const v = parseInt(val(id), 10); return isNaN(v) ? 0 : v; }
function setErr(id, msg) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('show', !!msg);
}
function setFormErr(id, msg) { setErr(id, msg); }
/* v2.21：バリデーションエラー時に、最初のエラー欄へフォーカス（必要ならスクロール）する */
function focusField(id) {
  const el = document.getElementById(id);
  if (!el) return;
  try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { /* ignore */ }
  try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) { /* ignore */ } }
}

/* モーダルの入力下書き。予定/移動の追加（item-new-*）は種別切替の間だけ保持し、
   閉じる・保存したら消す（v2.24：閉じても残る仕様だと「前回の入力が残る」ため）。
   その他のエディタの下書きは従来通り閉じても保持する */
const drafts = {};
let modalSaved = false; /* v2.27：保存成功時は true にして、閉じる際の下書き再捕捉（＝保存した内容の復活）を止める */
function captureDraft(key, ids) {
  if (modalSaved) return;
  const d = {};
  ids.forEach(id => { const el = document.getElementById(id); if (el) d[id] = el.value; });
  drafts[key] = d;
}
function draftVal(key, id, fallback) {
  const d = drafts[key];
  return (d && d[id] != null) ? d[id] : (fallback || '');
}
function clearDraft(key) { delete drafts[key]; }

/* ---------- カスタムカレンダー日付ピッカー（v2.26） ----------
   ネイティブの date ピッカーは範囲外の日付（終了日＜開始日など）も選べてしまうため、
   範囲ペアの日付は自前カレンダーで「選べない日は disabled」に統一する。
   値は従来通り同じ ID の hidden input に保持するので、val()・下書き
   （captureDraft / draftVal）・保存コードは無変更でそのまま動く。
   カレンダーはモーダルとは別のレイヤー（#cal-root、z-index 55）で開くため、
   openModal の差し替えに巻き込まれず、編集モーダルの上に重ねて表示できる。 */
const dateFieldCfg = {};   /* id -> { minFrom: 相方フィールドの id, maxFrom: 同 } */
function regDatePair(startId, endId) {
  dateFieldCfg[startId] = { maxFrom: endId };
  dateFieldCfg[endId] = { minFrom: startId };
}
function dateFieldHtml(id, value) {
  const v = value || '';
  return '<input type="hidden" id="' + id + '" value="' + esc(v) + '">' +
    '<button type="button" class="date-field" id="' + id + '-disp" onclick="openCalendar(\'' + id + '\')">' +
    '<span class="' + (v ? '' : 'df-none') + '">' + (v ? esc(fmtDate(v)) : '未設定') + '</span>' + icon('chevD', 18) + '</button>';
}
function syncDateField(id) {
  const disp = document.getElementById(id + '-disp');
  if (!disp) return;
  const span = disp.querySelector('span');
  if (!span) return;
  const v = val(id);
  span.textContent = v ? fmtDate(v) : '未設定';
  span.classList.toggle('df-none', !v);
}
/* calState の宣言はモーダル節（上部）に置く（closeModal から参照するため） */
function openCalendar(id) {
  const cfg = dateFieldCfg[id] || {};
  const min = cfg.minFrom ? val(cfg.minFrom) : '';
  const max = cfg.maxFrom ? val(cfg.maxFrom) : '';
  const base = val(id) || min || max || todayStr();
  calState = { id, ym: base.slice(0, 7), min, max };
  renderCalendar();
}
function closeCalendar() {
  calState = null;
  const root = document.getElementById('cal-root');
  if (root) root.innerHTML = '';
}
function calShiftMonth(dir) {
  if (!calState) return;
  const d = parseDate(calState.ym + '-01');
  d.setMonth(d.getMonth() + dir);
  calState.ym = toStr(d).slice(0, 7);
  renderCalendar();
}
function calPick(ds) {
  if (!calState) return;
  const id = calState.id;
  const el = document.getElementById(id);
  if (el) el.value = ds;
  syncDateField(id);
  closeCalendar();
}
function renderCalendar() {
  if (!calState) return;
  let root = document.getElementById('cal-root');
  if (!root) { root = document.createElement('div'); root.id = 'cal-root'; document.body.appendChild(root); }
  const first = parseDate(calState.ym + '-01');
  const y = first.getFullYear(), mo = first.getMonth();
  const daysInMonth = new Date(y, mo + 1, 0).getDate();
  const cur = val(calState.id);
  const today = todayStr();
  let cells = '';
  for (let i = 0; i < first.getDay(); i++) cells += '<span class="cal-cell"></span>';
  for (let d = 1; d <= daysInMonth; d++) {
    const ds = calState.ym + '-' + String(d).padStart(2, '0');
    const dis = (calState.min && ds < calState.min) || (calState.max && ds > calState.max);
    if (dis) cells += '<button type="button" class="cal-day dis" disabled>' + d + '</button>';
    else cells += '<button type="button" class="cal-day' + (ds === cur ? ' sel' : '') + (ds === today ? ' today' : '') + '" onclick="calPick(\'' + ds + '\')">' + d + '</button>';
  }
  root.innerHTML =
    '<div class="cal-bg" onclick="if(event.target===this)closeCalendar()"><div class="cal-pop">' +
    '<div class="cal-head"><button type="button" class="cal-nav" onclick="calShiftMonth(-1)" aria-label="前月">' + icon('chevL', 20) + '</button>' +
    '<div class="cal-title">' + y + '年' + (mo + 1) + '月</div>' +
    '<button type="button" class="cal-nav" onclick="calShiftMonth(1)" aria-label="次月">' + icon('chevR', 20) + '</button></div>' +
    '<div class="cal-dow">' + WEEK.map(wd => '<span>' + wd + '</span>').join('') + '</div>' +
    '<div class="cal-grid">' + cells + '</div>' +
    '<div class="cal-foot"><button type="button" class="btn ghost" onclick="calPick(\'\')">クリア（未設定にする）</button>' +
    '<button type="button" class="btn ghost" onclick="closeCalendar()">閉じる</button></div>' +
    '</div></div>';
}

/* ---------- API ---------- */
const DEFAULT_SERVER_URL = 'https://nserver.taila9210d.ts.net/tabilog';
function serverBase() {
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    /* パス公開（/tabilog/ 等）でも同一オリジンの正しいAPIへ届くよう、現在のディレクトリを基準にする */
    /* v2.25：末尾スラッシュなし（/tabilog）で開いても壊れないよう、ファイル名らしい末尾（. を含む）だけを取り除く */
    let p = location.pathname;
    if (!p.endsWith('/')) { const seg = p.slice(p.lastIndexOf('/') + 1); if (seg.includes('.')) p = p.slice(0, p.lastIndexOf('/')); }
    return p.replace(/\/$/, '');
  }
  return DEFAULT_SERVER_URL;
}
let sessionExpired = false;
async function apiFetch(path, opts) {
  opts = opts || {};
  const headers = Object.assign({}, opts.headers || {});
  if (opts.body) headers['Content-Type'] = 'application/json';
  if (authToken) headers['Authorization'] = 'Bearer ' + authToken;
  const res = await fetch(serverBase() + path, Object.assign({}, opts, { headers }));
  if (res.status === 401 && path.indexOf('/api/auth/login') !== 0 && path.indexOf('/api/auth/register') !== 0) {
    if (!sessionExpired) {
      sessionExpired = true;
      clearAuth();
      showToast('ログインの有効期限が切れました。再度ログインしてください', true);
      renderAuth('login');
    }
  }
  return res;
}
function setAuth(token, user) {
  authToken = token; account = user; sessionExpired = false;
  try { localStorage.setItem(TOKEN_LS, token); localStorage.setItem(USER_LS, JSON.stringify(user)); } catch (e) { /* ignore */ }
  document.body.classList.remove('noauth');
}
function clearAuth() {
  authToken = ''; account = null; membersCache = {}; trips = [];
  state.tripId = null;
  try { localStorage.removeItem(TOKEN_LS); localStorage.removeItem(USER_LS); localStorage.removeItem(SELECTED_TRIP_LS); } catch (e) { /* ignore */ }
  document.body.classList.add('noauth');
}

/* ---------- 保存状態の表示 ---------- */
const lastPushed = {};
const pushTimers = {};
let saveState = 'idle'; /* idle | saving | saved | error */
let saveErrorTripIds = [];
function setSaveState(st, errIds) {
  saveState = st;
  if (errIds) saveErrorTripIds = errIds;
  const el = document.getElementById('save-status');
  if (!el) return;
  if (!account || st === 'idle') { el.style.display = 'none'; return; }
  el.style.display = '';
  if (st === 'saving') el.innerHTML = '<span>保存中…</span>';
  else if (st === 'saved') el.innerHTML = '<span>保存済み</span>';
  else if (st === 'error') el.innerHTML = '<span>保存に失敗しました</span><button class="retry" onclick="retrySave()">再試行</button>';
}
let savedFadeTimer = null;
function markSaved() {
  setSaveState('saved');
  clearTimeout(savedFadeTimer);
  savedFadeTimer = setTimeout(() => { if (saveState === 'saved') setSaveState('idle'); }, 3000);
}
function buildTripPayload(t) {
  const data = {
    items: t.data.items || [], expenses: t.data.expenses || [],
    packing: t.data.packing || [], accommodations: t.data.accommodations || [],
    candidates: t.data.candidates || [], bookings: t.data.bookings || [],
    dayInfo: (t.data.dayInfo && typeof t.data.dayInfo === 'object' && !Array.isArray(t.data.dayInfo)) ? t.data.dayInfo : {},
    albumUrl: t.data.albumUrl || '',
    delayUndo: t.data.delayUndo || null
  };
  /* cover は旅行オブジェクト直下のプロパティ。保存時は data 内に含めて既存フローに乗せる */
  if (t.cover && COVER_THEMES.some(x => x.id === t.cover)) data.cover = t.cover;
  return {
    name: t.name || '', destination: t.destination || '', start: t.start || '', end: t.end || '',
    budget: t.budget || 0, memo: t.memo || '',
    data: data
  };
}
/* 編集後に呼ぶ。変更のあった旅行を2秒デバウンスでPUT保存する */
function save() {
  trips.forEach(t => {
    if (!canEditTrip(t)) return;
    if (lastPushed[t.id] !== JSON.stringify(buildTripPayload(t))) schedulePush(t);
  });
}
function schedulePush(t) {
  setSaveState('saving');
  clearTimeout(pushTimers[t.id]);
  pushTimers[t.id] = setTimeout(() => pushTrip(t), 2000);
}
async function pushTrip(t, keepalive) {
  if (!getTrip(t.id)) return; /* 削除済みの旅行は保存しない */
  const payload = buildTripPayload(t);
  const key = JSON.stringify(payload);
  if (lastPushed[t.id] === key) { if (saveState === 'saving') markSaved(); return; }
  setSaveState('saving');
  try {
    const body = Object.assign({}, payload, { baseUpdatedAt: t.serverUpdatedAt || 0 });
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id), { method: 'PUT', body: JSON.stringify(body), keepalive: !!keepalive });
    if (res.status === 409) {
      const b = await res.json().catch(() => ({}));
      if (b.trip) {
        /* v2.27：黙ってサーバー版に置き換えず、競合として保持してユーザーに選ばせる */
        if (!pendingConflicts[t.id]) {
          pendingConflicts[t.id] = { server: normalizeTrip(b.trip) };
          setSaveState('error', [t.id]);
          openConflictModal(t.id);
        }
      } else {
        /* v2.27：サーバー版が取れない競合は「保存中…」のままにせず、再試行できる状態にする */
        setSaveState('error', [t.id]);
      }
      return;
    }
    if (res.ok) {
      const st = await res.json();
      t.serverUpdatedAt = st.updatedAt; t.updatedAt = st.updatedAt; t.memberCount = st.memberCount != null ? st.memberCount : t.memberCount;
      lastPushed[t.id] = key;
      markSaved();
    } else if (res.status === 401) {
      /* apiFetch 側で認証画面へ戻している */
    } else if (res.status === 403 || res.status === 404) {
      showToast('保存できませんでした。最新の内容を読み込みます', true);
      await fetchTrips().catch(() => {});
      rerender();
    } else {
      setSaveState('error', [t.id]);
    }
  } catch (e) {
    setSaveState('error', [t.id]);
  }
}
function retrySave() {
  const ids = saveErrorTripIds.length ? saveErrorTripIds : trips.map(t => t.id);
  setSaveState('saving');
  ids.forEach(id => { const t = getTrip(id); if (t && canEditTrip(t)) pushTrip(t); });
}
/* v2.27：保存競合（409）の保持と解決。ローカルの編集を黙って捨てない */
const pendingConflicts = {};
function openConflictModal(tripId) {
  const t = getTrip(tripId); if (!t) return;
  const mr = document.getElementById('modal-root');
  if (mr && mr.innerHTML) { showToast('他の端末で更新された旅行があります。いまの画面を閉じると確認できます', true); return; }
  openModal(modalHead('保存の競合') +
    '<div class="body-text"><p>「' + esc(t.name || '旅行') + '」は、他の端末（または他のメンバー）によってサーバー側で更新されていました。</p><p>あなたの未保存の編集をどうしますか？</p></div>' +
    '<div class="actions"><button class="btn ghost" onclick="resolveConflict(\'' + jsstr(tripId) + '\',\'server\')">サーバーの内容にする</button><button class="btn" onclick="resolveConflict(\'' + jsstr(tripId) + '\',\'mine\')">自分の編集を保存する</button></div>');
}
function resolveConflict(tripId, which) {
  const c = pendingConflicts[tripId]; if (!c) { closeModal(); return; }
  delete pendingConflicts[tripId];
  const t = getTrip(tripId);
  closeModal();
  if (which === 'server') {
    replaceTrip(c.server);
    if (saveState === 'error') markSaved();
    rerender();
    showToast('サーバーの内容を読み込みました');
  } else if (t) {
    t.serverUpdatedAt = c.server.serverUpdatedAt;
    setSaveState('saving');
    pushTrip(t);
    showToast('自分の編集を上書き保存します');
  }
}
/* v2.27：未保存の変更を即座に送信する（離脱時・再読み込み前） */
async function flushSaves(keepalive) {
  const jobs = [];
  trips.forEach(t => {
    if (!canEditTrip(t)) return;
    if (pendingConflicts[t.id]) return;
    if (lastPushed[t.id] !== JSON.stringify(buildTripPayload(t))) {
      clearTimeout(pushTimers[t.id]);
      jobs.push(pushTrip(t, keepalive));
    }
  });
  await Promise.all(jobs.map(p => p.catch(() => {})));
}
window.addEventListener('pagehide', () => { flushSaves(true); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSaves(true); });
async function fetchTrips() {
  const res = await apiFetch('/api/trips');
  if (!res.ok) throw new Error('fetch trips failed: ' + res.status);
  const body = await res.json();
  trips = (body.trips || []).map(normalizeTrip);
  trips.forEach(t => { lastPushed[t.id] = JSON.stringify(buildTripPayload(t)); });
  resolveSelectedTrip();
}
function normalizeTrip(st) {
  const d = st.data || {};
  const nt = {
    id: st.id, name: st.name || '', destination: st.destination || '',
    start: st.start || '', end: st.end || '', budget: st.budget || 0, memo: st.memo || '',
    cover: (typeof d.cover === 'string' && d.cover) ? d.cover : (st.cover || ''),
    myRole: st.myRole || 'viewer', memberCount: st.memberCount || 0,
    createdAt: st.createdAt || 0, updatedAt: st.updatedAt || 0, serverUpdatedAt: st.updatedAt || 0,
    data: {
      items: Array.isArray(d.items) ? d.items : [],
      expenses: Array.isArray(d.expenses) ? d.expenses : [],
      packing: Array.isArray(d.packing) ? d.packing : [],
      accommodations: Array.isArray(d.accommodations) ? d.accommodations : [],
      candidates: Array.isArray(d.candidates) ? d.candidates : [],
      bookings: Array.isArray(d.bookings) ? d.bookings : [],
      dayInfo: (d.dayInfo && typeof d.dayInfo === 'object' && !Array.isArray(d.dayInfo)) ? d.dayInfo : {},
      albumUrl: typeof d.albumUrl === 'string' ? d.albumUrl : '',
      delayUndo: (d.delayUndo && typeof d.delayUndo === 'object' && Array.isArray(d.delayUndo.changes)) ? d.delayUndo : null
    }
  };
  /* v2.27：インポート等で混入した不正な id・文字列の数値を正規化する（onclick 埋め込みと innerHTML の安全対策） */
  ['items', 'expenses', 'packing', 'accommodations', 'candidates', 'bookings'].forEach(k => {
    nt.data[k].forEach(x => {
      if (!x || typeof x !== 'object') return;
      if (typeof x.id !== 'string' || !/^[\w-]+$/.test(x.id)) x.id = uid();
      ['cost', 'stayMin', 'travelMin', 'amount', 'distanceKm', 'durationMin'].forEach(f => { if (x[f] != null && typeof x[f] !== 'number') x[f] = Number(x[f]) || 0; });
    });
  });
  return nt;
}
function replaceTrip(nt) {
  const i = trips.findIndex(t => t.id === nt.id);
  if (i >= 0) trips[i] = nt; else trips.push(nt);
  lastPushed[nt.id] = JSON.stringify(buildTripPayload(nt));
}

/* ---------- 選択中の旅行（計画タブ） ---------- */
function persistSelectedTrip() {
  try {
    if (state.tripId) localStorage.setItem(SELECTED_TRIP_LS, state.tripId);
    else localStorage.removeItem(SELECTED_TRIP_LS);
  } catch (e) { /* ignore */ }
}
function selectTrip(id) {
  state.tripId = id || null;
  persistSelectedTrip();
}
/* 選択中の旅行がなければ、保存済みの選択→直近のこれからの旅行→最終更新の旅行の順で決める */
function resolveSelectedTrip() {
  if (state.tripId && getTrip(state.tripId)) { persistSelectedTrip(); return; }
  let saved = '';
  try { saved = localStorage.getItem(SELECTED_TRIP_LS) || ''; } catch (e) { /* ignore */ }
  if (saved && getTrip(saved)) { state.tripId = saved; return; }
  const today = todayStr();
  const upcoming = trips.filter(t => t.end && t.end >= today).sort((a, b) => (a.start < b.start ? -1 : 1));
  const def = upcoming[0] || trips.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
  state.tripId = def ? def.id : null;
  persistSelectedTrip();
}

/* ---------- ドメインヘルパー ---------- */
function getTrip(id) { return trips.find(t => t.id === id) || null; }
function tripRoleOf(t) { return t ? (t.myRole || 'viewer') : 'viewer'; }
function canEditTrip(t) { const r = tripRoleOf(t); return r === 'owner' || r === 'admin' || r === 'editor'; }
function guardEdit(trip) {
  if (trip && !canEditTrip(trip)) { showToast('閲覧専用のため編集できません'); return false; }
  return true;
}
function roleLabel(r) { return { owner: 'オーナー', admin: '管理者', editor: '編集者', viewer: '閲覧者' }[r] || r; }
function tripDays(trip) {
  const out = []; if (!trip || !trip.start || !trip.end) return out;
  let cur = trip.start, guard = 0;
  while (cur <= trip.end && guard++ < 366) { out.push(cur); cur = addDays(cur, 1); }
  return out;
}
function dayItems(trip, date) { return trip.data.items.filter(i => i.date === date); }
/* 時刻チェーン計算: 先頭は手動時刻か既定9:00から開始。
   予定=到着+滞在で出発、移動=出発+所要で到着。手動時刻がある項目はそこで再アンカーする。 */
function computeDay(trip, date) {
  const items = dayItems(trip, date);
  let cursor = null;
  return items.map(it => {
    const start = (it.startMin != null) ? it.startMin : (cursor != null ? cursor : 540);
    const end = it.kind === 'move' ? start + (Number(it.travelMin) || 0) : start + (Number(it.stayMin) || 0);
    cursor = end;
    return Object.assign({}, it, { _start: start, _end: end });
  });
}
function tripItemsCost(trip) { return trip.data.items.reduce((s, i) => s + (Number(i.cost) || 0), 0); }
function tripTotalCost(trip) { return tripItemsCost(trip) + trip.data.expenses.reduce((s, e) => s + (Number(e.amount) || 0), 0); }
function tripCostByCategory(trip) {
  const m = {};
  trip.data.items.forEach(i => { const c = i.category || 'その他'; m[c] = (m[c] || 0) + (Number(i.cost) || 0); });
  trip.data.expenses.forEach(e => { const c = e.category || 'その他'; m[c] = (m[c] || 0) + (Number(e.amount) || 0); });
  return m;
}

/* ---------- 割り勘・精算 ---------- */
/* 支払った人の候補：自分のニックネーム＋メンバー名＋既に使われている名前 */
function payerCandidates(t) {
  const names = [];
  const push = n => { n = String(n || '').trim(); if (n && names.indexOf(n) < 0) names.push(n); };
  if (account) push(account.nickname);
  (membersCache[t.id] || []).forEach(m => push(m.nickname));
  t.data.expenses.forEach(e => push(e.payer));
  t.data.items.forEach(i => push(i.payer));
  return names;
}
/* 追加者スタンプ（簡易の更新履歴）：items / expenses / candidates / bookings に付ける */
function stampEntry(obj, isNew) {
  if (!obj) return obj;
  if (account) obj.byName = account.nickname || '';
  const now = Date.now();
  obj.stampAt = now;
  obj.updatedAt = now;
  obj.stampAct = isNew ? '追加' : '編集';
  return obj;
}
/* 共有されている旅行か（同行者がいるか）。メンバー未取得時は memberCount（オーナー以外の人数）で代用 */
function isSharedTrip(t) {
  const ms = membersCache[t.id];
  if (Array.isArray(ms)) return ms.length >= 2;
  return (t.memberCount || 0) >= 1;
}
/* 日ごとの付随情報（代替案メモ・思い出メモ）。未設定の日は空オブジェクト */
function dayInfoOf(t, date) {
  const di = (t && t.data && t.data.dayInfo && date) ? t.data.dayInfo[date] : null;
  return (di && typeof di === 'object' && !Array.isArray(di)) ? di : {};
}
/* 精算の計算。割り勘対象（split===true）のうち payer 未設定のものは含めず件数と金額だけ返す */
function calcSettlement(t) {
  const swOf = x => (Array.isArray(x.splitWith) ? x.splitWith.map(s => String(s || '').trim()).filter(Boolean) : []);
  const entries = [];
  t.data.expenses.forEach(e => { if (e.split) entries.push({ label: e.title || e.category || '費用', payer: String(e.payer || '').trim(), amount: Number(e.amount) || 0, splitWith: swOf(e) }); });
  t.data.items.forEach(i => { if (i.split) entries.push({ label: i.title || (i.kind === 'move' ? '移動' : '予定'), payer: String(i.payer || '').trim(), amount: Number(i.cost) || 0, splitWith: swOf(i) }); });
  const targets = entries.filter(e => e.amount > 0);
  const noPayer = targets.filter(e => !e.payer);
  const withPayer = targets.filter(e => e.payer);
  const total = withPayer.reduce((s, e) => s + e.amount, 0);
  /* 参加者：payer として登場した名前＋メンバー（読み込み済みの場合） */
  const people = [];
  const pushP = n => { if (n && people.indexOf(n) < 0) people.push(n); };
  withPayer.forEach(e => { pushP(e.payer); e.splitWith.forEach(pushP); });
  (membersCache[t.id] || []).forEach(m => pushP(String(m.nickname || '').trim()));
  const result = { total, noPayerCount: noPayer.length, noPayerAmount: noPayer.reduce((s, e) => s + e.amount, 0), people, perPerson: 0, transfers: [], restricted: [] };
  if (!total || people.length < 2) return result;
  /* 各費用は、対象が選ばれていればその人たちだけで、なければ参加者全員で等分する。
     支払った人は全額を立て替えとして計上する */
  const paid = {}, owed = {};
  people.forEach(p => { paid[p] = 0; owed[p] = 0; });
  withPayer.forEach(e => {
    paid[e.payer] += e.amount;
    const targets = e.splitWith.length ? e.splitWith : people;
    const share = e.amount / targets.length;
    targets.forEach(p => { owed[p] += share; });
    if (e.splitWith.length) result.restricted.push({ label: e.label, payer: e.payer, amount: e.amount, targets: e.splitWith.slice() });
  });
  result.perPerson = Math.round(total / people.length);
  /* net>0 は受け取る人、net<0 は払う人。円単位に丸め、端数は最大の債務で吸収する */
  const balances = people.map(p => ({ name: p, net: Math.round(paid[p] - owed[p]) }));
  const sumNet = balances.reduce((s, b) => s + b.net, 0);
  if (sumNet !== 0) {
    let target = balances[0];
    balances.forEach(b => { if (Math.abs(b.net) > Math.abs(target.net)) target = b; });
    target.net -= sumNet;
  }
  const debtors = balances.filter(b => b.net < 0).map(b => ({ name: b.name, amt: -b.net })).sort((a, b) => b.amt - a.amt);
  const creditors = balances.filter(b => b.net > 0).map(b => ({ name: b.name, amt: b.net })).sort((a, b) => b.amt - a.amt);
  let di = 0, ci = 0;
  while (di < debtors.length && ci < creditors.length) {
    const pay = Math.min(debtors[di].amt, creditors[ci].amt);
    if (pay > 0) result.transfers.push({ from: debtors[di].name, to: creditors[ci].name, amount: pay });
    debtors[di].amt -= pay; creditors[ci].amt -= pay;
    if (debtors[di].amt <= 0) di++;
    if (creditors[ci].amt <= 0) ci++;
  }
  return result;
}
function settlementHtml(t) {
  const s = calcSettlement(t);
  let h = '<div class="divider" style="margin-top:14px"><h2 class="sec" style="margin-top:0">精算（割り勘）</h2>' +
    /* v2.22：精算に反映するには「支払った人」が必要であることを明示する */
    '<div class="trip-meta">精算に反映するには、各費用で「支払った人」の入力が必要です。</div>';
  if (!s.total) {
    h += '<div class="trip-meta">割り勘対象の費用がありません。費用や予定の費用で「割り勘する」を選ぶと、ここに精算結果が表示されます。</div>';
  } else if (s.people.length < 2) {
    h += '<div class="trip-meta">割り勘の合計は ' + yen(s.total) + ' です。参加者が2人以上になると精算結果が表示されます（支払った人に名前を入れてください）。</div>';
  } else {
    h += '<div class="kv"><span class="k">割り勘の合計</span><span class="v">' + yen(s.total) + '</span></div>' +
      '<div class="kv"><span class="k">1人あたり</span><span class="v">約 ' + yen(s.perPerson) + '（' + s.people.length + '人）</span></div>' + (s.restricted && s.restricted.length ? '<div class="trip-meta">対象者を絞った費用があるため、「1人あたり」は全員で割った場合の目安です。</div>' : '');
    if (s.transfers.length) {
      h += s.transfers.map(tr => '<div class="kv"><span class="k">' + esc(tr.from) + ' → ' + esc(tr.to) + '</span><span class="v">' + yen(tr.amount) + '</span></div>').join('');
    } else {
      h += '<div class="trip-meta">全員の負担がそろっているため、精算は不要です。</div>';
    }
  }
  if (s.restricted && s.restricted.length) {
    h += s.restricted.map(r => '<div class="trip-meta">' + esc(r.label) + ' ' + yen(r.amount) + '（' + esc(r.payer) + '払い／対象：' + r.targets.map(x => esc(x)).join('・') + '）</div>').join('');
  }
  if (s.noPayerCount) {
    h += '<div class="progress-note" style="margin-bottom:0">支払った人が未設定の割り勘対象（' + s.noPayerCount + '件・' + yen(s.noPayerAmount) + '）は精算に含まれていません。</div>';
  }
  return h + '</div>';
}
/* メンバー一覧が未取得なら静かに読み込み、取得できたら詳細を再描画する（精算・候補用） */
const membersLoading = {};
async function ensureMembers(t) {
  if (membersCache[t.id] || membersLoading[t.id] || !authToken) return;
  membersLoading[t.id] = true;
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id) + '/members');
    if (res.ok) {
      const body = await res.json();
      membersCache[t.id] = body.members || [];
      if (state.tripId === t.id && account) renderPlanSoft();
    }
  } catch (e) { /* ignore */ }
  delete membersLoading[t.id];
}

/* ---------- 画面遷移 ---------- */
document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => {
  if (!account) return;
  state.tab = b.dataset.tab; render();
}));
function setTab(tab) { document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab)); }
function rerender() { if (account) render(); }
/* v2.27：非同期完了時の再描画で、入力中の文字を消さないためのガード付き再描画 */
function renderPlanSoft() {
  if (state.tab !== 'plan' || !account) return;
  const a = document.activeElement;
  const view = document.getElementById('view');
  if (a && view && view.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT')) return;
  renderPlan();
}
function renderFab() {
  const root = document.getElementById('fab-root');
  if (!root) return;
  const show = !!account && state.tab === 'home';
  root.innerHTML = show ? '<button class="fab" onclick="openTripEditor(null)" aria-label="旅行を作成">' + icon('plus', 26) + '</button>' : '';
}
function render() {
  if (!account) { renderAuth('login'); return; }
  setTab(state.tab);
  renderFab();
  if (state.tab === 'home') renderHome();
  else if (state.tab === 'plan') renderPlan();
  else if (state.tab === 'settings') renderSettings();
  else if (state.tab === 'inquiries') renderInquiries();
  window.scrollTo(0, 0);
}
function roleTags(t) {
  let s = '';
  if (t.myRole && t.myRole !== 'owner') s += '<span class="tag">共有・' + roleLabel(t.myRole) + '</span>';
  else if ((t.memberCount || 0) > 0) s += '<span class="tag">共有中</span>';
  return s;
}
function fmtShortDate(s) { if (!s) return ''; const d = parseDate(s); return (d.getMonth() + 1) + '/' + d.getDate(); }
function tripCardHtml(t, extra, large) {
  const total = tripTotalCost(t);
  const days = t.start && t.end ? (diffDays(t.start, t.end) + 1) : 0;
  const theme = coverOf(t);
  const badge = (t.start && t.end) ? fmtShortDate(t.start) + ' 〜 ' + fmtShortDate(t.end) : '日程未設定';
  return '<div class="card cover-card tap' + (large ? ' cover-card-lg' : '') + '" onclick="openTrip(\'' + t.id + '\')">' +
    '<div class="cover-band cov-' + theme + '">' + coverArt(theme) +
    '<span class="cover-badge">' + badge + '</span></div>' +
    '<div class="cover-body">' +
    '<div class="trip-name">' + esc(t.name || '無題の旅行') + roleTags(t) + '</div>' +
    '<div class="trip-meta">' + (t.destination ? esc(t.destination) + '<br>' : '') +
    (t.start ? fmtDate(t.start) + ' 〜 ' + fmtDate(t.end) + (days ? '（' + days + '日間）' : '') : '日程未設定') +
    '<br>費用 <span class="cost">' + yen(total) + '</span>' + (t.budget ? ' / 予算 ' + yen(t.budget) : '') + '</div>' +
    (extra || '') +
    '</div></div>';
}
function renderHome() {
  if (!trips.length) {
    view.innerHTML = '<div class="page-title">旅行の計画を立てる</div>' +
      '<p class="page-sub">行き先と日程を決めるところから始まります。予定と移動を並べると、時刻は自動で計算されます。</p>' +
      '<div class="empty" style="padding-top:6px">まだ旅行がありません。<br><button class="btn" onclick="openTripEditor(null)">最初の旅行を作成</button><br><button class="btn ghost" style="margin-top:10px" onclick="createSampleTrip(this)">サンプルで試す</button></div>';
    return;
  }
  const today = todayStr();
  /* 終了日が今日以降（同日に終わる旅行を含む）は「これから」、それ以外は「終わった旅行」 */
  const upcoming = trips.filter(t => !t.end || t.end >= today).sort((a, b) => {
    if (!a.start && !b.start) return (b.updatedAt || 0) - (a.updatedAt || 0);
    if (!a.start) return 1;
    if (!b.start) return -1;
    return a.start < b.start ? -1 : 1;
  });
  const past = trips.filter(t => t.end && t.end < today).sort((a, b) => (a.end < b.end ? 1 : -1));
  const next = upcoming.find(t => t.start) || null;
  let h = '';
  if (next) {
    const d = diffDays(today, next.start);
    const line = d > 0 ? '<div class="countdown-line">出発まで あと' + d + '日</div>' : '<div class="countdown-line">旅行中</div>';
    h += '<h2 class="sec">次の旅行</h2>' + tripCardHtml(next, line, true);
  }
  const rest = upcoming.filter(t => !next || t.id !== next.id);
  if (rest.length) {
    h += '<h2 class="sec">これからの旅行</h2><div class="trip-grid">';
    rest.forEach(t => { h += tripCardHtml(t); });
    h += '</div>';
  }
  if (past.length) {
    h += '<h2 class="sec">終わった旅行</h2><div class="trip-grid">';
    past.forEach(t => { h += tripCardHtml(t); });
    h += '</div>';
  }
  view.innerHTML = h;
}
/* ---------- サンプル旅行 ---------- */
async function createSampleTrip(btn) {
  if (btn) btn.disabled = true;
  /* 直近の土曜日から1泊2日 */
  const now = new Date();
  const add = (6 - now.getDay() + 7) % 7 || 7;
  const d1 = toStr(new Date(now.getFullYear(), now.getMonth(), now.getDate() + add));
  const d2 = addDays(d1, 1);
  const mk = (date, o) => Object.assign({ id: uid(), tripId: '', date }, o);
  const items = [
    mk(d1, { kind: 'move', transport: '電車', title: '小田原 → 箱根湯本（登山電車）', startMin: 9 * 60 + 30, travelMin: 15, cost: 310, category: '交通費', memo: '小田原まではロマンスカーが便利', payer: '', split: false }),
    mk(d1, { kind: 'stay', genre: '観光', title: '箱根湯本駅前を散策', stayMin: 45, cost: 0, category: '施設・観光費', memo: '温泉まんじゅうの試食あり', payer: '', split: false }),
    mk(d1, { kind: 'stay', genre: '食事', title: '湯葉丼の店で昼食', stayMin: 60, cost: 1800, category: '食費', memo: '人気店のため早めの入店がおすすめ', payer: '', split: true }),
    mk(d1, { kind: 'move', transport: 'バス', title: '箱根湯本 → 箱根神社入口', travelMin: 25, cost: 960, category: '交通費', memo: '箱根フリーパスが使える', payer: '', split: false }),
    mk(d1, { kind: 'stay', genre: '観光', title: '箱根神社・芦ノ湖', stayMin: 90, cost: 0, category: '施設・観光費', memo: '平和の鳥居で写真撮影', payer: '', split: false }),
    mk(d1, { kind: 'move', transport: 'バス', title: '箱根神社入口 → 宿', travelMin: 20, cost: 500, category: '交通費', memo: '', payer: '', split: false }),
    mk(d1, { kind: 'stay', genre: '宿泊', title: '旅館にチェックイン・温泉', stayMin: 120, cost: 0, category: '宿泊費', memo: '夕食は18:30から', payer: '', split: false }),
    mk(d2, { kind: 'stay', genre: '食事', title: '旅館で朝食', startMin: 7 * 60 + 30, stayMin: 45, cost: 0, category: '食費', memo: 'チェックアウトは10:00', payer: '', split: false }),
    mk(d2, { kind: 'move', transport: 'バス', title: '宿 → 大涌谷', startMin: 9 * 60, travelMin: 40, cost: 800, category: '交通費', memo: '', payer: '', split: false }),
    mk(d2, { kind: 'stay', genre: '観光', title: '大涌谷', stayMin: 75, cost: 500, category: '施設・観光費', memo: '名物の黒たまご', payer: '', split: true }),
    mk(d2, { kind: 'move', transport: '電車', title: '大涌谷 → 桃源台（ロープウェイ）', travelMin: 30, cost: 0, category: '交通費', memo: 'フリーパスに含まれる', payer: '', split: false }),
    mk(d2, { kind: 'stay', genre: '体験', title: '芦ノ湖 海賊船', stayMin: 40, cost: 1200, category: '施設・観光費', memo: '桃源台港から乗船', payer: '', split: true }),
    mk(d2, { kind: 'stay', genre: '買い物', title: '箱根湯本でお土産', stayMin: 45, cost: 3000, category: 'その他', memo: '寄木細工と温泉まんじゅう', payer: '', split: false }),
    mk(d2, { kind: 'move', transport: '電車', title: '箱根湯本 → 小田原（帰路）', startMin: 16 * 60, travelMin: 15, cost: 310, category: '交通費', memo: '', payer: '', split: false })
  ];
  const payload = {
    name: '箱根 1泊2日（サンプル）', destination: '箱根', start: d1, end: d2, budget: 45000,
    memo: 'サンプルの旅行です。自由に編集・削除できます。',
    data: {
      cover: 'onsen',
      items,
      expenses: [
        { id: uid(), tripId: '', date: d1, title: '宿泊費（1泊2食付き）', amount: 22000, category: '宿泊費', payer: '', split: true },
        { id: uid(), tripId: '', date: d1, title: '箱根フリーパス', amount: 5000, category: '交通費', payer: '', split: true }
      ],
      packing: ['着替え', '下着・靴下', 'タオル', '歯ブラシ', 'スマホ充電器', 'モバイルバッテリー', '折りたたみ傘', '常備薬', 'カメラ'].map(n => ({ id: uid(), tripId: '', name: n, memo: '', category: '', checked: false })),
      accommodations: [
        { id: uid(), tripId: '', name: '箱根湯本の旅館（サンプル）', address: '神奈川県足柄下郡箱根町湯本', checkInDate: d1, checkInTime: '15:00', lastCheckInTime: '18:00', checkOutDate: d2, checkOutTime: '10:00', room: '', memo: '夕食18:30／朝食7:30' }
      ]
    }
  };
  try {
    const res = await apiFetch('/api/trips', { method: 'POST', body: JSON.stringify(payload) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(body.error || 'サンプルを作成できませんでした', true); if (btn) btn.disabled = false; return; }
    const nt = normalizeTrip(body);
    ['items', 'expenses', 'packing', 'accommodations', 'candidates', 'bookings'].forEach(k => nt.data[k].forEach(x => { x.tripId = nt.id; }));
    trips.push(nt);
    lastPushed[nt.id] = JSON.stringify(buildTripPayload(nt));
    openTrip(nt.id);
    showToast('サンプル旅行を作成しました');
  } catch (e) {
    showToast('サーバーに接続できませんでした', true);
    if (btn) btn.disabled = false;
  }
}
function openTrip(id) {
  const changed = state.tripId !== id;
  selectTrip(id);
  state.tab = 'plan';
  if (changed) state.sub = 'schedule';
  const t = getTrip(id); const today = todayStr();
  state.day = (t && t.start && today >= t.start && today <= t.end) ? today : (t ? t.start : null);
  render();
}
/* ---------- 計画タブ ---------- */
function renderPlan() {
  const t = getTrip(state.tripId);
  if (!t) {
    view.innerHTML = '<div class="page-title">計画</div>' +
      '<div class="empty">表示する旅行が選ばれていません。<br>ホームから旅行を選んでください。<br><button class="btn" onclick="state.tab=\'home\';render()">旅行一覧へ</button></div>';
    return;
  }
  const days = tripDays(t);
  if (days.length && !days.includes(state.day)) { const td = todayStr(); state.day = (t.start && td >= t.start && td <= (t.end || t.start)) ? td : days[0]; } /* v2.27：初回表示は「今日」を優先 */
  if (!days.length) state.day = t.start || null;
  const editable = canEditTrip(t);
  const isOwnerTrip = tripRoleOf(t) === 'owner';
  ensureMembers(t);
  const theme = coverOf(t);
  let h = '<div class="cover-wrap"><div class="detail-cover cov-' + theme + '">' + coverArt(theme) +
    '<button class="cover-menu-btn" onclick="togglePlanMenu()" aria-label="旅行のメニュー">' + icon('dots', 20) + '</button>' +
    '<div class="dc-title">' + esc(t.name || '無題の旅行') + roleTags(t) + '</div></div>' +
    '<div id="plan-menu-wrap" style="display:none"><div class="menu-scrim" onclick="closePlanMenu()"></div><div class="plan-menu">' +
    (editable ? '<button onclick="closePlanMenu();openTripEditor(\'' + t.id + '\')">旅行情報を編集</button>' : '') +
    '<button onclick="closePlanMenu();openShareModal(\'' + t.id + '\')">共有</button>' +
    '<button onclick="closePlanMenu();openPrintView(\'' + t.id + '\')">計画表（印刷用）を開く</button>' +
    '<button onclick="closePlanMenu();openAlbumModal()">記録・アルバム</button>' +
    '<button onclick="closePlanMenu();openHistoryModal()">更新履歴</button>' +
    (editable ? '<button onclick="closePlanMenu();openDuplicateModal(\'' + t.id + '\')">複製</button>' : '') +
    (isOwnerTrip ? '<button class="danger" onclick="closePlanMenu();askDeleteTrip(\'' + t.id + '\')">削除</button>' : '') +
    '</div></div></div>';
  /* v2.21：計画タブから直接ほかの旅行へ切り替える導線（ホームに戻らなくてよい） */
  h += '<button class="trip-switch" onclick="openTripPicker()"><span class="ts-label">旅行</span><span class="ts-name">' + esc(t.name || '無題の旅行') + '</span><span class="ts-action">切り替え ' + icon('chevD', 15) + '</span></button>';
  h += '<div class="card plan-info"><div class="kv"><span class="k">目的地</span><span class="v" style="overflow-wrap:anywhere">' + (t.destination ? esc(t.destination) : '未設定') + '</span></div>' +
    '<div class="kv"><span class="k">日程</span><span class="v">' + (t.start ? fmtDate(t.start) + ' 〜 ' + fmtDate(t.end) : '未設定') + '</span></div>' +
    (t.memo ? '<div class="plan-memo">' + esc(t.memo) + '</div>' : '') + '</div>';
  if (!editable) h += '<div class="note-box">この旅行は閲覧専用です。編集はできません。</div>';
  const subs = [['schedule', '日程'], ['costs', '費用・宿'], ['packing', '持ち物'], ['discover', '見つける']];
  h += '<div class="subtabs">' + subs.map(s => '<button class="subtab' + (state.sub === s[0] ? ' active' : '') + '" onclick="setPlanSub(\'' + s[0] + '\')">' + s[1] + '</button>').join('') + '</div>';
  let subHtml = '';
  if (state.sub === 'costs') subHtml = renderPlanCosts(t, editable);
  else if (state.sub === 'packing') subHtml = renderPlanPacking(t);
  else if (state.sub === 'discover') subHtml = renderPlanDiscover(t);
  else subHtml = renderPlanSchedule(t, editable);
  /* サブタブ本文のラッパー（v2.16：PC レイアウトでサブタブごとに幅を変えるため） */
  h += '<div class="plan-body plan-body--' + state.sub + '">' + subHtml + '</div>';
  view.innerHTML = h;
}
/* v2.21：計画タブ内の旅行ピッカー。一覧から選ぶと state.tripId を切り替えて
   そのまま計画タブを再描画する（サブタブの選択は維持する） */
function openTripPicker() {
  const list = trips.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  openModal(modalHead('旅行を切り替える') +
    (list.length
      ? list.map(x => '<button class="picker-row" onclick="switchTripFromPlan(\'' + x.id + '\')">' +
        '<span class="picker-main">' + esc(x.name || '無題の旅行') + (x.id === state.tripId ? '<span class="tag">表示中</span>' : '') + '</span>' +
        '<span class="picker-sub">' + (x.destination ? esc(x.destination) + ' ／ ' : '') + (x.start ? fmtDate(x.start) + ' 〜 ' + fmtDate(x.end) : '日程未設定') + '</span></button>').join('')
      : '<div class="progress-note">旅行がありません</div>') +
    '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button></div>');
}
function switchTripFromPlan(id) {
  closeModal();
  if (!id || id === state.tripId) return;
  selectTrip(id);
  const t = getTrip(id);
  const today = todayStr();
  state.day = (t && t.start && today >= t.start && today <= (t.end || t.start)) ? today : (t ? t.start : null);
  renderPlan();
}
function togglePlanMenu() {
  const w = document.getElementById('plan-menu-wrap');
  if (w) w.style.display = w.style.display === 'none' ? '' : 'none';
}
function closePlanMenu() {
  const w = document.getElementById('plan-menu-wrap');
  if (w) w.style.display = 'none';
}
function setPlanSub(sub) { state.sub = sub; renderPlan(); }

/* ---------- 計画：日程 ---------- */
function wxLineHtml(t) {
  if (!t.destination) return '<button class="wx-line" onclick="openTripEditor(\'' + t.id + '\')"><span>行き先を設定すると天気が表示されます</span><span class="wx-re">編集へ</span></button>';
  if (!t.start || !t.end) return '<button class="wx-line" onclick="openTripEditor(\'' + t.id + '\')"><span>日程を設定すると天気が表示されます</span><span class="wx-re">編集へ</span></button>';
  const w = WX[t.id];
  /* v2.27：目的地・日程が変わっていたらキャッシュは使わない */
  if (!w || w.dest !== t.destination || w.start !== t.start || w.end !== t.end) return '<button class="wx-line" id="wx-line" onclick="fetchWeather(\'' + t.id + '\')"><span>天気：未取得</span><span class="wx-re">タップで取得</span></button>';
  if (w.error) return '<button class="wx-line" id="wx-line" onclick="fetchWeather(\'' + t.id + '\')"><span>天気を取得できませんでした</span><span class="wx-re">タップで再取得</span></button>';
  const d = w.days.find(x => x.date === state.day);
  /* v2.27：選択日の予報がない場合は、別日の天気をその日のものとして出さない */
  if (!d) return '<div class="wx-line" id="wx-line"><span>' + esc(w.placeName || t.destination) + '　' + fmtDate(state.day) + '：予報はまだ出ていません（約16日先まで）</span><button class="wx-re" onclick="fetchWeather(\'' + t.id + '\')">更新</button></div>';
  return '<div class="wx-line" id="wx-line"><span class="wx-main">' + esc(w.placeName || t.destination) + '　' + fmtDate(d.date) + '：' + wxLabel(d.code) + (w.fetchedOn ? '（' + fmtDate(w.fetchedOn) + '取得）' : '') + '</span>' +
    '<span class="wx-vals"><span>' + (d.tmax != null ? Math.round(d.tmax) + '°' : '--') + ' / ' + (d.tmin != null ? Math.round(d.tmin) + '°' : '--') + '</span>' +
    (d.pop != null ? '<span class="wx-pop">降水 ' + d.pop + '%</span>' : '') +
    '<button class="wx-re" onclick="fetchWeather(\'' + t.id + '\')">更新</button></span></div>';
}
function dayToolsHtml(t, editable) {
  const items = state.day ? computeDay(t, state.day) : [];
  const places = items.filter(i => i.kind === 'stay' && i.title).map(i => i.title);
  let btns = '';
  if (places.length >= 2) btns += '<a class="btn ghost small" style="text-decoration:none" target="_blank" rel="noopener" href="' + mapsDirUrl(places) + '">この日のルートを開く</a>';
  else if (places.length === 1) btns += '<a class="btn ghost small" style="text-decoration:none" target="_blank" rel="noopener" href="' + mapsSearchUrl(places[0]) + '">Googleマップで開く</a>';
  if (editable && mapsEnabled() && items.some(i => i.kind === 'move')) btns += '<button class="btn ghost small" onclick="fetchAllMoveDurations()">移動時間をまとめて取得</button>';
  /* v2.21：遅延ボタンは当日以外でも常に表示し、当日でない日は押したときに用途を案内する
     （従来は当日の日付でしか出ず、機能自体に気付けなかった） */
  /* v2.28：旅行中に別の日を見ているときは「今日」へ戻れるようにする */
  const tdStr = todayStr();
  if (t.start && t.end && tdStr >= t.start && tdStr <= t.end && state.day && state.day !== tdStr) btns += '<button class="btn ghost small" onclick="setDay(\'' + tdStr + '\')">今日へ戻る</button>';
  if (editable) btns += '<button class="btn ghost small" onclick="onDelayButton()">遅延を反映</button>';
  return btns ? '<div class="day-tools">' + btns + '</div>' : '';
}
function renderPlanSchedule(t, editable) {
  const days = tripDays(t);
  let h = nextBannerHtml(t);
  if (!days.length) {
    h += '<div class="empty">日程が未設定です。開始日と終了日を設定すると、予定を追加できるようになります。</div>';
    if (editable) h += '<button class="btn block" style="margin-top:4px" onclick="openTripEditor(\'' + t.id + '\')">日程を設定する</button>';
    return h;
  }
  h += '<div class="chips">' + days.map(d => '<button class="chip' + (d === state.day ? ' active' : '') + '" onclick="setDay(\'' + d + '\')">' + fmtDate(d) + '</button>').join('') + '</div>';
  h += wxLineHtml(t);
  h += dayToolsHtml(t, editable);
  const items = computeDay(t, state.day);
  if (editable && items.length >= 2) h += '<div class="tl-hint">予定は長押しでドラッグして並べ替えできます</div>';
  h += '<div class="card tl-card"><div class="tl">';
  if (!items.length) {
    h += '<div class="empty">この日の予定はまだありません。' + (editable ? '<br>下のボタンから予定を追加してください。' : '') + '</div>';
  }
  const sharedTl = isSharedTrip(t);
  items.forEach((it, idx) => {
    /* v2.31：バッファ警告。固定時刻の予定は、前の予定の終了との間が狭い／重なるときに知らせる */
    let warnHtml = '';
    if (idx > 0 && it.startMin != null) {
      const gap = it._start - items[idx - 1]._end;
      if (gap < 0) warnHtml = '<div class="tl-warn">前の予定と時間が重なっています</div>';
      else if (gap < 15) warnHtml = '<div class="tl-warn">前の予定との間が' + gap + '分しかありません</div>';
    }
    const stateCls = it.done ? ' is-done' : (it.skipped ? ' is-skipped' : '');
    const attr = (sharedTl && it.byName) ? ' <span class="attr">' + esc(it.byName) + '</span>' : '';
    const skipNote = it.skipped ? ' ／ スキップ' : '';
    const tools = editable ? '<div class="tl-tools">' +
      '<button class="icon-btn done-check' + (it.done ? ' on' : '') + '" title="' + (it.done ? '完了を取り消す' : '完了にする') + '" onclick="event.stopPropagation();toggleItemDone(\'' + it.id + '\')">' + icon('check', 17) + '</button>' +
      '<button class="icon-btn" title="上へ移動" onclick="event.stopPropagation();moveItemPos(\'' + it.id + '\',-1)">' + icon('chevU', 18) + '</button>' +
      '<button class="icon-btn" title="下へ移動" onclick="event.stopPropagation();moveItemPos(\'' + it.id + '\',1)">' + icon('chevD', 18) + '</button></div>' : '';
    if (it.kind === 'move') {
      h += '<div class="tl-item"' + (editable ? ' data-drag-id="' + it.id + '"' : '') + '><div class="tl-time"><div class="arr">' + fmtMin(it._start) + '</div><div>' + fmtMin(it._end) + '</div></div>' +
        '<div class="tl-rail move"><i></i></div>' +
        '<div class="tl-body move' + stateCls + '" onclick="openItemEditor(\'' + it.id + '\')"><div class="tl-title">移動 ・ ' + esc(it.transport || '電車') +
        (it.startMin != null ? '<span class="tag">固定</span>' : '') + (it.durAuto ? '<span class="tag">自動取得</span>' : '') + '</div>' +
        '<div class="tl-sub">' + (it.title ? esc(it.title) + ' ／ ' : '') + '所要 ' + (it.travelMin || 0) + '分' + (it.distanceKm ? ' ／ 約' + it.distanceKm + 'km' : '') + (it.cost ? ' ／ ' + yen(it.cost) : '') + (it.cost && it.payer ? '（' + esc(it.payer) + '払い）' : '') + (it.flightNo ? ' ／ ' + esc(it.flightNo) : '') + skipNote + attr + '</div>' +
        (it.memo || it.flightInfo ? '<div class="tl-memo">' + esc(it.flightInfo || it.memo) + '</div>' : '') + warnHtml + tools + '</div></div>';
    } else {
      h += '<div class="tl-item"' + (editable ? ' data-drag-id="' + it.id + '"' : '') + '><div class="tl-time"><div class="arr">' + fmtMin(it._start) + '</div><div>' + fmtMin(it._end) + '</div></div>' +
        '<div class="tl-rail"><i></i></div>' +
        '<div class="tl-body' + stateCls + '" onclick="openItemEditor(\'' + it.id + '\')"><div class="tl-title"><span class="genre-ico">' + icon(genreIcon(it), 16) + '</span>' + esc(it.title || '予定') + (it.startMin != null ? '<span class="tag">固定</span>' : '') + '</div>' +
        '<div class="tl-sub">' + genreOf(it) + ' ／ 滞在 ' + (it.stayMin || 0) + '分' + (it.cost ? ' ／ ' + yen(it.cost) : '') + (it.cost && it.payer ? '（' + esc(it.payer) + '払い）' : '') + skipNote + attr + '</div>' +
        (it.memo ? '<div class="tl-memo">' + esc(it.memo) + '</div>' : '') + warnHtml + tools + '</div></div>';
    }
  });
  h += '</div></div>';
  if (editable) h += '<div class="seg-btns tl-add-btns"><button class="btn" onclick="openItemEditor(null,\'stay\')">予定を追加</button><button class="btn ghost" onclick="openItemEditor(null,\'move\')">移動を追加</button></div>';
  h += altPlanHtml(t, editable);
  return h;
}

/* ---------- 計画：費用・宿 ---------- */
function renderPlanCosts(t, editable) {
  const total = tripTotalCost(t);
  const byCat = tripCostByCategory(t);
  let h = '<div class="card"><div class="kv"><span class="k">費用合計</span><span class="v">' + yen(total) + '</span></div>';
  if (t.budget) {
    const pct = Math.min(100, Math.round(total / t.budget * 100));
    h += '<div class="kv"><span class="k">予算</span><span class="v">' + yen(t.budget) + '</span></div>' +
      '<div class="kv"><span class="k">残り</span><span class="v">' + yen(t.budget - total) + '（使用率 ' + pct + '%）</span></div>' +
      '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
      (total > t.budget ? '<div style="margin-top:8px"><span class="tag">予算を超過しています</span></div>' : '');
  }
  Object.keys(byCat).sort().forEach(c => { if (byCat[c]) h += '<div class="kv"><span class="k">' + esc(c) + '</span><span class="v">' + yen(byCat[c]) + '</span></div>'; });
  h += settlementHtml(t);
  h += '</div>';

  /* v2.21：見出し自体で「予定・移動に紐づかない費用」と分かる文言に変更し、補足も常時表示に */
  h += '<h2 class="sec">その他の費用</h2>';
  h += '<div class="progress-note">予定や移動に紐づかない費用（宿泊費など）はこちらに登録します。</div>';
  const exps = t.data.expenses.slice().sort((a, b) => { const x = String(a.date || ''), y = String(b.date || ''); return x < y ? -1 : (x > y ? 1 : 0); });
  let curDate = '__none__';
  exps.forEach(e => {
    if ((e.date || '') !== curDate) {
      curDate = e.date || '';
      h += '<div class="exp-date">' + (curDate ? fmtDate(curDate) : '日付なし') + '</div>';
    }
    h += '<div class="pack-item"><div class="nm"' + (editable ? ' onclick="openExpenseEditor(\'' + e.id + '\')" style="cursor:pointer"' : '') + '>' + esc(e.title || e.category) + ' <span class="memo">' + esc(e.category) + (e.payer ? ' ・ ' + esc(e.payer) + '払い' : '') + (e.split ? ' ・ 割り勘' : '') + (e.split && Array.isArray(e.splitWith) && e.splitWith.length ? '（対象：' + e.splitWith.map(x => esc(x)).join('・') + '）' : '') + (isSharedTrip(t) && e.byName ? ' ・ ' + esc(e.byName) : '') + '</span></div><span class="cost">' + yen(e.amount) + '</span>' + (editable ? '<button class="icon-btn" aria-label="削除" onclick="askDeleteExpense(\'' + e.id + '\')">' + icon('x', 18) + '</button>' : '') + '</div>';
  });
  if (editable) h += '<button class="textlink" onclick="openExpenseEditor()">費用を追加</button>';

  const accoms = t.data.accommodations;
  h += '<div class="card" style="margin-top:16px"><h2 class="sec" style="margin-top:0">宿泊施設' + (accoms.length ? '<span class="count-badge">' + accoms.length + '件</span>' : '') + '</h2>';
  if (!accoms.length) h += '<div class="trip-meta">未登録です。下のボタンから追加できます。</div>';
  accoms.forEach(a => {
    h += '<div style="margin-top:10px"><b>' + esc(a.name) + '</b>' +
      '<div class="trip-meta">' + (a.address ? esc(a.address) + ' ／ <a class="maplink" target="_blank" rel="noopener" href="' + mapsSearchUrl(a.address || a.name) + '">地図を開く</a><br>' : '') +
      'チェックイン ' + fmtDate(a.checkInDate) + ' ' + esc(a.checkInTime || '') + (a.lastCheckInTime ? '（最終 ' + esc(a.lastCheckInTime) + '）' : '') +
      '<br>チェックアウト ' + fmtDate(a.checkOutDate) + ' ' + esc(a.checkOutTime || '') +
      (a.room ? '<br>部屋番号 ' + esc(a.room) : '') + (a.memo ? '<br>' + esc(a.memo) : '') + '</div>' +
      (editable ? '<div class="seg-btns"><button class="btn ghost small" onclick="openAccomEditor(\'' + a.id + '\')">編集</button><button class="btn danger-text small" onclick="askDeleteAccom(\'' + a.id + '\')">削除</button></div>' : '') + '</div>';
  });
  h += (editable ? '<button class="btn ghost block" onclick="openAccomEditor(null)">宿泊施設を追加</button>' : '') + '</div>';
  h += bookingsHtml(t, editable);
  return h;
}

/* ---------- 計画：持ち物 ---------- */
function renderPlanPacking(t) {
  const pEditable = canEditTrip(t);
  const list = t.data.packing;
  const done = list.filter(p => p.checked).length;
  let h = '<div class="progress-note">' + done + ' / ' + list.length + ' 準備済み' + (pEditable ? '' : '（閲覧専用のため変更できません）') + '</div>';
  h += '<div class="pack-grid">';
  list.forEach(p => {
    const sub = [p.category, p.memo].filter(x => x).join(' ・ ');
    h += '<div class="pack-item' + (p.checked ? ' done' : '') + '"><input type="checkbox"' + (p.checked ? ' checked' : '') + (pEditable ? '' : ' disabled') + ' onchange="togglePack(\'' + p.id + '\')">' +
      '<div class="nm">' + esc(p.name) + (sub ? '<div class="memo">' + esc(sub) + '</div>' : '') + '</div>' +
      (pEditable ? '<button class="icon-btn" aria-label="削除" onclick="askDeletePack(\'' + p.id + '\')">' + icon('x', 18) + '</button>' : '') + '</div>';
  });
  h += '</div>';
  if (!list.length) h += '<div class="empty">持ち物はまだ登録されていません。' + (pEditable ? '<br>下のフォームから追加してください。' : '') + '</div>';
  if (pEditable) {
    h += '<div class="card"><label class="f" style="margin-top:0">持ち物を追加</label><input type="text" id="p-name" placeholder="例：充電器">' +
      '<div class="ferr" id="err-pname"></div>' +
      '<label class="f">メモ（任意）</label><input type="text" id="p-memo" placeholder="">' +
      '<button class="btn block" onclick="addPack()">追加</button>' +
      '<button class="btn ghost block" onclick="openPackTemplateModal()">テンプレートから追加</button></div>';
  }
  return h;
}

/* ---------- 計画：見つける ---------- */
function renderPlanDiscover(t) {
  if (placesEnabled()) {
    const prov = placesProvider();
    /* v2.21：検索と候補リストの役割分担を初見でも分かる文言に明示する */
    const note = prov === 'yahoo'
      ? 'スポット検索：Yahoo!ローカルサーチで場所を探します。見つけた場所は、そのまま予定に追加するか、下の候補リストに入れておけます。'
      : 'スポット検索：Google Places で場所を探します。見つけた場所は、そのまま予定に追加するか、下の候補リストに入れておけます。';
    let h = '<div class="card"><label class="f" style="margin-top:0">エリア・キーワード</label>' +
      '<input type="text" id="d-q" placeholder="例：京都 観光スポット">' +
      '<div class="ferr" id="err-dq"></div>' +
      '<button class="btn block" onclick="discoverPlacesSearch()">検索</button>' +
      '<div class="progress-note">' + note + '</div></div>';
    if (t.destination) {
      h += '<div class="progress-note" style="margin-bottom:2px">目的地「' + esc(t.destination) + '」から探す</div><div class="chips">' +
        ['観光スポット', 'グルメ', 'ホテル'].map(k => { const q = t.destination + ' ' + k; return '<button class="chip" data-q="' + esc(q) + '" onclick="discoverChip(this)">' + esc(q) + '</button>'; }).join('') + '</div>';
    }
    h += '<div id="d-results"></div>';
    h += aiRecommendHtml(t);
    h += candidatesHtml(t);
    if (prov === 'yahoo') h += yahooCreditHtml();
    return h;
  }
  /* v2.21：アプリ内検索が使えない環境では、検索が外部の Googleマップに飛ぶことを事前に明示する */
  return '<div class="note-box">この環境ではアプリ内検索が使えないため、スポット検索は外部の Googleマップで開きます。見つけた場所は、下の候補リストに名前を控えておくと、あとで予定に追加できます。</div>' +
    '<div class="card"><label class="f" style="margin-top:0">エリア・キーワード</label>' +
    '<input type="text" id="d-q" placeholder="例：京都 観光スポット">' +
    '<div class="ferr" id="err-dq"></div>' +
    '<button class="btn block" onclick="discoverSearch()">Googleマップで探す（外部サイトが開きます）</button></div>' + aiRecommendHtml(t) + candidatesHtml(t);
}
function setDay(d) { state.day = d; renderPlan(); }
function moveItemPos(id, dir) {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  const arr = t.data.items;
  const dayIdx = arr.map((x, i) => ({ x, i })).filter(p => p.x.date === state.day);
  const pos = dayIdx.findIndex(p => p.x.id === id);
  const swap = dayIdx[pos + dir]; if (!swap) return;
  const a = dayIdx[pos].i, b = swap.i;
  const tmp = arr[a]; arr[a] = arr[b]; arr[b] = tmp;
  t.updatedAt = Date.now();
  save(); renderPlan();
}
/* v2.29：タイムラインの長押しドラッグ並べ替え。表示順は items 配列の並びそのもの（moveItemPos と同じ） */
function reorderDayItem(id, toPos) {
  const t = getTrip(state.tripId); if (!t) return false;
  if (!guardEdit(t)) return false;
  const arr = t.data.items;
  const dayList = arr.filter(x => x.date === state.day);
  const from = dayList.findIndex(x => x.id === id);
  if (from < 0 || toPos < 0 || toPos >= dayList.length || from === toPos) return false;
  const it = arr.splice(arr.indexOf(dayList[from]), 1)[0];
  const rest = arr.filter(x => x.date === state.day);
  let insertAt;
  if (toPos >= rest.length) insertAt = rest.length ? arr.indexOf(rest[rest.length - 1]) + 1 : arr.length;
  else insertAt = arr.indexOf(rest[toPos]);
  arr.splice(insertAt, 0, it);
  t.updatedAt = Date.now();
  save(); renderPlan();
  return true;
}

let tlDrag = null;
let tlClickGuardUntil = 0;
function onTlPointerDown(e) {
  if (tlDrag) return;
  if (e.button != null && e.button !== 0) return;
  if (!e.target || !e.target.closest) return;
  const itemEl = e.target.closest('.tl-item[data-drag-id]');
  if (!itemEl) return;
  if (e.target.closest('button, a, input, select, textarea')) return;
  const t = getTrip(state.tripId); if (!t || !canEditTrip(t)) return;
  tlDrag = { id: itemEl.getAttribute('data-drag-id'), el: itemEl, startX: e.clientX, startY: e.clientY, active: false, from: 0, shift: 0, timer: setTimeout(tlDragActivate, 350) };
}
function tlDragActivate() {
  if (!tlDrag || tlDrag.active) return;
  const el = tlDrag.el;
  if (!el.isConnected) { tlDrag = null; return; }
  tlDrag.active = true;
  tlDrag.from = Array.prototype.indexOf.call(el.parentElement.children, el);
  el.classList.add('dragging');
  el.parentElement.classList.add('drag-on');
  try { if (navigator.vibrate) navigator.vibrate(15); } catch (err) {}
}
function onTlPointerMove(e) {
  if (!tlDrag) return;
  if (!tlDrag.active) {
    if (Math.abs(e.clientX - tlDrag.startX) > 10 || Math.abs(e.clientY - tlDrag.startY) > 10) { clearTimeout(tlDrag.timer); tlDrag = null; }
    return;
  }
  const el = tlDrag.el;
  if (!el.isConnected) { tlDrag = null; return; }
  e.preventDefault();
  const dy = e.clientY - tlDrag.startY;
  el.style.transform = 'translateY(' + (dy - tlDrag.shift) + 'px)';
  let guard = 0;
  while (guard++ < 60) {
    const sibs = Array.prototype.slice.call(el.parentElement.querySelectorAll('.tl-item'));
    const cur = sibs.indexOf(el);
    if (cur < 0) break;
    const next = sibs[cur + 1], prev = sibs[cur - 1];
    let swapped = false;
    if (next) {
      const r = next.getBoundingClientRect();
      if (e.clientY > r.top + r.height / 2) {
        tlDrag.shift += next.offsetHeight + Math.max(0, next.offsetTop - (el.offsetTop + el.offsetHeight));
        el.parentElement.insertBefore(el, next.nextSibling);
        swapped = true;
      }
    }
    if (!swapped && prev) {
      const r = prev.getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) {
        tlDrag.shift -= prev.offsetHeight + Math.max(0, el.offsetTop - (prev.offsetTop + prev.offsetHeight));
        el.parentElement.insertBefore(el, prev);
        swapped = true;
      }
    }
    if (!swapped) break;
    el.style.transform = 'translateY(' + (dy - tlDrag.shift) + 'px)';
  }
}
function onTlPointerUp() {
  if (!tlDrag) return;
  clearTimeout(tlDrag.timer);
  const d = tlDrag; tlDrag = null;
  if (!d.active) return;
  tlClickGuardUntil = Date.now() + 400;
  const el = d.el;
  el.classList.remove('dragging');
  el.style.transform = '';
  if (el.parentElement) {
    el.parentElement.classList.remove('drag-on');
    const sibs = Array.prototype.slice.call(el.parentElement.querySelectorAll('.tl-item'));
    const to = sibs.indexOf(el);
    if (to >= 0 && to !== d.from) reorderDayItem(d.id, to);
  }
}
document.addEventListener('pointerdown', onTlPointerDown);
document.addEventListener('pointermove', onTlPointerMove, { passive: false });
document.addEventListener('pointerup', onTlPointerUp);
document.addEventListener('pointercancel', onTlPointerUp);
document.addEventListener('touchmove', function (e) { if (tlDrag && tlDrag.active) e.preventDefault(); }, { passive: false });
document.addEventListener('contextmenu', function (e) { if (tlDrag && e.target && e.target.closest && e.target.closest('.tl-item')) e.preventDefault(); });
document.addEventListener('click', function (e) { if (Date.now() < tlClickGuardUntil) { e.preventDefault(); e.stopPropagation(); tlClickGuardUntil = 0; } }, true);

function nextBannerHtml(t) {
  if (state.day !== todayStr()) return '';
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const items = computeDay(t, state.day);
  const nx = items.find(i => i._end > nowMin && !i.done && !i.skipped);
  if (!nx) return '';
  const label = nx.kind === 'move' ? ('移動 ・ ' + (nx.transport || '電車') + (nx.title ? '（' + esc(nx.title) + '）' : '')) : esc(nx.title || '予定');
  return '<div class="next-banner"><div class="nb-label">次の予定</div>' + label + '　<span class="nb-time">' + fmtMin(nx._start) + '〜' + fmtMin(nx._end) + '</span></div>';
}

/* ---------- 旅行の作成・編集・削除 ---------- */
function openTripEditor(id) {
  const t = id ? getTrip(id) : null;
  if (t && !guardEdit(t)) return;
  const key = 'trip-new';
  const v = f => t ? (t[f] || '') : draftVal(key, 'f-' + f, '');
  openModal(modalHead(t ? '旅行情報を編集' : '新しい旅行') +
    '<div class="form-err" id="err-trip"></div>' +
    '<label class="f">旅行名<span class="req">*</span></label><input type="text" id="f-name" value="' + esc(v('name')) + '" placeholder="例：京都旅行">' +
    '<div class="ferr" id="err-name"></div>' +
    (t ? '<label class="f">目的地</label>' : '<label class="f">目的地（任意）</label>') + '<input type="text" id="f-dest" value="' + esc(v('destination')) + '" placeholder="例：京都">' +
    '<div class="row2"><div><label class="f">開始日</label>' + dateFieldHtml('f-start', v('start')) + '</div>' +
    '<div><label class="f">終了日</label>' + dateFieldHtml('f-end', v('end')) + '</div></div>' +
    '<div class="ferr" id="err-dates"></div>' +
    '<label class="f">カバーのテーマ</label><input type="hidden" id="f-cover" value="' + esc(t ? coverOf(t) : draftVal(key, 'f-cover', 'sora')) + '">' +
    '<div class="cover-swatches">' + COVER_THEMES.map(th => '<button type="button" class="swatch cov-' + th.id + '" data-cover="' + th.id + '" onclick="pickCover(this)"><span>' + th.label + '</span></button>').join('') + '</div>' +
    /* v2.21：作成時も予算・メモを入力できるようにした（従来は編集時のみ表示）。
       保存先は編集と同じ budget / memo で、saveTrip が作成・編集共通で読み取る */
    '<label class="f">予算（円・任意）</label><input type="text" id="f-budget" inputmode="numeric" value="' + esc(t ? (t.budget || '') : v('budget')) + '" placeholder="例：60000">' +
    '<label class="f">メモ（任意）</label><textarea id="f-memo" placeholder="旅行のメモ">' + esc(v('memo')) + '</textarea>' +
    '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" id="trip-save" onclick="saveTrip(\'' + (id || '') + '\')">保存</button></div>',
    () => { if (!id) captureDraft(key, ['f-name', 'f-dest', 'f-start', 'f-end', 'f-budget', 'f-memo', 'f-cover']); });
  markCoverSwatches();
  regDatePair('f-start', 'f-end');   /* v2.26：開始日⇔終了日の範囲をカレンダー側で制限 */
}
function markCoverSwatches() {
  const cur = document.getElementById('f-cover');
  if (!cur) return;
  document.querySelectorAll('.swatch[data-cover]').forEach(b => b.classList.toggle('sel', b.getAttribute('data-cover') === cur.value));
}
function pickCover(btn) {
  const cur = document.getElementById('f-cover');
  if (cur) cur.value = btn.getAttribute('data-cover') || '';
  markCoverSwatches();
}
/* v2.27：日程変更で範囲外になる予定等の件数を数える */
function countOutOfRange(t, start, end) {
  const inR = d => { if (!d) return true; if (start && d < start) return false; if (end && d > end) return false; return true; };
  let n = 0;
  (t.data.items || []).forEach(i => { if (i.date && !inR(i.date)) n++; });
  (t.data.expenses || []).forEach(e => { if (e.date && !inR(e.date)) n++; });
  (t.data.bookings || []).forEach(b => { if (b.date && !inR(b.date)) n++; });
  return n;
}
let pendingTripSave = null;
function applyTripSave(id, data, shift) {
  const t = getTrip(id); if (!t) return;
  if (shift && t.start && data.start) {
    const delta = diffDays(t.start, data.start);
    if (delta) {
      const sh = d => d ? addDays(d, delta) : d;
      (t.data.items || []).forEach(i => { i.date = sh(i.date); });
      (t.data.expenses || []).forEach(e => { e.date = sh(e.date); });
      (t.data.bookings || []).forEach(b => { b.date = sh(b.date); });
      (t.data.accommodations || []).forEach(a => { a.checkInDate = sh(a.checkInDate); a.checkOutDate = sh(a.checkOutDate); });
      const di = {};
      Object.keys(t.data.dayInfo || {}).forEach(d => { di[sh(d) || d] = t.data.dayInfo[d]; });
      t.data.dayInfo = di;
    }
  }
  Object.assign(t, data); t.updatedAt = Date.now();
  clearDraft('trip-new');
  modalSaved = true;
  closeModal(); save();
  if (state.tripId === id) renderPlan(); else render();
}
function applyTripSaveFromModal(shift) {
  const p = pendingTripSave; if (!p) { closeModal(); return; }
  pendingTripSave = null;
  applyTripSave(p.id, p.data, shift);
}
async function saveTrip(id) {
  const name = val('f-name');
  setErr('err-name', ''); setErr('err-dates', ''); setFormErr('err-trip', '');
  if (!name) { setErr('err-name', '旅行名を入力してください'); return; }
  let start = val('f-start'), end = val('f-end');
  if ((start && !end) || (!start && end)) { setErr('err-dates', '開始日と終了日は両方入力してください（未設定にする場合は両方空欄）'); return; }
  if (start && end && end < start) { setErr('err-dates', '終了日は開始日以降の日付にしてください'); return; }
  const budgetPm = parseMoney(val('f-budget'));
  if (budgetPm === null) { setFormErr('err-trip', '予算は数字で入力してください'); return; }
  const data = { name, destination: val('f-dest'), start, end, budget: budgetPm ? parseInt(budgetPm, 10) : 0, memo: val('f-memo'), cover: val('f-cover') };
  const btn = document.getElementById('trip-save');
  if (id) {
    const t = getTrip(id); if (!t) return;
    /* v2.27：日程の変更で範囲外になる予定等がある場合は、先に確認する */
    const datesChanged = (t.start || '') !== (data.start || '') || (t.end || '') !== (data.end || '');
    if (datesChanged && countOutOfRange(t, data.start, data.end) > 0) {
      pendingTripSave = { id, data };
      const canShift = !!(t.start && data.start);
      openModal(modalHead('日程の変更') +
        '<div class="body-text"><p>新しい日程の範囲外になる予定・費用・予約が <b>' + countOutOfRange(t, data.start, data.end) + '件</b> あります。</p><p>そのまま保存すると、日程タブや印刷には表示されなくなります（費用の合計には含まれ続けます）。</p></div>' +
        '<div class="actions"><button class="btn ghost" onclick="pendingTripSave=null;closeModal()">キャンセル</button>' +
        (canShift ? '<button class="btn ghost" onclick="applyTripSaveFromModal(true)">予定も一緒にずらす</button>' : '') +
        '<button class="btn" onclick="applyTripSaveFromModal(false)">そのまま保存</button></div>');
      return;
    }
    applyTripSave(id, data, false);
    return;
  }
  if (btn) btn.disabled = true;
  try {
    const payload = Object.assign({}, data, { data: { items: [], expenses: [], packing: [], accommodations: [] } });
    if (data.cover) payload.data.cover = data.cover;
    const res = await apiFetch('/api/trips', { method: 'POST', body: JSON.stringify(payload) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { setFormErr('err-trip', body.error || '作成できませんでした'); if (btn) btn.disabled = false; return; }
    const nt = normalizeTrip(body);
    trips.push(nt);
    lastPushed[nt.id] = JSON.stringify(buildTripPayload(nt));
    clearDraft('trip-new');
    modalSaved = true;
    closeModal();
    openTrip(nt.id);
  } catch (e) {
    setFormErr('err-trip', 'サーバーに接続できませんでした。通信環境を確認して、もう一度保存してください');
    if (btn) btn.disabled = false;
  }
}
function askDeleteTrip(id) {
  const t = getTrip(id); if (!t) return;
  if (tripRoleOf(t) !== 'owner') { showToast('削除できるのはオーナーのみです'); return; }
  confirmModal({
    title: '旅行を削除', danger: true, okLabel: '削除する',
    body: '「' + esc(t.name || '無題の旅行') + '」と、その予定・費用・持ち物をすべて削除します。この操作は取り消せません。',
    onOk: async () => {
      try {
        const res = await apiFetch('/api/trips/' + encodeURIComponent(id), { method: 'DELETE' });
        if (!res.ok && res.status !== 404) { showToast('削除できませんでした。通信環境を確認してください', true); return; }
      } catch (e) { showToast('削除できませんでした。通信環境を確認してください', true); return; }
      trips = trips.filter(x => x.id !== id);
      delete lastPushed[id];
      if (state.tripId === id) selectTrip(null);
      state.tab = 'home';
      render();
      showToast('旅行を削除しました');
    }
  });
}

/* ---------- 旅行の複製 ---------- */
function openDuplicateModal(id) {
  const t = getTrip(id); if (!t) return;
  if (!guardEdit(t)) return;
  const hasDates = !!(t.start && t.end);
  openModal(modalHead('旅行を複製') +
    '<div class="form-err" id="err-dup"></div>' +
    '<label class="f">新しいタイトル<span class="req">*</span></label><input type="text" id="dup-name" value="' + esc((t.name || '無題の旅行') + ' のコピー') + '">' +
    '<div class="ferr" id="err-dupname"></div>' +
    '<label class="f">日程</label>' +
    '<label class="checkline" style="margin-top:6px"><input type="radio" name="dup-mode" value="same" checked><span>同じ日程で複製する' + (hasDates ? '（' + fmtDate(t.start) + ' 〜 ' + fmtDate(t.end) + '）' : '（日程未設定）') + '</span></label>' +
    '<label class="checkline"><input type="radio" name="dup-mode" value="shift"' + (hasDates ? '' : ' disabled') + '><span>開始日を指定してずらす</span></label>' +
    '<label class="f">新しい開始日</label><input type="date" id="dup-start" value="' + esc(t.start || '') + '"' + (hasDates ? '' : ' disabled') + ' onchange="var r=document.querySelector(\'input[name=dup-mode][value=shift]\');if(r)r.checked=true;">' +
    '<div class="progress-note">予定・費用・持ち物・宿泊・カバーをコピーします。共有メンバーはコピーされません。</div>' +
    '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" id="dup-btn" onclick="doDuplicate(\'' + t.id + '\')">複製する</button></div>');
}
async function doDuplicate(id) {
  const t = getTrip(id); if (!t) return;
  const name = val('dup-name');
  setErr('err-dupname', ''); setFormErr('err-dup', '');
  if (!name) { setErr('err-dupname', 'タイトルを入力してください'); return; }
  const modeEl = document.querySelector('input[name="dup-mode"]:checked');
  const mode = modeEl ? modeEl.value : 'same';
  let shift = 0;
  let newStart = t.start, newEnd = t.end;
  if (mode === 'shift') {
    const ns = val('dup-start');
    if (!ns) { setFormErr('err-dup', '新しい開始日を指定してください'); return; }
    shift = diffDays(t.start, ns);
    newStart = ns;
    newEnd = addDays(t.end, shift);
  }
  const shiftDate = d => (d && shift) ? addDays(d, shift) : d;
  const dupDayInfo = {};
  Object.keys(t.data.dayInfo || {}).forEach(d => { dupDayInfo[shiftDate(d) || d] = Object.assign({}, t.data.dayInfo[d], { memory: '' }); }); /* v2.27：思い出メモは引き継がない */
  const data = {
    items: t.data.items.map(i => Object.assign({}, i, { id: uid(), tripId: '', date: shiftDate(i.date), done: false, skipped: false })), /* v2.27：完了状態は引き継がない */
    expenses: t.data.expenses.map(e => Object.assign({}, e, { id: uid(), tripId: '', date: shiftDate(e.date) })),
    packing: t.data.packing.map(p => Object.assign({}, p, { id: uid(), tripId: '', checked: false })),
    accommodations: t.data.accommodations.map(a => Object.assign({}, a, { id: uid(), tripId: '', checkInDate: shiftDate(a.checkInDate), checkOutDate: shiftDate(a.checkOutDate) })),
    candidates: (t.data.candidates || []).map(c => Object.assign({}, c, { id: uid(), tripId: '' })),
    bookings: (t.data.bookings || []).map(b => Object.assign({}, b, { id: uid(), tripId: '', date: shiftDate(b.date) })),
    dayInfo: dupDayInfo,
    albumUrl: t.data.albumUrl || ''
  };
  if (t.cover && COVER_THEMES.some(x => x.id === t.cover)) data.cover = t.cover;
  const payload = { name, destination: t.destination || '', start: newStart || '', end: newEnd || '', budget: t.budget || 0, memo: t.memo || '', data };
  const btn = document.getElementById('dup-btn');
  if (btn) btn.disabled = true;
  try {
    const res = await apiFetch('/api/trips', { method: 'POST', body: JSON.stringify(payload) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { setFormErr('err-dup', body.error || '複製できませんでした'); if (btn) btn.disabled = false; return; }
    const nt = normalizeTrip(body);
    /* コピーした各要素の tripId を新しい旅行にそろえる */
    ['items', 'expenses', 'packing', 'accommodations', 'candidates', 'bookings'].forEach(k => nt.data[k].forEach(x => { x.tripId = nt.id; }));
    trips.push(nt);
    lastPushed[nt.id] = JSON.stringify(buildTripPayload(nt));
    save();
    closeModal();
    openTrip(nt.id);
    showToast('旅行を複製しました');
  } catch (e) {
    setFormErr('err-dup', 'サーバーに接続できませんでした。通信環境を確認してください');
    if (btn) btn.disabled = false;
  }
}

/* ---------- 予定・移動の編集 ---------- */
/* 追加モーダルで現在開いている種別（v2.20 の種別切替用。編集時は null） */
let newItemKind = null;
function openItemEditor(id, kind) {
  const t = getTrip(state.tripId);
  if (!guardEdit(t)) return;
  const it = id ? t.data.items.find(i => i.id === id) : null;
  const k = it ? it.kind : (kind || 'stay');
  newItemKind = it ? null : k;
  editingTransitDetail = null; /* v2.24：フォーム内検索の結果は開くたびにリセットする */
  const dkey = 'item-new-' + k;
  const dv = (fid, fallback) => it ? fallback : draftVal(dkey, fid, fallback);
  const catOpts = CATEGORIES.map(c => '<option value="' + c + '"' + ((it ? it.category : draftVal(dkey, 'f-cat', '')) === c ? ' selected' : '') + '>' + c + '</option>').join('');
  const trOpts = TRANSPORTS.map(c => '<option value="' + c + '"' + ((it ? it.transport : '電車') === c ? ' selected' : '') + '>' + c + '</option>').join('');
  let fields = '';
  if (k === 'stay') {
    const curGenre = it ? genreOf(it) : draftVal(dkey, 'f-genre', '観光');
    fields = '<label class="f">ジャンル</label><input type="hidden" id="f-genre" value="' + esc(curGenre) + '">' +
      '<div class="genre-picker">' + GENRES.map(g => '<button type="button" class="genre-chip" data-genre="' + g.id + '" onclick="pickGenre(this)">' + icon(g.icon, 17) + '<span>' + g.id + '</span></button>').join('') + '</div>' +
      '<label class="f">場所・やること<span class="req">*</span></label><input type="text" id="f-title" value="' + esc(dv('f-title', it ? it.title : '')) + '" placeholder="例：清水寺">' +
      '<div class="ferr" id="err-title"></div>' +
      '<div class="row2"><div><label class="f">開始時刻 <span class="hint">空欄で自動計算</span></label><input type="time" id="f-start" value="' + (it && it.startMin != null ? minToTime(it.startMin) : dv('f-start', '')) + '"></div>' +
      '<div><label class="f">滞在時間（分）</label><input type="number" id="f-dur" min="0" inputmode="numeric" value="' + dv('f-dur', it ? (it.stayMin || 0) : 60) + '"></div></div>' +
      durPresetsHtml() +
      '<div class="progress-note">開始時刻を入れると、その時刻で固定されます（後続は自動で再計算）。</div>' +
      (it ? '<button class="textlink" onclick="window.open(mapsSearchUrl(document.getElementById(\'f-title\').value || \'\'),\'_blank\')">Googleマップで開く</button>' : '');
  } else {
    editingFlightInfo = it ? (it.flightInfo || '') : '';
    /* v2.24：電車の経路検索用に駅名（出発駅・到着駅）を入力できるようにする。
       保存済みの駅名があればそれを、無ければ前後の予定タイトルが駅名らしい
       （「駅」を含む）場合に初期値として入れる */
    let stationFromVal = '', stationToVal = '';
    if (transitEnabled()) {
      stationFromVal = it ? (it.fromStation || '') : '';
      stationToVal = it ? (it.toStation || '') : '';
      if (!stationFromVal || !stationToVal) {
        const dl = computeDay(t, it ? it.date : state.day);
        let fromTitle = '', toTitle = '';
        if (it) {
          const ends = moveStayItems(t, dl, it.id);
          if (ends) { fromTitle = ends.from.title || ''; toTitle = ends.to.title || ''; }
        } else {
          const stays = dl.filter(x => x.kind === 'stay');
          if (stays.length) fromTitle = stays[stays.length - 1].title || '';
        }
        if (!stationFromVal && fromTitle && fromTitle.indexOf('駅') >= 0) stationFromVal = fromTitle;
        if (!stationToVal && toTitle && toTitle.indexOf('駅') >= 0) stationToVal = toTitle;
      }
    }
    fields = '<label class="f">移動手段</label><select id="f-transport" onchange="toggleFlightFields()">' + trOpts + '</select>' +
      '<label class="f">区間メモ（任意）</label><input type="text" id="f-title" value="' + esc(dv('f-title', it ? it.title : '')) + '" placeholder="例：京都駅 → 清水道">' +
      '<div class="row2"><div><label class="f">出発時刻 <span class="hint">空欄で自動計算</span></label><input type="time" id="f-start" value="' + (it && it.startMin != null ? minToTime(it.startMin) : dv('f-start', '')) + '"></div>' +
      '<div><label class="f">所要時間（分）</label><input type="number" id="f-dur" min="0" inputmode="numeric" value="' + dv('f-dur', it ? (it.travelMin || 0) : 30) + '"></div></div>' +
      durPresetsHtml() +
      (it && it.durAuto ? '<div class="progress-note">所要時間は自動取得した値です。変更すると手動設定として保護され、まとめて取得では上書きされません。</div>' : '') +
      (it && mapsEnabled() ? '<button class="textlink" onclick="closeModal();fetchMoveDuration(\'' + it.id + '\')">所要時間を自動取得</button>' : '') +
      (transitEnabled() ? '<div id="f-transit-wrap" style="display:none">' +
      '<div class="row2"><div><label class="f">出発駅</label><input type="text" id="f-from-station" value="' + esc(stationFromVal) + '" placeholder="例：京都駅"></div>' +
      '<div><label class="f">到着駅</label><input type="text" id="f-to-station" value="' + esc(stationToVal) + '" placeholder="例：清水五条駅"></div></div>' +
      '<button type="button" class="btn ghost small" onclick="fetchTransitDuration(\'' + (id || '') + '\')">経路を検索</button>' +
      '<div class="field-note">駅名を入れると駅名で検索します。空欄の場合は、移動の前後の予定から検索します（新規の移動は駅名を入力してください）。検索すると出発時刻・所要時間・運賃を下の欄に反映します。</div>' +
      '<div class="progress-note" id="f-transit-note"></div>' +
      '<div id="f-transit-detail">' + (it && it.routeDetail ? transitDetailHtml(it.routeDetail) : '') + '</div></div>' : '') +
      '<div id="f-flight-wrap" style="display:none">' +
      '<label class="f">便名</label><input type="text" id="f-flightno" value="' + esc(it ? (it.flightNo || '') : '') + '" placeholder="例：NH105">' +
      '<div class="progress-note" id="f-flightinfo">' + esc(it ? (it.flightInfo || '') : '') + '</div>' +
      (flightsEnabled() ? '<button class="btn ghost small" onclick="fetchFlightInfo()">運航情報を取得</button>' : '') +
      '</div>';
  }
  openModal(modalHead((it ? '編集' : (k === 'stay' ? '予定を追加' : '移動を追加')) + '（' + fmtDate(state.day) + '）') +
    /* v2.20：追加時はモーダル先頭に種別切替（予定／移動）を置き、その場で切り替えられるようにする */
    (it ? '' : '<div class="subtabs" role="tablist" aria-label="種別">' +
      '<button type="button" class="subtab' + (k === 'stay' ? ' active' : '') + '" onclick="switchItemKind(\'stay\')">予定</button>' +
      '<button type="button" class="subtab' + (k === 'move' ? ' active' : '') + '" onclick="switchItemKind(\'move\')">移動</button></div>') +
    '<div class="form-err" id="err-item"></div>' + fields +
    '<div class="row2"><div><label class="f">費用（円）</label><input type="text" id="f-cost" inputmode="numeric" value="' + dv('f-cost', it ? (it.cost || 0) : 0) + '"></div>' +
    '<div><label class="f">費目</label><select id="f-cat">' + catOpts + '</select></div></div>' +
    '<label class="f">支払った人（任意）</label><input type="text" id="f-payer" list="payer-list" value="' + esc(dv('f-payer', it ? (it.payer || '') : '')) + '" placeholder="例：' + esc(account ? account.nickname : '名前') + '">' +
    '<datalist id="payer-list">' + payerCandidates(t).map(n => '<option value="' + esc(n) + '">').join('') + '</datalist>' +
    '<div class="field-note">同じ名前で入力すると自動で集計されます</div>' +
    '<label class="checkline"><input type="checkbox" id="f-split" onchange="toggleSplitWithWrap()"' + (it && it.split ? ' checked' : '') + '><span>この費用を割り勘する</span></label>' +
    '<div class="field-note" id="split-payer-note" style="display:none">割り勘を精算に反映するには「支払った人」の入力が必要です。</div>' +
    splitWithUiHtml(t, it ? it.splitWith : []) +
    '<label class="f">メモ</label><textarea id="f-memo" placeholder="予約情報など">' + esc(dv('f-memo', it ? it.memo : '')) + '</textarea>' +
    (it ? '<label class="checkline"><input type="checkbox" id="f-done"' + (it.done ? ' checked' : '') + ' onchange="if(this.checked){var s=document.getElementById(\'f-skip\');if(s)s.checked=false}"><span>完了にする</span></label>' +
    '<label class="checkline"><input type="checkbox" id="f-skip"' + (it.skipped ? ' checked' : '') + ' onchange="if(this.checked){var d=document.getElementById(\'f-done\');if(d)d.checked=false}"><span>スキップする（行かない・行かなかった）</span></label>' : '') +
    '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" onclick="saveItem(\'' + (id || '') + '\',\'' + k + '\')">保存</button></div>' +
    (it ? '<div class="seg-btns"><button class="btn ghost" onclick="duplicateItem(\'' + it.id + '\')">複製する</button><button class="btn ghost" onclick="openCopyItemModal(\'' + it.id + '\')">別の日にコピー</button></div>' : '') +
    (it ? '<button class="btn danger-text block" onclick="askDeleteItem(\'' + it.id + '\')">この項目を削除</button>' : ''),
    /* v2.24：新規追加の下書きは種別切替（switchItemKind）の間だけ使う。モーダルを
       閉じたら（キャンセル・背景タップ・保存後の closeModal すべて）両種別分を消し、
       次に開いたときは常に白紙にする。以前は閉じるたびに captureDraft で保存して
       いたため、保存した内容まで次回に残ってしまっていた */
    () => { clearDraft('item-new-stay'); clearDraft('item-new-move'); });
  if (!it && !drafts[dkey]) { const s = document.getElementById('f-cat'); if (s && !draftVal(dkey, 'f-cat', '')) s.value = (k === 'move') ? '交通費' : '施設・観光費'; }
  markGenreChips();
  toggleFlightFields();
  toggleSplitWithWrap();
}
/* 追加モーダルの種別切替（v2.20）：入力中の値を下書きに退避し、共通項目は切替先にも
   引き継いでから、もう一方の種別のフォームを開き直す */
function switchItemKind(newKind) {
  if (!newItemKind || newKind === newItemKind) return;
  captureDraft('item-new-' + newItemKind,
    ['f-title', 'f-start', 'f-dur', 'f-cost', 'f-cat', 'f-memo', 'f-genre', 'f-payer', 'f-transport']);
  const from = drafts['item-new-' + newItemKind] || {};
  const toKey = 'item-new-' + newKind;
  const to = Object.assign({}, drafts[toKey]);
  ['f-title', 'f-start', 'f-dur', 'f-cost', 'f-cat', 'f-memo', 'f-payer'].forEach(id => {
    if (from[id] != null && from[id] !== '') to[id] = from[id];
  });
  if (!to['f-cat']) to['f-cat'] = (newKind === 'move') ? '交通費' : '施設・観光費';
  drafts[toKey] = to;
  openItemEditor(null, newKind);
}
function markGenreChips() {
  const cur = document.getElementById('f-genre');
  if (!cur) return;
  document.querySelectorAll('.genre-chip[data-genre]').forEach(b => b.classList.toggle('sel', b.getAttribute('data-genre') === cur.value));
}
function pickGenre(btn) {
  const cur = document.getElementById('f-genre');
  if (cur) cur.value = btn.getAttribute('data-genre') || 'その他';
  markGenreChips();
}
function saveItem(id, kind) {
  const t = getTrip(state.tripId); if (!t) return;
  /* v2.24：自動取得の判定用に、保存前の移動の状態（区間・日時の署名と所要時間）を控える */
  const prevItem = id ? t.data.items.find(i => i.id === id) : null;
  const prevSig = (kind === 'move' && prevItem) ? transitSignature(t, prevItem) : null;
  const prevTravelMin = prevItem ? (prevItem.travelMin || 0) : 0;
  const title = val('f-title');
  setErr('err-title', ''); setFormErr('err-item', '');
  if (kind === 'stay' && !title) { setErr('err-title', '場所・やることを入力してください'); return; }
  const costPm = parseMoney(val('f-cost'));
  if (costPm === null) { setFormErr('err-item', '費用は数字で入力してください'); return; }
  const costRaw = costPm;
  const durRaw = val('f-dur');
  if (durRaw && !/^\d+$/.test(durRaw)) { setFormErr('err-item', '時間は数字（分）で入力してください'); return; }
  const splitEl = document.getElementById('f-split');
  const data = {
    kind, title, startMin: timeToMin(val('f-start')),
    cost: costRaw ? parseInt(costRaw, 10) : 0, category: val('f-cat') || 'その他', memo: val('f-memo'),
    payer: val('f-payer'), split: !!(splitEl && splitEl.checked)
  };
  if (kind === 'stay') { data.stayMin = durRaw ? parseInt(durRaw, 10) : 0; data.genre = val('f-genre') || 'その他'; }
  else {
    data.travelMin = durRaw ? parseInt(durRaw, 10) : 0; data.transport = val('f-transport') || '電車';
    if (data.transport === '飛行機') { data.flightNo = val('f-flightno'); data.flightInfo = editingFlightInfo || ''; }
    else { data.flightNo = ''; data.flightInfo = ''; }
    /* 所要時間を手動で変更したら durAuto=false（自動取得で上書きしない）。新規作成も手動扱い */
    if (!prevItem || (prevItem.travelMin || 0) !== data.travelMin) data.durAuto = false;
    /* v2.24：駅名と、フォーム内で検索済みの経路詳細を保存する（欄がある場合のみ。
       欄が無い＝機能未設定の環境では保存済みの値を消さない） */
    if (document.getElementById('f-from-station')) { data.fromStation = val('f-from-station'); data.toStation = val('f-to-station'); }
    if (editingTransitDetail && data.transport === '電車') data.routeDetail = editingTransitDetail;
  }
  data.splitWith = readSplitWith();
  let savedItem = null;
  if (id) {
    const doneEl = document.getElementById('f-done');
    const skipEl = document.getElementById('f-skip');
    data.done = !!(doneEl && doneEl.checked);
    data.skipped = !!(skipEl && skipEl.checked);
    const target = t.data.items.find(i => i.id === id);
    Object.assign(target, data);
    stampEntry(target, false);
    savedItem = target;
  } else {
    const ni = Object.assign({ id: uid(), tripId: t.id, date: state.day }, data);
    stampEntry(ni, true);
    t.data.items.push(ni);
    savedItem = ni;
  }
  t.updatedAt = Date.now();
  clearDraft('item-new-' + kind);
  save(); closeModal(); renderPlan();
  /* v2.24：電車の移動は、保存後に経路を自動取得して出発時刻・所要時間・運賃を反映する。
     フォーム内で検索済みの場合は、その結果の署名を記録して再取得を防ぐ */
  if (kind === 'move' && savedItem) {
    if (editingTransitDetail && savedItem.transport === '電車') {
      savedItem.transitSig = transitSignature(t, savedItem);
      save();
    } else {
      maybeAutoFetchTransit(t, savedItem, prevSig, prevTravelMin);
    }
  }
}
function askDeleteItem(id) {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  const it = t.data.items.find(i => i.id === id);
  const label = it ? (it.kind === 'move' ? '移動（' + (it.transport || '電車') + '）' : (it.title || '予定')) : '項目';
  confirmModal({
    title: '項目を削除', danger: true, okLabel: '削除する',
    body: '「' + esc(label) + '」を削除します。',
    onOk: () => {
      t.data.items = t.data.items.filter(i => i.id !== id);
      t.updatedAt = Date.now();
      save(); renderPlan();
      showToast('削除しました');
    }
  });
}

/* ---------- 費用（予定以外） ---------- */
function openExpenseEditor(id) {
  const t = getTrip(state.tripId);
  if (!guardEdit(t)) return;
  const e = id ? t.data.expenses.find(x => x.id === id) : null;
  const dkey = 'expense-new-' + state.tripId; /* v2.27：下書きは旅行ごとに分ける */
  const dv = (fid, fallback) => e ? fallback : draftVal(dkey, fid, fallback);
  const catOpts = CATEGORIES.map(c => '<option value="' + c + '"' + (dv('f-cat', e ? e.category : '宿泊費') === c ? ' selected' : '') + '>' + c + '</option>').join('');
  openModal(modalHead(e ? '費用を編集' : '費用を追加') +
    '<label class="f">内容<span class="req">*</span></label><input type="text" id="f-title" value="' + esc(dv('f-title', e ? e.title : '')) + '" placeholder="例：ホテル代">' +
    '<div class="ferr" id="err-title"></div>' +
    '<label class="f">日付（任意）</label><input type="date" id="f-date" value="' + esc(dv('f-date', e ? (e.date || '') : (state.day || t.start || ''))) + '">' +
    '<div class="row2"><div><label class="f">金額（円）</label><input type="text" id="f-amount" inputmode="numeric" value="' + esc(dv('f-amount', e ? e.amount : '0')) + '"></div>' +
    '<div><label class="f">費目</label><select id="f-cat">' + catOpts + '</select></div></div>' +
    '<div class="ferr" id="err-amount"></div>' +
    '<label class="f">支払った人（任意）</label><input type="text" id="f-payer" list="payer-list" value="' + esc(dv('f-payer', e ? (e.payer || '') : '')) + '" placeholder="例：' + esc(account ? account.nickname : '名前') + '">' +
    '<datalist id="payer-list">' + payerCandidates(t).map(n => '<option value="' + esc(n) + '">').join('') + '</datalist>' +
    '<div class="field-note">同じ名前で入力すると自動で集計されます</div>' +
    '<label class="checkline"><input type="checkbox" id="f-split" onchange="toggleSplitWithWrap()"' + (e ? (e.split ? ' checked' : '') : ' checked') + '><span>この費用を割り勘する</span></label>' +
    '<div class="field-note" id="split-payer-note" style="display:none">割り勘を精算に反映するには「支払った人」の入力が必要です。</div>' +
    splitWithUiHtml(t, e ? e.splitWith : []) +
    '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" onclick="saveExpense(\'' + (id || '') + '\')">保存</button></div>',
    () => { if (!e) captureDraft(dkey, ['f-title', 'f-amount', 'f-cat', 'f-payer', 'f-date']); });
  toggleSplitWithWrap();
}
function saveExpense(id) {
  const t = getTrip(state.tripId); if (!t) return;
  const title = val('f-title');
  setErr('err-title', ''); setErr('err-amount', '');
  if (!title) { setErr('err-title', '内容を入力してください'); return; }
  const amtPm = parseMoney(val('f-amount'));
  if (amtPm === null) { setErr('err-amount', '金額は数字で入力してください'); return; }
  const amtRaw = amtPm;
  const splitEl = document.getElementById('f-split');
  /* v2.24：日付は任意。空欄で保存したら空のままにする（以前は編集時に旧日付へ、
     新規時に表示中の日へ自動で戻してしまい、空白にできなかった）。
     費用一覧は日付なし（「日付なし」グループ）に対応済み */
  const data = { title, amount: amtRaw ? parseInt(amtRaw, 10) : 0, category: val('f-cat') || 'その他', payer: val('f-payer'), split: !!(splitEl && splitEl.checked), splitWith: readSplitWith(), date: val('f-date') };
  if (id) {
    const target = t.data.expenses.find(x => x.id === id);
    Object.assign(target, data);
    stampEntry(target, false);
  } else {
    const ne = Object.assign({ id: uid(), tripId: t.id }, data);
    stampEntry(ne, true);
    t.data.expenses.push(ne);
  }
  t.updatedAt = Date.now();
  clearDraft('expense-new-' + t.id);
  modalSaved = true;
  save(); closeModal(); renderPlan();
}
function askDeleteExpense(id) {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  confirmModal({
    title: '費用を削除', danger: true, okLabel: '削除する',
    body: 'この費用を削除します。',
    onOk: () => {
      t.data.expenses = t.data.expenses.filter(e => e.id !== id);
      t.updatedAt = Date.now();
      save(); renderPlan();
      showToast('削除しました');
    }
  });
}

/* ---------- v2.9：割り勘の対象者選択（予定・費用エディタ共用） ---------- */
function splitWithUiHtml(t, cur) {
  const names = payerCandidates(t);
  const sel = Array.isArray(cur) ? cur.filter(x => typeof x === 'string' && x) : [];
  /* v2.21：候補に含まれない選択中の名前（過去に自由入力した名前など）もチップとして出す */
  sel.forEach(n => { if (names.indexOf(n) < 0) names.push(n); });
  const mode = sel.length ? 'some' : 'all';
  return '<div id="sw-wrap" style="display:none">' +
    '<label class="f">割り勘の対象</label>' +
    '<input type="hidden" id="f-splitmode" value="' + mode + '">' +
    '<input type="hidden" id="f-splitwith" value="' + esc(JSON.stringify(sel)) + '">' +
    '<div class="split-chips">' +
    '<button type="button" class="chip' + (mode === 'all' ? ' active' : '') + '" id="sw-mode-all" onclick="setSplitMode(\'all\')">全員</button>' +
    '<button type="button" class="chip' + (mode === 'some' ? ' active' : '') + '" id="sw-mode-some" onclick="setSplitMode(\'some\')">選ぶ</button></div>' +
    '<div id="sw-chips" style="display:' + (mode === 'some' ? '' : 'none') + '">' +
    '<div class="split-chips" id="sw-name-chips" style="margin-top:8px">' +
    (names.length ? names.map(n => '<button type="button" class="chip sw-name' + (sel.indexOf(n) >= 0 ? ' active' : '') + '" data-name="' + esc(n) + '" onclick="toggleSplitName(this)">' + esc(n) + '</button>').join('') : '<span class="field-note">候補はまだありません。下の欄から名前を追加できます（メンバー名や「支払った人」に入れた名前も候補になります）</span>') +
    '</div>' +
    /* v2.21：候補にない名前をその場で入力して追加できるようにする */
    '<div class="sw-addrow"><input type="text" id="sw-newname" placeholder="候補にない名前を入力（例：同行者の名前）">' +
    '<button type="button" class="btn ghost small" onclick="addSplitName()">追加</button></div>' +
    '</div>' +
    '<div class="field-note">「選ぶ」のときは、選んだ人だけで割り勘します（支払った人は全額を立て替えとして計上）</div></div>';
}
/* v2.21：割り勘対象に自由入力の名前を追加する。同名のチップがあればそれを選択状態にする */
function addSplitName() {
  const inp = document.getElementById('sw-newname');
  if (!inp) return;
  const name = inp.value.trim();
  if (!name) return;
  const box = document.getElementById('sw-name-chips');
  if (!box) return;
  let chip = null;
  box.querySelectorAll('.sw-name').forEach(b => { if (b.getAttribute('data-name') === name) chip = b; });
  if (!chip) {
    const note = box.querySelector('.field-note');
    if (note) note.remove();
    chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip sw-name';
    chip.setAttribute('data-name', name);
    chip.setAttribute('onclick', 'toggleSplitName(this)');
    chip.textContent = name;
    box.appendChild(chip);
  }
  chip.classList.add('active');
  inp.value = '';
  syncSplitWithHidden();
}
function markSplitMode() {
  const modeEl = document.getElementById('f-splitmode');
  if (!modeEl) return;
  const mode = modeEl.value;
  const a = document.getElementById('sw-mode-all'), s = document.getElementById('sw-mode-some'), c = document.getElementById('sw-chips');
  if (a) a.classList.toggle('active', mode === 'all');
  if (s) s.classList.toggle('active', mode === 'some');
  if (c) c.style.display = mode === 'some' ? '' : 'none';
}
function setSplitMode(m) { const el = document.getElementById('f-splitmode'); if (el) el.value = m; markSplitMode(); }
function toggleSplitName(btn) { btn.classList.toggle('active'); syncSplitWithHidden(); }
function syncSplitWithHidden() {
  const hid = document.getElementById('f-splitwith');
  if (!hid) return;
  const names = [];
  document.querySelectorAll('.sw-name.active').forEach(b => names.push(b.getAttribute('data-name')));
  hid.value = JSON.stringify(names);
}
function toggleSplitWithWrap() {
  const cb = document.getElementById('f-split');
  const wrap = document.getElementById('sw-wrap');
  if (wrap) wrap.style.display = (cb && cb.checked) ? '' : 'none';
  /* v2.22：割り勘を付けたときは「支払った人」が精算に必須であることを注記する */
  const note = document.getElementById('split-payer-note');
  if (note) note.style.display = (cb && cb.checked) ? '' : 'none';
  markSplitMode();
}
function readSplitWith() {
  const modeEl = document.getElementById('f-splitmode');
  const hid = document.getElementById('f-splitwith');
  if (!modeEl || !hid || modeEl.value !== 'some') return [];
  try { const v = JSON.parse(hid.value || '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string' && x) : []; } catch (e) { return []; }
}

/* ---------- v2.9：滞在・所要時間のプリセット ---------- */
function durPresetsHtml() {
  return '<div class="preset-chips">' + [30, 60, 90, 120, 180].map(n => '<button type="button" class="chip preset" onclick="setDurPreset(' + n + ')">' + n + '分</button>').join('') + '</div>';
}
function setDurPreset(n) { const el = document.getElementById('f-dur'); if (el) el.value = n; }

/* ---------- v2.9：予定の完了／複製・別日コピー ---------- */
function toggleItemDone(id) {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  const it = t.data.items.find(i => i.id === id); if (!it) return;
  it.done = !it.done;
  if (it.done) it.skipped = false;
  t.updatedAt = Date.now();
  save(); renderPlan();
}
function duplicateItem(id) {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  const idx = t.data.items.findIndex(i => i.id === id); if (idx < 0) return;
  const cp = Object.assign({}, t.data.items[idx], { id: uid(), tripId: t.id });
  stampEntry(cp, true);
  t.data.items.splice(idx + 1, 0, cp);
  t.updatedAt = Date.now();
  save(); closeModal(); renderPlan();
  showToast('複製しました');
}
function openCopyItemModal(id) {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  const it = t.data.items.find(i => i.id === id); if (!it) return;
  const days = tripDays(t).filter(d => d !== it.date);
  const label = it.kind === 'move' ? ('移動（' + (it.transport || '電車') + '）') : (it.title || '予定');
  openModal(modalHead('別の日にコピー') +
    '<div class="trip-name" style="font-size:15px">' + esc(label) + '</div>' +
    '<div class="trip-meta">' + fmtDate(it.date) + ' の項目を、別の日にコピーします。</div>' +
    (days.length
      ? '<label class="f">コピー先の日付</label><select id="cp-day">' + days.map(d => '<option value="' + d + '">' + fmtDate(d) + '</option>').join('') + '</select>' +
        '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" onclick="doCopyItemToDay(\'' + it.id + '\')">コピーする</button></div>'
      : '<div class="progress-note">コピー先になる別の日がありません。</div><div class="actions"><button class="btn" onclick="closeModal()">閉じる</button></div>'));
}
function doCopyItemToDay(id) {
  const t = getTrip(state.tripId); if (!t) return;
  const it = t.data.items.find(i => i.id === id); if (!it) return;
  const day = val('cp-day'); if (!day) return;
  const cp = Object.assign({}, it, { id: uid(), tripId: t.id, date: day });
  stampEntry(cp, true);
  t.data.items.push(cp);
  t.updatedAt = Date.now();
  save(); closeModal(); renderPlan();
  showToast(fmtDate(day) + ' にコピーしました');
}

/* ---------- v2.9：代替案メモ（日程サブタブの折りたたみ） ---------- */
function altPlanHtml(t, editable) {
  if (!state.day) return '';
  const alt = dayInfoOf(t, state.day).altPlan || '';
  if (!editable && !alt) return '';
  const inner = editable
    ? '<label class="f" style="margin-top:0">代替案メモ（雨天時・混雑時など）</label>' +
      '<textarea id="alt-text" placeholder="例：雨なら水族館に変更する、混んでいたら先にお土産を見る">' + esc(alt) + '</textarea>' +
      '<button class="btn ghost small" onclick="saveAltPlan()">代替案を保存</button>'
    : '<div class="trip-meta" style="margin-top:0">' + esc(alt) + '</div>';
  return '<details class="day-extra"><summary>代替案メモ' + (alt ? '（入力あり）' : '') + '</summary><div class="day-extra-body">' + inner + '</div></details>';
}
function saveAltPlan() {
  const t = getTrip(state.tripId); if (!t || !state.day) return;
  if (!guardEdit(t)) return;
  if (!t.data.dayInfo) t.data.dayInfo = {};
  const cur = Object.assign({}, dayInfoOf(t, state.day));
  cur.altPlan = val('alt-text');
  if (!cur.altPlan && !cur.memory) delete t.data.dayInfo[state.day];
  else t.data.dayInfo[state.day] = cur;
  t.updatedAt = Date.now();
  save(); renderPlan();
  showToast('代替案メモを保存しました');
}

/* ---------- v2.9：候補リスト（見つける） ---------- */
function candidatesHtml(t) {
  const editable = canEditTrip(t);
  const shared = isSharedTrip(t);
  const list = t.data.candidates || [];
  let h = '<h2 class="sec">候補リスト</h2>';
  /* v2.21：候補リストの役割（行きたい場所のメモ置き場）を、空かどうかによらず常時表示する */
  h += '<div class="progress-note">候補リストは「行きたい場所のメモ置き場」です。上のスポット検索や AI おすすめから追加したり、下のフォームから手入力でも追加できます。日程が決まったら「予定に追加」でタイムラインへ移せます。</div>';
  list.forEach(c => {
    h += '<div class="pack-item"><div class="nm">' + esc(c.title || '候補') + '<div class="memo">' + esc(genreOf(c)) + (c.memo ? ' ・ ' + esc(c.memo) : '') + (shared && c.byName ? ' ・ ' + esc(c.byName) : '') + '</div></div>' +
      (editable ? '<button class="btn ghost small" onclick="openCandidateToItem(\'' + c.id + '\')">予定に追加</button><button class="icon-btn" aria-label="削除" onclick="askDeleteCandidate(\'' + c.id + '\')">' + icon('x', 18) + '</button>' : '') + '</div>';
  });
  if (editable) {
    h += '<div class="card"><label class="f" style="margin-top:0">候補を追加</label><input type="text" id="c-title" placeholder="例：〇〇ラーメン">' +
      '<div class="ferr" id="err-ctitle"></div>' +
      '<label class="f">ジャンル</label><select id="c-genre">' + GENRES.map(g => '<option value="' + g.id + '">' + g.id + '</option>').join('') + '</select>' +
      '<label class="f">メモ（任意）</label><input type="text" id="c-memo" placeholder="">' +
      '<button class="btn block" onclick="addCandidate()">候補に追加</button></div>';
  }
  return h;
}
function addCandidate() {
  const t = getTrip(state.tripId);
  if (!guardEdit(t)) return;
  const title = val('c-title');
  setErr('err-ctitle', '');
  if (!title) { setErr('err-ctitle', 'タイトルを入力してください'); return; }
  if (!Array.isArray(t.data.candidates)) t.data.candidates = [];
  const c = { id: uid(), tripId: t.id, title, genre: val('c-genre') || 'その他', memo: val('c-memo') };
  stampEntry(c, true);
  t.data.candidates.push(c);
  t.updatedAt = Date.now();
  save(); renderPlan();
  showToast('候補に追加しました');
}
function askDeleteCandidate(cid) {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  const c = (t.data.candidates || []).find(x => x.id === cid);
  confirmModal({
    title: '候補を削除', danger: true, okLabel: '削除する',
    body: '「' + esc(c ? c.title : '') + '」を候補リストから削除します。',
    onOk: () => {
      t.data.candidates = t.data.candidates.filter(x => x.id !== cid);
      t.updatedAt = Date.now();
      save(); renderPlan();
      showToast('削除しました');
    }
  });
}
function openCandidateToItem(cid) {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  const c = (t.data.candidates || []).find(x => x.id === cid); if (!c) return;
  const days = tripDays(t);
  openModal(modalHead('予定に追加') +
    '<div class="trip-name" style="font-size:15px">' + esc(c.title || '候補') + '</div>' +
    '<div class="trip-meta">' + esc(genreOf(c)) + (c.memo ? ' ・ ' + esc(c.memo) : '') + '</div>' +
    (days.length
      ? '<label class="f">追加する日</label><select id="cand-day">' + days.map(d => '<option value="' + d + '"' + (d === state.day ? ' selected' : '') + '>' + fmtDate(d) + '</option>').join('') + '</select>' +
        '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" onclick="doCandidateToItem(\'' + c.id + '\')">追加</button></div>'
      : '<div class="progress-note">日程が設定された旅行で使えます。先に旅行情報で開始日と終了日を設定してください。</div><div class="actions"><button class="btn" onclick="closeModal()">閉じる</button></div>'));
}
function doCandidateToItem(cid) {
  const t = getTrip(state.tripId); if (!t) return;
  const c = (t.data.candidates || []).find(x => x.id === cid); if (!c) return;
  const day = val('cand-day'); if (!day) return;
  const ni = { id: uid(), tripId: t.id, date: day, kind: 'stay', genre: genreOf(c), title: c.title || '', memo: c.memo || '', startMin: null, stayMin: 60, cost: 0, category: '施設・観光費', payer: '', split: false };
  if (typeof c.lat === 'number' && typeof c.lng === 'number') { ni.lat = c.lat; ni.lng = c.lng; }
  stampEntry(ni, true);
  t.data.items.push(ni);
  t.data.candidates = t.data.candidates.filter(x => x.id !== cid);
  t.updatedAt = Date.now();
  save(); closeModal(); renderPlan();
  showToast(fmtDate(day) + ' の予定に追加しました');
}
function addPlaceToCandidates(i) {
  const r = discoverResults[i]; if (!r) return;
  const t = getTrip(state.tripId);
  if (!t) { showToast('先に旅行を選んでください'); return; }
  if (!guardEdit(t)) return;
  if (!Array.isArray(t.data.candidates)) t.data.candidates = [];
  /* v2.27：同じ場所の重複登録を防ぎ、追加が画面に反映されるようにする */
  if (t.data.candidates.some(x => (x.title || '') === (r.name || ''))) { showToast('すでに候補リストに入っています'); return; }
  const c = { id: uid(), tripId: t.id, title: r.name || '', genre: '観光', memo: r.formatted_address || '' };
  const loc = r.geometry && r.geometry.location;
  if (loc && typeof loc.lat === 'number' && typeof loc.lng === 'number') { c.lat = loc.lat; c.lng = loc.lng; }
  stampEntry(c, true);
  t.data.candidates.push(c);
  t.updatedAt = Date.now();
  save(); renderPlan();
  showToast('「' + (r.name || '') + '」を候補リストに入れました');
}

/* ---------- AI おすすめ（v2.20、サーバーに GROQ_API_KEY があるときだけ） ---------- */
let aiSpots = [];
let aiSpotsTripId = null;
let aiLoading = false;
function aiEnabled() { return !!appConfig.aiEnabled; }
function aiRecommendHtml(t) {
  if (!aiEnabled()) return '';
  let h = '<div class="card"><h2 class="sec" style="margin-top:0">AI おすすめ</h2>' +
    '<div class="trip-meta">目的地と今の予定をもとに、AI が行ってみたいスポットを提案します。</div>' +
    '<button class="btn block" onclick="fetchAiRecommend()"' + (aiLoading ? ' disabled' : '') + '>' + (aiLoading ? '考え中…' : 'AIにおすすめを聞く') + '</button>';
  if (aiSpotsTripId === t.id && aiSpots.length) {
    h += aiSpots.map((s, i) =>
      '<div class="pack-item"><div class="nm">' + esc(s.name) + '<div class="memo">' + esc(s.reason) + '</div></div>' +
      (canEditTrip(t)
        ? (s.added
          ? '<span class="tag">追加済み</span>'
          : '<button class="btn ghost small" onclick="addAiSpotToCandidates(' + i + ')">候補に追加</button>')
        : '') + '</div>').join('');
  }
  h += '</div>';
  return h;
}
async function fetchAiRecommend() {
  const t = getTrip(state.tripId); if (!t) return;
  if (aiLoading) return;
  aiLoading = true;
  renderPlan();
  try {
    const res = await apiFetch('/api/ai/recommend', { method: 'POST', body: JSON.stringify({ tripId: t.id }) });
    const b = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(b.error || 'おすすめを取得できませんでした', true); return; }
    aiSpots = (b.spots || []).map(s => ({ name: s.name || '', reason: s.reason || '', added: false }));
    aiSpotsTripId = t.id;
    if (!aiSpots.length) showToast('おすすめが見つかりませんでした', true);
  } catch (e) {
    showToast('サーバーに接続できませんでした', true);
  } finally {
    aiLoading = false;
    if (state.tab === 'plan') renderPlanSoft();
  }
}
function addAiSpotToCandidates(i) {
  const s = aiSpots[i]; if (!s) return;
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  if (!Array.isArray(t.data.candidates)) t.data.candidates = [];
  const c = { id: uid(), tripId: t.id, title: s.name || '', genre: '観光', memo: s.reason || '' };
  stampEntry(c, true);
  t.data.candidates.push(c);
  t.updatedAt = Date.now();
  s.added = true;
  save(); renderPlan();
  showToast('「' + (s.name || '') + '」を候補リストに入れました');
}

/* ---------- v2.9：予約控え（費用・宿） ---------- */
const BOOKING_KINDS = ['交通', '宿泊', '食事', '入場', 'その他'];
function bookingsHtml(t, editable) {
  const list = t.data.bookings || [];
  let h = '<div class="card" style="margin-top:16px"><h2 class="sec" style="margin-top:0">予約控え' + (list.length ? '<span class="count-badge">' + list.length + '件</span>' : '') + '</h2>';
  if (!list.length) h += '<div class="trip-meta">未登録です。新幹線・ホテル・レストランなどの予約番号や確認ページのURLをまとめておけます。</div>';
  list.forEach(b => {
    const link = b.url && /^https?:\/\//i.test(b.url) ? '<a class="maplink" target="_blank" rel="noopener" href="' + esc(b.url) + '">確認ページを開く</a><br>' : '';
    h += '<div style="margin-top:10px"><b>' + esc(b.title || '予約') + '</b> <span class="tag">' + esc(b.kind || 'その他') + '</span>' +
      '<div class="trip-meta">' +
      (b.date ? fmtDate(b.date) + '<br>' : '') +
      (b.code ? '予約番号：<span class="code-copy" onclick="copyBookingCode(\'' + b.id + '\')">' + esc(b.code) + '</span>（タップでコピー）<br>' : '') +
      link +
      (b.memo ? esc(b.memo) : '') +
      (isSharedTrip(t) && b.byName ? '<br>' + esc(b.byName) : '') +
      '</div>' +
      (editable ? '<div class="seg-btns"><button class="btn ghost small" onclick="openBookingEditor(\'' + b.id + '\')">編集</button><button class="btn danger-text small" onclick="askDeleteBooking(\'' + b.id + '\')">削除</button></div>' : '') + '</div>';
  });
  h += (editable ? '<button class="btn ghost block" onclick="openBookingEditor(null)">予約控えを追加</button>' : '') + '</div>';
  return h;
}
function openBookingEditor(id) {
  const t = getTrip(state.tripId);
  if (!guardEdit(t)) return;
  const b = id ? (t.data.bookings || []).find(x => x.id === id) : null;
  const dkey = 'booking-new-' + state.tripId; /* v2.27：下書きは旅行ごとに分ける */
  const dv = (fid, fallback) => b ? fallback : draftVal(dkey, fid, fallback);
  const kindOpts = BOOKING_KINDS.map(k => '<option value="' + k + '"' + (dv('bk-kind', b ? (b.kind || 'その他') : '交通') === k ? ' selected' : '') + '>' + k + '</option>').join('');
  openModal(modalHead(b ? '予約控えを編集' : '予約控えを追加') +
    '<label class="f">種別</label><select id="bk-kind">' + kindOpts + '</select>' +
    '<label class="f">タイトル<span class="req">*</span></label><input type="text" id="bk-title" value="' + esc(dv('bk-title', b ? b.title : '')) + '" placeholder="例：のぞみ12号／〇〇ホテル">' +
    '<div class="ferr" id="err-bktitle"></div>' +
    '<label class="f">日付（任意）</label><input type="date" id="bk-date" value="' + esc(dv('bk-date', b ? (b.date || '') : (state.day || t.start || ''))) + '">' +
    '<label class="f">予約番号（任意）</label><input type="text" id="bk-code" value="' + esc(dv('bk-code', b ? (b.code || '') : '')) + '" placeholder="例：ABC12345">' +
    '<label class="f">確認ページのURL（任意）</label><input type="text" id="bk-url" value="' + esc(dv('bk-url', b ? (b.url || '') : '')) + '" placeholder="https://">' + '<div class="field-note">ドメインだけでも自動で https:// を補います。</div>' +
    '<label class="f">メモ（任意）</label><textarea id="bk-memo" placeholder="座席・部屋タイプなど">' + esc(dv('bk-memo', b ? (b.memo || '') : '')) + '</textarea>' +
    '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" onclick="saveBooking(\'' + (id || '') + '\')">保存</button></div>',
    () => { if (!b) captureDraft(dkey, ['bk-kind', 'bk-title', 'bk-date', 'bk-code', 'bk-url', 'bk-memo']); });
}
function saveBooking(id) {
  const t = getTrip(state.tripId); if (!t) return;
  const title = val('bk-title');
  setErr('err-bktitle', '');
  if (!title) { setErr('err-bktitle', 'タイトルを入力してください'); return; }
  if (!Array.isArray(t.data.bookings)) t.data.bookings = [];
  const data = { kind: val('bk-kind') || 'その他', title, date: val('bk-date'), code: val('bk-code'), url: normUrl(val('bk-url')), memo: val('bk-memo') };
  if (id) {
    const target = t.data.bookings.find(x => x.id === id);
    Object.assign(target, data);
    stampEntry(target, false);
  } else {
    const nb = Object.assign({ id: uid(), tripId: t.id }, data);
    stampEntry(nb, true);
    t.data.bookings.push(nb);
  }
  t.updatedAt = Date.now();
  clearDraft('booking-new-' + t.id);
  modalSaved = true;
  save(); closeModal(); renderPlan();
}
function askDeleteBooking(id) {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  const b = (t.data.bookings || []).find(x => x.id === id);
  confirmModal({
    title: '予約控えを削除', danger: true, okLabel: '削除する',
    body: '「' + esc(b ? b.title : '') + '」を削除します。',
    onOk: () => {
      t.data.bookings = t.data.bookings.filter(x => x.id !== id);
      t.updatedAt = Date.now();
      save(); renderPlan();
      showToast('削除しました');
    }
  });
}
function copyTextValue(text) {
  if (!text) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => showToast('コピーしました')).catch(() => { window.prompt('この内容をコピーしてください', text); });
  } else {
    window.prompt('この内容をコピーしてください', text);
  }
}
function copyBookingCode(id) {
  const t = getTrip(state.tripId); if (!t) return;
  const b = (t.data.bookings || []).find(x => x.id === id);
  if (b) copyTextValue(b.code || '');
}

/* ---------- v2.9：記録・アルバム／更新履歴 ---------- */
function openAlbumModal() {
  const t = getTrip(state.tripId); if (!t) return;
  const editable = canEditTrip(t);
  const days = tripDays(t);
  const url = t.data.albumUrl || '';
  let h = modalHead('記録・アルバム') +
    '<label class="f" style="margin-top:0">アルバムのURL（Googleフォトなど）</label>';
  if (editable) h += '<input type="text" id="album-url" value="' + esc(url) + '" placeholder="https://">';
  else h += '<div class="trip-meta" style="margin-top:0">' + (url ? esc(url) : '未設定です。') + '</div>';
  if (url && /^https?:\/\//i.test(url)) h += '<a class="btn ghost block" style="text-decoration:none" target="_blank" rel="noopener" href="' + esc(url) + '">アルバムを開く</a>';
  h += '<div class="divider"><h2 class="sec" style="margin-top:0">日ごとの思い出メモ</h2>';
  if (!days.length) h += '<div class="progress-note">日程が設定されると、日ごとのメモを残せます。</div>';
  days.forEach(d => {
    const mem = dayInfoOf(t, d).memory || '';
    h += '<label class="f">' + fmtDate(d) + '</label>' + (editable
      ? '<textarea id="mem-' + d + '" placeholder="その日の感想など">' + esc(mem) + '</textarea>'
      : '<div class="trip-meta" style="margin-top:0">' + (mem ? esc(mem) : '（未記入）') + '</div>');
  });
  h += '</div>';
  h += editable
    ? '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" onclick="saveAlbum()">保存</button></div>'
    : '<div class="actions"><button class="btn" onclick="closeModal()">閉じる</button></div>';
  openModal(h);
}
function saveAlbum() {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  if (!t.data.dayInfo) t.data.dayInfo = {};
  t.data.albumUrl = normUrl(val('album-url'));
  tripDays(t).forEach(d => {
    const el = document.getElementById('mem-' + d);
    if (!el) return;
    const cur = Object.assign({}, dayInfoOf(t, d));
    cur.memory = el.value.trim();
    if (!cur.altPlan && !cur.memory) delete t.data.dayInfo[d];
    else t.data.dayInfo[d] = cur;
  });
  t.updatedAt = Date.now();
  save(); closeModal();
  showToast('記録を保存しました');
}
function openHistoryModal() {
  const t = getTrip(state.tripId); if (!t) return;
  const rows = [];
  t.data.items.forEach(x => { if (x.byName && x.stampAt) rows.push({ name: x.byName, at: x.stampAt, act: x.stampAct || '編集', label: x.title || (x.kind === 'move' ? '移動（' + (x.transport || '電車') + '）' : '予定') }); });
  t.data.expenses.forEach(x => { if (x.byName && x.stampAt) rows.push({ name: x.byName, at: x.stampAt, act: x.stampAct || '編集', label: x.title || x.category || '費用' }); });
  (t.data.candidates || []).forEach(x => { if (x.byName && x.stampAt) rows.push({ name: x.byName, at: x.stampAt, act: x.stampAct || '編集', label: x.title || '候補' }); });
  (t.data.bookings || []).forEach(x => { if (x.byName && x.stampAt) rows.push({ name: x.byName, at: x.stampAt, act: x.stampAct || '編集', label: x.title || '予約控え' }); });
  rows.sort((a, b) => b.at - a.at);
  const top = rows.slice(0, 20);
  const fmtAt = ts => { const d = new Date(ts); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  openModal(modalHead('更新履歴') +
    (top.length
      ? top.map(r => '<div class="hist-row"><span class="hist-at">' + fmtAt(r.at) + '</span>' + esc(r.name) + 'が「' + esc(r.label) + '」を' + esc(r.act) + '</div>').join('')
      : '<div class="progress-note">まだ記録がありません。予定や費用を追加・編集すると、ここに表示されます。</div>') +
    '<div class="actions"><button class="btn" onclick="closeModal()">閉じる</button></div>');
}

/* ---------- 宿泊施設 ---------- */
function openAccomEditor(id) {
  const t = getTrip(state.tripId);
  if (!guardEdit(t)) return;
  const a = id ? t.data.accommodations.find(x => x.id === id) : null;
  const dkey = 'accom-new-' + state.tripId; /* v2.27：下書きは旅行ごとに分ける */
  const dv = (fid, fallback) => a ? fallback : draftVal(dkey, fid, fallback);
  openModal(modalHead(a ? '宿泊施設を編集' : '宿泊施設を追加') +
    '<label class="f">施設名<span class="req">*</span></label><input type="text" id="a-name" value="' + esc(dv('a-name', a ? a.name : '')) + '" placeholder="例：〇〇ホテル">' +
    '<div class="ferr" id="err-aname"></div>' +
    '<label class="f">住所</label><input type="text" id="a-address" value="' + esc(dv('a-address', a ? a.address : '')) + '" placeholder="例：京都市東山区〇〇">' +
    '<div class="row2"><div><label class="f">チェックイン日</label>' + dateFieldHtml('a-cidate', dv('a-cidate', a ? a.checkInDate : t.start)) + '</div>' +
    '<div><label class="f">チェックアウト日</label>' + dateFieldHtml('a-codate', dv('a-codate', a ? a.checkOutDate : (t.start ? addDays(t.start, 1) : ''))) + '</div></div>' +
    '<div class="ferr" id="err-adates"></div>' +
    '<div class="row2"><div><label class="f">チェックイン時刻</label><input type="time" id="a-citime" value="' + esc(dv('a-citime', a ? a.checkInTime : '15:00')) + '"></div>' +
    '<div><label class="f">最終チェックイン</label><input type="time" id="a-lasttime" value="' + esc(dv('a-lasttime', a ? a.lastCheckInTime : '')) + '"></div></div>' +
    '<div class="row2"><div><label class="f">チェックアウト時刻</label><input type="time" id="a-cotime" value="' + esc(dv('a-cotime', a ? a.checkOutTime : '10:00')) + '"></div>' +
    '<div><label class="f">部屋番号</label><input type="text" id="a-room" value="' + esc(dv('a-room', a ? a.room : '')) + '" placeholder="任意"></div></div>' +
    '<label class="f">メモ</label><textarea id="a-memo" placeholder="予約番号・食事時間など">' + esc(dv('a-memo', a ? a.memo : '')) + '</textarea>' +
    '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" onclick="saveAccom(\'' + (id || '') + '\')">保存</button></div>',
    () => { if (!a) captureDraft(dkey, ['a-name', 'a-address', 'a-cidate', 'a-codate', 'a-citime', 'a-lasttime', 'a-cotime', 'a-room', 'a-memo']); });
  regDatePair('a-cidate', 'a-codate');   /* v2.26：チェックイン日⇔チェックアウト日の範囲をカレンダー側で制限 */
}
function saveAccom(id) {
  const t = getTrip(state.tripId); if (!t) return;
  const name = val('a-name');
  setErr('err-aname', ''); setErr('err-adates', '');
  if (!name) { setErr('err-aname', '施設名を入力してください'); return; }
  const ci = val('a-cidate'), co = val('a-codate');
  if (ci && co && co < ci) { setErr('err-adates', 'チェックアウト日はチェックイン日以降にしてください'); return; }
  const data = { name, address: val('a-address'), checkInDate: ci, checkOutDate: co, checkInTime: val('a-citime'), lastCheckInTime: val('a-lasttime'), checkOutTime: val('a-cotime'), room: val('a-room'), memo: val('a-memo') };
  if (id) Object.assign(t.data.accommodations.find(x => x.id === id), data);
  else t.data.accommodations.push(Object.assign({ id: uid(), tripId: t.id }, data));
  t.updatedAt = Date.now();
  clearDraft('accom-new-' + t.id);
  modalSaved = true;
  save(); closeModal(); renderPlan();
}
function askDeleteAccom(id) {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  const a = t.data.accommodations.find(x => x.id === id);
  confirmModal({
    title: '宿泊施設を削除', danger: true, okLabel: '削除する',
    body: '「' + esc(a ? a.name : '') + '」を削除します。',
    onOk: () => {
      t.data.accommodations = t.data.accommodations.filter(x => x.id !== id);
      t.updatedAt = Date.now();
      save(); renderPlan();
      showToast('削除しました');
    }
  });
}

/* ---------- 持ち物 ---------- */
const PACK_TEMPLATES = [
  { id: 'basic', label: '基本', items: [
    { name: '着替え', category: '衣類' }, { name: '下着・靴下', category: '衣類' }, { name: 'パジャマ', category: '衣類' },
    { name: '歯ブラシ・歯みがき粉', category: '洗面' }, { name: 'タオル', category: '洗面' }, { name: 'スマホ充電器', category: 'ガジェット' },
    { name: 'モバイルバッテリー', category: 'ガジェット' }, { name: '財布', category: '貴重品' }, { name: '常備薬', category: '健康' },
    { name: '折りたたみ傘', category: '日用品' }
  ] },
  { id: 'umi', label: '海', items: [
    { name: '水着', category: '衣類' }, { name: 'ラッシュガード', category: '衣類' }, { name: 'ビーチタオル', category: '日用品' },
    { name: '日焼け止め', category: '日用品' }, { name: 'サングラス', category: '日用品' }, { name: '帽子', category: '衣類' },
    { name: 'サンダル', category: '衣類' }, { name: '防水スマホケース', category: 'ガジェット' }, { name: '浮き輪・シュノーケル', category: '遊び' }
  ] },
  { id: 'yama', label: '山・キャンプ', items: [
    { name: '登山靴・歩きやすい靴', category: '装備' }, { name: 'リュック', category: '装備' }, { name: '雨具（レインウェア）', category: '装備' },
    { name: '防寒着', category: '衣類' }, { name: '帽子・手袋', category: '衣類' }, { name: 'ヘッドライト・懐中電灯', category: '装備' },
    { name: '水筒', category: '日用品' }, { name: '虫よけスプレー', category: '健康' }, { name: '絆創膏・常備薬', category: '健康' },
    { name: 'タオル', category: '洗面' }
  ] },
  { id: 'kaigai', label: '海外', items: [
    { name: 'パスポート', category: '貴重品' }, { name: '航空券（eチケット）', category: '貴重品' }, { name: 'クレジットカード', category: '貴重品' },
    { name: '現地通貨・現金', category: '貴重品' }, { name: '変換プラグ', category: 'ガジェット' }, { name: 'スマホ充電器', category: 'ガジェット' },
    { name: '着替え', category: '衣類' }, { name: '歯ブラシ・洗面用具', category: '洗面' }, { name: '常備薬', category: '健康' },
    { name: '海外旅行保険の控え', category: '書類' }
  ] },
  { id: 'fuyu', label: '冬の旅行', items: [
    { name: '厚手のコート', category: '衣類' }, { name: 'セーター・重ね着', category: '衣類' }, { name: 'ヒートテック等のインナー', category: '衣類' },
    { name: '手袋', category: '衣類' }, { name: 'マフラー', category: '衣類' }, { name: 'ニット帽', category: '衣類' },
    { name: '滑りにくい靴・ブーツ', category: '衣類' }, { name: 'カイロ', category: '日用品' }, { name: 'リップクリーム・保湿クリーム', category: '洗面' }
  ] }
];
function addPack() {
  const t = getTrip(state.tripId);
  if (!guardEdit(t)) return;
  const name = val('p-name');
  setErr('err-pname', '');
  if (!name) { setErr('err-pname', '持ち物の名前を入力してください'); return; }
  t.data.packing.push({ id: uid(), tripId: t.id, name, memo: val('p-memo'), checked: false });
  t.updatedAt = Date.now();
  save(); renderPlan();
}
function togglePack(id) {
  const t = getTrip(state.tripId); if (!t) return;
  const p = t.data.packing.find(x => x.id === id); if (!p) return;
  if (!guardEdit(t)) { renderPlan(); return; }
  p.checked = !p.checked;
  t.updatedAt = Date.now();
  save(); renderPlan();
}
function askDeletePack(id) {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  const p = t.data.packing.find(x => x.id === id);
  confirmModal({
    title: '持ち物を削除', danger: true, okLabel: '削除する',
    body: '「' + esc(p ? p.name : '') + '」を削除します。',
    onOk: () => {
      t.data.packing = t.data.packing.filter(x => x.id !== id);
      t.updatedAt = Date.now();
      save(); renderPlan();
      showToast('削除しました');
    }
  });
}

/* ----- 持ち物テンプレート／他の旅行からコピー ----- */
function packExistingNames(t) {
  const s = {};
  t.data.packing.forEach(p => { s[String(p.name || '').trim()] = true; });
  return s;
}
function applyPackAdditions(t, candidates) {
  const existing = packExistingNames(t);
  let added = 0, skipped = 0;
  candidates.forEach(c => {
    const name = String(c.name || '').trim();
    if (!name) return;
    if (existing[name]) { skipped++; return; }
    existing[name] = true;
    t.data.packing.push({ id: uid(), tripId: t.id, name, memo: c.memo || '', category: c.category || '', checked: false });
    added++;
  });
  if (added) { t.updatedAt = Date.now(); save(); }
  return { added, skipped };
}
function openPackTemplateModal() {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  const others = trips.filter(x => x.id !== t.id && x.data.packing.length);
  openModal(modalHead('テンプレートから追加') +
    '<label class="f" style="margin-top:0">テンプレートを選ぶ</label>' +
    '<div class="chips" style="padding-bottom:4px">' + PACK_TEMPLATES.map((tp, i) => '<button class="chip' + (i === 0 ? ' active' : '') + '" data-tpl="' + tp.id + '" onclick="selectPackTemplate(this)">' + tp.label + '</button>').join('') + '</div>' +
    '<div id="tpl-items"></div>' +
    '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" onclick="applyPackTemplate()">選択した項目を追加</button></div>' +
    '<div class="divider"><label class="f" style="margin-top:0">他の旅行からコピー</label>' +
    (others.length
      ? '<select id="tpl-copy-trip">' + others.map(x => '<option value="' + x.id + '">' + esc(x.name || '無題の旅行') + '（' + x.data.packing.length + '件）</option>').join('') + '</select>' +
        '<button class="btn ghost block" onclick="copyPackFromTrip()">この旅行の持ち物を取り込む</button>' +
        '<div class="progress-note">同じ名前の持ち物はスキップされます。</div>'
      : '<div class="progress-note">コピー元になる旅行がありません。</div>') +
    '</div>');
  renderPackTemplateItems(PACK_TEMPLATES[0].id);
}
function selectPackTemplate(btn) {
  document.querySelectorAll('.chip[data-tpl]').forEach(b => b.classList.toggle('active', b === btn));
  renderPackTemplateItems(btn.getAttribute('data-tpl'));
}
function renderPackTemplateItems(tplId) {
  const box = document.getElementById('tpl-items');
  if (!box) return;
  const t = getTrip(state.tripId); if (!t) return;
  const tp = PACK_TEMPLATES.find(x => x.id === tplId) || PACK_TEMPLATES[0];
  const existing = packExistingNames(t);
  box.setAttribute('data-tpl', tp.id);
  box.innerHTML = tp.items.map((it, i) => {
    const dup = !!existing[it.name];
    return '<label class="checkline tpl-line"><input type="checkbox" class="tpl-check" data-idx="' + i + '"' + (dup ? '' : ' checked') + '><span>' + esc(it.name) + ' <span class="memo">' + esc(it.category || '') + '</span>' + (dup ? ' <span class="memo">（追加済み）</span>' : '') + '</span></label>';
  }).join('');
}
function applyPackTemplate() {
  const t = getTrip(state.tripId); if (!t) return;
  const box = document.getElementById('tpl-items');
  const tp = PACK_TEMPLATES.find(x => x.id === (box ? box.getAttribute('data-tpl') : '')) || PACK_TEMPLATES[0];
  const picked = [];
  document.querySelectorAll('.tpl-check').forEach(cb => { if (cb.checked) picked.push(tp.items[Number(cb.getAttribute('data-idx'))]); });
  if (!picked.length) { showToast('追加する項目が選択されていません'); return; }
  const r = applyPackAdditions(t, picked);
  closeModal(); renderPlan();
  showToast(r.added + '件追加しました' + (r.skipped ? '（' + r.skipped + '件は重複のためスキップ）' : ''));
}
function copyPackFromTrip() {
  const t = getTrip(state.tripId); if (!t) return;
  const src = getTrip(val('tpl-copy-trip')); if (!src) return;
  const r = applyPackAdditions(t, src.data.packing.map(p => ({ name: p.name, memo: p.memo || '', category: p.category || '' })));
  closeModal(); renderPlan();
  showToast(r.added + '件取り込みました' + (r.skipped ? '（' + r.skipped + '件は重複のためスキップ）' : ''));
}

/* ---------- 見つける ---------- */
let discoverResults = [];
function discoverSearch() {
  const q = val('d-q');
  setErr('err-dq', '');
  if (!q) { setErr('err-dq', 'キーワードを入力してください'); return; }
  window.open(mapsSearchUrl(q), '_blank');
}
function discoverChip(el) {
  const q = el.getAttribute('data-q') || '';
  const input = document.getElementById('d-q');
  if (input) input.value = q;
  discoverPlacesSearch();
}

/* ---------- 設定 ---------- */
function renderSettings() {
  view.innerHTML = '<div class="page-title">設定</div>' +
    '<div class="card"><h2 class="sec" style="margin-top:0">アカウント</h2>' +
    '<div class="trip-meta">' + esc(account ? account.nickname : '') + '（' + esc(account ? account.email : '') + '）</div>' +
    '<div class="seg-btns"><button class="btn ghost" onclick="reloadFromServer()">再読み込み</button><button class="btn danger-text" onclick="askLogout()">ログアウト</button></div></div>' +
    ((account && account.isAdmin) ? '<div class="card"><h2 class="sec" style="margin-top:0">管理者</h2>' +
      '<div class="trip-meta">管理画面は VPN（Tailscale）接続時の専用ページに移りました。ユーザーと旅行の一覧確認、アカウントの停止・復帰、パスワード再設定リンクの発行は、VPN に接続した端末から管理ページを開いて行ってください。このアプリ内や通常の公開 URL からは開けません。</div></div>' : '') +
    notifyCardHtml() +
    '<div class="card"><h2 class="sec" style="margin-top:0">お問い合わせ</h2>' +
    '<div class="trip-meta">不具合の報告やご要望はこちらから送れます。返信はこの画面で確認できます（メール通知はありません）。</div>' +
    '<button class="btn ghost block" onclick="openInquiries()">お問い合わせを開く</button></div>' +
    '<div class="card"><h2 class="sec" style="margin-top:0">データ管理</h2>' +
    '<div class="trip-meta">旅行データはサーバーに保存されています。エクスポートは現在のサーバーデータから生成します。インポートした旅行は新しい旅行として追加されます。</div>' +
    '<button class="btn ghost block" onclick="exportData()">エクスポート（JSON）</button>' +
    '<label class="btn ghost block" style="margin-top:10px">インポート（JSON）<input type="file" accept="application/json" style="display:none" onchange="importData(this)"></label>' +
    '<div class="progress-note" id="import-result"></div></div>' +
    '<div class="card"><h2 class="sec" style="margin-top:0">アプリ情報</h2>' +
    '<div class="trip-meta">TabiLog v2.31<br>旅行管理／スケジュール（予定・移動の分離、時刻の自動計算、予定のジャンル、完了・スキップ、代替案メモ）／費用・予算／割り勘・精算（対象者の個別選択つき）／持ち物（テンプレート付き）／宿泊施設／予約控え／候補リスト／天気（Open-Meteo）／計画表の印刷／スポット検索（Yahoo!ローカルサーチ／Google Places、サーバー設定時）・所要時間の自動取得（サーバー設定時）／電車の経路・所要時間・乗り換え・運賃（NAVITIME、サーバー設定時）／航空便情報（サーバー設定時）／アカウント・共有（メール招待・招待リンク・LINE共有、オーナー/管理者/編集者/閲覧者）／旅行の複製／記録・アルバム／更新履歴（簡易）／Googleログイン（サーバー設定時）／通知／遅延時の調整提案／プルトゥリフレッシュ／管理画面（VPN専用ページ）／お問い合わせ／PWA（ホーム画面に追加可能）／本アイコン（favicon・ホーム画面・アプリ内ロゴ）／レスポンシブ対応（広い画面ではサイドバー表示と複数カラムレイアウト）／パスワード再設定（メール送信、または管理者からの再設定リンク）</div>' +
    '<div style="margin-top:10px;font-size:13px"><a href="privacy" style="color:var(--accent-dark)">プライバシーポリシー</a></div></div>';
}
async function reloadFromServer() {
  try {
    await flushSaves();
    await fetchTrips();
    render();
    showToast('最新の内容を読み込みました');
  } catch (e) {
    showToast('読み込めませんでした。通信環境を確認してください', true);
  }
}
function askLogout() {
  confirmModal({
    title: 'ログアウト', okLabel: 'ログアウト',
    body: 'ログアウトします。旅行データはサーバーに保存されているため、再度ログインすれば続きから使えます。',
    onOk: () => { clearAuth(); setSaveState('idle'); state.tripId = null; renderAuth('login'); }
  });
}

/* ---------- お問い合わせ（v2.20、アプリ内のみ・メール通知なし） ---------- */
let inquiryViewId = null;
function openInquiries() { inquiryViewId = null; state.tab = 'inquiries'; render(); }
function backToSettings() { state.tab = 'settings'; render(); }
function fmtTs(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const p = n => (n < 10 ? '0' : '') + n;
  return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function inquiryStatusTag(st) {
  if (st === 'open') return '<span class="tag stop">回答待ち</span>';
  if (st === 'answered') return '<span class="tag">回答済み</span>';
  return '<span class="tag">終了</span>';
}
function renderInquiries() {
  if (inquiryViewId) { renderInquiryThread(inquiryViewId); return; }
  view.innerHTML = '<div class="back-row"><button class="back-link" onclick="backToSettings()">' + icon('chevL', 18) + '設定に戻る</button></div>' +
    '<div class="page-title">お問い合わせ</div>' +
    '<button class="btn block" onclick="openNewInquiry()">新しいお問い合わせ</button>' +
    '<div id="inq-body" style="margin-top:14px"><div class="loading-wrap">読み込み中</div></div>';
  loadInquiryList();
}
async function loadInquiryList() {
  const body = document.getElementById('inq-body');
  if (!body) return;
  try {
    const res = await apiFetch('/api/inquiries');
    if (!res.ok) throw new Error('fetch failed');
    const data = await res.json();
    const list = data.inquiries || [];
    const b = document.getElementById('inq-body');
    if (!b) return;
    if (!list.length) {
      b.innerHTML = '<div class="empty">まだお問い合わせはありません。<br>不具合の報告やご要望があれば上のボタンから送ってください。</div>';
      return;
    }
    b.innerHTML = '<div class="card">' + list.map(q =>
      '<div class="member-row tap" style="cursor:pointer" onclick="openInquiryThread(\'' + q.id + '\')"><div class="who">' +
      '<div class="nm">' + esc(String(q.body || '').split('\n')[0] || '（本文なし）') + inquiryStatusTag(q.status) + '</div>' +
      '<div class="em">' + fmtTs(q.createdAt) + ' ・ 返信 ' + (q.replyCount || 0) + '件</div></div></div>'
    ).join('') + '</div>';
  } catch (e) {
    const b = document.getElementById('inq-body');
    if (b) b.innerHTML = '<div class="empty">読み込めませんでした。通信環境を確認してください。<br><button class="btn" onclick="loadInquiryList()">再試行</button></div>';
  }
}
function openInquiryThread(id) { inquiryViewId = id; renderInquiries(); }
function backToInquiries() { inquiryViewId = null; renderInquiries(); }
function renderInquiryThread(id) {
  view.innerHTML = '<div class="back-row"><button class="back-link" onclick="backToInquiries()">' + icon('chevL', 18) + 'お問い合わせ一覧に戻る</button></div>' +
    '<div class="page-title">お問い合わせ</div>' +
    '<div id="inq-thread"><div class="loading-wrap">読み込み中</div></div>';
  loadInquiryThread(id);
}
function inquiryMsgHtml(who, at, body) {
  return '<div class="inq-msg"><div class="who-line">' + esc(who) + ' ・ ' + fmtTs(at) + '</div>' +
    '<div class="body">' + esc(body) + '</div></div>';
}
async function loadInquiryThread(id) {
  try {
    const res = await apiFetch('/api/inquiries/' + encodeURIComponent(id));
    if (!res.ok) throw new Error('fetch failed');
    const data = await res.json();
    const el = document.getElementById('inq-thread');
    if (!el) return;
    const q = data.inquiry;
    const replies = data.replies || [];
    let h = '<div class="card">' + inquiryMsgHtml('自分', q.createdAt, q.body);
    replies.forEach(rp => { h += inquiryMsgHtml(rp.isAdmin ? '管理者' : '自分', rp.createdAt, rp.body); });
    h += '</div>';
    if (q.status === 'closed') {
      h += '<div class="card"><div class="trip-meta">この問い合わせは終了しています。新しい内容がある場合は、新しいお問い合わせから送ってください。</div></div>';
    } else {
      h += '<div class="card"><h2 class="sec" style="margin-top:0">返信する ' + inquiryStatusTag(q.status) + '</h2>' +
        '<textarea id="inq-reply-body" placeholder="追加で伝えたいこと"></textarea>' +
        '<div class="form-err" id="err-inq-reply"></div>' +
        '<button class="btn block" onclick="sendInquiryReply(\'' + q.id + '\')">返信を送信</button></div>';
    }
    el.innerHTML = h;
  } catch (e) {
    const el = document.getElementById('inq-thread');
    if (el) el.innerHTML = '<div class="empty">読み込めませんでした。通信環境を確認してください。<br><button class="btn" onclick="loadInquiryThread(\'' + id + '\')">再試行</button></div>';
  }
}
function openNewInquiry() {
  openModal(modalHead('新しいお問い合わせ') +
    '<div class="body-text"><p>不具合の報告やご要望を送れます。返信はお問い合わせ画面で確認できます（メール通知はありません）。</p></div>' +
    '<label class="f">内容<span class="req">*</span></label><textarea id="iq-body" placeholder="例：◯◯の画面で△△ができません"></textarea>' +
    '<div class="form-err" id="err-iq"></div>' +
    '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" onclick="sendNewInquiry()">送信する</button></div>');
}
async function sendNewInquiry() {
  const body = val('iq-body');
  setFormErr('err-iq', '');
  if (!body) { setFormErr('err-iq', '内容を入力してください'); return; }
  try {
    const res = await apiFetch('/api/inquiries', { method: 'POST', body: JSON.stringify({ body }) });
    const b = await res.json().catch(() => ({}));
    if (!res.ok) { setFormErr('err-iq', b.error || '送信できませんでした'); return; }
    closeModal();
    showToast('お問い合わせを送信しました');
    if (b.inquiry && b.inquiry.id) inquiryViewId = b.inquiry.id;
    state.tab = 'inquiries'; render();
  } catch (e) { setFormErr('err-iq', 'サーバーに接続できませんでした'); }
}
async function sendInquiryReply(id) {
  const body = val('inq-reply-body');
  setFormErr('err-inq-reply', '');
  if (!body) { setFormErr('err-inq-reply', '返信内容を入力してください'); return; }
  try {
    const res = await apiFetch('/api/inquiries/' + encodeURIComponent(id) + '/replies', { method: 'POST', body: JSON.stringify({ body }) });
    const b = await res.json().catch(() => ({}));
    if (!res.ok) { setFormErr('err-inq-reply', b.error || '送信できませんでした'); return; }
    showToast('返信を送信しました');
    loadInquiryThread(id);
  } catch (e) { setFormErr('err-inq-reply', 'サーバーに接続できませんでした'); }
}

function exportData() {
  const out = {
    app: 'tabilog', version: 2, exportedAt: new Date().toISOString(),
    trips: trips.map(t => {
      const p = buildTripPayload(t);
      return p;
    })
  };
  const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'tabilog-data.json'; document.body.appendChild(a); a.click(); a.remove(); /* v2.27：DOM に追加してからクリック（iOS のホーム画面アプリ対策） */
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function parseImportTrips(d) {
  /* v2形式（trips[].data）と v1形式（フラット）の両方を受ける */
  if (!d || !Array.isArray(d.trips)) return null;
  /* v2.27：旧ID・旧 tripId は持ち込まない（取り込み先で新しい ID を振る） */
  const stripIds = arr => (arr || []).map(x => { const c = Object.assign({}, x); delete c.id; c.tripId = ''; return c; });
  if (d.trips.length && d.trips[0] && d.trips[0].data) {
    return d.trips.map(t => {
      const data = {
        items: stripIds(t.data.items), expenses: stripIds(t.data.expenses),
        packing: stripIds(t.data.packing), accommodations: stripIds(t.data.accommodations),
        candidates: stripIds(t.data.candidates), bookings: stripIds(t.data.bookings),
        dayInfo: (t.data.dayInfo && typeof t.data.dayInfo === 'object' && !Array.isArray(t.data.dayInfo)) ? t.data.dayInfo : {},
        albumUrl: t.data.albumUrl || ''
      };
      if (t.data.cover) data.cover = t.data.cover;
      return {
        name: t.name || '', destination: t.destination || '', start: t.start || '', end: t.end || '',
        budget: t.budget || 0, memo: t.memo || '',
        data: data
      };
    });
  }
  const items = d.items || [], expenses = d.expenses || [], packing = d.packing || [], accoms = d.accommodations || [];
  return d.trips.map(t => ({
    name: t.name || '', destination: t.destination || '', start: t.start || '', end: t.end || '',
    budget: t.budget || 0, memo: t.memo || '',
    data: {
      items: stripIds(items.filter(i => i.tripId === t.id)), expenses: stripIds(expenses.filter(e => e.tripId === t.id)),
      packing: stripIds(packing.filter(p => p.tripId === t.id)), accommodations: stripIds(accoms.filter(a => a.tripId === t.id))
    }
  }));
}
function importData(input) {
  const f = input.files && input.files[0]; if (!f) return;
  const note = document.getElementById('import-result');
  const r = new FileReader();
  r.onload = async () => {
    let payloads = null;
    try { payloads = parseImportTrips(JSON.parse(r.result)); } catch (e) { payloads = null; }
    if (!payloads) { if (note) note.textContent = '読み込めませんでした。TabiLog のエクスポートファイルを指定してください。'; return; }
    if (!payloads.length) { if (note) note.textContent = '取り込む旅行がありませんでした。'; return; }
    confirmModal({
      title: 'データをインポート',
      body: payloads.length + '件の旅行を取り込みます。同じ旅行が重複して登録される場合があります。',
      okLabel: '取り込む',
      onOk: () => { runImportTrips(payloads, note); }
    });
  };
  r.readAsText(f);
  input.value = '';
}
async function runImportTrips(payloads, note) {
  if (note) note.textContent = '取り込み中…（' + payloads.length + '件）';
  let ok = 0, ng = 0, firstErr = '';
  for (const p of payloads) {
    try {
      const res = await apiFetch('/api/trips', { method: 'POST', body: JSON.stringify(p) });
      if (res.ok) ok++;
      else {
        ng++;
        if (!firstErr) {
          const body = await res.json().catch(() => ({}));
          firstErr = body.error || ('サーバーエラー（HTTP ' + res.status + '）');
        }
      }
    } catch (e) { ng++; if (!firstErr) firstErr = 'サーバーに接続できませんでした'; }
  }
  try { await fetchTrips(); } catch (e) { /* ignore */ }
  if (note) note.textContent = '取り込みが完了しました（成功 ' + ok + '件' + (ng ? '／失敗 ' + ng + '件' : '') + '）。' +
    (ng ? '失敗した理由（最初の1件）：' + firstErr + (ok ? ' 成功分はホームで確認してください。' : '') : 'ホームで確認してください。');
  /* v2.27：全件失敗のときは成功トーストを出さない */
  if (ok === 0 && ng > 0) showToast('インポートできませんでした：' + firstErr, true);
  else if (ng > 0) showToast(ok + '件を取り込み、' + ng + '件は失敗しました', true);
  else showToast('インポートしました（' + ok + '件）');
}

/* ---------- 共有 ---------- */
const inviteLinksCache = {};
const viewLinksCache = {}; /* v2.31：見るだけ公開リンク */
function openShareModal(tripId) {
  const t = getTrip(tripId); if (!t) return;
  openModal(modalHead('共有') + '<div id="share-box">' + shareBoxInner(t) + '</div>');
  if (!membersCache[t.id]) loadMembers(t);
  const myRole = t.myRole || 'viewer';
  if (myRole === 'owner' || myRole === 'admin') { loadInviteLinks(t); loadViewLinks(t); }
}
function shareBoxInner(t) {
  const members = membersCache[t.id];
  if (!members) return '<div class="progress-note">メンバーを読み込み中…</div>';
  const myRole = t.myRole || 'viewer';
  const manage = myRole === 'owner' || myRole === 'admin';
  let h = members.map(m => {
    const isOwnerRow = m.role === 'owner';
    const isMe = account && m.userId === account.id;
    let row = '<div class="member-row"><div class="who"><div class="nm">' + esc(m.nickname) + (isMe ? '（あなた）' : '') + '</div>' + (m.email ? '<div class="em">' + esc(m.email) + '</div>' : '') + '</div><span class="tag">' + roleLabel(m.role) + '</span>'; /* v2.27：メールはサーバーが権限で絞る。無い場合は行ごと出さない */
    if (manage && !isOwnerRow) {
      row += '<select aria-label="役割" onchange="changeMemberRole(\'' + jsstr(t.id) + '\',\'' + jsstr(m.userId) + '\',this.value)">' +
        ['admin', 'editor', 'viewer'].map(r => '<option value="' + r + '"' + (m.role === r ? ' selected' : '') + '>' + roleLabel(r) + '</option>').join('') + '</select>' +
        '<button class="icon-btn" aria-label="メンバーを外す" onclick="askRemoveMember(\'' + jsstr(t.id) + '\',\'' + jsstr(m.userId) + '\',\'' + jsstr(m.nickname) + '\')">' + icon('x', 18) + '</button>';
    }
    return row + '</div>';
  }).join('');
  if (manage) {
    h += '<label class="f">メールアドレスで招待</label><input type="email" id="inv-email" placeholder="相手のメールアドレス">' +
      '<div class="ferr" id="err-inv"></div>' +
      '<label class="f">役割</label><select id="inv-role"><option value="viewer">閲覧者</option><option value="editor">編集者</option><option value="admin">管理者</option></select>' +
      '<button class="btn block" id="inv-btn" onclick="inviteMember(\'' + t.id + '\')">招待</button>' +
      '<div class="progress-note">相手が TabiLog に登録済みのメールアドレスを指定してください。</div>';
    h += inviteLinksHtml(t);
    h += viewLinksHtml(t);
  }
  if (myRole !== 'owner') {
    h += '<button class="btn danger-text block" onclick="askLeaveTrip(\'' + t.id + '\')">この旅行から退出する</button>';
  }
  return h;
}
function refreshShareBox(t) {
  const box = document.getElementById('share-box');
  if (box) box.innerHTML = shareBoxInner(t);
}
async function loadMembers(t) {
  if (!authToken) return;
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id) + '/members');
    if (!res.ok) { const box = document.getElementById('share-box'); if (box) box.innerHTML = '<div class="progress-note">メンバーを読み込めませんでした。再度開いてください。</div>'; return; }
    const body = await res.json();
    membersCache[t.id] = body.members || [];
    refreshShareBox(t);
  } catch (e) {
    const box = document.getElementById('share-box');
    if (box) box.innerHTML = '<div class="progress-note">メンバーを読み込めませんでした。通信環境を確認してください。</div>';
  }
}
async function inviteMember(localId) {
  const t = getTrip(localId); if (!t) return;
  const email = val('inv-email');
  const role = val('inv-role') || 'viewer';
  setErr('err-inv', '');
  if (!email) { setErr('err-inv', 'メールアドレスを入力してください'); return; }
  if (!validEmail(email)) { setErr('err-inv', 'メールアドレスの形式が正しくありません'); return; }
  const btn = document.getElementById('inv-btn');
  if (btn) btn.disabled = true;
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id) + '/members', { method: 'POST', body: JSON.stringify({ email, role }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { setErr('err-inv', body.error || '招待できませんでした'); if (btn) btn.disabled = false; return; }
    delete membersCache[t.id];
    t.memberCount = (t.memberCount || 0) + 1;
    await loadMembers(t);
    showToast(email + ' を招待しました');
  } catch (e) {
    setErr('err-inv', 'サーバーに接続できませんでした。通信環境を確認してください');
    if (btn) btn.disabled = false;
  }
}
async function changeMemberRole(localId, targetUserId, role) {
  const t = getTrip(localId); if (!t) return;
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id) + '/members/' + encodeURIComponent(targetUserId), { method: 'PUT', body: JSON.stringify({ role }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(body.error || '役割を変更できませんでした', true); refreshShareBox(t); return; }
    delete membersCache[t.id];
    await loadMembers(t);
    showToast('役割を変更しました');
  } catch (e) { showToast('サーバーに接続できませんでした', true); }
}
function askRemoveMember(localId, targetUserId, nickname) {
  const t = getTrip(localId); if (!t) return;
  confirmModal({
    title: 'メンバーを外す', danger: true, okLabel: '外す',
    body: '「' + esc(nickname || '') + '」をこの旅行の共有から外します。',
    onOk: async () => {
      try {
        const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id) + '/members/' + encodeURIComponent(targetUserId), { method: 'DELETE' });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) { showToast(body.error || '外せませんでした', true); return; }
        delete membersCache[t.id];
        if (t.memberCount) t.memberCount--;
        openShareModal(t.id);
        showToast('メンバーを外しました');
      } catch (e) { showToast('サーバーに接続できませんでした', true); }
    }
  });
}
function askLeaveTrip(localId) {
  const t = getTrip(localId); if (!t || !account) return;
  confirmModal({
    title: '旅行から退出', danger: true, okLabel: '退出する',
    body: '「' + esc(t.name || '無題の旅行') + '」から退出します。再度招待されるまで、この旅行は表示されません。',
    onOk: async () => {
      try {
        const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id) + '/members/' + encodeURIComponent(account.id), { method: 'DELETE' });
        if (!res.ok) { const b = await res.json().catch(() => ({})); showToast(b.error || '退出できませんでした', true); return; }
        delete membersCache[t.id];
        selectTrip(null);
        await fetchTrips().catch(() => {});
        state.tab = 'home';
        render();
        showToast('退出しました');
      } catch (e) { showToast('サーバーに接続できませんでした', true); }
    }
  });
}

/* ---------- 招待リンク ---------- */
function inviteLinkUrl(token) {
  return location.origin + serverBase() + '/#join=' + token;
}
function inviteLinksHtml(t) {
  const links = inviteLinksCache[t.id];
  let h = '<div class="divider"><h2 class="sec" style="margin-top:0">招待リンク</h2>' +
    '<div class="trip-meta">リンクを知っている人が、ログイン後にそのまま参加できます。管理者の招待はメールアドレス指定から行えます。</div>' +
    '<label class="f">役割</label><select id="invl-role"><option value="viewer">閲覧者</option><option value="editor">編集者</option></select>' +
    '<div class="ferr" id="err-invl"></div>' +
    '<button class="btn ghost-accent block" id="invl-btn" onclick="createInviteLink(\'' + t.id + '\')">リンクを発行</button>' +
    '<button class="btn line block" id="invl-line-btn" onclick="createInviteLinkAndShareLine(\'' + t.id + '\')">LINEで送る</button>' +
    '<div class="progress-note">「LINEで送る」は、上の役割でリンクを発行してそのまま LINE の共有画面を開きます。</div>';
  if (!links) {
    h += '<div class="progress-note">発行済みリンクを読み込み中…</div>';
  } else if (!links.length) {
    h += '<div class="progress-note">発行済みのリンクはありません。</div>';
  } else {
    h += links.map(l => {
      const url = l.url || inviteLinkUrl(l.token);
      return '<div class="invite-link-row"><div class="il-main"><span class="tag">' + roleLabel(l.role) + '</span>' +
        '<input type="text" readonly value="' + esc(url) + '" onclick="this.select()" aria-label="招待リンクのURL"></div>' +
        '<button class="btn line small" onclick="shareInviteLinkViaLine(\'' + t.id + '\',\'' + esc(url) + '\')">LINEで送る</button>' +
        '<button class="btn ghost small" onclick="toggleQrBox(this,\'' + esc(url) + '\')">QR</button>' +
        '<button class="btn ghost small" onclick="copyInviteLink(this,\'' + esc(url) + '\')">コピー</button>' +
        '<button class="btn danger-text small" onclick="askRevokeInviteLink(\'' + t.id + '\',\'' + l.token + '\')">失効</button></div>';
    }).join('');
  }
  return h + '</div>';
}
async function loadInviteLinks(t) {
  if (!authToken) return;
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id) + '/invite-links');
    if (!res.ok) { inviteLinksCache[t.id] = inviteLinksCache[t.id] || []; refreshShareBox(t); return; }
    const body = await res.json();
    inviteLinksCache[t.id] = body.links || [];
    refreshShareBox(t);
  } catch (e) {
    inviteLinksCache[t.id] = inviteLinksCache[t.id] || [];
    refreshShareBox(t);
  }
}
async function createInviteLink(localId) {
  const t = getTrip(localId); if (!t) return;
  const role = val('invl-role') || 'viewer';
  setErr('err-invl', '');
  const btn = document.getElementById('invl-btn');
  if (btn) btn.disabled = true;
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id) + '/invite-links', { method: 'POST', body: JSON.stringify({ role }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { setErr('err-invl', body.error || 'リンクを発行できませんでした'); if (btn) btn.disabled = false; return; }
    if (!inviteLinksCache[t.id]) inviteLinksCache[t.id] = [];
    inviteLinksCache[t.id].unshift(body);
    refreshShareBox(t);
    showToast('招待リンクを発行しました');
  } catch (e) {
    setErr('err-invl', 'サーバーに接続できませんでした。通信環境を確認してください');
    if (btn) btn.disabled = false;
  }
}
function copyInviteLink(btn, url) {
  const done = () => { if (btn) { const old = btn.textContent; btn.textContent = 'コピーしました'; setTimeout(() => { btn.textContent = old; }, 1600); } };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(done).catch(() => { window.prompt('このURLをコピーしてください', url); });
  } else {
    window.prompt('このURLをコピーしてください', url);
  }
}
/* LINE 共有：公式の lineit/share 形式（url=招待URL、text=共有文）で新しいタブを開く */
function lineShareUrl(t, url) {
  const text = '『' + (t.name || '無題の旅行') + '』の旅行計画に招待します';
  return 'https://social-plugins.line.me/lineit/share?url=' + encodeURIComponent(url) + '&text=' + encodeURIComponent(text);
}
function shareInviteLinkViaLine(localId, url) {
  const t = getTrip(localId); if (!t) return;
  window.open(lineShareUrl(t, url), '_blank', 'noopener');
}
/* リンク未発行でもワンアクションで送れる導線：発行してそのまま LINE 共有を開く。
   ポップアップブロック対策として、クリック直後に空タブを先に開いておく */
async function createInviteLinkAndShareLine(localId) {
  const t = getTrip(localId); if (!t) return;
  const role = val('invl-role') || 'viewer';
  setErr('err-invl', '');
  const btn = document.getElementById('invl-line-btn');
  const createBtn = document.getElementById('invl-btn');
  if (btn) btn.disabled = true;
  if (createBtn) createBtn.disabled = true;
  const win = window.open('', '_blank');
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id) + '/invite-links', { method: 'POST', body: JSON.stringify({ role }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (win) win.close();
      setErr('err-invl', body.error || 'リンクを発行できませんでした');
      if (btn) btn.disabled = false;
      if (createBtn) createBtn.disabled = false;
      return;
    }
    if (!inviteLinksCache[t.id]) inviteLinksCache[t.id] = [];
    inviteLinksCache[t.id].unshift(body);
    refreshShareBox(t);
    const url = body.url || inviteLinkUrl(body.token);
    if (win) {
      win.location.href = lineShareUrl(t, url);
      showToast('招待リンクを発行しました');
    } else {
      /* 空タブがブロックされた場合は発行だけ完了し、一覧のボタンへ誘導する */
      showToast('招待リンクを発行しました。一覧の「LINEで送る」から送ってください');
    }
  } catch (e) {
    if (win) win.close();
    setErr('err-invl', 'サーバーに接続できませんでした。通信環境を確認してください');
    if (btn) btn.disabled = false;
    if (createBtn) createBtn.disabled = false;
  }
}

/* v2.31：QRコード表示（qr.js＝qrcode-generator、同梱）。招待リンク・見るだけリンク共用 */
function toggleQrBox(btn, url) {
  const row = btn.closest('.invite-link-row');
  if (!row) return;
  const old = row.querySelector('.il-qr');
  if (old) { old.remove(); return; }
  const box = document.createElement('div');
  box.className = 'il-qr';
  try {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    box.innerHTML = qr.createSvgTag(5, 10);
  } catch (e) {
    box.innerHTML = '<div class="progress-note">QRコードを生成できませんでした</div>';
  }
  row.appendChild(box);
}

/* ---------- 見るだけ公開リンク（v2.31） ---------- */
function viewLinkUrl(token) {
  return location.origin + serverBase() + '/view#v=' + token;
}
function viewLinksHtml(t) {
  const links = viewLinksCache[t.id];
  let h = '<div class="divider"><h2 class="sec" style="margin-top:0">見るだけリンク</h2>' +
    '<div class="trip-meta">ログインなしで計画表だけを見せられるリンクです。費用・予約控え・メンバー情報は含まれません。</div>' +
    '<div class="ferr" id="err-vl"></div>' +
    '<button class="btn ghost-accent block" id="vl-btn" onclick="createViewLink(\'' + t.id + '\')">リンクを発行</button>';
  if (!links) {
    h += '<div class="progress-note">発行済みリンクを読み込み中…</div>';
  } else if (!links.length) {
    h += '<div class="progress-note">発行済みのリンクはありません。</div>';
  } else {
    h += links.map(l => {
      const url = l.url || viewLinkUrl(l.token);
      return '<div class="invite-link-row"><div class="il-main">' +
        '<input type="text" readonly value="' + esc(url) + '" onclick="this.select()" aria-label="見るだけリンクのURL"></div>' +
        '<button class="btn ghost small" onclick="toggleQrBox(this,\'' + esc(url) + '\')">QR</button>' +
        '<button class="btn ghost small" onclick="copyInviteLink(this,\'' + esc(url) + '\')">コピー</button>' +
        '<button class="btn danger-text small" onclick="askRevokeViewLink(\'' + t.id + '\',\'' + l.token + '\')">失効</button></div>';
    }).join('');
  }
  return h + '</div>';
}
async function loadViewLinks(t) {
  if (!authToken) return;
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id) + '/view-links');
    if (!res.ok) { viewLinksCache[t.id] = viewLinksCache[t.id] || []; refreshShareBox(t); return; }
    const body = await res.json();
    viewLinksCache[t.id] = body.links || [];
    refreshShareBox(t);
  } catch (e) {
    viewLinksCache[t.id] = viewLinksCache[t.id] || [];
    refreshShareBox(t);
  }
}
async function createViewLink(localId) {
  const t = getTrip(localId); if (!t) return;
  setErr('err-vl', '');
  const btn = document.getElementById('vl-btn');
  if (btn) btn.disabled = true;
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id) + '/view-links', { method: 'POST', body: '{}' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { setErr('err-vl', body.error || 'リンクを発行できませんでした'); if (btn) btn.disabled = false; return; }
    if (!viewLinksCache[t.id]) viewLinksCache[t.id] = [];
    viewLinksCache[t.id].unshift(body);
    refreshShareBox(t);
    showToast('見るだけリンクを発行しました');
  } catch (e) {
    setErr('err-vl', 'サーバーに接続できませんでした。通信環境を確認してください');
    if (btn) btn.disabled = false;
  }
}
function askRevokeViewLink(localId, token) {
  const t = getTrip(localId); if (!t) return;
  confirmModal({
    title: '見るだけリンクを失効', danger: true, okLabel: '失効する',
    body: 'このリンクを失効します。リンクを知っていても、今後は計画を見られなくなります。',
    onOk: async () => {
      try {
        const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id) + '/view-links/' + encodeURIComponent(token), { method: 'DELETE' });
        if (!res.ok) { const b = await res.json().catch(() => ({})); showToast(b.error || '失効できませんでした', true); return; }
        viewLinksCache[t.id] = (viewLinksCache[t.id] || []).filter(l => l.token !== token);
        openShareModal(t.id);
        showToast('見るだけリンクを失効しました');
      } catch (e) {
        showToast('サーバーに接続できませんでした', true);
      }
    }
  });
}
function askRevokeInviteLink(localId, token) {
  const t = getTrip(localId); if (!t) return;
  confirmModal({
    title: '招待リンクを失効', danger: true, okLabel: '失効する',
    body: 'この招待リンクを失効します。リンクを知っていても、今後は参加できなくなります。',
    onOk: async () => {
      try {
        const res = await apiFetch('/api/trips/' + encodeURIComponent(t.id) + '/invite-links/' + encodeURIComponent(token), { method: 'DELETE' });
        if (!res.ok) { const b = await res.json().catch(() => ({})); showToast(b.error || '失効できませんでした', true); return; }
        inviteLinksCache[t.id] = (inviteLinksCache[t.id] || []).filter(l => l.token !== token);
        openShareModal(t.id);
        showToast('招待リンクを失効しました');
      } catch (e) { showToast('サーバーに接続できませんでした', true); }
    }
  });
}
/* 起動時の #join=<token> を保持し、ログイン後に参加確認を出す */
let pendingJoinToken = '';
let joinProcessing = false;
function clearJoinToken() { pendingJoinToken = ''; try { sessionStorage.removeItem('tabilog_join'); } catch (e) { /* ignore */ } }
function captureJoinTokenFromHash() {
  const m = /#join=([^&]+)/.exec(location.hash || '');
  if (!m) {
    /* v2.27：Googleログインのリダイレクトや再読み込みで消えた招待を、保存分から復元する */
    try { pendingJoinToken = sessionStorage.getItem('tabilog_join') || ''; } catch (e) { pendingJoinToken = ''; }
    return;
  }
  pendingJoinToken = decodeURIComponent(m[1]);
  try { sessionStorage.setItem('tabilog_join', pendingJoinToken); } catch (e) { /* ignore */ }
  try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
}
async function processPendingJoin() {
  if (!pendingJoinToken || !account || joinProcessing) return;
  const token = pendingJoinToken;
  joinProcessing = true;
  try {
    const res = await apiFetch('/api/invite-links/' + encodeURIComponent(token));
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.trip) {
      clearJoinToken();
      showToast(body.error || '招待リンクが無効です', true);
      return;
    }
    const info = body.trip;
    openModal(modalHead('旅行への招待') +
      '<div class="body-text">「' + esc(info.name || '無題の旅行') + '」に招待されています。</div>' +
      '<div class="trip-meta">' + (info.destination ? esc(info.destination) + '<br>' : '') +
      (info.start ? fmtDate(info.start) + ' 〜 ' + fmtDate(info.end) + '<br>' : '') +
      '役割：' + roleLabel(body.role) + '</div>' +
      (body.alreadyMember
        ? '<div class="progress-note">あなたは既にこの旅行のメンバーです。</div><div class="actions"><button class="btn ghost" onclick="closeModal()">閉じる</button><button class="btn" onclick="acceptJoin(\'' + jsstr(token) + '\',\'' + jsstr(info.id) + '\')">旅行を開く</button></div>'
        : '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" id="join-btn" onclick="acceptJoin(\'' + jsstr(token) + '\',\'' + jsstr(info.id) + '\')">参加する</button></div>'));
  } catch (e) {
    /* 接続できない場合はトークンを保持し、次回ログイン時に再試行する */
  }
  joinProcessing = false;
}
async function acceptJoin(token, tripId) {
  const btn = document.getElementById('join-btn');
  if (btn) btn.disabled = true;
  try {
    const res = await apiFetch('/api/invite-links/' + encodeURIComponent(token) + '/accept', { method: 'POST', body: JSON.stringify({}) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(body.error || '参加できませんでした', true); if (btn) btn.disabled = false; return; }
    clearJoinToken();
    await fetchTrips().catch(() => {});
    closeModal();
    openTrip(body.tripId || tripId);
    showToast('旅行に参加しました');
  } catch (e) {
    showToast('サーバーに接続できませんでした', true);
    if (btn) btn.disabled = false;
  }
}

/* ---------- 天気（Open-Meteo、APIキー不要） ---------- */
var WX = {};
try { WX = JSON.parse(localStorage.getItem('tabilog_wx') || '{}'); } catch (e) { WX = {}; }
function wxLabel(code) {
  if (code === 0) return '快晴';
  if (code === 1) return '晴れ';
  if (code === 2) return '晴れ時々曇り';
  if (code === 3) return '曇り';
  if (code === 45 || code === 48) return '霧';
  if (code >= 51 && code <= 55) return '霧雨';
  if (code === 56 || code === 57) return '凍る霧雨';
  if (code >= 61 && code <= 65) return '雨';
  if (code === 66 || code === 67) return '凍る雨';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return '雪';
  if (code >= 80 && code <= 82) return 'にわか雨';
  if (code === 95) return '雷雨';
  if (code === 96 || code === 99) return '雷雨（雹あり）';
  return '—';
}
async function fetchWeather(tripId) {
  const t = getTrip(tripId); if (!t || !t.destination) return;
  const line = document.getElementById('wx-line');
  if (line) line.innerHTML = '<span>天気を取得中…</span>';
  try {
    const g = await (await fetch('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(t.destination) + '&count=1&language=ja&format=json')).json();
    if (!g.results || !g.results.length) throw new Error('目的地が見つかりませんでした');
    const p = g.results[0];
    /* v2.27：予報は約16日先まで。範囲を超える分は切り取って取得する */
    const maxDate = addDays(todayStr(), 15);
    if (t.start > maxDate) throw new Error('予報の提供範囲外です（出発が近づいたら表示されます）');
    const endClamped = t.end > maxDate ? maxDate : t.end;
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + p.latitude + '&longitude=' + p.longitude +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Asia%2FTokyo&start_date=' + t.start + '&end_date=' + endClamped;
    const f = await (await fetch(url)).json();
    if (!f.daily || !f.daily.time) throw new Error('予報の提供範囲外です（出発が近づいたら表示されます）');
    WX[tripId] = {
      placeName: (p.name || '') + (p.admin1 ? '（' + p.admin1 + '）' : ''), fetchedOn: todayStr(),
      dest: t.destination, start: t.start, end: t.end,
      days: f.daily.time.map((d, i) => ({ date: d, code: f.daily.weather_code[i], tmax: f.daily.temperature_2m_max[i], tmin: f.daily.temperature_2m_min[i], pop: f.daily.precipitation_probability_max ? f.daily.precipitation_probability_max[i] : null }))
    };
  } catch (e) {
    WX[tripId] = { error: '天気を取得できませんでした：' + (e && e.message ? e.message : '通信エラー'), dest: t.destination, start: t.start, end: t.end };
  }
  try { localStorage.setItem('tabilog_wx', JSON.stringify(WX)); } catch (e) { /* ignore */ }
  if (state.tripId === tripId) renderPlanSoft();
}

/* ---------- 計画表（印刷用） ---------- */
function openPrintView(tripId) {
  const t = getTrip(tripId); if (!t) return;
  const days = tripDays(t);
  const total = tripTotalCost(t);
  const byCat = tripCostByCategory(t);
  const accoms = t.data.accommodations;
  const packs = t.data.packing;
  let h = '<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>' + esc(t.name) + ' - 旅行計画表</title>' +
    '<style>@page{size:A4;margin:14mm 12mm 16mm;@bottom-center{content:counter(page) " / " counter(pages);font-size:10px;color:#8A8A95}}body{font-family:sans-serif;color:#26282E;margin:24px;font-size:13px;-webkit-print-color-adjust:exact;print-color-adjust:exact}h1{font-size:21px;margin:0 0 4px}h2{font-size:15px;border-bottom:2px solid #15A3B8;padding-bottom:3px;margin:20px 0 8px;break-after:avoid}.meta{color:#8A8A95;font-size:12.5px}table{width:100%;border-collapse:collapse;font-size:13px}td,th{border-bottom:1px solid #E3E3EA;padding:5px 6px;text-align:left;vertical-align:top}tr{break-inside:avoid}.time{white-space:nowrap;font-weight:700}.move{color:#55565E}.sum td{border:none;padding:2px 6px}.day{break-inside:avoid}button{font-size:14px;padding:8px 16px}@media print{body{margin:0}button{display:none}}</style></head><body>' +
    '<button onclick="window.print()">印刷する</button>' +
    '<h1>' + esc(t.name || '旅行計画') + '</h1><div class="meta">' +
    (t.destination ? '目的地：' + esc(t.destination) + ' ／ ' : '') + (t.start ? '期間：' + fmtDate(t.start) + ' 〜 ' + fmtDate(t.end) : '') +
    (t.memo ? '<br>' + esc(t.memo) : '') + '</div>';
  h += '<h2>費用</h2><table class="sum"><tr><td>合計</td><td><b>' + yen(total) + '</b></td></tr>' +
    (t.budget ? '<tr><td>予算</td><td>' + yen(t.budget) + '（残り ' + yen(t.budget - total) + '）</td></tr>' : '') +
    Object.keys(byCat).sort().map(c => byCat[c] ? '<tr><td>' + esc(c) + '</td><td>' + yen(byCat[c]) + '</td></tr>' : '').join('') + '</table>';
  if (accoms.length) {
    h += '<h2>宿泊</h2>' + accoms.map(a => '<div style="font-size:13.5px;margin-bottom:6px"><b>' + esc(a.name) + '</b> ' + esc(a.address || '') + '<br>チェックイン ' + fmtDate(a.checkInDate) + ' ' + esc(a.checkInTime || '') + (a.lastCheckInTime ? '（最終 ' + esc(a.lastCheckInTime) + '）' : '') + ' ／ チェックアウト ' + fmtDate(a.checkOutDate) + ' ' + esc(a.checkOutTime || '') + (a.room ? ' ／ 部屋 ' + esc(a.room) : '') + (a.memo ? '<br>' + esc(a.memo) : '') + '</div>').join('');
  }
  const bks = t.data.bookings || [];
  if (bks.length) {
    h += '<h2>予約控え</h2>' + bks.map(b => '<div style="font-size:13.5px;margin-bottom:6px"><b>' + esc(b.title || '予約') + '</b>（' + esc(b.kind || 'その他') + '）' + (b.date ? ' ' + fmtDate(b.date) : '') + (b.code ? '<br>予約番号：' + esc(b.code) : '') + (b.url ? '<br>' + esc(b.url) : '') + (b.memo ? '<br>' + esc(b.memo) : '') + '</div>').join('');
  }
  days.forEach(d => {
    const items = computeDay(t, d);
    const exps = t.data.expenses.filter(e => e.date === d);
    h += '<div class="day"><h2>' + fmtDate(d) + '</h2>';
    if (!items.length && !exps.length) { h += '<div class="meta">予定なし</div></div>'; return; }
    h += '<table>' + items.map(it => it.kind === 'move'
      ? '<tr class="move"><td class="time">' + fmtMin(it._start) + '〜' + fmtMin(it._end) + '</td><td>移動（' + esc(it.transport || '電車') + '）' + (it.title ? '：' + esc(it.title) : '') + '</td><td>' + (it.travelMin || 0) + '分</td><td>' + (it.cost ? yen(it.cost) : '') + '</td></tr>'
      : '<tr><td class="time">' + fmtMin(it._start) + '〜' + fmtMin(it._end) + '</td><td><b>' + esc(it.title || '予定') + '</b>（' + genreOf(it) + '）' + (it.memo ? '<br><span class="meta">' + esc(it.memo) + '</span>' : '') + '</td><td>滞在' + (it.stayMin || 0) + '分</td><td>' + (it.cost ? yen(it.cost) : '') + '</td></tr>').join('') + '</table>';
    if (exps.length) h += '<div style="font-size:13.5px;margin-top:4px">' + exps.map(e => esc(e.title) + '（' + esc(e.category) + '）' + yen(e.amount)).join(' ／ ') + '</div>';
    h += '</div>';
  });
  if (packs.length) h += '<h2>持ち物</h2><div style="font-size:13.5px">' + packs.map(p => (p.checked ? '☑ ' : '☐ ') + esc(p.name)).join('　') + '</div>';
  h += '</body></html>';
  const w = window.open('', '_blank');
  if (!w) { showToast('ポップアップがブロックされました。ブラウザの設定で許可してください', true); return; }
  w.document.write(h); w.document.close(); w.focus();
}

/* ---------- Google Maps Platform 連携（v2.12：サーバー側キー方式） ----------
   キーはサーバーの env にだけ置き、ブラウザは TabiLog サーバーのプロキシ経由で呼ぶ。
   有効かどうかは /api/config の mapsEnabled で判断する（キー自体はクライアントに渡らない）。
   v2.19：スポット検索は Yahoo!ローカルサーチ（yahooEnabled）でも使えるようになった。
   サーバーが結果を Google Places と同じ形に正規化して返すため、検索まわりの処理は共通。
   検索可否は placesEnabled()、プロバイダの出し分けは placesProvider() で判断する。
   埋め込み地図（Maps JavaScript API）はブラウザ側へのキー露出が必須のため廃止し、
   Googleマップへのリンク（日程タブの「この日のルートを開く」等）で代替する。 */
const GMAPS_KEY_LS = 'tabilog_gmaps_key'; /* v2.10 の旧キー掃除用に残す（boot で localStorage から削除） */
function mapsEnabled() { return !!appConfig.mapsEnabled; }
/* v2.19：スポット検索は Yahoo!ローカルサーチ（YOLP）も使える。サーバー側のプロバイダ切替と
   同じ優先順位（Yahoo → Google）で、検索可否は placesEnabled() で判断する。
   Directions（所要時間の自動取得）は Google 専用のまま mapsEnabled() で判断する。 */
function yahooEnabled() { return !!appConfig.yahooEnabled; }
function placesProvider() { return yahooEnabled() ? 'yahoo' : (mapsEnabled() ? 'google' : null); }
function placesEnabled() { return placesProvider() !== null; }
/* Yahoo!デベロッパーネットワークのクレジット表示（必須）。公式スニペットは改変禁止のため、
   そのままの形で「見つける」画面の下部に置く */
function yahooCreditHtml() {
  return '<div><!-- Begin Yahoo! JAPAN Web Services Attribution Snippet --><span style="margin:15px 15px 15px 15px"><a href="https://developer.yahoo.co.jp/sitemap/">Webサービス by Yahoo! JAPAN</a></span><!-- End Yahoo! JAPAN Web Services Attribution Snippet --></div>';
}
/* サーバープロキシへの POST（認証付き）。失敗時は throw する */
async function apiPostJSON(path, payload) {
  const res = await apiFetch(path, { method: 'POST', body: JSON.stringify(payload || {}) });
  if (!res.ok) throw new Error('proxy failed: ' + res.status);
  return res.json();
}

/* ----- 見つける：Places テキスト検索（サーバープロキシ経由） ----- */
async function discoverPlacesSearch() {
  const q = val('d-q');
  setErr('err-dq', '');
  if (!q) { setErr('err-dq', 'キーワードを入力してください'); return; }
  const box = document.getElementById('d-results');
  if (box) box.innerHTML = '<div class="empty">検索中…</div>';
  try {
    const data = await apiPostJSON('/api/maps/places', { query: q });
    const results = (data && data.status === 'OK' && Array.isArray(data.results)) ? data.results : [];
    if (!results.length) {
      discoverResults = [];
      if (box) box.innerHTML = '<div class="empty">該当する場所が見つかりませんでした。<br>キーワードを変えて検索してください。</div>';
      return;
    }
    discoverResults = results;
    if (box) box.innerHTML = results.map((r, i) => placeCardHtml(r, i)).join('');
  } catch (e) {
    discoverResults = [];
    if (box) box.innerHTML = '<div class="empty">検索できませんでした。時間をおいてもう一度お試しください。</div>';
  }
}
function placeCardHtml(r, i) {
  const rating = r.rating ? '評価 ' + r.rating + (r.user_ratings_total ? '（クチコミ ' + r.user_ratings_total + '件）' : '') : '評価情報なし';
  const tt = getTrip(state.tripId);
  const canCand = !!(tt && canEditTrip(tt));
  return '<div class="card"><div class="trip-name" style="font-size:15px">' + esc(r.name || '') + '</div>' +
    '<div class="trip-meta">' + esc(r.formatted_address || '') + '<br>' + esc(rating) + '</div>' +
    '<button class="btn ghost small" style="margin-top:8px" onclick="openAddPlaceModal(' + i + ')">予定に追加</button>' +
    (canCand ? '<button class="btn ghost small" style="margin-top:8px" onclick="addPlaceToCandidates(' + i + ')">候補に入れる</button>' : '') + '</div>';
}
function openAddPlaceModal(i) {
  const r = discoverResults[i]; if (!r) return;
  const t = getTrip(state.tripId);
  if (!t) { showToast('先に旅行を選んでください'); return; }
  if (!guardEdit(t)) return;
  openModal(modalHead('予定に追加') +
    '<div class="trip-name" style="font-size:15px">' + esc(r.name || '') + '</div>' +
    '<div class="trip-meta">' + esc(r.formatted_address || '') + '</div>' +
    '<div class="form-err" id="err-addplace"></div>' +
    '<label class="f">追加先の旅行</label><div class="trip-meta" style="margin-top:0">' + esc(t.name || '無題の旅行') + '</div>' +
    '<label class="f">日付</label><select id="ap-day"></select>' +
    '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" onclick="addPlaceToTrip(' + i + ')">追加</button></div>');
  refreshAddPlaceDays();
}
function refreshAddPlaceDays() {
  const t = getTrip(state.tripId);
  const sel = document.getElementById('ap-day'); if (!sel) return;
  const days = t ? tripDays(t) : [];
  sel.innerHTML = days.length ? days.map(d => '<option value="' + d + '">' + fmtDate(d) + '</option>').join('') : '<option value="">（日程未設定の旅行です）</option>';
  /* v2.23：初期選択日は候補リスト側と揃えて「今開いている日」を優先する */
  if (days.includes(state.day)) sel.value = state.day;
}
function addPlaceToTrip(i) {
  const r = discoverResults[i]; if (!r) return;
  const t = getTrip(state.tripId);
  if (!guardEdit(t)) return;
  const day = val('ap-day');
  if (!t || !day) { setFormErr('err-addplace', '日付を選んでください（日程が設定された旅行が対象です）'); return; }
  const ni = { id: uid(), tripId: t.id, date: day, kind: 'stay', genre: '観光', title: r.name || '', memo: r.formatted_address || '', startMin: null, stayMin: 60, cost: 0, category: '施設・観光費', payer: '', split: false };
  /* v2.18：Places の座標を予定に持たせる（NAVITIME の経路検索で使う） */
  const loc = r.geometry && r.geometry.location;
  if (loc && typeof loc.lat === 'number' && typeof loc.lng === 'number') { ni.lat = loc.lat; ni.lng = loc.lng; }
  stampEntry(ni, true);
  t.data.items.push(ni);
  t.updatedAt = Date.now();
  save(); closeModal();
  showToast('「' + (r.name || '') + '」を ' + fmtDate(day) + ' の予定に追加しました');
}
/* ----- 所要時間の自動取得（Directions、サーバープロキシ経由） ----- */
/* 戻り値は Directions ウェブサービスの mode 名（小文字） */
function travelModeFor(transport) {
  switch (transport) {
    case '車': return 'driving';
    case '徒歩': return 'walking';
    case '自転車': return 'bicycling';
    case '電車': case 'バス': return 'transit';
    default: return null; /* 飛行機など Directions 非対応 */
  }
}
function moveEndpoints(dayList, itemId) {
  const pos = dayList.findIndex(x => x.id === itemId);
  if (pos < 0) return null;
  let origin = '', destination = '';
  for (let i = pos - 1; i >= 0; i--) { if (dayList[i].kind === 'stay' && dayList[i].title) { origin = dayList[i].title; break; } }
  for (let i = pos + 1; i < dayList.length; i++) { if (dayList[i].kind === 'stay' && dayList[i].title) { destination = dayList[i].title; break; } }
  if (!origin || !destination) return null;
  return { origin, destination };
}
/* 戻り値：{ok:bool, fare:{value,text}|null, reason:string|null}。Directions の route に fare が含まれていれば費用にも反映する。
   reason は失敗理由の分類（v2.22：まとめて取得の内訳表示用）。'mode'＝自動取得に対応していない移動手段、
   'endpoints'＝前後の予定（場所名のある予定）がない、'notfound'＝経路が見つからない、'error'＝通信エラー */
function fetchDurationForItem(trip, item) {
  const mode = travelModeFor(item.transport || '電車');
  if (!mode) return Promise.resolve({ ok: false, fare: null, reason: 'mode' });
  const dayList = computeDay(trip, item.date);
  const ep = moveEndpoints(dayList, item.id);
  if (!ep) return Promise.resolve({ ok: false, fare: null, reason: 'endpoints' });
  return apiPostJSON('/api/maps/directions', { origin: ep.origin, destination: ep.destination, mode }).then(data => {
    if (!data || data.status !== 'OK' || !data.routes || !data.routes.length) return { ok: false, fare: null, reason: 'notfound' };
    const leg = data.routes[0].legs && data.routes[0].legs[0];
    if (!leg || !leg.duration) return { ok: false, fare: null, reason: 'notfound' };
    item.travelMin = Math.max(1, Math.round(leg.duration.value / 60));
    item.durAuto = true;
    if (leg.distance) item.distanceKm = Math.round(leg.distance.value / 100) / 10;
    let fare = null;
    const rf = data.routes[0].fare;
    if (rf && rf.value) {
      fare = { value: Math.round(rf.value), text: rf.text || '' };
      item.cost = fare.value;
      item.category = '交通費';
    }
    return { ok: true, fare };
  }).catch(() => ({ ok: false, fare: null, reason: 'error' }));
}
async function fetchMoveDuration(id) {
  const t = getTrip(state.tripId); if (!t) return;
  const item = t.data.items.find(i => i.id === id); if (!item) return;
  if (!guardEdit(t)) return;
  if (!travelModeFor(item.transport || '電車')) { showToast('この移動手段は所要時間の自動取得に対応していません', true); return; }
  /* v2.21：失敗理由が分かる文言にする（何が足りないかを具体的に示す） */
  if (!moveEndpoints(computeDay(t, item.date), id)) { showToast('前後の予定（場所の名前）が必要です。移動の前後に、場所名のある予定を追加してください', true); return; }
  showToast('所要時間を取得しています');
  const r = await fetchDurationForItem(t, item);
  if (r.ok) {
    t.updatedAt = Date.now();
    save(); renderPlan();
    showToast(r.fare ? '所要時間を取得しました。運賃 ' + yen(r.fare.value) + ' を交通費に設定しました' : '所要時間を取得しました', !!r.fare);
  } else showToast('所要時間を取得できませんでした。前後の予定の場所名が地図で見つかる表記か確認してください（駅名・施設名など具体的な名称が確実です）', true);
}
/* v2.22：まとめて取得のスキップ理由の文言（個別取得の案内文言と揃える） */
const MOVE_SKIP_REASONS = {
  mode: '自動取得に対応していない移動手段です',
  endpoints: '前後の予定（場所名のある予定）がないため取得できません',
  notfound: '場所名から経路が見つかりませんでした',
  error: '通信エラーで取得できませんでした'
};
async function fetchAllMoveDurations() {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  /* durAuto===false（手動設定）の移動は上書きしない */
  const targets = dayItems(t, state.day).filter(i => i.kind === 'move' && i.durAuto !== false);
  if (!targets.length) { showToast('取得できる移動がありません'); return; }
  showToast('移動時間を取得しています');
  const computed = computeDay(t, state.day);
  let done = 0, fares = 0;
  const skips = [];
  for (const item of targets) {
    const r = await fetchDurationForItem(t, item);
    if (r.ok) { done++; if (r.fare) fares++; }
    else {
      const c = computed.find(x => x.id === item.id);
      const label = (c && c._start != null ? fmtMin(c._start) + ' ' : '') + (item.transport || '電車') + 'の移動' + (item.title ? '（' + item.title + '）' : '');
      skips.push({ label, reason: r.reason || 'notfound' });
    }
  }
  if (done) t.updatedAt = Date.now();
  save(); renderPlan();
  if (!skips.length) { showToast('取得 ' + done + '件' + (fares ? '／運賃も取得 ' + fares + '件' : '')); return; }
  /* v2.22：スキップした移動は、理由の内訳が分かる結果モーダルで表示する（件数だけにしない） */
  const groups = {};
  skips.forEach(s => { (groups[s.reason] = groups[s.reason] || []).push(s.label); });
  let h = modalHead('移動時間の取得結果') +
    '<div class="trip-meta">取得 ' + done + '件／スキップ ' + skips.length + '件' + (fares ? '／運賃も取得 ' + fares + '件' : '') + '</div>' +
    '<h3 style="font-size:15px;margin:16px 0 4px">スキップした移動と理由</h3>';
  Object.keys(MOVE_SKIP_REASONS).forEach(k => {
    if (!groups[k]) return;
    h += '<div style="margin-top:10px"><div class="field-note" style="font-weight:600">' + MOVE_SKIP_REASONS[k] + '（' + groups[k].length + '件）</div>' +
      '<div style="font-size:14px;line-height:1.8">' + groups[k].map(l => '・' + esc(l)).join('<br>') + '</div></div>';
  });
  h += '<div class="actions"><button class="btn" onclick="closeModal()">閉じる</button></div>';
  openModal(h);
}

/* ---------- NAVITIME 連携（v2.18：電車の所要時間・乗り換え・運賃、サーバープロキシ経由） ----------
   RapidAPI のキーはサーバーの env にだけ置き、ブラウザは TabiLog サーバーのプロキシ経由で呼ぶ。
   有効かどうかは /api/config の transitEnabled で判断する（キー自体はクライアントに渡らない）。
   NAVITIME は座標同士でしか検索できないため、移動の前後の予定（Directions の自動取得と同じ
   「直前・直後の予定」）の座標を使う。座標は「見つける」の検索結果から追加した予定に付く
   （addPlaceToTrip / 候補経由で lat/lng を保存する）。v2.21 からは、座標が無い予定でも
   タイトルでジオコーダ（/api/maps/geocode）を試みて座標を補い、成功したら予定に保存する。
   月500リクエストの上限があるため、サーバー側で同一区間・同日の結果をキャッシュしている。 */
function transitEnabled() { return !!appConfig.transitEnabled; }
/* v2.21：移動の直前・直後の予定について、データ本体（t.data.items の実体）を返す。
   ジオコーダで補った座標を予定へ保存するため、computeDay のコピーではなく実体が必要 */
function moveStayItems(t, dayList, itemId) {
  const pos = dayList.findIndex(x => x.id === itemId);
  if (pos < 0) return null;
  let from = null, to = null;
  for (let i = pos - 1; i >= 0; i--) { if (dayList[i].kind === 'stay') { from = t.data.items.find(x => x.id === dayList[i].id) || null; break; } }
  for (let i = pos + 1; i < dayList.length; i++) { if (dayList[i].kind === 'stay') { to = t.data.items.find(x => x.id === dayList[i].id) || null; break; } }
  if (!from || !to) return null;
  return { from, to };
}
function hasCoords(x) { return !!x && typeof x.lat === 'number' && typeof x.lng === 'number' && isFinite(x.lat) && isFinite(x.lng); }
/* v2.21：場所名から座標を引く（サーバーの /api/maps/geocode プロキシ経由。
   Yahoo!ジオコーダまたは Google Geocoding）。取れたら {lat, lng}、
   該当なし・機能未設定・通信失敗はいずれも null を返す */
async function geocodeByTitle(title) {
  if (!title) return null;
  try {
    const res = await apiFetch('/api/maps/geocode', { method: 'POST', body: JSON.stringify({ address: title }) });
    if (!res.ok) return null;
    const b = await res.json().catch(() => ({}));
    /* Yahoo 側はサーバーで {status:"OK", lat, lng} に正規化済み。Google 側は生レスポンス形式 */
    if (b && typeof b.lat === 'number' && typeof b.lng === 'number') return { lat: b.lat, lng: b.lng };
    const loc = b && b.results && b.results[0] && b.results[0].geometry && b.results[0].geometry.location;
    if (loc && typeof loc.lat === 'number' && typeof loc.lng === 'number') return { lat: loc.lat, lng: loc.lng };
    return null;
  } catch (e) { return null; }
}
/* 移動の直前・直後の予定を取り、両方に座標があれば {startLat,startLng,goalLat,goalLng} を返す */
function moveCoordEndpoints(dayList, itemId) {
  const pos = dayList.findIndex(x => x.id === itemId);
  if (pos < 0) return null;
  let from = null, to = null;
  for (let i = pos - 1; i >= 0; i--) { if (dayList[i].kind === 'stay') { from = dayList[i]; break; } }
  for (let i = pos + 1; i < dayList.length; i++) { if (dayList[i].kind === 'stay') { to = dayList[i]; break; } }
  if (!from || !to) return null;
  const ok = x => typeof x.lat === 'number' && typeof x.lng === 'number' && isFinite(x.lat) && isFinite(x.lng);
  if (!ok(from) || !ok(to)) return null;
  return { startLat: from.lat, startLng: from.lng, goalLat: to.lat, goalLng: to.lng };
}
/* ---------- v2.24：駅名検索・自動取得 ----------
   経路検索の基準日時は、その移動がある日の日付＋開始時刻（手動設定があればそれ、
   無ければタイムライン計算値、どちらも無ければ 9:00）。サーバーは startTime を
   NAVITIME の start_time として渡す。結果は所要時間だけでなく、出発時刻・運賃も
   反映し、経路詳細（路線・経由駅・発着時刻）は routeDetail として項目に保存する */
let editingTransitDetail = null;

/* 駅名・場所名から座標を解決する。ジオコーダで駄目ならスポット検索の先頭候補を使う */
async function resolvePlaceCoords(name) {
  if (!name) return null;
  const g = await geocodeByTitle(name);
  if (g) return g;
  try {
    const data = await apiPostJSON('/api/maps/places', { query: name });
    const r = data && Array.isArray(data.results) ? data.results[0] : null;
    const loc = r && r.geometry && r.geometry.location;
    if (loc && typeof loc.lat === 'number' && typeof loc.lng === 'number') return { lat: loc.lat, lng: loc.lng };
  } catch (e) { /* ignore */ }
  return null;
}

/* その移動の「日付＋予定出発時刻」から NAVITIME 用の startTime 文字列を作る */
function transitStartTimeStr(t, item) {
  let startMin = item.startMin != null ? item.startMin : null;
  if (startMin == null) {
    const c = computeDay(t, item.date).find(x => x.id === item.id);
    startMin = c && c._start != null ? c._start : 540;
  }
  return item.date + 'T' + String(Math.floor(startMin / 60)).padStart(2, '0') + ':' + String(startMin % 60).padStart(2, '0') + ':00';
}

/* 経路検索で使う駅名：保存済みの駅名を優先し、無ければ前後の予定タイトルが
   駅名らしい（「駅」を含む）場合にそれを使う。編集画面の初期値表示と同じ基準 */
function effectiveStations(t, item, ends) {
  let from = (item.fromStation || '').trim(), to = (item.toStation || '').trim();
  if ((!from || !to) && ends) {
    if (!from && ends.from.title && ends.from.title.indexOf('駅') >= 0) from = ends.from.title.trim();
    if (!to && ends.to.title && ends.to.title.indexOf('駅') >= 0) to = ends.to.title.trim();
  }
  return { from, to };
}

/* 区間・日時が変わったかを判定するための署名（駅名・日付・出発時刻・前後の予定） */
function transitSignature(t, item) {
  if (!item) return '';
  const ends = moveStayItems(t, computeDay(t, item.date), item.id);
  const st = effectiveStations(t, item, ends);
  return [st.from, st.to, item.date || '', item.startMin != null ? item.startMin : '',
    ends ? (ends.from.id + ':' + (ends.from.title || '')) : '',
    ends ? (ends.to.id + ':' + (ends.to.title || '')) : ''].join('|');
}

/* 移動の経路検索用エンドポイント（座標）を解決する。
   駅名が両方そろえば駅名から、無ければ前後の予定（座標 or ジオコーダ補完）から。
   戻り値：{ep} または {error: 理由} */
async function resolveTransitEndpoints(t, item) {
  const ends0 = moveStayItems(t, computeDay(t, item.date), item.id);
  const st = effectiveStations(t, item, ends0);
  if (st.from && st.to) {
    const a = await resolvePlaceCoords(st.from);
    if (!a) return { error: '「' + st.from + '」の場所が特定できませんでした' };
    const b = await resolvePlaceCoords(st.to);
    if (!b) return { error: '「' + st.to + '」の場所が特定できませんでした' };
    return { ep: { startLat: a.lat, startLng: a.lng, goalLat: b.lat, goalLng: b.lng } };
  }
  const ends = ends0;
  if (!ends) return { error: '移動の前後に予定（場所）が必要です' };
  /* v2.21：座標が付いていない予定は、タイトルでジオコーダを試みて座標を補う
     （成功したら予定に保存するので次回からはそのまま使える） */
  let changed = false;
  for (const stay of [ends.from, ends.to]) {
    if (hasCoords(stay)) continue;
    if (!stay.title) return { error: '移動の前後の予定に場所の名前が入っていません' };
    const g = await geocodeByTitle(stay.title);
    if (!g) return { error: '「' + stay.title + '」の場所が特定できませんでした' };
    stay.lat = g.lat; stay.lng = g.lng;
    changed = true;
  }
  if (changed) { t.updatedAt = Date.now(); save(); }
  return { ep: { startLat: ends.from.lat, startLng: ends.from.lng, goalLat: ends.to.lat, goalLng: ends.to.lng } };
}

async function callTransitRoute(ep, startTime) {
  return apiPostJSON('/api/transit/route', { startLat: ep.startLat, startLng: ep.startLng, goalLat: ep.goalLat, goalLng: ep.goalLng, startTime });
}

/* 経路詳細の表示（編集画面内）。番線は応答に含まれている場合だけ出す
   （RapidAPI の平均データでは返らないため、通常は表示されない） */
function transitDetailHtml(d) {
  if (!d) return '';
  let h = '<div class="transit-detail">';
  if (d.departTime || d.arriveTime || d.durationMin != null) {
    h += '<div class="td-head">' + (d.departTime ? d.departTime + '発' : '') + (d.arriveTime ? ' → ' + d.arriveTime + '着' : '') +
      (d.durationMin != null ? '（約' + d.durationMin + '分' + (d.transitCount != null ? '／乗換 ' + d.transitCount + '回' : '') + '）' : '') +
      (d.fare != null ? '　運賃 ' + yen(d.fare) : '') + '</div>';
  }
  (Array.isArray(d.legs) ? d.legs : []).forEach(l => {
    h += '<div class="td-leg">' + esc(l.line || '') + '：' + esc(l.from || '') + (l.depart ? ' ' + esc(l.depart) : '') +
      ' → ' + esc(l.to || '') + (l.arrive ? ' ' + esc(l.arrive) : '') + (l.platform ? '（' + esc(l.platform) + '）' : '') + '</div>';
  });
  if (Array.isArray(d.stations) && d.stations.length) {
    h += '<div class="td-stations">経由駅：' + d.stations.map(esc).join('・') + '</div>';
  }
  return h + '</div>';
}

/* 検索結果をフォーム欄へ反映する共通処理（所要時間・出発時刻・運賃） */
function applyTransitToForm(data) {
  const durEl = document.getElementById('f-dur');
  if (durEl && data.durationMin != null) durEl.value = data.durationMin;
  if (data.departTime) {
    const stEl = document.getElementById('f-start');
    if (stEl) stEl.value = data.departTime;
  }
  if (data.fare != null) {
    const costEl = document.getElementById('f-cost');
    if (costEl) costEl.value = data.fare;
    const catEl = document.getElementById('f-cat');
    if (catEl) catEl.value = '交通費';
  }
}

function transitSummaryText(data) {
  let msg = 'NAVITIME の経路：';
  if (data.departTime && data.arriveTime) msg += data.departTime + '発 → ' + data.arriveTime + '着／';
  msg += '約' + data.durationMin + '分';
  if (data.transitCount != null) msg += '／乗換 ' + data.transitCount + '回';
  if (data.fare != null) msg += '／運賃 ' + yen(data.fare);
  if (data.cached) msg += '（サーバーのキャッシュから取得）';
  return msg;
}

/* 移動エディタ内の「経路を検索」：駅名が入っていれば駅名から、無ければ前後の予定から
   検索し、出発時刻・所要時間・運賃をフォーム欄へ反映する（新規の移動でも使える） */
async function fetchTransitDuration(id) {
  const note = document.getElementById('f-transit-note');
  const setNote = msg => { if (note) note.textContent = msg; };
  const t = getTrip(state.tripId); if (!t) return;
  const item = id ? t.data.items.find(i => i.id === id) : null;
  const fromName = val('f-from-station'), toName = val('f-to-station');
  let ep = null;
  if (fromName || toName) {
    if (!fromName || !toName) { setNote('出発駅と到着駅の両方を入力してください（空欄の場合は前後の予定から検索します）。'); return; }
    setNote('駅の場所を特定しています…');
    const a = await resolvePlaceCoords(fromName);
    if (!a) { setNote('「' + fromName + '」の場所が特定できませんでした。駅名を確認してください。'); return; }
    const b = await resolvePlaceCoords(toName);
    if (!b) { setNote('「' + toName + '」の場所が特定できませんでした。駅名を確認してください。'); return; }
    ep = { startLat: a.lat, startLng: a.lng, goalLat: b.lat, goalLng: b.lng };
  } else if (item) {
    const r = await resolveTransitEndpoints(t, item);
    if (!r.ep) { setNote((r.error || '経路を取得できませんでした') + '。出発駅・到着駅を入力して検索することもできます。'); return; }
    ep = r.ep;
  } else {
    setNote('出発駅と到着駅を入力してください（新規の移動では駅名から検索します）。'); return;
  }
  const date = item ? item.date : state.day;
  if (!date) { setNote('日付が決まっていないため検索できません。'); return; }
  let startMin = timeToMin(val('f-start'));
  if (startMin == null && item) {
    const c = computeDay(t, item.date).find(x => x.id === item.id);
    startMin = c && c._start != null ? c._start : 540;
  }
  if (startMin == null) startMin = 540;
  const startTime = date + 'T' + String(Math.floor(startMin / 60)).padStart(2, '0') + ':' + String(startMin % 60).padStart(2, '0') + ':00';
  setNote('取得中…');
  try {
    const data = await callTransitRoute(ep, startTime);
    if (!data || data.durationMin == null) { setNote('経路を取得できませんでした。'); return; }
    applyTransitToForm(data);
    editingTransitDetail = data;
    const det = document.getElementById('f-transit-detail');
    if (det) det.innerHTML = transitDetailHtml(data);
    setNote(transitSummaryText(data) + '（出発時刻・所要時間・運賃を欄に反映しました。保存すると予定に反映されます）');
  } catch (e) {
    setNote('取得できませんでした。時間をおいてもう一度お試しください。');
  }
}

/* v2.24：保存後の自動取得。新規追加は常に、編集は「区間・日時が変わり、所要時間を
   手で変えておらず、手動設定として保護（durAuto=false）もされていない」ときだけ */
function maybeAutoFetchTransit(t, item, prevSig, prevTravelMin) {
  if (!item || item.kind !== 'move' || (item.transport || '電車') !== '電車' || !transitEnabled()) return;
  if (prevSig != null) {
    if (item.durAuto === false) return;
    if ((item.travelMin || 0) !== prevTravelMin) return;
    if (transitSignature(t, item) === prevSig) return;
  }
  autoFetchTransit(t, item);
}

async function autoFetchTransit(t, item) {
  const r = await resolveTransitEndpoints(t, item);
  if (!r.ep) {
    showToast('所要時間の自動取得ができませんでした：' + (r.error || '経路を取得できませんでした'), true);
    return;
  }
  let data = null;
  try { data = await callTransitRoute(r.ep, transitStartTimeStr(t, item)); } catch (e) { /* handled below */ }
  if (!data || data.durationMin == null) {
    showToast('所要時間の自動取得ができませんでした（経路が見つかりませんでした）', true);
    return;
  }
  item.travelMin = data.durationMin;
  item.durAuto = true;
  if (data.fare != null) { item.cost = data.fare; item.category = '交通費'; }
  if (data.departMin != null) item.startMin = data.departMin;
  item.routeDetail = data;
  item.transitSig = transitSignature(t, item);
  t.updatedAt = Date.now();
  save(); renderPlan();
  showToast('所要時間を自動取得しました（' + (data.departTime ? data.departTime + '発／' : '') + '約' + data.durationMin + '分' + (data.fare != null ? '／運賃 ' + yen(data.fare) : '') + '）');
}

/* ----- 地図について -----
   v2.12 で埋め込みの日次マップ（Maps JavaScript API）は廃止した。JS API はブラウザ側への
   キー露出が必須で、サーバー側キー方式と両立しないため。代替は日程タブの
   「この日のルートを開く」（地点2つ以上）／「Googleマップで開く」（地点1つ）リンク。
   予定データの形状は変更していない（緯度経度などのフィールドがあってもそのまま保存される）。 */

/* ---------- 通知 ---------- */
const NOTIFY_LS = 'tabilog_notify';
const NOTIFIED_LS = 'tabilog_notified';
function notifySettings() {
  try {
    const s = JSON.parse(localStorage.getItem(NOTIFY_LS) || 'null');
    if (s) return { on: !!s.on, leadMin: [10, 30, 60].indexOf(s.leadMin) >= 0 ? s.leadMin : 30 };
  } catch (e) { /* ignore */ }
  return { on: false, leadMin: 30 };
}
function storeNotifySettings(s) { try { localStorage.setItem(NOTIFY_LS, JSON.stringify(s)); } catch (e) { /* ignore */ } }
function notifyCardHtml() {
  const s = notifySettings();
  const supported = ('Notification' in window);
  const perm = supported ? Notification.permission : 'unsupported';
  const permLabel = perm === 'granted' ? '許可済み' : (perm === 'denied' ? '拒否されています（ブラウザの設定から許可してください）' : (perm === 'default' ? '未設定' : 'このブラウザは通知に対応していません'));
  const leadOpts = [10, 30, 60].map(m => '<option value="' + m + '"' + (s.leadMin === m ? ' selected' : '') + '>' + m + '分前</option>').join('');
  return '<div class="card"><h2 class="sec" style="margin-top:0">通知</h2>' +
    /* v2.21：プッシュ通知ではないことを明確にする */
    '<div class="trip-meta">これはプッシュ通知ではなく、アプリを開いている間だけ動作する通知です。今日の予定・移動と宿泊のチェックインが近づいたら通知します。アプリを閉じていると通知されません。</div>' +
    '<label class="checkline"><input type="checkbox" id="n-on"' + (s.on ? ' checked' : '') + (supported ? '' : ' disabled') + ' onchange="onNotifyToggle()"><span>通知を受け取る</span></label>' +
    '<label class="f">何分前に通知するか</label><select id="n-lead" onchange="onNotifyLead()">' + leadOpts + '</select>' +
    '<div class="trip-meta" style="margin-top:10px">ブラウザの通知許可：' + permLabel + '</div>' +
    (supported && perm !== 'granted' ? '<button class="btn ghost block" onclick="requestNotifyPermission()">通知を許可する</button>' : '') +
    '</div>';
}
function onNotifyToggle() {
  const el = document.getElementById('n-on');
  const s = notifySettings();
  const on = !!(el && el.checked);
  /* v2.27：ON にした時点で通知許可も確認する（許可がないと何も起きなかった） */
  if (on && !('Notification' in window)) { showToast('このブラウザは通知に対応していません', true); if (el) el.checked = false; s.on = false; storeNotifySettings(s); return; }
  if (on && Notification.permission === 'denied') { showToast('通知が拒否されています。ブラウザの設定から許可してください', true); if (el) el.checked = false; s.on = false; storeNotifySettings(s); return; }
  if (on && Notification.permission === 'default') {
    Notification.requestPermission().then(p => {
      const s2 = notifySettings();
      s2.on = (p === 'granted');
      storeNotifySettings(s2);
      renderSettings();
      if (p === 'granted') { showToast('通知をオンにしました'); checkNotifications(); }
      else showToast('通知が許可されませんでした', true);
    }).catch(() => renderSettings());
    return;
  }
  s.on = on; storeNotifySettings(s); checkNotifications();
}
function notifiedKeys() { try { return JSON.parse(localStorage.getItem(NOTIFIED_LS) || '[]'); } catch (e) { return []; } }
function storeNotifiedKeys(keys) {
  const today = todayStr();
  const kept = keys.filter(k => k.indexOf(':' + today + ':') >= 0 || k.endsWith(':' + today));
  try { localStorage.setItem(NOTIFIED_LS, JSON.stringify(kept.slice(-300))); } catch (e) { /* ignore */ }
}
function checkNotifications() {
  if (!account) return;
  const s = notifySettings();
  if (!s.on) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const today = todayStr();
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const keys = notifiedKeys();
  const fire = (key, body) => {
    if (keys.indexOf(key) >= 0) return;
    try { new Notification('TabiLog', { body }); } catch (e) { return; }
    keys.push(key);
  };
  trips.forEach(t => {
    if (!t.start || !t.end || today < t.start || today > t.end) return;
    computeDay(t, today).forEach(it => {
      if (it._start == null) return;
      if (it.done || it.skipped) return;
      if (it._start - s.leadMin <= nowMin && nowMin < it._start) {
        const label = it.kind === 'move' ? ((it.transport || '電車') + 'で移動') : (it.title || '予定');
        fire('i:' + t.id + ':' + today + ':' + it.id + ':' + it._start, 'まもなく：' + label + '（' + fmtMin(it._start) + '）');
      }
    });
    t.data.accommodations.forEach(a => {
      if (a.checkInDate !== today) return;
      const ci = timeToMin(a.checkInTime);
      if (ci != null && ci - s.leadMin <= nowMin && nowMin < ci) fire('a:' + a.id + ':' + today + ':ci', 'まもなくチェックイン：' + (a.name || '宿泊施設') + '（' + fmtMin(ci) + '）');
      const last = timeToMin(a.lastCheckInTime);
      if (last != null && last - s.leadMin <= nowMin && nowMin < last) fire('a:' + a.id + ':' + today + ':last', 'まもなく最終チェックイン：' + (a.name || '宿泊施設') + '（' + fmtMin(last) + '）');
    });
  });
  storeNotifiedKeys(keys);
}

/* ---------- 遅延時の再計算・調整提案 ---------- */
let delayProposal = null;
/* v2.21：遅延ボタンは全日程で表示される。当日の予定以外では機能の用途を案内する */
function onDelayButton() {
  if (state.day !== todayStr()) {
    showToast('遅延の反映は当日の予定に使う機能です。今日の日程を開くと使えます', true);
    return;
  }
  openDelayModal();
}
function openDelayModal() {
  const t = getTrip(state.tripId);
  if (!guardEdit(t)) return;
  delayProposal = null;
  openModal(modalHead('遅延を反映（' + fmtDate(state.day) + '）') +
    '<div class="progress-note">現在時刻以降の予定を、遅れ分だけ後ろ倒しする提案を作成します。開始時刻が固定された予定は動かしません。内容を確認してから適用します。</div>' +
    (t.data.delayUndo ? '<div class="progress-note">前回の遅延反映が適用中です。 <button class="btn ghost small" onclick="undoDelay()">前回の反映を取り消す</button></div>' : '') +
    '<label class="f">遅れ（分）</label><input type="number" id="dl-min" min="1" inputmode="numeric" value="15">' +
    '<div class="ferr" id="err-delay"></div>' +
    '<div id="dl-result"></div>' +
    '<div class="actions"><button class="btn ghost" onclick="closeModal()">キャンセル</button><button class="btn" onclick="calcDelayProposal()">提案を計算</button></div>');
  /* v2.22：開いた直後に初期値（15分）の提案を表示しておく */
  calcDelayProposal();
}
/* チェーンを再シミュレーションする。固定（startMin）は動かさず、未開始の先頭だけ遅れ分を加える */
function simulateShift(items, nowMin, delayMin, shortenMap) {
  let cursor = null, shifted = false;
  const warnings = [];
  const out = items.map(it => {
    if (it.startMin != null && cursor != null && cursor > it.startMin) {
      const wl = it.kind === 'move' ? ((it.transport || '電車') + 'で移動') : (it.title || '予定');
      warnings.push('注意：' + wl + ' の開始（' + fmtMin(it.startMin) + '）に間に合わない可能性があります');
    }
    let start;
    if (it.startMin != null) start = it.startMin;
    else if (it._start < nowMin) start = it._start;
    else if (!shifted) { start = it._start + delayMin; shifted = true; }
    else start = cursor;
    let dur;
    if (it.kind === 'move') dur = Number(it.travelMin) || 0;
    else dur = (shortenMap && shortenMap[it.id] != null) ? shortenMap[it.id] : (Number(it.stayMin) || 0);
    const end = start + dur;
    cursor = end;
    return Object.assign({}, it, { _nstart: start, _nend: end });
  });
  return { items: out, warnings };
}
function calcDelayProposal() {
  const box = document.getElementById('dl-result');
  const t = getTrip(state.tripId); if (!t) return;
  const delayMin = num('dl-min');
  setErr('err-delay', '');
  if (!delayMin || delayMin <= 0) { setErr('err-delay', '遅れ（分）は1以上の数字で入力してください'); delayProposal = null; return; }
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const items = computeDay(t, state.day);
  const upcoming = items.filter(i => i._start >= nowMin);
  if (!upcoming.length) { if (box) box.innerHTML = '<div class="progress-note">これから先の予定はありません。</div>'; delayProposal = null; return; }
  const anchorItem = upcoming.find(i => i.startMin == null) || null;
  const base = simulateShift(items, nowMin, delayMin, null);
  const origLastEnd = items.length ? items[items.length - 1]._end : 0;
  const newLastEnd = base.items.length ? base.items[base.items.length - 1]._nend : 0;
  const overflow = newLastEnd - origLastEnd;
  /* 短縮案：はみ出し分を、未開始の滞在を最大で半分（下限15分）まで短縮して回収する */
  const shortenMap = {};
  const shortenings = [];
  if (overflow > 0) {
    let need = overflow;
    for (const it of base.items) {
      if (need <= 0) break;
      if (it.kind !== 'stay' || it._start < nowMin) continue;
      const cur = Number(it.stayMin) || 0;
      const minStay = Math.max(15, Math.floor(cur / 2));
      const can = cur - minStay;
      if (can <= 0) continue;
      const cut = Math.min(can, need);
      shortenMap[it.id] = cur - cut;
      shortenings.push({ id: it.id, title: it.title || '予定', from: cur, to: cur - cut });
      need -= cut;
    }
  }
  const withShorten = shortenings.length ? simulateShift(items, nowMin, delayMin, shortenMap) : base;
  delayProposal = {
    delayMin,
    anchorItemId: anchorItem ? anchorItem.id : null,
    anchorStart: anchorItem ? anchorItem._start + delayMin : null,
    shortenings, base, withShorten
  };
  renderDelayProposal();
}
function renderDelayProposal() {
  const box = document.getElementById('dl-result');
  if (!box || !delayProposal) return;
  const p = delayProposal;
  const t = getTrip(state.tripId); if (!t) return;
  const shortenEl = document.getElementById('dl-shorten');
  const useShorten = !!(shortenEl && shortenEl.checked);
  const sim = useShorten ? p.withShorten : p.base;
  const orig = computeDay(t, state.day);
  let h = '<h3 style="font-size:15px;margin:16px 0 4px">提案（' + p.delayMin + '分の遅れを反映）</h3>';
  const rows = [];
  sim.items.forEach((it, idx) => {
    if (!orig[idx]) return;
    const label = it.kind === 'move' ? ('移動 ・ ' + (it.transport || '電車')) : (it.title || '予定');
    if (it._nstart !== orig[idx]._start) rows.push('・' + esc(label) + '：' + fmtMin(orig[idx]._start) + ' → ' + fmtMin(it._nstart));
  });
  if (useShorten) p.shortenings.forEach(s => rows.push('・' + esc(s.title) + ' の滞在：' + s.from + '分 → ' + s.to + '分'));
  if (rows.length) h += '<div style="font-size:14px;line-height:1.8">' + rows.join('<br>') + '</div>';
  else h += '<div class="progress-note">時刻の変更はありません（この先は固定された予定のみです）。</div>';
  sim.warnings.forEach(w => { h += '<div class="warn-note">' + esc(w) + '</div>'; });
  if (p.shortenings.length) {
    h += '<label class="checkline"><input type="checkbox" id="dl-shorten" onchange="renderDelayProposal()"><span>滞在時間の短縮案も適用する（はみ出し分を回収します）</span></label>';
  }
  if (rows.length) h += '<button class="btn block" onclick="applyDelayProposal()">この内容で適用</button>';
  box.innerHTML = h;
  const cb = document.getElementById('dl-shorten');
  if (cb && useShorten) cb.checked = true;
}
function applyDelayProposal() {
  if (!delayProposal) return;
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  const shortenEl = document.getElementById('dl-shorten');
  const useShorten = !!(shortenEl && shortenEl.checked);
  /* v2.27：適用前の状態を保存し、後から取り消せるようにする */
  const changes = [];
  const snap = (it) => { if (it && !changes.some(c => c.id === it.id)) changes.push({ id: it.id, startMin: it.startMin != null ? it.startMin : null, stayMin: it.stayMin != null ? it.stayMin : null }); };
  if (delayProposal.anchorItemId) snap(t.data.items.find(i => i.id === delayProposal.anchorItemId));
  if (useShorten) delayProposal.shortenings.forEach(s => snap(t.data.items.find(i => i.id === s.id)));
  if (delayProposal.anchorItemId && delayProposal.anchorStart != null) {
    const it = t.data.items.find(i => i.id === delayProposal.anchorItemId);
    if (it) it.startMin = delayProposal.anchorStart;
  }
  if (useShorten) {
    delayProposal.shortenings.forEach(s => {
      const it = t.data.items.find(i => i.id === s.id);
      if (it) it.stayMin = s.to;
    });
  }
  if (changes.length) t.data.delayUndo = { at: Date.now(), changes };
  t.updatedAt = Date.now();
  delayProposal = null;
  save(); closeModal(); renderPlan();
  showToast('遅延を反映しました');
}
function undoDelay() {
  const t = getTrip(state.tripId); if (!t) return;
  if (!guardEdit(t)) return;
  const u = t.data.delayUndo; if (!u) return;
  u.changes.forEach(c => {
    const it = t.data.items.find(i => i.id === c.id);
    if (it) { it.startMin = c.startMin; it.stayMin = c.stayMin; }
  });
  t.data.delayUndo = null;
  t.updatedAt = Date.now();
  save(); closeModal(); renderPlan();
  showToast('遅延の反映を取り消しました');
}

/* ---------- Aviationstack（航空便情報、v2.12：サーバー側キー方式） ----------
   キーはサーバーの env にだけ置き、ブラウザはサーバープロキシ経由で呼ぶ。
   有効かどうかは /api/config の flightsEnabled で判断する。 */
const AVIATION_KEY_LS = 'tabilog_aviation_key'; /* v2.10 の旧キー掃除用に残す（boot で localStorage から削除） */
let editingFlightInfo = '';
function flightsEnabled() { return !!appConfig.flightsEnabled; }
function toggleFlightFields() {
  const sel = document.getElementById('f-transport');
  if (!sel) return;
  const wrap = document.getElementById('f-flight-wrap');
  if (wrap) wrap.style.display = sel.value === '飛行機' ? '' : 'none';
  const twrap = document.getElementById('f-transit-wrap');
  if (twrap) twrap.style.display = sel.value === '電車' ? '' : 'none';
}
function fmtFlightTime(iso) { return iso ? String(iso).slice(5, 10).replace('-', '/') + ' ' + String(iso).slice(11, 16) : ''; }
function fmtFlightInfo(f) {
  const statusMap = { scheduled: '運航予定', active: '運航中', landed: '到着済み', cancelled: '欠航', incident: 'インシデント', diverted: '目的地変更' };
  const dep = f.departure || {}, arr = f.arrival || {};
  let s = ((f.airline && f.airline.name) || '') + ' ' + ((f.flight && (f.flight.iata || f.flight.number)) || '');
  s = s.trim();
  s += '：' + (dep.airport || dep.iata || '') + (dep.scheduled ? ' ' + fmtFlightTime(dep.scheduled) + '発' : '') +
    ' → ' + (arr.airport || arr.iata || '') + (arr.scheduled ? ' ' + fmtFlightTime(arr.scheduled) + '着' : '');
  s += '（ステータス：' + (statusMap[f.flight_status] || f.flight_status || '不明') + '）';
  return s;
}
async function fetchFlightInfo() {
  const no = val('f-flightno');
  const box = document.getElementById('f-flightinfo');
  if (!no) { if (box) box.textContent = '便名を入力してください。'; return; }
  if (!flightsEnabled()) { if (box) box.textContent = '運航情報は現在利用できません。'; return; }
  if (box) box.textContent = '取得中…';
  try {
    const data = await apiPostJSON('/api/flights/lookup', { flight: no });
    if (data && data.error) throw new Error('api error');
    const f = data && data.data && data.data[0];
    if (!f) { if (box) box.textContent = '該当する運航情報が見つかりませんでした。'; return; }
    editingFlightInfo = fmtFlightInfo(f);
    if (box) box.textContent = editingFlightInfo;
  } catch (e) {
    if (box) box.textContent = '運航情報を取得できませんでした。時間をおいてもう一度お試しください。';
  }
}

/* ---------- 認証画面 ---------- */
let authMode = 'login';
let authEmailKeep = '';
/* v2.21：ログイン画面に残す案内文（登録後の自動ログイン失敗時などに使う。
   トーストと違い、画面遷移後も理由が残る） */
let authInfoMsg = '';
function renderAuth(mode) {
  document.body.classList.add('noauth');
  const fr = document.getElementById('fab-root'); if (fr) fr.innerHTML = '';
  if (mode) authMode = mode;
  const isLogin = authMode === 'login';
  const isForgot = authMode === 'forgot';
  let h = '<div class="auth-wrap">' +
    '<img class="auth-logo" src="icon-192.png" alt="">' +
    '<div class="page-title">' + (isForgot ? 'パスワードの再設定' : (isLogin ? 'ログイン' : 'アカウント登録')) + '</div>' +
    '<p class="page-sub">' + (isForgot
      ? '登録したメールアドレスを入力してください。パスワード再設定用の案内をお送りします。'
      : 'TabiLog の利用にはログインが必要です。旅行データはアカウントに紐づいてサーバーに保存されます。') + '</p>';
  if (isForgot) {
    h += '<div class="back-row"><button class="back-link" onclick="switchAuthMode(\'login\')">' + icon('chevL') + 'ログインに戻る</button></div>';
  } else {
    h += '<div class="auth-tabs">' +
      '<button class="auth-tab' + (isLogin ? ' active' : '') + '" onclick="switchAuthMode(\'login\')">ログイン</button>' +
      '<button class="auth-tab' + (!isLogin ? ' active' : '') + '" onclick="switchAuthMode(\'register\')">新規登録</button></div>';
  }
  h += '<div class="form-err" id="err-auth"></div>';
  if (isLogin && authInfoMsg) h += '<div class="note-box" style="margin-bottom:12px">' + esc(authInfoMsg) + '</div>';
  if (isForgot) {
    h += '<label class="f">メールアドレス</label><input type="email" id="fg-email" autocomplete="email" value="' + esc(authEmailKeep) + '">' +
      '<div class="progress-note" id="fg-done" style="display:none"></div>' +
      '<button class="btn block" id="fg-btn" onclick="doForgotPassword()">再設定の案内を送る</button>';
  } else if (isLogin) {
    h += '<label class="f">メールアドレス</label><input type="email" id="ac-email" autocomplete="email" value="' + esc(authEmailKeep) + '">' +
      '<label class="f">パスワード</label><input type="password" id="ac-pass" autocomplete="current-password">' +
      '<button class="btn block" id="ac-login-btn" onclick="doLogin()">ログイン</button>' +
      '<div class="auth-sub-link"><a href="javascript:void(0)" onclick="switchAuthMode(\'forgot\')">パスワードを忘れた場合</a></div>' +
      (appConfig.googleEnabled ? '<a class="btn ghost block" style="text-decoration:none" href="' + serverBase() + '/auth/google/start">Googleでログイン</a>' : '');
  } else {
    h += '<label class="f">ニックネーム<span class="req">*</span></label><input type="text" id="rg-name" autocomplete="nickname">' +
      '<div class="ferr" id="err-rg-name"></div>' +
      '<label class="f">メールアドレス<span class="req">*</span></label><input type="email" id="rg-email" autocomplete="email" value="' + esc(authEmailKeep) + '">' +
      '<div class="ferr" id="err-rg-email"></div>' +
      '<label class="f">パスワード<span class="req">*</span> <span class="hint">8文字以上</span></label><input type="password" id="rg-pass" autocomplete="new-password">' +
      '<div class="ferr" id="err-rg-pass"></div>' +
      '<label class="checkline"><input type="checkbox" id="rg-agree"><span><a href="javascript:void(0)" onclick="showTerms()">利用規約・プライバシーポリシー</a>に同意します</span></label>' +
      '<div class="ferr" id="err-rg-agree"></div>' +
      '<button class="btn block" id="rg-btn" onclick="doRegister()">登録</button>' +
      (appConfig.googleEnabled ? '<a class="btn ghost block" style="text-decoration:none" href="' + serverBase() + '/auth/google/start">Googleでログイン</a>' : '');
  }
  h += '</div>';
  view.innerHTML = h;
}
function switchAuthMode(mode) {
  const em = document.getElementById('ac-email') || document.getElementById('rg-email') || document.getElementById('fg-email');
  if (em) authEmailKeep = em.value.trim();
  authInfoMsg = '';
  renderAuth(mode);
}
async function doForgotPassword() {
  const email = val('fg-email');
  setFormErr('err-auth', '');
  if (!email) { setFormErr('err-auth', 'メールアドレスを入力してください'); return; }
  if (!validEmail(email)) { setFormErr('err-auth', 'メールアドレスの形式が正しくありません'); return; }
  const btn = document.getElementById('fg-btn');
  if (btn) btn.disabled = true;
  try {
    const res = await apiFetch('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) });
    if (res.status === 429) { setFormErr('err-auth', 'しばらく待ってから再度お試しください'); if (btn) btn.disabled = false; return; }
    /* アカウントの有無を明かさないよう、結果にかかわらず汎用の案内を表示する */
    const done = document.getElementById('fg-done');
    if (done) {
      done.style.display = '';
      done.textContent = '再設定用の案内を送信しました。管理者からリンクを受け取っている場合はそちらを開いてください。';
    }
    if (btn) btn.disabled = false;
  } catch (e) {
    setFormErr('err-auth', 'サーバーに接続できませんでした。通信環境を確認して、もう一度試してください');
    if (btn) btn.disabled = false;
  }
}
function showTerms() {
  openModal(modalHead('利用規約・プライバシーポリシー（簡易版）') +
    '<div class="body-text">' +
    '<p><b>利用規約</b><br>・本サービスは旅行計画の作成・共有のためのツールです。<br>・アカウント情報（メールアドレス・パスワード）はご自身で管理してください。<br>・他者の権利を侵害する目的での利用を禁止します。<br>・共有した旅行の内容は、共有メンバーが閲覧できます。<br>・サービス内容は予告なく変更・終了する場合があります。</p>' +
    '<p><b>プライバシーポリシー</b><br>・登録情報（ニックネーム、メールアドレス）と旅行データは、サービス提供のためにサーバーに保存されます。<br>・パスワードはハッシュ化して保存し、平文では保持しません。<br>・旅行データを第三者へ提供することはありません（法令に基づく場合を除く）。<br>・共有機能を使うと、招待したメンバーがその旅行の内容を閲覧できます。</p></div>' +
    '<div class="actions"><button class="btn" onclick="closeModal()">閉じる</button></div>');
}
async function doLogin() {
  const email = val('ac-email');
  const passEl = document.getElementById('ac-pass');
  const pass = passEl ? passEl.value : '';
  setFormErr('err-auth', '');
  if (!email || !pass) { setFormErr('err-auth', 'メールアドレスとパスワードを入力してください'); return; }
  if (!validEmail(email)) { setFormErr('err-auth', 'メールアドレスの形式が正しくありません'); return; }
  const btn = document.getElementById('ac-login-btn');
  if (btn) btn.disabled = true;
  try {
    const res = await apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password: pass }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { setFormErr('err-auth', body.error || 'ログインできませんでした。メールアドレスとパスワードを確認してください'); if (btn) btn.disabled = false; return; }
    setAuth(body.token, body.user);
    authEmailKeep = '';
    authInfoMsg = '';
    await afterLogin();
  } catch (e) {
    setFormErr('err-auth', 'サーバーに接続できませんでした。通信環境を確認して、もう一度試してください');
    if (btn) btn.disabled = false;
  }
}
async function doRegister() {
  const nickname = val('rg-name'), email = val('rg-email');
  const passEl = document.getElementById('rg-pass');
  const pass = passEl ? passEl.value : '';
  const agreeEl = document.getElementById('rg-agree');
  /* v2.21：エラーは各入力欄の下に統一し、最初のエラー欄にフォーカスする */
  setFormErr('err-auth', ''); setErr('err-rg-name', ''); setErr('err-rg-email', ''); setErr('err-rg-pass', ''); setErr('err-rg-agree', '');
  let firstBad = '';
  if (!nickname) { setErr('err-rg-name', 'ニックネームを入力してください'); firstBad = firstBad || 'rg-name'; }
  if (!email) { setErr('err-rg-email', 'メールアドレスを入力してください'); firstBad = firstBad || 'rg-email'; }
  else if (!validEmail(email)) { setErr('err-rg-email', 'メールアドレスの形式が正しくありません'); firstBad = firstBad || 'rg-email'; }
  if (!pass) { setErr('err-rg-pass', 'パスワードを入力してください'); firstBad = firstBad || 'rg-pass'; }
  else if (pass.length < 8) { setErr('err-rg-pass', 'パスワードは8文字以上で入力してください'); firstBad = firstBad || 'rg-pass'; }
  if (!agreeEl || !agreeEl.checked) { setErr('err-rg-agree', '利用規約・プライバシーポリシーへの同意が必要です'); firstBad = firstBad || 'rg-agree'; }
  if (firstBad) { focusField(firstBad); return; }
  const btn = document.getElementById('rg-btn');
  if (btn) btn.disabled = true;
  try {
    const res = await apiFetch('/api/auth/register', { method: 'POST', body: JSON.stringify({ nickname, email, password: pass, agree: true }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      /* サーバー側のエラーも、メールアドレスに関するものはメール欄の下に出す */
      if (body.error && body.error.indexOf('メール') >= 0) { setErr('err-rg-email', body.error); focusField('rg-email'); }
      else setFormErr('err-auth', body.error || '登録できませんでした');
      if (btn) btn.disabled = false;
      return;
    }
    const lr = await apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password: pass }) });
    const lb = await lr.json().catch(() => ({}));
    if (lr.ok) {
      setAuth(lb.token, lb.user);
      authEmailKeep = '';
      authInfoMsg = '';
      await afterLogin();
      showToast('登録しました');
    } else {
      /* v2.21：自動ログインに失敗した場合は、トーストではなくログイン画面に理由を残す */
      authEmailKeep = email;
      authInfoMsg = '登録が完了しました。自動ログインできなかったため、登録したメールアドレスとパスワードでログインしてください。';
      renderAuth('login');
    }
  } catch (e) {
    setFormErr('err-auth', 'サーバーに接続できませんでした。通信環境を確認して、もう一度試してください');
    if (btn) btn.disabled = false;
  }
}
async function afterLogin() {
  renderLoading();
  try {
    await fetchTrips();
  } catch (e) {
    renderBootError();
    return;
  }
  booted = true;
  state.tab = 'home';
  render();
  checkNotifications();
  processPendingJoin();
}

/* ---------- 起動・読み込み・接続エラー ---------- */
function renderLoading() {
  document.body.classList.remove('noauth');
  const fr = document.getElementById('fab-root'); if (fr) fr.innerHTML = '';
  view.innerHTML = '<div class="loading-wrap">読み込み中</div><div class="skl"></div><div class="skl short"></div><div class="skl"></div>';
}
function renderBootError() {
  document.body.classList.remove('noauth');
  const fr = document.getElementById('fab-root'); if (fr) fr.innerHTML = '';
  view.innerHTML = '<div class="empty" style="padding-top:70px">サーバーに接続できませんでした。<br>通信環境を確認してください。<br><button class="btn" onclick="boot()">再試行</button></div>';
}
/* ---------- プルトゥリフレッシュ（v2.14） ----------
   発動条件：縦スクロールが最上部（scrollY=0）のときだけ。モーダル表示中・
   横スクロール要素（.day-tools / .chips 等）の上では発動しない。
   更新内容：ページ再読み込みではなく、/api/config と旅行一覧を再取得して再描画する。
   認証画面（未ログイン）では location.reload() する。 */
const PTR_THRESHOLD = 72;
let ptrStartY = null, ptrPull = 0, ptrActive = false, ptrBusy = false, ptrMode = '';
let ptrInited = false; /* v2.27：boot 再試行時のリスナー重複登録を防ぐ */
function ptrIsModalOpen() { const m = document.getElementById('modal-root'); return !!(m && m.firstChild); }
function ptrPaint(mode) {
  const el = document.getElementById('ptr');
  if (!el) return;
  el.style.display = '';
  el.classList.remove('anim');
  const ready = ptrPull >= PTR_THRESHOLD;
  el.style.transform = 'translate(-50%, ' + Math.round(Math.max(ptrPull * 0.55 - 12, -12)) + 'px)';
  el.style.opacity = String(Math.min(Math.max(ptrPull / PTR_THRESHOLD, 0), 1));
  el.classList.toggle('ready', ready && mode === 'pull');
  if (mode !== ptrMode) {
    ptrMode = mode;
    const ico = el.querySelector('.ptr-ico');
    const label = el.querySelector('.ptr-label');
    if (ico) ico.innerHTML = mode === 'spin' ? '<span class="ptr-spinner"></span>' : icon('chevD', 16);
    if (label) label.textContent = mode === 'spin' ? '更新中' : '引っ張って更新';
  }
  if (mode === 'pull') {
    const label = el.querySelector('.ptr-label');
    if (label) label.textContent = ready ? '離して更新' : '引っ張って更新';
  }
}
function ptrReset() {
  ptrPull = 0; ptrActive = false; ptrMode = '';
  const el = document.getElementById('ptr');
  if (!el) return;
  el.classList.add('anim');
  el.style.transform = 'translate(-50%, -12px)';
  el.style.opacity = '0';
  setTimeout(() => { if (!ptrActive && !ptrBusy) el.style.display = 'none'; }, 260);
}
async function ptrRefresh() {
  ptrBusy = true;
  ptrPull = PTR_THRESHOLD;
  ptrPaint('spin');
  try {
    if (!account) { location.reload(); return; }
    await loadAppConfig();
    await flushSaves();
    await fetchTrips();
    render();
    showToast('最新の内容を読み込みました');
  } catch (e) {
    showToast('更新できませんでした。通信環境を確認してください', true);
  } finally {
    ptrBusy = false;
    ptrReset();
  }
}
function initPullToRefresh() {
  if (ptrInited) return; ptrInited = true;
  if (!document.getElementById('ptr')) return;
  document.addEventListener('touchstart', (e) => {
    ptrStartY = null;
    if (ptrBusy || ptrIsModalOpen()) return;
    if (e.touches.length !== 1) return;
    if (window.scrollY > 0) return;
    const t = e.target;
    if (t && t.closest && t.closest('.day-tools, .chips, .cover-swatches, .plan-menu, input, textarea, select')) return;
    ptrStartY = e.touches[0].clientY;
    ptrPull = 0; ptrActive = false;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (ptrStartY == null || ptrBusy) return;
    if (window.scrollY > 0) { ptrStartY = null; if (ptrActive) ptrReset(); return; }
    const dy = e.touches[0].clientY - ptrStartY;
    if (dy <= 0) { if (ptrActive) ptrReset(); ptrStartY = null; return; }
    ptrActive = true;
    ptrPull = Math.min(dy * 0.5, 120);
    if (e.cancelable) e.preventDefault();
    ptrPaint('pull');
  }, { passive: false });
  const end = () => {
    if (ptrStartY == null) return;
    ptrStartY = null;
    if (ptrActive && ptrPull >= PTR_THRESHOLD) ptrRefresh();
    else if (ptrActive) ptrReset();
  };
  document.addEventListener('touchend', end);
  document.addEventListener('touchcancel', end);
}

function loadAppConfig() {
  return apiFetch('/api/config').then(r => (r.ok ? r.json() : null)).then(c => { if (c) appConfig = c; }).catch(() => { /* ignore */ });
}
async function handleGoogleTokenFromHash() {
  const m = /#token=([^&]+)/.exec(location.hash || '');
  if (!m) return false;
  const tok = decodeURIComponent(m[1]);
  try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
  authToken = tok;
  try {
    const r = await apiFetch('/api/auth/me');
    if (!r.ok) throw new Error('me failed');
    const body = await r.json();
    setAuth(tok, body.user);
    await afterLogin();
  } catch (e) {
    clearAuth();
    renderAuth('login');
    showToast('Googleログインに失敗しました。もう一度試してください', true);
  }
  return true;
}
async function boot() {
  initPullToRefresh();
  /* PWA：サービスワーカーを登録する（失敗しても通常の動作に影響しない） */
  if ('serviceWorker' in navigator) {
    try { navigator.serviceWorker.register('sw.js').catch(() => { /* ignore */ }); } catch (e) { /* ignore */ }
  }
  /* v2.10：APIキー入力を廃止したため、旧バージョンで保存されたキーが残っていたら削除する */
  try { localStorage.removeItem(GMAPS_KEY_LS); localStorage.removeItem(AVIATION_KEY_LS); } catch (e) { /* ignore */ }
  captureJoinTokenFromHash();
  /* mapsEnabled / flightsEnabled を初回描画前に確定させるため、config の取得を待つ */
  await loadAppConfig();
  if (!account && !authToken) renderAuth(authMode);
  if (await handleGoogleTokenFromHash()) return;
  if (!authToken) { renderAuth('login'); return; }
  document.body.classList.remove('noauth');
  renderLoading();
  try {
    const r = await apiFetch('/api/auth/me');
    if (r.status === 401) { renderAuth('login'); return; }
    if (r.status === 403) {
      clearAuth();
      renderAuth('login');
      showToast('アカウントが停止されています', true);
      return;
    }
    if (!r.ok) throw new Error('me failed');
    const body = await r.json().catch(() => ({}));
    if (body.user) { account = body.user; try { localStorage.setItem(USER_LS, JSON.stringify(body.user)); } catch (e) { /* ignore */ } }
    await fetchTrips();
    booted = true;
    render();
    checkNotifications();
    processPendingJoin();
  } catch (e) {
    if (!account) { renderAuth('login'); return; }
    renderBootError();
  }
}
boot();
setInterval(checkNotifications, 60000);
