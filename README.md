# Ayun — “Mas Otot”

Halaman film pendek lengkap dengan pemutar video bertoken. Film berdurasi 19,57 detik ini tidak disajikan sebagai berkas MP4 biasa. Setiap potongannya dibuka lewat gateway, disegel dengan token 12 detik, dikirim sebagai ciphertext AES-256-GCM, lalu dirakit di browser memakai MediaSource Extensions (MSE).

Dibangun **tanpa Next.js**: HTML + CSS + Vanilla JS, Vite untuk build, dan satu Vercel Node Function untuk gateway.

- Pengunjung melihat: halaman editorial (hero, pemutar, cerita, pemain, di balik layar, FAQ, penutup, footer).
- Scraper melihat: satu endpoint `POST /api/gateway`, token terenkripsi di header, proof-of-work, dan respons biner yang bukan MP4.

> Catatan jujur: ini bukan DRM. Browser yang sah tetap memegang kunci di memori dan layar selalu bisa direkam. Tujuannya menaikkan biaya untuk scraper otomatis dan menjadi bahan latihan yang seru, bukan membuat pengambilan mustahil.

## Fitur

- **Halaman lengkap dan responsif** — nav sticky, menu seluler, ticker, cerita, kartu pemain, monitor aliran langsung, FAQ akordeon, ajakan memutar ulang, footer.
- **Pemutar MSE buatan sendiri** — kontrol putar/jeda, garis waktu dengan penanda babak, volume/bisu, layar penuh, pintasan keyboard, replay, status pemuatan, penanganan galat.
- **Token sangat singkat** — tiket pemutar berlaku **12 detik** (dapat diatur 10–15 detik), sekali pakai, terikat sesi + sidik perangkat + nomor bagian.
- **Berlapis** — proof-of-work SHA-256, sesi tersegel, tiket tersegel, kunci AES acak per permintaan, segmen terenkripsi AES-256-GCM, kode produksi diobfuscate, dan media privat di luar folder statis.
- **Tanpa URL media** — tidak ada `.mp4`, `.m4s`, atau `.m3u8` di `dist/` maupun di `public/`.
- **Jujur & transparan** — monitor di halaman hanya menampilkan status, bukan nilai token/kunci.

## Cara kerja keamanan

Semua permintaan lewat satu pintu: `POST /api/gateway` dengan badan JSON kecil.

| Kode | Nama | Masukan | Keluaran |
| --- | --- | --- | --- |
| `ch` | Tantangan | `f` (sidik perangkat) | `c` (tantangan tersegel), `s` (seed), `d` (kesulitan) |
| `ses` | Sesi | `c`, `n` (jawaban PoW), `f` | `t` (token sesi tersegel), `e` (kedaluwarsa), `m` (metadata publik film) |
| `ls` | Sewa tiket | `p` (nomor bagian; `0` = init, `1..7` = segmen), header `authorization: Bearer <sesi>`, `x-ayun-fp` | `t` (tiket pemutar), `k` (kunci AES 256-bit), `v` (IV), `e` (kedaluwarsa) |
| `rd` | Baca bagian | `p`, header `x-ayun-ticket`, `x-ayun-fp` | Ciphertext biner `application/octet-stream` |

Lapisan yang dilewati pemutar:

1. **Proof-of-work.** Klien mencari nonce sehingga `SHA-256(seed + ":" + nonce)` diawali sejumlah nol heksadesimal (`POW_DIFFICULTY`, bawaan 3). Tantangan disegel AES-256-GCM, berumur 45 detik, dan hanya bisa dipakai sekali.
2. **Sesi.** Jawaban PoW diverifikasi. Sesi berlaku 15 menit (bawaan) dan mengikat hash sidik perangkat. Metadata film (jumlah bagian, durasi, MIME, babak) baru dikirim setelah sesi terbentuk.
3. **Tiket 12 detik.** Setiap bagian meminta tiket baru. Tiket berisi sesi, nomor bagian, hash sidik perangkat, kunci AES, dan IV; seluruhnya dienkripsi AES-256-GCM oleh server. Tiket tidak pernah masuk URL, `localStorage`, atau halaman.
4. **Sekali pakai & kedaluwarsa.** Setelah dipakai untuk `rd`, JTI tiket ditolak. Tiket yang lewat masa berlaku (10–15 detik) ditolak. Gerbang juga memeriksa `Origin` dan mencocokkan sidik perangkat.
5. **Segmen terkunci.** `rd` mengenkripsi segmen dengan kunci+IV acak dari tiket, AAD = string tiket. Browser mendekripsi di memori dengan Web Crypto, lalu menempelkan hasilnya ke `SourceBuffer` MSE.
6. **Kode buram.** Saat build, bundle JavaScript diobfuscate (`javascript-obfuscator`): string array diacak, alur kontrol dilipat, nama fungsi diubah. Modul pemutar berada di chunk terpisah (`stream-*.js`).
7. **Media privat.** Video sumber dan segmen ada di `private/`, di luar `public/`. `vercel.json` hanya menyertakan `private/media/**` ke dalam bundel fungsi gateway.

### Batas yang perlu diketahui

- **Bukan DRM.** Rekaman layar, debugger, dan hook `MediaSource` tetap mungkin dilakukan.
- **Status sekali pakai bersifat upaya terbaik.** Daftar tiket terpakai dan pembatas laju disimpan di memori instance serverless. Replay dalam 12 detik dari instance lain secara teori masih bisa lolos. Untuk penegakan ketat lintas instance, sambungkan penyimpanan bersama (misalnya Redis/KV).
- **Rahasia produksi.** Tanpa `MEDIA_MASTER_SECRET`, server memakai rahasia pengembangan yang ada di kode. Isi variabel itu di Vercel sebelum dipakai serius.
- **Sisi klien selalu bisa dibaca.** Obfuscation menaikkan usaha, bukan rahasia kriptografis.

## Struktur proyek

```text
.
├── api/
│   └── gateway.js            # Vercel Node Function (satu pintu)
├── server/
│   └── gateway.js            # Inti gateway: segel, PoW, sesi, tiket, enkripsi
├── src/
│   ├── main.js               # UI halaman, menu, reveal, monitor
│   ├── stream.js             # Pemutar: PoW, MSE, dekripsi, kontrol
│   └── style.css             # Desain & responsif
├── scripts/
│   └── build-media.mjs       # ffmpeg: segmen fMP4 + meta + gambar
├── private/                  # TIDAK disajikan statis
│   ├── source/source.mp4     # video asli dari lampiran
│   └── media/                # init.mp4, seg_000..006.m4s, meta.json
├── public/
│   ├── images/               # poster & still dari video yang sama
│   └── favicon.svg
├── index.html
├── vite.config.js            # Plugin gateway lokal + obfuscation build
├── vercel.json               # includeFiles media + header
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
   - opsional `TOKEN_TTL_SECONDS=12`, `POW_DIFFICULTY=3`.
4. Deploy. Setelah mengubah environment variable, lakukan redeploy.

`vercel.json` sudah mengatur:

```json
"functions": {
  "api/gateway.js": {
    "includeFiles": "private/media/**",
    "maxDuration": 10
  }
}
```

Jadi `private/media` ikut masuk ke bundel fungsi, tetapi tidak pernah menjadi berkas statis.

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
2. Tekan putar. Anda akan melihat satu `ch`, satu `ses`, lalu pasangan `ls` + `rd` untuk bagian init dan tujuh segmen (total 18 permintaan untuk sekali pemutaran penuh dari awal).
3. Perhatikan:
   - op kode ada di badan permintaan JSON, bukan di URL;
   - token sesi ada di header `authorization`; tiket ada di header `x-ayun-ticket`;
   - respons `rd` bertipe `application/octet-stream` dan tidak mengandung kotak `ftyp`, `moof`, atau `mdat` karena terenkripsi;
   - tiap tiket hanya hidup sekitar 12 detik dan langsung hangus setelah dipakai.
4. Untuk menyusun ulang film, scraper harus: memecahkan PoW, membuat sesi, menyewa tiket tepat waktu, membaca ciphertext, mendekripsi AES-256-GCM dengan AAD string tiket, lalu menyatukan `init` + segmen menjadi fMP4 yang valid.

Kode pemutar di repositori ini adalah referensi yang sah untuk dipelajari. Tantangan sesungguhnya adalah menulis klien mandiri di bahasa lain (Python/Go/Node) tanpa menyalin mentah logika obfuscation-nya. Gunakan hanya untuk film milik Anda sendiri dan patuhi ketentuan layanan serta hukum yang berlaku.

## Lisensi & kredit

Film “Mas Otot” berasal dari video yang dilampirkan pemilik proyek. Seluruh teks narasi pemain, desain halaman, dan kode dibuat untuk proyek latihan ini.

Stack: HTML, CSS, Vanilla JavaScript, Vite, `javascript-obfuscator`, Fontsource (Fraunces, DM Sans, Caveat), Vercel Node Functions, Web Crypto API, MediaSource Extensions.
