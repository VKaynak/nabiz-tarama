/**
 * NABIZ - arastirma gorevi (Render)
 *
 * Tarayicidaki arastirma modunun sunucu uyarlamasi: konuyu Wikipedia, haber,
 * YouTube (yt-dlp altyazilari dahil) ve web sayfalarinda tarar, raporu cikarir,
 * Turkceye cevirir ve Worker KV'ye yazar. Site yalnizca isi baslatir ve sonucu okur.
 * Takip listesindeki konular periyodik olarak kendiliginden yenilenir.
 */
"use strict";

// Tarayıcı ile paylaşılan araştırma yardımcıları (ayrıştırıcılar, adres üreticileri, cümle seçiciler)
const AR = require("./public/nabiz-arastirma.js");

// Aynı anda çalışabilecek araştırma işi sayısı, takip yenileme süresi, takip listesi sınırı ve kontrol aralığı
const ESZAMANLI_IS = 2;
const TAKIP_YENILEME = 6 * 3600_000;
const TAKIP_AZAMI = 12;
const BEKLEME_KONTROL = 20 * 60_000;

// İşleri en çok n tanesi aynı anda çalışacak biçimde yürütür; hata veren işin sonucu null olur
async function havuz(isler, n) {
  const cikti = []; let i = 0;
  const calis = async () => {
    while (i < isler.length) { const k = i++; try { cikti[k] = await isler[k](); } catch (e) { cikti[k] = null; } }
  };
  await Promise.all(Array.from({ length: Math.min(n, isler.length) }, calis));
  return cikti;
}

/** Dunya basini: Google News bolgeleri. Konu her dile cevrilip o ulkenin basininda aranir. */
const DUNYA = [
  { dil: "en", ulke: "🇺🇸 ABD/İngiltere", hl: "en-US", gl: "US", ceid: "US:en" },
  { dil: "de", ulke: "🇩🇪 Almanya", hl: "de", gl: "DE", ceid: "DE:de" },
  { dil: "fr", ulke: "🇫🇷 Fransa", hl: "fr", gl: "FR", ceid: "FR:fr" },
  { dil: "es", ulke: "🇪🇸 İspanya/Latin Amerika", hl: "es-419", gl: "MX", ceid: "MX:es-419" },
  { dil: "ru", ulke: "🇷🇺 Rusya", hl: "ru", gl: "RU", ceid: "RU:ru" },
  { dil: "ar", ulke: "🇦🇪 Arap dünyası", hl: "ar", gl: "AE", ceid: "AE:ar" },
  { dil: "pt", ulke: "🇧🇷 Brezilya", hl: "pt-BR", gl: "BR", ceid: "BR:pt-419" },
  { dil: "it", ulke: "🇮🇹 İtalya", hl: "it", gl: "IT", ceid: "IT:it" },
  { dil: "ja", ulke: "🇯🇵 Japonya", hl: "ja", gl: "JP", ceid: "JP:ja" },
  { dil: "zh", ulke: "🇨🇳 Çin", hl: "zh-CN", gl: "CN", ceid: "CN:zh-Hans" },
  { dil: "ko", ulke: "🇰🇷 Güney Kore", hl: "ko", gl: "KR", ceid: "KR:ko" },
  { dil: "hi", ulke: "🇮🇳 Hindistan", hl: "hi", gl: "IN", ceid: "IN:hi" },
  { dil: "id", ulke: "🇮🇩 Endonezya", hl: "id", gl: "ID", ceid: "ID:id" },
  { dil: "nl", ulke: "🇳🇱 Hollanda", hl: "nl", gl: "NL", ceid: "NL:nl" }
];
// Google News RSS arama adresini bölge ayarlarıyla üretir (son 1 yıl)
const gnUrl = (sorgu, b) => "https://news.google.com/rss/search?q=" + encodeURIComponent(sorgu + " when:1y") +
  "&hl=" + b.hl + "&gl=" + b.gl + "&ceid=" + b.ceid;

// Wikipedia'da atlanacak bölüm başlıkları: kaynaklar, dış bağlantılar vb.
const BOLUM_ATLA = /kaynak|dış bağlantı|ayrıca bak|references|external links|see also|bibliography|notes|further reading|dipnot|notlar|literatür/i;

/** Wikipedia metnini basliklarina gore bolumler; her bolumden ilk cumleleri alir. */
// Wikipedia metnini başlıklara göre bölümler ve her bölümden ilk cümleleri alır
function wikiBolumleri(metin, cumleler, kirp, bolumBasina = 4, azami = 16) {
  // Metin "== Başlık ==" kalıbından bölünür
  const p = String(metin || "").split(/\n={2,}\s*([^=\n]{2,70}?)\s*={2,}\s*\n/);
  const cikti = [];
  for (let i = 1; i < p.length - 1 && cikti.length < azami; i += 2) {
    const baslik = p[i].trim();
    if (BOLUM_ATLA.test(baslik)) continue;
    const c = cumleler(p[i + 1]).slice(0, bolumBasina).map((x) => kirp(x, 330));
    if (c.length) cikti.push({ baslik, cumleler: c });
  }
  return cikti;
}

// Videoların özetlenmesinde sırayla denenen Gemini modelleri
const GEMINI_MODELLER = ["gemini-flash-lite-latest", "gemini-flash-lite-latest", "gemini-3.1-flash-lite", "gemini-3.8-flash"];

/** Gemini API (ucretsiz kota): YouTube baglantisini dogrudan izler; altyazi sart degil. */
// Gemini'ye YouTube bağlantısını verip videonun özetini Türkçe ister; yalnızca ilk 20 dakikayı izletir
async function geminiOzet(yazUrl, anahtar, videoId, konu, model) {
  // Worker'ın dahili Gemini uç noktasına istek gönderilir
  const r = await fetch(yazUrl + "/api/gemini-dahili?model=" + model, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Nabiz-Anahtar": anahtar }, signal: AbortSignal.timeout(100000),
    body: JSON.stringify({ generationConfig: { mediaResolution: "MEDIA_RESOLUTION_LOW" }, contents: [{ parts: [
      { file_data: { file_uri: "https://www.youtube.com/watch?v=" + videoId }, video_metadata: { start_offset: "0s", end_offset: "1200s" } },
      { text: "Bu videoyu izle ve TÜRKÇE yaz: önce 3-4 cümlelik genel özet, sonra en önemli 6-8 noktayı madde madde, anlatılan araç/kavram/rakamları koru. Konu: " + konu + ". Videonun dili ne olursa olsun çıktı Türkçe olsun." }
    ] }] })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error && j.error.message) || "HTTP " + r.status);
  // Yanıt metni birleştirilir, yoksa boş döner
  return ((j.candidates || [])[0] || {}).content ? j.candidates[0].content.parts.map((p) => p.text || "").join("").trim() : "";
}

/** Altyazi metnini Gemini'ye METIN olarak verir (video isleme yok): YouTube'un kendi ozeti gibi ~1-3 sn. */
// Altyazı metnini Gemini'ye metin olarak verip Türkçe özetini alır; modelleri sırayla dener
async function geminiMetinOzet(yazUrl, anahtar, metin, konu) {
  let son;
  for (const model of GEMINI_MODELLER) {
    try {
      const r = await fetch(yazUrl + "/api/gemini-dahili?model=" + model, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Nabiz-Anahtar": anahtar }, signal: AbortSignal.timeout(40000),
        body: JSON.stringify({ contents: [{ parts: [{ text:
          "Asagidaki video altyazisini TÜRKÇE özetle: önce 3-4 cümlelik genel özet, sonra en önemli 6-8 noktayı madde madde. Konu: " + konu + ". Altyazı:\n" + metin.slice(0, 60000) }] }] })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((j.error && j.error.message) || "HTTP " + r.status);
      const t = (((j.candidates || [])[0] || {}).content || {}).parts;
      if (t) return t.map((p) => p.text || "").join("").trim();
    } catch (e) { son = e; }
  }
  throw son || new Error("ozet yok");
}

// Ücretsiz kotada yoğunluk hatası gelirse bekleyip videoyu yeniden özetletir
/** Ucretsiz kotada 429/503 gelirse bekleyip tekrar dener. */
async function geminiDene(yazUrl, anahtar, videoId, konu) {
  let son;
  // En çok 2 tur, her turda tüm modeller denenir
  for (let tur = 0; tur < 2; tur++) {
    for (const model of GEMINI_MODELLER) {
      try { return await geminiOzet(yazUrl, anahtar, videoId, konu, model); }
      catch (e) {
        son = e;
        // Geçici hatalarda sonraki modele geçilir, kalıcı hatada hemen fırlatılır
        if (!/429|503|quota|rate|overloaded|exhausted|demand|unavailable|not found|no longer|timeout|aborted|fetch failed/i.test(e.message)) throw e;
      }
    }
    // Turlar arasında 12 saniye bekler
    await new Promise((r) => setTimeout(r, 12000));
  }
  throw son;
}

// Araştırma adımları: kimlik ve arayüzde görünen ad
const ADIMLAR = [
  ["wikiTR", "Wikipedia (Türkçe)"], ["wikiEN", "Wikipedia (İngilizce)"], ["haber", "Haber aramaları (Bing + Google)"],
  ["dunya", "Dünya basını (14 ülke/dil)"], ["arsiv", "Haber arşivimiz (177 kaynak)"],
  ["video", "YouTube videoları"], ["altyazi", "Video altyazıları (yt-dlp)"], ["web", "Web sayfaları"],
  ["derin", "Derin araştırma (arama → sayfalar → yapay zeka raporu)"], ["derle", "Derleme ve çıkarım"]
];

// Derin araştırma ajanı modülü
const DERIN = require("./derin.js");

// Araştırma görevini kurar; konuyu kuyruğa alma, durum sorgulama ve rapora soru sorma işlevlerini döndürür
function baslat({ NABIZ, getir, getirVekil, sayfaOku, ceviri, altyazi, arsivAra, yazUrl, anahtar, durum }) {
  const isler = new Map();       // id -> is durumu (bellekte; canli ilerleme icin)
  const kuyruk = [];
  let calisan = 0;
  let liste = [];                // [{id, konu, tarih}] takip listesi (KV'de de tutulur)

  // Türkçe harflerin sadeleştirme tablosu
  const TR = { ç: "c", ğ: "g", ı: "i", i: "i", ö: "o", ş: "s", ü: "u" };
  /** Konu adindan URL-guvenli kimlik: Turkce harfler sadelesir; latin olmayan konular icin ozet kullanilir. */
  const slug = (konu) => {
    const t = String(konu).replace(/İ/g, "i").toLowerCase().replace(/̇/g, "").replace(/[çğıöşü]/g, (c) => TR[c])
      .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);
    return t.length >= 3 ? t : "k-" + require("crypto").createHash("md5").update(String(konu)).digest("hex").slice(0, 10);
  };
  // Adresi indirip gövde metnini döndürür
  const al = async (u, sn = 20000) => (await getir(u, sn)).govde;

  // Tek konu için tüm kaynaklardan veri toplar (Wikipedia, haber, dünya basını, arşiv, YouTube, altyazı, web) ve ilerlemeyi bildir fonksiyonuyla bildirir
  async function tara(konu, bildir) {
    const derleme = { konu, konuEN: konu, wiki: [], haber: [], dunya: [], arsiv: [], video: [], web: [], sayfaMetin: [], altyaziMetin: [] };

    // Ingilizce Wikipedia'da Turkce terimle arama sonuc vermiyor; konuyu cevir.
    try {
      const c = await ceviri([konu], "tr", "en");
      if (c && c[0] && c[0].toLowerCase() !== konu.toLowerCase()) derleme.konuEN = c[0];
    } catch (e) { /* cevrilemezse Turkce terimle devam */ }
    const konuEN = derleme.konuEN;

    // 1) Wikipedia: her dilde ilgili ilk 4 madde (bolum bolum islenecek)
    for (const dil of ["tr", "en"]) {
      try {
        const sorgu = dil === "en" ? konuEN : konu;
        const adaylar = AR.wikiAramaAyristir(await al(AR.A_URL.wikiAra(dil, sorgu)));
        const secim = adaylar.filter((a) => a.kelime > 200 && AR.wikiAlakali(a.baslik, sorgu)).slice(0, 4);
        for (const s of secim) {
          try {
            const w = AR.wikiMetinAyristir(await al(AR.A_URL.wikiMetin(dil, s.baslik)));
            if (w && w.metin.length > 500) derleme.wiki.push({ ...w, dil, link: "https://" + dil + ".wikipedia.org/wiki/" + encodeURIComponent(w.baslik) });
          } catch (e) { /* tek madde atlanir */ }
        }
        bildir(dil === "tr" ? "wikiTR" : "wikiEN", derleme.wiki.filter((w) => w.dil === dil).length + " madde");
      } catch (e) { bildir(dil === "tr" ? "wikiTR" : "wikiEN", "ulaşılamadı"); }
    }

    // Bing ve Google haber akışları paralel çekilir, tekilleştirilir ve ilk 24 alınır
    // 2) Guncel haberler (Bing tr/en + Google tr/en)
    try {
      const [bt, be, gt, ge] = await Promise.all([
        al(NABIZ.bingAkisUrl(konu, "tr")).then((x) => NABIZ.bingAyristir(x, "tr")).catch(() => []),
        al(NABIZ.bingAkisUrl(konuEN, "en")).then((x) => NABIZ.bingAyristir(x, "en")).catch(() => []),
        al(NABIZ.googleAkisUrl(konu, "1y", "tr")).then((x) => NABIZ.googleAyristir(x, "tr")).catch(() => []),
        al(NABIZ.googleAkisUrl(konuEN, "1y", "en")).then((x) => NABIZ.googleAyristir(x, "en")).catch(() => [])
      ]);
      derleme.haber = NABIZ.tekillestir([...bt, ...be, ...gt, ...ge]).slice(0, 24);
      bildir("haber", derleme.haber.length + " haber");
    } catch (e) { bildir("haber", "ulaşılamadı"); }

    // 3) Dunya basini: konu her dile cevrilip o ulkenin Google News'inde aranir
    try {
      const sonuc = await havuz(DUNYA.map((b) => async () => {
        let sorgu = konuEN;
        if (b.dil !== "en") {
          try { const c = await ceviri([konuEN], "en", b.dil); if (c && c[0]) sorgu = c[0]; } catch (e) { /* Ingilizce sorguyla dene */ }
        }
        const haberler = NABIZ.googleAyristir(await al(gnUrl(sorgu, b), 20000), b.dil).slice(0, 6);
        return { dil: b.dil, ulke: b.ulke, sorgu, haberler };
      }), 4);
      derleme.dunya = sonuc.filter((x) => x && x.haberler.length);
      bildir("dunya", derleme.dunya.length + " ülke/dilde " + derleme.dunya.reduce((t, x) => t + x.haberler.length, 0) + " haber");
    } catch (e) { bildir("dunya", "ulaşılamadı"); }

    // 4) Kendi haber arsivimiz (177 kaynak, arka planda cevrilmis)
    try {
      derleme.arsiv = arsivAra ? arsivAra([konu, konuEN], 30) : [];
      bildir("arsiv", derleme.arsiv.length + " haber");
    } catch (e) { bildir("arsiv", "ulaşılamadı"); }

    // 5) YouTube: iki farkli aramadan 12 video; ilk 8'inin tam aciklamasi/bolumleri
    try {
      const [v1, v2] = await Promise.all([
        al(AR.A_URL.youtube(konu + " nedir nasıl"), 25000).then(AR.youtubeAyristir).catch(() => []),
        al(AR.A_URL.youtube(konuEN + " explained how it works"), 25000).then(AR.youtubeAyristir).catch(() => [])
      ]);
      const gorulen = new Set();
      derleme.video = [...v1.slice(0, 7), ...v2.slice(0, 7)].filter((v) => !gorulen.has(v.id) && gorulen.add(v.id)).slice(0, 12);
      await havuz(derleme.video.slice(0, 8).map((v) => async () => {
        const d = AR.videoDetayAyristir(await al(v.link, 25000));
        if (d.aciklama && d.aciklama.length > v.aciklama.length) v.aciklama = d.aciklama;
        if (d.bolumler.length) v.bolumler = d.bolumler;
        if (d.sure) v.sureSn = d.sure;
      }), 3);
      const zengin = derleme.video.filter((v) => v.bolumler && v.bolumler.length).length;
      bildir("video", derleme.video.length + " video" + (zengin ? " · " + zengin + "'inde bölüm listesi" : ""));
    } catch (e) { bildir("video", "ulaşılamadı"); }

    // 6) Altyazilar: ilk 6 videonun (yt-dlp); once Turkce, yoksa Ingilizce
    try {
      let altyaziVar = 0, geminiVar = 0, geminiHata = "", geminiAcik = true;
      const bitisZamani = Date.now() + 6 * 60 * 1000;   // bu adim en cok 6 dk surer
      await havuz(derleme.video.slice(0, 12).map((v) => async () => {
        // Once Gemini (altyazi gerekmez, 2-5 sn); olmazsa altyazi (yt-dlp/kopru) + metin ozeti.
        if (geminiAcik && Date.now() < bitisZamani) {
          const ozet = await geminiDene(yazUrl, anahtar, v.id, konu).catch((e) => { geminiHata = e.message; if (/tanimli degil|yetkisiz/.test(e.message)) geminiAcik = false; return ""; });
          if (ozet) { v.geminiOzet = ozet; derleme.altyaziMetin.push(ozet); geminiVar++; return; }
        }
        if (Date.now() > bitisZamani) return;
        let a = null;
        try { a = await altyazi(v.id, "tr"); } catch (e) { /* Ingilizceyi dene */ }
        if (!a || !(a.kelime > 150)) { try { a = await altyazi(v.id, "en"); v.altyaziDili = "en"; } catch (e) { a = null; } }
        if (a && a.kelime > 150) {
          v.altyaziKelime = a.kelime;
          v.oneCikan = AR.altyaziOneCikan(a.parcalar, v.altyaziDili === "en" ? konuEN : konu, 5);
          if (v.altyaziDili !== "en") derleme.altyaziMetin.push(a.metin);
          altyaziVar++;
          if (geminiAcik) {
            const o = await geminiMetinOzet(yazUrl, anahtar, a.metin, konu).catch((e) => { geminiHata = e.message; return ""; });
            if (o) { v.geminiOzet = o; geminiVar++; }
          }
        }
      }), 6);
      bildir("altyazi", altyaziVar + " videonun altyazısı okundu" + (geminiVar ? " · " + geminiVar + " videoyu Gemini özetledi" : "") + (geminiHata ? " · Gemini son hata: " + geminiHata.slice(0, 80) : ""));
    } catch (e) { bildir("altyazi", "atlandı"); }

    // 7) Web sayfalari. Bing'in web aramasi bulut IP'lerinden alakasiz sonuc veriyor; bu yuzden
    //    adaylar guvenilir uclardan toplanir: Wikipedia maddelerinin dis baglantilari (kaynakca),
    //    haber arsivimizdeki/aramalardaki yayinci sayfalari ve (varsa) Bing sonuclari.
    try {
      const adaylar = [];
      // 7a) Wikipedia dis baglantilari
      for (const w of derleme.wiki.slice(0, 4)) {
        try {
          const j = JSON.parse(await al("https://" + w.dil + ".wikipedia.org/w/api.php?action=query&format=json&prop=extlinks&ellimit=60&redirects=1&titles=" + encodeURIComponent(w.baslik)));
          const sayfalar = Object.values((j.query && j.query.pages) || {});
          for (const sy of sayfalar) for (const e of (sy.extlinks || [])) adaylar.push({ link: e["*"], baslik: "", tur: "kaynakca" });
        } catch (e) { /* tek madde atlanir */ }
      }
      // 7b) Haber sayfalari (Google yonlendirme linkleri okunamaz; yayinciya cozulenler alinir)
      for (const h of [...derleme.arsiv, ...derleme.haber]) {
        if (!h.dolayli && /^https?:/.test(h.link)) adaylar.push({ link: h.link, baslik: h.cevBaslik || h.baslik, tur: "haber" });
      }
      // 7c) Bing web (sonuc veriyorsa)
      // Arama motorlari Worker (Cloudflare IP) uzerinden sorgulanir; DuckDuckGo HTML + Bing RSS (TR ve EN).
      const sorgular = [[konu + " nedir nasıl yapılır", "tr"], [konuEN + " tutorial guide", "en"], [konuEN + " how it works", "en"]];
      // DuckDuckGo HTML sonuçlarını ayrıştıran yardımcı
      const ddgAra = async (q) => {
        const html = await getirVekil("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(q), 20000);
        const bul = [];
        for (const m of html.govde.matchAll(/result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
          const u = /uddg=([^&"]+)/.exec(m[1]);
          const link = u ? decodeURIComponent(u[1]) : m[1];
          if (/^https?:/.test(link)) bul.push({ link, baslik: NABIZ.temizle(m[2]), tur: "web" });
        }
        return bul;
      };
      // Bing web sonuçlarını ayrıştıran yardımcı
      const bingAra = async (q, pazar) => AR.bingWebAyristir((await getirVekil(AR.A_URL.bingWeb(q, pazar), 20000)).govde, NABIZ.temizle)
        .map((w) => ({ link: w.link, baslik: w.baslik, tur: "web" }));
      // Her sorgu iki arama motorunda denenir; biri çalışmazsa diğeri kullanılır
      for (const [q, pazar] of sorgular) {
        for (const f of [() => ddgAra(q), () => bingAra(q, pazar)]) {
          try { adaylar.push(...(await f())); } catch (e) { /* bir motor yoksa digeri */ }
        }
      }

      // Tekille; ayni siteden en cok 2 sayfa; gereksiz alan adlarini ele
      const sayac = new Map(), gorulen = new Set();
      const secilen = adaylar.filter((a) => {
        if (!/^https?:/.test(a.link) || gorulen.has(a.link)) return false;
        if (/wikipedia\.org|wiktionary|wikimedia|archive\.org|doi\.org|youtube\.com|youtu\.be|google\.|facebook\.|twitter\.|x\.com|linkedin\.|instagram\.|\.pdf(\?|$)|\.(jpg|png|zip)$/i.test(a.link)) return false;
        let host = ""; try { host = new URL(a.link).hostname; } catch (e) { return false; }
        if ((sayac.get(host) || 0) >= 2) return false;
        sayac.set(host, (sayac.get(host) || 0) + 1); gorulen.add(a.link);
        return true;
      }).slice(0, 40);
      derleme.web = secilen;

      // Konudan anahtar kelimeler çıkarılır; sayfa bunların en az yüzde 60'ını içermeli
      const anahtarTR = NABIZ.aramaNormal(konu).split(/\s+/).filter((w) => w.length > 3);
      const anahtarEN = NABIZ.aramaNormal(konuEN).split(/\s+/).filter((w) => w.length > 3);
      const alakali = (dz, k) => !k.length || k.filter((x) => dz.includes(x)).length >= Math.max(1, Math.ceil(k.length * 0.6));
      // Sayfalar paralel okunur; kısa veya konuyla ilgisiz olanlar elenir
      derleme.sayfaMetin = (await havuz(secilen.map((w) => async () => {
        const metin = await sayfaOku(w.link, 18000);
        if (!metin || metin.length < 600) return null;
        const dz = NABIZ.aramaNormal(metin);
        // Haber sayfalari zaten konu aramasindan geldi; kaynakca/web baglantilarinda alakasizlar elenir.
        if (w.tur !== "haber" && !alakali(dz, anahtarTR) && !alakali(dz, anahtarEN)) return null;
        return { link: w.link, baslik: w.baslik || w.link, metin };
      }), 6)).filter(Boolean).slice(0, 25);
      bildir("web", derleme.sayfaMetin.length + " sayfa okundu (" + secilen.length + " adaydan)");
    } catch (e) { bildir("web", "ulaşılamadı"); }

    return derleme;
  }

  // Toplanan veriden rapor nesnesini üretir (tanım, ayrıntılı bölümler, zaman çizelgesi, kavramlar, araçlar, haber, video, kaynaklar)
  function derle(d) {
    const trWiki = d.wiki.filter((w) => w.dil === "tr");
    const enWiki = d.wiki.filter((w) => w.dil === "en");
    const sayfa = d.sayfaMetin.map((s) => s.metin);
    const altyaziM = d.altyaziMetin || [];
    // Tüm kaynak metinleri tek havuzda toplanır
    const havuzMetin = [...d.wiki.map((w) => w.metin), ...sayfa, ...altyaziM,
      ...d.haber.map((h) => h.baslik + ". " + h.ozet),
      ...d.video.map((v) => v.baslik + ". " + v.aciklama)].filter(Boolean);
    const trHavuz = [...trWiki.map((w) => w.metin), ...sayfa, ...altyaziM].filter(Boolean);
    const trTanim = AR.tanimCikar(trWiki[0] && trWiki[0].metin);

    // Ayrintili bolumler: Turkce maddeler once; yetersizse Ingilizce maddeler (sonra cevrilir)
    let ayrintili = trWiki.slice(0, 2).flatMap((w) => wikiBolumleri(w.metin, AR.cumleler, AR.kirp).map((b) => ({ ...b, kaynak: w.baslik + " (tr)", link: w.link })));
    let ayrintiDili = "tr";
    if (ayrintili.length < 5) {
      ayrintili = ayrintili.concat(enWiki.slice(0, 2).flatMap((w) => wikiBolumleri(w.metin, AR.cumleler, AR.kirp, 3, 12)
        .map((b) => ({ ...b, kaynak: w.baslik + " (en)", link: w.link, en: true }))));
      ayrintiDili = "karma";
    }

    // Zaman çizelgesi: Türkçe Wikipedia varsa o, yoksa İngilizce ilk iki sayfadaki cümleler taranır
    // Zaman cizelgesi: yil iceren cumleler (her yildan en uygun bir cumle)
    const yilKaynak = trWiki.length ? trWiki : enWiki;
    const yilCumleleri = new Map();
    // Cümlelerde 1500 ile 2029 arası bir yıl geçiyorsa, her yıl için ilk bulunan cümle (en çok 280 karakter) saklanır; İngilizce kaynak ise işaretlenir
    for (const w of yilKaynak.slice(0, 2)) {
      for (const c of AR.cumleler(w.metin)) {
        const m = c.match(/\b(1[5-9]\d\d|20[0-2]\d)\b/);
        if (m && !yilCumleleri.has(m[1])) yilCumleleri.set(m[1], { yil: Number(m[1]), cumle: AR.kirp(c, 280), en: !trWiki.length });
      }
    }
    // Yıllar küçükten büyüğe sıralanır ve en çok 18 olay alınır
    const zaman = [...yilCumleleri.values()].sort((a, b) => a.yil - b.yil).slice(0, 18);

    // Rapor nesnesi: konu, tarih ve kaynak sayıları (istatistik) ile tanım ve ayrıntılı anlatım
    return {
      konu: d.konu,
      tarih: new Date().toISOString(),
      istatistik: {
        wiki: d.wiki.length, haber: d.haber.length, dunyaUlke: d.dunya.length,
        dunyaHaber: d.dunya.reduce((t, x) => t + x.haberler.length, 0), arsiv: d.arsiv.length,
        video: d.video.length, altyazi: d.video.filter((v) => v.altyaziKelime).length, sayfa: d.sayfaMetin.length
      },
      tanim: trTanim.length ? trTanim : AR.tanimCikar(enWiki[0] && enWiki[0].metin),
      tanimDili: trTanim.length ? "tr" : "en",
      ayrintili, ayrintiDili, zaman,
      // Wikipedia bölüm başlıklarından harita (24 adede kadar benzersiz), havuz metninden kavramlar ve araçlar çıkarılır
      harita: [...new Set(d.wiki.flatMap((w) => AR.bolumler(w.metin)))].slice(0, 24),
      kavramlar: AR.kavramlar(havuzMetin, d.konu, 24),
      araclar: AR.araclar(havuzMetin).slice(0, 18),
      // Nasıl çalışır ve örnek cümleleri, düzenli ifadelerle (NASIL_RE, ORNEK_RE) havuz metninden seçilir
      nasil: AR.cumleSec(trHavuz.length ? trHavuz : havuzMetin, AR.NASIL_RE, 14, d.konu),
      ornekler: AR.cumleSec(trHavuz.length ? trHavuz : havuzMetin, AR.ORNEK_RE, 10, d.konu),
      // Haber, dünya haberleri, arşiv ve video listeleri rapora aynen eklenir (haberlerden ilk 20)
      haber: d.haber.slice(0, 20),
      dunya: d.dunya,
      arsiv: d.arsiv,
      video: d.video,
      // Kaynak özetleri: ilk 12 sayfa metninden konu anahtar sözcüklerini (3 harften uzun) içeren cümleler seçilir; en az 2 ilgili cümle yoksa sayfanın ilk cümleleri alınır (en çok 3)
      kaynakOzetleri: d.sayfaMetin.slice(0, 12).map((s) => {
        const anahtarlar = NABIZ.aramaNormal(d.konu).split(/\s+/).filter((w) => w.length > 3);
        const c = AR.cumleler(s.metin);
        const ilgili = c.filter((x) => anahtarlar.some((k) => NABIZ.aramaNormal(x).includes(k)));
        return { baslik: s.baslik || s.link, link: s.link, cumleler: (ilgili.length >= 2 ? ilgili : c).slice(0, 3).map((x) => AR.kirp(x, 300)) };
      }),
      // Kaynak listesi: Wikipedia sayfaları, sayfa metni alınan siteler ve ilk 12 haber bağlantısı
      kaynaklar: [
        ...d.wiki.map((w) => ({ ad: "Wikipedia · " + w.baslik, link: w.link })),
        ...d.sayfaMetin.map((s) => ({ ad: s.baslik || s.link, link: s.link })),
        ...d.haber.slice(0, 12).map((h) => ({ ad: h.kaynak + " · " + h.baslik, link: h.link }))
      ]
    };
  }

  /** Yabanci kaynaklardan gelen metinleri Turkceye cevirir (AI kotasi icin sinirli). */
  async function raporuCevir(rapor) {
    // İngilizce metin tespiti: Latin harfi var, Türkçe özel harf yok
    const ingilizceMi = (c) => /[a-z]/i.test(c) && !/[çğışöü]/i.test(c);
    // İngilizce metinleri tekil yapıp toplu çevirir; hata olursa boş harita döner
    const cevirIngilizce = async (metinler) => {
      const tek = [...new Set(metinler.filter(ingilizceMi))];
      if (!tek.length) return new Map();
      try {
        const cev = await ceviri(tek, "en", "tr");
        return new Map(tek.map((o, i) => [o, cev[i]]));
      } catch (e) { return new Map(); }
    };

    // Çevrilecek metinler toplanır, çevrilir ve rapordaki alanlara geri yazılır
    const ayrBaslik = rapor.ayrintili.filter((b) => b.en).slice(0, 12);
    const harita = await cevirIngilizce([
      ...rapor.tanim, ...rapor.nasil, ...rapor.ornekler, ...rapor.harita, ...rapor.kavramlar.map((k) => k.terim),
      ...ayrBaslik.flatMap((b) => [b.baslik, ...b.cumleler]),
      ...rapor.zaman.filter((z) => z.en).map((z) => z.cumle)
    ]);
    const uygula = (d) => d.map((c) => harita.get(c) || c);
    rapor.tanim = uygula(rapor.tanim); rapor.nasil = uygula(rapor.nasil);
    rapor.ornekler = uygula(rapor.ornekler); rapor.harita = uygula(rapor.harita);
    rapor.kavramlar = rapor.kavramlar.map((k) => ({ ...k, terim: harita.get(k.terim) || k.terim }));
    rapor.ayrintili = rapor.ayrintili.map((b) => b.en ? { ...b, baslik: harita.get(b.baslik) || b.baslik, cumleler: uygula(b.cumleler) } : b);
    rapor.zaman = rapor.zaman.map((z) => ({ ...z, cumle: harita.get(z.cumle) || z.cumle }));
    if (rapor.tanimDili === "en" && rapor.tanim.some((c) => harita.has(c))) rapor.tanimDili = "en-cevrildi";

    // Yabanci haber basliklari (Google/Bing) ve dunya basini: dil dil Turkceye
    const dilGruplari = new Map();
    const ekle = (h) => { if (h.dil && h.dil !== "tr" && !h.cevBaslik) { if (!dilGruplari.has(h.dil)) dilGruplari.set(h.dil, []); dilGruplari.get(h.dil).push(h); } };
    rapor.haber.forEach(ekle);
    rapor.dunya.forEach((u) => u.haberler.forEach((h) => ekle({ ...h, dil: u.dil, _ref: h })));
    for (const [dil, liste] of dilGruplari) {
      try {
        const c = await ceviri(liste.map((h) => h.baslik), dil, "tr");
        liste.forEach((h, i) => { if (c[i] && c[i] !== h.baslik) (h._ref || h).cevBaslik = c[i]; });
      } catch (e) { /* ozgun dilde kalir */ }
    }
  }

  // Raporu ve takip listesini Worker'a yazar; takip listesinde aynı konu tekrarlanmaz, en çok 12 konu tutulur
  async function yaz(is) {
    liste = [{ id: is.id, konu: is.konu, tarih: is.rapor.tarih }, ...liste.filter((x) => x.id !== is.id && x.konu.toLowerCase() !== is.konu.toLowerCase())].slice(0, TAKIP_AZAMI);
    const r = await fetch(yazUrl + "/api/arastirma-yaz", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Nabiz-Anahtar": anahtar },
      body: JSON.stringify({ id: is.id, rapor: is.rapor, liste })
    });
    if (!r.ok) throw new Error("arastirma yazma HTTP " + r.status);
  }

  // Bir araştırma işini yürütür: derin ajan ile klasik toplayıcı paralel çalışır, rapor çevrilip Worker'a yazılır
  async function calistir(is) {
    is.durum = "suruyor";
    is.adimlar = ADIMLAR.map(([id, ad]) => ({ id, ad, durum: "bekliyor" }));
    is.adimlar[0].durum = "suruyor";
    // Adımı bitmiş sayar ve sıradaki adımı çalışıyor yapar
    const bildir = (id, not) => {
      const a = is.adimlar.find((x) => x.id === id);
      if (a) { a.durum = "bitti"; a.not = not; }
      const sira = is.adimlar.findIndex((x) => x.durum === "bekliyor");
      if (sira >= 0) is.adimlar[sira].durum = "suruyor";
    };
    try {
      // Derin ajan, klasik toplayicilarla AYNI ANDA calisir (toplam sure kisalir).
      const derinAdim = is.adimlar.find((x) => x.id === "derin");
      if (derinAdim) derinAdim.durum = "suruyor";
      // Derin araştırma ajanı arka planda çalıştırılır, en çok 20 dakika beklenir
      const derinIs = (async () => {
        try {
          let konuEN = is.konu;
          try { const c = await ceviri([is.konu], "tr", "en"); if (c && c[0]) konuEN = c[0]; } catch (e) { /* konu aynen kullanilir */ }
          const ajan = DERIN.baslat({ NABIZ, AR, getirVekil, sayfaOku, yazUrl, anahtar });
          const sonuc = await Promise.race([
            ajan.derinArastir(is.konu, konuEN, (not, kismi) => { if (derinAdim) derinAdim.not = not; if (kismi) is.kismi = kismi; }),
            new Promise((_, red) => setTimeout(() => red(new Error("zaman asimi (20 dk)")), 20 * 60_000))
          ]);
          if (derinAdim) { derinAdim.durum = "bitti"; derinAdim.not = sonuc ? sonuc.istatistik.sayfa + " sayfa · " + sonuc.bolumler.length + " bölümlük rapor · " + sonuc.istatistik.sureSn + " sn" : "yeterli kaynak bulunamadı"; }
          return sonuc;
        } catch (e) {
          console.warn("[arastirma] derin arastirma: " + e.message);
          if (derinAdim) { derinAdim.durum = "bitti"; derinAdim.not = "yapılamadı: " + e.message.slice(0, 90); }
          return null;
        }
      })();
      // Klasik toplama, rapor üretimi ve çeviri yapılır
      const derleme = await tara(is.konu, bildir);
      const rapor = derle(derleme);
      await raporuCevir(rapor);
      rapor.id = is.id;
      // Derin ajanın sonucu bekleyip rapora eklenir
      const derinSonuc = await derinIs;
      if (derinSonuc) rapor.derin = derinSonuc;
      bildir("derle", rapor.kaynaklar.length + " kaynak işlendi");
      is.rapor = rapor;
      await yaz(is);
      is.durum = "bitti";
      console.log("[arastirma] bitti: " + is.konu);
    } catch (e) {
      is.durum = "hata"; is.hata = e.message.slice(0, 160);
      console.error("[arastirma] hata (" + is.konu + "): " + e.message);
    }
  }

  // Kuyruktaki işleri eşzamanlı iş sınırına kadar başlatır
  function siradaki() {
    while (calisan < ESZAMANLI_IS && kuyruk.length) {
      const is = kuyruk.shift();
      calisan++;
      calistir(is).finally(() => { calisan--; siradaki(); });
    }
  }

  /** Konuyu kuyruga alir; ayni konu zaten calisiyorsa onu verir. */
  function isBaslat(konu) {
    const id = slug(konu);
    if (!id) throw new Error("gecersiz konu");
    const var_ = isler.get(id);
    if (var_ && (var_.durum === "bekliyor" || var_.durum === "suruyor")) return id;
    const is = { id, konu, durum: "bekliyor", adimlar: ADIMLAR.map(([i, ad]) => ({ id: i, ad, durum: "bekliyor" })), t: Date.now() };
    isler.set(id, is);
    kuyruk.push(is);
    siradaki();
    return id;
  }

  // İşin canlı durumunu döndürür; bitmişse raporu da içerir
  function isDurum(id) {
    const is = isler.get(id);
    if (!is) return null;
    return { id, konu: is.konu, durum: is.durum, adimlar: is.adimlar, hata: is.hata, kismi: is.durum === "bitti" ? undefined : is.kismi, rapor: is.durum === "bitti" ? is.rapor : undefined };
  }

  // Başlangıçta takip listesini Worker'dan yükler
  async function listeYukle() {
    try {
      const r = await fetch(yazUrl + "/api/arastirma-liste-dahili", { headers: { "X-Nabiz-Anahtar": anahtar } });
      if (r.ok) liste = (await r.json()).liste || [];
      console.log("[arastirma] takip listesi: " + liste.length + " konu");
    } catch (e) { /* bos liste ile devam */ }
  }

  /** Takip listesindeki en eski raporu periyodik yeniler (haber geldikce guncel kalsin). */
  async function takipDongusu() {
    await listeYukle();
    for (;;) {
      await new Promise((r) => setTimeout(r, BEKLEME_KONTROL));
      const eski = [...liste].sort((a, b) => Date.parse(a.tarih) - Date.parse(b.tarih))[0];
      if (eski && Date.now() - Date.parse(eski.tarih) > TAKIP_YENILEME) {
        console.log("[arastirma] takip yenileme: " + eski.konu);
        isBaslat(eski.konu);
      }
    }
  }

  // Takip döngüsü başlatılır ve durum nesnesine kuyruk bilgisi eklenir
  takipDongusu();
  Object.defineProperty(durum, "arastirma", { enumerable: true, get: () => ({ calisan, kuyruk: kuyruk.length, takip: liste.length }) });
  /** Rapor uzerinde soru-cevap: bellekte yoksa Worker KV'sinden alinir. */
  async function sor(id, soru) {
    let rapor = (isler.get(id) || {}).rapor;
    if (!rapor) {
      const r = await fetch(yazUrl + "/api/arastirma-rapor-dahili?id=" + encodeURIComponent(id), { headers: { "X-Nabiz-Anahtar": anahtar } });
      if (!r.ok) throw new Error("rapor bulunamadi");
      const j = await r.json();
      rapor = j.rapor || j;
    }
    return DERIN.baslat({ NABIZ, AR, getirVekil, sayfaOku, yazUrl, anahtar }).sor(rapor, soru);
  }

  return { isBaslat, isDurum, sor };
}

module.exports = { baslat };
