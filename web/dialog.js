// 番号配置アプリ(Web版) ダイアログ・メニュー・下の欄の案内
import * as C from "./core.js";
import { $, APP, S } from "./state.js";

export function status(msg) {
  $("#status").textContent = msg;
}

// -------------------------------------------------- ダイアログ・メニュー ---
export function modal({ title = "", message = "", body = null, buttons, row = false, ctl = null }) {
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
export const alertBox = (message, title = APP) => modal({ title, message, buttons: [{ label: "OK", value: true, primary: true }], row: true });
export function hideMenu() {
  const m = $("#menu");
  m.hidden = true;
  m.innerHTML = "";
}
export function placeMenu(x, y) {
  const m = $("#menu");
  m.hidden = false;
  const w = m.offsetWidth, h = m.offsetHeight;
  const vw = window.innerWidth, vh = window.innerHeight;
  m.style.left = Math.max(4, Math.min(vw - w - 4, x)) + "px";
  m.style.top = Math.max(4, Math.min(vh - h - 4, y)) + "px";
}
export function showMenu(items, x, y) {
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
export function showMenuBelow(btn, items) {
  const r = btn.getBoundingClientRect();
  showMenu(items, r.left, r.bottom + 4);
}
export function showPalette(x, y, current, cb) {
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
