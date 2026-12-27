NEECAP AI MODULE

Technical Architecture & Implementation Contract

Project: Neecy-Recap
Module: src/server/ai/
Status: Active
Scope: Initial AI implementation
Language: TypeScript

﹟ PURPOSE

Membangun modul AI yang independen dari provider, terukur, dapat diperluas, dan terintegrasi dengan arsitektur Neecap.

Modul AI bertanggung jawab atas analisis, klasifikasi, koreksi metadata berbasis kandidat, serta generasi narasi.

Modul AI tidak boleh mengambil alih fungsi utama pengarsipan scrobble, normalisasi deterministik, atau pengelolaan metadata sumber.

﹟ ARCHITECTURE DECISIONS

Komponen\tKeputusan
Primary provider\tGemini Direct API
Fallback 1\tOpenRouter
Fallback 2\tCloudflare Workers AI
Model selection\tPer task configuration
Fallback policy\tConditional berdasarkan error
Cache\tCloudflare R2
Database\tNeon PostgreSQL
Execution\tCloudflare Queues
Budget\tRequest-level limits only
Metadata approval\tManual approval
Booklet AI role\tEditorial interpretation
Concurrency\tDitentukan setelah audit CPU
Implementation language\tTypeScript

2.1 Provider Priority

Urutan provider:

1. Gemini.
2. OpenRouter.
3. Cloudflare Workers AI.

Fallback hanya dijalankan apabila jenis kegagalan memenuhi kebijakan fallback dan provider berikutnya memenuhi capability requirements task.

Provider tidak boleh dipanggil apabila kegagalan berasal dari input yang tidak valid atau konfigurasi aplikasi yang salah.

2.2 Model Selection

Model ditentukan melalui konfigurasi masing-masing task.

Model ID tidak boleh ditanam langsung dalam implementasi task.

Pergantian model tidak boleh mengharuskan perubahan kontrak task selama input dan output tetap kompatibel.

﹟ DIRECTORY STRUCTURE

Struktur dasar yang dipertahankan:

src/server/ai/
  ports/
    aiProvider.ts
    aiTask.ts
    aiCachePort.ts
    budgetPort.ts
    errors.ts
  tasks/
    index.ts
    metadataCorrection.ts
    genreClassify.ts
    bookletSummary.ts
    translateBooklet.ts
  providers/
    index.ts
    openAiCompatible.ts
    gemini.ts
    workersAi.ts
    presets.ts
    fallback.ts
    r2Cache.ts
  composition/
    createAiRuntime.ts
  application/
    runAiBatch.ts
    aiService.ts
  validation/
    validateTaskInput.ts
    validateTaskOutput.ts
  observability/
    aiLogger.ts
    aiMetrics.ts
  index.ts

3.1 Dependency Rules

Ports

* Tidak bergantung pada adapter atau modul fitur.
* Mendefinisikan kontrak komunikasi.

Tasks

* Hanya mengimpor ports.
* Tidak mengenal provider konkret.
* Tidak mengakses database secara langsung.

Providers

* Hanya bergantung pada ports dan errors.
* Tidak mengenal implementasi task.
* Bertanggung jawab atas komunikasi dengan layanan eksternal.

Composition

* Satu-satunya tempat membaca environment dan merakit runtime.
* Menghubungkan provider, cache, routing, dan application services.

Application

* Mengelola lifecycle eksekusi.
* Tidak bergantung pada adapter konkret.
* Menangani validasi, cache, retry, dan hasil eksekusi.

﹟ PROVIDER CONTRACT

4.1 AiProvider

Setiap provider harus memenuhi kontrak yang sama.

interface AiProvider {
  id: string;
  capabilities: AiProviderCapabilities;
  complete(
    request: AiCompletionRequest
  ): Promise<AiCompletionResult>;
}

Provider capabilities:

interface AiProviderCapabilities {
  structuredOutput: boolean;
  streaming: boolean;
  supportsBatch: boolean;
  maxContextTokens?: number;
}

4.2 Provider adapters

Gemini

* Menggunakan native Gemini API.
* Autentikasi melalui GEMINI_API_KEY.

OpenRouter

* Menggunakan OpenAI-compatible API.
* Autentikasi melalui OPENROUTER_API_KEY.

Workers AI

* Menggunakan native Cloudflare AI binding.
* Menggunakan WORKERS_AI_BINDING.
* Tidak memerlukan API key tambahan.

4.3 Provider response normalization

Semua adapter wajib menghasilkan format respons yang konsisten.

Minimal mencakup:

* Output.
* Provider ID.
* Model ID.
* Input tokens.
* Output tokens.
* Latency.
* Provider request ID jika tersedia.

Respons mentah provider tidak boleh diteruskan ke task.

﹟ TASK CONTRACT

Seluruh task harus mendefinisikan:

1. Task ID.
2. Task version.
3. Input schema.
4. Output schema.
5. Prompt version.
6. Model configuration.
7. Required provider capabilities.
8. Request limits.
9. Validation rules.

5.1 Genre Classification

ID: genreClassify

Tujuan: klasifikasi genre musik berdasarkan metadata yang tersedia.

Input:

interface GenreClassifyInput {
  artist: string;
  album?: string;
  tracks?: string[];
  existingGenres?: string[];
}

Output:

interface GenreClassifyOutput {
  mainGenre: string;
  subGenre: string | null;
  confidence: number;
  reasoning: string;
}

Ketentuan:

* Genre mengikuti taksonomi Neecap.
* Confidence berada pada rentang 0 sampai 1.
* AI tidak boleh membuat kategori baru tanpa validasi.
* Hasil AI merupakan kandidat klasifikasi.
* AI tidak mengubah database secara langsung.

5.2 Booklet Summary

ID: bookletSummary

Tujuan: interpretasi editorial atas statistik mendengarkan musik.

Input mencakup:

* Periode.
* Statistik agregat.
* Top artists.
* Top albums.
* Listening patterns.

Output:

interface BookletSummaryOutput {
  headline: string;
  summary: string;
  observations: string[];
  highlights: string[];
}

Ketentuan:

* Statistik dihitung secara deterministik.
* AI bertugas menginterpretasikan statistik.
* AI tidak boleh mengarang angka.
* AI tidak boleh mengubah ranking.
* Narasi harus sesuai periode yang diminta.
* Hasil mengikuti gaya editorial Booklet Neecap.

5.3 Translate Booklet

ID: translateBooklet

Tujuan: menerjemahkan konten editorial Booklet.

Input:

* Source language.
* Target language.
* Headline.
* Summary.
* Observations.
* Highlights.

Output mempertahankan struktur input.

Ketentuan:

* Nama artis, album, dan lagu dipertahankan.
* Angka dan tanggal tidak boleh berubah.
* Tidak boleh menambahkan interpretasi baru.
* Hasil wajib melewati validasi struktur dan konten.

5.4 Metadata Correction

ID: metadataCorrection

Tujuan: menghasilkan kandidat koreksi metadata musik.

Input:

* Entity type.
* Entity ID.
* Current metadata.
* Source metadata jika tersedia.

Output:

interface MetadataCorrectionOutput {
  proposedChanges: Record<string, unknown>;
  confidence: number;
  reasoning: string;
  evidence: string[];
}

Ketentuan wajib:

* AI hanya menghasilkan kandidat perubahan.
* AI tidak mempunyai akses langsung untuk UPDATE database.
* Kandidat harus melewati validasi.
* Persetujuan pengguna wajib sebelum perubahan diterapkan.
* Metadata manual tidak boleh tertimpa.
* Metadata Available tidak boleh diturunkan akibat hasil AI.
* Penerapan mengikuti repository dan kebijakan metadata Neecap yang berlaku.

Lifecycle:

proposed
   |
   v
validated
   |
   v
approved
   |
   v
applied

Status tambahan: rejected.

﹟ FALLBACK CONTRACT

Fallback menggunakan urutan provider yang telah ditetapkan.

6.1 Error classification

Error\tTindakan
Network timeout\tRetry terbatas, kemudian fallback
HTTP 429\tHormati Retry-After, kemudian fallback sesuai batas
HTTP 5xx\tRetry terbatas, kemudian fallback
Invalid API key\tConfiguration error, hentikan
Invalid input\tHentikan tanpa fallback
Invalid output\tRetry terbatas, kemudian fallback
Unsupported capability\tLewati provider
Budget/request limit exceeded\tHentikan request

6.2 Fallback requirements

* Maksimal satu percobaan per provider dalam satu fallback chain setelah retry policy diterapkan.
* Provider berikutnya harus memenuhi capability requirements.
* Semua percobaan dicatat.
* Penggunaan token setiap percobaan dicatat terpisah.
* Fallback tidak boleh menyebabkan job dieksekusi dua kali.
* Seluruh provider gagal menghasilkan status failed.

﹟ CACHE CONTRACT

Cache menggunakan R2 melalui AiCachePort.

Binding yang digunakan:

ARTWORK_STORAGE

Bucket:

neecap-r2

Cache key harus mempertimbangkan:

* Task ID.
* Task version.
* Prompt version.
* Schema version.
* Normalized input hash.

Contoh:

ai:genreClassify:v1:p1:s1:HASH

Ketentuan:

* Hasil harus lolos validasi sebelum disimpan.
* Input identik dengan versi identik harus menghasilkan cache hit.
* Perubahan input atau versi harus menghasilkan cache miss.
* Setiap task memiliki kebijakan invalidasi.
* Cache tidak menyimpan API credentials.
* Cache tidak menjadi sumber kebenaran status job.

﹟ REQUEST LIMIT CONTRACT

Keputusan: tidak menggunakan global budget maupun per-task monetary budget.

Tidak ada batas pengeluaran global harian atau bulanan dalam kontrak ini.

Namun, setiap request wajib memiliki pembatasan teknis.

Batas yang wajib tersedia:

* Maximum input tokens.
* Maximum output tokens.
* Request timeout.
* Retry limit.
* Maximum request size.
* Provider-specific limits.

Nilai numerik ditentukan melalui audit model dan pengujian.

8.1 Usage tracking

Walaupun tidak menggunakan budget allocation, seluruh penggunaan tetap dicatat.

Minimal:

* Request ID.
* Task ID.
* Provider.
* Model.
* Input tokens.
* Output tokens.
* Estimated cost jika tersedia.
* Latency.
* Cache hit.
* Retry count.
* Final status.

budgetPort.ts harus disesuaikan menjadi request-limit guard dan usage accounting abstraction.

Tidak boleh mempertahankan mekanisme global budget reservation yang sudah tidak sesuai dengan keputusan ini.

﹟ QUEUE CONTRACT

Eksekusi menggunakan Cloudflare Queues.

9.1 Job lifecycle

pending
   |
   v
processing
   |
   +---- completed
   |
   +---- retrying
   |
   +---- failed
   |
   +---- budget_exceeded
   |
   +---- cancelled

budget_exceeded dipertahankan sebagai status kompatibilitas untuk batas request atau provider limit yang tercapai, bukan global budget.

9.2 Queue requirements

* Job ID stabil.
* Idempotency key.
* Status job disimpan di Neon.
* Queue menjadi mekanisme delivery.
* Consumer harus idempotent.
* Retry menggunakan exponential backoff.
* Dead-letter queue tersedia.
* Job recovery tersedia.
* Concurrency ditentukan setelah audit CPU dan simulasi.

9.3 Separation of concerns

Pengajuan job dan eksekusi job harus terpisah.

AI execution tidak boleh berjalan di dalam lifecycle Scrobble Sync atau menghambat dashboard.

﹟ DATA PERSISTENCE

Data\tStorage
AI cache\tCloudflare R2
Job status\tNeon
Usage logs\tNeon
Execution metadata\tNeon
Metadata correction candidates\tNeon
API credentials\tCloudflare Secrets

Sebelum membuat tabel baru, wajib audit skema dan implementasi existing.

Tidak boleh menduplikasi fungsi aiJobService.ts, aiCache.ts, atau repository yang sudah tersedia.

﹟ SECURITY AND DATA INTEGRITY

Ketentuan wajib:

1. AI tidak mempunyai akses langsung ke database.
2. API credentials hanya tersedia di server runtime.
3. Input eksternal diperlakukan sebagai data tidak tepercaya.
4. Output AI wajib divalidasi.
5. Prompt injection harus diantisipasi.
6. Metadata manual harus dilindungi.
7. Raw scrobble tidak boleh diubah oleh AI.
8. AI tidak boleh menjadi dependensi Scrobble Sync.
9. Setiap perubahan metadata harus mempunyai audit trail.
10. Hasil AI yang gagal validasi tidak boleh disimpan sebagai hasil final.

﹟ IMPLEMENTATION PHASES

Phase 0: Repository Audit

Audit:

* aiJobService.ts.
* aiCache.ts.
* Database schema.
* wrangler.jsonc.
* Existing queue infrastructure.
* Existing Worker execution paths.
* Environment configuration.
* Existing metadata protection rules.

Output:

* Existing component inventory.
* Gap analysis.
* Dependency map.
* File change proposal.
* CPU and execution risk assessment.

Tidak ada implementasi sebelum audit selesai.

Phase 1: Core Contracts

Implementasi ports dan validation contracts.

Output: fondasi provider-independent.

Phase 2: Provider Adapters

Implementasi Gemini, OpenRouter, Workers AI, dan conditional fallback.

Output: ketiga provider terintegrasi.

Phase 3: Runtime Infrastructure

Implementasi runtime composition, R2 cache, request limits, usage tracking, queue producer dan consumer.

Output: AI execution infrastructure.

Phase 4: Task Implementation

Urutan:

1. Genre Classification.
2. Booklet Summary.
3. Translate Booklet.
4. Metadata Correction.

Output: empat task terintegrasi.

Phase 5: Integration Testing

Pengujian:

* Provider compatibility.
* Fallback behavior.
* Structured output.
* Cache invalidation.
* Request limits.
* Queue retry.
* Idempotency.
* CPU consumption.
* Metadata integrity.
* Booklet factual consistency.

Phase 6: Production Readiness

Deployment hanya setelah acceptance criteria terpenuhi dan hasil pengujian disetujui.

﹟ ACCEPTANCE CRITERIA

Area\tPersyaratan
Provider\tTiga provider mengikuti satu kontrak
Model\tKonfigurasi per task
Fallback\tConditional berdasarkan error
Cache\tValidasi dan invalidasi benar
Request limits\tSetiap request memiliki batas
Usage\tSeluruh penggunaan terlacak
Queue\tRetry dan recovery berfungsi
Metadata\tPersetujuan manual wajib
Booklet\tStatistik tetap deterministik
Translation\tStruktur dan angka konsisten
Security\tTidak ada akses database langsung dari task
Performance\tTidak mengganggu fungsi utama Neecap

﹟ GOVERNANCE AND IMPLEMENTATION BOUNDARIES

Dokumen ini merupakan spesifikasi teknis yang menjadi acuan implementasi.

Ketentuan:

* Tidak mengubah repo secara otomatis.
* Tidak melakukan commit.
* Tidak melakukan deployment.
* Tidak mengubah database production.
* Tidak mengubah kontrak persistence, ListenBrainz, MusicBrainz, atau CAA yang sudah berlaku.
* Perubahan arsitektur yang berisiko harus diajukan untuk persetujuan.
* Implementasi dan perubahan yang disetujui dicatat melalui CHANGELOG.md.

Audit terlebih dahulu sebelum menentukan file yang perlu diubah.

﹟ OPEN ITEMS

Hal berikut belum ditetapkan secara numerik dan harus diselesaikan melalui audit:

1. Model ID final untuk masing-masing task dan provider.
2. Request token limits.
3. Timeout dan retry values.
4. Queue batch size.
5. Provider concurrency.
6. R2 cache TTL dan invalidation policy.
7. Biaya aktual dan estimasi penggunaan.
8. Skema database tambahan jika memang diperlukan.

Nilai tersebut tidak boleh ditebak atau ditanam permanen sebelum pengujian.

﹟ END OF TECHNICAL CONTRACT

Implementation status: Not started.
Repository modifications: None.
Next authorized activity: Repository audit and implementation gap analysis.
