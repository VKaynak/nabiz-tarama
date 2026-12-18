/**
 * NABIZ - sinema paneli arka plan gorevi (Render)
 *
 * Vizyon takvimi + 12 turde "yilin en iyileri" listelerini toplar, tekrarlari
 * temizler ve hazir sonucu Worker KV'ye yazar. Site yalnizca bunu okur.
 * (Mantik public/nabiz-sinema.js'te; tarayicidaki eski yukleyicinin sunucu uyarlamasi.)
 */
"use strict";

// Sinema ortak mantığı (vizyon ayrıştırma, tür listesi vb.) tarayıcı ile paylaşılan dosyadan alınır
const SIN = require("./public/nabiz-sinema.js");

const ARALIK = 3 * 3600_000;     // 3 saatte bir yenile

// İşleri en fazla n tanesi aynı anda çalışacak biçimde yürütür; hata veren işin sonucu null olur
async function havuz(isler, n) {
  const cikti = []; let i = 0;
  const calis = async () => {
    while (i < isler.length) { const k = i++; try { cikti[k] = await isler[k](); } catch (e) { cikti[k] = null; } }
  };
  await Promise.all(Array.from({ length: Math.min(n, isler.length) }, calis));
  return cikti;
}

// Tüm türler için bu yılın en iyi listelerini bulur, indirir, ayrıştırır ve tekrarları temizleyip döndürür
async function listeleriTopla(NABIZ, getir, yil) {
  const ham = [];
  const gorulenLink = new Set();
  // Ozel turler once: bilim kurgu dizisi "Genel" listede de geciyorsa bilim kurguda kalsin.
  const sira = [...SIN.TURLER.filter((t) => t.id !== "genel"), SIN.TURLER.find((t) => t.id === "genel")];
  // Her tür için arama sorguları sırayla denenir; tür başına en çok 2 liste alınır
  for (const tur of sira) {
    const bulunan = [];
    for (const sorgu of tur.sorgu(yil)) {
      if (bulunan.length >= 2) break;
      let adaylar = [];
      // Arama sonuçları Bing sayfasından ayrıştırılır; hata olursa sonraki sorguya geçilir
      try { adaylar = NABIZ.bingAyristir((await getir(SIN.SIN_URL.liste(sorgu), 25000)).govde, "tr"); } catch (e) { /* sonraki sorgu */ }
      // Daha önce görülmüş bağlantılar elenir, bu yılın listeleri öne alınır, ilk 4 aday kalır
      adaylar = adaylar
        .filter((h) => !gorulenLink.has(h.link))
        .sort((a, b) => (SIN.yilListesiMi(b.baslik, yil) ? 1 : 0) - (SIN.yilListesiMi(a.baslik, yil) ? 1 : 0))
        .slice(0, 4);
      // Adaylar en çok 3 paralel iş ile indirilip madde listesine çevirilir; 5 maddeden az olanlar atılır
      const sonuc = (await havuz(adaylar.map((h) => async () => {
        const sayfa = await getir(h.link, 25000);
        const m = SIN.listeCikar(sayfa.govde, NABIZ.temizle);
        if (m.length < 5) return null;
        const gercekTur = SIN.TURLER.find((t) => t.id === SIN.turBul(h.baslik, tur.id)) || tur;
        return {
          tur: gercekTur.id, turAd: gercekTur.ad, turIkon: gercekTur.ikon,
          buYil: SIN.yilListesiMi(h.baslik, yil),
          baslik: h.baslik, kaynak: h.kaynak, link: sayfa.son || h.link, tarih: h.tarih, maddeler: m
        };
      }), 3)).filter(Boolean);
      // Bulunan listeler tekrar kontrolüyle eklenir
      for (const l of sonuc) {
        if (bulunan.length >= 2) break;
        if (gorulenLink.has(l.link) || ham.some((x) => x.baslik === l.baslik)) continue;
        gorulenLink.add(l.link); bulunan.push(l);
      }
    }
    ham.push(...bulunan);
  }
  // Tekrar silme onceligi: bu yilin listeleri > tum zamanlar; ozel tur > genel.
  const oncelik = (l) => (l.buYil ? 0 : 10) + (l.tur === "genel" ? 5 : 0);
  return SIN.listeleriTekille([...ham].sort((a, b) => oncelik(a) - oncelik(b)), 3);
}

// Vizyondaki filmleri, vizyon takvimini ve listeleri toplayıp tek sonuç nesnesi hazırlar
async function sinemaTopla({ NABIZ, getir }) {
  const yil = new Date().getFullYear();
  // Vizyon ve takvim sayfaları paralel indirilir; hata olursa boş metin kullanılır
  const [vizyonH, takvimH] = await Promise.all([
    getir(SIN.SIN_URL.vizyon, 25000).then((r) => r.govde).catch(() => ""),
    getir(SIN.SIN_URL.takvim, 25000).then((r) => r.govde).catch(() => "")
  ]);
  // Sayfalar ayrıştırılır; takvim tarihe göre sıralanır
  const vizyon = SIN.vizyonAyristir(vizyonH, NABIZ.temizle);
  const takvim = SIN.vizyonAyristir(takvimH, NABIZ.temizle)
    .sort((a, b) => (SIN.trTarih(a.tarih) || 0) - (SIN.trTarih(b.tarih) || 0));
  const listeler = await listeleriTopla(NABIZ, getir, yil);
  return { guncelleme: Date.now(), vizyon, takvim, listeler, yuklenenTur: SIN.TURLER.length };
}

// Arka plan döngüsünü başlatır: verileri toplar, Worker'a yazar, 3 saatte bir tekrarlar
function baslat({ NABIZ, getir, yazUrl, anahtar, durum }) {
  (async function dongu() {
    for (;;) {
      const t0 = Date.now();
      // Toplanan veri Worker'ın yazma uç noktasına anahtarla gönderilir
      try {
        const veri = await sinemaTopla({ NABIZ, getir });
        const r = await fetch(yazUrl + "/api/sinema-yaz", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Nabiz-Anahtar": anahtar },
          body: JSON.stringify(veri)
        });
        if (!r.ok) throw new Error("yazma HTTP " + r.status);
        // Başarı durumu özet olarak kaydedilir ve yazdırılır
        durum.sinema = { zaman: Date.now(), vizyon: veri.vizyon.length, takvim: veri.takvim.length, liste: veri.listeler.length, sureSn: Math.round((Date.now() - t0) / 1000) };
        console.log("[sinema] " + JSON.stringify(durum.sinema));
      // Hata durumunda mesaj kaydedilir
      } catch (e) {
        durum.sinemaHata = e.message.slice(0, 160);
        console.error("[sinema] hata: " + e.message);
      }
      // Sonraki turdan önce bekler (en az 10 dakika)
      await new Promise((r) => setTimeout(r, Math.max(10 * 60_000, ARALIK - (Date.now() - t0))));
    }
  })();
}

module.exports = { baslat };
