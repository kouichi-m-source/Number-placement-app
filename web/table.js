// 番号配置アプリ(Web版) 注記一覧の表
import * as C from "./core.js";
import * as IO from "./io.js";
import { S, $, SORT_MARK, LONG_PRESS_MS } from "./state.js";
import { updateTitle, requestDraw, curAnn, pushUndo, addArrow, insertRowBelow, deleteSelected, resize, stageSize, fitParams, fit } from "./app.js";
import { status, showPalette, showMenu } from "./dialog.js";
import { goPage } from "./files.js";
import { schedulePhotoSync, editMemo } from "./photos.js";
import { placeGpsBar } from "./gps.js";

// -------------------------------------------------------- 注記一覧(表) ---
export function allRows() {
  const rows = [];
  for (const pg of Object.keys(S.pages).map(Number).sort((a, b) => a - b)) S.pages[pg].forEach((a, i) => rows.push({ pg, idx: i, a }));
  return rows;
}
const FIX1 = C.TREE_COLS[0][3];
// 撮影した写真の数(注記ごと)。写真は端末内のDBにあるので、数えて覚えておき、変わったら表を描き直す
export const photoCounts = new Map();
export async function loadPhotoCounts() {
  try {
    const m = new Map();
    for (const ph of await IO.idbList("photo:")) if (ph.aid) m.set(ph.aid, (m.get(ph.aid) || 0) + 1);
    const same = m.size === photoCounts.size && [...m].every(([k, v]) => photoCounts.get(k) === v);
    if (same) return;
    photoCounts.clear(); for (const [k, v] of m) photoCounts.set(k, v);
    refreshTable();
  } catch (e) { /* 数えられなくても作業は止めない */ }
}
export function refreshTable() {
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
export function syncTableSel() {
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
export function setTableVisible(v) {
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
export function toggleTableAnimated(v) {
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
