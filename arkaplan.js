/**
 * NABIZ - arka plan tarayici (yalnizca yayinda, Render uzerinde calisir)
 *
 * Her turda butun kaynaklari tarar, haberleri ayristirir, yabanci dildekileri
 * Turkceye cevirir ve hazir sonucu Worker'in KV deposuna yazar. Tarayici
 * siteyi actiginda bu hazir arsivi aninda okur; tarama/ceviri beklemez.
 */
"use strict";

// Zamanlama ve sınır ayarları: tur aralığı, yazma aralığı, Gemini parti boyutu, eşzamanlı kaynak, kaynak başına haber, arşiv saklama süreleri ve çeviri sınırları
const TUR_ARALIGI = 90_000;            // turlar arasi bekleme: surekli tarama (kaynaklar siteyi yormayacak kadar seyrek)
const YAZMA_ARALIGI = 3 * 60_000;      // KV ucretsiz plan: gunde 1000 yazma -> en cok 3 dakikada bir, yalnizca degisiklik varsa
const AI_PARTI = 40;                   // Gemini ile tek seferde puanlanan haber sayisi
const KAYNAK_ESZAMANLI = 10;
const KAYNAK_BASINA = 30;              // kaynak basina en yeni N haber
const ARSIV_GUN = 7;                   // haftalik temizlik; okunmamis cok onemli haberler haric
const KORUNAN_GUN = 60;                // okunmamis onemli haber en cok bu kadar saklanir
const KORUNAN_AZAMI = 300;
const ONEMLI_PUAN = 8;
const ARSIV_AZAMI = 3500;
const CEVIRI_PENCERE_GUN = 2;          // yalnizca son 2 gunun haberleri cevrilir
const CEVIRI_TUR_LIMITI = 160;         // tur basina en cok N haber cevrilir
const CEVIRI_PARTI = 12;              // parti basina haber (baslik+ozet <= 24 metin: Worker AI siniri 30)

const bekle = (ms) => new Promise((r) => setTimeout(r, ms));

/** Son turun ozeti: /api/arkaplan-durum ucundan sorgulanir (Render loguna erisim gerekmesin). */
const durum = { baslangic: Date.now(), tur: 0, son: null, ceviriHatalari: [], kaynakHatalari: [] };

// Arka plan tarayıcıyı kurar ve döngüyü başlatır; Worker'a yazma adresi, anahtar ve çekme/çeviri fonksiyonları dışarıdan verilir
function baslat({ NABIZ, uzaktanGetir, cevir, altyazi, kopruGetir, yazUrl, anahtar }) {
  const baslik = { "Content-Type": "application/json", "X-Nabiz-Anahtar": anahtar };
  // Haber deposu: kimlik -> haber
  const depo = new Map();
  const fiyatGecmisi = new Map();   // urun anahtari -> [[zaman, fiyat, id], ...]
  const ogrenme = new Map();        // kaynak adi -> {n, t}: Gemini puanlarinin sayisi/toplami (kaynak kalitesi)
  const okunan = new Set();         // kullanicinin okudugu haber kimlikleri (istemci bildirir)
  // kirli: Worker'a gönderilmemiş değişiklik var; sonYazma: son gönderim zamanı
  let kirli = false, sonYazma = 0;

  /** Dogrudan cek; site Render IP'sini engellediyse (403 vb.) Worker uzerinden dene. */
  async function getir(url, sn) {
    try {
      return await uzaktanGetir(url, sn);
    } catch (e) {
      try {
        // Worker'ın vekil uç noktasından çeker
        const r = await fetch(yazUrl + "/api/vekil?u=" + encodeURIComponent(url), {
          headers: { "X-Nabiz-Anahtar": anahtar }, signal: AbortSignal.timeout(sn)
        });
        if (!r.ok) throw new Error("vekil HTTP " + r.status);
        // Yönlendirme sonrası gerçek adres başlıktan alınır
        const son = r.headers.get("X-Son-Adres");
        return { govde: await r.text(), son: son ? decodeURI(son) : url };
      } catch (e2) {
        // Forumlar gibi Cloudflare'i de engelleyen siteler: telefon/PC koprusu aciksa onun IP'siyle dene.
        // Köprü ile çekilir; o da başarısız olursa Worker hatası fırlatılır
        try { return { govde: await kopruGetir(url, Math.min(sn, 25000)), son: url }; }
        catch (e3) { throw e2; }
      }
    }
  }

  /** Once Workers AI (Worker uzerinden, <=25 metinlik partiler), olmazsa Render'in kendi ceviri zinciri. */
  async function ceviriYap(metinler, dil, hedef = "tr") {
    const cikti = [];
    for (let i = 0; i < metinler.length; i += 25) {
      const parca = metinler.slice(i, i + 25);
      try {
        // Worker'ın dahili çeviri uç noktasına parti gönderilir
        const r = await fetch(yazUrl + "/api/ceviri-dahili", {
          method: "POST", headers: baslik, signal: AbortSignal.timeout(60000),
          body: JSON.stringify({ metinler: parca, kaynak: dil, hedef })
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
        // Çevrilen metin sayısı durum bilgisine eklenir
        durum.aiCeviri = (durum.aiCeviri || 0) + parca.length;
        cikti.push(...j.ceviriler);
      } catch (e) {
        durum.aiSonHata = e.message.slice(0, 160);
        // Yapay zeka çevirisi başarısız olursa yedek çeviri kullanılır
        cikti.push(...(await cevir(parca, dil, hedef)));
      }
    }
    return cikti;
  }

  // Başlangıçta Worker'daki mevcut arşivi (haberler, fiyat geçmişi, kaynak öğrenmesi, okunanlar) belleğe yükler
  async function mevcutuYukle() {
    try {
      const r = await fetch(yazUrl + "/api/arsiv-dahili", { headers: { "X-Nabiz-Anahtar": anahtar } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const j = await r.json();
      (j.haberler || []).forEach((h) => depo.set(h.id, h));
      Object.entries(j.fiyatlar || {}).forEach(([k, v]) => fiyatGecmisi.set(k, v));
      Object.entries(j.ogrenme || {}).forEach(([k, v]) => ogrenme.set(k, v));
      (j.okunan || []).forEach((id) => okunan.add(id));
      console.log("[arkaplan] mevcut arsiv yuklendi: " + depo.size + " haber");
    } catch (e) {
      console.warn("[arkaplan] mevcut arsiv okunamadi: " + e.message);
    }
  }

  // Tüm kaynakları paralel tarar, haberleri ayrıştırır ve yenileri depoya ekler
  async function tara() {
    const kaynaklar = NABIZ.KAYNAKLAR;
    let sira = 0, basarili = 0, yeni = 0;
    durum.kaynakHatalari = [];
    // Her işçi sıradaki kaynağı alıp tarar
    const calis = async () => {
      while (sira < kaynaklar.length) {
        const k = kaynaklar[sira++];
        // Ogrenilen kalite: surekli dusuk puan alan kaynak her 4 turda bir taranir, iyiler her turda.
        const o = ogrenme.get(k.ad);
        if (o && o.n >= 25 && o.t / o.n < 3.5 && durum.tur % 4 !== 0) continue;
        try {
          // Kaynak sayfası indirilir ve haberlere ayrıştırılır
          const { govde } = await getir(k.url, 15000);
          const haberler = NABIZ.ayristir(govde, k).slice(0, KAYNAK_BASINA);
          basarili++;
          for (const h of haberler) {
            const var_ = depo.get(h.id);
            if (var_) {   // ayni haber baska kategori kaynaginda da varsa havuzlari birlestir
              const kat = new Set([...(var_.kat || []), ...k.kat]);
              if (kat.size !== (var_.kat || []).length) var_.kat = [...kat];
              continue;
            }
            depo.set(h.id, {
              id: h.id, baslik: h.baslik, link: h.link, ozet: h.ozet, gorsel: h.gorsel,
              tarih: h.tarih, kaynak: h.kaynak, dil: h.dil, ulke: h.ulke, kat: k.kat
            });
            yeni++;
          }
        } catch (e) {
          // tek kaynagin hatasi turu durdurmaz
          durum.kaynakHatalari.push(k.ad + ": " + e.message.slice(0, 60));
        }
      }
    };
    await Promise.all(Array.from({ length: KAYNAK_ESZAMANLI }, calis));
    console.log("[arkaplan] tarama: " + basarili + "/" + kaynaklar.length + " kaynak, " + yeni + " yeni haber");
    // Tur özeti durum bilgisine yazılır
    durum.son = Object.assign(durum.son || {}, { kaynakBasarili: basarili, kaynakToplam: kaynaklar.length, yeni });
  }

  // Eski haberleri arşivden temizler; okunmamış çok önemli haberleri sınırlı sayıda ve süreyle saklar
  function temizle() {
    const sinir = Date.now() - ARSIV_GUN * 864e5;
    const korunanSinir = Date.now() - KORUNAN_GUN * 864e5;
    // Cok onemli (Gemini puani >= 8) ve kullanicinin henuz okumadigi haber haftalik temizlikte silinmez.
    // Korunma koşulu: puanı yüksek, okunmamış ve yeterince yeni
    const korunur = (h) => h.ai && h.ai.p >= ONEMLI_PUAN && !okunan.has(h.id) && Date.parse(h.tarih) >= korunanSinir;
    const yeniler = [...depo.values()].filter((h) => Date.parse(h.tarih) >= sinir);
    // Süresi geçmiş ama korunan haberler puana göre seçilir
    const eskiKorunan = [...depo.values()]
      .filter((h) => Date.parse(h.tarih) < sinir && korunur(h))
      .sort((a, b) => b.ai.p - a.ai.p || Date.parse(b.tarih) - Date.parse(a.tarih))
      .slice(0, KORUNAN_AZAMI);
    eskiKorunan.forEach((h) => { h.korunan = true; });
    yeniler.forEach((h) => { if (h.korunan && okunan.has(h.id)) delete h.korunan; });
    // Yeni haberler ve korunanlar birleştirilip depo yeniden kurulur
    const sirali = yeniler.sort((a, b) => Date.parse(b.tarih) - Date.parse(a.tarih)).slice(0, ARSIV_AZAMI).concat(eskiKorunan);
    depo.clear();
    sirali.forEach((h) => depo.set(h.id, h));
  }

  // Son 2 günün yabancı dildeki haberlerini dillere göre gruplayıp Türkçeye çevirir
  async function cevirTur() {
    const sinir = Date.now() - CEVIRI_PENCERE_GUN * 864e5;
    // Henüz çevrilmemiş haberler seçilir (tur başına sınırlı)
    const bekleyen = [...depo.values()]
      .filter((h) => h.dil !== "tr" && !h.cevBaslik && !h.cevDenendi && Date.parse(h.tarih) >= sinir)
      .sort((a, b) => Date.parse(b.tarih) - Date.parse(a.tarih))
      .slice(0, CEVIRI_TUR_LIMITI);
    const gruplar = new Map();
    bekleyen.forEach((h) => { if (!gruplar.has(h.dil)) gruplar.set(h.dil, []); gruplar.get(h.dil).push(h); });

    let cevrilen = 0, hata = 0;
    for (const [dil, liste] of gruplar) {
      for (let i = 0; i < liste.length; i += CEVIRI_PARTI) {
        const parti = liste.slice(i, i + CEVIRI_PARTI);
        // Başlık ve özetler tek listeye konur, hangi metnin hangi alana ait olduğu haritada tutulur
        const metinler = [], harita = [];
        parti.forEach((h) => {
          harita.push({ h, alan: "cevBaslik", i: metinler.length }); metinler.push(h.baslik);
          if (h.ozet) { harita.push({ h, alan: "cevOzet", i: metinler.length }); metinler.push(h.ozet); }
        });
        try {
          // Çeviri sonuçları haberlere yazılır; çevrilemeyenler bir daha denenmez
          const c = await ceviriYap(metinler, dil);
          harita.forEach((m) => { if (c[m.i] && c[m.i] !== metinler[m.i]) m.h[m.alan] = c[m.i]; });
          parti.forEach((h) => { if (h.cevBaslik) cevrilen++; else h.cevDenendi = true; });
        // Çeviri hatası turu durdurmaz, kaydedilir
        } catch (e) {
          hata++;
          console.warn("[arkaplan] ceviri (" + dil + "): " + e.message.slice(0, 120));
          durum.ceviriHatalari = durum.ceviriHatalari.concat(dil + ": " + e.message.slice(0, 160)).slice(-5);
        }
        // Worker çeviri sınırını aşmamak için partiler arası bekleme
        await bekle(1200);
      }
    }
    // Tur çeviri özeti
    console.log("[arkaplan] ceviri: " + cevrilen + " haber cevrildi, " + hata + " parti hatali");
    Object.assign(durum.son, { cevrilen, ceviriHataliParti: hata, ceviriBekleyen: bekleyen.length });
  }

  /** Forum iletisinin ilk mesajini (urun aciklamasi, eski fiyat vb.) duz metin olarak alir. */
  function ilkIleti(html) {
    const i = html.indexOf('bbWrapper">');
    if (i < 0) return "";
    return NABIZ.temizle(html.slice(i + 11, i + 6000)).replace(/\{\s*"lightbox_close"[\s\S]*$/, "").trim().slice(0, 600);
  }

  /** Indirim haberleri: fiyat + eski fiyat cikar; eski fiyat yazida yoksa kendi fiyat gecmisimizden bul. */
  async function indirimleriIsle() {
    const sinir = Date.now() - 3 * 864e5;
    // Son 3 günün işlenmemiş indirim haberleri
    const adaylar = [...depo.values()]
      .filter((h) => (h.kat || []).includes("indirim") && !h.indirimIslendi && Date.parse(h.tarih) >= sinir)
      .sort((a, b) => Date.parse(b.tarih) - Date.parse(a.tarih))
      .slice(0, 60);
    let dogrulanan = 0;
    for (const h of adaylar) {
      // Technopat forum konusuysa ilk ileti özet olarak alınır
      if (!h.ozet && /technopat\.net\/sosyal\/konu\//.test(h.link)) {
        try { h.ozet = ilkIleti((await getir(h.link, 15000)).govde); } catch (e) { /* ozetsiz devam */ }
        await bekle(250);
      }
      // Başlık ve özetten fiyat bilgisi çıkarılır
      const b = NABIZ.indirimBilgi(h.baslik, h.ozet);
      if (b && b.fiyat) {
        Object.assign(h, b);
        // Ürün anahtarıyla fiyat geçmişine bakılır; eski fiyat yoksa önceki yüksek fiyattan bulunur
        const anahtar = NABIZ.urunAnahtari(h.baslik);
        if (anahtar.length >= 8) {
          const gecmis = (fiyatGecmisi.get(anahtar) || []).filter((g) => g[2] !== h.id);
          const onceki = Math.max(0, ...gecmis.map((g) => g[1]));
          if (!h.eski && onceki >= h.fiyat * 1.10) {
            h.eski = onceki; h.oran = Math.round((1 - h.fiyat / onceki) * 100); h.dogrulama = "gecmis";
          }
          // Bu fiyat geçmişe eklenir, son 180 gün ve en çok 12 kayıt tutulur
          const kayit = [Date.parse(h.tarih), h.fiyat, h.id];
          const yeni = gecmis.concat([kayit]).filter((g) => g[0] >= Date.now() - 180 * 864e5).slice(-12);
          fiyatGecmisi.set(anahtar, yeni);
        }
        if (h.dogrulama === "metin" || h.dogrulama === "gecmis") dogrulanan++;
      }
      // Haber tekrar işlenmesin diye işaretlenir
      h.indirimIslendi = true;
    }
    console.log("[arkaplan] indirim: " + adaylar.length + " incelendi, " + dogrulanan + " dogrulandi, " + fiyatGecmisi.size + " urun izleniyor");
  }

  // Depodaki tüm haberleri, fiyat geçmişini ve öğrenme verisini Worker arşivine yazar
  async function gonder() {
    const haberler = [...depo.values()].sort((a, b) => Date.parse(b.tarih) - Date.parse(a.tarih));
    const simdi = Date.now();
    const r = await fetch(yazUrl + "/api/arsiv-yaz", {
      method: "POST", headers: { ...baslik, "X-Guncelleme": String(simdi) },
      body: JSON.stringify({ guncelleme: simdi, haberler, fiyatlar: Object.fromEntries(fiyatGecmisi), ogrenme: Object.fromEntries(ogrenme), okunan: [...okunan].slice(-2000) })
    });
    if (!r.ok) throw new Error("yazma HTTP " + r.status);
    kirli = false; sonYazma = simdi;
    console.log("[arkaplan] arsiv gonderildi: " + haberler.length + " haber");
  }

  /** Gemini (Worker uzerinden, ucretsiz kota): yeni haberleri puanlar (1-10 onem), tek cumle Turkce ozet yazar,
   *  ve kaynak kalitesini ogrenir. Sonuc haberin uzerine (ai: {p, o}) kaydedilir. */
  async function aiTur() {
    // Henüz puanlanmamış son 2 günün haberlerinden bir parti alınır
    const bekleyen = [...depo.values()]
      .filter((h) => !h.ai && !h.aiDenendi && Date.parse(h.tarih) >= Date.now() - 2 * 864e5)
      .sort((a, b) => Date.parse(b.tarih) - Date.parse(a.tarih))
      .slice(0, AI_PARTI);
    if (!bekleyen.length) return;
    // Gemini'ye gönderilecek haber listesi
    const liste = bekleyen.map((h, i) => i + ". [" + h.kaynak + "] " + (h.cevBaslik || h.baslik) + " - " + String(h.cevOzet || h.ozet || "").slice(0, 160)).join("\n");
    const istem = "Asagidaki haberleri degerlendir. Her haber icin JSON ver: {\"i\":sira, \"p\":1-10 haber degeri (10=cok onemli/yeni gelisme, 1=reklam/gurultu/magazin tekrari), \"o\":TURKCE tek cumle ozet (en fazla 140 karakter)}. Yalnizca JSON dizisi dondur.\n\n" + liste;
    // Modeller sırayla denenir; ilk başarılı olan kullanılır
    for (const model of ["gemini-flash-lite-latest", "gemini-3.1-flash-lite", "gemini-3.8-flash"]) {
      try {
        const r = await fetch(yazUrl + "/api/gemini-dahili?amac=haber&model=" + model, {
          method: "POST", headers: baslik, signal: AbortSignal.timeout(60000),
          body: JSON.stringify({ generationConfig: { responseMimeType: "application/json" }, contents: [{ parts: [{ text: istem }] }] })
        });
        if (!r.ok) continue;
        const j = await r.json();
        const metin = (((j.candidates || [])[0] || {}).content || {}).parts;
        const dizi = JSON.parse((metin || []).map((p) => p.text || "").join(""));
        let n = 0;
        // Her puan haberin üzerine yazılır ve kaynak ortalaması güncellenir
        for (const x of dizi) {
          const h = bekleyen[x.i];
          if (!h || !(x.p >= 1 && x.p <= 10)) continue;
          h.ai = { p: Math.round(x.p), o: String(x.o || "").slice(0, 160) };
          const o = ogrenme.get(h.kaynak) || { n: 0, t: 0 };
          o.n++; o.t += h.ai.p; ogrenme.set(h.kaynak, o);
          n++;
        }
        bekleyen.forEach((h) => { if (!h.ai) h.aiDenendi = true; });
        if (n) kirli = true;
        durum.ai = { son: Date.now(), puanlanan: (durum.ai ? durum.ai.puanlanan : 0) + n, ogrenilenKaynak: ogrenme.size };
        console.log("[arkaplan] ai: " + n + "/" + bekleyen.length + " haber puanlandi");
        return;
      } catch (e) { durum.aiSonHata = e.message.slice(0, 120); }
    }
  }

  // Ana döngü: tara, temizle, indirim işle, gerekirse gönder, çevir, ara sıra puanla; sonra bekle
  async function dongu() {
    for (;;) {
      const t0 = Date.now();
      durum.tur++;
      try {
        await tara();
        temizle();
        await indirimleriIsle();
        const yeniSayisi = (durum.son && durum.son.yeni) || 0;
        if (yeniSayisi) kirli = true;
        // İlk turda veya değişiklik varsa arşiv Worker'a gönderilir
        if (durum.tur === 1 || (kirli && Date.now() - sonYazma >= 60_000)) await gonder();   // yeni haber hemen gorunsun
        await cevirTur();
        if (durum.son && durum.son.cevrilen) kirli = true;
        if (durum.tur % 12 === 0) await aiTur();     // arastirma ajani icin Gemini kotasini koru
        if (kirli && Date.now() - sonYazma >= YAZMA_ARALIGI) await gonder();   // KV yazma kotasini koru
      } catch (e) {
        console.error("[arkaplan] tur hatasi: " + e.message);
      }
      // Tek seferlik kip (GitHub Actions, saatte bir): puanlama yapılır, arşiv zorla gönderilir, sinema verisi beklenir ve çıkılır
      if (process.env.NABIZ_TEK) {
        try { await aiTur(); await gonder(); } catch (e) { console.error("[arkaplan] tek tur sonu hatasi: " + e.message); }
        const sinemaSinir = Date.now() + 4 * 60_000;
        while (!durum.sinema && !durum.sinemaHata && Date.now() < sinemaSinir) await bekle(3000);
        console.log("[arkaplan] tek tur bitti");
        process.exit(0);
      }
      await bekle(Math.max(20_000, TUR_ARALIGI - (Date.now() - t0)));
    }
  }

  // Mevcut arşiv yüklenince döngü başlar
  mevcutuYukle().then(dongu);

  /** Arastirma icin: arsivdeki (3500 haber) konuyla ilgili en yeni haberler, Turkce basliklariyla. */
  function arsivAra(terimler, n) {
    // Terimlerden anahtar kelimeler çıkarılır
    const kelimeler = [...new Set(terimler.flatMap((t) => NABIZ.aramaNormal(t).split(/\s+/)).filter((w) => w.length > 2))];
    if (!kelimeler.length) return [];
    // Eşik: ilk terimin kelimelerinin yaklaşık yüzde 70'i
    const esik = Math.max(1, Math.ceil(NABIZ.aramaNormal(terimler[0]).split(/\s+/).filter((w) => w.length > 2).length * 0.7));
    return [...depo.values()]
      .map((h) => {
        const m = NABIZ.aramaNormal(h.baslik + " " + (h.cevBaslik || "") + " " + (h.ozet || ""));
        return { h, puan: kelimeler.filter((w) => m.includes(w)).length };
      })
      .filter((x) => x.puan >= esik)
      .sort((a, b) => b.puan - a.puan || Date.parse(b.h.tarih) - Date.parse(a.h.tarih))
      .slice(0, n)
      .map(({ h }) => ({ baslik: h.baslik, cevBaslik: h.cevBaslik, ozet: h.cevOzet || h.ozet, link: h.link, kaynak: h.kaynak, ulke: h.ulke, dil: h.dil, tarih: h.tarih }));
  }

  // Sinema arka plan görevi başlatılır
  require("./sinema.js").baslat({ NABIZ, getir, yazUrl, anahtar, durum });
  /** Worker (Cloudflare cikis IP'si) uzerinden cek: arama motorlari Render IP'sine alakasiz/bos sonuc verir. */
  async function getirVekil(url, sn) {
    const r = await fetch(yazUrl + "/api/vekil?u=" + encodeURIComponent(url), {
      headers: { "X-Nabiz-Anahtar": anahtar }, signal: AbortSignal.timeout(sn)
    });
    if (!r.ok) throw new Error("vekil HTTP " + r.status);
    return { govde: await r.text(), son: url };
  }

  /** Gemini url_context: sayfayi Google sunuculari acar (bulut IP engeline takilmaz). Yalnizca "basarili" okuma kabul edilir. */
  let geminiSira = Promise.resolve();
  function geminiSayfa(url) {
    const is = geminiSira.then(async () => {
      for (const model of ["gemini-flash-lite-latest", "gemini-3.1-flash-lite", "gemini-3.8-flash"]) {
        const r = await fetch(yazUrl + "/api/gemini-dahili?model=" + model, {
          method: "POST", headers: baslik, signal: AbortSignal.timeout(90000),
          body: JSON.stringify({ tools: [{ url_context: {} }], contents: [{ parts: [{ text:
            "Bu adresteki sayfanin ana metnini (menu/reklam haric) ozgun dilinde, kisaltmadan ve yorum katmadan aktar: " + url }] }] })
        }).catch(() => null);
        if (!r || !r.ok) { if (r && (r.status === 429 || r.status === 503)) continue; return ""; }
        const j = await r.json().catch(() => ({}));
        const c = (j.candidates || [])[0] || {};
        const durumlar = ((c.urlContextMetadata || {}).urlMetadata || []).map((m) => m.urlRetrievalStatus);
        if (!durumlar.length || !durumlar.every((d) => d === "URL_RETRIEVAL_STATUS_SUCCESS")) return "";
        return ((c.content || {}).parts || []).map((p) => p.text || "").join("").trim();
      }
      return "";
    });
    geminiSira = is.catch(() => "").then(() => new Promise((r) => setTimeout(r, 3000)));
    return is;
  }

  /** Sayfa metni merdiveni: dogrudan -> Worker -> Jina Reader -> Wayback. Ilk yeterli metin kazanir. */
  const sayfaOnbellek = new Map();   // ayni sayfa ayni arastirmada iki kez okunmasin
  // Sayfa metnini önbellekten ya da gerçek okumadan alır
  async function sayfaOku(url, sn = 20000) {
    const hit = sayfaOnbellek.get(url);
    if (hit && Date.now() - hit.t < 30 * 60_000) return hit.metin;
    const metin = await sayfaOkuGercek(url, sn);
    sayfaOnbellek.set(url, { t: Date.now(), metin });
    if (sayfaOnbellek.size > 400) sayfaOnbellek.delete(sayfaOnbellek.keys().next().value);
    return metin;
  }
  async function sayfaOkuGercek(url, sn) {
    // Hata veren adımı null yapan yardımcı
    const dene = async (f) => { try { return await f(); } catch (e) { return null; } };
    // 1. basamak: getir ile doğrudan (olmazsa Worker vekil) indirir, ana metni çıkarır; 600 karakter ve üstü yeterli sayılır
    const html = await dene(async () => (await getir(url, sn)).govde);
    let metin = html ? NABIZ.anaMetin(html) : "";
    if (metin && metin.length >= 600) return metin;
    // 2. basamak: telefon veya PC köprüsü üzerinden indirir
    const telefon = await dene(async () => NABIZ.anaMetin(await kopruGetir(url, sn)));
    if (telefon && telefon.length >= 600) return telefon;
    // 3. basamak: Jina Reader metin servisi; robot doğrulama sayfası dönerse reddedilir
    const jina = await dene(async () => {
      const r = await fetch("https://r.jina.ai/" + url, { headers: { "X-Return-Format": "text" }, signal: AbortSignal.timeout(sn) });
      return r.ok ? await r.text() : "";
    });
    if (jina && jina.length >= 600 && !/Are you a robot|captcha|Just a moment|Access denied/i.test(jina.slice(0, 600))) return jina;
    // 4. basamak: Internet Archive (Wayback) kopyası
    const arsiv = await dene(async () => {
      const r = await fetch("https://web.archive.org/web/2/" + url, { signal: AbortSignal.timeout(sn) });
      return r.ok ? NABIZ.anaMetin(await r.text()) : "";
    });
    if (arsiv && arsiv.length >= 600) return arsiv;
    // Son basamak: Gemini url_context ile sayfayı Google sunucularına okutur
    const g = await dene(() => geminiSayfa(url));
    return g && g.length >= 600 ? g : "";
  }

  // Araştırma modülü başlatılır ve dışarıya verilir
  const el = require("./arastirma.js").baslat({ NABIZ, getir, getirVekil, sayfaOku, ceviri: ceviriYap, altyazi, arsivAra, yazUrl, anahtar, durum });
  /** Istemci okunan haber kimliklerini bildirir; korunan (onemli) haberler okununca normal temizlige girer. */
  el.okundu = (idler) => {
    for (const id of idler.slice(0, 500)) { okunan.add(String(id)); const h = depo.get(String(id)); if (h && h.korunan) delete h.korunan; }
    if (okunan.size > 4000) [...okunan].slice(0, 1000).forEach((x) => okunan.delete(x));
    kirli = true;
  };
  return el;
}

module.exports = { baslat, durum };
