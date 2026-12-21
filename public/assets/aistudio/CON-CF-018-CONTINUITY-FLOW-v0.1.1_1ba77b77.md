# CON-CF-018: Continuity Flow

| Atribut | Nilai |
|---|---|
| ID Kontrak | `CON-CF-018` |
| Model | Model Visualisasi 18, Continuity Flow |
| Versi | `0.1.1` |
| Status | **Proposed, menunggu persetujuan manual** |
| Jenis kontrak | Kontrak model visualisasi dan integrasi |
| Referensi visual | `inverted_sankey_customizer_top_artist_continuity_flow.html` |
| Bahasa implementasi Neecap | TypeScript |

> Dokumen ini mencatat keputusan produk dan teknis yang telah dibahas untuk Continuity Flow. Statusnya masih berupa usulan kontrak, bukan izin implementasi. Dokumen ini tidak mengotorisasi perubahan repository, migrasi database, maupun commit.

> Revisi `0.1.1`: menambahkan Bagian 23 berisi cuplikan kode referensi dari HTML prototipe. Revisi ini hanya memperkaya dokumentasi rekonstruksi visual, tidak mengubah file HTML dan tidak mengubah keputusan produk pada Bagian 1–22.

---

## 1. Tujuan

Continuity Flow adalah model visualisasi ke-18 Neecap. Model ini memperlihatkan keberadaan, keberlanjutan, perubahan peringkat, keluarnya entitas dari ranking, dan kemunculan kembali entitas sepanjang sejumlah periode waktu.

Model ini **tidak terikat pada satu jenis data**. Artist hanya salah satu dimensi entitas yang bisa divisualisasikan, bukan identitas utama model.

Model mempertahankan karakter visual dari prototipe HTML Inverted-S:

- periode disusun berurutan dengan arah aliran serpentine yang bergantian;
- node entitas ditempatkan berdasarkan ranking;
- ribbon menghubungkan kontinuitas antarperiode;
- koneksi U-turn menghubungkan baris atau kelompok periode yang berurutan;
- warna entitas konsisten lintas periode;
- tersedia inspeksi dan isolasi interaktif;
- kanvas editorial berorientasi portrait, dengan tampilan responsif dan ekspor.

HTML yang diberikan menjadi referensi visual. Dataset Artist yang di-hardcode, jumlah sepuluh periode, variabel JavaScript global, dan konstanta geometri tetap dari prototipe **bukan** bagian dari kontrak integrasi.

## 2. Istilah normatif

Istilah **WAJIB**, **DILARANG**, **SEBAIKNYA**, dan **BOLEH** memiliki arti sebagai berikut:

- **WAJIB**: persyaratan yang harus dipenuhi.
- **DILARANG**: perilaku yang tidak diperbolehkan.
- **SEBAIKNYA**: perilaku yang diharapkan, kecuali ada alasan teknis yang terdokumentasi.
- **BOLEH**: perilaku opsional yang tetap diizinkan.

## 3. Prinsip dasar model

1. **Independen terhadap data.** Model DILARANG bergantung pada field, label, ID, atau daftar entitas khusus Artist.
2. **Visibilitas berbasis ranking.** Node ditampilkan berdasarkan aturan Top N yang dipilih. Entitas di luar Top N tidak ditampilkan pada periode tersebut, meskipun aktivitasnya masih ada.
3. **Batas data normalized.** Worker atau jalur data visualisasi WAJIB membaca data normalized Neecap, bukan payload RAW provider.
4. **Fleksibilitas temporal.** Pengguna WAJIB bisa mengubah jumlah periode dan durasi interval.
5. **Kontinuitas identitas.** Entitas yang muncul kembali WAJIB mempertahankan identitas dan warna ketika identity key-nya merujuk pada entitas yang sama.
6. **Kesetiaan visual.** Layout adaptif WAJIB mempertahankan aliran serpentine dan koneksi U-turn yang berkesinambungan seperti prototipe.
7. **Integritas metrik.** Visual engine WAJIB mempertahankan makna nilai yang diberikan data layer normalized. Penskalaan visual bukan normalisasi statistik.
8. **Absensi yang eksplisit.** Entitas di luar ranking, aktivitas nol, dan data tidak tersedia DILARANG diperlakukan sebagai kondisi yang sama dalam logika analisis.

## 4. Ruang lingkup

### 4.1 Termasuk

- Satu atau beberapa dimensi entitas dalam satu instance Continuity Flow.
- Pemilihan data melalui adapter.
- Pemilihan Top N per periode maupun global.
- Jumlah periode dan interval yang bisa diatur pengguna.
- Periode berdurasi sama maupun durasi khusus.
- Kontinuitas berbasis ranking dan historical trace untuk re-entry.
- Relasi lintas dimensi jika data relasinya tersedia dan diaktifkan.
- Layout serpentine adaptif.
- Konfigurasi warna, tema, geometri, label, kepadatan, dan tampilan.
- Inspeksi node, riwayat entitas, dan ribbon.
- Mode highlight dan isolation.
- Penyimpanan Workspace dengan mode snapshot atau live refresh.
- Ekspor SVG dan PNG.

### 4.2 Tidak termasuk atau tidak tersirat

- Pipeline baru untuk akuisisi RAW atau sinkronisasi provider.
- Pembacaan payload RAW provider secara langsung oleh Worker visualisasi.
- Skema database baru atau migrasi database.
- Kewajiban mendukung beberapa metrik sekaligus dalam satu instance.
- Ekspor PDF.
- Penggantian arsitektur data normalized Neecap.
- Pengubahan urutan node ranking untuk mengurangi persilangan ribbon.
- Penampilan seluruh entitas yang memiliki aktivitas tanpa memperhatikan Top N.

## 5. Sumber data dan batas integrasi

### 5.1 Strategi sumber data

Model menggunakan strategi sumber data hybrid:

- **Sumber utama:** data layer dan record normalized Neecap yang sudah tersedia.
- **Sumber tambahan:** dilayani melalui source adapter yang memetakan data ke kontrak input Continuity Flow.
- **Pemilihan khusus:** pengguna bisa memilih data di luar dataset Artist yang saat ini digunakan prototipe.

Visual engine WAJIB menerima input model yang stabil. Engine DILARANG bergantung pada struktur payload provider atau query tertentu.

### 5.2 Batas RAW dan normalized

Worker atau jalur data yang digunakan Continuity Flow DILARANG membaca payload RAW provider untuk membentuk visualisasi.

Alur data yang diharapkan:

```text
Provider / External Source
          |
          v
Pipeline akuisisi dan normalisasi yang sudah ada
          |
          v
Data layer normalized Neecap
          |
          v
Continuity Flow source adapter
          |
          v
Continuity analysis dan geometry
          |
          v
SVG renderer dan interaction layer
```

Adapter WAJIB memetakan record normalized ke bentuk input Continuity Flow. Adapter DILARANG membuat ulang atau menggandakan pipeline normalisasi Neecap.

### 5.3 Semantik metrik

- Setiap instance Continuity Flow menggunakan **satu metrik aktivitas**.
- Metrik dipilih dari, atau dipetakan ke, nilai yang disediakan data normalized.
- Istilah *normalized* dalam kontrak ini merujuk pada data layer dan skema normalized Neecap. Istilah tersebut **tidak** mewajibkan min-max scaling, z-score, penskalaan per periode, atau transformasi statistik lain.
- Geometry engine WAJIB mempertahankan nilai metrik dan menerapkan skala visual global untuk tinggi node.
- Nilai metrik numerik yang sama WAJIB menghasilkan tinggi node yang sama di seluruh periode pada konfigurasi geometri yang sama.

### 5.4 Konsep input minimum

Output adapter WAJIB menyediakan informasi yang setara dengan berikut:

| Konsep data | Makna yang wajib tersedia |
|---|---|
| Periode | ID periode stabil, waktu mulai, waktu akhir, urutan, dan status ketersediaan data jika diketahui |
| Dimensi | ID dimensi stabil dan label tampilan, misalnya Artist, Album, Track, atau Genre |
| Identitas entitas | ID entitas stabil jika tersedia, beserta nama tampilan |
| Observasi entitas | Entitas, periode, nilai metrik terpilih, dan input ranking |
| Relasi | Entitas sumber, entitas tujuan, identitas/jenis relasi, periode, dan aktivitas relasi jika koneksi lintas dimensi digunakan |
| Definisi metrik | ID metrik, label, satuan, dan deskripsi semantik |

Nama field dan interface TypeScript yang tepat merupakan detail implementasi. Makna informasi di atas bersifat kontraktual.

## 6. Identitas entitas dan dimensi

### 6.1 Resolusi identitas

Resolusi identitas menggunakan aturan hybrid:

1. Gunakan ID entitas stabil jika sumber data menyediakannya.
2. Gunakan nama tampilan sebagai fallback ketika ID tidak tersedia.
3. Batasi fallback identity berdasarkan dimensi dan sumber data agar dua entitas berbeda dengan label sama tidak otomatis digabung.
4. Gunakan relationship mapping ketika relasi lintas dimensi yang dikonfigurasi membutuhkannya.

Label tampilan bukan bukti yang cukup untuk menggabungkan dua entitas ketika stable ID keduanya berbeda.

### 6.2 Dimensi yang didukung

Model DILARANG mengunci daftar dimensi. Contohnya Artist, Album, Track, Genre, Area, dan dimensi lain yang kelak disediakan melalui adapter.

### 6.3 Perilaku multi-dimensi

Satu instance Continuity Flow BOLEH memuat beberapa dimensi entitas.

Pengguna WAJIB bisa memilih:

- **Unified Flow:** seluruh dimensi tampil dalam satu kanvas aliran bersama.
- **Separate Lanes:** setiap dimensi memiliki jalur visual tersendiri dalam satu kanvas.

Ribbon lintas dimensi bersifat configurable. Ribbon lintas dimensi hanya BOLEH dibuat ketika adapter menyediakan relasi atau mapping yang valid. Renderer DILARANG menyimpulkan relasi hanya dari kemiripan nama.

Ketika relasi lintas dimensi diaktifkan, seluruh relasi yang tersedia dari adapter ditampilkan. Secara default, sistem tidak membatasi tampilan hanya pada relasi dominan.

### 6.4 Ranking lintas dimensi

Pengguna bisa memilih:

- ranking independen untuk setiap dimensi; atau
- ranking terpadu lintas dimensi.

Dalam Unified Flow, node dikelompokkan berdasarkan dimensi, kemudian diurutkan berdasarkan ranking yang berlaku. Unified ranking hanya valid ketika metrik terpilih memiliki makna dan satuan yang bisa dibandingkan antar dimensi. Implementasi WAJIB memvalidasi kondisi ini dan DILARANG menyajikan nilai yang tidak sebanding sebagai ranking terpadu yang valid.

### 6.5 Gaya visual dimensi

Warna entitas tetap mengikuti identitas dan bersifat persisten. Identitas dimensi dibedakan melalui atribut visual tambahan, misalnya perlakuan label, border, marker, atau penanda lain yang tidak bertabrakan dengan warna identitas. Bentuk atribut tambahan merupakan detail desain implementasi.

## 7. Konfigurasi waktu dan periode

### 7.1 Kontrol pengguna

Konfigurasi periode WAJIB mendukung:

- pemilihan tanggal melalui date picker;
- preset rentang tanggal;
- jumlah periode yang ditentukan pengguna;
- durasi interval yang ditentukan pengguna;
- periode berdurasi sama;
- periode dengan durasi khusus.

Jumlah periode dan durasi interval bisa diatur secara terpisah. Contoh: **3 hari × 6 periode = 18 hari** rentang analisis.

### 7.2 Sinkronisasi

Seluruh dimensi yang aktif dalam satu instance WAJIB menggunakan batas dan urutan periode yang sama. Kalender independen per dimensi tidak didukung dalam satu instance.

### 7.3 Visibilitas periode

- Pengguna DILARANG menghapus atau menyembunyikan periode tertentu dari layout analisis.
- Periode tanpa entitas yang memenuhi syarat tetap ditampilkan sebagai periode kosong.
- Dimensi tanpa entitas yang memenuhi syarat dalam suatu periode tetap mempertahankan lane atau posisi periodenya.
- Urutan kronologis periode WAJIB dipertahankan.

### 7.4 Prioritas date range

Prioritas yang tepat ketika rentang tanggal yang dipilih tidak terbagi rata oleh jumlah periode dan durasi interval masih menjadi detail yang harus diselesaikan dalam desain teknis. UI WAJIB menampilkan batas periode efektif dan DILARANG diam-diam membuat periode yang tumpang tindih atau memiliki celah yang tidak dimaksudkan.

## 8. Pemilihan Top N dan ranking

### 8.1 Mode Top N

Model WAJIB mendukung:

- preset Top N tetap; dan
- angka N yang dimasukkan pengguna.

Top 5 dari prototipe menjadi pengaturan awal referensi, bukan batas permanen.

### 8.2 Cakupan seleksi

Pengguna bisa memilih:

- **Per-period Top N:** setiap periode memilih entitas dengan ranking tertinggi pada periode tersebut.
- **Global Top N:** satu daftar entitas dipilih berdasarkan keseluruhan rentang analisis, lalu direpresentasikan pada periode yang memiliki observasi untuk entitas tersebut.

### 8.3 Urutan ranking

- Urutan vertikal node WAJIB mengikuti ranking secara ketat.
- Ranking seri WAJIB diberi nomor berurutan, bukan shared rank.
- Urutan tie-break deterministik yang tepat harus ditentukan pada tahap implementasi dan tetap stabil untuk input data yang identik.
- Renderer DILARANG mengubah urutan node untuk mengurangi persilangan ribbon.
- Label ranking bersifat configurable dan bisa ditampilkan atau disembunyikan.

## 9. Kontinuitas, absensi, dan re-entry

### 9.1 Kontinuitas antarperiode berurutan

Ribbon kontinuitas menghubungkan identitas entitas yang sama pada dua periode berurutan ketika entitas tersebut masuk Top N pada kedua periode.

### 9.2 Rank-based disappearance

Entitas yang keluar dari Top N tidak ditampilkan sebagai node pada periode tersebut. Kondisi ini berarti **berada di luar ranking yang dipilih**, bukan berarti aktivitasnya pasti berhenti pada data sumber.

### 9.3 Aktivitas nol

Entitas dengan nilai metrik nol diperlakukan sebagai tidak hadir pada periode tersebut. Jika identitas yang sama muncul lagi pada periode berikutnya, kemunculan itu diperlakukan sebagai re-entry.

### 9.4 Re-entry dan historical trace

Ketika entitas muncul kembali setelah satu atau beberapa periode tidak masuk Top N:

- node aktif hanya dirender pada periode ketika entitas memenuhi syarat;
- historical trace BOLEH menghubungkan periode yang terlewat ketika kontrol trace diaktifkan;
- trace mengikuti ruang periode yang terlewat tanpa membuat node fiktif;
- trace menggunakan garis putus atau perlakuan terinterupsi dengan opacity lebih rendah/transparan;
- trace WAJIB terlihat berbeda dari ribbon kontinuitas aktif antarperiode berurutan.

Historical trace bisa diaktifkan atau dinonaktifkan pengguna.

### 9.5 Data tidak tersedia dan nilai nol

Respons dataset yang hilang atau tidak tersedia DILARANG dikonversi menjadi nilai numerik nol. Analysis layer WAJIB mempertahankan informasi yang cukup untuk membedakan data tidak tersedia dari observasi valid dengan aktivitas nol, meskipun keduanya menghasilkan tampilan periode kosong.

## 10. Relasi lintas dimensi

### 10.1 Konfigurasi relasi

Koneksi lintas dimensi bersifat configurable. Pengguna menentukan jenis relasi atau mapping yang aktif.

### 10.2 Cakupan relasi

Ketika diaktifkan, seluruh relasi yang disediakan adapter ditampilkan. Relasi DILARANG dihilangkan diam-diam hanya karena bukan relasi dominan.

### 10.3 Ketebalan ribbon relasi

Untuk ribbon relasi lintas dimensi, ketebalan mengikuti nilai aktivitas dari relasi tersebut.

Aturan ini berbeda dari ketebalan ribbon kontinuitas entitas yang sama antarperiode.

## 11. Geometri dan semantik visual

### 11.1 Tinggi node

- Tinggi node proporsional terhadap metrik aktivitas terpilih.
- Satu skala global berlaku pada seluruh periode dalam analisis yang sama.
- Normalisasi lokal per periode DILARANG.
- Mode tinggi seragam bukan perilaku yang dipilih.
- Kontrol kepadatan manual BOLEH mengatur jarak dan presentasi, tetapi DILARANG memalsukan nilai metrik atau urutan ranking.

### 11.2 Ketebalan ribbon kontinuitas

Untuk kontinuitas entitas yang sama antarperiode berurutan, ketebalan ribbon mengikuti nilai aktivitas pada periode sumber.

Ribbon bukan volume Sankey yang wajib mempertahankan konservasi aliran. Ketebalannya merepresentasikan aktivitas pada periode sumber yang terkait dengan entitas yang berlanjut. Legenda atau informasi pendukung WAJIB menjelaskan interpretasi ini.

### 11.3 Ketebalan ribbon lintas dimensi

Ketebalan ribbon lintas dimensi mengikuti nilai aktivitas dari relasi tertentu, bukan otomatis mengikuti total aktivitas entitas sumber.

### 11.4 Ranking dan persilangan

Urutan ranking menjadi prioritas. Persilangan ribbon diperbolehkan. Geometry engine DILARANG mengubah urutan vertikal node untuk mengurangi persilangan.

### 11.5 Inverted-S / serpentine flow

Layout mempertahankan arah aliran bergantian dari prototipe:

- baris/kelompok pertama: kiri ke kanan;
- baris/kelompok kedua: kanan ke kiri;
- baris/kelompok ketiga: kiri ke kanan;
- baris berikutnya melanjutkan pola bergantian.

Ujung satu baris/kelompok WAJIB terhubung secara visual ke awal baris/kelompok berikutnya melalui jalur U-turn pada sisi luar yang sesuai. Koneksi ini WAJIB mempertahankan kesinambungan visual dan tidak boleh tampak seperti panel-panel yang tidak berhubungan.

## 12. Adaptive period layout

### 12.1 Batas layout

- Jumlah maksimum periode dalam satu baris: **5**.
- Layout SEBAIKNYA mengutamakan komposisi tiga baris ketika jumlah periode dan distribusi seimbang memungkinkan.
- Baris tambahan diperbolehkan ketika jumlah periode membutuhkannya.
- Distribusi WAJIB seimbang dan WAJIB mempertahankan urutan kronologis.
- Layout WAJIB mempertahankan arah serpentine dan koneksi U-turn yang berkesinambungan.

### 12.2 Contoh layout yang dikunci

Layout planner WAJIB menghasilkan contoh yang telah disepakati berikut:

| Jumlah periode | Distribusi periode per baris | Bentuk keseluruhan |
|---:|---|---|
| 9 | 3, 3, 3 | 3 kolom × 3 baris |
| 10 | 4, 3, 3 | 3 baris |
| 11 | 4, 3, 4 | 3 baris |
| 12 | 4, 4, 4 | 4 kolom × 3 baris |
| 16 | 4, 4, 4, 4 | 4 kolom × 4 baris |

Untuk 12 periode, orientasi yang diwajibkan adalah **4 kolom × 3 baris**, bukan 3 kolom × 4 baris.

Algoritma distribusi umum untuk jumlah periode di luar contoh di atas harus mempertahankan batas dan keseimbangan layout. Rumus tepatnya merupakan detail implementasi, tetapi hasilnya tidak boleh bertentangan dengan contoh yang telah dikunci.

### 12.3 Kepadatan adaptif dan manual

Sistem menghitung layout dan kepadatan secara otomatis. Pengguna kemudian BOLEH menyesuaikan parameter kepadatan yang didukung. Kontrol manual DILARANG mengubah urutan periode, ranking, atau makna nilai yang direpresentasikan node dan ribbon.

## 13. Warna dan sistem tema

- Warna entitas WAJIB persisten lintas periode dan re-entry.
- Palet WAJIB diperluas ketika palet dasar tidak menyediakan cukup warna yang berbeda.
- Sistem DILARANG diam-diam menggunakan ulang warna yang tidak bisa dibedakan untuk entitas berbeda.
- Identitas dimensi WAJIB memiliki penanda visual tambahan dalam mode multi-dimensi.
- Preset tema WAJIB tersedia.
- Pengguna WAJIB tetap memiliki kontrol penuh di luar preset.
- Pengguna BOLEH mengatur warna entitas, warna permukaan, dan warna tampilan terkait.
- Algoritma perluasan palet dan nama preset merupakan detail implementasi.

## 14. Interaksi dan inspeksi

### 14.1 Seleksi entitas

Kedua mode interaksi diwajibkan:

- **Highlight:** entitas dan jalurnya ditekankan, sementara entitas lain diredupkan.
- **Isolation:** hanya entitas terpilih dan elemen jalur terkait yang ditampilkan.

### 14.2 Inspector

Model WAJIB mendukung:

- node inspector untuk satu entitas pada satu periode;
- entity-history inspector untuk riwayat entitas lintas rentang analisis;
- ribbon inspector untuk relasi atau transisi yang direpresentasikan ribbon.

Pemilihan ribbon WAJIB mendukung highlight relasi sekaligus menampilkan detail inspector.

### 14.3 Navigasi kanvas

Kanvas WAJIB mendukung:

- fit-to-canvas;
- zoom in/out;
- navigasi pan/drag.

### 14.4 Statistik

Statistik ringkasan kontinuitas bersifat configurable. Contohnya durasi persistence, jumlah kemunculan, jumlah re-entry, perubahan ranking, dan total aktivitas. Daftar statistik yang tepat belum dikunci oleh kontrak ini.

### 14.5 Konfigurasi

Kontrol konfigurasi penuh diwajibkan. Preset hanya menjadi titik awal, bukan batas. Sistem WAJIB mendukung nilai otomatis dan override pengguna untuk parameter visual yang relevan.

## 15. Rendering, responsivitas, dan ekspor

### 15.1 Strategi rendering

Progressive rendering diwajibkan untuk dataset dengan kompleksitas tinggi. Mekanisme ini WAJIB:

- merender visual secara bertahap, bukan memblokir seluruh antarmuka;
- mempertahankan geometri dan hasil analisis akhir yang sama dengan rendering penuh;
- tidak membuang relasi atau mengubah ranking demi performa;
- mempertahankan interaksi yang masih layak digunakan selama proses rendering berlangsung.

Ambang kompleksitas, ukuran chunk, penjadwalan, dan perilaku pembatalan merupakan detail implementasi.

### 15.2 Perilaku responsif

Visualisasi WAJIB menyesuaikan tampilan pada kontainer desktop dan mobile. Adaptasi responsif WAJIB mempertahankan urutan serpentine, warna identitas, urutan ranking, dan makna relasi.

### 15.3 Format ekspor

Format wajib:

- SVG;
- PNG.

Komposisi portrait 9:16 dari prototipe tetap menjadi referensi dasar ekspor. Dimensi PNG dan skala ekspor merupakan parameter implementasi. Ekspor PDF berada di luar kontrak ini.

### 15.4 Keandalan ekspor

Operasi ekspor WAJIB melaporkan keberhasilan atau kegagalan secara akurat. Sistem WAJIB menangani kegagalan pemuatan image, kegagalan canvas/context, dan kegagalan pembuatan blob. Object URL dan elemen DOM sementara WAJIB dibersihkan dengan aman.

## 16. Penyimpanan Workspace dan cache

### 16.1 Penyimpanan Workspace

Continuity Flow WAJIB bisa disimpan sebagai artefak Workspace Neecap.

Konfigurasi yang disimpan WAJIB mencakup sekurang-kurangnya:

- sumber data/adapter dan pilihan query;
- dimensi terpilih dan konfigurasi relasi;
- definisi metrik;
- rentang tanggal, interval, dan jumlah periode;
- nilai Top N dan cakupan seleksi;
- mode ranking;
- pengaturan layout dan geometri;
- tema, warna entitas, opacity, label, dan pengaturan tampilan lain;
- mode snapshot atau live refresh.

### 16.2 Snapshot dan live refresh

Pengguna bisa memilih:

- **Snapshot:** mempertahankan kondisi atau versi data yang digunakan saat visualisasi disimpan.
- **Live refresh:** mengambil data terkini dari sumber yang memenuhi syarat ketika visualisasi dibuka kembali atau diperbarui.

Representasi teknis snapshot, seperti salinan data, referensi versi immutable, atau mekanisme setara, masih menjadi keputusan implementasi. Mode yang dipilih beserta maknanya WAJIB dinyatakan secara jelas kepada pengguna.

### 16.3 Perilaku cache

Ketika Top N atau konfigurasi tampilan/analisis berubah, model SEBAIKNYA menggunakan data normalized yang sudah ada di cache selama cache masih valid.

Model WAJIB menghitung ulang ranking, kontinuitas, geometri node, geometri ribbon, dan layout yang terdampak sesuai kebutuhan. Perubahan konfigurasi DILARANG memaksa pengambilan ulang sumber data ketika normalized data yang dibutuhkan masih tersedia dan valid.

Penambahan atau penghapusan dimensi WAJIB memperbarui visualisasi aktif secara dinamis tanpa mengharuskan pengguna membangun ulang seluruh konfigurasi Workspace. Cached re-render diperbolehkan dan diharapkan ketika diperlukan.

## 17. Validasi dan penanganan kegagalan

Validasi hybrid diwajibkan:

- **Hard validation:** menolak konfigurasi tidak valid yang merusak identitas, integritas periode, semantik metrik, atau ketepatan relasi.
- **Soft validation:** memberi peringatan atas risiko performa atau konfigurasi dengan kepadatan tinggi, tetapi tetap mengizinkan pengguna melanjutkan ketika secara teknis aman.

Contoh hard validation:

- batas periode tidak valid atau saling tumpang tindih ketika mode periode yang dipilih melarangnya;
- identity key hilang dan collision tidak terselesaikan;
- nilai metrik tidak valid atau satuan tidak kompatibel untuk unified ranking;
- relationship mapping merujuk pada entitas yang tidak tersedia;
- nilai warna malformed atau input tampilan tidak aman.

Contoh soft validation:

- nilai Top N sangat besar;
- jumlah periode sangat banyak;
- jumlah dimensi atau relasi tinggi;
- jumlah node/ribbon berpotensi membutuhkan progressive rendering.

Hasil kosong yang valid tidak otomatis merupakan error. Analysis state harus membedakannya dari respons sumber yang gagal atau tidak tersedia.

## 18. Persyaratan keamanan dan kualitas implementasi

HTML prototipe merupakan referensi visual, bukan pola keamanan produksi.

Implementasi terintegrasi WAJIB:

- menggunakan TypeScript di dalam Neecap;
- memisahkan tanggung jawab akuisisi/adaptasi data, analisis kontinuitas, geometri, rendering, interaksi, persistence, dan ekspor;
- tidak menyisipkan label entitas, label periode, suffix, atau nilai eksternal lain yang belum dipercaya ke dalam `innerHTML` atau markup SVG mentah;
- membangun teks dan atribut SVG melalui DOM API yang aman atau mekanisme rendering setara;
- memvalidasi warna, nilai numerik, ID, batas periode, dan input tampilan khusus;
- menyediakan penanganan error ekspor yang memadai;
- tidak mengunci nama Artist, jumlah Artist, ID periode, total periode, atau jumlah node/ribbon tertentu;
- tidak mengikat geometri pada Neon, satu endpoint tertentu, atau struktur payload provider.

## 19. Batas modul yang direkomendasikan

Implementasi SEBAIKNYA memisahkan tanggung jawab berikut:

1. **Source Adapter:** memetakan data normalized Neecap atau sumber eksternal yang didukung ke kontrak input Continuity Flow.
2. **Period Builder:** membentuk batas periode yang tersinkronisasi dari konfigurasi pengguna.
3. **Selection and Ranking Processor:** menerapkan cakupan Top N dan aturan ranking berurutan.
4. **Identity and Relationship Resolver:** menyelesaikan identitas entitas dan relasi lintas dimensi yang dikonfigurasi.
5. **Continuity Processor:** mengidentifikasi kontinuitas berurutan, absensi, re-entry, dan aktivitas relasi.
6. **Layout Planner:** mendistribusikan periode ke dalam baris dan menetapkan arah bergantian.
7. **Geometry Engine:** menghitung koordinat node, tinggi node, ketebalan ribbon, jalur Bezier, dan U-turn.
8. **SVG Renderer:** menggambar geometri tanpa memiliki logika sumber data.
9. **Interaction Controller:** menangani highlight, isolation, inspector, zoom, pan, dan pembaruan konfigurasi.
10. **Workspace and Cache Layer:** menyimpan konfigurasi serta mode snapshot/live dan menggunakan kembali data normalized yang masih valid.
11. **Export Engine:** menghasilkan SVG dan PNG beserta penanganan error.

Batas di atas merupakan pemisahan tanggung jawab logis. Kontrak ini tidak mewajibkan satu file untuk setiap tanggung jawab.

## 20. Kriteria penerimaan

Implementasi dinyatakan sesuai kontrak ketika seluruh hal berikut bisa dibuktikan:

1. Model merender sekurang-kurangnya dua dimensi entitas tanpa kode khusus Artist.
2. Model menerima data melalui data layer normalized dan tidak membutuhkan Worker membaca payload RAW provider.
3. Pengguna bisa mengubah jumlah periode dan durasi interval. Konfigurasi tiga hari selama enam periode menghasilkan enam periode yang masing-masing berdurasi tiga hari.
4. Periode berdurasi sama dan custom duration didukung.
5. Pemilihan Top N per periode dan global berjalan.
6. Entitas di luar Top N tidak memiliki node pada periode tersebut, sedangkan kemunculan berikutnya dikenali sebagai re-entry.
7. Historical trace bersifat opsional, transparan, dan berbeda secara visual dari ribbon kontinuitas aktif.
8. Aktivitas nol diperlakukan sebagai absensi, sedangkan data tidak tersedia tidak diubah menjadi nol.
9. Ketebalan ribbon kontinuitas entitas yang sama mengikuti aktivitas periode sumber.
10. Ketebalan ribbon lintas dimensi mengikuti aktivitas relasi terkait.
11. Tinggi node proporsional dan menggunakan satu skala global pada analisis terpilih.
12. Urutan ranking dipertahankan sekalipun jalur ribbon saling bersilangan.
13. Warna entitas stabil lintas periode dan re-entry, serta palet bertambah ketika dibutuhkan.
14. Adaptive layout menghasilkan distribusi periode yang dikunci pada Bagian 12.2.
15. Arah flow bergantian per baris/kelompok dan koneksi tetap berkesinambungan melalui jalur U-turn.
16. Pengguna bisa berpindah antara Unified Flow dan Separate Lanes serta mengatur relasi lintas dimensi.
17. Highlight, isolation, node/entity inspector, ribbon inspector, fit-to-canvas, zoom, dan pan berfungsi.
18. Pengguna bisa menyimpan Workspace dan memilih snapshot atau live refresh.
19. Perubahan konfigurasi menggunakan kembali normalized data yang masih valid sejauh memungkinkan.
20. Tampilan dengan kompleksitas tinggi dirender secara progresif tanpa mengubah hasil analisis akhir.
21. Ekspor SVG dan PNG berfungsi serta melaporkan kegagalan secara akurat.
22. Hard validation menolak konfigurasi yang merusak integritas, sedangkan soft validation memberi peringatan risiko performa.

## 21. Keputusan implementasi yang masih terbuka

Hal berikut belum ditentukan secara lengkap oleh keputusan produk dan WAJIB diselesaikan dalam desain teknis sebelum perilaku terkait diimplementasikan:

1. Prioritas date range ketika rentang tanggal, jumlah periode, dan durasi interval tidak terbagi rata.
2. Rumus umum distribusi periode untuk jumlah yang tidak tercantum pada Bagian 12.2.
3. Field tie-break deterministik setelah nilai metrik yang sama.
4. Atribut visual tepat untuk membedakan dimensi selain warna identitas.
5. Agregasi aktivitas relasi ketika sumber menyediakan beberapa record relasi yang sama pada satu periode.
6. Representasi dan mekanisme retensi snapshot Workspace.
7. Aturan invalidasi cache dan freshness policy untuk live refresh.
8. Ambang progressive rendering, ukuran chunk, dan perilaku pembatalan.
9. Batas skala geometri dan kemungkinan tinggi minimum node demi keterbacaan, tanpa menghilangkan keterbandingan global.
10. Nama preset dan nilai default yang tepat.

Keputusan terbuka tersebut DILARANG diisi diam-diam dengan asumsi yang mengubah semantik yang telah dikunci dalam kontrak ini.

## 22. Catatan keputusan

Tabel ini merekam pilihan yang diambil selama diskusi desain. Persyaratan terperinci di bagian sebelumnya menjadi acuan implementasi jika label singkat pada tabel membutuhkan penjelasan.

| No. | Aspek | Keputusan |
|---:|---|---|
| 1 | Pemilihan data | Custom query melalui adapter |
| 2 | Jumlah periode dan interval | Bisa diatur terpisah, contoh 3 hari × 6 periode |
| 3 | Durasi periode | Durasi sama dan custom duration |
| 4 | Visibilitas re-entry | Historical connection |
| 5 | Kontrol Top N | Preset tetap dan angka custom |
| 6 | Gaya historical trace | Melintasi periode yang terlewat, putus/terinterupsi dan transparan |
| 7 | Ketebalan ribbon kontinuitas | Aktivitas periode sumber |
| 8 | Layout periode | Adaptive layout |
| 9 | Arah flow | Mempertahankan pola serpentine prototipe |
| 10 | Tinggi node | Proporsional terhadap aktivitas |
| 11 | Metode ketebalan kontinuitas | Source-based |
| 12 | Kapasitas warna | Menambah palet ketika diperlukan |
| 13 | Periode kosong | Tetap ditampilkan |
| 14 | Cakupan Top N | Per-period dan global, dapat dipilih |
| 15 | Identitas entitas | Stable ID dengan display-name fallback |
| 16 | Ranking seri | Sequential ranking |
| 17 | Urutan node | Strict ranking order |
| 18 | Warna entitas | Persistent identity color |
| 19 | Perhitungan ulang konfigurasi | Re-render dari data cache |
| 20 | Pemilihan tanggal | Date picker dan preset |
| 21 | Menyembunyikan periode | Tidak diperbolehkan |
| 22 | Kepadatan visual | Adaptive dengan penyesuaian manual |
| 23 | Seleksi entitas | Highlight dan isolation |
| 24 | Inspector | Node inspector dan entity-history inspector |
| 25 | Konfigurasi | Full configuration |
| 26 | Sumber data | Hybrid, data layer Neecap sebagai sumber utama dengan adapter |
| 27 | Data parsial | Render data yang tersedia |
| 28 | Persistence | Simpan sebagai Workspace |
| 29 | Ekspor | SVG dan PNG |
| 30 | Kompleksitas tinggi | Progressive rendering |
| 31 | Dimensi | Beberapa dimensi entitas dalam satu instance |
| 32 | Tampilan dimensi | Unified Flow atau Separate Lanes |
| 33 | Ribbon lintas dimensi | Configurable |
| 34 | Ranking lintas dimensi | Independent atau unified |
| 35 | Warna/dimensi | Warna identitas persisten ditambah pembeda dimensi |
| 36 | Jumlah metrik | Satu metrik per instance |
| 37 | Keselarasan periode | Tersinkronisasi antar dimensi |
| 38 | Dimensi kosong per periode | Lane/posisi kosong tetap ada |
| 39 | Urutan Unified Flow | Kelompok berdasarkan dimensi, lalu ranking |
| 40 | Relasi lintas dimensi | Semua relasi yang dikonfigurasi ditampilkan; ketebalan mengikuti aktivitas relasi |
| 41 | Perubahan dimensi | Dynamic update |
| 42 | Batas periode horizontal | Maksimal lima periode per baris |
| 43 | Koneksi antarbaris | Koneksi U-turn berkesinambungan seperti HTML |
| 44 | Skala node | Global scale |
| 45 | Persilangan ribbon | Ranking dipertahankan; persilangan diperbolehkan |
| 46 | Kontrol historical trace | Bisa diaktifkan/dinonaktifkan pengguna |
| 47 | Label ranking | Configurable |
| 48 | Distribusi periode | Balanced distribution, tunduk pada contoh yang dikunci |
| 49 | Arah | Bergantian pada setiap baris/kelompok |
| 50 | Interaksi ribbon | Highlight dan inspector |
| 51 | Navigasi kanvas | Fit-to-canvas, zoom, dan pan |
| 52 | Mobile | Responsive adaptation |
| 53 | Preset | Preset dan konfigurasi manual penuh |
| 54 | Sumber nilai data | Data layer normalized Neecap; bukan normalisasi statistik tambahan |
| 55 | Aktivitas nol | Dianggap absent |
| 56 | Identitas kontinuitas | Exact identity dan relationship mapping |
| 57 | Statistik ringkasan | Configurable |
| 58 | Perilaku data tersimpan | Snapshot atau live refresh, dipilih pengguna |
| 59 | Validasi | Hybrid hard validation dan soft validation |


## 23. Referensi kode prototipe yang dipertahankan

Bagian ini menambahkan cuplikan kode dari HTML referensi agar bentuk visual dan perilaku Continuity Flow lebih mudah direkonstruksi. Cuplikan menjadi **referensi implementasi**, bukan instruksi untuk menyalin seluruh HTML ke Neecap. Implementasi Neecap tetap menggunakan TypeScript dan arsitektur modul yang ditetapkan pada Bagian 19.

**Batas penting:** file HTML referensi tidak diubah oleh kontrak ini. Penambahan ini hanya mendokumentasikan bagian kode dan pola visual yang perlu dipertahankan atau diadaptasi.

### 23.1 Kanvas portrait 9:16

**Sumber HTML:** baris 248–255.

Cuplikan dasar yang dipertahankan:

```html
<div class="relative w-full aspect-[9/16] rounded-xl overflow-hidden">
    <svg
        id="sankey-svg"
        viewBox="0 0 900 1600"
        width="100%"
        height="100%"
        xmlns="http://www.w3.org/2000/svg"
    >
        <!-- Dynamically generated SVG elements -->
    </svg>
</div>
```

Ketentuan rekonstruksi:

- Rasio portrait 9:16 dan penggunaan SVG sebagai kanvas utama dipertahankan.
- `viewBox="0 0 900 1600"` menjadi koordinat referensi awal. Ukuran dan skala tampilan boleh dihitung ulang untuk layout adaptif, tetapi komposisi portrait tetap menjadi baseline.
- SVG tetap menjadi output vektor utama untuk diagram dan ekspor.
- Kanvas harus tetap responsif terhadap ukuran container.

### 23.2 Ukuran dan penempatan node

**Sumber HTML:** baris 568–619.

Pola dasar ukuran node dari prototipe:

```javascript
const barWidth = 22;
const nodeGap = 13;
const pxPerPlay = 1.32;
const minBarHeight = 24;

const nodeHeight = Math.max(
    minBarHeight,
    Math.round(item.plays * pxPerPlay)
);

const barX = column.centerX - barWidth / 2;
const nodeY = cursorY;
cursorY += nodeHeight + nodeGap;
```

Bentuk TypeScript untuk model terintegrasi:

```ts
type NodeGeometryInput = {
  metricValue: number;
  rank: number;
  periodId: string;
  entityIdentityKey: string;
};

type GeometryConfig = {
  barWidth: number;
  nodeGap: number;
  pxPerMetricUnit: number;
  minNodeHeight: number;
};

function calculateNodeHeight(
  metricValue: number,
  config: GeometryConfig,
): number {
  return Math.max(
    config.minNodeHeight,
    Math.round(metricValue * config.pxPerMetricUnit),
  );
}
```

Aturan adaptasi:

- `item.plays` diganti dengan nilai metrik terpilih dari normalized data, misalnya `metricValue`. Ini **bukan** instruksi membaca atau mengambil payload RAW.
- Rumus proporsional dan penumpukan `cursorY += nodeHeight + nodeGap` dipertahankan sebagai pola geometri.
- Skala `pxPerMetricUnit` harus berlaku global pada seluruh periode dalam satu analisis. Nilainya dihitung atau dikonfigurasi agar semua periode muat di ruang yang tersedia.
- `barWidth: 22`, `nodeGap: 13`, `pxPerPlay: 1.32`, dan `minBarHeight: 24` merupakan nilai awal dari prototipe, bukan angka permanen untuk semua ukuran kanvas atau dataset. Nilai final tetap bagian dari konfigurasi geometri dan validasi kepadatan.
- Mode `uniformBarHeight` dari HTML tidak dipertahankan karena keputusan model menetapkan tinggi node proporsional.
- Ranking tetap menentukan urutan vertikal node. Geometri tidak boleh mengurutkan ulang node untuk mengurangi persilangan ribbon.

### 23.3 Kurva ribbon lurus, arah kiri ke kanan

**Sumber HTML:** baris 639–649.

Pola cubic Bézier yang dipertahankan:

```javascript
const x1 = src.rightX;
const x2 = dst.leftX;
const cpOffset = (x2 - x1) * 0.48;

const pathData = [
    `M ${x1} ${src.y}`,
    `C ${x1 + cpOffset} ${src.y}, ${x2 - cpOffset} ${dst.y}, ${x2} ${dst.y}`,
    `L ${x2} ${dst.y + dst.height}`,
    `C ${x2 - cpOffset} ${dst.y + dst.height}, ${x1 + cpOffset} ${src.y + src.height}, ${x1} ${src.y + src.height}`,
    'Z'
].join(' ');
```

Pola ini membentuk ribbon tertutup dari sisi kanan node sumber ke sisi kiri node tujuan. Dua sisi kurva mengikuti batas atas dan bawah node sehingga ribbon memiliki bidang terisi, bukan sekadar garis tengah.

### 23.4 Kurva ribbon lurus, arah kanan ke kiri

**Sumber HTML:** baris 650–660.

Pola cubic Bézier yang dipertahankan:

```javascript
const x1 = src.leftX;
const x2 = dst.rightX;
const cpOffset = (x1 - x2) * 0.48;

const pathData = [
    `M ${x1} ${src.y}`,
    `C ${x1 - cpOffset} ${src.y}, ${x2 + cpOffset} ${dst.y}, ${x2} ${dst.y}`,
    `L ${x2} ${dst.y + dst.height}`,
    `C ${x2 + cpOffset} ${dst.y + dst.height}, ${x1 - cpOffset} ${src.y + src.height}, ${x1} ${src.y + src.height}`,
    'Z'
].join(' ');
```

Arah kurva mengikuti arah serpentine pada kelompok periode. Geometri tidak boleh memaksa semua ribbon bergerak ke satu arah horizontal.

### 23.5 Kurva U-turn pada pergantian baris

**Sumber HTML:** baris 661–695.

Prototipe memakai kurva cubic Bézier berbentuk C pada sisi luar kanvas. Prinsip ini wajib dipertahankan agar akhir satu baris tersambung dengan awal baris berikutnya.

Pola kontrol kurva yang menjadi referensi:

```javascript
const averageNodeHeight = (src.height + dst.height) * 0.5;
const rankStagger = (src.rank - 1) * 12;

// Right-side bend. Bounds are supplied by the layout planner.
const outerCtrlX = canvasRight - outerMargin - rankStagger;
const innerCtrlX = outerCtrlX - Math.max(
    minBendWidth,
    averageNodeHeight * 0.55,
);

const rightTurnPath = [
    `M ${src.rightX} ${src.y}`,
    `C ${outerCtrlX} ${src.y}, ${outerCtrlX} ${dst.y}, ${dst.rightX} ${dst.y}`,
    `L ${dst.rightX} ${dst.y + dst.height}`,
    `C ${innerCtrlX} ${dst.y + dst.height}, ${innerCtrlX} ${src.y + src.height}, ${src.rightX} ${src.y + src.height}`,
    'Z',
].join(' ');
```

Untuk U-turn sisi kiri, rumusnya dicerminkan:

```javascript
const outerCtrlX = canvasLeft + outerMargin + rankStagger;
const innerCtrlX = outerCtrlX + Math.max(
    minBendWidth,
    averageNodeHeight * 0.55,
);
```

Ketentuan adaptasi:

- Pola C-shaped cubic Bézier, pasangan outer/inner control point, dan rank stagger dipertahankan.
- `canvasLeft`, `canvasRight`, `outerMargin`, dan `minBendWidth` berasal dari layout planner, bukan koordinat tetap `24` atau `876`.
- Pergantian arah ditentukan dari posisi baris dan arah periode yang dihasilkan layout planner, bukan pemeriksaan ID tetap seperti `P04 → P05` atau `P07 → P08`.
- Nilai `12` untuk rank stagger dan faktor `0.55` untuk pengaruh tinggi node menjadi nilai awal referensi. Keduanya dapat disesuaikan melalui konfigurasi geometri.

### 23.6 Prioritas layer ribbon dan transparansi

**Sumber HTML:** baris 801–837.

Pola render layer yang dipertahankan:

```javascript
const ribbonLayer = document.createElementNS(svgNamespace, 'g');

const orderedRibbons = [...ribbons].sort(
    (a, b) => Number(b.isUTurn) - Number(a.isUTurn),
);

for (const ribbon of orderedRibbons) {
    const path = document.createElementNS(svgNamespace, 'path');
    path.setAttribute('d', ribbon.pathData);
    path.setAttribute('fill', ribbon.color);
    path.setAttribute('class', 'sankey-ribbon');
    path.setAttribute('fill-opacity', String(ribbon.opacity));
    ribbonLayer.appendChild(path);
}
```

Aturan visual:

- Ribbon U-turn dirender di bawah ribbon lurus agar persilangan dan pertemuan di tepi kanvas lebih mudah dibaca.
- Ribbon tetap menggunakan warna identitas entitas atau relasi yang terkait.
- Opacity aktif mengikuti konfigurasi ribbon. HTML menggunakan nilai awal `0.42` dan menaikkan opacity ketika hover. Nilai tersebut menjadi referensi awal, bukan batas permanen.
- Historical trace wajib memakai warna identitas yang sama dengan entitasnya, tetapi opacity lebih rendah dan perlakuan garis terputus. Trace harus tetap bisa dibedakan dari ribbon kontinuitas aktif.
- Opacity historical trace adalah parameter konfigurasi tersendiri. Jangan menganggap historical trace sudah tersedia dalam HTML karena prototipe belum mengimplementasikan fitur tersebut.

### 23.7 Pembuatan node dan label SVG

**Sumber HTML:** baris 858–927.

Pola pembuatan SVG melalui DOM API dipertahankan:

```javascript
const rect = document.createElementNS(svgNamespace, 'rect');
rect.setAttribute('x', String(node.x));
rect.setAttribute('y', String(node.y));
rect.setAttribute('width', String(node.width));
rect.setAttribute('height', String(node.height));
rect.setAttribute('rx', '3.5');
rect.setAttribute('fill', node.color);
nodeGroup.appendChild(rect);

rankText.textContent = String(node.rank);
entityLabel.textContent = node.displayLabel;
metricLabel.textContent = `${node.metricValue}${metricSuffix}`;
```

Ketentuan:

- Node tetap berupa bar vertikal dengan sudut membulat.
- Nomor ranking berada di dalam node dan menggunakan warna teks dengan kontras yang memadai.
- Label entitas dan nilai metrik tetap berada di dekat node. Sisi label mengikuti posisi node dan ruang kosong hasil layout planner.
- `textContent` dan `setAttribute()` dipakai untuk nilai dinamis. Implementasi produksi DILARANG mengubah nilai eksternal menjadi markup lewat `innerHTML`.
- Nama variabel `artist`, `plays`, dan `displayLabel` diganti dengan nama generik sesuai kontrak data.

### 23.8 Warna persisten dan warna kontras

**Sumber HTML:** baris 532–563 dan 867–905.

Prinsip yang dipertahankan:

- Warna mengikuti identitas entitas, bukan posisi ranking atau periode.
- Warna yang sama digunakan pada node dan ribbon kontinuitas entitas tersebut.
- Teks ranking di dalam bar menggunakan warna kontras terhadap warna node.
- Palet harus diperluas ketika identitas baru membutuhkan warna. Fallback statis `__SINGLE__` dari prototipe tidak dipakai sebagai pengganti palet dinamis.

Bentuk pemetaan untuk implementasi TypeScript:

```ts
function resolveEntityColor(identityKey: string): string {
  const existing = entityColorRegistry.get(identityKey);
  if (existing) return existing;

  const assigned = paletteAllocator.assignNextDistinctColor(identityKey);
  entityColorRegistry.set(identityKey, assigned);
  return assigned;
}
```

`identityKey` menggunakan stable ID atau fallback identity sesuai Bagian 6.1. Registry warna harus disimpan bersama konfigurasi Workspace agar warna identitas tetap konsisten saat dibuka kembali.

### 23.9 Highlight, isolation, dan inspector

**Sumber HTML:** baris 822–833, 1007–1046, dan 1086–1089.

Pola event yang dipertahankan:

```javascript
path.addEventListener('mouseenter', () => {
    highlightRelationship(ribbon.id);
    showRibbonInspector(ribbon);
});

path.addEventListener('mouseleave', () => {
    restoreHighlightState();
});

path.addEventListener('click', () => {
    toggleIsolation(ribbon.entityIdentityKey);
});
```

Rumus perbandingan ranking pada inspector dipertahankan:

```ts
const rankDelta = source.rank - target.rank;
```

Interpretasi:

- `rankDelta > 0`: posisi membaik, misalnya dari rank 4 ke rank 2.
- `rankDelta < 0`: posisi menurun, misalnya dari rank 2 ke rank 4.
- `rankDelta === 0`: posisi tidak berubah.

Event node dan ribbon harus tetap membuka inspector yang sesuai. Klik node atau ribbon juga harus mendukung isolation. Perilaku highlight dan isolation mengikuti state bersama, bukan manipulasi DOM yang saling bertentangan.

### 23.10 Ekspor SVG dan PNG

**Sumber HTML:** baris 1272–1327.

Rangkaian ekspor yang dipertahankan:

```javascript
const serializer = new XMLSerializer();
const serializedSvg = serializer.serializeToString(svgElement);
const svgBlob = new Blob(
    [serializedSvg],
    { type: 'image/svg+xml;charset=utf-8' },
);
const svgUrl = URL.createObjectURL(svgBlob);
```

Untuk PNG, pola yang dipertahankan adalah memuat hasil serialisasi SVG ke image, menggambarnya ke canvas dengan ukuran ekspor, lalu menghasilkan file PNG:

```javascript
const context = canvas.getContext('2d');
if (!context) throw new Error('Canvas 2D context is unavailable');

context.drawImage(image, 0, 0, canvas.width, canvas.height);

canvas.toBlob((blob) => {
    if (!blob) throw new Error('PNG blob creation failed');
    // Create download URL and trigger the file download.
}, 'image/png');
```

Perbedaan dari prototipe: implementasi terintegrasi wajib menangani `image.onerror`, null dari `getContext('2d')`, null dari `toBlob()`, kegagalan serialisasi, dan pembersihan semua object URL melalui jalur sukses maupun gagal. Nama file ekspor harus generik, bukan `top_artists`.

### 23.11 Tipografi dan karakter visual

**Sumber HTML:** baris 8–12, serta atribut SVG pada baris 847–851, 883–915, dan 934–998.

Peran tipografi yang dipertahankan:

- Sans-serif seperti Inter untuk judul, label periode, label entitas, dan inspector.
- Monospace seperti JetBrains Mono untuk angka, ranking, nilai metrik, dan metadata ringkas.
- Label periode berada di atas kolom node.
- Nilai metrik ditampilkan terpisah dari nama entitas.
- Kartu legenda berada di area bawah komposisi portrait, dengan swatch warna, nama, dan statistik ringkas.

Implementasi Neecap harus memakai font dan token tema yang telah dikelola aplikasi. Memuat Google Fonts atau Tailwind CDN dari HTML prototipe bukan persyaratan integrasi.

### 23.12 Bagian kode HTML yang tidak dipertahankan secara literal

Elemen berikut hanya berlaku untuk dataset demo atau struktur standalone, sehingga tidak boleh dipindahkan secara literal ke implementasi Neecap:

| Kode atau pola di HTML | Perlakuan pada integrasi |
|---|---|
| `const PERIODS = [...]` dengan 10 periode | Diganti oleh hasil period builder dari konfigurasi pengguna dan normalized data. |
| `DISPLAY_LABELS` dengan nama Artist | Diganti oleh label resolver generik dari entity adapter. |
| `ARTIST_VARIABLES` dan daftar Artist sustained | Diganti oleh daftar entitas hasil ranking dan continuity processor. |
| `isSustainedArtist()` dengan daftar nama tetap | Diganti oleh hasil perhitungan kontinuitas berdasarkan identity key. |
| `COLUMN_SPEC` berisi P01 sampai P10 | Diganti oleh layout planner yang menghitung posisi semua periode. |
| Pemeriksaan khusus `P04 → P05` dan `P07 → P08` | Diganti oleh deteksi pergantian baris dan sisi U-turn dari layout planner. |
| `item.artist` dan `item.plays` | Diganti oleh identitas entitas dan metrik terpilih dari normalized data. |
| `__SINGLE__` sebagai warna fallback | Diganti oleh alokasi palet dinamis per identity key. |
| Angka tetap `50 Nodes`, `28 Transitions`, `10 Periods` | Dihitung dari dataset dan konfigurasi aktual. |
| Mode `uniformBarHeight` | Tidak dipertahankan. Tinggi node mengikuti metrik secara proporsional. |
| `innerHTML` dengan interpolasi label atau data dinamis | Dilarang untuk nilai eksternal. Gunakan DOM API, `textContent`, dan atribut tervalidasi. |
| State global JavaScript pada `window` atau scope script | Diganti dengan state dan modul TypeScript sesuai arsitektur Neecap. |
| Nama file ekspor `top_artists` | Diganti dengan nama file generik berdasarkan judul atau konfigurasi Workspace. |

### 23.13 Prinsip penggunaan cuplikan

1. Cuplikan pada Bagian 23 mempertahankan pola visual dan interaksi yang telah terbukti pada prototipe.
2. Semua cuplikan harus diadaptasi ke TypeScript, data adapter, dan design system Neecap.
3. Cuplikan tidak mengesahkan penggunaan data demo atau konstanta yang mengunci jumlah periode.
4. Nilai geometri prototipe menjadi baseline awal untuk pengujian visual. Nilai tersebut bukan alasan untuk mengabaikan adaptive layout.
5. Jika implementasi mengubah bentuk kurva, U-turn, susunan label, transparansi, atau komposisi portrait, perubahan harus tetap memenuhi keputusan visual kontrak dan diuji terhadap HTML referensi.
6. Cuplikan ini tidak mengubah file HTML sumber dan tidak memberi izin implementasi. Persetujuan dan batas implementasi tetap mengikuti Bagian 24.

## 24. Persetujuan dan batas implementasi

Kontrak ini menjadi mengikat setelah pengguna menyetujuinya secara manual dan menempatkannya dalam kumpulan kontrak aktif repository.

Persetujuan atas dokumen ini **tidak dengan sendirinya mengotorisasi**:

- implementasi;
- perubahan kode;
- migrasi database;
- deployment;
- commit atau push repository.

Setiap implementasi WAJIB mengikuti kontrak ini dan menyelesaikan keputusan implementasi yang masih terbuka tanpa mengubah semantik produk yang telah disetujui.
