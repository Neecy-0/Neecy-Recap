# Perubahan Worker: job latar dalam request, cadangan subrequest AI, cron hanya di GitHub Actions, fix cross-request promise

Ekstrak di root repository (timpa file yang ada). Workflow GitHub Actions tidak diubah, tidak ada migrasi database.
`package.json` hanya berubah pada skrip `test` (menambah file tes baru); dependensi dan lockfile tidak berubah.

## Perbaikan terbaru (error saat simpan username)
- Pesan: "This promise was created by a request that has since ended, so it can never settle"
  (handle_cross_request_promise_resolution), lalu data Neon tidak muncul.
- Penyebab: `PersistenceStore.ensureInitialized()` menyimpan SATU `initPromise` di singleton modul. Request pertama
  membuatnya (koneksi Postgres + cek skema + hidrasi); request lain (termasuk PUT /api/v1/settings) menunggu
  promise itu. Setelah request pembuatnya selesai, promise tidak bisa settle lagi; bootstrap yang gagal pun
  tersimpan selamanya sehingga store tidak pernah terhidrasi.
- Perbaikan (src/server/persistence/store.ts): inisialisasi berjalan di konteks request yang sedang aktif dan
  hanya dibagi di dalam invocation itu (`scope.resource`); kegagalan tidak di-cache (request berikutnya mencoba
  lagi); proyeksi Neon dibaca ulang maksimal tiap 30 detik agar data dari GitHub Actions muncul tanpa restart;
  `enqueueNeonWrite()` di Worker memakai `scope.trackBackground()`.
- Tes baru: src/server/persistence/__tests__/storeNeonLifecycle.test.ts (ST-1..ST-3).

## File
- wrangler.jsonc                          Worker `music-studio`; R2 binding `ARTWORK_STORAGE` -> bucket `neecap-r2`;
                                          tidak ada Cron Trigger (cron hanya di GitHub Actions)
- worker/index.ts                          scope budget per request + cadangan AI; respons langsung dikirim,
                                          penutupan scope (dan klien Postgres) diserahkan ke ctx.waitUntil
- src/server/app.ts                        impor budgetedFetch diperbaiki; sync/enrich jalan di latar (202),
                                          dibatasi sepenggal di Worker, ditandai [partial] bila terpotong
- src/server/platform/subrequestBudget.ts  batas keras 50; default 40 (SUBREQUEST_BUDGET); AI_SUBREQUEST_RESERVE=8
                                          hanya untuk { allowReserved: true }; trackBackground()
- src/server/platform/background.ts        runInBackground(): tugas latar dilacak scope budget di Worker
- src/server/ai/aiJobService.ts            panggilan provider AI memakai { allowReserved: true }
- src/server/ai/aiCache.ts                 baca/tulis cache AI memakai { allowReserved: true }
- src/server/persistence/store.ts          inisialisasi Neon per-request + refresh TTL 30 dtk + write scope
- src/server/persistence/__tests__/storeNeonLifecycle.test.ts   ST-1..ST-3
- src/server/platform/__tests__/subrequestBudget.test.ts        SB-11..SB-13
- src/server/db/__tests__/workerRuntime.test.ts                 W-1/W-6 disesuaikan
- package.json                             skrip test menambah storeNeonLifecycle.test.ts
- CHANGELOG.md, AGENTS.md

## Catatan deploy
- Nama bucket R2 tidak boleh huruf besar/garis bawah; `ARTWORK_STORAGE` adalah nama binding (dibaca kode),
  sedangkan nama bucket tetap `neecap-r2` seperti baseline. Jika nama bucket Anda berbeda, ubah `bucket_name`.
- `secrets.required = ["DATABASE_URL"]` dipertahankan: secret harus sudah ada di Worker sebelum deploy.
- Verifikasi: `npx tsc --noEmit`, `npm test` (130 lulus), `npm run build`, `npx wrangler deploy --dry-run`.
