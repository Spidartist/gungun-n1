# Gungun N1 – ứng dụng ôn tập cá nhân

Web tĩnh (GitHub Pages) để ôn JLPT N1: flashcard có lặp lại ngắt quãng, sơ đồ tư duy phân biệt
ngữ pháp gần nghĩa, nhóm kanji dễ nhầm, mạng từ vựng cùng chữ Hán.

Nội dung học được trích từ giáo trình đã mua, chỉ để dùng cá nhân. Repo này **không** chứa
dữ liệu dạng đọc được: `docs/data.bin` được mã hoá AES-256-GCM (khoá dẫn xuất bằng PBKDF2 từ
mật khẩu) và chỉ giải mã trong trình duyệt khi nhập đúng mật khẩu.

## Cấu trúc

- `docs/` – trang web (index.html, app.js, style.css, data.bin)
- `tools/parse.py` – đọc PDF giáo trình → `private/data.json` (không commit)
- `tools/clusters.json` – các cụm ngữ pháp gần nghĩa + ghi chú phân biệt (tự soạn)
- `tools/build.py` – gộp dữ liệu, nén, mã hoá → `docs/data.bin`

## Cập nhật dữ liệu

```sh
python -P tools/parse.py "<thư mục PDF chặng 1>" private/data.json
python -P tools/build.py          # mật khẩu lấy từ private/password.txt
git add docs/data.bin && git commit -m "Update data" && git push
```

Đổi mật khẩu: sửa `private/password.txt` rồi chạy lại `build.py`.

Cần: `pip install pymupdf cryptography`.
