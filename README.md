# Σ-Stream (Archive / WIP)

Platform streaming anime berbasis React + TypeScript + Vite dengan desain Monochrome Glass UI dan integrasi metadata AniList GraphQL.

## Status Terakhir
- Player custom (CinemaVideoPlayer) & loader episode JSON eksternal (/black-clover.json, /solo-leveling.json) sudah berjalan.
- Diarsipkan sementara karena keterbatasan hosting video gratis (embed Blogger mentok 360p) dan efisiensi biaya/waktu.

## Cara Menjalankan Lokal
1. npm install
2. npm run dev

## Scrape Resolusi 1080p
Skrip utama sudah dipakai ulang untuk domain aktif: `https://otakudesu.show` dan `https://samehadaku.li`.
Menambahkan 1080p memerlukan dua jalur yang terbukti tersedia di web tersebut:
- Samehadaku: download box `.soraurlx` (Mp4upload → `https://www.mp4upload.com/embed-<id>.html`)
- Otakudesu: tabel download `.download ul li` (Mega via safelink `link.desustream.com` → `https://mega.nz/embed/<id>#<key>`)

Cara pakai skrip deteksi 1080p (default mencakup sampel):
```bash
node scripts/scrape-1080p.mjs
# atau URL episode tertentu:
node scripts/scrape-1080p.mjs "https://samehadaku.li/juuou-mujin-dandivine-episode-12-subtitle-indonesia/" "https://otakudesu.show/episode/chyf-episode-12-sub-indo/"
```
