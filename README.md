# PDF Üstü Çizili Çizgi Temizleyici

Hiçbir kurulum gerektirmeden doğrudan tarayıcıda çalışan, **GitHub Pages** uyumlu PDF üstü çizili çizgi kaldırma aracıdır.

## Özellikler
- **%100 Tarayıcı İçi (Tam Gizlilik):** PDF dosyalarınız bilgisayarınızdan dışarı çıkmaz; tüm işlemler kullanıcının tarayıcısında yapılır.
- **Harici CDN Bağımlılığı Yok:** Tüm kütüphaneler (`pdf-lib`, `pdf.js`, `pako`) doğrudan `vendor/` klasöründedir; kurumsal ağlarda dahi sorunsuz çalışır.
- **Otomatik Sayfa Türü Algılama:**
  - **Vektörel PDF'ler** (TRACES, NVWA, Word çıktıları): Çizgileri ve `/StrikeOut` notlarını doğrudan vektör katmanından **%100 kayıpsız** siler; metin ve tablo kenarlıklarını korur.
  - **Görsel / Taranmış PDF'ler:** Yatay çizgileri `DRAFT` filigranlarını ve tablo kenarlıklarını koruyarak temizler; gerekirse fare ile kutu çizerek yalnızca belirli alanların temizlenmesine izin verir.
- **Canlı Öncesi / Sonrası Önizleme:** İndirmeden önce sonucu tarayıcıda kontrol edebilirsiniz.

## GitHub Pages ile Yayınlama (Tek Tık Kullanım Linki)

1. [GitHub](https://github.com/new) üzerinden yeni bir **Public** (veya kurumsal) repo oluşturun (ör. `pdf-cizgi-temizleyici`).
2. Bu klasörün içindeki tüm dosya ve klasörleri (`index.html`, `styles.css`, `.nojekyll`, `js/`, `vendor/`, `README.md`) reponun kök dizinine yükleyin (**Add file → Upload files** veya `git push`).
3. Reponuzda **Settings → Pages** bölümüne gidin.
4. **Build and deployment → Source** kısmında **Deploy from a branch** seçin, dal olarak `main` (veya `master`) ve klasör olarak **`/ (root)`** seçip **Save** butonuna tıklayın.
5. 1–2 dakika içinde GitHub size kalıcı bir adres verecektir (ör. `https://kullaniciadiniz.github.io/pdf-cizgi-temizleyici/`). Bu linki istediğiniz çalışma arkadaşınızla paylaşabilirsiniz.

## Yerel Bilgisayarda Test Etme
Klasör içinde aşağıdaki komutu çalıştırıp tarayıcıda `http://localhost:8765` adresini açabilirsiniz:

```bash
python -m http.server 8765
```
