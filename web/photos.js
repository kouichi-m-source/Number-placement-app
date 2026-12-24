// 番号配置アプリ(Web版) カメラ起動と撮影した写真
import * as C from "./core.js";
import * as IO from "./io.js";
import { S, $ } from "./state.js";
import { pushUndo, curAnn } from "./app.js";
import { modal, status, alertBox } from "./dialog.js";
import { refreshTable, loadPhotoCounts, allRows } from "./table.js";

// ------------------------------------------------------------ カメラ起動 ---
/** 番号ごとのメモを入力する窓。ファイル名に使えない文字は入力した時点で取り除く */
export async function editMemo(a) {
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
export function photoStamp(d = new Date()) {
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
export function startShoot(a) {
  if (!a.id) a.id = C.newId();
  S.shootNum = String(a.num);
  S.shootId = a.id;
  S.shootMemo = a.memo || "";
  $("#filePhoto").value = "";
  $("#filePhoto").click();
}
/** 選んでいる番号の写真を撮る。カメラを開けたら true */
export function shoot() {
  if (!S.base) { alertBox("先に図面を開いてください。"); return false; }
  const a = curAnn();
  if (!a || !String(a.num).trim()) { alertBox("先に、図面か表で番号を選んでください。\n選んだ番号の写真として保存します。"); return false; }
  startShoot(a);
  return true;
}
export async function onPhotoTaken(file) {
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
// 表の番号・メモを変えたら、アプリ内にある写真のファイル名も付け直す(注記の印 aid で結びつける)
let photoSyncTimer = null, photoSyncBusy = false, photoSyncAgain = false;
const photoSig = new Map(); // 注記の印 → 前回反映した「番号\0メモ」
export function schedulePhotoSync() {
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
export async function showPhotos() {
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
