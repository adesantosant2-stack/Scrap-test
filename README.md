# Ayun — “Mas Otot”

Halaman film pendek lengkap dengan pemutar video bertoken. Film berdurasi 19,57 detik ini tidak disajikan sebagai berkas MP4 biasa. Setiap potongannya dibuka lewat gateway, disegel dengan token 12 detik, dikirim sebagai ciphertext AES-256-GCM, lalu dirakit di browser memakai MediaSource Extensions (MSE).

Dibangun **tanpa Next.js**: HTML + CSS + Vanilla JS, Vite untuk build, dan Vercel Node Functions untuk gateway dan halaman pemutar iframe.

- Pengunjung melihat: halaman editorial (hero, pemutar, cerita, pemain, di balik layar, FAQ, penutup, footer).
- Situs lain (mis. WordPress) menanam pemutar lewat iframe `/embed?id=...` yang hanya mau berjalan di dalam iframe dari domain yang diizinkan.
- Scraper melihat: satu endpoint `POST /api/gateway`, validasi Referer, ID embed tersegel, token terenkripsi di header, proof-of-work, dan respons biner yang bukan MP4.

> Catatan jujur: ini bukan DRM. Browser yang sah tetap memegang kunci di memori dan layar selalu bisa direkam. Tujuannya menaikkan biaya untuk scraper otomatis dan menjadi bahan latihan yang seru, bukan membuat pengambilan mustahil.

## Fitur

- **Halaman lengkap dan responsif** — nav sticky, menu seluler, ticker, cerita, kartu pemain, monitor aliran langsung, FAQ akordeon, ajakan memutar ulang, footer.
- **Pemutar MSE buatan sendiri** — kontrol putar/jeda, garis waktu dengan penanda babak, volume/bisu, layar penuh, pintasan keyboard, replay, status pemuatan, penanganan galat.
- **Token sangat singkat** — tiket pemutar berlaku **12 detik** (dapat diatur 10–15 detik), sekali pakai, terikat sesi + sidik perangkat + nomor bagian.
- **Berlapis** — proof-of-work SHA-256, sesi tersegel, tiket tersegel, kunci AES acak per permintaan, segmen terenkripsi AES-256-GCM, kode produksi diobfuscate, dan media privat di luar folder statis.
- **Tanpa URL media** — tidak ada `.mp4`, `.m4s`, atau `.m3u8` di `dist/` maupun di `public/`.
- **Khusus iframe** — halaman pemutar `/embed?id=...` hanya merender pemutar bila berjalan di dalam iframe; bila dibuka mandiri, halaman dialihkan ke halaman utama dan pemutar tidak dirakit.
- **Validasi Referer & Origin** — gateway menolak permintaan tanpa Referer atau dari origin di luar daftar izin (`AYUN_ALLOWED_PARENTS`).
- **Parameter ID terenkripsi & berbatas waktu** — `/embed` wajib membawa `id` tersegel AES-256-GCM yang terikat ke origin induk dan kedaluwarsa (`EMBED_TTL_SECONDS`, bawaan 300 detik). Sesi pemutaran ikut mati saat ID kedaluwarsa.
- **CSP frame-ancestors** — respons `/embed` hanya boleh dibingkai oleh origin induk yang tercantum di token.
- **Siap WordPress** — plugin PHP shortcode `[ayun_film]` ada di `wordpress/ayun-film/ayun-film.php`.
- **Jujur & transparan** — monitor di halaman hanya menampilkan status, bukan nilai token/kunci.

## Cara kerja keamanan

Semua permintaan lewat satu pintu: `POST /api/gateway` dengan badan JSON kecil.

Semua permintaan gateway wajib membawa header `Referer` dari origin yang diizinkan (host aplikasi sendiri atau `AYUN_ALLOWED_PARENTS`). Tanpa itu jawabannya `403 E_REF`.

| Kode | Nama | Masukan | Keluaran |
| --- | --- | --- | --- |
| `emb` | ID pemutar | — (Referer wajib dari origin yang diizinkan) | `i` (ID embed tersegel), `e` (kedaluwarsa) |
| `ch` | Tantangan | `f` (sidik perangkat), `i` (ID embed) | `c` (tantangan tersegel), `s` (seed), `d` (kesulitan) |
| `ses` | Sesi | `c`, `n` (jawaban PoW), `f`, `i` (ID embed yang sama) | `t` (token sesi tersegel), `e` (kedaluwarsa, dibatasi masa ID embed), `m` (metadata publik film) |
| `ls` | Sewa tiket | `p` (nomor bagian; `0` = init, `1..7` = segmen), header `authorization: Bearer <sesi>`, `x-ayun-fp` | `t` (tiket pemutar), `k` (kunci AES 256-bit), `v` (IV), `e` (kedaluwarsa) |
| `rd` | Baca bagian | `p`, header `x-ayun-ticket`, `x-ayun-fp` | Ciphertext biner `application/octet-stream` |

Lapisan yang dilewati pemutar:

1. **ID embed terenkripsi dan berbatas waktu.** Halaman `/embed` menolak permintaan tanpa `?id=` yang sah. ID disegel AES-256-GCM, berisi origin induk dan masa berlaku (`EMBED_TTL_SECONDS`, bawaan 300 detik, rentang 30–3600). `ch` dan `ses` wajib membawa ID yang sama; sesi tidak bisa hidup lebih lama dari ID.
2. **Khusus iframe.** `frame-ancestors` di CSP respons `/embed` hanya mengizinkan `'self'` dan origin induk dari token, jadi halaman tidak bisa dibingkai domain lain. Skrip halaman memeriksa `window.self !== window.top`; bila dibuka mandiri, pemutar tidak dirakit dan halaman dialihkan (`AYUN_PUBLIC_ORIGIN` atau `/`).
3. **Hotlink protection Referer.** Gateway memeriksa header `Referer` (dan `Origin` bila ada) untuk semua operasi. Permintaan tanpa Referer atau dari domain asing ditolak `403 E_REF` / `E_ORIGIN`.
4. **Proof-of-work.** Klien mencari nonce sehingga `SHA-256(seed + ":" + nonce)` diawali sejumlah nol heksadesimal (`POW_DIFFICULTY`, bawaan 3). Tantangan disegel AES-256-GCM, berumur 45 detik, terikat ke ID embed, dan hanya bisa dipakai sekali.
5. **Sesi.** Jawaban PoW diverifikasi. Sesi mengikat hash sidik perangkat dan dibatasi masa berlaku ID embed. Metadata film (jumlah bagian, durasi, MIME, babak) baru dikirim setelah sesi terbentuk.
6. **Tiket 12 detik.** Setiap bagian meminta tiket baru. Tiket berisi sesi, nomor bagian, hash sidik perangkat, kunci AES, dan IV; seluruhnya dienkripsi AES-256-GCM oleh server. Tiket tidak pernah masuk URL, `localStorage`, atau halaman.
7. **Sekali pakai & kedaluwarsa.** Setelah dipakai untuk `rd`, JTI tiket ditolak. Tiket yang lewat masa berlaku (10–15 detik) ditolak.
8. **Segmen terkunci.** `rd` mengenkripsi segmen dengan kunci+IV acak dari tiket, AAD = string tiket. Browser mendekripsi di memori dengan Web Crypto, lalu menempelkan hasilnya ke `SourceBuffer` MSE.
9. **Kode buram.** Saat build, bundle JavaScript diobfuscate (`javascript-obfuscator`): string array diacak, alur kontrol dilipat, nama fungsi diubah. Modul pemutar berada di chunk terpisah (`stream-*.js`).
10. **Media privat.** Video sumber dan segmen ada di `private/`, di luar `public/`. `vercel.json` hanya menyertakan `private/media/**` ke dalam bundel fungsi gateway.

### Batas yang perlu diketahui

- **Bukan DRM.** Rekaman layar, debugger, dan hook `MediaSource` tetap mungkin dilakukan.
- **Referer dan Origin bisa dipalsukan.** Klien seperti `curl` bisa menulis header sendiri. Validasi ini menaikkan usaha dan memblokir hotlink daring biasa, bukan penyerang yang memahami protokol.
- **Halaman yang sah tetap bisa disalin.** Siapa pun yang bisa membuka film di browser bisa mengambil alurnya, terutama di domain yang diizinkan. `frame-ancestors` dan cek `window.top` mencegah pembukaan mandiri dan pembingkaian di domain lain, bukan modifikasi halaman oleh pengguna sendiri.
- **Status sekali pakai bersifat upaya terbaik.** Daftar tiket terpakai dan pembatas laju disimpan di memori instance serverless. Replay dalam 12 detik dari instance lain secara teori masih bisa lolos. Untuk penegakan ketat lintas instance, sambungkan penyimpanan bersama (misalnya Redis/KV).
- **Rahasia produksi.** Tanpa `MEDIA_MASTER_SECRET`, server memakai rahasia pengembangan yang ada di kode. Isi variabel itu di Vercel sebelum dipakai serius.
- **Sisi klien selalu bisa dibaca.** Obfuscation menaikkan usaha, bukan rahasia kriptografis.

## Struktur proyek

```text
.
├── api/
│   ├── gateway.js            # Vercel Node Function gateway
│   └── embed.js              # Vercel Node Function halaman pemutar iframe (/embed)
├── server/
│   ├── gateway.js            # Inti gateway: segel, ID embed, PoW, sesi, tiket, enkripsi
│   └── embed.js              # Render halaman /embed + CSP frame-ancestors
├── src/
│   ├── main.js               # UI halaman, menu, reveal, monitor
│   ├── embed.js              # Bootstrap halaman /embed + cek window.top
│   ├── stream.js             # Pemutar: PoW, MSE, dekripsi, kontrol
│   └── style.css             # Desain & responsif
├── wordpress/
│   └── ayun-film/ayun-film.php  # Plugin WordPress shortcode [ayun_film]
├── scripts/
│   ├── build-media.mjs       # ffmpeg: segmen fMP4 + meta + gambar
│   └── issue-embed.mjs       # Terbitkan URL /embed?id=... untuk uji lokal
├── private/                  # TIDAK disajikan statis
│   ├── source/source.mp4     # video asli dari lampiran
│   └── media/                # init.mp4, seg_000..006.m4s, meta.json
├── public/
│   ├── images/               # poster & still dari video yang sama
│   └── favicon.svg
├── index.html
├── vite.config.js            # Plugin gateway/embed lokal + obfuscation build
├── vercel.json               # rewrite /embed, includeFiles media, header
├── .env.example
└── package.json
```

## Menjalankan lokal

Prasyarat: Node.js 20.19 atau lebih baru (disarankan 22/24).

```bash
npm install
npm run dev            # http://localhost:3000
# atau meniru build produksi:
npm run build
npm run preview        # http://localhost:3000
```

Mode `dev` dan `preview` memakai plugin Vite yang memanggil `handleGateway()` yang sama dengan Vercel Function, jadi alur token bisa diuji tanpa `vercel dev`.

Ingin mengubah konfigurasi? Ekspor variabel ke shell sebelum menjalankan server (lihat `.env.example`):

```bash
set -a; . ./.env; set +a
npm run dev
```

Tanpa itu, aplikasi tetap berjalan dengan nilai bawaan (token 12 detik, PoW 3, sesi 900 detik, rahasia pengembangan).

### Variabel lingkungan

| Variabel | Bawaan | Keterangan |
| --- | --- | --- |
| `MEDIA_MASTER_SECRET` | rahasia dev di kode | **Wajib diganti di produksi.** Gunakan `openssl rand -hex 32`. |
| `TOKEN_TTL_SECONDS` | `12` | Masa tiket pemutar. Dibatasi otomatis ke rentang 10–15. |
| `SESSION_TTL_SECONDS` | `900` | Masa sesi setelah PoW. Rentang 60–3600. |
| `POW_DIFFICULTY` | `3` | Jumlah nol heksadesimal di depan hash. 1–5. Semakin tinggi, semakin lambat. |
| `CHALLENGE_TTL_SECONDS` | `45` | Masa tantangan PoW. Rentang 10–120. |
| `EMBED_TTL_SECONDS` | `300` | Masa berlaku parameter ID pemutar `/embed`. Rentang 30–3600. |
| `AYUN_ALLOWED_PARENTS` | kosong | Daftar origin (pisah koma) yang boleh menanam pemutar dan memanggil gateway, mis. `https://situsanda.com`. Bila kosong, hanya host aplikasi sendiri. |
| `AYUN_PUBLIC_ORIGIN` | `/` | Tujuan pengalihan bila `/embed` dibuka di luar iframe. |
| `AYUN_MEDIA_DIR` | otomatis | Opsional; menunjuk folder berisi `meta.json` dan segmen. |

### Mengganti video

1. Ganti `private/source/source.mp4` dengan video vertikal Anda.
2. Sesuaikan `chapters`, judul, atau `SEGMENT_SECONDS` di `scripts/build-media.mjs` bila perlu.
3. Jalankan `npm run media` (butuh `ffmpeg` dan `ffprobe` di mesin lokal; Vercel tidak membutuhkannya saat build).
4. Perbarui teks halaman di `index.html` bila filmnya berbeda.

Skrip menghasilkan 7 segmen fMP4, `meta.json`, serta gambar `poster.jpg`, `still-crib.jpg`, dan `still-figure.jpg` dari video yang sama. Durasi total 19,5667 detik; segmen 3 detik.

## Deploy ke Vercel

### Lewat dashboard

1. Impor repositori GitHub ini di Vercel.
2. Framework terdeteksi **Vite**; biarkan Build Command `npm run build` dan Output Directory `dist` (sudah ditulis di `vercel.json`).
3. Tambahkan Environment Variables:
   - `MEDIA_MASTER_SECRET` = hasil `openssl rand -hex 32` (wajib untuk produksi),
   - `AYUN_ALLOWED_PARENTS` = origin situs induk yang boleh menanam iframe, mis. `https://situsanda.com,https://www.situsanda.com` (wajib bila memakai iframe/WordPress),
   - opsional `TOKEN_TTL_SECONDS=12`, `POW_DIFFICULTY=3`, `EMBED_TTL_SECONDS=300`, `AYUN_PUBLIC_ORIGIN`.
4. Deploy. Setelah mengubah environment variable, lakukan redeploy.

`vercel.json` sudah mengatur:

```json
"rewrites": [
  { "source": "/embed", "destination": "/api/embed" }
],
"functions": {
  "api/gateway.js": {
    "includeFiles": "private/media/**",
    "maxDuration": 10
  },
  "api/embed.js": {
    "maxDuration": 10
  }
}
```

Jadi `private/media` ikut masuk ke bundel fungsi, tetapi tidak pernah menjadi berkas statis.

## Embed di WordPress (PHP)

Pemutar `/embed` dirancang untuk ditanam lewat iframe di situs lain, termasuk WordPress. Plugin siap pakai ada di `wordpress/ayun-film/ayun-film.php`.

1. Set `AYUN_ALLOWED_PARENTS` di Vercel ke origin WordPress Anda, mis. `https://situsanda.com`. Bila situs memakai `www`, daftarkan juga `https://www.situsanda.com` (CSP `frame-ancestors` mencocokkan origin persis).
2. Salin folder `wordpress/ayun-film` ke `wp-content/plugins/`, lalu aktifkan plugin **Ayun Film Embed**.
3. Isi `AYUN_APP_URL` di plugin (atau di `wp-config.php`): `define('AYUN_APP_URL', 'https://app-anda.vercel.app');`
4. Tulis shortcode `[ayun_film]` di halaman/tulisan. Opsi: `[ayun_film max_width="420" title="Mas Otot"]`.

Cara kerjanya: saat shortcode dirender, server WordPress (PHP) memanggil `POST /api/gateway` dengan operasi `emb` dan header `Origin`/`Referer` situs Anda. Gateway memeriksa origin itu terhadap `AYUN_ALLOWED_PARENTS`, lalu mengembalikan ID tersegel berbatas waktu. Plugin menanam `<iframe src=".../embed?id=...">`. Plugin **tidak** memegang `MEDIA_MASTER_SECRET`.

Catatan:

- ID di-cache plugin sebentar lewat transient (maksimal 240 detik, mengikuti masa berlaku token). Bila situs memakai plugin cache halaman penuh, kecualikan halaman yang memuat shortcode ini agar ID tidak ikut ter-cache sampai kedaluwarsa. Buka halaman dengan `?ayun_refresh=1` untuk memaksa ID baru.
- Jika seseorang mengekstrak `src` iframe dari DevTools lalu membukanya di tab baru, halaman dialihkan ke halaman utama dan pemutar tidak dirender (`window.top`).
- Jika orang lain menyalin ID dan menanamnya di domainnya sendiri, browser memblokir iframe karena CSP `frame-ancestors`, dan gateway menolak bila Referer/Origin bukan domain terdaftar.
- ID kedaluwarsa sesuai `EMBED_TTL_SECONDS` (bawaan 5 menit). Setelah itu muat ulang halaman WordPress.

Untuk menguji lokal tanpa WordPress:

```bash
AYUN_ALLOWED_PARENTS=https://situsanda.com npm run embed -- https://situsanda.com 300 http://localhost:3000
# buka URL hasilnya di dalam <iframe> pada halaman dari origin yang diizinkan
```

### Lewat Vercel CLI

```bash
npm i -g vercel
vercel
vercel --prod
```

CLI akan meminta login di terminal Anda sendiri. Pastikan environment variable di atas sudah diatur di project Vercel sebelum `vercel --prod`.

## Latihan scraping

Cara paling mudah melihat sistem bekerja:

1. Jalankan halaman, buka **DevTools → Network**, filter `gateway`.
2. Tekan putar. Anda akan melihat satu `emb`, satu `ch`, satu `ses`, lalu pasangan `ls` + `rd` untuk bagian init dan tujuh segmen (total 19 permintaan untuk sekali pemutaran penuh dari awal).
3. Perhatikan:
   - semua permintaan membawa header `Referer`; permintaan tanpa Referer atau dari origin asing ditolak `403`;
   - op kode ada di badan permintaan JSON, bukan di URL;
   - `ch` dan `ses` membawa ID embed (`i`) yang disegel dan berbatas waktu; tanpa ID itu jawabannya `401 E_EMB`;
   - token sesi ada di header `authorization`; tiket ada di header `x-ayun-ticket`;
   - respons `rd` bertipe `application/octet-stream` dan tidak mengandung kotak `ftyp`, `moof`, atau `mdat` karena terenkripsi;
   - tiap tiket hanya hidup sekitar 12 detik dan langsung hangus setelah dipakai.
4. Untuk menyusun ulang film, scraper harus: meminta ID embed (`emb`) dengan Referer yang diizinkan, memecahkan PoW, membuat sesi dengan ID yang sama, menyewa tiket tepat waktu, membaca ciphertext, mendekripsi AES-256-GCM dengan AAD string tiket, lalu menyatukan `init` + segmen menjadi fMP4 yang valid.
5. Untuk menguji `/embed`: buka URL iframe di tab baru (harus dialihkan), lalu coba tanam di domain lain (diblokir `frame-ancestors`), atau panggil gateway tanpa Referer (ditolak `403`).

Kode pemutar di repositori ini adalah referensi yang sah untuk dipelajari. Tantangan sesungguhnya adalah menulis klien mandiri di bahasa lain (Python/Go/Node) tanpa menyalin mentah logika obfuscation-nya. Gunakan hanya untuk film milik Anda sendiri dan patuhi ketentuan layanan serta hukum yang berlaku.

## Lisensi & kredit

Film “Mas Otot” berasal dari video yang dilampirkan pemilik proyek. Seluruh teks narasi pemain, desain halaman, dan kode dibuat untuk proyek latihan ini.

Stack: HTML, CSS, Vanilla JavaScript, Vite, `javascript-obfuscator`, Fontsource (Fraunces, DM Sans, Caveat), Vercel Node Functions, Web Crypto API, MediaSource Extensions.
