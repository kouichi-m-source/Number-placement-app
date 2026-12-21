# Win版(exe)・停止中

Web版だけに絞ったため、Win版(Tkinter)の一式をここへ移しました。**今後は更新しません**。履歴は残っているので、あとで戻せます。

| ファイル | 内容 |
| --- | --- |
| `zumen_annot.pyw` | Win版の本体(Python・Tkinter) |
| `zumen_annot_debug.bat` | 起動できないときに、エラーを表示する |
| `icon.ico` | exe のアイコン |
| `requirements.txt` / `requirements-build.txt` | 動かす・ビルドするための部品 |
| `release.yml.disabled` | exe を自動でビルドする設定(停止中) |
| `tests/` | Win版の確認用(`make_pyref.py` は基準値 `web/tests/pyref.json` の作成、`test_gps_win.py` はGPS登録の保持の確認) |

- 配布済みの exe は、GitHub の[リリース一覧](https://github.com/kouichi-m-source/Number-placement-app/releases)に残っています(V1.0.4まで)。
- Win版は、Web版で入れた新しい機能(カメラ起動、GPS、ページ移動の三角ボタンなど)を持っていません。編集ファイル(`.annot`)は version 3 で互換です(`gps` は保持するだけ)。
- 動かす場合: `pip install -r requirements.txt` のあと `python zumen_annot.pyw`。
