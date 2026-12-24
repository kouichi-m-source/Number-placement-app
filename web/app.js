// 番号配置アプリ(Web版) 画面と操作(起動、描画、図面上の操作、ボタン)
// Win版(zumen_annot.pyw)と同じ編集ファイル(.annot)を読み書きする。操作は、指・ペン・マウスのどれでもできるようにしてある。
import * as C from "./core.js";
import * as IO from "./io.js";
import { drawAnnotation, drawSelection } from "./render.js";
import { S, $, pageCount, firstName, APP, cv, ctx, TIP_KEY, LONG_PRESS_MS, DOUBLE_TAP_MS } from "./state.js";
import { alertBox, status, placeMenu, modal, showMenu, hideMenu, showMenuBelow, showPalette } from "./dialog.js";
import { goPage, annotK, openFiles, addFiles, CAN_OVERWRITE, saveAnnot, exportPng, exportAll, exportAllWithPhotos, newDrawing, openAnnotFiles, openPicked, readSources, renderExport, annotData, annotDataWithDrawings } from "./files.js";
import { scheduleAutosave, restoreBackup, checkBackup } from "./backup.js";
import { refreshTable, syncTableSel, allRows, toggleTableAnimated, loadPhotoCounts, photoCounts, setTableVisible } from "./table.js";
import { showPhotos, onPhotoTaken } from "./photos.js";
import { drawGpsOverlay, gpsGhost, gpsGrab, regTap, setGpsEnabled, onShutter, onGpsButton, onGpsBarClick, updateGpsInfo, loadGpsPref, curGpsMap } from "./gps.js";

let drawQueued = false;
export function requestDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; draw(); });
}

// --------------------------------------------------------- データ操作 ---
export const anns = () => (S.pages[S.curPage] ||= []);
export function curAnn() {
  if (S.sel == null) return null;
  const l = anns();
  return S.sel >= 0 && S.sel < l.length ? l[S.sel] : null;
}
const snapshot = () => C.clone({ pages: S.pages, common: S.common, nextNum: S.nextNum, order: S.order });
function restore(snap) {
  const s = C.clone(snap);
  const orderChanged = JSON.stringify(s.order) !== JSON.stringify(S.order);
  S.pages = s.pages; S.common = s.common; S.nextNum = s.nextNum; S.order = s.order;
  $("#vNext").value = String(S.nextNum);
  S.sel = null; S.selArrow = 0;
  loadCommonToUI();
  refreshTable();
  requestDraw();
  if (orderChanged && S.base) goPage(Math.min(S.curPage, pageCount() - 1)); // 追加・入れ替えを取り消したときは、表示も合わせる
}
export function pushUndo() {
  S.undo.push(snapshot());
  if (S.undo.length > 100) S.undo.shift();
  S.redo.length = 0;
  setDirty(true);
}
function undo() {
  if (!S.undo.length) return;
  S.redo.push(snapshot());
  restore(S.undo.pop());
  setDirty(true);
}
function redo() {
  if (!S.redo.length) return;
  S.undo.push(snapshot());
  restore(S.redo.pop());
  setDirty(true);
}
export function setDirty(v) {
  S.dirty = v;
  updateTitle();
  if (v) scheduleAutosave();
}
export function updateTitle() {
  const name = S.annotName || firstName() || "";
  document.title = `${S.dirty ? "*" : ""}${name || "(未選択)"} - ${APP}`;
  $("#btnUndo").disabled = !S.undo.length;
  $("#btnRedo").disabled = !S.redo.length;
}
window.addEventListener("beforeunload", (e) => {
  if (S.dirty) { e.preventDefault(); e.returnValue = ""; }
});

// ------------------------------------------------------ 共通ステータス ---
function pendingValues() {
  const fs = parseFloat($("#pFs").value), ln = parseFloat($("#pLen").value), wd = parseFloat($("#pWid").value);
  if (![fs, ln, wd].every(Number.isFinite)) return null;
  return { font: $("#pFont").value, bold: S.pend.bold, font_size: fs, length: ln, width: wd, c_text: S.pend.c_text, c_circle: S.pend.c_circle, c_arrow: S.pend.c_arrow };
}
function refreshPending() {
  const pv = pendingValues();
  let diff = pv === null;
  if (!diff) {
    diff = pv.font !== S.common.font || pv.bold !== S.common.bold
      || ["font_size", "length", "width"].some((k) => Math.abs(pv[k] - S.common[k]) > 1e-9)
      || C.COLOR_FIELDS.some(([k]) => String(pv[k]).toLowerCase() !== String(S.common[k]).toLowerCase());
  }
  $("#pending").textContent = diff ? "※未更新(「更新」で反映)" : "";
}
function updateColorButtons() {
  const map = { c_text: "#cText", c_circle: "#cCircle", c_arrow: "#cArrow" };
  for (const [k, sel] of Object.entries(map)) {
    const b = $(sel), hx = S.pend[k];
    b.style.background = hx;
    b.style.color = C.contrastFg(hx);
    b.textContent = C.colorName(hx);
  }
}
function showBoldButton() { $("#pBold").setAttribute("aria-pressed", String(S.pend.bold)); }
export function loadCommonToUI() {
  $("#pFont").value = S.common.font;
  S.pend.bold = S.common.bold;
  showBoldButton();
  $("#pFs").value = C.fmtG(S.common.font_size);
  $("#pLen").value = C.fmtG(S.common.length);
  $("#pWid").value = C.fmtG(S.common.width);
  for (const [k] of C.COLOR_FIELDS) S.pend[k] = S.common[k];
  updateColorButtons();
  refreshPending();
}
function applyCommon() {
  const pv = pendingValues();
  if (!pv) { alertBox("文字サイズ・矢印の長さ・太さには数値を入力してください。"); return; }
  const nw = C.clampCommon(pv);
  pushUndo();
  S.common = nw;
  const n = C.applyCommonToPages(S.pages, nw);
  loadCommonToUI();
  refreshTable();
  requestDraw();
  status(`共通ステータスを更新しました(共通ONの注記 ${n} 件に反映)`);
}
export function nextNumberFromUI() {
  const v = parseInt($("#vNext").value, 10);
  return Number.isFinite(v) ? v : S.nextNum;
}
export function setNext(n) {
  S.nextNum = n;
  $("#vNext").value = String(n);
  requestDraw(); // 現在地に出す番号(GPS)も変わる
}

// ------------------------------------------------------------- 表示 ---
export function resize() {
  const st = $("#stage");
  const w = st.clientWidth, h = st.clientHeight, dpr = window.devicePixelRatio || 1;
  cv.width = Math.max(1, Math.round(w * dpr));
  cv.height = Math.max(1, Math.round(h * dpr));
  requestDraw();
}
export const stageSize = () => ({ w: $("#stage").clientWidth, h: $("#stage").clientHeight });
export function fitParams() {
  if (!S.base) return null;
  const { w, h } = stageSize();
  const [x0, y0, x1, y1] = C.contentRect(S.base.W, S.base.H, S.paper);
  const z = Math.max(0.01, Math.min(w / (x1 - x0), h / (y1 - y0)) * 0.95);
  return { z, tx: (w - (x1 - x0) * z) / 2 - x0 * z, ty: (h - (y1 - y0) * z) / 2 - y0 * z };
}
export function fit() {
  const f = fitParams();
  if (!f) return;
  S.view.z = f.z; S.view.tx = f.tx; S.view.ty = f.ty;
  requestDraw();
}
function zoomAt(pt, z) {
  z = Math.max(0.03, Math.min(16, z));
  const ix = (pt.x - S.view.tx) / S.view.z, iy = (pt.y - S.view.ty) / S.view.z;
  S.view.z = z;
  S.view.tx = pt.x - ix * z;
  S.view.ty = pt.y - iy * z;
  requestDraw();
}
function draw() {
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#6b6b6b";
  ctx.fillRect(0, 0, cv.width, cv.height);
  if (!S.base) return;
  const { z, tx, ty } = S.view;
  const { W, H, raster } = S.base;
  ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * tx, dpr * ty);
  const lay = C.paperLayout(W, H, S.paper);
  let rects = null;
  if (lay) {
    rects = C.paperRects(lay);
    const [px0, py0, px1, py1] = rects.paper;
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(px0, py0, px1 - px0, py1 - py0);
    ctx.lineWidth = 2 / z;
    ctx.strokeStyle = "#222222";
    ctx.strokeRect(px0, py0, px1 - px0, py1 - py0);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(raster, 0, 0, W, H);
  if (rects) {
    const [ax0, ay0, ax1, ay1] = rects.area;
    ctx.save();
    ctx.setLineDash([6 / z, 4 / z]);
    ctx.lineWidth = 1 / z;
    ctx.strokeStyle = "#2F7FD8";
    ctx.strokeRect(ax0, ay0, ax1 - ax0, ay1 - ay0);
    ctx.restore();
  }
  const list = anns();
  const K = annotK();
  list.forEach((a) => { if (C.isPlaced(a)) drawAnnotation(ctx, C.sizeScaled(a, K)); });
  const sa = curAnn();
  if (sa && C.isPlaced(sa)) drawSelection(ctx, C.sizeScaled(sa, K), S.selArrow, z, S.touch);
  if (S.ghost) drawAnnotation(ctx, C.sizeScaled(S.ghost, K));
  drawGpsOverlay(z, K);
}

// -------------------------------------------------------------- 用紙 ---
function paperLabel() {
  if (S.paper.size === C.NO_PAPER) return "図面サイズ";
  return S.paper.size;
}
function onPaperChange() {
  if (!S.base) return;
  setDirty(true);
  fit();
  const lay = C.paperLayout(S.base.W, S.base.H, S.paper);
  if (lay) status(`用紙 ${lay.name} ${lay.land ? "横" : "縦"}  ${lay.pw}×${lay.ph} px (${lay.dpi} dpi)  図面は ${Math.round(lay.s * 100)}% で配置`);
  else status("図面サイズのまま書き出します");
}
function showPaperPanel() {
  const m = $("#menu");
  m.innerHTML = "";
  const form = document.createElement("div");
  form.className = "form";
  const mk = (label, key, values) => {
    const l = document.createElement("span");
    l.textContent = label;
    const sel = document.createElement("select");
    for (const v of values) {
      const o = document.createElement("option");
      o.value = v; o.textContent = v;
      if (String(S.paper[key]) === String(v)) o.selected = true;
      sel.appendChild(o);
    }
    sel.onchange = () => { S.paper[key] = sel.value; onPaperChange(); };
    form.appendChild(l); form.appendChild(sel);
  };
  mk("用紙", "size", [C.NO_PAPER, ...Object.keys(C.PAPERS)]);
  mk("向き", "orient", C.ORIENTS);
  mk("余白(mm)", "margin", C.MARGINS);
  mk("dpi", "dpi", C.DPIS);
  const note = document.createElement("div");
  note.className = "note";
  note.textContent = "図面が大きすぎる場合は、書き出し時にdpiを自動で下げます。";
  form.appendChild(note);
  m.appendChild(form);
  const r = $("#btnEdit").getBoundingClientRect();
  placeMenu(Math.max(4, r.left), r.bottom + 4);
  S.menuAt = performance.now();
}

// ------------------------------------------------------ 注記の操作 ---
export function select(idx, arrow = 0) {
  S.sel = idx;
  S.selArrow = arrow;
  requestDraw();
  syncTableSel();
}
function placeAt(ix, iy, pt, { aim = true } = {}) {
  const cur = curAnn();
  if (cur && !C.isPlaced(cur)) { // 表で選んだ未配置の行を、この位置に配置する
    pushUndo();
    cur.x = ix; cur.y = iy;
    S.selArrow = 0;
    cur.arrow = true;
    cur.angle = C.DEFAULT_ANGLE;
    if (!String(cur.num).trim()) { // 番号が空のときだけ自動採番
      const n = nextNumberFromUI();
      cur.num = String(n);
      setNext(n + 1);
    }
    if (aim) S.drag = { mode: "new", idx: S.sel, sx: pt.x, sy: pt.y, x0: ix, y0: iy, pushed: true };
    requestDraw();
    refreshTable();
    return;
  }
  if (!S.placeMode && aim) { select(null); return; }
  pushUndo();
  const n = nextNumberFromUI();
  const a = C.makeAnn(S.common, ix, iy, String(n), C.DEFAULT_ANGLE, true);
  anns().push(a);
  S.sel = anns().length - 1;
  S.selArrow = 0;
  setNext(n + 1);
  if (aim) S.drag = { mode: "new", idx: S.sel, sx: pt.x, sy: pt.y, x0: ix, y0: iy, pushed: true };
  requestDraw();
  refreshTable();
}
function dragArrow(d) {
  const l = anns();
  if (d.idx >= l.length) return null;
  const a = l[d.idx];
  const k = d.arrow || 0;
  if (k === 0) return a;
  return k - 1 < a.extra.length ? a.extra[k - 1] : null;
}
export function deleteSelected() {
  const a = curAnn();
  if (!a) return;
  if (S.selArrow >= 1 && S.selArrow <= a.extra.length) { // 2本目以降の矢印を選んでいるときは、その矢印だけ消す
    pushUndo();
    a.extra.splice(S.selArrow - 1, 1);
    S.selArrow = 0;
    refreshTable(); requestDraw();
    status("矢印を削除しました");
    return;
  }
  pushUndo();
  anns().splice(S.sel, 1);
  S.sel = null; S.selArrow = 0;
  refreshTable(); requestDraw();
}
export function addArrow() {
  const a = curAnn();
  if (!a || !C.isPlaced(a)) { alertBox("配置済みの注記を選んでから実行してください。"); return; }
  const angles = (a.arrow ? [a.angle] : []).concat(a.extra.map((e) => e.angle));
  pushUndo();
  a.extra.push(C.makeArrow(S.common, C.freeAngle(angles)));
  S.selArrow = a.extra.length;
  refreshTable(); requestDraw();
  status(`矢印を追加しました(矢印${S.selArrow + 1})。先端の●をドラッグして向きを変えられます`);
}
export function insertRowBelow() {
  if (!curAnn()) { alertBox("表で行を選んでから実行してください。"); return; }
  if (S.sortMode) { S.sortMode = 0; } // 並べ替え中は、表示順と挿入位置がずれるため、元の順に戻してから挿入する
  pushUndo();
  const i = S.sel + 1;
  anns().splice(i, 0, C.makeAnn(S.common));
  S.sel = i; S.selArrow = 0;
  refreshTable(); requestDraw();
  status("行を挿入しました。番号をタップして入力し、図面をダブルタップすると配置されます(空なら自動採番)");
}
async function renumber() {
  if (!S.base) { await alertBox("先に図面を開いてください。"); return; }
  const mode = await modal({
    title: "番号の振り直し",
    message: "番号の振り直し方を選んでください(「元に戻す」で戻せます)。\n\n・欠番を詰める: 番号の順序・重複・複数番号はそのままで、抜けた番号だけ詰めます\n・表の並び順に連番: いまの表の並び順に、配置済みの注記へ1から付け直します(重複はなくなります)",
    buttons: [{ label: "欠番を詰める", value: "compact", primary: true }, { label: "表の並び順に1から連番", value: "seq" }, { label: "キャンセル", value: null }],
  });
  if (!mode) return;
  const order = C.sortRows(allRows(), S.sortMode).map((r) => [r.pg, r.idx]);
  const changes = C.computeRenumber(S.pages, mode, order);
  if (!changes.length) { status("振り直しの必要がありませんでした(変更なし)"); return; }
  pushUndo();
  for (const [pg, i, text] of changes) S.pages[pg][i].num = text;
  let top = 0;
  for (const lst of Object.values(S.pages)) for (const a of lst) {
    for (const k of C.numKeys(a.num)) if (/^[0-9]+$/.test(k)) top = Math.max(top, parseInt(k, 10));
  }
  setNext(top + 1);
  refreshTable(); requestDraw();
  status(`番号を振り直しました(${changes.length}件)。次の番号は ${S.nextNum} です`);
}

// ----------------------------------------------- 図面上のポインター操作 ---
function localPt(e) {
  const r = cv.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
const toImg = (pt) => [(pt.x - S.view.tx) / S.view.z, (pt.y - S.view.ty) / S.view.z];
const hit = (ix, iy, skip = false) => C.hitTest(anns(), ix, iy, S.view.z, S.sel, S.selArrow, skip, S.touch, annotK());
function clearLongPress() {
  if (S.lp) { clearTimeout(S.lp.timer); S.lp = null; }
}
function startHitDrag(h, ix, iy, pt) {
  let k = h.k;
  if (k === null) k = h.idx === S.sel ? S.selArrow : 0;
  S.sel = h.idx; S.selArrow = k;
  const a = anns()[h.idx];
  const mode = TIP_KEY[h.part] || "move";
  S.drag = { mode, idx: h.idx, arrow: k, sx: pt.x, sy: pt.y, x0: ix, y0: iy, dx: a.x - ix, dy: a.y - iy, pushed: false, active: false };
  S.ghost = null;
  requestDraw();
  syncTableSel();
}
function openCtxMenu(pt, clientX, clientY) {
  if (!S.base) return;
  const [ix, iy] = toImg(pt);
  const h = hit(ix, iy);
  if (h) {
    const k = h.k === null ? (h.idx === S.sel ? S.selArrow : 0) : h.k;
    select(h.idx, k);
    showMenu([
      { label: "矢印を追加", action: addArrow },
      { label: k >= 1 ? "この矢印を削除" : "この注記を削除", action: deleteSelected },
    ], clientX + 6, clientY + 6);
  } else {
    showMenu([{ label: "ここに新規配置", action: () => placeAt(ix, iy, pt, { aim: false }) }], clientX + 6, clientY + 6);
  }
}
function onDown(e) {
  hideMenu();
  cv.setPointerCapture(e.pointerId);
  const pt = localPt(e);
  S.pointers.set(e.pointerId, { x: pt.x, y: pt.y, type: e.pointerType });
  S.touch = e.pointerType !== "mouse";
  if (S.pointers.size === 2) { // 2本指: 拡大縮小と移動
    clearLongPress();
    S.drag = null;
    const [p1, p2] = [...S.pointers.values()];
    S.gesture = { d0: Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1, cx0: (p1.x + p2.x) / 2, cy0: (p1.y + p2.y) / 2, z0: S.view.z, tx0: S.view.tx, ty0: S.view.ty };
    return;
  }
  if (S.pointers.size > 2) return;
  e.preventDefault();
  if (e.pointerType === "mouse" && (e.button === 1 || e.button === 2)) { // 右・中ボタン: 画面の移動(動かさずに離すと、右はメニュー)
    S.drag = { mode: "pan", sx: pt.x, sy: pt.y, tx0: S.view.tx, ty0: S.view.ty, moved: false, right: e.button === 2, cx: e.clientX, cy: e.clientY };
    return;
  }
  if (e.pointerType === "mouse" && e.button !== 0) return;
  if (!S.base) return;
  const [ix, iy] = toImg(pt);
  S.lpFired = false;
  if (S.reg) { // GPSの2点登録中: タップで位置を選ぶ(ドラッグは画面の移動)
    S.drag = { mode: "pan", sx: pt.x, sy: pt.y, tx0: S.view.tx, ty0: S.view.ty, moved: false, regTap: true };
    return;
  }
  if (S.touch) S.lp = { x: pt.x, y: pt.y, cx: e.clientX, cy: e.clientY, timer: setTimeout(() => onLongPress(pt, e.clientX, e.clientY), LONG_PRESS_MS) };
  const h = hit(ix, iy, !!e.altKey);
  if (h) { startHitDrag(h, ix, iy, pt); return; }
  const gg = gpsGhost(); // 現在地の番号をタップすると、そこに置いて、位置・向きを調整できる
  if (gg && C.hitTest([gg.ann], ix, iy, S.view.z, null, 0, false, S.touch, annotK())) {
    clearLongPress();
    gpsGrab(gg);
    const h2 = hit(ix, iy);
    if (h2) startHitDrag(h2, ix, iy, pt);
    return;
  }
  // 何もない所: 2回続けてタップ(クリック)すると新規配置
  const now = performance.now();
  const lt = S.lastTap;
  if (lt && now - lt.t < DOUBLE_TAP_MS && Math.hypot(pt.x - lt.x, pt.y - lt.y) < 34) {
    S.lastTap = null;
    clearLongPress();
    placeAt(ix, iy, pt);
    return;
  }
  const cur = curAnn();
  if (!(cur && !C.isPlaced(cur)) && S.sel !== null) select(null); // 表で選んだ未配置の行は、ダブルタップで配置するので選択を残す
  S.drag = { mode: "pan", sx: pt.x, sy: pt.y, tx0: S.view.tx, ty0: S.view.ty, moved: false, tap: true };
}
function onLongPress(pt, cx, cy) {
  S.lp = null;
  if (S.gesture) return;
  const d = S.drag;
  if (d && (d.mode === "new" || d.active || d.pushed)) return;
  S.lpFired = true;
  S.drag = null;
  S.lastTap = null;
  openCtxMenu(pt, cx, cy);
}
function onMove(e) {
  const pt = localPt(e);
  if (S.pointers.has(e.pointerId)) S.pointers.set(e.pointerId, { x: pt.x, y: pt.y, type: e.pointerType });
  if (S.gesture && S.pointers.size >= 2) {
    const [p1, p2] = [...S.pointers.values()];
    const g = S.gesture;
    const d = Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1;
    const z = Math.max(0.03, Math.min(16, g.z0 * (d / g.d0)));
    const cx = (p1.x + p2.x) / 2, cy = (p1.y + p2.y) / 2;
    const ix = (g.cx0 - g.tx0) / g.z0, iy = (g.cy0 - g.ty0) / g.z0;
    S.view.z = z;
    S.view.tx = cx - ix * z;
    S.view.ty = cy - iy * z;
    requestDraw();
    return;
  }
  const d = S.drag;
  if (!d) { if (e.pointerType === "mouse") updateGhost(pt); return; }
  if (S.lp && Math.hypot(pt.x - S.lp.x, pt.y - S.lp.y) > 8) clearLongPress();
  if (!S.base) return;
  if (d.mode === "pan") {
    if (Math.hypot(pt.x - d.sx, pt.y - d.sy) > 4) d.moved = true;
    if (d.moved) { S.view.tx = d.tx0 + (pt.x - d.sx); S.view.ty = d.ty0 + (pt.y - d.sy); requestDraw(); }
    return;
  }
  const lst = anns();
  if (d.idx >= lst.length) return;
  const a = lst[d.idx];
  const [ix, iy] = toImg(pt);
  const screenDist = Math.hypot(pt.x - d.sx, pt.y - d.sy);
  const slop = S.touch ? 4 : 0;
  if (d.mode === "move") {
    if (!d.active && screenDist <= slop) return;
    d.active = true;
    if (!d.pushed) { pushUndo(); d.pushed = true; }
    a.x = ix + d.dx; a.y = iy + d.dy;
  } else if (d.mode === "tip" || d.mode === "shaft") {
    const arrow = dragArrow(d);
    if (!arrow) return;
    if (d.mode === "shaft" && screenDist < 4 && !d.active) return; // 軸をつかんだときは、少し動かしてから向きを変える
    if (d.mode === "tip" && !d.active && screenDist <= slop) return;
    d.active = true;
    if (!d.pushed) { pushUndo(); d.pushed = true; }
    // 先端の●をつかんだときは、●が指(マウス)に付いてくる(長さも変わる)。軸をつかんだとき・Shiftを押しているときは、長さを保つ
    C.aim(a, arrow, ix, iy, d.mode === "shaft" || e.shiftKey, annotK());
  } else if (d.mode === "new") {
    if (screenDist >= 8) C.aim(a, a, ix, iy, a.common, annotK());
  }
  requestDraw();
}
function onUp(e) {
  const pt = localPt(e);
  S.pointers.delete(e.pointerId);
  clearLongPress();
  if (S.gesture) { // 2本指の操作が終わったとき、残った指が勝手に動かさないようにする
    if (S.pointers.size < 2) S.gesture = null;
    S.drag = null;
    return;
  }
  const d = S.drag;
  S.drag = null;
  if (!d) return;
  if (d.mode === "pan") {
    if (d.regTap) { if (!d.moved) regTap(...toImg(pt)); return; }
    if (d.right && !d.moved) { openCtxMenu(pt, e.clientX, e.clientY); return; }
    if (d.tap && !d.moved && !S.lpFired) S.lastTap = { t: performance.now(), x: pt.x, y: pt.y };
    return;
  }
  if (d.mode === "tip" && d.pushed) {
    const arrow = dragArrow(d);
    if (arrow && arrow.common) { arrow.length = S.common.length; requestDraw(); } // 共通ONの矢印は、離すと長さが共通値に戻る(向きは残る)
  }
  refreshTable();
  if (d.pushed) scheduleAutosave();
}
function onCancel(e) {
  S.pointers.delete(e.pointerId);
  clearLongPress();
  if (S.pointers.size < 2) S.gesture = null;
  S.drag = null;
}
function updateGhost(pt) {
  if (!S.base || !S.placeMode || S.reg) { if (S.ghost) { S.ghost = null; requestDraw(); } return; }
  const [ix, iy] = toImg(pt);
  if (hit(ix, iy)) { if (S.ghost) { S.ghost = null; requestDraw(); } return; }
  const cur = curAnn();
  let g;
  if (cur && !C.isPlaced(cur)) {
    g = C.makeAnn(S.common, ix, iy, String(cur.num).trim() || String(nextNumberFromUI()), C.DEFAULT_ANGLE, true);
    for (const k of C.COMMON_KEYS) g[k] = cur[k];
  } else {
    g = C.makeAnn(S.common, ix, iy, String(nextNumberFromUI()), C.DEFAULT_ANGLE, true);
  }
  S.ghost = g;
  status(`x=${Math.round(ix)}  y=${Math.round(iy)}   倍率 ${Math.round(S.view.z * 100)}%`);
  requestDraw();
}
cv.addEventListener("pointerdown", onDown);
cv.addEventListener("pointermove", onMove);
cv.addEventListener("pointerup", onUp);
cv.addEventListener("pointercancel", onCancel);
cv.addEventListener("pointerleave", () => { if (S.ghost) { S.ghost = null; requestDraw(); } });
cv.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  if (e.pointerType === "mouse" || performance.now() - S.menuAt < 800) return; // マウスの右クリックは、ボタンを離したときに出す
  openCtxMenu(localPt(e), e.clientX, e.clientY);
});
cv.addEventListener("wheel", (e) => {
  e.preventDefault();
  if (!S.base) return;
  const pt = localPt(e);
  // マウスのホイール(1目盛りが大きく、横の動きがない)は、ポインターを中心に拡大・縮小。
  // トラックパッドの2本指(細かい値・横の動きあり)は移動、ピンチ(Ctrl付き)は拡大・縮小。Shift+ホイールは左右の移動
  const mouseWheel = e.deltaMode !== 0 || (e.deltaX === 0 && Number.isInteger(e.deltaY) && Math.abs(e.deltaY) >= 50);
  if (e.ctrlKey || e.metaKey || (mouseWheel && !e.shiftKey)) {
    const step = Math.sign(e.deltaY) * Math.min(1, e.deltaMode !== 0 ? Math.abs(e.deltaY) / 3 : Math.abs(e.deltaY) / 50);
    zoomAt(pt, S.view.z * Math.pow(1.15, -step));
  } else if (e.shiftKey && !e.deltaX) {
    S.view.tx -= e.deltaY; requestDraw();
  } else {
    S.view.tx -= e.deltaX; S.view.ty -= e.deltaY; requestDraw();
  }
}, { passive: false });
document.addEventListener("gesturestart", (e) => e.preventDefault());

// ------------------------------------------------------ 共通ステータス欄のしまう・出す ---
/** 共通ステータスの欄を「保存」の右のボタンへ縮めてしまう/ボタンから元の位置へ広げる(アニメーション付き) */
function setCommonCollapsed(v) {
  const cap = $("#commonCap"), btn = $("#btnCapOpen");
  if (cap.classList.contains("closing")) return;
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const finish = () => { cap.classList.remove("closing"); resize(); requestDraw(); };
  if (v) {
    if (cap.hidden) return;
    btn.hidden = false;
    const a = cap.getBoundingClientRect(), b = btn.getBoundingClientRect();
    if (reduce || !cap.animate || !a.width) { cap.hidden = true; finish(); return; }
    cap.classList.add("closing");
    btn.style.opacity = "0";
    cap.style.transformOrigin = "0 0";
    const an = cap.animate([
      { transform: "none", opacity: 1 },
      { transform: `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.width / a.width}, ${b.height / a.height})`, opacity: 0.15 },
    ], { duration: 240, easing: "ease-in" });
    an.onfinish = an.oncancel = () => { cap.hidden = true; cap.style.transformOrigin = ""; btn.style.opacity = ""; finish(); };
  } else {
    if (!cap.hidden) return;
    const b = btn.getBoundingClientRect();
    cap.hidden = false;
    btn.hidden = true;
    const a = cap.getBoundingClientRect();
    resize(); requestDraw();
    if (reduce || !cap.animate || !a.width) return;
    cap.classList.add("closing");
    cap.style.transformOrigin = "0 0";
    const an = cap.animate([
      { transform: `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.width / a.width}, ${b.height / a.height})`, opacity: 0.15 },
      { transform: "none", opacity: 1 },
    ], { duration: 240, easing: "ease-out" });
    an.onfinish = an.oncancel = () => { cap.style.transformOrigin = ""; cap.classList.remove("closing"); };
  }
}

// ------------------------------------------------------ ページの入れ替え ---
/** work[i] = 入れ替え後の i 番目に来る、元のページ(0始まり)。図面・注記を新しい並びに直す */
async function applyPageOrder(work) {
  if (work.length !== pageCount() || work.every((o, i) => o === i)) return false;
  pushUndo();
  const pages = {};
  work.forEach((o, i) => { if (S.pages[o]) pages[i] = S.pages[o]; });
  const cur = S.curPage;
  S.order = work.map((o) => S.order[o]);
  S.pages = pages;
  await goPage(work.indexOf(cur));
  return true;
}
function reorderPages() {
  if (!S.base || pageCount() < 2) { alertBox("入れ替えるページが2ページ以上必要です。"); return Promise.resolve(); }
  const n = pageCount();
  const work = Array.from({ length: n }, (_, i) => i);
  const back = $("#modalBack"), box = $("#modal");
  box.innerHTML = "";
  box.classList.add("wide");
  const h = document.createElement("h3");
  h.textContent = "ページの入れ替え";
  const p = document.createElement("p");
  p.textContent = "▲▼ か、左の ≡ をドラッグして並べ替えます。注記は、ページといっしょに動きます。";
  const list = document.createElement("div");
  list.className = "rlist";
  const btns = document.createElement("div");
  btns.className = "btns row";
  box.append(h, p, list, btns);

  const rows = new Map(); // 元のページ → 行の要素
  let alive = true, dragOrig = null;
  const counts = (o) => (S.pages[o] || []).filter(C.isPlaced).length;
  const renderList = () => {
    work.forEach((o, i) => {
      const r = rows.get(o);
      r.querySelector(".rno").textContent = String(i + 1);
      r.querySelector(".rup").disabled = i === 0;
      r.querySelector(".rdn").disabled = i === n - 1;
      r.classList.toggle("moved", o !== i);
      list.appendChild(r);
    });
  };
  const move = (o, to) => {
    const from = work.indexOf(o);
    to = Math.max(0, Math.min(n - 1, to));
    if (from === to) return;
    work.splice(from, 1);
    work.splice(to, 0, o);
    renderList();
  };
  for (let o = 0; o < n; o++) {
    const e = S.order[o], src = S.sources[e.s];
    const r = document.createElement("div");
    r.className = "rrow";
    const nm = src.pageCount > 1 ? `${src.name} (${e.p + 1}/${src.pageCount})` : src.name;
    r.innerHTML = `<span class="rgrip" title="ドラッグで移動">≡</span><span class="rno"></span><span class="rth"></span>` +
      `<span class="rinfo"><span class="rname"></span><span class="rcnt">注記 ${counts(o)} 件</span></span>` +
      `<button class="btn sq rup" aria-label="上へ">▲</button><button class="btn sq rdn" aria-label="下へ">▼</button>`;
    r.querySelector(".rname").textContent = nm;
    r.querySelector(".rup").onclick = () => move(o, work.indexOf(o) - 1);
    r.querySelector(".rdn").onclick = () => move(o, work.indexOf(o) + 1);
    const grip = r.querySelector(".rgrip");
    grip.onpointerdown = (ev) => { ev.preventDefault(); grip.setPointerCapture(ev.pointerId); dragOrig = o; r.classList.add("drag"); };
    grip.onpointermove = (ev) => {
      if (dragOrig !== o) return;
      const els = [...list.children];
      let to = els.findIndex((el) => { const b = el.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
      if (to < 0) to = els.length;
      const from = work.indexOf(o);
      move(o, to > from ? to - 1 : to);
    };
    const end = () => { if (dragOrig === o) { dragOrig = null; r.classList.remove("drag"); } };
    grip.onpointerup = end; grip.onpointercancel = end;
    rows.set(o, r);
  }
  renderList();

  const close = () => { alive = false; back.hidden = true; box.classList.remove("wide"); };
  return new Promise((resolve) => {
    const mk = (label, primary, fn) => {
      const b = document.createElement("button");
      b.className = "btn" + (primary ? " primary" : "");
      b.textContent = label;
      b.onclick = fn;
      btns.appendChild(b);
    };
    mk("元の並びに戻す", false, () => { work.sort((a, b) => a - b); renderList(); });
    mk("キャンセル", false, () => { close(); resolve(false); });
    mk("この並びにする", true, async () => { close(); resolve(await applyPageOrder(work)); });
    back.hidden = false;
    // 小さな画像は、表示してから順に作る(PDFが多くても、画面はすぐ開く)
    (async () => {
      for (let o = 0; o < n && alive; o++) {
        try {
          const e = S.order[o], src = S.sources[e.s];
          const c = src.type === "image" ? IO.imageThumb(src.imageBase.raster) : await IO.renderPdfThumb(src.pdf, e.p);
          if (alive) rows.get(o).querySelector(".rth").replaceChildren(c);
        } catch (err) { /* 画像がなくても入れ替えはできる */ }
      }
    })();
  });
}

// ----------------------------------------------------------- ボタン類 ---
/** 「メニュー」の中身: 開く・追加・保存(ボタンと同じ)/ 書き出し / 新規配置 / ページの入れ替え / 写真を確認 */
function menuItems() {
  const touch = IO.isTouchDevice();
  const noBase = !S.base;
  const items = [
    { label: "開く…(.annot・.png・.pdf)", action: () => openFiles() },
    { label: "追加…(図面を最後に足す: .png・.pdf)", action: () => addFiles() },
    { label: CAN_OVERWRITE ? "保存(同じファイルに上書き: .annot)" : "保存(編集ファイル: .annot)", action: () => saveAnnot() },
    ...(CAN_OVERWRITE ? [{ label: "名前を付けて保存…(.annot)", action: () => saveAnnot(true), disabled: noBase }] : []),
    "-",
  ];
  items.push({ label: "表示ページ出力(.png)", action: () => exportPng(touch), disabled: noBase });
  items.push({ label: "全ページ出力(.zip)", action: exportAll, disabled: noBase });
  items.push({ label: "全ページ+撮影画像出力(.zip)", action: exportAllWithPhotos, disabled: noBase });
  items.push("-");
  items.push({ label: S.placeMode ? "新規配置: ON(タップでOFFにする)" : "新規配置: OFF(タップでONにする)", action: () => setPlaceMode(!S.placeMode) });
  items.push({ label: `用紙: ${paperLabel()}…`, action: showPaperPanel });
  items.push({ label: "ページの入れ替え…", action: reorderPages, disabled: noBase || pageCount() < 2 });
  items.push({ label: S.gpsOn ? "GPS機能を使用する: ON(タップでOFFにする)" : "GPS機能を使用する: OFF(タップでONにする)", action: () => setGpsEnabled(!S.gpsOn) });
  items.push("-");
  items.push({ label: "写真を確認…", action: showPhotos });
  return items;
}
function setPlaceMode(v, quiet = false) {
  S.placeMode = v;
  if (!v) { S.ghost = null; requestDraw(); }
  if (!quiet) status("新規配置 " + (v ? "ON(ダブルタップで番号を置きます)" : "OFF"));
}

// ---------------------------------------------------------------- 使い方 ---
/** 使い方は、別のウィンドウ(目次つきの help.html)で開く */
function showHelp() {
  const w = window.open("help.html", "npa-help", "width=1000,height=860,resizable=yes,scrollbars=yes");
  if (!w) return alertBox("使い方を別のウィンドウで開けませんでした。ブラウザのポップアップのブロックを解除して、もう一度押してください。");
  w.focus();
}
/** 図面の左下・右下の、ページ移動の三角ボタン。行き先のページ数(「3/3」)を出す。行けない向きは出さない */
export function updatePageNav() {
  const total = pageCount(), cur = S.curPage;
  const L = $("#btnPrev"), R = $("#btnNext");
  const showL = !!S.base && total > 1 && cur > 0, showR = !!S.base && total > 1 && cur < total - 1;
  L.parentElement.hidden = !showL; R.parentElement.hidden = !showR;
  if (showL) L.textContent = `${cur}/${total}`;
  if (showR) R.textContent = `${cur + 2}/${total}`;
}
function changePage(d) {
  if (S.base && S.curPage + d >= 0 && S.curPage + d < pageCount()) goPage(S.curPage + d);
}
function bind() {
  $("#btnAdd").onclick = () => addFiles();
  $("#btnEdit").onclick = (e) => showMenuBelow(e.currentTarget, menuItems());
  $("#btnHelp").onclick = showHelp;
  $("#btnShootMode").onclick = onShutter;
  $("#btnGps").onclick = onGpsButton;
  $("#gpsBar").addEventListener("click", onGpsBarClick);
  $("#filePhoto").addEventListener("change", (e) => onPhotoTaken(e.target.files && e.target.files[0]));
  $("#btnTblOpen").onclick = () => toggleTableAnimated(true);
  $("#btnTblClose").onclick = () => toggleTableAnimated(false);
  $("#btnCapClose").onclick = () => setCommonCollapsed(true);
  $("#btnCapOpen").onclick = () => setCommonCollapsed(false);
  $("#btnOpen2").onclick = () => openFiles();
  $("#btnRestore2").onclick = () => restoreBackup();
  $("#btnSave").onclick = () => saveAnnot();
  $("#btnUndo").onclick = undo;
  $("#btnRedo").onclick = redo;
  $("#btnDelete").onclick = deleteSelected;
  $("#btnPrev").onclick = () => changePage(-1);
  $("#btnNext").onclick = () => changePage(1);
  $("#btnFit").onclick = fit;
  $("#btnApply").onclick = applyCommon;
  $("#btnInsert").onclick = insertRowBelow;
  $("#btnDelRow").onclick = deleteSelected;
  $("#btnRenum").onclick = renumber;
  for (const id of ["#pFs", "#pLen", "#pWid"]) $(id).addEventListener("input", refreshPending);
  for (const [k, nm] of C.FONT_LIST.map((f) => [f[0], f[1]])) { const o = document.createElement("option"); o.value = k; o.textContent = nm; $("#pFont").appendChild(o); }
  $("#pFont").addEventListener("change", refreshPending);
  $("#pBold").onclick = () => { S.pend.bold = !S.pend.bold; showBoldButton(); refreshPending(); };
  const pick = (btn, key) => { $(btn).onclick = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    showPalette(r.left, r.bottom + 4, S.pend[key], (hx) => { S.pend[key] = hx; updateColorButtons(); refreshPending(); });
  }; };
  pick("#cText", "c_text"); pick("#cCircle", "c_circle"); pick("#cArrow", "c_arrow");
  $("#vNext").addEventListener("change", () => { const v = parseInt($("#vNext").value, 10); if (Number.isFinite(v)) S.nextNum = v; requestDraw(); updateGpsInfo(); });

  window.addEventListener("resize", () => { resize(); });
  window.addEventListener("orientationchange", () => setTimeout(() => { resize(); fit(); }, 200));
  new ResizeObserver(() => resize()).observe($("#stage"));

  document.addEventListener("keydown", (e) => {
    const t = e.target;
    const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Escape") { hideMenu(); if (!typing) select(null); return; }
    if (mod && !typing) {
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (k === "y" || (k === "z" && e.shiftKey)) { e.preventDefault(); redo(); }
      else if (k === "s") { e.preventDefault(); saveAnnot(); }
      else if (k === "e") { e.preventDefault(); exportPng(false); }
      else if (k === "o") { e.preventDefault(); e.shiftKey ? addFiles() : openFiles(); }
      return;
    }
    if (typing) return;
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteSelected(); }
    else if (e.key === "PageUp") changePage(-1);
    else if (e.key === "PageDown") changePage(1);
  });
}

// ------------------------------------------------------------- 起動 ---
function init() {
  bind();
  setGpsEnabled(loadGpsPref(), true);
  setPlaceMode(true, true);
  loadCommonToUI();
  refreshTable();
  loadPhotoCounts();
  updateTitle();
  resize();
  checkBackup().then((b) => { if (b) status("前回の作業を復元できます(下の「前回の作業を復元」ボタン)"); });
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
}
window.addEventListener("error", (e) => status("エラー: " + (e.message || e)));
window.addEventListener("unhandledrejection", (e) => status("エラー: " + ((e.reason && e.reason.message) || e.reason)));
init();
// テストやデバッグ用(通常の操作には使いません)
window.__npa = { loadPhotoCounts, photoCounts, S, C, IO, onShutter, onGpsButton, setGpsEnabled, regTap, gpsGhost, curGpsMap, newDrawing, openAnnotFiles, openPicked, readSources, goPage, fit, draw, renderExport, annotData, annotDataWithDrawings, placeAt, select, refreshTable, setTableVisible, applyPageOrder, pageCount };
