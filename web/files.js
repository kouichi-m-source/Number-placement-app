// 番号配置アプリ(Web版) 図面と編集ファイルの読み込み・保存・書き出し
import * as C from "./core.js";
import * as IO from "./io.js";
import { drawAnnotation } from "./render.js";
import { S, APP, pageCount, $, firstName } from "./state.js";
import { updatePageNav, resize, fit, updateTitle, loadCommonToUI, setNext, setDirty, pushUndo } from "./app.js";
import { modal, status, alertBox } from "./dialog.js";
import { saveBlobBackup } from "./backup.js";
import { refreshTable } from "./table.js";
import { photoStamp } from "./photos.js";
import { cancelRegistration, stopFollow, renderGpsBar } from "./gps.js";

// ------------------------------------------------------ 図面の読み込み ---
export async function confirmDiscard() {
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
export async function readSources(files) {
  const out = [];
  try {
    for (const f of files) {
      try { out.push(await readSource(f)); } catch (e) { throw new Error(`${f.name}: ${e && e.message ? e.message : e}`); }
    }
  } catch (e) { closeSources(out); throw e; }
  return out;
}
export function closeSources(list) {
  for (const s of list) if (s.pdf && s.pdf.destroy) { try { s.pdf.destroy(); } catch (e) { /* 無視 */ } }
}
const naturalEntries = (idx, count) => Array.from({ length: count }, (_, p) => ({ s: idx, p }));
/** 図面を全部入れ替える(開き直し)。order を省くと、頭から全ページの並びになる */
export function useSources(srcs, order = null) {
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
export async function goPage(n) {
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
export function annotK(base = S.base) { return base ? C.annotK(base.W, base.H, S.paper) : 1; }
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
export const CAN_OVERWRITE = typeof window.showSaveFilePicker === "function" && typeof window.showOpenFilePicker === "function";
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
export async function openFiles() {
  const files = await pickOpenFiles();
  if (!files.length) return;
  if (!(await confirmDiscard())) return;
  await openPicked(files);
}
export async function openPicked(files) {
  if (files.some(isAnnotFile)) { await openAnnotFiles(files); return; }
  const drawings = files.filter(isDrawingFile);
  if (!drawings.length) { await alertBox("図面(PDF・画像)か、編集ファイル(.annot)を選んでください。"); return; }
  await newDrawing(drawings);
}
export async function newDrawing(files) {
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
export async function addFiles() {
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
export function annotData() {
  const { sources, order, map } = layoutForSave();
  return C.buildAnnot({
    sources: sources.map((s) => ({ name: s.name, type: s.type })), order,
    curPage: S.curPage, common: S.common, nextNum: S.nextNum, paper: S.paper, pages: S.pages, gps: gpsForSave(map),
  });
}
/** 保存用: 使っている図面そのもの(Base64)も含める。これ1つで、図面を探さずに開き直せる */
export async function annotDataWithDrawings() {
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
export async function saveAnnot(saveAs = false) {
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
export async function openAnnotFiles(files) {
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
export const wantName = (si) => IO.baseName((si && (si.rel || si.path)) || "");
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
export function applyAnnot(data, annotName) {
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

// ----------------------------------------------------------- 書き出し ---
export async function renderExport(pageIdx) {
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
export async function exportPng(share) {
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
export async function exportAll() {
  if (!S.base) return;
  try {
    const { files, note, stem, total } = await renderAllPages();
    const res = await IO.deliver(IO.buildZip(files), `番号配置_${photoStamp().slice(0, 8)}.zip`, { share: IO.isTouchDevice() });
    status(res === "cancel" ? "書き出しをやめました" : `${total}ページをZIPで書き出しました${note}`);
  } catch (e) { await alertBox("書き出せませんでした。\n" + e.message); }
}
/** 全ページ+撮影画像出力: 全ページのPNG(「全ページ」フォルダ)と、撮影した写真(「撮影画像」フォルダ)を1つのZIPにまとめる */
export async function exportAllWithPhotos() {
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
