"""Win版(zumen_annot.pyw)が、Web版の書いたGPS登録(.annot の gps)を読み込んで、保存し直しても消さないことの確認。
実行(リポジトリの直下から): python3 web/tests/test_gps_win.py   必要: Pillow(tkinter は見せかけの部品に差し替える)"""
import sys, types, json
from pathlib import Path

def stub(name, **attrs):
    m = types.ModuleType(name)
    for k, v in attrs.items():
        setattr(m, k, v)
    sys.modules[name] = m
    return m

class _Any:
    def __init__(self, *a, **k): pass
tk = stub("tkinter", Canvas=_Any, Tk=_Any, Toplevel=_Any, Menu=_Any, Frame=_Any, Entry=_Any, Spinbox=_Any,
          StringVar=_Any, BooleanVar=_Any, TclError=Exception, Button=_Any)
stub("tkinter.font"); stub("tkinter.ttk", Entry=_Any, Spinbox=_Any)
stub("tkinter.filedialog"); stub("tkinter.messagebox"); stub("tkinter.colorchooser")
tk.font = sys.modules["tkinter.font"]; tk.ttk = sys.modules["tkinter.ttk"]
tk.filedialog = sys.modules["tkinter.filedialog"]; tk.messagebox = sys.modules["tkinter.messagebox"]
tk.colorchooser = sys.modules["tkinter.colorchooser"]
import PIL
stub("PIL.ImageTk")
PIL.ImageTk = sys.modules["PIL.ImageTk"]

HERE = Path(__file__).resolve().parent
src = (HERE.parent.parent / "zumen_annot.pyw").read_text(encoding="utf-8")
Z = types.ModuleType("zumen")
Z.__dict__["__name__"] = "zumen"
exec(compile(src, "zumen_annot.pyw", "exec"), Z.__dict__)

def pt(x, y, lat, lon, **kw):
    return {"x": x, "y": y, "lat": lat, "lon": lon, **kw}

pair_a = {"p1": pt(100, 500, 35.0, 139.0, acc=5.2), "p2": pt(100, 400, 35.0001, 139.0)}
pair_b = {"p1": pt(10, 20, 35.1, 139.1), "p2": pt(300, 200, 35.2, 139.2)}

fails = []
def check(name, cond):
    print(("ok   " if cond else "FAIL ") + name)
    if not cond:
        fails.append(name)

# 1. 読み込み: 並びにないページ・形の違うものは捨てる
order = [[0, 0], [1, 0], [1, 1]]
raw = {"0:0": pair_a, "1:1": pair_b, "5:0": pair_a, "0:9": pair_a, "x": pair_a, "1:0": {"p1": pt(1, 1, 1, 1)},
       "0:0 ": 7, "1:0 ": {"p1": pt(1, 1, float("nan"), 1), "p2": pt(1, 1, 1, 1)}}
got = Z.gps_from_file(raw, order)
check("有効な2件だけ読む", set(got) == {(0, 0), (1, 1)})
check("中身はそのまま", got[(0, 0)] == pair_a and got[(1, 1)] == pair_b)
check("gps が無い・dict でない場合は空", Z.gps_from_file(None, order) == {} and Z.gps_from_file([1], order) == {})

# 2. 保存: 使う図面の並べ直し(図面1だけを使う → 番号が 1 → 0 になる)に合わせて、キーが付け替わる
order2 = [[1, 0], [1, 1]]
used, order_out = Z.annot_layout([{}, {}], order2)
out = Z.gps_to_file(got, used, order2)
check("図面番号の付け替え", set(out) == {"0:1"} and out["0:1"] == pair_b)
check("使わなくなった図面の登録は書かない", "0:0" not in out)

# 3. ページの入れ替えをしても(並びが変わっても)付いて回る
order3 = [[1, 1], [0, 0], [1, 0]]
used3, _ = Z.annot_layout([{}, {}], order3)
out3 = Z.gps_to_file(got, used3, order3)
check("入れ替えても登録は同じページに付く", out3 == {"0:1": pair_b, "1:0": pair_a} or out3 == {"%d:%d" % (used3.index(1), 1): pair_b, "%d:%d" % (used3.index(0), 0): pair_a})

# 4. 往復: 書き出した形を、もう一度読み込める
again = Z.gps_from_file(out3, [[used3.index(s), p] for s, p in order3])
check("往復で同じ内容", sorted(json.dumps(v, sort_keys=True) for v in again.values()) == sorted(json.dumps(v, sort_keys=True) for v in got.values()))

print("すべて合格" if not fails else "不合格: %s" % fails)
sys.exit(1 if fails else 0)
