// 番号配置アプリ(Web版) GPSの登録と現在地の追従
import * as C from "./core.js";
import { drawAnnotation, FONT } from "./render.js";
import { S, $, pageCount, ctx } from "./state.js";
import { requestDraw, select, nextNumberFromUI, pushUndo, anns, setNext, curAnn, setDirty } from "./app.js";
import { status, alertBox, modal } from "./dialog.js";
import { refreshTable, syncTableSel } from "./table.js";
import { startShoot, shoot } from "./photos.js";

// ------------------------------------------------------------------ GPS ---
// 図面の2点に緯度経度を対応づけ(登録)、現在地に「次の番号」を出す。登録は図面のページごとで、編集ファイルに保存する。
// 数式(緯度経度 ⇄ 図面の座標、向き)は core.js にある。ここは画面と、端末の位置・コンパスの扱い。
const GPS_PREF_KEY = "npa-gps-on";
const GPS_SAMPLE_MS = 10000; // 登録のとき、位置を集める時間
const GPS_WALK_SPEED = 0.8; // m/s。これ以上で動いているときは、進む向き(GPSの方位)を使う
const GPS_POS_SMOOTH = 0.6; // 現在地のなめらかさ(1に近いほど、すぐ追いつく)
const compass = { listening: false, asking: false, heading: null, t: 0 };
export function loadGpsPref() {
  try { return localStorage.getItem(GPS_PREF_KEY) === "1"; } catch (e) { return false; }
}
/** メニュー「GPS機能を使用する」。OFF にすると、GPSボタンごと消える(2点の登録は残り、保存もされる) */
export function setGpsEnabled(v, quiet = false) {
  S.gpsOn = !!v;
  try { localStorage.setItem(GPS_PREF_KEY, v ? "1" : "0"); } catch (e) { /* 保存できなくても動く */ }
  if (!v) { cancelRegistration(true); stopFollow(); }
  $("#btnGps").hidden = !v;
  renderGpsBar();
  requestDraw();
  if (!quiet) status(v ? "GPS機能を使用する: ON(「カメラ起動」の横に「GPS」ボタンが出ました)" : "GPS機能を使用する: OFF(GPSボタンを隠しました。2点の登録は残ります)");
}
const curGpsKey = () => { const e = S.order[S.curPage]; return e ? C.gpsKey(e.s, e.p) : null; };
/** いまのページの変換(2点の登録から作る)。未登録なら null */
export function curGpsMap() {
  const pair = S.gps.get(curGpsKey());
  return pair ? C.makeGeoMap(pair.p1, pair.p2) : null;
}
function geoSupportError() {
  if (!window.isSecureContext) return "位置情報は、https で開いたページでしか使えません。公開ページ(Web版のリンク)から開いてください。";
  if (!navigator.geolocation) return "この端末(ブラウザ)では位置情報を使えません。";
  return null;
}
function geoErrorText(err) {
  if (err && err.code === 1) return "位置情報の使用が許可されていません。端末(ブラウザ)の設定で、このページに位置情報を許可してください。";
  if (err && err.code === 3) return "位置の取得に時間がかかりすぎました。空が開けた場所で、もう一度試してください。";
  return "位置を取得できませんでした。空が開けた場所で、もう一度試してください。";
}
const accText = (a) => (Number.isFinite(a) ? `約${Math.round(a)}m` : "不明");

// ---- コンパス(端末の向き) ----
/** iPad・iPhone は、ボタンを押した操作の中で許可を求める必要がある。Android などは、そのまま聞き始める */
function requestCompass() {
  if (compass.listening || compass.asking) return;
  const DOE = window.DeviceOrientationEvent;
  if (!DOE) return;
  compass.asking = true;
  let ask;
  try { ask = typeof DOE.requestPermission === "function" ? DOE.requestPermission().then((r) => r === "granted") : Promise.resolve(true); } catch (e) { ask = Promise.resolve(false); }
  ask.catch(() => false).then((ok) => { compass.asking = false; if (ok) attachCompass(); });
}
function attachCompass() {
  if (compass.listening) return;
  compass.listening = true;
  const onOri = (e) => {
    let h = null;
    if (Number.isFinite(e.webkitCompassHeading)) h = e.webkitCompassHeading; // iOS(磁北から時計回り)
    else if (e.absolute && e.alpha != null) h = C.compassFromOrientation(e.alpha, e.beta, e.gamma); // Android など
    if (h == null || !Number.isFinite(h)) return;
    compass.heading = (((h + C.COMPASS_DECLINATION) % 360) + 360) % 360; // 磁北 → 真北
    compass.t = performance.now();
    if (S.follow && !S.follow.paused) { pickHeading(); requestDraw(); }
  };
  window.addEventListener("deviceorientationabsolute", onOri, true);
  window.addEventListener("deviceorientation", onOri, true);
}

// ---- 現在地の追従 ----
function startFollow() {
  if (S.follow) return true;
  const err = geoSupportError();
  if (err) { alertBox(err); return false; }
  const f = { watchId: null, fix: null, lat: null, lon: null, heading: null, src: "", paused: false, err: "" };
  f.watchId = navigator.geolocation.watchPosition((p) => onFix(f, p), (e) => onFixErr(f, e), { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  S.follow = f;
  renderGpsBar(); requestDraw();
  return true;
}
export function stopFollow() {
  const f = S.follow;
  if (!f) return;
  try { navigator.geolocation.clearWatch(f.watchId); } catch (e) { /* なし */ }
  S.follow = null;
  renderGpsBar(); requestDraw();
}
function resumeFollow() {
  if (!S.follow) return;
  S.follow.paused = false;
  if (S.sel !== null) select(null); // 調整した番号の選択を外す(次の「カメラ起動」で、現在地の番号を置くため)
  pickHeading(); renderGpsBar(); requestDraw();
}
function onFix(f, p) {
  if (S.follow !== f) return;
  const c = p.coords;
  const fix = { lat: c.latitude, lon: c.longitude, acc: Number.isFinite(c.accuracy) ? c.accuracy : null, speed: c.speed, heading: c.heading, t: performance.now() };
  f.err = "";
  const d = f.lat == null ? null : C.geoToLocal(fix.lat, fix.lon, f.lat, f.lon);
  if (!d || Math.hypot(d.e, d.n) > Math.max(15, 3 * (fix.acc || 10))) { f.lat = fix.lat; f.lon = fix.lon; } // 初めて・大きく動いたときは、そのまま
  else { f.lat += (fix.lat - f.lat) * GPS_POS_SMOOTH; f.lon += (fix.lon - f.lon) * GPS_POS_SMOOTH; }
  f.fix = fix;
  pickHeading();
  updateGpsInfo();
  requestDraw();
}
function onFixErr(f, e) {
  if (S.follow !== f) return;
  if (e && e.code === 1) { stopFollow(); alertBox(geoErrorText(e)); return; }
  f.err = geoErrorText(e);
  updateGpsInfo();
}
/** 向きを決める。歩いているときはGPSの進む向き、止まっているときはコンパス。なめらかに追わせる */
function pickHeading() {
  const f = S.follow;
  if (!f) return;
  const now = performance.now(), fix = f.fix;
  let target = null, src = "";
  if (fix && Number.isFinite(fix.heading) && Number.isFinite(fix.speed) && fix.speed >= GPS_WALK_SPEED && now - fix.t < 4000) { target = fix.heading; src = "進行方向"; }
  else if (compass.heading != null && now - compass.t < 3000) { target = compass.heading; src = "コンパス"; }
  if (target == null) { f.src = ""; return; }
  f.heading = f.heading == null ? target : C.lerpAngle(f.heading, target, src === "進行方向" ? 0.5 : 0.25);
  f.src = src;
}
/** 現在地に出す「次の番号」(追従中・登録済みのページのときだけ)。位置・向き・誤差の円の大きさも返す */
export function gpsGhost() {
  const f = S.follow;
  if (!f || f.paused || S.reg || !S.base || f.lat == null) return null;
  const map = curGpsMap();
  if (!map) return null;
  const pt = C.geoToImage(map, f.lat, f.lon);
  const angle = f.heading == null ? C.DEFAULT_ANGLE : C.headingToAngle(map, f.heading);
  const ann = C.makeAnn(S.common, pt.x, pt.y, String(nextNumberFromUI()), angle, true);
  const accPx = f.fix && f.fix.acc != null ? f.fix.acc * C.pxPerMeter(map) : 0;
  const outside = pt.x < 0 || pt.y < 0 || pt.x > S.base.W || pt.y > S.base.H;
  return { ann, pt, accPx, outside };
}
/** 動いている番号をタップしたとき: その場に置いて、追従を止める(位置・向きを手で直せる) */
export function gpsGrab(g) {
  pushUndo();
  anns().push(g.ann);
  S.sel = anns().length - 1;
  S.selArrow = 0;
  setNext(parseInt(g.ann.num, 10) + 1);
  S.follow.paused = true;
  refreshTable(); requestDraw(); syncTableSel(); renderGpsBar();
  status(`番号 ${g.ann.num} を現在地に置きました。位置・矢印の向きを直して、「カメラ起動」(または「追従に戻す」)を押してください`);
}
/** 追従中の「カメラ起動」。番号を選んでいなければ、現在地の番号をその位置・向きで置いて撮影する */
function gpsPlaceAndShoot(g) {
  pushUndo();
  anns().push(g.ann);
  setNext(parseInt(g.ann.num, 10) + 1);
  refreshTable();
  select(null);
  startShoot(g.ann);
  status(`番号 ${g.ann.num} を現在地(誤差 ${accText(S.follow && S.follow.fix && S.follow.fix.acc)})に置いて、撮影します`);
}
export function onShutter() {
  const f = S.follow;
  if (S.gpsOn && f && S.base) {
    if (f.paused) { // 調整していた番号を撮影して、追従に戻る
      if (shoot()) { select(null); resumeFollow(); }
      return;
    }
    if (curAnn() == null) { // 番号を選んでいない: 現在地の番号を置いて撮影
      const g = gpsGhost();
      if (g) { gpsPlaceAndShoot(g); return; }
      alertBox(curGpsMap() ? "現在地をまだ取得できていません。少し待ってから、もう一度押してください。" : "このページは、GPSの2点が未登録です。「GPS」ボタンで登録してください。");
      return;
    }
  }
  shoot(); // 選んでいる番号の写真
}

// ---- 案内バー ----
/** GPSの案内バーの置き場所: ふだんは右の表の上。表を隠しているときだけ、図面の上に重ねる */
export function placeGpsBar() {
  const bar = $("#gpsBar"), panel = $("#panel");
  if (S.showTable) { if (bar.parentElement !== panel) panel.prepend(bar); }
  else if (bar.parentElement !== $("#stage")) $("#stage").appendChild(bar);
  bar.classList.toggle("floating", !S.showTable);
}
export function renderGpsBar() {
  const bar = $("#gpsBar");
  const f = S.follow, r = S.reg;
  $("#btnGps").classList.toggle("on", !!(S.gpsOn && (f || r))); // GPSを使っている間は青(追従を止めている間も)
  placeGpsBar();
  if (!S.gpsOn || (!f && !r)) { bar.hidden = true; bar.innerHTML = ""; return; }
  const btn = (act, label, cls = "") => `<button class="btn ${cls}" data-act="${act}">${label}</button>`;
  let btns;
  if (r) {
    if (r.sampling) btns = btn("abort", "取得を中止");
    else btns = (r.cand ? btn("get", r.reuse ? "この点で決定" : "ここで取得", "primary") : "") + (r.step === 2 ? btn("again", "1点目からやり直す") : "") + btn("cancelReg", "やめる");
  } else if (f.paused) btns = btn("resume", "追従に戻す", "primary") + btn("stop", "GPS停止");
  else btns = btn("stop", "GPS停止");
  bar.innerHTML = `<span class="gpsinfo" id="gpsInfo"></span>${btns}`;
  bar.hidden = false;
  updateGpsInfo();
}
/** 案内バーの文だけを更新する(ボタンは作り直さない) */
export function updateGpsInfo() {
  const el = $("#gpsInfo");
  if (!el) return;
  const r = S.reg, f = S.follow;
  let html = "";
  if (r) {
    const n = r.step;
    if (r.sampling) html = `<b>${n}点目</b> 位置を取得中… ${Math.min(10, Math.floor(r.sampling.sec))}/10秒 ・ 誤差 ${accText(r.sampling.acc)}(動かずに待ってください)`;
    else if (r.reuse) html = !r.cand ? `<b>${n}点目(全2点)</b>: ページ${r.reuse.page + 1}の${n}点目と同じ場所を、図面でタップしてください` : `<b>${n}点目(全2点)</b>: 印の場所でよければ「この点で決定」(タップし直せば選び直せます)`;
    else if (!r.cand) html = `<b>${n}点目(全2点)</b>: 図面で、位置のわかる場所をタップしてください${n === 2 ? "(1点目から離れた場所ほどよい)" : ""}`;
    else html = `<b>${n}点目(全2点)</b>: 印の場所に立って「ここで取得」を押してください(タップし直せば選び直せます)`;
  } else if (f) {
    const map = curGpsMap();
    if (f.err) html = `<span class="warn">${f.err}</span>`;
    else if (!map) html = "このページは2点が未登録です。「GPS」ボタンで登録してください";
    else if (f.paused) html = "<b>追従を停止中</b>: 位置・向きを直して「カメラ起動」、または「追従に戻す」";
    else if (!f.fix) html = "現在地を取得中…";
    else {
      const g = gpsGhost();
      html = `<b>追従中</b> 次の番号 ${nextNumberFromUI()} ・ 誤差 ${accText(f.fix.acc)} ・ 向き: ${f.src || "未取得(歩くか、端末を持ち上げてください)"}`;
      if (g && g.outside) html += ' <span class="warn">図面の外にいるようです</span>';
    }
  }
  el.innerHTML = html;
}
export function onGpsBarClick(e) {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  const act = b.dataset.act;
  if (act === "get") regGet();
  else if (act === "abort") { if (S.reg && S.reg.cancelSample) S.reg.cancelSample(); }
  else if (act === "again") restartRegistration();
  else if (act === "cancelReg") cancelRegistration(false);
  else if (act === "resume") { resumeFollow(); status("現在地の追従に戻りました"); }
  else if (act === "stop") { stopFollow(); status("GPSを止めました"); }
}

// ---- 2点の登録 ----
function startRegistration(reuse = null) {
  S.reg = { page: S.curPage, step: 1, cand: null, pts: [], sampling: null, cancelSample: null, reuse };
  S.ghost = null;
  renderGpsBar(); requestDraw();
  status(reuse ? `GPSの2点登録(ページ${reuse.page + 1}の緯度経度を使います): 1点目の位置を、図面でタップしてください` : "GPSの2点登録: 1点目の位置を、図面でタップしてください");
}
function restartRegistration() {
  const r = S.reg;
  if (!r) return;
  if (r.cancelSample) r.cancelSample();
  r.step = 1; r.pts = []; r.cand = null; r.sampling = null;
  renderGpsBar(); requestDraw();
  status("1点目からやり直します。位置を、図面でタップしてください");
}
export function cancelRegistration(quiet = false, msg = "") {
  const r = S.reg;
  if (!r) return;
  if (r.cancelSample) r.cancelSample();
  S.reg = null;
  renderGpsBar(); requestDraw();
  if (msg) status(msg); else if (!quiet) status("GPSの2点登録をやめました");
}
/** 登録中の、図面のタップ(位置を選ぶ) */
export function regTap(ix, iy) {
  const r = S.reg;
  if (!r || r.sampling || !S.base) return;
  if (ix < 0 || iy < 0 || ix > S.base.W || iy > S.base.H) { status("図面の外です。図面の中をタップしてください"); return; }
  r.cand = { x: ix, y: iy };
  renderGpsBar(); requestDraw();
}
const SAMPLE_FAIL = "位置を取得できませんでした。空が開けた場所で、もう一度試してください。";
function summarizeSamples(list) {
  if (!list.length) return { ok: false, err: SAMPLE_FAIL };
  let sw = 0, la = 0, lo = 0;
  for (const s of list) { const w = 1 / Math.pow(Math.max(1, s.acc == null ? 30 : s.acc), 2); sw += w; la += s.lat * w; lo += s.lon * w; } // 誤差の小さい値ほど重く
  const accs = list.map((s) => s.acc).filter(Number.isFinite).sort((a, b) => a - b);
  return { ok: true, lat: la / sw, lon: lo / sw, acc: accs.length ? accs[Math.floor(accs.length / 2)] : null, n: list.length };
}
/** 約10秒の間、位置を集めて平均する。結果は { ok, lat, lon, acc } か { ok:false, cancelled | err }。例外は投げない */
function sampleGps(r) {
  return new Promise((resolve) => {
    const samples = [];
    const t0 = performance.now();
    let done = false, id = null, timer = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      if (id != null) { try { navigator.geolocation.clearWatch(id); } catch (e) { /* なし */ } }
      r.cancelSample = null;
      resolve(v);
    };
    r.cancelSample = () => finish({ ok: false, cancelled: true });
    id = navigator.geolocation.watchPosition((p) => {
      const acc = Number.isFinite(p.coords.accuracy) ? p.coords.accuracy : null;
      samples.push({ lat: p.coords.latitude, lon: p.coords.longitude, acc });
      if (r.sampling) r.sampling.acc = acc;
    }, (e) => { if (e && e.code === 1) finish({ ok: false, err: geoErrorText(e) }); }, // 許可されていないときだけ、すぐ終える(ほかは待てば取れることがある)
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
    timer = setInterval(() => {
      const el = performance.now() - t0;
      if (r.sampling) r.sampling.sec = el / 1000;
      updateGpsInfo();
      if ((el >= GPS_SAMPLE_MS && samples.length) || el >= GPS_SAMPLE_MS * 3) finish(summarizeSamples(samples));
    }, 250);
  });
}
async function regGet() {
  const r = S.reg;
  if (!r || !r.cand || r.sampling) return;
  if (r.reuse) { // 他のページの緯度経度を使う: 現地での取得はしない
    const q = r.reuse.pair[r.step === 1 ? "p1" : "p2"];
    const pt = { x: r.cand.x, y: r.cand.y, lat: q.lat, lon: q.lon };
    if (Number.isFinite(q.acc)) pt.acc = q.acc;
    r.pts.push(pt);
    if (r.step === 1) { r.step = 2; r.cand = null; renderGpsBar(); requestDraw(); status("1点目を決めました。2点目は、ページ" + (r.reuse.page + 1) + "の2点目と同じ場所をタップしてください"); return; }
    await finishRegistration(r);
    return;
  }
  const err = geoSupportError();
  if (err) { alertBox(err); return; }
  r.sampling = { sec: 0, acc: null };
  renderGpsBar();
  const res = await sampleGps(r);
  if (S.reg !== r) return;
  r.sampling = null;
  renderGpsBar();
  if (!res.ok) { if (!res.cancelled) await alertBox(res.err); return; }
  if (res.acc != null && res.acc > C.GPS_WARN_ACC) {
    const ans = await modal({
      title: "位置の誤差が大きいです",
      message: `いまの位置の誤差は ${accText(res.acc)} です(目安は ${C.GPS_WARN_ACC}m 以内)。屋根や高い建物の近くを避け、空が開けた場所で取り直すと、ずれが小さくなります。\n\nこのまま使いますか?`,
      buttons: [{ label: "取り直す", value: "retry", primary: true }, { label: "この値で登録する", value: "use" }],
    });
    if (S.reg !== r) return;
    if (ans !== "use") return;
  }
  const pt = { x: r.cand.x, y: r.cand.y, lat: res.lat, lon: res.lon };
  if (Number.isFinite(res.acc)) pt.acc = Math.round(res.acc * 10) / 10;
  r.pts.push(pt);
  if (r.step === 1) {
    r.step = 2; r.cand = null;
    renderGpsBar(); requestDraw();
    status("1点目を登録しました。2点目は、1点目からできるだけ離れた場所を選んでください");
    return;
  }
  await finishRegistration(r);
}
async function finishRegistration(r) {
  const [p1, p2] = r.pts;
  const map = C.makeGeoMap(p1, p2);
  if (!map) {
    await alertBox("2点が近すぎる(または同じ場所)ため、登録できません。もっと離れた2か所で、1点目からやり直してください。");
    if (S.reg === r) restartRegistration();
    return;
  }
  if (map.meters < C.GPS_MIN_METERS) {
    const ans = await modal({
      title: "2点が近いです",
      message: `2点の間は約 ${Math.round(map.meters)}m です。近いと、図面の向きのずれが大きくなります(目安は ${C.GPS_MIN_METERS}m 以上、できるだけ離れた場所)。\n\nこのまま登録しますか?`,
      buttons: [{ label: "1点目からやり直す", value: "redo", primary: true }, { label: "このまま登録する", value: "ok" }],
    });
    if (S.reg !== r) return;
    if (ans !== "ok") { restartRegistration(); return; }
  }
  const e = S.order[r.page];
  S.gps.set(C.gpsKey(e.s, e.p), { p1, p2, w: S.base.W, h: S.base.H });
  S.reg = null;
  setDirty(true);
  startFollow();
  renderGpsBar(); requestDraw();
  status(`2点を登録しました(2点の間 約${Math.round(map.meters)}m、図面の1mは約${(Math.round(C.pxPerMeter(map) * 10) / 10)}px)。次の番号が現在地として動きます`);
}
/** このページ以外で登録のあるページ。使いやすい順(同じ大きさ → 縦横比が同じ → それ以外) */
function gpsOtherPages() {
  if (!S.base) return [];
  const rank = { same: 0, ratio: 1, other: 2 };
  const out = [];
  S.order.forEach((e, i) => {
    if (i === S.curPage) return;
    const pair = S.gps.get(C.gpsKey(e.s, e.p));
    if (pair) out.push({ page: i, pair, kind: C.gpsReuseKind(pair, S.base.W, S.base.H) });
  });
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || a.page - b.page);
}
/** 「GPS」ボタン: 登録がなければ2点登録、あれば 追従の開始・停止 / 登録のし直し・消去 */
export async function onGpsButton() {
  requestCompass(); // iPad・iPhone では、ボタンを押した操作の中で許可を求める必要があるため、最初に呼ぶ
  if (!S.gpsOn) return;
  if (!S.base) { await alertBox("先に図面を開いてください。\n図面の上で2点を選んで登録してから、GPSを使います。"); return; }
  const err = geoSupportError();
  if (err) { await alertBox(err); return; }
  if (S.reg) { cancelRegistration(false); return; }
  const map = curGpsMap();
  if (S.follow && map) { stopFollow(); status("GPSを止めました"); return; }
  if (map) {
    const ans = await modal({
      title: "GPS", message: "このページには、2点の登録があります。",
      buttons: [{ label: "現在地の追従を始める", value: "follow", primary: true }, { label: "2点を登録し直す", value: "redo" }, { label: "登録を消す", value: "clear", danger: true }, { label: "キャンセル", value: null }],
    });
    if (ans === "follow") { if (startFollow()) status("現在地を追いかけます"); }
    else if (ans === "redo") startRegistration();
    else if (ans === "clear") { S.gps.delete(curGpsKey()); setDirty(true); renderGpsBar(); requestDraw(); status("このページのGPS登録を消しました"); }
    return;
  }
  // 他のページに登録があるときは、それを使えるか聞く(1F・2Fのように、同じ位置関係の図面向け)
  const srcs = gpsOtherPages();
  if (srcs.length) {
    const b = srcs[0], n = b.page + 1;
    const buttons = [];
    if (b.kind === "same") buttons.push({ label: `ページ${n}の登録をそのまま使う(同じ大きさ)`, value: "copy", primary: true });
    else if (b.kind === "ratio") buttons.push({ label: `ページ${n}の登録を拡大・縮小して使う(縦横比が同じ)`, value: "copy", primary: true });
    buttons.push({ label: `ページ${n}の緯度経度を使い、図面の2点をタップだけで登録`, value: "reuse", primary: !buttons.length });
    buttons.push({ label: "現地で2点を測って登録", value: "new" }, { label: "キャンセル", value: null });
    const same = b.kind !== "other";
    const pick = await modal({
      title: "他のページの登録を使いますか?",
      message: `このページにはGPSの登録がありません。ページ${n}には登録があります。\n\n` + (same
        ? "同じ建物の同じ範囲を描いた図面(1階と2階など)なら、そのまま使えます。範囲や縮尺が違う図面では、番号がずれた場所に出るので、下の「タップだけで登録」を選んでください。"
        : "このページは、ページ" + n + "と図面の大きさが違います。現地を回り直さなくても、ページ" + n + "と同じ2か所を、このページの図面でタップすれば登録できます。"),
      buttons,
    });
    if (pick === null || pick === undefined) return;
    if (pick === "copy") {
      const e = S.order[S.curPage];
      S.gps.set(C.gpsKey(e.s, e.p), C.scaleGpsPair(b.pair, S.base.W, S.base.H));
      setDirty(true);
      startFollow();
      renderGpsBar(); requestDraw();
      status(`ページ${n}の登録を使います。次の番号が現在地として動きます`);
      return;
    }
    if (pick === "reuse") { startRegistration(b); return; }
  }
  const ans = await modal({
    title: "GPSの2点登録",
    message: `このページ(${S.curPage + 1} / ${pageCount()})に、2点を登録します。\n\n1. 図面の上で、位置のわかる場所をタップします\n2. その場所に立って「ここで取得」を押します(約10秒、動かずに待ちます)\n3. もう1か所、同じようにします。できるだけ離れた場所を選ぶと、向きのずれが小さくなります\n\n登録すると、次の番号が現在地として図面の上を動きます。`,
    buttons: [{ label: "始める", value: true, primary: true }, { label: "キャンセル", value: false }],
  });
  if (ans) startRegistration();
}
/** 図面に重ねて描く: 登録中の印、現在地の番号(誤差の円つき) */
export function drawGpsOverlay(z, K) {
  const r = S.reg;
  if (r) {
    const mark = (p, label, color) => {
      const rad = 14 / z;
      ctx.save();
      ctx.lineWidth = 3 / z;
      ctx.strokeStyle = color;
      ctx.fillStyle = "rgba(255,255,255,.85)";
      ctx.beginPath(); ctx.arc(p.x, p.y, rad, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(p.x - rad * 1.7, p.y); ctx.lineTo(p.x + rad * 1.7, p.y);
      ctx.moveTo(p.x, p.y - rad * 1.7); ctx.lineTo(p.x, p.y + rad * 1.7);
      ctx.stroke();
      ctx.font = `bold ${18 / z}px ${FONT}`;
      ctx.textAlign = "left"; ctx.textBaseline = "bottom";
      ctx.fillStyle = color;
      ctx.fillText(label, p.x + rad * 1.2, p.y - rad * 1.2);
      ctx.restore();
    };
    r.pts.forEach((p, i) => mark(p, String(i + 1), "#1B8A3A")); // 登録済みの点は緑
    if (r.cand) mark(r.cand, String(r.step), "#D9480F"); // 選んでいる点は橙
  }
  const g = gpsGhost();
  if (g) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(g.pt.x, g.pt.y, Math.max(g.accPx, 4 / z), 0, Math.PI * 2);
    ctx.fillStyle = "rgba(47,127,216,.16)"; ctx.fill();
    ctx.lineWidth = 2 / z; ctx.strokeStyle = "rgba(47,127,216,.75)"; ctx.stroke();
    ctx.globalAlpha = 0.75;
    drawAnnotation(ctx, C.sizeScaled(g.ann, K));
    ctx.restore();
  }
}
