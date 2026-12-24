// 番号配置アプリ(Web版) ブラウザ内の一時保存(自動バックアップ)
import * as C from "./core.js";
import * as IO from "./io.js";
import { S, $ } from "./state.js";
import { setDirty } from "./app.js";
import { status, alertBox } from "./dialog.js";
import { annotData, confirmDiscard, wantName, readSources, closeSources, useSources, applyAnnot, goPage } from "./files.js";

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
export function scheduleAutosave() {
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
export async function saveBlobBackup() {
  const list = S.sources.map((s) => ({ name: s.name, blob: s.blob }));
  try {
    const sid = await sessionReady;
    await cleanupOnce();
    await IO.idbSet("blobs:" + sid, list);
  } catch (e) { status(BACKUP_FAILED); }
  scheduleAutosave();
}
export async function checkBackup() {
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
export async function restoreBackup() {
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
