// 番号配置アプリ(Web版) 画面の状態と、どの部品からも使う小さなもの
import * as C from "./core.js";

export const $ = (s) => document.querySelector(s);
export const APP = C.APP_NAME;
export const LONG_PRESS_MS = 520;
export const DOUBLE_TAP_MS = 420;

// ------------------------------------------------------------- 状態 ---
export const S = {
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
export const pageCount = () => S.order.length;
export const firstName = () => (S.sources[0] ? S.sources[0].name : null);
export const SORT_MARK = { 0: "▲▼", 1: "▲", 2: "▼" };
export const TIP_KEY = { tip: "tip", shaft: "shaft" };
export const cv = $("#view");
export const ctx = cv.getContext("2d");
