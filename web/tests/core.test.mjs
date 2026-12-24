// 保存してある基準の値(pyref.json。もとは Win版(Python)の計算結果)と、Web版 core.js の結果が一致するかを確かめるテスト
// 実行: node --test web/tests/core.test.mjs   (Win版は legacy/win-app/ に移した。pyref.json を作り直す道具は legacy/win-app/tests/make_pyref.py)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "../core.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ref = JSON.parse(fs.readFileSync(path.join(here, "pyref.json"), "utf8"));
const EPS = 1e-9;

function close(a, b, msg) {
  if (a === null || b === null) return assert.equal(a, b, msg);
  if (Array.isArray(a)) {
    assert.equal(a.length, b.length, msg + " length");
    a.forEach((v, i) => close(v, b[i], msg + "[" + i + "]"));
    return;
  }
  if (typeof a === "number") return assert.ok(Math.abs(a - b) <= EPS * Math.max(1, Math.abs(b)), `${msg}: ${a} vs ${b}`);
  assert.deepEqual(a, b, msg);
}

const pages = () => C.clone(Object.fromEntries(Object.entries(ref.pages).map(([k, v]) => [Number(k), v])));

test("geometry / circle radii", () => {
  const P = pages();
  let n = 0;
  for (const [id, exp] of Object.entries(ref.geometry)) {
    const [pg, i] = id.split(":").map(Number);
    const a = P[pg][i];
    const g = C.geometry(a);
    close(C.circleRadii(a), exp.radii, id + " radii");
    for (const key of ["cx", "cy", "rx", "ry", "ring", "shaft", "head", "tip", "seg", "width"]) close(g[key], exp.g[key], `${id}.${key}`);
    assert.equal(g.extras.length, exp.g.extras.length);
    g.extras.forEach((sh, k) => {
      if (exp.g.extras[k] === null) assert.equal(sh, null);
      else for (const key of ["shaft", "head", "tip", "seg", "width"]) close(sh[key], exp.g.extras[k][key], `${id}.extra${k}.${key}`);
    });
    n++;
  }
  assert.ok(n > 30);
});

test("analyze_numbers / summary", () => {
  const P = pages();
  const info = C.analyzeNumbers(P);
  assert.equal(info.placed, ref.analyze.placed);
  assert.equal(info.unplaced, ref.analyze.unplaced);
  assert.deepEqual(info.dups, ref.analyze.dups);
  assert.deepEqual(info.missing, ref.analyze.missing);
  assert.deepEqual([...info.dup_rows].sort(), ref.analyze.dup_rows.slice().sort());
  assert.equal(C.summaryText(info), ref.summary);
});

test("sort_rows", () => {
  const P = pages();
  const rows = [];
  for (const pg of Object.keys(P).map(Number).sort((a, b) => a - b)) P[pg].forEach((a, i) => rows.push({ pg, idx: i, a }));
  for (const m of [0, 1, 2]) {
    assert.deepEqual(C.sortRows(rows, m).map((r) => [r.pg, r.idx]), ref.sort[String(m)], "mode " + m);
  }
});

test("renumber", () => {
  const P = pages();
  const rows = [];
  for (const pg of Object.keys(P).map(Number).sort((a, b) => a - b)) P[pg].forEach((a, i) => rows.push({ pg, idx: i, a }));
  const order = C.sortRows(rows, 1).map((r) => [r.pg, r.idx]);
  assert.deepEqual(C.computeRenumber(P, "compact", order), ref.renum_compact);
  assert.deepEqual(C.computeRenumber(P, "seq", order), ref.renum_seq);
});

test("table values", () => {
  const P = pages();
  for (const [id, exp] of Object.entries(ref.table)) {
    const [pg, i] = id.split(":").map(Number);
    assert.deepEqual(C.tableRowValues(pg, P[pg][i], "x"), exp.map(String), id); // 頁は表示用の文字
  }
  const kids = [];
  for (let i = 0; i < P[0].length && kids.length < 5; i++) if (C.isPlaced(P[0][i]) && P[0][i].extra.length) kids.push(C.tableChildValues(0, P[0][i].extra[0], 1));
  assert.deepEqual(kids, ref.child.map((r) => r.map(String)));
});

test("parse_nums", () => {
  for (const [s, exp] of Object.entries(ref.parse)) assert.deepEqual(C.parseNums(s), exp, JSON.stringify(s));
});

test("paper layout", () => {
  for (const { in: [size, orient, margin, dpi, bw, bh], out } of ref.paper) {
    const r = C.paperLayout(bw, bh, { size, orient, margin, dpi });
    if (out === null) { assert.equal(r, null); continue; }
    for (const k of ["pw", "ph", "m", "ox", "oy", "dpi", "land"]) assert.equal(r[k], out[k], `${size}/${orient}/${dpi}/${bw}x${bh} ${k}`);
    close(r.s, out.s, "s");
  }
});

test("hit_test", () => {
  const P = pages();
  let hitCount = 0;
  for (const h of ref.hits) {
    const r = C.hitTest(P[0], h.ix, h.iy, h.zoom, h.sel, h.sel_arrow, h.skip, false);
    if (h.out === null) assert.equal(r, null, JSON.stringify(h));
    else {
      assert.ok(r, JSON.stringify(h));
      assert.equal(r.idx, h.out[0]); assert.equal(r.part, h.out[1]); assert.equal(r.k, h.out[2]);
      hitCount++;
    }
  }
  assert.ok(hitCount > 50);
});

test("migrate (old format)", () => {
  const r = C.migrateLoaded(C.clone(ref.migrate_old_in));
  // フォント・太字の項目は、あとから足したもの(基準値にはない)。古い形式は、ゴシック・太字で開く
  const noFont = (o) => { const { font, bold, ...rest } = o; assert.equal(font, "gothic"); assert.equal(bold, true); return rest; };
  assert.deepEqual(noFont(r.common), ref.migrate_old.common);
  assert.deepEqual(Object.fromEntries(Object.entries(r.pages).map(([k, v]) => [String(k), v.map(noFont)])), ref.migrate_old.pages);
});

test("free_angle", () => {
  for (const [inp, exp] of ref.free_angle) assert.equal(C.freeAngle(inp), exp);
});

test("planExport reduces big output", () => {
  const p = C.planExport(5000, 7000, { size: "A3", orient: "縦", margin: "10", dpi: "300" });
  assert.ok(p.outW * p.outH <= C.MAX_PIXELS && p.reduced && p.dpi < 300);
  const q = C.planExport(4000, 3000, { size: "A4", orient: "自動", margin: "10", dpi: "200" });
  assert.ok(!q.reduced && q.dpi === 200);
  const r = C.planExport(9000, 9000, { size: "図面サイズのまま", orient: "自動", margin: "10", dpi: "200" });
  assert.ok(r.reduced && r.outW * r.outH <= C.MAX_PIXELS);
});

test("pngWithDpi inserts valid pHYs", () => {
  // 1x1 の最小PNG
  const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  const out = C.pngWithDpi(png, 300);
  assert.equal(out.length, png.length + 21);
  assert.equal(Buffer.from(out.subarray(37, 41)).toString(), "pHYs");
  const dv = new DataView(out.buffer);
  assert.equal(dv.getUint32(41), Math.round(300 / 0.0254));
});

// ---- 複数の図面・ページの入れ替え(.annot version 3) ---
const baseArgs = { curPage: 0, common: C.defaultCommon(), nextNum: 1, paper: { size: "A4", orient: "自動", margin: "10", dpi: "200" }, pages: {} };

test("保存は常に version 3(図面が1つでも同じ形)", () => {
  const one = C.buildAnnot({ ...baseArgs, sources: [{ name: "a.pdf", type: "pdf" }], order: [[0, 0], [0, 1]] });
  assert.equal(one.version, 3);
  assert.deepEqual(one.sources, [{ path: "a.pdf", rel: "a.pdf", type: "pdf" }]);
  assert.deepEqual(one.page_order, [[0, 0], [0, 1]]);
  assert.equal(one.source, undefined);
  const two = C.buildAnnot({ ...baseArgs, sources: [{ name: "a.png", type: "image" }, { name: "b.pdf", type: "pdf" }], order: [[0, 0], [1, 1], [1, 0]] });
  assert.deepEqual(two.sources.map((x) => x.path), ["a.png", "b.pdf"]);
  assert.deepEqual(two.page_order, [[0, 0], [1, 1], [1, 0]]);
});

test("読み込める形は version 3 だけ(version 2 は読み込まない)", () => {
  assert.equal(C.isCurrentFormat(C.buildAnnot({ ...baseArgs, sources: [{ name: "a.png", type: "image" }], order: [[0, 0]] })), true);
  assert.equal(C.isCurrentFormat({ version: 2, source: { path: "a.png" }, pages: {} }), false);
  assert.equal(C.isCurrentFormat({ version: 3, sources: [], page_order: [] }), false);
  assert.equal(C.isCurrentFormat({ version: 3, sources: [{}] }), false);
  assert.equal(C.isCurrentFormat(null), false);
});

test("page_order の検査: 範囲外や形の違うものは捨て、使えなければ null", () => {
  assert.equal(C.validPageOrder(undefined, [1]), null);
  assert.equal(C.validPageOrder([], [1]), null);
  assert.deepEqual(C.validPageOrder([[0, 0], [1, 1], [1, 5], [2, 0], "x", [0]], [1, 2]), [[0, 0], [1, 1]]);
  assert.deepEqual(C.validPageOrder([["0", "0"]], [1]), [[0, 0]]);
});

test("annotK: 用紙の上での大きさは、図面の大きさ・余白・dpiによらず同じ", () => {
  const paper = { size: "A4", orient: "横", margin: "10", dpi: "200" };
  for (const [w, h] of [[1000, 700], [4000, 2800], [700, 1000]]) {
    const k = C.annotK(w, h, paper);
    const lay = C.paperLayout(w, h, paper); // 200dpi
    assert.ok(Math.abs(k * lay.s - 1) < 1e-9);
    // 余白・dpiを変えても、用紙の上での大きさ(k × そのときの拡縮率 × (200/dpi))は変わらない
    const p2 = { ...paper, margin: "20", dpi: "300" };
    const lay2 = C.paperLayout(w, h, p2, 200);
    assert.ok(Math.abs(C.annotK(w, h, p2) * lay2.s - 1) < 1e-9); // 余白を変えても、用紙の上での大きさは同じ
  }
  assert.equal(C.annotK(1000, 700, { ...paper, size: C.NO_PAPER }), 1);
});

test("sizeScaled / scaleAnn / aim / hitTest の k 対応", () => {
  const a = { num: "1", x: 100, y: 100, font_size: 28, length: 80, width: 4, angle: 0, arrow: true, extra: [{ angle: 90, length: 50, width: 3 }] };
  const b = C.sizeScaled(a, 2);
  assert.equal(b.font_size, 56); assert.equal(b.length, 160); assert.equal(b.extra[0].length, 100); assert.equal(b.x, 100);
  assert.equal(C.sizeScaled(a, 1), a);
  const c = C.scaleAnn(a, 0.5, 10, 20, 0.5 * 2);
  assert.equal(c.x, 60); assert.equal(c.font_size, 28);
  // aim: 先端を (300,100) にすると、長さは画像ピクセルの距離を k で割った値(用紙の上での長さ)で入る
  const d = { ...a, extra: [] };
  C.aim(d, d, 300, 100, false, 2);
  const g = C.geometry(C.sizeScaled({ ...d, arrow: false }, 2));
  assert.ok(Math.abs(d.length * 2 + g.rx + g.ring / 2 - 200) < 1e-6);
  // hitTest: k=2 なら〇の半径も2倍で判定
  const near = 100 + C.circleRadii(C.sizeScaled(a, 2))[0] - 2;
  assert.equal(C.hitTest([{ ...a, arrow: false, extra: [] }], near, 100, 1, null, 0, false, false, 2)?.part, "circle");
  assert.equal(C.hitTest([{ ...a, arrow: false, extra: [] }], near, 100, 1, null, 0, false, false, 1), null);
});

test("memo: 使えない文字を除き、20文字までにする", () => {
  assert.deepEqual(C.sanitizeMemo(' 入口/左:\\ドア*? '), { text: "入口左ドア", removed: true });
  assert.deepEqual(C.sanitizeMemo("a<b>c|d\"e\n"), { text: "abcde", removed: true });
  assert.equal(C.sanitizeMemo("あ".repeat(30)).text.length, C.MEMO_MAX);
  assert.deepEqual(C.sanitizeMemo("入口 左"), { text: "入口 左", removed: false });
});

test("ensureAnnExtras: memo と id を揃える", () => {
  const pages = { 0: [{ num: "1", memo: "a/b" }, { num: "2", id: "keep" }] };
  C.ensureAnnExtras(pages);
  assert.equal(pages[0][0].memo, "ab");
  assert.ok(pages[0][0].id.length > 5);
  assert.equal(pages[0][1].id, "keep");
  assert.equal(pages[0][1].memo, "");
});

// ---------------------------------------------------------------- GPS ---
const M_PER_DEG = 6371008.8 * Math.PI / 180; // 緯度1度あたりのm(core.js と同じ球)
const M_LAT = 1 / M_PER_DEG; // 緯度1mあたりの度
const P1 = { x: 100, y: 500, lat: 35.0, lon: 139.0 };
const mkNorth = (m) => ({ x: 100, y: 500 - 10 * m, lat: 35.0 + m * M_LAT, lon: 139.0 }); // 北へ m メートル(1mあたり10px、北が上)

test("gps: 北が上の図面。2点が自分自身に戻り、縮尺と向きが出る", () => {
  const p2 = mkNorth(10);
  const map = C.makeGeoMap(P1, p2);
  assert.ok(map);
  close(C.pxPerMeter(map), 10, "px/m");
  close(C.mapRotationDeg(map), 0, "rot");
  const a = C.geoToImage(map, P1.lat, P1.lon), b = C.geoToImage(map, p2.lat, p2.lon);
  close([a.x, a.y], [100, 500], "p1");
  close([b.x, b.y], [100, 400], "p2");
  const e = C.geoToImage(map, 35.0, 139.0 + 10 / (M_PER_DEG * Math.cos(35 * Math.PI / 180))); // 東へ10m → 右へ100px
  close([e.x, e.y], [200, 500], "east 10m");
  close(C.headingToAngle(map, 0), 90, "北=上");
  close(C.headingToAngle(map, 90), 0, "東=右");
  close(C.headingToAngle(map, 180), 270, "南=下");
  close(C.headingToAngle(map, 270), 180, "西=左");
});

test("gps: 図面が回っていても(東が下の図面)向きが合う", () => {
  const lonPerM = 1 / (M_PER_DEG * Math.cos(35 * Math.PI / 180));
  const p2 = { x: 100, y: 600, lat: 35.0, lon: 139.0 + 10 * lonPerM }; // 東へ10m → 下へ100px
  const map = C.makeGeoMap(P1, p2);
  close(C.mapRotationDeg(map), 90, "rot");
  close(C.headingToAngle(map, 90), 270, "東=下");
  close(C.headingToAngle(map, 0), 0, "北=右");
  // 鏡映にならない: 北東へ進むと「右下」ではなく「右」+「下」の組み合わせ(北=右、東=下)
  const ne = C.geoToImage(map, 35.0 + 10 * M_LAT, 139.0 + 10 * lonPerM);
  close([ne.x, ne.y], [200, 600], "北東");
});

test("gps: 近すぎる・同じ位置・数値でない2点は変換しない", () => {
  assert.equal(C.makeGeoMap(P1, { ...P1, x: 300 }), null); // 同じ緯度経度
  assert.equal(C.makeGeoMap(P1, { ...mkNorth(1), x: 100, y: 500 }), null); // 図面上の同じ位置
  assert.equal(C.makeGeoMap(P1, mkNorth(1)), null); // 2m未満
  assert.ok(C.makeGeoMap(P1, mkNorth(3)));
  assert.equal(C.makeGeoMap(P1, { ...mkNorth(10), lat: NaN }), null);
  assert.equal(C.makeGeoMap(null, P1), null);
});

test("gps: 角度の補間・コンパスの計算", () => {
  close(C.lerpAngle(350, 10, 0.5), 0, "350→10");
  close(C.lerpAngle(10, 350, 0.5), 0, "10→350");
  close(C.lerpAngle(0, 90, 0.5), 45, "0→90");
  close(C.lerpAngle(0, 90, 1), 90, "t=1");
  close(C.compassFromOrientation(0, 90, 0), 0, "立てて持つ(背面=カメラ側)が北向き");
  close(C.compassFromOrientation(90, 90, 0), 270, "alpha=90 → 西向き");
  close(C.compassFromOrientation(270, 90, 0), 90, "alpha=270 → 東向き");
  close(C.compassFromOrientation(180, 90, 0), 180, "alpha=180 → 南向き");
  assert.ok(Number.isNaN(C.compassFromOrientation(0, 0, 0)), "真上や真下を向いているときは向きが決まらない");
});

test("gps: 登録の検査・保存の形", () => {
  const good = { p1: { ...P1, acc: 5 }, p2: mkNorth(10) };
  assert.deepEqual(C.cleanGpsPair(good).p1, { x: 100, y: 500, lat: 35, lon: 139, acc: 5 });
  assert.equal(C.cleanGpsPair({ p1: P1 }), null);
  assert.equal(C.cleanGpsPair({ p1: P1, p2: { ...P1, lat: 95 } }), null);
  assert.equal(C.cleanGpsPair({ p1: P1, p2: { ...mkNorth(10), x: "abc" } }), null);
  assert.equal(C.cleanGpsPair("x"), null);
  assert.equal(C.gpsKey(2, 0), "2:0");
  assert.deepEqual(C.parseGpsKey("2:13"), [2, 13]);
  assert.equal(C.parseGpsKey("a:1"), null);
  const base = { sources: [{ name: "a.png", type: "image" }], order: [[0, 0]], curPage: 0, common: C.defaultCommon(), nextNum: 1, paper: { size: "A4", orient: "横", margin: "10", dpi: "200" }, pages: {} };
  assert.equal("gps" in C.buildAnnot(base), false, "登録がなければ項目を入れない");
  assert.equal("gps" in C.buildAnnot({ ...base, gps: {} }), false);
  assert.deepEqual(C.buildAnnot({ ...base, gps: { "0:0": good } }).gps, { "0:0": good });
  assert.equal(C.buildAnnot(base).version, 3);
});

test("hitTest: 選択中の〇と矢印先端は、触れた点に近いほうを拾う", () => {
  const a = { x: 200, y: 200, num: "1", font_size: 20, arrow: true, angle: 0, length: 40, width: 3, extra: [], colors: null };
  const g = C.geometry(a);
  const sh = C.arrowShapes(a, g)[0].sh;
  const [tx, ty] = sh.tip;
  // 先端のすぐ近く → 先端(タッチ半径内)
  assert.equal(C.hitTest([a], tx + 3, ty, 1, 0, 0, false, true)?.part, "tip");
  // 〇の中心 → 〇
  assert.equal(C.hitTest([a], a.x, a.y, 1, 0, 0, false, true)?.part, "circle");
  // 〇の縁のすぐ外(矢印の反対側) → 〇
  assert.equal(C.hitTest([a], a.x - g.rx - g.ring / 2 - 4, a.y, 1, 0, 0, false, true)?.part, "circle");
});

test("GPSの登録: 図面の大きさ(w,h)の保持と、他ページでの使い方", () => {
  const raw = { p1: { x: 100, y: 100, lat: 35, lon: 139 }, p2: { x: 900, y: 600, lat: 35.0005, lon: 139.0007 }, w: 1000, h: 700 };
  const pair = C.cleanGpsPair(raw);
  assert.equal(pair.w, 1000);
  assert.equal(C.cleanGpsPair({ ...raw, w: "x" }).w, undefined);
  assert.equal(C.gpsReuseKind(pair, 1000, 700), "same");
  assert.equal(C.gpsReuseKind(pair, 2000, 1400), "ratio");
  assert.equal(C.gpsReuseKind(pair, 1000, 1400), "other");
  assert.equal(C.gpsReuseKind({ p1: pair.p1, p2: pair.p2 }, 1000, 700), "other");
  const sc = C.scaleGpsPair(pair, 2000, 1400);
  assert.deepEqual([sc.p1.x, sc.p2.y, sc.w, sc.h], [200, 1200, 2000, 1400]);
  assert.equal(sc.p2.lat, 35.0005);
});

test("数字のフォント・太字: 古い注記は標準、〇の幅はフォントで変わる、不正な値は標準に戻る", () => {
  const a = C.makeAnn(C.defaultCommon(), 10, 10, "12", 0, true);
  assert.equal(a.font, "gothic"); assert.equal(a.bold, true);
  assert.ok(C.annFont({ font_size: 20 }, 20).startsWith("bold 20px Arial"));
  assert.ok(C.annFont({ font_size: 20, bold: false, font: "mincho" }, 20).startsWith("20px \"Hiragino Mincho"));
  const wide = { ...a, num: "123", font: "futo" }, norm = { ...a, num: "123" };
  assert.ok(C.circleRadii(wide)[0] > C.circleRadii(norm)[0]);
  assert.deepEqual(C.circleRadii({ ...a, font: undefined }), C.circleRadii(a));
  const m = C.migrateLoaded({ version: 3, common: { font: "xxx", bold: false }, pages: { 0: [{ x: 1, y: 1, num: "1", font: "mono" }, { x: 2, y: 2, num: "2", font: "zzz" }] } });
  assert.equal(m.common.font, "gothic"); assert.equal(m.common.bold, false);
  assert.equal(m.pages[0][0].font, "mono"); assert.equal(m.pages[0][1].font, "gothic"); assert.equal(m.pages[0][1].bold, false);
  assert.deepEqual(C.tableFontValues(m.pages[0][0]), ["等幅", "☐"]);
});

test("壊れた編集ファイルは、反映する前に理由を返す。正しいファイルは通り、元のデータは変わらない", () => {
  const good = JSON.parse(fs.readFileSync(path.join(here, "../../samples/sample.annot"), "utf8"));
  const before = JSON.stringify(good);
  assert.equal(C.annotError(good), null);
  assert.equal(JSON.stringify(good), before);
  for (const pages of [null, [], { 0: [null] }, { 0: 5 }, { x: [] }, { 0: [{ extra: [null] }] }]) {
    assert.equal(typeof C.annotError({ ...good, pages }), "string", JSON.stringify(pages));
  }
  assert.equal(typeof C.annotError({ ...good, sources: [null] }), "string");
});

test("オフライン用の保存リスト(sw.js)に、画面の部品がすべて入っている", () => {
  const web = path.join(here, "..");
  const sw = fs.readFileSync(path.join(web, "sw.js"), "utf8");
  for (const f of fs.readdirSync(web).filter((n) => n.endsWith(".js") && n !== "sw.js")) assert.ok(sw.includes(`"${f}"`), f);
});
