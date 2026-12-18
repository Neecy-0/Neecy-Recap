# Perubahan Worker: job latar dalam request, cadangan subrequest AI, cron hanya di GitHub Actions

Ekstrak di root repository (timpa file yang ada). Tidak ada perubahan workflow GitHub Actions,
tidak ada migrasi database, tidak ada perubahan pada `package.json` / lockfile.

## File
- wrangler.jsonc                          Worker `music-studio`; binding R2 `ARTWORK_STORAGE` -> bucket `neecap-r2`;
                                          tidak ada Cron Trigger (cron hanya di GitHub Actions)
- worker/index.ts                          scope budget per request + cadangan AI; respons langsung dikirim,
                                          penutupan scope (dan klien Postgres) diserahkan ke ctx.waitUntil
- src/server/app.ts                        impor budgetedFetch diperbaiki (penyebab deploy gagal);
                                          sync/enrich jalan di latar lagi (bukan 'queued' selamanya), dibatasi
                                          sepenggal di Worker dan ditandai [partial] bila terpotong
- src/server/platform/subrequestBudget.ts  batas keras 50; default 40 (SUBREQUEST_BUDGET); AI_SUBREQUEST_RESERVE=8
                                          (min(8, limit/5)) hanya untuk { allowReserved: true }; trackBackground()
- src/server/platform/background.ts        runInBackground(): tugas latar dilacak scope budget di Worker
- src/server/ai/aiJobService.ts            panggilan provider AI memakai { allowReserved: true }
- src/server/ai/aiCache.ts                 baca/tulis cache AI memakai { allowReserved: true }
- src/server/platform/__tests__/subrequestBudget.test.ts   SB-11..SB-13
- src/server/db/__tests__/workerRuntime.test.ts             W-1/W-6 disesuaikan
- CHANGELOG.md, AGENTS.md

## Catatan deploy
- Nama bucket R2 tidak boleh huruf besar/garis bawah; `ARTWORK_STORAGE` adalah nama binding (dibaca kode),
  sedangkan nama bucket tetap `neecap-r2` seperti baseline. Jika nama bucket Anda berbeda, ubah `bucket_name`.
- `secrets.required = ["DATABASE_URL"]` dipertahankan: secret harus sudah ada di Worker sebelum deploy.
- Verifikasi: `npx tsc --noEmit`, `npm test` (127 lulus), `npm run build`, `npx wrangler deploy --dry-run`.
