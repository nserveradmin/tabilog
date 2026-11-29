'use strict';
/* TabiLog v1 - 旅行計画・管理アプリ（ローカル保存版）
   仕様: 旅行CRUD / 予定と移動の分離 / 時刻の自動計算（手動時刻は保護）/
         費用・予算集計 / 持ち物チェック / Googleマップ連携（リンク形式） */
const DB_KEY = 'tabilog_data_v1';
const TRANSPORTS = ['電車', '車', 'バス', '飛行機', '徒歩', '自転車'];
const CATEGORIES = ['交通費', '宿泊費', '食費', '施設・観光費', 'その他'];
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

let DB = load();
let state = { tab: 'home', tripId: null, day: null, packTripId: null, showMap: false };

function load() {
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) { const d = JSON.parse(raw); if (d && Array.isArray(d.trips)) { d.items = d.items || []; d.expenses = d.expenses || []; d.packing = d.packing || []; d.accommodations = d.accommodations || []; return d; } }
  } catch (e) { /* ignore */ }
  return { trips: [], items: [], expenses: [], packing: [], accommodations: [] };
}
function save() { localStorage.setItem(DB_KEY, JSON.stringify(DB)); schedulePushAll(); }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function yen(n) { return '¥' + Number(n || 0).toLocaleString('ja-JP'); }
function todayStr() { const d = new Date(); return toStr(d); }
function toStr(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function parseDate(s) { const p = String(s).split('-').map(Number); return new Date(p[0], (p[1] || 1) - 1, p[2] || 1); }
function addDays(s, n) { const d = parseDate(s); d.setDate(d.getDate() + n); return toStr(d); }
function diffDays(a, b) { return Math.round((parseDate(b) - parseDate(a)) / 86400000); }
function fmtDate(s) { if (!s) return ''; const d = parseDate(s); return (d.getMonth() + 1) + '月' + d.getDate() + '日（' + WEEK[d.getDay()] + '）'; }
function fmtMin(m) { if (m == null || isNaN(m)) return '--:--'; m = Math.round(m); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'); }
function timeToMin(t) { if (!t) return null; const p = String(t).split(':').map(Number); if (isNaN(p[0])) return null; return p[0] * 60 + (p[1] || 0); }
function minToTime(m) { if (m == null) return ''; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }

function getTrip(id) { return DB.trips.find(t => t.id === id) || null; }
function tripDays(trip) {
  const out = []; if (!trip || !trip.start || !trip.end) return out;
  let cur = trip.start, guard = 0;
  while (cur <= trip.end && guard++ < 62) { out.push(cur); cur = addDays(cur, 1); }
  return out;
}
function dayItems(tripId, date) { return DB.items.filter(i => i.tripId === tripId && i.date === date); }

/* 時刻チェーン計算: 先頭は手動時刻か既定9:00から開始。
   予定=到着+滞在で出発、移動=出発+所要で到着。手動時刻がある予定はそこで再アンカーする。 */
function computeDay(tripId, date) {
  const items = dayItems(tripId, date);
  let cursor = null;
  return items.map(it => {
    const start = (it.startMin != null) ? it.startMin : (cursor != null ? cursor : 540);
    let end;
    if (it.kind === 'move') end = start + (Number(it.travelMin) || 0);
    else end = start + (Number(it.stayMin) || 0);
    cursor = end;
    return Object.assign({}, it, { _start: start, _end: end });
  });
}
function tripItemsCost(tripId) { return DB.items.filter(i => i.tripId === tripId).reduce((s, i) => s + (Number(i.cost) || 0), 0); }
function tripExpenses(tripId) { return DB.expenses.filter(e => e.tripId === tripId); }
function tripTotalCost(tripId) { return tripItemsCost(tripId) + tripExpenses(tripId).reduce((s, e) => s + (Number(e.amount) || 0), 0); }
function tripCostByCategory(tripId) {
  const m = {};
  DB.items.filter(i => i.tripId === tripId).forEach(i => { const c = i.category || 'その他'; m[c] = (m[c] || 0) + (Number(i.cost) || 0); });
  tripExpenses(tripId).forEach(e => { const c = e.category || 'その他'; m[c] = (m[c] || 0) + (Number(e.amount) || 0); });
  return m;
}
function mapsSearchUrl(q) { return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q); }
function mapsDirUrl(places) {
  if (!places.length) return '#';
  let u = 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(places[0]) + '&destination=' + encodeURIComponent(places[places.length - 1]) + '&travelmode=transit';
  if (places.length > 2) u += '&waypoints=' + encodeURIComponent(places.slice(1, -1).join('|'));
  return u;
}

/* ---------- 画面遷移 ---------- */
const view = document.getElementById('view');
document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => {
  state.tab = b.dataset.tab; state.tripId = null; render();
}));
function setTab(tab) { state.tab = tab; document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab)); }
function render() {
  setTab(state.tab);
  if (state.tripId) { renderTripDetail(); return; }
  if (state.tab === 'home') renderHome();
  else if (state.tab === 'trips') renderTrips();
  else if (state.tab === 'discover') renderDiscover();
  else if (state.tab === 'packing') renderPacking();
  else if (state.tab === 'settings') renderSettings();
  window.scrollTo(0, 0);
}
function tripCardHtml(t, extra) {
  const total = tripTotalCost(t.id);
  const days = t.start && t.end ? (diffDays(t.start, t.end) + 1) : 0;
  return '<div class="card tap" onclick="openTrip(\'' + t.id + '\')">' +
    '<div class="trip-name">' + esc(t.name || '無題の旅行') + '</div>' +
    '<div class="trip-meta">' + (t.destination ? '📍 ' + esc(t.destination) + '<br>' : '') +
    (t.start ? '🗓 ' + fmtDate(t.start) + ' 〜 ' + fmtDate(t.end) + (days ? '（' + days + '日間）' : '') : '日程未設定') +
    '<br>合計費用 <span class="cost">' + yen(total) + '</span>' + (t.budget ? ' / 予算 ' + yen(t.budget) : '') + shareBadgeHtml(t) + '</div>' +
    (extra || '') + '</div>';
}
function renderHome() {
  const today = todayStr();
  const upcoming = DB.trips.filter(t => t.end && t.end >= today).sort((a, b) => a.start < b.start ? -1 : 1);
  const next = upcoming[0];
  let h = '';
  if (next) {
    const d = diffDays(today, next.start);
    const badge = d > 0 ? '<span class="countdown">出発まであと' + d + '日</span>' : (next.end >= today && next.start <= today ? '<span class="countdown">旅行中</span>' : '');
    h += '<h2 class="sec">直近の旅行</h2>' + tripCardHtml(next, badge);
  }
  const recent = DB.trips.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 5);
  h += '<h2 class="sec">旅行計画</h2>';
  if (!recent.length) h += '<div class="empty">まだ旅行がありません。<br>最初の旅行計画を作ってみましょう。</div>';
  recent.forEach(t => { h += tripCardHtml(t); });
  h += '<button class="btn block" onclick="openTripEditor(null)">＋ 新しい旅行を作成</button>';
  view.innerHTML = h;
}
function renderTrips() {
  const today = todayStr();
  const list = DB.trips.slice().sort((a, b) => {
    const ae = a.end && a.end < today ? 1 : 0, be = b.end && b.end < today ? 1 : 0;
    if (ae !== be) return ae - be;
    return (a.start || '') < (b.start || '') ? -1 : 1;
  });
  let h = '<h2 class="sec">旅行一覧</h2>';
  if (!list.length) h += '<div class="empty">旅行計画がありません。</div>';
  list.forEach(t => { h += tripCardHtml(t); });
  h += '<button class="btn block" onclick="openTripEditor(null)">＋ 新しい旅行を作成</button>';
  view.innerHTML = h;
}
function openTrip(id) { state.tripId = id; state.showMap = false; const t = getTrip(id); const today = todayStr(); state.day = (t && t.start && today >= t.start && today <= t.end) ? today : (t ? t.start : null); render(); }
function backToList() { state.tripId = null; render(); }

/* ---------- 旅行詳細・タイムライン ---------- */
function renderTripDetail() {
  const t = getTrip(state.tripId);
  if (!t) { state.tripId = null; renderTrips(); return; }
  const days = tripDays(t);
  if (!days.includes(state.day)) state.day = days[0] || t.start;
  const total = tripTotalCost(t.id);
  const byCat = tripCostByCategory(t.id);
  const editable = canEditTrip(t);
  const isOwnerTrip = tripRoleOf(t) === 'owner';
  let h = '<button class="btn gray small" onclick="backToList()">← 一覧へ戻る</button>';
  h += '<div class="card" style="margin-top:12px"><div class="trip-name">' + esc(t.name || '無題の旅行') + '</div>' +
    '<div class="trip-meta">' + (t.destination ? '📍 ' + esc(t.destination) + '<br>' : '') +
    (t.start ? '🗓 ' + fmtDate(t.start) + ' 〜 ' + fmtDate(t.end) : '日程未設定') +
    (t.memo ? '<br>📝 ' + esc(t.memo) : '') + shareBadgeHtml(t) + '</div>' +
    (!editable ? '<div class="progress-note">この旅行は閲覧専用です（共有されています）。編集はできません。</div>' : '') +
    '<div class="seg-btns">' +
    (editable ? '<button class="btn sub small" onclick="openTripEditor(\'' + t.id + '\')">旅行情報を編集</button>' : '') +
    '<button class="btn sub small" onclick="gotoPacking(\'' + t.id + '\')">🎒 持ち物</button>' +
    (isOwnerTrip ? '<button class="btn danger small" onclick="deleteTrip(\'' + t.id + '\')">削除</button>' : '') + '</div></div>';

  h += nextBannerHtml(t);

  h += '<div class="card"><div class="kv"><span class="k">費用合計</span><span class="v">' + yen(total) + '</span></div>';
  if (t.budget) {
    const pct = Math.min(100, Math.round(total / t.budget * 100));
    h += '<div class="kv"><span class="k">予算</span><span class="v">' + yen(t.budget) + '</span></div>' +
      '<div class="kv"><span class="k">残り</span><span class="v">' + yen(t.budget - total) + '（使用率 ' + pct + '%）</span></div>' +
      '<div class="bar"><i class="' + (total > t.budget ? 'over' : '') + '" style="width:' + pct + '%"></i></div>';
  }
  Object.keys(byCat).sort().forEach(c => { if (byCat[c]) h += '<div class="kv"><span class="k">' + esc(c) + '</span><span class="v">' + yen(byCat[c]) + '</span></div>'; });
  h += '</div>';
  h += '<button class="btn sub block" style="margin-bottom:12px" onclick="openPrintView(\'' + t.id + '\')">📄 計画表（印刷用）を開く</button>';

  const accoms = DB.accommodations.filter(a => a.tripId === t.id);
  h += '<div class="card"><div class="trip-name" style="font-size:15px">🏨 宿泊施設</div>';
  if (!accoms.length) h += '<div class="trip-meta">未登録です。ホテル・旅館の情報を登録できます。</div>';
  accoms.forEach(a => {
    h += '<div style="margin-top:10px"><b>' + esc(a.name) + '</b>' +
      '<div class="trip-meta">' + (a.address ? esc(a.address) + ' ／ <a class="maplink" target="_blank" rel="noopener" href="' + mapsSearchUrl(a.address || a.name) + '">地図</a><br>' : '') +
      'チェックイン ' + fmtDate(a.checkInDate) + ' ' + esc(a.checkInTime || '') + (a.lastCheckInTime ? '（最終 ' + esc(a.lastCheckInTime) + '）' : '') +
      '<br>チェックアウト ' + fmtDate(a.checkOutDate) + ' ' + esc(a.checkOutTime || '') +
      (a.room ? '<br>部屋番号 ' + esc(a.room) : '') + (a.memo ? '<br>' + esc(a.memo) : '') + '</div>' +
      (editable ? '<div class="seg-btns"><button class="btn sub small" onclick="openAccomEditor(\'' + a.id + '\')">編集</button><button class="btn danger small" onclick="deleteAccom(\'' + a.id + '\')">削除</button></div>' : '') + '</div>';
  });
  h += (editable ? '<button class="btn gray block" onclick="openAccomEditor(null)">＋ 宿泊施設を追加</button>' : '') + '</div>';

  h += '<div class="card"><div class="trip-name" style="font-size:15px">🌤 天気（目的地）</div><div id="wx-box">' + wxBoxHtml(t) + '</div></div>';

  h += shareCardHtml(t);

  if (!days.length) {
    h += '<div class="empty">日程が未設定です。旅行情報の編集から開始日・終了日を設定してください。</div>';
    view.innerHTML = h; return;
  }
  h += '<div class="chips">' + days.map(d => '<button class="chip' + (d === state.day ? ' active' : '') + '" onclick="setDay(\'' + d + '\')">' + fmtDate(d) + '</button>').join('') + '</div>';

  if (editable && state.day === todayStr()) h += '<button class="btn sub block" style="margin-bottom:10px" onclick="openDelayModal()">⏰ 遅延を反映</button>';

  if (hasGmapsKey()) {
    h += '<button class="btn gray block" style="margin-bottom:10px" onclick="toggleDayMap()">🗺 地図を' + (state.showMap ? '隠す' : '表示') + '</button>';
    if (state.showMap) h += '<div id="day-map" class="day-map"></div><div id="day-map-msg" class="progress-note"></div>';
  }

  const items = computeDay(t.id, state.day);
  const places = items.filter(i => i.kind === 'stay' && i.title).map(i => i.title);
  h += '<div class="tl">';
  if (!items.length) h += '<div class="empty">この日の予定はまだありません。</div>';
  items.forEach(it => {
    const idx = DB.items.findIndex(x => x.id === it.id);
    const upDown = editable ? ('<button class="icon-btn" title="上へ" onclick="event.stopPropagation();moveItemPos(\'' + it.id + '\',-1)">↑</button>' +
      '<button class="icon-btn" title="下へ" onclick="event.stopPropagation();moveItemPos(\'' + it.id + '\',1)">↓</button>') : '';
    if (it.kind === 'move') {
      h += '<div class="tl-item"><div class="tl-time"><div class="arr">' + fmtMin(it._start) + '</div><div class="dep">↓ ' + fmtMin(it._end) + '</div></div>' +
        '<div class="tl-dot move"><i></i></div>' +
        '<div class="tl-body move" onclick="openItemEditor(\'' + it.id + '\')"><div class="tl-title">🚃 ' + esc(it.transport || '電車') + 'で移動' + (it.startMin != null ? '<span class="fixed-badge">固定</span>' : '') + (it.durAuto ? '<span class="auto-badge">自動</span>' : '') + '</div>' +
        '<div class="tl-sub">' + (it.title ? esc(it.title) + ' ／ ' : '') + '所要 ' + (it.travelMin || 0) + '分' + (it.distanceKm ? ' ／ 約' + it.distanceKm + 'km' : '') + (it.cost ? ' ／ <span class="cost">' + yen(it.cost) + '</span>' : '') + (it.memo ? '<br>' + esc(it.memo) : '') + (it.flightNo ? '<br>✈ ' + esc(it.flightNo) : '') + (it.flightInfo ? '<br>' + esc(it.flightInfo) : '') + '</div>' +
        '<div>' + upDown + '</div>' +
        (editable && hasGmapsKey() ? '<div style="margin-top:6px"><button class="btn sub small" onclick="event.stopPropagation();fetchMoveDuration(\'' + it.id + '\')">所要時間を取得</button></div>' : '') +
        '</div></div>';
    } else {
      h += '<div class="tl-item"><div class="tl-time"><div class="arr">' + fmtMin(it._start) + '</div><div class="dep">〜 ' + fmtMin(it._end) + '</div></div>' +
        '<div class="tl-dot"><i></i></div>' +
        '<div class="tl-body" onclick="openItemEditor(\'' + it.id + '\')"><div class="tl-title">' + esc(it.title || '予定') + (it.startMin != null ? '<span class="fixed-badge">固定</span>' : '') + '</div>' +
        '<div class="tl-sub">滞在 ' + (it.stayMin || 0) + '分' + (it.cost ? ' ／ <span class="cost">' + yen(it.cost) + '</span>' : '') +
        ' ／ <a class="maplink" target="_blank" rel="noopener" onclick="event.stopPropagation()" href="' + mapsSearchUrl(it.title || '') + '">Googleマップで開く</a>' +
        (it.memo ? '<br>' + esc(it.memo) : '') + '</div><div>' + upDown + '</div></div></div>';
    }
    void idx;
  });
  h += '</div>';
  if (places.length >= 2) h += '<a class="btn sub block" target="_blank" rel="noopener" href="' + mapsDirUrl(places) + '">この日のルートをGoogleマップで開く</a>';
  if (editable && hasGmapsKey() && items.some(i => i.kind === 'move')) h += '<button class="btn sub block" onclick="fetchAllMoveDurations()">この日の移動時間をまとめて取得</button>';
  if (editable) h += '<div class="seg-btns"><button class="btn" onclick="openItemEditor(null,\'stay\')">＋ 予定を追加</button><button class="btn sub" onclick="openItemEditor(null,\'move\')">＋ 移動を追加</button></div>';

  const exps = tripExpenses(t.id).filter(e => e.date === state.day);
  h += '<h2 class="sec">この日の費用（予定以外）</h2>';
  if (!exps.length) h += '<div class="progress-note">宿泊費など、予定に紐づかない費用はこちらに登録できます。</div>';
  exps.forEach(e => {
    h += '<div class="pack-item"><div class="nm">' + esc(e.title || e.category) + ' <span class="memo">' + esc(e.category) + '</span></div><span class="cost">' + yen(e.amount) + '</span>' + (editable ? '<button class="icon-btn" onclick="deleteExpense(\'' + e.id + '\')">✕</button>' : '') + '</div>';
  });
  if (editable) h += '<button class="btn gray block" onclick="openExpenseEditor()">＋ 費用を追加</button>';
  view.innerHTML = h;
  if (state.showMap && hasGmapsKey()) initDayMap();
}
function setDay(d) { state.day = d; renderTripDetail(); }
function gotoPacking(tripId) { state.tripId = null; state.tab = 'packing'; state.packTripId = tripId; render(); }
function moveItemPos(id, dir) {
  const it = DB.items.find(i => i.id === id); if (!it) return;
  if (!guardEdit(getTrip(it.tripId))) return;
  const dayList = dayItems(it.tripId, it.date);
  const pos = dayList.findIndex(i => i.id === id);
  const swapWith = dayList[pos + dir]; if (!swapWith) return;
  const a = DB.items.findIndex(i => i.id === id), b = DB.items.findIndex(i => i.id === swapWith.id);
  const tmp = DB.items[a]; DB.items[a] = DB.items[b]; DB.items[b] = tmp;
  save(); renderTripDetail();
}

/* ---------- 編集モーダル ---------- */
function openModal(html) { document.getElementById('modal-root').innerHTML = '<div class="modal-bg" onclick="if(event.target===this)closeModal()"><div class="modal">' + html + '</div></div>'; }
function closeModal() { document.getElementById('modal-root').innerHTML = ''; }
function val(id) { const el = document.getElementById(id); return el ? el.value.trim() : ''; }
function num(id) { const v = parseInt(val(id), 10); return isNaN(v) ? 0 : v; }

function openTripEditor(id) {
  const t = id ? getTrip(id) : null;
  if (t && !guardEdit(t)) return;
  openModal('<h3>' + (t ? '旅行情報を編集' : '新しい旅行') + '</h3>' +
    '<label class="f">旅行名 *</label><input type="text" id="f-name" value="' + esc(t ? t.name : '') + '" placeholder="例：京都旅行">' +
    '<label class="f">目的地</label><input type="text" id="f-dest" value="' + esc(t ? t.destination : '') + '" placeholder="例：京都">' +
    '<div class="row2"><div><label class="f">開始日</label><input type="date" id="f-start" value="' + esc(t ? t.start : '') + '"></div>' +
    '<div><label class="f">終了日</label><input type="date" id="f-end" value="' + esc(t ? t.end : '') + '"></div></div>' +
    '<label class="f">予算（円・任意）</label><input type="number" id="f-budget" min="0" value="' + (t && t.budget ? t.budget : '') + '" placeholder="例：60000">' +
    '<label class="f">メモ</label><textarea id="f-memo" placeholder="旅行のメモ">' + esc(t ? t.memo : '') + '</textarea>' +
    '<div class="actions"><button class="btn gray" onclick="closeModal()">キャンセル</button><button class="btn" onclick="saveTrip(\'' + (id || '') + '\')">保存</button></div>');
}
function saveTrip(id) {
  const name = val('f-name'); if (!name) { alert('旅行名を入力してください'); return; }
  let start = val('f-start'), end = val('f-end');
  if (start && end && end < start) { const tmp = start; start = end; end = tmp; }
  const data = { name, destination: val('f-dest'), start, end, budget: num('f-budget'), memo: val('f-memo'), updatedAt: Date.now() };
  if (id) { Object.assign(getTrip(id), data); }
  else { const t = Object.assign({ id: uid(), createdAt: Date.now() }, data); DB.trips.push(t); id = t.id; }
  save(); closeModal();
  const savedTrip = getTrip(id);
  if (savedTrip && !savedTrip.serverId) uploadTrip(savedTrip).then(() => { if (state.tripId === id) renderTripDetail(); });
  if (state.tripId || state.tab === 'trips') openTrip(id); else render();
}
function deleteTrip(id) {
  const t = getTrip(id);
  if (t && tripRoleOf(t) !== 'owner') { alert('削除できるのはオーナーのみです'); return; }
  if (!confirm('この旅行と、予定・費用・持ち物をすべて削除します。よろしいですか？')) return;
  if (t && t.serverId && authToken) {
    apiFetch('/api/trips/' + encodeURIComponent(t.serverId), { method: 'DELETE' }).catch(() => {});
    delete lastPushed[t.serverId];
  }
  DB.trips = DB.trips.filter(t => t.id !== id);
  DB.items = DB.items.filter(i => i.tripId !== id);
  DB.expenses = DB.expenses.filter(e => e.tripId !== id);
  DB.packing = DB.packing.filter(p => p.tripId !== id);
  DB.accommodations = DB.accommodations.filter(a => a.tripId !== id);
  save(); state.tripId = null; render();
}

function openItemEditor(id, kind) {
  if (!guardEdit(getTrip(state.tripId))) return;
  const it = id ? DB.items.find(i => i.id === id) : null;
  const k = it ? it.kind : (kind || 'stay');
  const catOpts = CATEGORIES.map(c => '<option value="' + c + '"' + (it && it.category === c ? ' selected' : '') + '>' + c + '</option>').join('');
  const trOpts = TRANSPORTS.map(c => '<option value="' + c + '"' + (it && it.transport === c ? ' selected' : '') + '>' + c + '</option>').join('');
  let fields = '';
  if (k === 'stay') {
    fields = '<label class="f">場所・やること *</label><input type="text" id="f-title" value="' + esc(it ? it.title : '') + '" placeholder="例：清水寺">' +
      '<div class="row2"><div><label class="f">開始時刻（空欄=自動計算）</label><input type="time" id="f-start" value="' + (it && it.startMin != null ? minToTime(it.startMin) : '') + '"></div>' +
      '<div><label class="f">滞在時間（分）</label><input type="number" id="f-dur" min="0" value="' + (it ? (it.stayMin || 0) : 60) + '"></div></div>' +
      '<div class="progress-note">開始時刻を入れると、その時刻で固定されます（後続は自動で再計算）。</div>';
  } else {
    editingFlightInfo = it ? (it.flightInfo || '') : '';
    fields = '<label class="f">移動手段</label><select id="f-transport" onchange="toggleFlightFields()">' + trOpts + '</select>' +
      '<label class="f">区間メモ（任意）</label><input type="text" id="f-title" value="' + esc(it ? it.title : '') + '" placeholder="例：京都駅 → 清水道">' +
      '<div class="row2"><div><label class="f">出発時刻（空欄=自動計算）</label><input type="time" id="f-start" value="' + (it && it.startMin != null ? minToTime(it.startMin) : '') + '"></div>' +
      '<div><label class="f">所要時間（分）</label><input type="number" id="f-dur" min="0" value="' + (it ? (it.travelMin || 0) : 30) + '"></div></div>' +
      (it && it.durAuto ? '<div class="progress-note">所要時間は自動取得した値です。変更すると手動設定として保護され、まとめて取得では上書きされません。</div>' : '') +
      '<div id="f-flight-wrap" style="display:none">' +
      '<label class="f">便名（例：NH105）</label><input type="text" id="f-flightno" value="' + esc(it ? (it.flightNo || '') : '') + '" placeholder="例：NH105">' +
      '<div class="progress-note" id="f-flightinfo">' + esc(it ? (it.flightInfo || '') : '') + '</div>' +
      (hasAviationKey() ? '<button class="btn sub small" onclick="fetchFlightInfo()">運航情報を取得</button>' : '<div class="progress-note">運航情報の取得には、設定タブで Aviationstack APIキー の設定が必要です。</div>') +
      '</div>';
  }
  openModal('<h3>' + (it ? '編集' : (k === 'stay' ? '予定を追加' : '移動を追加')) + '（' + fmtDate(state.day) + '）</h3>' + fields +
    '<div class="row2"><div><label class="f">費用（円）</label><input type="number" id="f-cost" min="0" value="' + (it ? (it.cost || 0) : 0) + '"></div>' +
    '<div><label class="f">費目</label><select id="f-cat">' + catOpts + '</select></div></div>' +
    '<label class="f">メモ</label><textarea id="f-memo" placeholder="予約情報など">' + esc(it ? it.memo : '') + '</textarea>' +
    '<div class="actions"><button class="btn gray" onclick="closeModal()">キャンセル</button><button class="btn" onclick="saveItem(\'' + (id || '') + '\',\'' + k + '\')">保存</button></div>' +
    (it ? '<button class="btn danger block" onclick="deleteItem(\'' + it.id + '\')">この項目を削除</button>' : ''));
  if (!it) { const s = document.getElementById('f-cat'); if (s) s.value = (k === 'move') ? '交通費' : '施設・観光費'; }
  toggleFlightFields();
}
function saveItem(id, kind) {
  const title = val('f-title');
  if (kind === 'stay' && !title) { alert('場所・やることを入力してください'); return; }
  const data = {
    kind, title, startMin: timeToMin(val('f-start')),
    cost: num('f-cost'), category: val('f-cat') || 'その他', memo: val('f-memo')
  };
  if (kind === 'stay') data.stayMin = num('f-dur');
  else {
    data.travelMin = num('f-dur'); data.transport = val('f-transport') || '電車';
    if (data.transport === '飛行機') { data.flightNo = val('f-flightno'); data.flightInfo = editingFlightInfo || ''; }
    /* 所要時間を手動で変更したら durAuto=false（自動取得で上書きしない）。新規作成も手動扱い */
    const oldItem = id ? DB.items.find(i => i.id === id) : null;
    if (!oldItem || (oldItem.travelMin || 0) !== data.travelMin) data.durAuto = false;
  }
  if (id) Object.assign(DB.items.find(i => i.id === id), data);
  else DB.items.push(Object.assign({ id: uid(), tripId: state.tripId, date: state.day }, data));
  const t = getTrip(state.tripId); if (t) t.updatedAt = Date.now();
  save(); closeModal(); renderTripDetail();
}
function deleteItem(id) {
  if (!guardEdit(getTrip(state.tripId))) return;
  if (!confirm('この項目を削除しますか？')) return;
  DB.items = DB.items.filter(i => i.id !== id);
  save(); closeModal(); renderTripDetail();
}
function openExpenseEditor() {
  if (!guardEdit(getTrip(state.tripId))) return;
  const catOpts = CATEGORIES.map(c => '<option value="' + c + '">' + c + '</option>').join('');
  openModal('<h3>費用を追加（' + fmtDate(state.day) + '）</h3>' +
    '<label class="f">内容 *</label><input type="text" id="f-title" placeholder="例：ホテル代">' +
    '<div class="row2"><div><label class="f">金額（円）</label><input type="number" id="f-amount" min="0" value="0"></div>' +
    '<div><label class="f">費目</label><select id="f-cat">' + catOpts + '</select></div></div>' +
    '<div class="actions"><button class="btn gray" onclick="closeModal()">キャンセル</button><button class="btn" onclick="saveExpense()">保存</button></div>');
  const s = document.getElementById('f-cat'); if (s) s.value = '宿泊費';
}
function saveExpense() {
  const title = val('f-title'); if (!title) { alert('内容を入力してください'); return; }
  DB.expenses.push({ id: uid(), tripId: state.tripId, date: state.day, title, amount: num('f-amount'), category: val('f-cat') || 'その他' });
  save(); closeModal(); renderTripDetail();
}
function deleteExpense(id) {
  if (!guardEdit(getTrip(state.tripId))) return;
  if (!confirm('この費用を削除しますか？')) return;
  DB.expenses = DB.expenses.filter(e => e.id !== id);
  save(); renderTripDetail();
}

/* ---------- 見つける ---------- */
let discoverResults = [];
function renderDiscover() {
  if (hasGmapsKey()) {
    const dt = discoverTargetTrip();
    const chips = dt ? '<div class="progress-note" style="margin-bottom:2px">「' + esc(dt.name || '旅行') + '」の目的地のおすすめ検索</div><div class="chips">' +
      ['観光スポット', 'グルメ', 'ホテル'].map(k => { const q = dt.destination + ' ' + k; return '<button class="chip" data-q="' + esc(q) + '" onclick="discoverChip(this)">' + esc(q) + '</button>'; }).join('') + '</div>' : '';
    view.innerHTML = '<h2 class="sec">見つける</h2>' +
      '<div class="card"><label class="f" style="margin-top:0">エリア・キーワード</label>' +
      '<input type="text" id="d-q" placeholder="例：京都 観光スポット">' +
      '<button class="btn block" onclick="discoverPlacesSearch()">スポットを検索</button>' +
      '<div class="progress-note">Google Places で検索します。気になる場所はそのまま旅行の予定に追加できます。</div></div>' +
      chips +
      '<div id="d-results"></div>';
    return;
  }
  view.innerHTML = '<h2 class="sec">見つける</h2>' +
    '<div class="note-box">おすすめ観光地の自動表示は、情報源（API）が未決定のため準備中です。今はGoogleマップ検索への導線を用意しています。気になる場所は、旅行詳細の「予定を追加」から計画に入れられます。<br>設定タブで Google Maps API キーを設定すると、このタブでスポット検索と旅行への追加ができるようになります。</div>' +
    '<div class="card"><label class="f" style="margin-top:0">エリア・キーワード</label>' +
    '<input type="text" id="d-q" placeholder="例：京都 観光スポット">' +
    '<button class="btn block" onclick="discoverSearch()">Googleマップで探す</button></div>';
}
function discoverSearch() {
  const q = val('d-q'); if (!q) { alert('キーワードを入力してください'); return; }
  window.open(mapsSearchUrl(q), '_blank');
}

/* ---------- 持ち物 ---------- */
function renderPacking() {
  if (!DB.trips.length) { view.innerHTML = '<h2 class="sec">持ち物</h2><div class="empty">先に旅行を作成してください。</div>'; return; }
  if (!state.packTripId || !getTrip(state.packTripId)) state.packTripId = DB.trips[0].id;
  const t = getTrip(state.packTripId);
  const pEditable = canEditTrip(t);
  const list = DB.packing.filter(p => p.tripId === t.id);
  const done = list.filter(p => p.checked).length;
  let h = '<h2 class="sec">持ち物リスト</h2><div class="chips">' +
    DB.trips.map(x => '<button class="chip' + (x.id === t.id ? ' active' : '') + '" onclick="state.packTripId=\'' + x.id + '\';renderPacking()">' + esc(x.name || '無題') + '</button>').join('') + '</div>';
  h += '<div class="progress-note">' + esc(t.name) + '：' + done + ' / ' + list.length + ' 準備済み' + (pEditable ? '' : '（閲覧専用のため変更できません）') + '</div>';
  list.forEach(p => {
    h += '<div class="pack-item' + (p.checked ? ' done' : '') + '"><input type="checkbox"' + (p.checked ? ' checked' : '') + (pEditable ? '' : ' disabled') + ' onchange="togglePack(\'' + p.id + '\')">' +
      '<div class="nm">' + esc(p.name) + (p.memo ? '<div class="memo">' + esc(p.memo) + '</div>' : '') + '</div>' +
      (pEditable ? '<button class="icon-btn" onclick="deletePack(\'' + p.id + '\')">✕</button>' : '') + '</div>';
  });
  if (!list.length) h += '<div class="empty">持ち物がまだ登録されていません。</div>';
  if (pEditable) {
    h += '<div class="card"><label class="f" style="margin-top:0">持ち物を追加</label><input type="text" id="p-name" placeholder="例：充電器">' +
      '<label class="f">メモ（任意）</label><input type="text" id="p-memo" placeholder="">' +
      '<button class="btn block" onclick="addPack()">追加</button></div>';
  }
  view.innerHTML = h;
}
function addPack() {
  if (!guardEdit(getTrip(state.packTripId))) return;
  const name = val('p-name'); if (!name) { alert('持ち物名を入力してください'); return; }
  DB.packing.push({ id: uid(), tripId: state.packTripId, name, memo: val('p-memo'), checked: false });
  save(); renderPacking();
}
function togglePack(id) { const p = DB.packing.find(x => x.id === id); if (p) { if (!guardEdit(getTrip(p.tripId))) { renderPacking(); return; } p.checked = !p.checked; save(); renderPacking(); } }
function deletePack(id) { const p = DB.packing.find(x => x.id === id); if (p && !guardEdit(getTrip(p.tripId))) return; DB.packing = DB.packing.filter(p => p.id !== id); save(); renderPacking(); }

/* ---------- 設定 ---------- */
function renderSettings() {
  const gk = gmapsKey();
  const ak = aviationKey();
  view.innerHTML = '<h2 class="sec">設定</h2>' +
    accountCardHtml() +
    notifyCardHtml() +
    '<div class="card"><div class="trip-name" style="font-size:15px">Google Maps APIキー</div>' +
    '<div class="trip-meta">状態：' + (gk ? '設定済み' : '未設定') + '<br>キーを設定すると、見つけるタブのスポット検索、移動の所要時間の自動取得、旅行詳細の地図表示が有効になります。</div>' +
    '<label class="f">APIキー</label><input type="password" id="g-key" value="' + esc(gk) + '" placeholder="AIza..." autocomplete="off">' +
    '<div class="seg-btns"><button class="btn" onclick="saveGmapsKey()">保存</button><button class="btn sub" onclick="testGmapsKey()">接続テスト</button></div>' +
    (gk ? '<button class="btn danger block" onclick="clearGmapsKey()">キーを削除</button>' : '') +
    '<div id="g-test-result" class="progress-note"></div>' +
    '<div style="border-top:1px solid var(--line);margin-top:14px;padding-top:4px"><div class="trip-name" style="font-size:14px">Aviationstack APIキー（航空便情報）</div>' +
    '<div class="trip-meta">状態：' + (ak ? '設定済み' : '未設定') + '<br>キーを設定すると、飛行機の移動で便名から運航情報（航空会社・出発/到着空港・予定時刻・ステータス）を取得できます。</div>' +
    '<label class="f">APIキー</label><input type="password" id="av-key" value="' + esc(ak) + '" placeholder="access key" autocomplete="off">' +
    '<div class="seg-btns"><button class="btn" onclick="saveAviationKey()">保存</button>' + (ak ? '<button class="btn danger" onclick="clearAviationKey()">キーを削除</button>' : '') + '</div></div>' +
    '<div class="progress-note">※ キーはこのブラウザ内にのみ保存されます。外部サーバーには送信されません。</div></div>' +
    '<div class="card"><div class="trip-name" style="font-size:15px">データ管理</div>' +
    '<div class="trip-meta">データはこの端末のブラウザ内に保存され、ログイン中はサーバーと自動で同期されます。</div>' +
    '<button class="btn sub block" onclick="exportData()">データをエクスポート（JSON）</button>' +
    '<label class="btn gray block" style="margin-top:10px">データをインポート<input type="file" accept="application/json" style="display:none" onchange="importData(this)"></label>' +
    '<button class="btn danger block" onclick="wipeData()">全データを削除</button></div>' +
    '<div class="card"><div class="trip-name" style="font-size:15px">アプリ情報</div>' +
    '<div class="trip-meta">TabiLog v2.1<br>対応済み：旅行管理／スケジュール（予定・移動の分離、時刻の自動計算）／費用・予算／持ち物／宿泊施設／天気（Open-Meteo）／計画表の印刷／Googleマップ連携（リンク）／Google Maps API連携（APIキー設定時：スポット検索・所要時間と運賃の自動取得・地図表示）／アカウント・サーバー同期・共有（役割：オーナー/管理者/編集者/閲覧者）／Googleログイン（サーバー設定時）／通知（予定・チェックイン）／遅延時の再計算・調整提案／航空便情報（Aviationstackキー設定時）</div></div>';
}
function exportData() {
  const blob = new Blob([JSON.stringify(DB, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'tabilog-data.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function importData(input) {
  const f = input.files && input.files[0]; if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      const d = JSON.parse(r.result);
      if (!d || !Array.isArray(d.trips)) throw new Error('bad format');
      DB = { trips: d.trips || [], items: d.items || [], expenses: d.expenses || [], packing: d.packing || [], accommodations: d.accommodations || [] };
      save(); alert('インポートしました'); state.tripId = null; state.tab = 'home'; render();
    } catch (e) { alert('読み込めませんでした（形式が違います）'); }
  };
  r.readAsText(f);
}
function wipeData() {
  if (!confirm('すべての旅行データを削除します。よろしいですか？')) return;
  if (!confirm('本当に削除しますか？この操作は取り消せません。')) return;
  DB = { trips: [], items: [], expenses: [], packing: [], accommodations: [] };
  save(); state.tripId = null; state.tab = 'home'; render();
}

render();

/* ---------- 宿泊施設 ---------- */
function openAccomEditor(id) {
  if (!guardEdit(getTrip(state.tripId))) return;
  const a = id ? DB.accommodations.find(x => x.id === id) : null;
  const t = getTrip(state.tripId);
  openModal('<h3>' + (a ? '宿泊施設を編集' : '宿泊施設を追加') + '</h3>' +
    '<label class="f">施設名 *</label><input type="text" id="a-name" value="' + esc(a ? a.name : '') + '" placeholder="例：〇〇ホテル">' +
    '<label class="f">住所</label><input type="text" id="a-address" value="' + esc(a ? a.address : '') + '" placeholder="例：京都市東山区〇〇">' +
    '<div class="row2"><div><label class="f">チェックイン日</label><input type="date" id="a-cidate" value="' + esc(a ? a.checkInDate : (t ? t.start : '')) + '"></div>' +
    '<div><label class="f">チェックアウト日</label><input type="date" id="a-codate" value="' + esc(a ? a.checkOutDate : (t ? addDays(t.start, 1) : '')) + '"></div></div>' +
    '<div class="row2"><div><label class="f">チェックイン時刻</label><input type="time" id="a-citime" value="' + esc(a ? a.checkInTime : '15:00') + '"></div>' +
    '<div><label class="f">最終チェックイン</label><input type="time" id="a-lasttime" value="' + esc(a ? a.lastCheckInTime : '') + '"></div></div>' +
    '<div class="row2"><div><label class="f">チェックアウト時刻</label><input type="time" id="a-cotime" value="' + esc(a ? a.checkOutTime : '10:00') + '"></div>' +
    '<div><label class="f">部屋番号</label><input type="text" id="a-room" value="' + esc(a ? a.room : '') + '" placeholder="任意"></div></div>' +
    '<label class="f">メモ</label><textarea id="a-memo" placeholder="予約番号・食事時間など">' + esc(a ? a.memo : '') + '</textarea>' +
    '<div class="actions"><button class="btn gray" onclick="closeModal()">キャンセル</button><button class="btn" onclick="saveAccom(\'' + (id || '') + '\')">保存</button></div>');
}
function saveAccom(id) {
  const name = val('a-name'); if (!name) { alert('施設名を入力してください'); return; }
  const data = { name, address: val('a-address'), checkInDate: val('a-cidate'), checkOutDate: val('a-codate'), checkInTime: val('a-citime'), lastCheckInTime: val('a-lasttime'), checkOutTime: val('a-cotime'), room: val('a-room'), memo: val('a-memo') };
  if (id) Object.assign(DB.accommodations.find(x => x.id === id), data);
  else DB.accommodations.push(Object.assign({ id: uid(), tripId: state.tripId }, data));
  save(); closeModal(); renderTripDetail();
}
function deleteAccom(id) {
  if (!guardEdit(getTrip(state.tripId))) return;
  if (!confirm('この宿泊施設を削除しますか？')) return;
  DB.accommodations = DB.accommodations.filter(a => a.id !== id);
  save(); renderTripDetail();
}

/* ---------- 天気（Open-Meteo、APIキー不要） ---------- */
var WX = {};
try { WX = JSON.parse(localStorage.getItem('tabilog_wx') || '{}'); } catch (e) { WX = {}; }
function wxLabel(code) {
  if (code === 0) return '☀️ 快晴';
  if (code === 1) return '🌤 晴れ';
  if (code === 2) return '⛅ 晴れ時々曇り';
  if (code === 3) return '☁️ 曇り';
  if (code === 45 || code === 48) return '🌫 霧';
  if (code >= 51 && code <= 55) return '🌦 霧雨';
  if (code === 56 || code === 57) return '🌧 凍る霧雨';
  if (code >= 61 && code <= 65) return '🌧 雨';
  if (code === 66 || code === 67) return '🌧 凍る雨';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return '❄️ 雪';
  if (code >= 80 && code <= 82) return '🌦 にわか雨';
  if (code === 95) return '⛈ 雷雨';
  if (code === 96 || code === 99) return '⛈ 雷雨（雹）';
  return '—';
}
function wxBoxHtml(t) {
  const w = WX[t.id];
  if (!t.destination) return '<div class="trip-meta">目的地が未設定です。旅行情報に目的地を入れると天気を取得できます。</div>';
  if (!w) return '<div class="trip-meta">「' + esc(t.destination) + '」の予報をOpen-Meteoから取得します。</div><button class="btn sub block" onclick="fetchWeather(\'' + t.id + '\')">天気を取得</button>';
  if (w.error) return '<div class="trip-meta">' + esc(w.error) + '</div><button class="btn sub block" onclick="fetchWeather(\'' + t.id + '\')">再取得</button>';
  let h = '<div class="trip-meta">' + esc(w.placeName || t.destination) + ' の予報（取得：' + esc(w.fetchedOn) + '）</div>';
  w.days.forEach(d => {
    h += '<div class="kv"><span class="k">' + fmtDate(d.date) + '</span><span class="v">' + wxLabel(d.code) + ' ' + (d.tmax != null ? Math.round(d.tmax) + '°' : '--') + ' / ' + (d.tmin != null ? Math.round(d.tmin) + '°' : '--') + (d.pop != null ? '（降水 ' + d.pop + '%）' : '') + '</span></div>';
  });
  h += '<button class="btn gray block" onclick="fetchWeather(\'' + t.id + '\')">天気を更新</button>';
  return h;
}
async function fetchWeather(tripId) {
  const t = getTrip(tripId); if (!t || !t.destination) return;
  const box = document.getElementById('wx-box');
  if (box) box.innerHTML = '<div class="trip-meta">取得中…</div>';
  try {
    const g = await (await fetch('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(t.destination) + '&count=1&language=ja&format=json')).json();
    if (!g.results || !g.results.length) throw new Error('目的地が見つかりませんでした');
    const p = g.results[0];
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + p.latitude + '&longitude=' + p.longitude +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Asia%2FTokyo&start_date=' + t.start + '&end_date=' + t.end;
    const f = await (await fetch(url)).json();
    if (!f.daily || !f.daily.time) throw new Error('予報の提供範囲外です（出発が近づいたら表示されます）');
    WX[tripId] = {
      placeName: (p.name || '') + (p.admin1 ? '（' + p.admin1 + '）' : ''), fetchedOn: todayStr(),
      days: f.daily.time.map((d, i) => ({ date: d, code: f.daily.weather_code[i], tmax: f.daily.temperature_2m_max[i], tmin: f.daily.temperature_2m_min[i], pop: f.daily.precipitation_probability_max ? f.daily.precipitation_probability_max[i] : null }))
    };
  } catch (e) {
    WX[tripId] = { error: '天気を取得できませんでした：' + (e && e.message ? e.message : '通信エラー') };
  }
  try { localStorage.setItem('tabilog_wx', JSON.stringify(WX)); } catch (e) { /* ignore */ }
  if (state.tripId === tripId) renderTripDetail();
}

/* ---------- 計画表（印刷用） ---------- */
function openPrintView(tripId) {
  const t = getTrip(tripId); if (!t) return;
  const days = tripDays(t);
  const total = tripTotalCost(tripId);
  const byCat = tripCostByCategory(tripId);
  const accoms = DB.accommodations.filter(a => a.tripId === tripId);
  const packs = DB.packing.filter(p => p.tripId === tripId);
  let h = '<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>' + esc(t.name) + ' - 旅行計画表</title>' +
    '<style>body{font-family:sans-serif;color:#222;margin:24px}h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;border-bottom:2px solid #0e7c86;padding-bottom:3px;margin:22px 0 8px}.meta{color:#555;font-size:13px}table{width:100%;border-collapse:collapse;font-size:13.5px}td,th{border-bottom:1px solid #ddd;padding:5px 6px;text-align:left;vertical-align:top}.time{white-space:nowrap;font-weight:700}.move{color:#345;background:#f2f6fb}.sum td{border:none;padding:2px 6px}@media print{button{display:none}}</style></head><body>' +
    '<button onclick="window.print()">🖨 印刷する</button>' +
    '<h1>' + esc(t.name || '旅行計画') + '</h1><div class="meta">' +
    (t.destination ? '目的地：' + esc(t.destination) + ' ／ ' : '') + (t.start ? '期間：' + fmtDate(t.start) + ' 〜 ' + fmtDate(t.end) : '') +
    (t.memo ? '<br>' + esc(t.memo) : '') + '</div>';
  h += '<h2>費用</h2><table class="sum"><tr><td>合計</td><td><b>' + yen(total) + '</b></td></tr>' +
    (t.budget ? '<tr><td>予算</td><td>' + yen(t.budget) + '（残り ' + yen(t.budget - total) + '）</td></tr>' : '') +
    Object.keys(byCat).sort().map(c => byCat[c] ? '<tr><td>' + esc(c) + '</td><td>' + yen(byCat[c]) + '</td></tr>' : '').join('') + '</table>';
  if (accoms.length) {
    h += '<h2>宿泊</h2>' + accoms.map(a => '<div style="font-size:13.5px;margin-bottom:6px"><b>' + esc(a.name) + '</b> ' + esc(a.address || '') + '<br>チェックイン ' + fmtDate(a.checkInDate) + ' ' + esc(a.checkInTime || '') + (a.lastCheckInTime ? '（最終 ' + esc(a.lastCheckInTime) + '）' : '') + ' ／ チェックアウト ' + fmtDate(a.checkOutDate) + ' ' + esc(a.checkOutTime || '') + (a.room ? ' ／ 部屋 ' + esc(a.room) : '') + (a.memo ? '<br>' + esc(a.memo) : '') + '</div>').join('');
  }
  days.forEach(d => {
    const items = computeDay(tripId, d);
    const exps = tripExpenses(tripId).filter(e => e.date === d);
    h += '<h2>' + fmtDate(d) + '</h2>';
    if (!items.length && !exps.length) { h += '<div class="meta">予定なし</div>'; return; }
    h += '<table>' + items.map(it => it.kind === 'move'
      ? '<tr class="move"><td class="time">' + fmtMin(it._start) + '〜' + fmtMin(it._end) + '</td><td>🚃 ' + esc(it.transport || '電車') + 'で移動' + (it.title ? '（' + esc(it.title) + '）' : '') + '</td><td>' + (it.travelMin || 0) + '分</td><td>' + (it.cost ? yen(it.cost) : '') + '</td></tr>'
      : '<tr><td class="time">' + fmtMin(it._start) + '〜' + fmtMin(it._end) + '</td><td><b>' + esc(it.title || '予定') + '</b>' + (it.memo ? '<br><span class="meta">' + esc(it.memo) + '</span>' : '') + '</td><td>滞在' + (it.stayMin || 0) + '分</td><td>' + (it.cost ? yen(it.cost) : '') + '</td></tr>').join('') + '</table>';
    if (exps.length) h += '<div style="font-size:13.5px;margin-top:4px">' + exps.map(e => esc(e.title) + '（' + esc(e.category) + '）' + yen(e.amount)).join(' ／ ') + '</div>';
  });
  if (packs.length) h += '<h2>持ち物</h2><div style="font-size:13.5px">' + packs.map(p => (p.checked ? '☑ ' : '☐ ') + esc(p.name)).join('　') + '</div>';
  h += '</body></html>';
  const w = window.open('', '_blank');
  if (!w) { alert('ポップアップがブロックされました。ブラウザの設定で許可してください'); return; }
  w.document.write(h); w.document.close(); w.focus();
}

/* ---------- Google Maps Platform 連携（APIキー設定時のみ有効） ---------- */
const GMAPS_KEY_LS = 'tabilog_gmaps_key';
let gmapsPromise = null;
let gmapsLoadedKey = null;
function gmapsKey() { try { return localStorage.getItem(GMAPS_KEY_LS) || ''; } catch (e) { return ''; } }
function hasGmapsKey() { return !!gmapsKey(); }
function storeGmapsKey(v) {
  try {
    if (v) localStorage.setItem(GMAPS_KEY_LS, v); else localStorage.removeItem(GMAPS_KEY_LS);
  } catch (e) { /* ignore */ }
  gmapsPromise = null; gmapsLoadedKey = null;
}
function saveGmapsKey() {
  storeGmapsKey(val('g-key'));
  renderSettings();
}
function clearGmapsKey() {
  if (!confirm('Google Maps APIキーを削除しますか？（連携機能が無効になります）')) return;
  storeGmapsKey('');
  renderSettings();
}
function testGmapsKey() {
  storeGmapsKey(val('g-key'));
  const box = document.getElementById('g-test-result');
  if (!gmapsKey()) { if (box) box.textContent = 'キーが入力されていません。'; return; }
  if (box) box.textContent = '接続中…';
  loadGmaps().then(() => {
    const b = document.getElementById('g-test-result');
    if (b) b.textContent = '接続OK：Google Maps API を読み込めました。';
    renderSettings();
    const b2 = document.getElementById('g-test-result');
    if (b2) b2.textContent = '接続OK：Google Maps API を読み込めました。';
  }).catch(() => {
    gmapsPromise = null; gmapsLoadedKey = null;
    const b = document.getElementById('g-test-result');
    if (b) b.textContent = '接続できませんでした。キーが正しいか、Maps JavaScript API が有効か確認してください。';
  });
}
/* Maps JS API を一度だけ読み込む。キーなし・失敗時は reject し、各機能は静かに無効化される */
function loadGmaps() {
  const key = gmapsKey();
  if (!key) return Promise.reject(new Error('no key'));
  if (window.google && window.google.maps && window.google.maps.places) return Promise.resolve(window.google.maps);
  if (gmapsPromise && gmapsLoadedKey === key) return gmapsPromise;
  gmapsLoadedKey = key;
  gmapsPromise = new Promise((resolve, reject) => {
    let done = false;
    const cbName = '__tabilogGmapsCb';
    window[cbName] = () => { if (!done) { done = true; resolve(window.google.maps); } };
    window.gm_authFailure = () => { if (!done) { done = true; reject(new Error('auth failure')); } };
    const s = document.createElement('script');
    s.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(key) + '&libraries=places&language=ja&callback=' + cbName;
    s.async = true;
    s.onerror = () => { if (!done) { done = true; reject(new Error('load error')); } };
    setTimeout(() => { if (!done) { done = true; reject(new Error('timeout')); } }, 15000);
    document.head.appendChild(s);
  });
  return gmapsPromise;
}

/* ----- 見つける：Places テキスト検索 ----- */
function discoverPlacesSearch() {
  const q = val('d-q'); if (!q) { alert('キーワードを入力してください'); return; }
  const box = document.getElementById('d-results');
  if (box) box.innerHTML = '<div class="empty">検索中…</div>';
  loadGmaps().then(() => {
    const svc = new google.maps.places.PlacesService(document.createElement('div'));
    svc.textSearch({ query: q }, (results, status) => {
      if (status !== google.maps.places.PlacesServiceStatus.OK || !results || !results.length) {
        discoverResults = [];
        if (box) box.innerHTML = '<div class="empty">見つかりませんでした。</div>';
        return;
      }
      discoverResults = results;
      box.innerHTML = results.map((r, i) => placeCardHtml(r, i)).join('');
    });
  }).catch(() => {
    discoverResults = [];
    if (box) box.innerHTML = '<div class="empty">検索できませんでした。設定タブでAPIキーを確認してください。</div>';
  });
}
function placeCardHtml(r, i) {
  const rating = r.rating ? '★' + r.rating + (r.user_ratings_total ? '（' + r.user_ratings_total + '件のクチコミ）' : '') : '評価情報なし';
  return '<div class="card"><div class="trip-name" style="font-size:15px">' + esc(r.name || '') + '</div>' +
    '<div class="trip-meta">' + esc(r.formatted_address || '') + '<br>' + esc(rating) + '</div>' +
    '<button class="btn sub small" style="margin-top:8px" onclick="openAddPlaceModal(' + i + ')">旅行に追加</button></div>';
}
function openAddPlaceModal(i) {
  const r = discoverResults[i]; if (!r) return;
  if (!DB.trips.length) { alert('先に旅行を作成してください'); return; }
  const tripOpts = DB.trips.map(t => '<option value="' + t.id + '">' + esc(t.name || '無題の旅行') + '</option>').join('');
  openModal('<h3>旅行に追加</h3>' +
    '<div class="trip-name" style="font-size:15px">' + esc(r.name || '') + '</div>' +
    '<div class="trip-meta">' + esc(r.formatted_address || '') + '</div>' +
    '<label class="f">旅行</label><select id="ap-trip" onchange="refreshAddPlaceDays()">' + tripOpts + '</select>' +
    '<label class="f">日付</label><select id="ap-day"></select>' +
    '<div class="actions"><button class="btn gray" onclick="closeModal()">キャンセル</button><button class="btn" onclick="addPlaceToTrip(' + i + ')">追加</button></div>');
  refreshAddPlaceDays();
}
function refreshAddPlaceDays() {
  const t = getTrip(val('ap-trip'));
  const sel = document.getElementById('ap-day'); if (!sel) return;
  const days = tripDays(t);
  sel.innerHTML = days.length ? days.map(d => '<option value="' + d + '">' + fmtDate(d) + '</option>').join('') : '<option value="">（日程未設定の旅行です）</option>';
}
function addPlaceToTrip(i) {
  const r = discoverResults[i]; if (!r) return;
  const tripId = val('ap-trip'), day = val('ap-day');
  if (!guardEdit(getTrip(tripId))) return;
  if (!tripId || !day) { alert('旅行と日付を選んでください（日程が設定された旅行が対象です）'); return; }
  DB.items.push({ id: uid(), tripId, date: day, kind: 'stay', title: r.name || '', memo: r.formatted_address || '', startMin: null, stayMin: 60, cost: 0, category: '施設・観光費' });
  const t = getTrip(tripId); if (t) t.updatedAt = Date.now();
  save(); closeModal();
  alert('「' + (r.name || '') + '」を ' + fmtDate(day) + ' の予定に追加しました');
}

/* ----- 旅行詳細：所要時間の自動取得（Directions） ----- */
function travelModeFor(transport) {
  switch (transport) {
    case '車': return 'DRIVING';
    case '徒歩': return 'WALKING';
    case '自転車': return 'BICYCLING';
    case '電車': case 'バス': return 'TRANSIT';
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
/* 戻り値：{ok:bool, fare:{value,text}|null}。Directions の route に fare が含まれていれば費用にも反映する */
function fetchDurationForItem(item) {
  const mode = travelModeFor(item.transport || '電車');
  if (!mode) return Promise.resolve({ ok: false, fare: null });
  const dayList = computeDay(item.tripId, item.date);
  const ep = moveEndpoints(dayList, item.id);
  if (!ep) return Promise.resolve({ ok: false, fare: null });
  return loadGmaps().then(() => new Promise(resolve => {
    const svc = new google.maps.DirectionsService();
    svc.route({ origin: ep.origin, destination: ep.destination, travelMode: google.maps.TravelMode[mode] }, (res, status) => {
      if (status !== 'OK' || !res || !res.routes || !res.routes.length) { resolve({ ok: false, fare: null }); return; }
      const leg = res.routes[0].legs && res.routes[0].legs[0];
      if (!leg || !leg.duration) { resolve({ ok: false, fare: null }); return; }
      item.travelMin = Math.max(1, Math.round(leg.duration.value / 60));
      item.durAuto = true;
      if (leg.distance) item.distanceKm = Math.round(leg.distance.value / 100) / 10;
      let fare = null;
      const rf = res.routes[0].fare;
      if (rf && rf.value) {
        fare = { value: Math.round(rf.value), text: rf.text || '' };
        item.cost = fare.value;
        item.category = '交通費';
      }
      resolve({ ok: true, fare });
    });
  })).catch(() => ({ ok: false, fare: null }));
}
async function fetchMoveDuration(id) {
  const item = DB.items.find(i => i.id === id); if (!item) return;
  if (!guardEdit(getTrip(item.tripId))) return;
  if (!travelModeFor(item.transport || '電車')) { alert('この移動手段は所要時間の自動取得に対応していません'); return; }
  if (!moveEndpoints(computeDay(item.tripId, item.date), id)) { alert('前後の予定（場所）がそろっていないため取得できません'); return; }
  const r = await fetchDurationForItem(item);
  if (r.ok) {
    save(); renderTripDetail();
    if (r.fare) alert('所要時間を取得しました（運賃：' + yen(r.fare.value) + ' を交通費に設定しました）');
  }
  else alert('所要時間を取得できませんでした');
}
async function fetchAllMoveDurations() {
  if (!guardEdit(getTrip(state.tripId))) return;
  /* durAuto===false（手動設定）の移動は絶対に上書きしない */
  const targets = dayItems(state.tripId, state.day).filter(i => i.kind === 'move' && i.durAuto !== false);
  let done = 0, skipped = 0, fares = 0;
  for (const item of targets) {
    const r = await fetchDurationForItem(item);
    if (r.ok) { done++; if (r.fare) fares++; } else skipped++;
  }
  save(); renderTripDetail();
  alert('移動時間の取得が完了しました（取得 ' + done + ' 件／スキップ ' + skipped + ' 件' + (fares ? '／運賃も取得 ' + fares + ' 件' : '') + '）');
}

/* ----- 旅行詳細：その日の地図表示 ----- */
function toggleDayMap() { state.showMap = !state.showMap; renderTripDetail(); }
async function initDayMap() {
  const el = document.getElementById('day-map');
  const msg = document.getElementById('day-map-msg');
  if (!el) return;
  const t = getTrip(state.tripId);
  const stays = dayItems(state.tripId, state.day).filter(i => i.kind === 'stay' && i.title);
  if (!stays.length) { if (msg) msg.textContent = 'この日の予定（場所）がまだありません。'; return; }
  try {
    await loadGmaps();
    if (!document.getElementById('day-map')) return; /* 画面遷移済みなら何もしない */
    const map = new google.maps.Map(el, { zoom: 13, center: { lat: 35.681, lng: 139.767 } });
    const geocoder = new google.maps.Geocoder();
    const bounds = new google.maps.LatLngBounds();
    let found = 0;
    await Promise.all(stays.map((s, idx) => new Promise(res => {
      geocoder.geocode({ address: s.title + (t && t.destination ? ' ' + t.destination : '') }, (results, status) => {
        if (status === 'OK' && results && results.length) {
          const loc = results[0].geometry.location;
          new google.maps.Marker({ map, position: loc, label: String(idx + 1), title: s.title });
          bounds.extend(loc); found++;
        }
        res();
      });
    })));
    if (found) {
      map.fitBounds(bounds);
      if (found === 1) map.setZoom(15);
    } else if (msg) msg.textContent = '場所が見つかりませんでした。';
  } catch (e) {
    if (msg) msg.textContent = '地図を読み込めませんでした（APIキーを確認してください）。';
  }
}

/* ---------- アカウント・サーバー同期・共有（v2.0） ---------- */
const TOKEN_LS = 'tabilog_token';
const USER_LS = 'tabilog_user';
const SERVER_URL_LS = 'tabilog_server_url';
const DEFAULT_SERVER_URL = 'https://nserver.taila9210d.ts.net/tabilog';
let authToken = '';
let account = null;
try {
  authToken = localStorage.getItem(TOKEN_LS) || '';
  account = JSON.parse(localStorage.getItem(USER_LS) || 'null');
} catch (e) { authToken = ''; account = null; }
let syncStatus = '';
let syncingNow = false;
let membersCache = {};
const pushTimers = {};
const lastPushed = {};

function serverBase() {
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    /* パス公開（/tabilog/ 等）でも同一オリジンの正しいAPIへ届くよう、現在のディレクトリを基準にする */
    return location.pathname.replace(/\/[^/]*$/, '');
  }
  let u = '';
  try { u = localStorage.getItem(SERVER_URL_LS) || ''; } catch (e) { /* ignore */ }
  return (u || DEFAULT_SERVER_URL).replace(/\/+$/, '');
}
function apiFetch(path, opts) {
  opts = opts || {};
  const headers = Object.assign({}, opts.headers || {});
  if (opts.body) headers['Content-Type'] = 'application/json';
  if (authToken) headers['Authorization'] = 'Bearer ' + authToken;
  return fetch(serverBase() + path, Object.assign({}, opts, { headers }));
}
function setAuth(token, user) {
  authToken = token; account = user;
  try { localStorage.setItem(TOKEN_LS, token); localStorage.setItem(USER_LS, JSON.stringify(user)); } catch (e) { /* ignore */ }
}
function clearAuth() {
  authToken = ''; account = null; membersCache = {};
  try { localStorage.removeItem(TOKEN_LS); localStorage.removeItem(USER_LS); } catch (e) { /* ignore */ }
}

/* ----- 役割 ----- */
function tripRoleOf(t) {
  if (!t) return 'owner';
  if (!t.serverId) return 'owner';
  return t.myRole || 'viewer';
}
function canEditTrip(t) {
  const r = tripRoleOf(t);
  return r === 'owner' || r === 'admin' || r === 'editor';
}
function guardEdit(trip) {
  if (trip && !canEditTrip(trip)) { alert('閲覧専用のため編集できません'); return false; }
  return true;
}
function roleLabel(r) {
  return { owner: 'オーナー', admin: '管理者', editor: '編集者', viewer: '閲覧者' }[r] || r;
}
function shareBadgeHtml(t) {
  if (!t || !t.serverId) return '';
  if (t.myRole && t.myRole !== 'owner') return ' <span class="share-badge">共有・' + roleLabel(t.myRole) + '</span>';
  if (t.myRole === 'owner' && (t.memberCount || 0) > 0) return ' <span class="share-badge">共有中</span>';
  return '';
}

/* ----- 同期 ----- */
function buildTripPayload(t) {
  return {
    name: t.name || '', destination: t.destination || '', start: t.start || '', end: t.end || '',
    budget: t.budget || 0, memo: t.memo || '',
    data: {
      items: DB.items.filter(i => i.tripId === t.id),
      expenses: DB.expenses.filter(e => e.tripId === t.id),
      packing: DB.packing.filter(p => p.tripId === t.id),
      accommodations: DB.accommodations.filter(a => a.tripId === t.id)
    }
  };
}
function applyServerTrip(st) {
  let t = DB.trips.find(x => x.serverId === st.id);
  const header = {
    name: st.name || '', destination: st.destination || '', start: st.start || '', end: st.end || '',
    budget: st.budget || 0, memo: st.memo || '',
    updatedAt: st.updatedAt || Date.now(), serverUpdatedAt: st.updatedAt || 0,
    myRole: st.myRole || 'viewer', memberCount: st.memberCount || 0
  };
  if (!t) {
    t = Object.assign({ id: uid(), createdAt: st.createdAt || Date.now(), serverId: st.id }, header);
    DB.trips.push(t);
  } else {
    Object.assign(t, header);
  }
  const data = st.data || {};
  DB.items = DB.items.filter(i => i.tripId !== t.id).concat((data.items || []).map(x => Object.assign({}, x, { tripId: t.id })));
  DB.expenses = DB.expenses.filter(e => e.tripId !== t.id).concat((data.expenses || []).map(x => Object.assign({}, x, { tripId: t.id })));
  DB.packing = DB.packing.filter(p => p.tripId !== t.id).concat((data.packing || []).map(x => Object.assign({}, x, { tripId: t.id })));
  DB.accommodations = DB.accommodations.filter(a => a.tripId !== t.id).concat((data.accommodations || []).map(x => Object.assign({}, x, { tripId: t.id })));
  lastPushed[t.serverId] = JSON.stringify(buildTripPayload(t));
  return t;
}
function removeTripLocal(localId) {
  DB.trips = DB.trips.filter(t => t.id !== localId);
  DB.items = DB.items.filter(i => i.tripId !== localId);
  DB.expenses = DB.expenses.filter(e => e.tripId !== localId);
  DB.packing = DB.packing.filter(p => p.tripId !== localId);
  DB.accommodations = DB.accommodations.filter(a => a.tripId !== localId);
  if (state.tripId === localId) state.tripId = null;
}
async function uploadTrip(t) {
  if (!authToken || !t || t.serverId) return null;
  try {
    const res = await apiFetch('/api/trips', { method: 'POST', body: JSON.stringify(buildTripPayload(t)) });
    if (!res.ok) return null;
    const st = await res.json();
    t.serverId = st.id; t.myRole = 'owner';
    t.serverUpdatedAt = st.updatedAt; t.memberCount = st.memberCount || 0;
    lastPushed[st.id] = JSON.stringify(buildTripPayload(t));
    try { localStorage.setItem(DB_KEY, JSON.stringify(DB)); } catch (e) { /* ignore */ }
    return st;
  } catch (e) { return null; }
}
async function syncFromServer() {
  if (!authToken || syncingNow) return;
  syncingNow = true;
  try {
    for (const t of DB.trips.slice()) {
      if (!t.serverId) await uploadTrip(t);
    }
    const res = await apiFetch('/api/trips');
    if (res.status === 401) { clearAuth(); syncStatus = 'ログインの有効期限が切れました。再ログインしてください'; return; }
    if (!res.ok) { syncStatus = '同期できませんでした'; return; }
    const body = await res.json();
    const serverTrips = body.trips || [];
    const serverIds = new Set(serverTrips.map(x => x.id));
    DB.trips.filter(t => t.serverId && !serverIds.has(t.serverId)).forEach(t => removeTripLocal(t.id));
    serverTrips.forEach(st => applyServerTrip(st));
    save();
    syncStatus = '同期済み（' + new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) + '）';
  } catch (e) {
    syncStatus = 'サーバーに接続できません（ローカルモードで動作中）';
  } finally {
    syncingNow = false;
  }
}
async function syncNow(manual) {
  await syncFromServer();
  if (state.tripId) renderTripDetail(); else render();
  if (manual) alert(syncStatus || '同期しました');
}
function schedulePushAll() {
  if (!authToken || syncingNow) return;
  DB.trips.forEach(t => { if (t.serverId && t.myRole !== 'viewer') schedulePush(t); });
}
function schedulePush(t) {
  clearTimeout(pushTimers[t.id]);
  pushTimers[t.id] = setTimeout(() => pushTrip(t), 2000);
}
async function pushTrip(t) {
  if (!authToken || !t.serverId || syncingNow) return;
  const payload = buildTripPayload(t);
  const key = JSON.stringify(payload);
  if (lastPushed[t.serverId] === key) return;
  try {
    const body = Object.assign({}, payload, { baseUpdatedAt: t.serverUpdatedAt || 0 });
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.serverId), { method: 'PUT', body: JSON.stringify(body) });
    if (res.status === 409) {
      const b = await res.json().catch(() => ({}));
      if (b.trip) {
        applyServerTrip(b.trip);
        try { localStorage.setItem(DB_KEY, JSON.stringify(DB)); } catch (e) { /* ignore */ }
        alert('サーバー側で更新されていたため、最新の内容を読み込みました');
        if (state.tripId === t.id) renderTripDetail(); else render();
      }
      return;
    }
    if (res.ok) {
      const st = await res.json();
      t.serverUpdatedAt = st.updatedAt; t.updatedAt = st.updatedAt; t.memberCount = st.memberCount;
      lastPushed[t.serverId] = key;
      try { localStorage.setItem(DB_KEY, JSON.stringify(DB)); } catch (e) { /* ignore */ }
    } else if (res.status === 401) {
      clearAuth();
    } else if (res.status === 403 || res.status === 404) {
      syncFromServer().then(() => { if (state.tripId) renderTripDetail(); else render(); });
    }
  } catch (e) { /* オフライン時は何もしない（ローカルに保持） */ }
}

/* ----- アカウントUI ----- */
function serverUrlFieldHtml() {
  if (location.protocol !== 'file:') return '';
  let cur = DEFAULT_SERVER_URL;
  try { cur = localStorage.getItem(SERVER_URL_LS) || DEFAULT_SERVER_URL; } catch (e) { /* ignore */ }
  return '<label class="f">サーバーURL（ファイルで開いている場合）</label><input type="text" id="ac-server" value="' + esc(cur) + '" onchange="saveServerUrl()">';
}
function saveServerUrl() {
  const v = val('ac-server');
  try { if (v) localStorage.setItem(SERVER_URL_LS, v.replace(/\/+$/, '')); } catch (e) { /* ignore */ }
}
function accountCardHtml() {
  if (account) {
    return '<div class="card"><div class="trip-name" style="font-size:15px">アカウント</div>' +
      '<div class="trip-meta">' + esc(account.nickname) + '（' + esc(account.email) + '）<br>同期状態：' + esc(syncStatus || '—') + '</div>' +
      serverUrlFieldHtml() +
      '<div class="seg-btns"><button class="btn sub" onclick="syncNow(true)">今すぐ同期</button><button class="btn gray" onclick="doLogout()">ログアウト</button></div></div>';
  }
  return '<div class="card"><div class="trip-name" style="font-size:15px">アカウント</div>' +
    '<div class="trip-meta">ログインすると旅行がサーバーに保存され、他の人と共有できます。未ログインでもローカルでそのまま使えます。</div>' +
    serverUrlFieldHtml() +
    '<h3 style="margin:14px 0 2px;font-size:15px">ログイン</h3>' +
    '<label class="f">メールアドレス</label><input type="text" id="ac-email" autocomplete="email">' +
    '<label class="f">パスワード</label><input type="password" id="ac-pass" autocomplete="current-password">' +
    '<button class="btn block" onclick="doLogin()">ログイン</button>' +
    (appConfig.googleEnabled ? '<a class="btn sub block" style="text-decoration:none" href="' + serverBase() + '/auth/google/start">Googleでログイン</a>' : '') +
    '<h3 style="margin:18px 0 2px;font-size:15px">新規登録</h3>' +
    '<label class="f">ニックネーム</label><input type="text" id="rg-name" autocomplete="nickname">' +
    '<label class="f">メールアドレス</label><input type="text" id="rg-email" autocomplete="email">' +
    '<label class="f">パスワード（8文字以上）</label><input type="password" id="rg-pass" autocomplete="new-password">' +
    '<label class="checkline"><input type="checkbox" id="rg-agree"><span><a href="javascript:void(0)" onclick="showTerms()">利用規約・プライバシーポリシー</a>に同意します</span></label>' +
    '<button class="btn block" onclick="doRegister()">登録する</button></div>';
}
function showTerms() {
  openModal('<h3>利用規約・プライバシーポリシー（簡易版）</h3>' +
    '<div style="font-size:13.5px;line-height:1.8">' +
    '<p><b>利用規約</b><br>・本サービスは旅行計画の作成・共有のためのツールです。<br>・アカウント情報（メールアドレス・パスワード）はご自身で管理してください。<br>・他者の権利を侵害する目的での利用を禁止します。<br>・共有した旅行の内容は、共有メンバーが閲覧できます。<br>・サービス内容は予告なく変更・終了する場合があります。</p>' +
    '<p><b>プライバシーポリシー</b><br>・登録情報（ニックネーム、メールアドレス）と旅行データは、サービス提供のためにサーバーに保存されます。<br>・パスワードはハッシュ化して保存し、平文では保持しません。<br>・旅行データを第三者へ提供することはありません（法令に基づく場合を除く）。<br>・共有機能を使うと、招待したメンバーがその旅行の内容を閲覧できます。</p></div>' +
    '<div class="actions"><button class="btn" onclick="closeModal()">閉じる</button></div>');
}
async function doLogin() {
  const email = val('ac-email');
  const passEl = document.getElementById('ac-pass');
  const pass = passEl ? passEl.value : '';
  if (!email || !pass) { alert('メールアドレスとパスワードを入力してください'); return; }
  try {
    const res = await apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password: pass }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { alert(body.error || 'ログインできませんでした'); return; }
    setAuth(body.token, body.user);
    await syncFromServer();
    renderSettings();
    alert('ログインしました' + (syncStatus ? '（' + syncStatus + '）' : ''));
  } catch (e) { alert('サーバーに接続できませんでした'); }
}
async function doRegister() {
  const nickname = val('rg-name'), email = val('rg-email');
  const passEl = document.getElementById('rg-pass');
  const pass = passEl ? passEl.value : '';
  const agreeEl = document.getElementById('rg-agree');
  if (!nickname || !email || !pass) { alert('ニックネーム・メールアドレス・パスワードを入力してください'); return; }
  if (!agreeEl || !agreeEl.checked) { alert('利用規約・プライバシーポリシーへの同意が必要です'); return; }
  try {
    const res = await apiFetch('/api/auth/register', { method: 'POST', body: JSON.stringify({ nickname, email, password: pass, agree: true }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { alert(body.error || '登録できませんでした'); return; }
    const lr = await apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password: pass }) });
    const lb = await lr.json().catch(() => ({}));
    if (lr.ok) {
      setAuth(lb.token, lb.user);
      await syncFromServer();
      renderSettings();
      alert('登録してログインしました' + (syncStatus ? '（' + syncStatus + '）' : ''));
    } else {
      alert('登録しました。ログイン画面からログインしてください');
      renderSettings();
    }
  } catch (e) { alert('サーバーに接続できませんでした'); }
}
function doLogout() {
  if (!confirm('ログアウトしますか？（この端末のローカルデータは残ります）')) return;
  clearAuth();
  syncStatus = '';
  renderSettings();
}

/* ----- 共有UI ----- */
function shareCardHtml(t) {
  if (!t.serverId) {
    return '<div class="card"><div class="trip-name" style="font-size:15px">👥 共有</div>' +
      '<div class="trip-meta">' + (authToken ? 'この旅行はまだサーバーに保存されていません。サーバーに保存すると共有できます。' : 'ログインすると旅行を共有できます。設定タブからログインしてください。') + '</div>' +
      (authToken ? '<button class="btn sub block" onclick="uploadAndShare(\'' + t.id + '\')">サーバーに保存して共有を有効にする</button>' : '') + '</div>';
  }
  return '<div class="card"><div class="trip-name" style="font-size:15px">👥 共有</div><div id="share-box">' + shareBoxInner(t) + '</div></div>';
}
function shareBoxInner(t) {
  const members = membersCache[t.serverId];
  if (!members) {
    loadMembers(t);
    return '<div class="trip-meta">メンバーを読み込み中…</div>';
  }
  const myRole = t.myRole || 'viewer';
  const manage = myRole === 'owner' || myRole === 'admin';
  let h = members.map(m => {
    const isOwnerRow = m.role === 'owner';
    const isMe = account && m.userId === account.id;
    let row = '<div class="pack-item"><div class="nm">' + esc(m.nickname) + (isMe ? '（あなた）' : '') + '<div class="memo">' + esc(m.email) + '</div></div><span class="share-badge">' + roleLabel(m.role) + '</span>';
    if (manage && !isOwnerRow) {
      row += '<select onchange="changeMemberRole(\'' + t.id + '\',\'' + m.userId + '\',this.value)">' +
        ['admin', 'editor', 'viewer'].map(r => '<option value="' + r + '"' + (m.role === r ? ' selected' : '') + '>' + roleLabel(r) + '</option>').join('') + '</select>' +
        '<button class="icon-btn" onclick="removeMember(\'' + t.id + '\',\'' + m.userId + '\')">✕</button>';
    }
    return row + '</div>';
  }).join('');
  if (manage) {
    h += '<label class="f">メールアドレスで招待</label><input type="text" id="inv-email" placeholder="相手のメールアドレス">' +
      '<label class="f">役割</label><select id="inv-role"><option value="viewer">閲覧者</option><option value="editor">編集者</option><option value="admin">管理者</option></select>' +
      '<button class="btn block" onclick="inviteMember(\'' + t.id + '\')">招待する</button>' +
      '<div class="progress-note">相手が TabiLog に登録済みのメールアドレスを指定してください。</div>';
  }
  if (myRole !== 'owner') {
    h += '<button class="btn danger block" onclick="leaveTrip(\'' + t.id + '\')">この旅行から退出する</button>';
  }
  return h;
}
async function loadMembers(t) {
  if (!t.serverId || !authToken) return;
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.serverId) + '/members');
    if (!res.ok) return;
    const body = await res.json();
    membersCache[t.serverId] = body.members || [];
    const box = document.getElementById('share-box');
    if (box && state.tripId === t.id) box.innerHTML = shareBoxInner(t);
  } catch (e) { /* ignore */ }
}
async function inviteMember(localId) {
  const t = getTrip(localId); if (!t || !t.serverId) return;
  const email = val('inv-email');
  const role = val('inv-role') || 'viewer';
  if (!email) { alert('メールアドレスを入力してください'); return; }
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.serverId) + '/members', { method: 'POST', body: JSON.stringify({ email, role }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { alert(body.error || '招待できませんでした'); return; }
    delete membersCache[t.serverId];
    t.memberCount = (t.memberCount || 0) + 1;
    renderTripDetail();
    alert('招待しました');
  } catch (e) { alert('サーバーに接続できませんでした'); }
}
async function changeMemberRole(localId, targetUserId, role) {
  const t = getTrip(localId); if (!t || !t.serverId) return;
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.serverId) + '/members/' + encodeURIComponent(targetUserId), { method: 'PUT', body: JSON.stringify({ role }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { alert(body.error || '役割を変更できませんでした'); renderTripDetail(); return; }
    delete membersCache[t.serverId];
    renderTripDetail();
  } catch (e) { alert('サーバーに接続できませんでした'); }
}
async function removeMember(localId, targetUserId) {
  const t = getTrip(localId); if (!t || !t.serverId) return;
  if (!confirm('このメンバーを共有から外しますか？')) return;
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.serverId) + '/members/' + encodeURIComponent(targetUserId), { method: 'DELETE' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { alert(body.error || '削除できませんでした'); return; }
    delete membersCache[t.serverId];
    if (t.memberCount) t.memberCount--;
    renderTripDetail();
  } catch (e) { alert('サーバーに接続できませんでした'); }
}
async function leaveTrip(localId) {
  const t = getTrip(localId); if (!t || !t.serverId || !account) return;
  if (!confirm('この旅行から退出しますか？')) return;
  try {
    const res = await apiFetch('/api/trips/' + encodeURIComponent(t.serverId) + '/members/' + encodeURIComponent(account.id), { method: 'DELETE' });
    if (!res.ok) { const b = await res.json().catch(() => ({})); alert(b.error || '退出できませんでした'); return; }
    delete membersCache[t.serverId];
    await syncFromServer();
    state.tripId = null;
    render();
  } catch (e) { alert('サーバーに接続できませんでした'); }
}
async function uploadAndShare(localId) {
  const t = getTrip(localId); if (!t) return;
  const st = await uploadTrip(t);
  if (st) renderTripDetail();
  else alert('サーバーに保存できませんでした。ログイン状態を確認してください');
}

/* ---------- 通知（v2.1） ---------- */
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
  return '<div class="card"><div class="trip-name" style="font-size:15px">通知</div>' +
    '<div class="trip-meta">アプリを開いている間、今日の予定・移動と宿泊のチェックインが近づいたら通知します。</div>' +
    '<label class="checkline"><input type="checkbox" id="n-on"' + (s.on ? ' checked' : '') + ' onchange="onNotifyToggle()"> 通知を受け取る</label>' +
    '<label class="f">何分前に通知するか</label><select id="n-lead" onchange="onNotifyLead()">' + leadOpts + '</select>' +
    '<div class="trip-meta" style="margin-top:10px">ブラウザの通知許可：' + permLabel + '</div>' +
    (supported && perm !== 'granted' ? '<button class="btn sub block" onclick="requestNotifyPermission()">通知を許可する</button>' : '') +
    '</div>';
}
function onNotifyToggle() { const el = document.getElementById('n-on'); const s = notifySettings(); s.on = !!(el && el.checked); storeNotifySettings(s); checkNotifications(); }
function onNotifyLead() { const s = notifySettings(); s.leadMin = parseInt(val('n-lead'), 10) || 30; storeNotifySettings(s); }
function requestNotifyPermission() {
  if (!('Notification' in window)) { alert('このブラウザは通知に対応していません'); return; }
  Notification.requestPermission().then(() => renderSettings()).catch(() => renderSettings());
}
function notifiedKeys() { try { return JSON.parse(localStorage.getItem(NOTIFIED_LS) || '[]'); } catch (e) { return []; } }
function storeNotifiedKeys(keys) {
  const today = todayStr();
  const kept = keys.filter(k => k.indexOf(':' + today + ':') >= 0 || k.endsWith(':' + today));
  try { localStorage.setItem(NOTIFIED_LS, JSON.stringify(kept.slice(-300))); } catch (e) { /* ignore */ }
}
function checkNotifications() {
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
  DB.trips.forEach(t => {
    if (!t.start || !t.end || today < t.start || today > t.end) return;
    computeDay(t.id, today).forEach(it => {
      if (it._start == null) return;
      if (it._start - s.leadMin <= nowMin && nowMin < it._start) {
        const label = it.kind === 'move' ? ((it.transport || '電車') + 'で移動') : (it.title || '予定');
        fire('i:' + t.id + ':' + today + ':' + it.id + ':' + it._start, 'まもなく：' + label + '（' + fmtMin(it._start) + '）');
      }
    });
  });
  DB.accommodations.forEach(a => {
    if (a.checkInDate !== today) return;
    const ci = timeToMin(a.checkInTime);
    if (ci != null && ci - s.leadMin <= nowMin && nowMin < ci) fire('a:' + a.id + ':' + today + ':ci', 'まもなくチェックイン：' + (a.name || '宿泊施設') + '（' + fmtMin(ci) + '）');
    const last = timeToMin(a.lastCheckInTime);
    if (last != null && last - s.leadMin <= nowMin && nowMin < last) fire('a:' + a.id + ':' + today + ':last', 'まもなく最終チェックイン：' + (a.name || '宿泊施設') + '（' + fmtMin(last) + '）');
  });
  storeNotifiedKeys(keys);
}
function nextBannerHtml(t) {
  if (state.day !== todayStr()) return '';
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const items = computeDay(t.id, state.day);
  const nx = items.find(i => i._end > nowMin);
  if (!nx) return '';
  const label = nx.kind === 'move' ? ('🚃 ' + (nx.transport || '電車') + 'で移動' + (nx.title ? '（' + esc(nx.title) + '）' : '')) : esc(nx.title || '予定');
  return '<div class="next-banner">次の予定：' + label + '<br><span class="nb-time">' + fmtMin(nx._start) + '〜' + fmtMin(nx._end) + '</span></div>';
}

/* ---------- 遅延時の再計算・調整提案（v2.1） ---------- */
let delayProposal = null;
function openDelayModal() {
  if (!guardEdit(getTrip(state.tripId))) return;
  delayProposal = null;
  openModal('<h3>⏰ 遅延を反映（' + fmtDate(state.day) + '）</h3>' +
    '<div class="progress-note">現在時刻以降の予定を、遅れ分だけ後ろ倒しする提案を作成します。開始時刻が固定された予定は動かしません。予定を自動で確定変更はせず、内容を確認してから適用します。</div>' +
    '<label class="f">遅れ（分）</label><input type="number" id="dl-min" min="1" value="15">' +
    '<div id="dl-result"></div>' +
    '<div class="actions"><button class="btn gray" onclick="closeModal()">キャンセル</button><button class="btn" onclick="calcDelayProposal()">提案を計算</button></div>');
}
/* チェーンを再シミュレーションする。固定（startMin）は動かさず、未開始の先頭だけ遅れ分を加える */
function simulateShift(items, nowMin, delayMin, shortenMap) {
  let cursor = null, shifted = false;
  const warnings = [];
  const out = items.map(it => {
    if (it.startMin != null && cursor != null && cursor > it.startMin) {
      const wl = it.kind === 'move' ? ((it.transport || '電車') + 'で移動') : (it.title || '予定');
      warnings.push('⚠ ' + wl + ' の開始（' + fmtMin(it.startMin) + '）に間に合わない可能性があります');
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
  const delayMin = num('dl-min');
  if (!delayMin || delayMin <= 0) { if (box) box.innerHTML = '<div class="progress-note">遅れ（分）を1以上で入力してください。</div>'; delayProposal = null; return; }
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const items = computeDay(state.tripId, state.day);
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
  const shortenEl = document.getElementById('dl-shorten');
  const useShorten = !!(shortenEl && shortenEl.checked);
  const sim = useShorten ? p.withShorten : p.base;
  const orig = computeDay(state.tripId, state.day);
  let h = '<h3 style="font-size:15px;margin:14px 0 4px">提案（' + p.delayMin + '分の遅れを反映）</h3>';
  const rows = [];
  sim.items.forEach((it, idx) => {
    if (!orig[idx]) return;
    const label = it.kind === 'move' ? ('🚃 ' + (it.transport || '電車') + 'で移動') : (it.title || '予定');
    if (it._nstart !== orig[idx]._start) rows.push('・' + esc(label) + '：' + fmtMin(orig[idx]._start) + ' → ' + fmtMin(it._nstart));
  });
  if (useShorten) p.shortenings.forEach(s => rows.push('・' + esc(s.title) + ' の滞在：' + s.from + '分 → ' + s.to + '分'));
  if (rows.length) h += '<div style="font-size:14px;line-height:1.8">' + rows.join('<br>') + '</div>';
  else h += '<div class="progress-note">時刻の変更はありません（この先は固定された予定のみです）。</div>';
  sim.warnings.forEach(w => { h += '<div class="warn-note">' + esc(w) + '</div>'; });
  if (p.shortenings.length) {
    h += '<label class="checkline"><input type="checkbox" id="dl-shorten" onchange="renderDelayProposal()"' + (useShorten ? ' checked' : '') + '> 滞在時間の短縮案も適用する（はみ出し分を回収します）</label>';
  }
  if (rows.length) h += '<button class="btn block" onclick="applyDelayProposal()">この内容で適用</button>';
  box.innerHTML = h;
}
function applyDelayProposal() {
  if (!delayProposal) return;
  if (!guardEdit(getTrip(state.tripId))) return;
  const shortenEl = document.getElementById('dl-shorten');
  const useShorten = !!(shortenEl && shortenEl.checked);
  if (delayProposal.anchorItemId && delayProposal.anchorStart != null) {
    const it = DB.items.find(i => i.id === delayProposal.anchorItemId);
    if (it) it.startMin = delayProposal.anchorStart;
  }
  if (useShorten) {
    delayProposal.shortenings.forEach(s => {
      const it = DB.items.find(i => i.id === s.id);
      if (it) it.stayMin = s.to;
    });
  }
  const t = getTrip(state.tripId); if (t) t.updatedAt = Date.now();
  delayProposal = null;
  save(); closeModal(); renderTripDetail();
  alert('遅延を反映しました');
}

/* ---------- Aviationstack（航空便情報・v2.1） ---------- */
const AVIATION_KEY_LS = 'tabilog_aviation_key';
let editingFlightInfo = '';
function aviationKey() { try { return localStorage.getItem(AVIATION_KEY_LS) || ''; } catch (e) { return ''; } }
function hasAviationKey() { return !!aviationKey(); }
function saveAviationKey() { try { localStorage.setItem(AVIATION_KEY_LS, val('av-key')); } catch (e) { /* ignore */ } renderSettings(); }
function clearAviationKey() { if (!confirm('Aviationstack APIキーを削除しますか？')) return; try { localStorage.removeItem(AVIATION_KEY_LS); } catch (e) { /* ignore */ } renderSettings(); }
function toggleFlightFields() {
  const sel = document.getElementById('f-transport');
  const wrap = document.getElementById('f-flight-wrap');
  if (!sel || !wrap) return;
  wrap.style.display = sel.value === '飛行機' ? '' : 'none';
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
  if (!no) { alert('便名を入力してください'); return; }
  const key = aviationKey();
  if (!key) { alert('設定タブで Aviationstack APIキーを設定してください'); return; }
  if (box) box.textContent = '取得中…';
  try {
    const res = await fetch('https://api.aviationstack.com/v1/flights?access_key=' + encodeURIComponent(key) + '&flight_iata=' + encodeURIComponent(no.replace(/\s+/g, '').toUpperCase()));
    const data = await res.json();
    if (data && data.error) throw new Error('api error');
    const f = data && data.data && data.data[0];
    if (!f) { if (box) box.textContent = '該当する運航情報が見つかりませんでした'; return; }
    editingFlightInfo = fmtFlightInfo(f);
    if (box) box.textContent = editingFlightInfo;
  } catch (e) {
    if (box) box.textContent = '運航情報を取得できませんでした（キーが正しいか確認してください。通信制限・CORSの可能性もあります）';
  }
}

/* ---------- 見つける：おすすめチップ（v2.1） ---------- */
function discoverTargetTrip() {
  const today = todayStr();
  const upcoming = DB.trips.filter(t => t.end && t.end >= today && t.destination).sort((a, b) => (a.start < b.start ? -1 : 1));
  if (upcoming.length) return upcoming[0];
  const withDest = DB.trips.filter(t => t.destination);
  return withDest.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
}
function discoverChip(el) {
  const q = el.getAttribute('data-q') || '';
  const input = document.getElementById('d-q');
  if (input) input.value = q;
  discoverPlacesSearch();
}

/* ---------- Google ログイン（フロント・v2.1） ---------- */
let appConfig = { googleEnabled: false };
function loadAppConfig() {
  apiFetch('/api/config').then(r => (r.ok ? r.json() : null)).then(c => {
    if (c) appConfig = c;
    if (state.tab === 'settings' && !state.tripId) renderSettings();
  }).catch(() => { /* ignore */ });
}
function handleGoogleTokenFromHash() {
  const m = /#token=([^&]+)/.exec(location.hash || '');
  if (!m) return false;
  const tok = decodeURIComponent(m[1]);
  try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
  setAuth(tok, null);
  apiFetch('/api/auth/me').then(r => (r.ok ? r.json() : Promise.reject(new Error('me')))).then(async body => {
    setAuth(tok, body.user);
    await syncFromServer().catch(() => { /* ignore */ });
    render();
  }).catch(() => { clearAuth(); render(); });
  return true;
}

/* 起動時：Google ログインの #token= を処理し、ログイン済みなら静かに同期（失敗してもローカルモードで通常動作） */
loadAppConfig();
if (!handleGoogleTokenFromHash() && authToken) {
  syncFromServer().then(() => { render(); }).catch(() => {});
}
checkNotifications();
setInterval(checkNotifications, 60000);
