// 番号配置アプリ(Web版) 画面と操作
// Win版(zumen_annot.pyw)と同じ編集ファイル(.annot)を読み書きする。操作は、指・ペン・マウスのどれでもできるようにしてある。
import * as C from "./core.js";
import { drawAnnotation, drawSelection, FONT } from "./render.js";
import * as IO from "./io.js";

const $ = (s) => document.querySelector(s);
const APP = C.APP_NAME;
const LONG_PRESS_MS = 520;
const DOUBLE_TAP_MS = 420;

// ------------------------------------------------------------- 状態 ---
const S = {
  sources: [], order: [], curPage: 0, showTable: true,
  cache: new Map(), base: null, pageTok: 0,
  pages: {}, common: C.defaultCommon(), nextNum: 1,
  sel: null, selArrow: 0,
  view: { z: 1, tx: 0, ty: 0 },
  annotName: null, fileHandle: null, pickedHandles: new Map(), dirty: false, undo: [], redo: [],
  paper: { size: "A4", orient: "横", margin: "10", dpi: "200" },
  sortMode: 0, placeMode: true, shootNum: null,
  pend: { font: "gothic", bold: true, font_size: "28", length: "80", width: "4", c_text: "#000000", c_circle: "#000000", c_arrow: "#000000" },
  drag: null, pointers: new Map(), gesture: null, ghost: null, lastTap: null, lp: null, menuAt: 0,
  touch: false, editing: null, rowLP: null, savedBackup: false,
  gpsOn: false, gps: new Map(), reg: null, follow: null, // GPS: メニューの設定 / 登録(図面とページごと)/ 2点登録の最中 / 現在地の追従
};
const pageCount = () => S.order.length;
const firstName = () => (S.sources[0] ? S.sources[0].name : null);
const SORT_MARK = { 0: "▲▼", 1: "▲", 2: "▼" };
const TIP_KEY = { tip: "tip", shaft: "shaft" };

const cv = $("#view");
const ctx = cv.getContext("2d");
let drawQueued = false;

function requestDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; draw(); });
}

function status(msg) {
  $("#status").textContent = msg;
}

// -------------------------------------------------- ダイアログ・メニュー ---
function modal({ title = "", message = "", body = null, buttons, row = false, ctl = null }) {
  return new Promise((resolve) => {
    const back = $("#modalBack"), box = $("#modal");
    if (ctl) ctl.close = (v) => { back.hidden = true; resolve(v); }; // 外から閉じたいとき用
    box.innerHTML = "";
    if (title) { const h = document.createElement("h3"); h.textContent = title; box.appendChild(h); }
    if (message) { const p = document.createElement("p"); p.textContent = message; box.appendChild(p); }
    if (body) box.appendChild(body);
    const wrap = document.createElement("div");
    wrap.className = "btns" + (row ? " row" : "");
    for (const b of buttons) {
      const el = document.createElement("button");
      el.className = "btn" + (b.primary ? " primary" : "") + (b.danger ? " danger" : "");
      el.textContent = b.label;
      el.onclick = async () => {
        if (b.keepOpen) { b.onClick && b.onClick(); return; }
        back.hidden = true;
        resolve(b.value);
      };
      wrap.appendChild(el);
    }
    box.appendChild(wrap);
    back.hidden = false;
  });
}
const alertBox = (message, title = APP) => modal({ title, message, buttons: [{ label: "OK", value: true, primary: true }], row: true });

function hideMenu() {
  const m = $("#menu");
  m.hidden = true;
  m.innerHTML = "";
}

function placeMenu(x, y) {
  const m = $("#menu");
  m.hidden = false;
  const w = m.offsetWidth, h = m.offsetHeight;
  const vw = window.innerWidth, vh = window.innerHeight;
  m.style.left = Math.max(4, Math.min(vw - w - 4, x)) + "px";
  m.style.top = Math.max(4, Math.min(vh - h - 4, y)) + "px";
}

function showMenu(items, x, y) {
  const m = $("#menu");
  m.innerHTML = "";
  for (const it of items) {
    if (it === "-") { m.appendChild(document.createElement("hr")); continue; }
    const b = document.createElement("button");
    b.textContent = it.label;
    b.disabled = !!it.disabled;
    b.onclick = () => { hideMenu(); it.action(); };
    m.appendChild(b);
  }
  placeMenu(x, y);
  S.menuAt = performance.now();
}

function showMenuBelow(btn, items) {
  const r = btn.getBoundingClientRect();
  showMenu(items, r.left, r.bottom + 4);
}

function showPalette(x, y, current, cb) {
  const m = $("#menu");
  m.innerHTML = "";
  const grid = document.createElement("div");
  grid.className = "grid";
  for (const [name, hx] of C.PALETTE) {
    const b = document.createElement("button");
    b.textContent = name;
    b.style.background = hx;
    b.style.color = C.contrastFg(hx);
    b.onclick = () => { hideMenu(); cb(hx); };
    grid.appendChild(b);
  }
  m.appendChild(grid);
  const other = document.createElement("button");
  other.textContent = "その他の色…";
  const inp = document.createElement("input");
  inp.type = "color";
  inp.value = /^#[0-9a-f]{6}$/i.test(current) ? current : "#000000";
  inp.style.cssText = "position:absolute;opacity:0;width:1px;height:1px;pointer-events:none";
  inp.onchange = () => { hideMenu(); cb(inp.value.toUpperCase()); };
  other.onclick = () => inp.click();
  m.appendChild(other);
  m.appendChild(inp);
  placeMenu(x, y);
  S.menuAt = performance.now();
}

document.addEventListener("pointerdown", (e) => {
  const m = $("#menu");
  if (!m.hidden && !m.contains(e.target)) hideMenu();
}, true);

// --------------------------------------------------------- データ操作 ---
const anns = () => (S.pages[S.curPage] ||= []);
function curAnn() {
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
function pushUndo() {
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
function setDirty(v) {
  S.dirty = v;
  updateTitle();
  if (v) scheduleAutosave();
}
function updateTitle() {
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
function loadCommonToUI() {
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
function nextNumberFromUI() {
  const v = parseInt($("#vNext").value, 10);
  return Number.isFinite(v) ? v : S.nextNum;
}
function setNext(n) {
  S.nextNum = n;
  $("#vNext").value = String(n);
  requestDraw(); // 現在地に出す番号(GPS)も変わる
}

// ------------------------------------------------------------- 表示 ---
function resize() {
  const st = $("#stage");
  const w = st.clientWidth, h = st.clientHeight, dpr = window.devicePixelRatio || 1;
  cv.width = Math.max(1, Math.round(w * dpr));
  cv.height = Math.max(1, Math.round(h * dpr));
  requestDraw();
}
const stageSize = () => ({ w: $("#stage").clientWidth, h: $("#stage").clientHeight });

function fitParams() {
  if (!S.base) return null;
  const { w, h } = stageSize();
  const [x0, y0, x1, y1] = C.contentRect(S.base.W, S.base.H, S.paper);
  const z = Math.max(0.01, Math.min(w / (x1 - x0), h / (y1 - y0)) * 0.95);
  return { z, tx: (w - (x1 - x0) * z) / 2 - x0 * z, ty: (h - (y1 - y0) * z) / 2 - y0 * z };
}
function fit() {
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

// ------------------------------------------------------ 図面の読み込み ---
async function confirmDiscard() {
  if (!S.dirty) return true;
  const ans = await modal({
    title: APP, message: "変更が保存されていません。どうしますか?",
    buttons: [{ label: "保存する", value: "save", primary: true }, { label: "保存しないで続ける", value: "discard" }, { label: "キャンセル", value: "cancel" }],
  });
  if (ans === "save") return await saveAnnot();
  return ans === "discard";
}

function pickFile(input) {
  return new Promise((resolve) => {
    input.value = "";
    input.onchange = () => resolve(Array.from(input.files || []));
    input.click();
  });
}

const DRAW_EXT = ["pdf", "png", "jpg", "jpeg", "bmp", "gif", "webp", "tif", "tiff"];
const isAnnotFile = (f) => ["annot", "json"].includes(IO.extOf(f.name));
const isDrawingFile = (f) => DRAW_EXT.includes(IO.extOf(f.name)) || f.type === "application/pdf" || String(f.type || "").startsWith("image/");

/** 図面ファイル1つを読み込んで、1つの「図面」(sources の要素)にする */
async function readSource(file) {
  const ext = IO.extOf(file.name);
  if (ext === "pdf" || file.type === "application/pdf") {
    const doc = await IO.openPdf(file);
    return { name: file.name, type: "pdf", blob: file, pdf: doc, imageBase: null, pageCount: doc.numPages };
  }
  const base = await IO.openImage(file);
  return { name: file.name, type: "image", blob: file, pdf: null, imageBase: base, pageCount: 1 };
}

async function readSources(files) {
  const out = [];
  try {
    for (const f of files) {
      try { out.push(await readSource(f)); } catch (e) { throw new Error(`${f.name}: ${e && e.message ? e.message : e}`); }
    }
  } catch (e) { closeSources(out); throw e; }
  return out;
}

function closeSources(list) {
  for (const s of list) if (s.pdf && s.pdf.destroy) { try { s.pdf.destroy(); } catch (e) { /* 無視 */ } }
}

const naturalEntries = (idx, count) => Array.from({ length: count }, (_, p) => ({ s: idx, p }));

/** 図面を全部入れ替える(開き直し)。order を省くと、頭から全ページの並びになる */
function useSources(srcs, order = null) {
  cancelRegistration(true);
  stopFollow();
  S.gps = new Map(); // GPSの登録は図面ごと。開き直すと一度消え、編集ファイルを開いたときは applyAnnot で戻る
  closeSources(S.sources);
  S.sources = srcs;
  S.order = order || srcs.flatMap((s, i) => naturalEntries(i, s.pageCount));
  S.cache.clear();
}

async function getBase(g) {
  const e = S.order[g];
  const src = S.sources[e.s];
  if (src.type === "image") return src.imageBase;
  const key = `${e.s}:${e.p}`;
  if (S.cache.has(key)) return S.cache.get(key);
  const b = await IO.renderPdfPage(src.pdf, e.p);
  S.cache.set(key, b);
  while (S.cache.size > 2) S.cache.delete(S.cache.keys().next().value);
  return b;
}

async function goPage(n) {
  const tok = ++S.pageTok;
  n = Math.max(0, Math.min(pageCount() - 1, n));
  if (S.reg && S.reg.page !== n) cancelRegistration(true, "ページが変わったので、GPSの2点登録をやめました");
  status("読み込み中…");
  let base;
  try { base = await getBase(n); } catch (e) { await alertBox("ページを表示できませんでした。\n" + e.message); return; }
  if (tok !== S.pageTok) return;
  S.curPage = n;
  S.base = base;
  { const e0 = S.order[n], pr = S.gps.get(C.gpsKey(e0.s, e0.p)); if (pr && !(pr.w > 0)) { pr.w = base.W; pr.h = base.H; } } // 古い登録に、図面の大きさを補う
  S.sel = null; S.selArrow = 0;
  updatePageNav();
  $("#empty").hidden = true;
  resize();
  fit();
  refreshTable();
  updateTitle();
  renderGpsBar();
  const e = S.order[n], src = S.sources[e.s];
  let msg = src.name;
  if (src.pageCount > 1) msg += ` (${e.p + 1}/${src.pageCount}ページ)`;
  msg += `  (${base.W} × ${base.H} px)`;
  if (base.k < 1) msg += `  ※大きいため、表示用の画像は ${Math.round(base.k * 100)}% に縮小しています(座標は元の大きさのまま)`;
  status(msg);
}

/** 注記の大きさ(用紙の上での大きさ)→ 画像ピクセルの換算率。用紙なしなら 1 */
function annotK(base = S.base) { return base ? C.annotK(base.W, base.H, S.paper) : 1; }

function autoDefaults(base) {
  // 用紙があるときは「用紙の上での大きさ」(200dpi の用紙ピクセル)で、図面の大きさによらず一定。用紙なしのときは図面の大きさから決める
  const paperOn = Object.hasOwn(C.PAPERS, S.paper.size);
  const fs = paperOn ? 36 : Math.trunc(Math.min(80, Math.max(16, base.W / 80)));
  S.common.font_size = fs;
  S.common.length = fs * 3;
  S.common.width = Math.max(2, C.pyround(fs / 7));
  loadCommonToUI();
}

/** 「開く」: 図面(PDF・画像)も編集ファイル(.annot)も、ここから開く */
/** Chrome・Edge(パソコン)では、ファイルの「場所」を覚えられるので、同じファイルへ上書き保存できる(File System Access API)。iPad の Safari などは使えない */
const CAN_OVERWRITE = typeof window.showSaveFilePicker === "function" && typeof window.showOpenFilePicker === "function";
const ANNOT_TYPES = [{ description: "編集ファイル(.annot)", accept: { "application/octet-stream": [".annot"] } }];
const isAbort = (e) => !!e && e.name === "AbortError";

/** 「開く」のファイル選択。使える環境では、ファイルの場所(ハンドル)も一緒に受け取る */
async function pickOpenFiles() {
  S.pickedHandles = new Map();
  if (!CAN_OVERWRITE) return pickFile($("#fileOpen"));
  try {
    const handles = await window.showOpenFilePicker({
      multiple: true,
      types: [
        { description: "図面・編集ファイル", accept: { "application/pdf": [".pdf"], "image/*": DRAW_EXT.filter((x) => x !== "pdf").map((x) => "." + x), "application/octet-stream": [".annot", ".json"] } },
      ],
    });
    const files = [];
    for (const h of handles) { const f = await h.getFile(); S.pickedHandles.set(f, h); files.push(f); }
    return files;
  } catch (e) {
    if (isAbort(e)) return [];
    return pickFile($("#fileOpen")); // うまく使えないときは、ふつうの選択画面にする
  }
}

async function openFiles() {
  const files = await pickOpenFiles();
  if (!files.length) return;
  if (!(await confirmDiscard())) return;
  await openPicked(files);
}

async function openPicked(files) {
  if (files.some(isAnnotFile)) { await openAnnotFiles(files); return; }
  const drawings = files.filter(isDrawingFile);
  if (!drawings.length) { await alertBox("図面(PDF・画像)か、編集ファイル(.annot)を選んでください。"); return; }
  await newDrawing(drawings);
}

async function newDrawing(files) {
  files = [].concat(files);
  status("読み込み中…");
  let srcs;
  try { srcs = await readSources(files); } catch (e) { await alertBox("図面を開けませんでした。\n" + (e && e.message ? e.message : e)); return false; }
  useSources(srcs);
  S.pages = {}; S.annotName = null; S.fileHandle = null; S.undo = []; S.redo = [];
  setNext(1);
  S.common = C.defaultCommon();
  try { autoDefaults(await getBase(0)); } catch (e) { /* goPage で報告される */ }
  await goPage(0);
  setDirty(false);
  saveBlobBackup();
  return true;
}

/** 「追加」: 開いている作業の最後のページの後ろに、図面(PDF・画像)を足す。編集ファイルは足せない */
async function addFiles() {
  const files = await pickFile($("#fileOpen"));
  if (!files.length) return;
  if (!S.base) { await openPicked(files); return; }
  const drawings = files.filter((f) => !isAnnotFile(f) && isDrawingFile(f));
  const skipped = files.length - drawings.length;
  if (!drawings.length) { await alertBox("追加できるのは図面(PDF・画像)です。編集ファイル(.annot)は追加できません。"); return; }
  status("読み込み中…");
  let srcs;
  try { srcs = await readSources(drawings); } catch (e) { await alertBox("図面を追加できませんでした。\n" + (e && e.message ? e.message : e)); return; }
  pushUndo();
  const first = pageCount();
  for (const s of srcs) {
    const i = S.sources.length;
    S.sources.push(s);
    S.order.push(...naturalEntries(i, s.pageCount));
  }
  const added = pageCount() - first;
  await goPage(first);
  saveBlobBackup();
  status(`${added}ページを最後に追加しました(全 ${pageCount()} ページ)` + (skipped ? `  ※図面以外の ${skipped} 件は追加していません` : ""));
}

// ------------------------------------------------------ 編集ファイル ---
/** 保存する図面の一覧と並び。いま使っている図面だけを、使い始めた順に並べ直す */
function layoutForSave() {
  const map = new Map(), sources = [];
  const order = S.order.map((e) => {
    if (!map.has(e.s)) { map.set(e.s, sources.length); sources.push(S.sources[e.s]); }
    return [map.get(e.s), e.p];
  });
  return { sources, order, map };
}

/** GPSの登録(図面の番号:ページ)を、保存する図面の番号に直す。いま使っているページの分だけ */
function gpsForSave(map) {
  const out = {};
  for (const [k, pair] of S.gps) {
    const sp = C.parseGpsKey(k);
    if (!sp || !map.has(sp[0]) || !S.order.some((e) => e.s === sp[0] && e.p === sp[1])) continue;
    out[C.gpsKey(map.get(sp[0]), sp[1])] = pair;
  }
  return out;
}

function annotData() {
  const { sources, order, map } = layoutForSave();
  return C.buildAnnot({
    sources: sources.map((s) => ({ name: s.name, type: s.type })), order,
    curPage: S.curPage, common: S.common, nextNum: S.nextNum, paper: S.paper, pages: S.pages, gps: gpsForSave(map),
  });
}

/** 保存用: 使っている図面そのもの(Base64)も含める。これ1つで、図面を探さずに開き直せる */
async function annotDataWithDrawings() {
  const { sources } = layoutForSave();
  const data = annotData();
  for (let i = 0; i < sources.length; i++) data.sources[i].data = await IO.blobToBase64(sources[i].blob);
  return data;
}

/** 上書きする先を決める。覚えているファイルがあればそれ(書き込みの許可を確認)。なければ、保存先を選んでもらう。取り消しは null */
async function chooseSaveHandle(name, saveAs) {
  let h = saveAs ? null : S.fileHandle;
  if (h) {
    try {
      let perm = h.queryPermission ? await h.queryPermission({ mode: "readwrite" }) : "granted";
      if (perm !== "granted" && h.requestPermission) perm = await h.requestPermission({ mode: "readwrite" });
      if (perm !== "granted") h = null;
    } catch (e) { h = null; }
  }
  if (!h) h = await window.showSaveFilePicker({ suggestedName: name, types: ANNOT_TYPES });
  return h;
}

async function writeHandle(h, blob) {
  const w = await h.createWritable();
  try { await w.write(blob); } finally { await w.close(); }
}

/** 保存。Chrome・Edge は、初回に保存先を選び、2回目からは同じファイルへ上書き(「開く」で選んだ .annot も同じ)。ほかはダウンロード */
async function saveAnnot(saveAs = false) {
  if (!S.base) { await alertBox("先に図面を開いてください。"); return false; }
  const name = S.annotName || IO.stemOf(firstName()) + ".annot";
  let handle = null;
  if (CAN_OVERWRITE) {
    // 保存先の選択は、ボタンを押した直後(操作が有効なうち)に行う。図面の読み取りに時間がかかっても間に合うように
    try { handle = await chooseSaveHandle(name, saveAs); } catch (e) {
      if (isAbort(e)) { status("保存を取り消しました"); return false; }
      handle = null; // 使えないときは、ダウンロードにする
    }
  }
  status("保存中…");
  let data;
  try { data = await annotDataWithDrawings(); } catch (e) { await alertBox("保存できませんでした。\n" + (e && e.message ? e.message : e)); return false; }
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: "application/octet-stream" });
  if (handle) {
    try {
      await writeHandle(handle, blob);
    } catch (e) {
      await alertBox("保存できませんでした。\n" + (e && e.message ? e.message : e) + "\nもう一度「保存」を押して、保存先を選び直してください。");
      S.fileHandle = null;
      return false;
    }
    S.fileHandle = handle;
    S.annotName = handle.name;
    setDirty(false);
    status(`保存しました: ${handle.name}(次からは同じファイルに上書きします。別の名前にするには メニュー → 名前を付けて保存)`);
    return true;
  }
  IO.download(blob, name);
  S.annotName = name;
  setDirty(false);
  status(`編集ファイルを書き出しました: ${name}(iPadでは「ファイル」アプリのダウンロード先に入ります)`);
  return true;
}

async function openAnnotFiles(files) {
  const annotFile = files.find((f) => IO.extOf(f.name) === "annot") || files.find((f) => IO.extOf(f.name) === "json") || files[0];
  let data;
  try {
    data = JSON.parse(await annotFile.text());
    if (!data || typeof data !== "object" || !data.pages) throw new Error("編集ファイルの形式ではありません");
    if (!C.isCurrentFormat(data)) throw new Error("古い形式(version 2 以前)の編集ファイルは読み込めません");
    const bad = C.annotError(data);
    if (bad) throw new Error(bad);
  } catch (e) { await alertBox("読み込めませんでした。\n" + e.message); return; }
  const infos = data.sources;
  // 図面を含む編集ファイルは、含まれている図面をそのまま使う。含まれていないものだけ、選ばれたファイルから探す
  const picked = infos.map((si) => {
    if (!si || typeof si.data !== "string") return null;
    try { return IO.base64ToFile(si.data, wantName(si) || "drawing", si.type === "pdf" ? "application/pdf" : ""); } catch (e) { return null; }
  });
  const need = picked.map((f, i) => (f ? -1 : i)).filter((i) => i >= 0);
  if (need.length) {
    const pool = files.filter((f) => f !== annotFile && isDrawingFile(f));
    const got = await resolveSources(need.map((i) => infos[i]), pool);
    if (!got) return;
    need.forEach((i, j) => { picked[i] = got[j]; });
  }
  status("読み込み中…");
  let srcs;
  try { srcs = await readSources(picked); } catch (e) { await alertBox("図面を開けませんでした。\n" + (e && e.message ? e.message : e)); return; }
  const order = C.validPageOrder(data.page_order, srcs.map((s) => s.pageCount));
  if (!order) { closeSources(srcs); await alertBox("読み込めませんでした。\nページの並び(page_order)が正しくありません。"); return; }
  useSources(srcs, order.map(([s, p]) => ({ s, p })));
  applyAnnot(data, annotFile.name);
  S.fileHandle = S.pickedHandles.get(annotFile) || null; // 「開く」で選んだ .annot は、そのまま上書き保存できる
  await goPage(parseInt(data.current_page, 10) || 0);
  setDirty(false);
  saveBlobBackup();
  const renamed = picked.map((f, i) => [wantName(infos[i]), f.name]).filter(([w, n], i) => w && w !== n && typeof infos[i].data !== "string");
  if (renamed.length) status(`※編集ファイルの元の図面は「${renamed[0][0]}」ですが、「${renamed[0][1]}」を使っています`);
}

const wantName = (si) => IO.baseName((si && (si.rel || si.path)) || "");

/** 編集ファイルが使う図面を、選ばれたファイル(pool)から名前で探す。足りなければ選んでもらう。取り消されたら null */
async function resolveSources(infos, pool) {
  const wants = infos.map(wantName);
  const resolved = infos.map(() => null);
  const assign = () => {
    wants.forEach((w, i) => {
      if (resolved[i]) return;
      const j = pool.findIndex((f) => f.name === w);
      if (j >= 0) resolved[i] = pool.splice(j, 1)[0];
    });
    const un = resolved.map((r, i) => (r ? -1 : i)).filter((i) => i >= 0);
    if (un.length && pool.length === un.length) un.forEach((i) => { resolved[i] = pool.shift(); }); // 名前が違っても、数がぴったりなら順に使う
  };
  assign();
  while (resolved.some((r) => !r)) {
    const missing = wants.filter((w, i) => !resolved[i]);
    const got = await askDrawings(missing);
    if (!got) return null;
    pool.push(...got.filter(isDrawingFile));
    assign();
  }
  return resolved;
}

/** 編集ファイルと一緒に選ばれなかった図面を、選んでもらう(ボタンを押した操作の中でファイル選択を開く) */
function askDrawings(wants) {
  const list = wants.filter(Boolean).map((w) => "・" + w).join("\n");
  return new Promise((resolve) => {
    modal({
      title: "元の図面を選んでください",
      message: list ? `この編集ファイルの図面は次のとおりです。\n${list}\n同じ図面ファイルを選んでください(複数選べます)。` : "この編集ファイルに合う図面(PDF・画像)を選んでください。",
      buttons: [
        { label: "図面を選ぶ", primary: true, keepOpen: true, onClick: async () => {
          const f = await pickFile($("#fileOpen"));
          if (f.length) { $("#modalBack").hidden = true; resolve(f); }
        } },
        { label: "キャンセル", value: null },
      ],
    }).then((v) => { if (v === null) resolve(null); });
  });
}

function applyAnnot(data, annotName) {
  const { pages, common } = C.migrateLoaded(data);
  C.ensureAnnExtras(pages);
  S.pages = pages; S.common = common;
  S.gps = new Map();
  if (data.gps && typeof data.gps === "object" && !Array.isArray(data.gps)) {
    for (const [k, raw] of Object.entries(data.gps)) {
      const sp = C.parseGpsKey(k);
      if (!sp || !S.order.some((e) => e.s === sp[0] && e.p === sp[1])) continue;
      const pair = C.cleanGpsPair(raw);
      if (pair) S.gps.set(C.gpsKey(sp[0], sp[1]), pair);
    }
  }
  setNext(parseInt(data.next_num, 10) || 1);
  const pp = data.paper || {};
  if (pp.size === C.NO_PAPER || Object.hasOwn(C.PAPERS, pp.size)) S.paper.size = pp.size;
  if (C.ORIENTS.includes(pp.orient)) S.paper.orient = pp.orient;
  if (C.MARGINS.includes(String(pp.margin))) S.paper.margin = String(pp.margin);
  if (C.DPIS.includes(String(pp.dpi))) S.paper.dpi = String(pp.dpi);
  S.annotName = annotName;
  S.fileHandle = null;
  S.undo = []; S.redo = [];
  loadCommonToUI();
}

// ------------------------------------------------ 一時保存(自動バックアップ) ---
// このタブを見分ける印。タブやアプリを閉じると消える(再読み込みでは残る)。
// 一時保存はこの印ごとに分けて持つ。開いているタブは印の名前でロック(Web Locks)を持ち続けるので、
// ロックが無い印の一時保存は「閉じたタブの分」とわかる。次にアプリを開いたときに捨てる。
const SID_KEY = "npa-sid";
const LOCK_PREFIX = "npa-tab:";
/** 印のロックを取って持ち続ける。ほかのタブが持っていれば false */
function holdLock(sid) {
  return new Promise((resolve) => {
    navigator.locks.request(LOCK_PREFIX + sid, { ifAvailable: true }, (lock) => {
      resolve(!!lock);
      return lock ? new Promise(() => {}) : undefined;
    }).catch(() => resolve(true));
  });
}
async function claimSession() {
  let sid = null;
  try { sid = sessionStorage.getItem(SID_KEY); } catch (e) { /* 使えない環境では毎回新しい印 */ }
  if (navigator.locks) {
    let held = false;
    if (sid) {
      // 再読み込みの直後は、前の画面のロックがまだ残っていることがあるので、少し待って取り直す
      for (let i = 0; i < 6 && !held; i++) {
        if (i) await new Promise((r) => setTimeout(r, 200));
        held = await holdLock(sid);
      }
    }
    if (!held) { sid = C.newId(); await holdLock(sid); } // 初回、または「タブを複製」した側
  } else if (!sid) sid = C.newId();
  try { sessionStorage.setItem(SID_KEY, sid); } catch (e) { /* 同上 */ }
  return sid;
}
const sessionReady = claimSession();

/** 閉じたタブの一時保存を捨てる。分ける前の形式(meta / blobs / blob)は、このタブの分なら引き継ぐ */
async function cleanupBackups() {
  const sid = await sessionReady;
  const old = await IO.idbGet("meta");
  if (old && old.sid === sid) {
    let blobs = await IO.idbGet("blobs");
    if (!blobs) { // 図面が1つだった頃の保存形式
      const one = await IO.idbGet("blob");
      if (one && old.srcName) blobs = [{ name: old.srcName, blob: one }];
    }
    if (blobs) await IO.idbSet("blobs:" + sid, blobs);
    await IO.idbSet("meta:" + sid, old);
  }
  const alive = new Set([sid]);
  if (navigator.locks) {
    for (const l of (await navigator.locks.query()).held || []) if (l.name.startsWith(LOCK_PREFIX)) alive.add(l.name.slice(LOCK_PREFIX.length));
  }
  for (const k of await IO.idbKeys()) {
    const m = /^(?:meta|blobs):(.+)$/.exec(k);
    if (["meta", "blobs", "blob"].includes(k) || (m && !alive.has(m[1]))) await IO.idbDelete(k);
  }
}
let cleanupDone = null;
const cleanupOnce = () => (cleanupDone ||= cleanupBackups().catch(() => {}));

const BACKUP_FAILED = "※作業の自動バックアップができませんでした(再読み込みすると戻せません)。「保存」でファイルに残してください";
let autosaveTimer = null;
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(async () => {
    if (!S.base) return;
    try {
      const sid = await sessionReady;
      await cleanupOnce();
      await IO.idbSet("meta:" + sid, { annot: annotData(), annotName: S.annotName, savedAt: Date.now() });
      S.savedBackup = true;
    } catch (e) { status(BACKUP_FAILED); }
  }, 1500);
}
async function saveBlobBackup() {
  const list = S.sources.map((s) => ({ name: s.name, blob: s.blob }));
  try {
    const sid = await sessionReady;
    await cleanupOnce();
    await IO.idbSet("blobs:" + sid, list);
  } catch (e) { status(BACKUP_FAILED); }
  scheduleAutosave();
}
async function checkBackup() {
  try {
    await cleanupOnce();
    const sid = await sessionReady;
    const meta = await IO.idbGet("meta:" + sid);
    const blobs = await IO.idbGet("blobs:" + sid);
    if (meta && blobs && blobs.length) {
      $("#btnRestore2").hidden = false;
      return { meta, blobs };
    }
  } catch (e) { /* なし */ }
  return null;
}
async function restoreBackup() {
  const b = await checkBackup();
  if (!b) { await alertBox("復元できる作業が見つかりません。"); return; }
  if (!(await confirmDiscard())) return;
  const data = b.meta.annot;
  if (!C.isCurrentFormat(data)) { await alertBox("前回の作業は古い形式で一時保存されているため、復元できません。"); return; }
  const pool = b.blobs.map((x) => new File([x.blob], x.name, { type: x.blob.type }));
  const picked = data.sources.map((si) => {
    const j = pool.findIndex((f) => f.name === wantName(si));
    return j >= 0 ? pool.splice(j, 1)[0] : null;
  });
  if (picked.some((f) => !f)) { await alertBox("一時保存した図面が見つかりません。"); return; }
  status("読み込み中…");
  let srcs;
  try { srcs = await readSources(picked); } catch (e) { await alertBox("図面を開けませんでした。\n" + e.message); return; }
  const order = C.validPageOrder(data.page_order, srcs.map((s) => s.pageCount));
  if (!order) { closeSources(srcs); await alertBox("一時保存したページの並びが正しくないため、復元できません。"); return; }
  useSources(srcs, order.map(([s, p]) => ({ s, p })));
  applyAnnot(data, b.meta.annotName);
  await goPage(parseInt(data.current_page, 10) || 0);
  setDirty(true);
  status("前回の作業を復元しました(まだファイルには保存していません。「保存」で書き出してください)");
}

// ----------------------------------------------------------- 書き出し ---
async function renderExport(pageIdx) {
  const base = pageIdx === S.curPage ? S.base : await getBase(pageIdx);
  const plan = C.planExport(base.W, base.H, S.paper);
  const c = document.createElement("canvas");
  c.width = plan.outW; c.height = plan.outH;
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.fillStyle = "#FFFFFF";
  g.fillRect(0, 0, c.width, c.height);
  if (plan.kind === "paper") {
    g.drawImage(base.raster, plan.ox, plan.oy, Math.max(1, Math.round(base.W * plan.scale)), Math.max(1, Math.round(base.H * plan.scale)));
  } else {
    g.drawImage(base.raster, 0, 0, plan.outW, plan.outH);
  }
  for (const a of S.pages[pageIdx] || []) {
    if (C.isPlaced(a)) drawAnnotation(g, C.scaleAnn(a, plan.scale, plan.ox, plan.oy, plan.scale * annotK(base)));
  }
  const blob = await new Promise((res) => c.toBlob(res, "image/png"));
  if (!blob) throw new Error("画像を作れませんでした(大きすぎる可能性があります。dpiを下げてください)");
  const bytes = C.pngWithDpi(new Uint8Array(await blob.arrayBuffer()), plan.dpi);
  return { bytes, plan, w: plan.outW, h: plan.outH };
}

/** 書き出す画像のファイル名: 番号配置_作成日_ページ番号.png(例 番号配置_20261211_p1.png) */
function pageFileName(pageIdx) {
  return `番号配置_${photoStamp().slice(0, 8)}_p${pageIdx + 1}.png`;
}

function exportNote(plan) {
  if (!plan.reduced) return "";
  if (plan.kind === "paper") return `  ※大きすぎるため、解像度を ${plan.requestedDpi}dpi から ${plan.dpi}dpi に下げました`;
  return "  ※大きすぎるため、書き出しの大きさを縮小しました";
}

async function exportPng(share) {
  if (!S.base) return;
  status("書き出し中…");
  try {
    const r = await renderExport(S.curPage);
    const fname = pageFileName(S.curPage);
    const res = await IO.deliver(new Blob([r.bytes], { type: "image/png" }), fname, { share });
    status(res === "cancel" ? "書き出しをやめました" : `書き出しました: ${fname} (${r.w}×${r.h} px)${exportNote(r.plan)}`);
  } catch (e) { await alertBox("書き出せませんでした。\n" + e.message); }
}

/** 全ページをPNGにして [{name, bytes}] で返す(進み具合は状態表示に出す) */
async function renderAllPages(prefix = "") {
  const files = [];
  let note = "";
  const stem = IO.stemOf(firstName());
  const total = pageCount();
  for (let p = 0; p < total; p++) {
    status(`書き出し中… ${p + 1} / ${total}`);
    const r = await renderExport(p);
    files.push({ name: `${prefix}${pageFileName(p)}`, bytes: r.bytes });
    note = exportNote(r.plan) || note;
  }
  return { files, note, stem, total };
}

/** 全ページ出力: 全ページのPNGをZIPにまとめる */
async function exportAll() {
  if (!S.base) return;
  try {
    const { files, note, stem, total } = await renderAllPages();
    const res = await IO.deliver(IO.buildZip(files), `番号配置_${photoStamp().slice(0, 8)}.zip`, { share: IO.isTouchDevice() });
    status(res === "cancel" ? "書き出しをやめました" : `${total}ページをZIPで書き出しました${note}`);
  } catch (e) { await alertBox("書き出せませんでした。\n" + e.message); }
}

/** 全ページ+撮影画像出力: 全ページのPNG(「全ページ」フォルダ)と、撮影した写真(「撮影画像」フォルダ)を1つのZIPにまとめる */
async function exportAllWithPhotos() {
  if (!S.base) { status("先に図面を開いてください"); return; }
  try {
    const { files, note, stem, total } = await renderAllPages("全ページ/");
    status("写真を集めています…");
    const photos = (await IO.idbList("photo:")).sort((p, q) => (p.name < q.name ? -1 : 1));
    for (const ph of photos) files.push({ name: `撮影画像/${ph.name}`, bytes: new Uint8Array(await ph.blob.arrayBuffer()) });
    const res = await IO.deliver(IO.buildZip(files), `番号配置_${photoStamp().slice(0, 8)}.zip`, { share: IO.isTouchDevice() });
    status(res === "cancel" ? "書き出しをやめました" : `${total}ページと写真${photos.length}枚をZIPで書き出しました${photos.length ? "" : "(撮影した写真はありませんでした)"}${note}`);
  } catch (e) { await alertBox("書き出せませんでした。\n" + e.message); }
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
function select(idx, arrow = 0) {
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

function deleteSelected() {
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

function addArrow() {
  const a = curAnn();
  if (!a || !C.isPlaced(a)) { alertBox("配置済みの注記を選んでから実行してください。"); return; }
  const angles = (a.arrow ? [a.angle] : []).concat(a.extra.map((e) => e.angle));
  pushUndo();
  a.extra.push(C.makeArrow(S.common, C.freeAngle(angles)));
  S.selArrow = a.extra.length;
  refreshTable(); requestDraw();
  status(`矢印を追加しました(矢印${S.selArrow + 1})。先端の●をドラッグして向きを変えられます`);
}

function insertRowBelow() {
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

// -------------------------------------------------------- 注記一覧(表) ---
function allRows() {
  const rows = [];
  for (const pg of Object.keys(S.pages).map(Number).sort((a, b) => a - b)) S.pages[pg].forEach((a, i) => rows.push({ pg, idx: i, a }));
  return rows;
}

const FIX1 = C.TREE_COLS[0][3];

// 撮影した写真の数(注記ごと)。写真は端末内のDBにあるので、数えて覚えておき、変わったら表を描き直す
const photoCounts = new Map();
async function loadPhotoCounts() {
  try {
    const m = new Map();
    for (const ph of await IO.idbList("photo:")) if (ph.aid) m.set(ph.aid, (m.get(ph.aid) || 0) + 1);
    const same = m.size === photoCounts.size && [...m].every(([k, v]) => photoCounts.get(k) === v);
    if (same) return;
    photoCounts.clear(); for (const [k, v] of m) photoCounts.set(k, v);
    refreshTable();
  } catch (e) { /* 数えられなくても作業は止めない */ }
}

function refreshTable() {
  cancelEdit();
  for (const r of allRows()) { if (!r.a.id) r.a.id = C.newId(); if (typeof r.a.memo !== "string") r.a.memo = ""; }
  schedulePhotoSync();
  const info = C.analyzeNumbers(S.pages);
  $("#summary").textContent = C.summaryText(info);
  const cols = C.TREE_COLS;
  const total = cols.reduce((s, c) => s + c[3], 0);
  let html = `<colgroup>${cols.map((c) => `<col style="width:${c[3]}px">`).join("")}</colgroup><thead><tr>`;
  cols.forEach((c, i) => {
    const cls = i === 0 ? "fix1" : "";
    if (c[0] === "num") html += `<th class="${cls}"><button class="sortbtn" id="sortBtn">番号<br>${SORT_MARK[S.sortMode]}</button></th>`;
    else html += `<th class="${cls}">${c[1]}${c[2] ? "<br>" + c[2] : ""}</th>`;
  });
  html += "</tr></thead><tbody>";
  for (const r of C.sortRows(allRows(), S.sortMode)) {
    const a = r.a;
    let status_ = "", cls = "";
    if (!C.isPlaced(a)) { status_ = "未配置"; cls = "unplaced"; }
    else if (info.dup_rows.has(`${r.pg}:${r.idx}`)) { status_ = "重複"; cls = "dup"; }
    html += rowHtml(`${r.pg}:${r.idx}`, C.tableRowValues(r.pg, a, status_).concat(C.tableFontValues(a)), cls, a.memo || "", photoCounts.get(a.id) || "");
    (a.extra || []).forEach((e, k) => { html += rowHtml(`${r.pg}:${r.idx}:${k + 1}`, C.tableChildValues(r.pg, e, k + 1).concat(["", ""]), "child"); });
  }
  html += "</tbody>";
  const tbl = $("#tbl");
  tbl.style.width = total + "px";
  tbl.innerHTML = html;
  $("#sortBtn").onclick = () => { S.sortMode = (S.sortMode + 1) % 3; refreshTable(); };
  syncTableSel();
  updateTitle();
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}
function rowHtml(iid, vals, cls, memo = null, photos = "") {
  let h = `<tr data-iid="${iid}" class="${cls}">`;
  let j = 0;
  C.TREE_COLS.forEach((c, i) => {
    const fix = i === 0 ? "fix1" : "";
    if (c[0] === "memo") {
      if (memo === null) h += `<td data-c="memo"></td>`;
      else h += `<td data-c="memo" class="memocell"><button class="memobtn${memo ? " on" : ""}" title="${esc(memo || "メモを入力")}">${memo ? "📝" : "＋"}</button></td>`;
      return;
    }
    if (c[0] === "ph") { h += `<td data-c="ph">${photos}</td>`; return; }
    h += `<td data-c="${c[0]}" class="${fix}">${esc(vals[j++])}</td>`;
  });
  return h + "</tr>";
}

function iidOfSel() {
  if (S.sel == null) return null;
  let iid = `${S.curPage}:${S.sel}`;
  if (S.selArrow) iid += `:${S.selArrow}`;
  if (!$(`#tbl tr[data-iid="${iid}"]`)) iid = `${S.curPage}:${S.sel}`;
  return iid;
}
function syncTableSel() {
  document.querySelectorAll("#tbl tr.selrow").forEach((r) => r.classList.remove("selrow"));
  const iid = iidOfSel();
  if (!iid) return;
  const tr = $(`#tbl tr[data-iid="${iid}"]`);
  if (!tr) return;
  tr.classList.add("selrow");
  const wrap = $("#tableWrap");
  const top = tr.offsetTop, bottom = top + tr.offsetHeight;
  if (top < wrap.scrollTop + 40) wrap.scrollTop = Math.max(0, top - 40);
  else if (bottom > wrap.scrollTop + wrap.clientHeight) wrap.scrollTop = bottom - wrap.clientHeight;
}

const parseIid = (iid) => { const p = iid.split(":").map(Number); return { pg: p[0], idx: p[1], k: p[2] || 0 }; };

async function selectRow(pg, idx, k = 0) {
  if (!S.base) return;
  if (pg !== S.curPage) await goPage(pg);
  S.sel = idx; S.selArrow = k;
  requestDraw();
  syncTableSel();
  const a = curAnn();
  if (a && !C.isPlaced(a)) status("未配置の行です。番号を入力して(空なら自動採番)、図面をダブルタップすると配置されます");
}

function cancelEdit() {
  S.editing = null;
}

function onTableClick(e) {
  if (S.rowLPFired) { S.rowLPFired = false; return; }
  const td = e.target.closest("td[data-c]");
  if (!td) return;
  const tr = td.parentElement;
  const iid = tr.dataset.iid, cid = td.dataset.c;
  const { pg, idx, k } = parseIid(iid);
  const wasSel = tr.classList.contains("selrow");
  (async () => {
    await selectRow(pg, idx, k);
    const a = curAnn();
    if (!a) return;
    if (cid === "memo") { if (k === 0) editMemo(a); return; }
    if (k >= 1) {
      if (cid === "com" && k <= a.extra.length) toggleArrowCommon(a.extra[k - 1]);
      else if (wasSel) tableEdit(iid, cid, td);
      return;
    }
    if (cid === "com") toggleCommon(a);
    else if (cid === "bd") tableEdit(iid, cid, td); // 太字は、選んでいなくても1回のタップで切り替える
    else if (cid === "arw" && C.isPlaced(a)) {
      pushUndo(); a.arrow = !a.arrow; refreshTable(); requestDraw();
    } else if (wasSel) tableEdit(iid, cid, td);
  })();
}

function onTableDbl(e) {
  const td = e.target.closest("td[data-c]");
  if (!td) return;
  const tr = td.parentElement;
  tableEdit(tr.dataset.iid, td.dataset.c, td);
}

function toggleCommon(a) {
  pushUndo();
  a.common = !a.common;
  if (a.common) for (const k of C.COMMON_KEYS) a[k] = S.common[k]; // 共通に戻すと、共通値に揃う
  refreshTable(); requestDraw();
  status("共通 " + (a.common ? "ON: 共通ステータスの値に揃えました" : "OFF: 一律更新の対象から外れ、個別に編集できます"));
}
function toggleArrowCommon(e) {
  pushUndo();
  e.common = !e.common;
  if (e.common) for (const k of C.ARROW_KEYS) e[k] = S.common[k];
  refreshTable(); requestDraw();
  status("矢印の共通 " + (e.common ? "ON: 共通ステータスの長さ・太さ・色に揃えました" : "OFF: 一律更新の対象から外れ、個別に編集できます"));
}

const NEED_OFF = "共通がONのため編集できません。「共通」列をタップしてOFFにしてください";

function tableEdit(iid, cid, td) {
  const { pg, idx, k } = parseIid(iid);
  const a = (S.pages[pg] || [])[idx];
  if (!a) return;
  const r = td.getBoundingClientRect();
  if (k >= 1) { // 子行(2本目以降の矢印): 長さ・太さ・色は共通OFFのときだけ、角度はいつでも編集できる
    const e = a.extra[k - 1];
    if (!e) return;
    if (["ln", "wd", "ca"].includes(cid) && e.common) status(NEED_OFF);
    else if (cid === "ca") showPalette(r.left, r.bottom + 2, e.c_arrow, (hx) => setArrowColor(e, hx));
    else if (["ln", "wd", "ang"].includes(cid)) startEdit(td, pg, idx, cid, k);
    return;
  }
  if (["com", "arw", "pg", "st"].includes(cid)) return;
  if (cid in C.COMMON_CELLS && a.common) { status(NEED_OFF); return; }
  if (cid === "ang" && !C.isPlaced(a)) return;
  if (cid === "bd") { pushUndo(); a.bold = a.bold === false; refreshTable(); requestDraw(); return; }
  if (cid === "fn") {
    showMenu(C.FONT_LIST.map(([key, name]) => ({ label: (a.font === key ? "✓ " : "") + name, action: () => { if (a.font === key) return; pushUndo(); a.font = key; refreshTable(); requestDraw(); } })), r.left, r.bottom + 2);
    return;
  }
  if (["ct", "cc", "ca"].includes(cid)) {
    const key = C.COMMON_CELLS[cid];
    showPalette(r.left, r.bottom + 2, a[key], (hx) => setColorValue(a, key, hx));
    return;
  }
  startEdit(td, pg, idx, cid, 0);
}

function startEdit(td, pg, idx, cid, k) {
  const key = `${pg}:${idx}:${k}:${cid}`;
  if (S.editing === key) return;
  S.editing = key;
  const cur = td.textContent;
  td.textContent = "";
  const inp = document.createElement("input");
  inp.type = "text";
  inp.className = "cell-edit";
  inp.value = cur;
  inp.inputMode = cid === "num" ? "text" : "decimal";
  td.appendChild(inp);
  inp.focus();
  inp.select();
  let done = false;
  const commit = () => {
    if (done) return;
    done = true;
    S.editing = null;
    setCell(pg, idx, cid, inp.value, k);
    refreshTable();
  };
  inp.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") { ev.preventDefault(); commit(); }
    else if (ev.key === "Escape") { done = true; S.editing = null; refreshTable(); }
  });
  inp.addEventListener("blur", commit);
}

function setCell(pg, idx, cid, text, k = 0) {
  const a = (S.pages[pg] || [])[idx];
  if (!a) return;
  text = text.trim();
  const num = (s) => { const v = Number(s); return s !== "" && Number.isFinite(v) ? v : NaN; };
  if (k >= 1) {
    const e = a.extra[k - 1];
    if (!e) return;
    let key, v;
    if (cid === "ang") { key = "angle"; v = ((num(text) % 360) + 360) % 360; }
    else if ((cid === "ln" || cid === "wd") && !e.common) {
      key = C.COMMON_CELLS[cid];
      const [lo, hi] = C.CLAMPS[key];
      v = Math.min(hi, Math.max(lo, num(text)));
    } else return;
    if (!Number.isFinite(v) || v === e[key]) return;
    pushUndo();
    e[key] = v;
    requestDraw();
    return;
  }
  if (cid === "num") {
    if (text === String(a.num)) return;
    pushUndo();
    a.num = text;
  } else if (cid === "ang") {
    const v = ((num(text) % 360) + 360) % 360;
    if (!Number.isFinite(v) || v === a.angle) return;
    pushUndo();
    a.angle = v;
  } else if (cid === "fs" || cid === "ln" || cid === "wd") {
    const key = C.COMMON_CELLS[cid];
    if (a.common) return;
    const [lo, hi] = C.CLAMPS[key];
    const v = Math.min(hi, Math.max(lo, num(text)));
    if (!Number.isFinite(v) || v === a[key]) return;
    pushUndo();
    a[key] = v;
  } else return;
  requestDraw();
}

function setArrowColor(e, hx) {
  if (e.common || e.c_arrow.toLowerCase() === hx.toLowerCase()) return;
  pushUndo(); e.c_arrow = hx; refreshTable(); requestDraw();
}
function setColorValue(a, key, hx) {
  if (a.common || a[key].toLowerCase() === hx.toLowerCase()) return;
  pushUndo(); a[key] = hx; refreshTable(); requestDraw();
}

function rowMenu(tr, x, y) {
  const { pg, idx, k } = parseIid(tr.dataset.iid);
  selectRow(pg, idx, k).then(() => {
    const a = curAnn();
    const items = [];
    if (a && C.isPlaced(a)) items.push({ label: "矢印を追加", action: addArrow });
    items.push({ label: "下に行を挿入", action: insertRowBelow });
    items.push({ label: k >= 1 ? "この矢印を削除" : "この行を削除", action: deleteSelected });
    showMenu(items, x + 6, y + 6);
  });
}

(() => {
  const tbl = $("#tbl");
  tbl.addEventListener("click", onTableClick);
  tbl.addEventListener("dblclick", onTableDbl);
  tbl.addEventListener("contextmenu", (e) => {
    const tr = e.target.closest("tr[data-iid]");
    e.preventDefault();
    if (!tr || performance.now() - S.menuAt < 800) return;
    rowMenu(tr, e.clientX, e.clientY);
  });
  tbl.addEventListener("pointerdown", (e) => {
    S.rowLPFired = false;
    const tr = e.target.closest("tr[data-iid]");
    if (!tr || e.pointerType === "mouse") return;
    if (S.rowLP) clearTimeout(S.rowLP.timer);
    S.rowLP = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { S.rowLPFired = true; S.rowLP = null; rowMenu(tr, e.clientX, e.clientY); }, LONG_PRESS_MS) };
  });
  const stop = () => { if (S.rowLP) { clearTimeout(S.rowLP.timer); S.rowLP = null; } };
  tbl.addEventListener("pointermove", (e) => { if (S.rowLP && Math.hypot(e.clientX - S.rowLP.x, e.clientY - S.rowLP.y) > 8) stop(); });
  tbl.addEventListener("pointerup", stop);
  tbl.addEventListener("pointercancel", stop);
  $("#tableWrap").addEventListener("scroll", stop, { passive: true });
})();

// 表と図面の境界をドラッグして、表の幅(縦持ちのときは高さ)を変える
(() => {
  const sash = $("#sash"), panel = $("#panel");
  const mq = window.matchMedia("(orientation: portrait)");
  let st = null;
  sash.addEventListener("pointerdown", (e) => {
    sash.setPointerCapture(e.pointerId);
    st = { x: e.clientX, y: e.clientY, w: panel.offsetWidth, h: panel.offsetHeight, portrait: mq.matches };
  });
  sash.addEventListener("pointermove", (e) => {
    if (!st) return;
    if (st.portrait) {
      const h = Math.max(160, Math.min(window.innerHeight - 260, st.h - (e.clientY - st.y)));
      panel.style.flexBasis = h + "px"; panel.style.height = h + "px";
    } else {
      const w = Math.max(240, Math.min(window.innerWidth - 300, st.w - (e.clientX - st.x)));
      panel.style.flexBasis = w + "px"; panel.style.width = w + "px";
    }
    resize();
  });
  const end = () => { st = null; };
  sash.addEventListener("pointerup", end);
  sash.addEventListener("pointercancel", end);
  // 向きが変わったら、ドラッグで付けた寸法を捨てて向きごとの既定に戻す
  const reset = () => { panel.style.flexBasis = ""; panel.style.width = ""; panel.style.height = ""; };
  (mq.addEventListener ? mq.addEventListener("change", reset) : mq.addListener(reset));
})();

// ------------------------------------------------------ 表の表示・非表示 ---
function setTableVisible(v) {
  const before = stageSize();
  const f = fitParams();
  const wasFit = !!f && Math.abs(S.view.z - f.z) < 1e-6 && Math.abs(S.view.tx - f.tx) < 0.5 && Math.abs(S.view.ty - f.ty) < 0.5;
  S.showTable = v;
  $("#panel").hidden = !v;
  $("#sash").hidden = !v;
  $("#btnTblOpen").hidden = v;
  cancelEdit();
  resize();
  if (S.base) {
    if (wasFit) fit(); // 全体表示のままなら、広がった分に合わせて全体を表示し直す
    else { // 拡大・移動中なら、いま見ている中心を保つ
      const now = stageSize();
      S.view.tx += (now.w - before.w) / 2;
      S.view.ty += (now.h - before.h) / 2;
      requestDraw();
    }
  }
  placeGpsBar();
  status(v ? "表を表示しました" : "表を隠しました(図面が広く表示されます。メニュー行の「表」で戻せます)");
}

/** 表を、メニュー行の「表」ボタンへ縮めて閉じる/ボタンから広げて開く(アニメーション付き) */
function toggleTableAnimated(v) {
  const panel = $("#panel"), btn = $("#btnTblOpen");
  if (panel.dataset.anim) return;
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const xf = (a, b) => `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.width / a.width}, ${b.height / a.height})`;
  if (!v) {
    if (!S.showTable) return;
    const a = panel.getBoundingClientRect();
    btn.hidden = false;
    const b = btn.getBoundingClientRect();
    if (reduce || !panel.animate || !a.width) { setTableVisible(false); return; }
    panel.dataset.anim = "1";
    btn.style.opacity = "0";
    panel.style.transformOrigin = "0 0";
    const an = panel.animate([{ transform: "none", opacity: 1 }, { transform: xf(a, b), opacity: 0.15 }], { duration: 240, easing: "ease-in" });
    an.onfinish = an.oncancel = () => { delete panel.dataset.anim; panel.style.transformOrigin = ""; btn.style.opacity = ""; setTableVisible(false); };
  } else {
    if (S.showTable) return;
    const b = btn.getBoundingClientRect();
    setTableVisible(true);
    const a = panel.getBoundingClientRect();
    if (reduce || !panel.animate || !a.width) return;
    panel.dataset.anim = "1";
    panel.style.transformOrigin = "0 0";
    const an = panel.animate([{ transform: xf(a, b), opacity: 0.15 }, { transform: "none", opacity: 1 }], { duration: 240, easing: "ease-out" });
    an.onfinish = an.oncancel = () => { delete panel.dataset.anim; panel.style.transformOrigin = ""; };
  }
}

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

// ------------------------------------------------------------ カメラ起動 ---
/** 番号ごとのメモを入力する窓。ファイル名に使えない文字は入力した時点で取り除く */
async function editMemo(a) {
  const body = document.createElement("div");
  const note = document.createElement("p");
  note.textContent = `番号「${String(a.num).trim() || "(未入力)"}」のメモです。この番号の写真のファイル名にも入ります(${C.MEMO_MAX}文字まで)。`;
  const inp = document.createElement("input");
  inp.type = "text"; inp.className = "memo-input"; inp.value = a.memo || ""; inp.maxLength = C.MEMO_MAX * 2;
  inp.setAttribute("enterkeyhint", "done");
  const warn = document.createElement("p"); warn.className = "memo-warn";
  inp.addEventListener("input", () => {
    const { removed } = C.sanitizeMemo(inp.value);
    // 入力中は前後の空白を残したまま、使えない文字だけ弾く
    const kept = inp.value.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "");
    if (kept !== inp.value) inp.value = kept;
    const chars = Array.from(inp.value);
    if (chars.length > C.MEMO_MAX) inp.value = chars.slice(0, C.MEMO_MAX).join("");
    warn.textContent = removed ? "使えない文字( \\ / : * ? \" < > | )は入力できません" : (chars.length >= C.MEMO_MAX ? `${C.MEMO_MAX}文字までです` : "");
  });
  body.append(note, inp, warn);
  setTimeout(() => { inp.focus(); inp.select(); }, 30);
  const r = await modal({
    title: "メモ", body, row: true,
    buttons: [
      { label: "キャンセル", value: "cancel" },
      { label: "消す", value: "clear", danger: true },
      { label: "OK", value: "ok", primary: true },
    ],
  });
  if (r === "cancel") return;
  const text = r === "clear" ? "" : C.sanitizeMemo(inp.value).text;
  if (text === (a.memo || "")) return;
  pushUndo();
  a.memo = text;
  refreshTable();
  status(text ? "メモを入れました" : "メモを消しました");
}

const pad2 = (n) => String(n).padStart(2, "0");
function photoStamp(d = new Date()) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}
function photoExt(file) {
  const m = { "image/jpeg": "jpg", "image/png": "png", "image/heic": "heic", "image/heif": "heif", "image/webp": "webp" }[file.type];
  return m || IO.extOf(file.name) || "jpg";
}
/** 写真のファイル名: 日付+時刻+番号(+メモ)(例 20261129_121530_番号12_入口.jpg) */
function photoBase(num, memo, stamp) {
  const safe = String(num).trim().replace(/[\\/:*?"<>|\s]+/g, "_");
  const m = C.sanitizeMemo(memo).text.replace(/\s+/g, "_");
  return `${stamp}_番号${safe}${m ? "_" + m : ""}`;
}
function photoName(num, file, d = new Date(), memo = "") {
  return `${photoBase(num, memo, photoStamp(d))}.${photoExt(file)}`;
}

/** この番号の写真を撮る(カメラを開く)。ボタンを押した操作の中で呼ぶこと */
function startShoot(a) {
  if (!a.id) a.id = C.newId();
  S.shootNum = String(a.num);
  S.shootId = a.id;
  S.shootMemo = a.memo || "";
  $("#filePhoto").value = "";
  $("#filePhoto").click();
}

/** 選んでいる番号の写真を撮る。カメラを開けたら true */
function shoot() {
  if (!S.base) { alertBox("先に図面を開いてください。"); return false; }
  const a = curAnn();
  if (!a || !String(a.num).trim()) { alertBox("先に、図面か表で番号を選んでください。\n選んだ番号の写真として保存します。"); return false; }
  startShoot(a);
  return true;
}

async function onPhotoTaken(file) {
  if (!file) return;
  const num = S.shootNum;
  if (num == null) return;
  const d = new Date();
  const stamp = photoStamp(d), ext = photoExt(file);
  const base = photoBase(num, S.shootMemo, stamp);
  let name = `${base}.${ext}`, n = 1;
  const exists = async (nm) => (await IO.idbList("photo:")).some((v) => v.name === nm);
  try {
    while (await exists(name)) { n++; name = `${base}-${n}.${ext}`; }
    await IO.idbSet("photo:" + name, { name, num, memo: S.shootMemo, aid: S.shootId, stamp, t: d.getTime(), blob: file });
  } catch (e) { await alertBox("写真を保存できませんでした。\n" + (e && e.message ? e.message : e)); return; }
  loadPhotoCounts();
  status(`写真を保存しました: ${name}(メニュー → 写真を確認)`);
}

// ------------------------------------------------------------------ GPS ---
// 図面の2点に緯度経度を対応づけ(登録)、現在地に「次の番号」を出す。登録は図面のページごとで、編集ファイルに保存する。
// 数式(緯度経度 ⇄ 図面の座標、向き)は core.js にある。ここは画面と、端末の位置・コンパスの扱い。
const GPS_PREF_KEY = "npa-gps-on";
const GPS_SAMPLE_MS = 10000; // 登録のとき、位置を集める時間
const GPS_WALK_SPEED = 0.8; // m/s。これ以上で動いているときは、進む向き(GPSの方位)を使う
const GPS_POS_SMOOTH = 0.6; // 現在地のなめらかさ(1に近いほど、すぐ追いつく)
const compass = { listening: false, asking: false, heading: null, t: 0 };

function loadGpsPref() {
  try { return localStorage.getItem(GPS_PREF_KEY) === "1"; } catch (e) { return false; }
}

/** メニュー「GPS機能を使用する」。OFF にすると、GPSボタンごと消える(2点の登録は残り、保存もされる) */
function setGpsEnabled(v, quiet = false) {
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
function curGpsMap() {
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
function stopFollow() {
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
function gpsGhost() {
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
function gpsGrab(g) {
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

function onShutter() {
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
function placeGpsBar() {
  const bar = $("#gpsBar"), panel = $("#panel");
  if (S.showTable) { if (bar.parentElement !== panel) panel.prepend(bar); }
  else if (bar.parentElement !== $("#stage")) $("#stage").appendChild(bar);
  bar.classList.toggle("floating", !S.showTable);
}
function renderGpsBar() {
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
function updateGpsInfo() {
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
function onGpsBarClick(e) {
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
function cancelRegistration(quiet = false, msg = "") {
  const r = S.reg;
  if (!r) return;
  if (r.cancelSample) r.cancelSample();
  S.reg = null;
  renderGpsBar(); requestDraw();
  if (msg) status(msg); else if (!quiet) status("GPSの2点登録をやめました");
}
/** 登録中の、図面のタップ(位置を選ぶ) */
function regTap(ix, iy) {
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
async function onGpsButton() {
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
function drawGpsOverlay(z, K) {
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

// 表の番号・メモを変えたら、アプリ内にある写真のファイル名も付け直す(注記の印 aid で結びつける)
let photoSyncTimer = null, photoSyncBusy = false, photoSyncAgain = false;
const photoSig = new Map(); // 注記の印 → 前回反映した「番号\0メモ」
function schedulePhotoSync() {
  clearTimeout(photoSyncTimer);
  photoSyncTimer = setTimeout(syncPhotoNames, 500);
}
async function syncPhotoNames() {
  if (photoSyncBusy) { photoSyncAgain = true; return; }
  photoSyncBusy = true;
  try {
    const now = new Map();
    for (const r of allRows()) if (r.a.id) now.set(r.a.id, { num: String(r.a.num).trim(), memo: r.a.memo || "" });
    const changed = new Set();
    for (const [id, v] of now) { if (photoSig.get(id) !== v.num + "\0" + v.memo) changed.add(id); }
    if (!changed.size) return;
    const list = await IO.idbList("photo:");
    const taken = new Set(list.map((p) => p.name));
    for (const ph of list) {
      if (!ph.aid || !changed.has(ph.aid)) continue;
      const v = now.get(ph.aid);
      if (!v.num) continue; // 番号が空のときは、名前を変えない
      const ext = IO.extOf(ph.name) || "jpg";
      const base = photoBase(v.num, v.memo, ph.stamp || photoStamp(new Date(ph.t)));
      let name = `${base}.${ext}`, n = 1;
      if (name === ph.name) continue;
      while (taken.has(name) && name !== ph.name) { n++; name = `${base}-${n}.${ext}`; }
      await IO.idbSet("photo:" + name, { ...ph, name, num: v.num, memo: v.memo });
      await IO.idbDelete("photo:" + ph.name);
      taken.delete(ph.name); taken.add(name);
    }
    for (const id of changed) { const v = now.get(id); photoSig.set(id, v.num + "\0" + v.memo); }
  } catch (e) { /* 反映できなくても、作業は止めない */ }
  finally {
    photoSyncBusy = false;
    if (photoSyncAgain) { photoSyncAgain = false; schedulePhotoSync(); }
  }
}

/** メニュー → 写真を確認: 撮った写真の一覧(このアプリの専用の保管場所)。1枚ずつ保存、まとめてZIPで保存、削除ができる */
async function showPhotos() {
  let list;
  try { list = (await IO.idbList("photo:")).sort((p, q) => q.t - p.t); } catch (e) { await alertBox("写真を読み込めませんでした。\n" + (e && e.message ? e.message : e)); return; }
  const urls = [];
  const ctl = {};
  const body = document.createElement("div");
  const render = () => {
    urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    body.innerHTML = "";
    const msg = document.createElement("p");
    msg.textContent = list.length ? `${list.length} 枚。名前は「日付_時刻_番号○.jpg」です。「保存」でファイルとして取り出せます。` : "まだ写真がありません。「カメラ起動」で撮影してください。";
    if (!list.length) { body.appendChild(msg); return; }
    const head = document.createElement("div");
    head.className = "phead";
    const delAll = document.createElement("button"); delAll.className = "btn danger"; delAll.textContent = "すべての画像を削除";
    delAll.onclick = () => ctl.close("delall");
    head.append(msg, delAll);
    body.appendChild(head);
    const box = document.createElement("div");
    box.className = "plist";
    for (const ph of list) {
      const row = document.createElement("div");
      row.className = "prow";
      const th = document.createElement("div"); th.className = "pth";
      const img = document.createElement("img");
      const u = URL.createObjectURL(ph.blob); urls.push(u); img.src = u; img.alt = "";
      th.appendChild(img);
      const nm = document.createElement("div"); nm.className = "pname"; nm.textContent = ph.name;
      const save = document.createElement("button"); save.className = "btn primary"; save.textContent = "保存";
      save.onclick = () => IO.deliver(ph.blob, ph.name, { share: IO.isTouchDevice() });
      const del = document.createElement("button"); del.className = "btn danger"; del.textContent = "削除";
      del.onclick = async () => {
        await IO.idbDelete("photo:" + ph.name);
        list = list.filter((x) => x !== ph);
        loadPhotoCounts();
        render();
      };
      row.append(th, nm, save, del);
      box.appendChild(row);
    }
    body.appendChild(box);
  };
  render();
  let choice;
  for (;;) {
    $("#modal").classList.add("wide");
    choice = await modal({
      title: "写真を確認", body, ctl,
      buttons: [
        { label: "すべてZIPで保存", value: "zip", primary: true, keepOpen: true, onClick: async () => {
          if (!list.length) return;
          const files = [];
          for (const ph of list) files.push({ name: ph.name, bytes: new Uint8Array(await ph.blob.arrayBuffer()) });
          IO.download(new Blob([IO.buildZip(files)], { type: "application/zip" }), `番号配置_写真_${photoStamp().slice(0, 8)}.zip`);
        } },
        { label: "閉じる", value: "close" },
      ],
    });
    if (choice !== "delall") break;
    // 「すべての画像を削除」: 保存を促し、「はい」を選んだときだけ消す(「いいえ」なら一覧に戻る)
    $("#modal").classList.remove("wide");
    const ok = await modal({
      title: "すべての画像を削除",
      message: `削除する前に、「すべてZIPで保存」や各行の「保存」で、先に写真を取り出しておくことをおすすめします。\n\n本当に削除していいですか?(${list.length} 枚すべてが消え、元に戻せません)`,
      buttons: [{ label: "はい(削除する)", value: true, danger: true }, { label: "いいえ", value: false, primary: true }],
      row: true,
    });
    if (ok) {
      try { for (const ph of list) await IO.idbDelete("photo:" + ph.name); list = []; loadPhotoCounts(); }
      catch (e) { await alertBox("削除できませんでした。\n" + (e && e.message ? e.message : e)); try { list = (await IO.idbList("photo:")).sort((p, q) => q.t - p.t); } catch (_) {} }
    }
    render();
  }
  urls.forEach((u) => URL.revokeObjectURL(u));
  $("#modal").classList.remove("wide");
  return choice;
}

// ---------------------------------------------------------------- 使い方 ---
/** 使い方は、別のウィンドウ(目次つきの help.html)で開く */
function showHelp() {
  const w = window.open("help.html", "npa-help", "width=1000,height=860,resizable=yes,scrollbars=yes");
  if (!w) return alertBox("使い方を別のウィンドウで開けませんでした。ブラウザのポップアップのブロックを解除して、もう一度押してください。");
  w.focus();
}

/** 図面の左下・右下の、ページ移動の三角ボタン。行き先のページ数(「3/3」)を出す。行けない向きは出さない */
function updatePageNav() {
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
