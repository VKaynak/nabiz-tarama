/**
 * NABIZ - Derin arastirma ajani (Render uzerinde, arka planda).
 *
 * Akis: plan (alt sorular + arama sorgulari) -> arama (DuckDuckGo + Bing, Worker uzerinden)
 *       -> sayfalari oku -> kaynak basina notlar -> eksik bul, 2. tur -> bolum bolum rapor yaz.
 * Gemini yalnizca planlama/not/yazim icin kullanilir (Worker'daki /api/gemini-dahili);
 * arama ve sayfa okuma kendi merdivenimizle yapilir (dogrudan, Worker, telefon koprusu, Jina, Wayback).
 */
"use strict";

// Gemini modelleri, sırayla denenir; biri hata verirse sonraki kullanılır
const MODELLER = ["gemini-flash-lite-latest", "gemini-3.1-flash-lite", "gemini-3.8-flash", "gemini-flash-latest"];
const SAYFA_METIN_SINIRI = 9000;       // sayfa basina Gemini'ye verilen en cok karakter
const ILK_TUR_SAYFA = 90;              // 1. turda okunacak en cok aday
const IKINCI_TUR_SAYFA = 40;           // eksikleri kapatmak icin 2. tur
const NOT_PARTISI = 6;                 // tek Gemini notu icin sayfa sayisi
const bekle = (ms) => new Promise((r) => setTimeout(r, ms));

// Derin araştırma modülü; Worker üzerinden Gemini ve arama motorlarını kullanan araştırma işlevlerini döndürür
function baslat({ NABIZ, AR, getirVekil, sayfaOku, yazUrl, anahtar }) {
  /** Gemini cagrisi: model yedekleri + 429/503'te bekleyip tekrar. json=true ise JSON ayristirilir. */
  async function gemini(istem, { json = false, azamiToken = 8192 } = {}) {
    let son;
    // En çok 3 tur; her turda tüm modeller sırayla denenir
    for (let tur = 0; tur < 3; tur++) {
      for (const model of MODELLER) {
        try {
          // İstek Worker'ın dahili Gemini uç noktasına anahtarla gönderilir
          const r = await fetch(yazUrl + "/api/gemini-dahili?model=" + model, {
            method: "POST", signal: AbortSignal.timeout(95000),
            headers: { "Content-Type": "application/json", "X-Nabiz-Anahtar": anahtar },
            body: JSON.stringify({
              generationConfig: { maxOutputTokens: azamiToken, ...(json ? { responseMimeType: "application/json" } : {}) },
              contents: [{ parts: [{ text: istem }] }]
            })
          });
          const j = await r.json().catch(() => ({}));
          // Yanıt hatalıysa mesajla hata fırlatılır
          if (!r.ok) throw new Error((j.error && j.error.message) || "HTTP " + r.status);
          // Cevap metni aday yanıtın parçalarından birleştirilir
          const metin = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map((p) => p.text || "").join("").trim();
          if (!metin) throw new Error("bos yanit");
          return json ? JSON.parse(metin) : metin;
        } catch (e) {
          son = e;
          // Kota, aşırı yük, zaman aşımı gibi geçici hatalar sonraki modele geçirir; diğer hatalar hemen fırlatılır
          if (!/429|503|quota|rate|overloaded|exhausted|demand|unavailable|timeout|aborted|fetch failed|bos yanit|JSON/i.test(e.message)) throw e;
        }
      }
      // Tüm modeller başarısızsa 15 saniye bekleyip yeniden denenir
      await bekle(15000);
    }
    throw son;
  }

  /** Bolume ozel not secimi: baslik/kapsam kelimeleriyle en cok ortusen satirlar, orijinal sirada, sinira kadar. */
  function ilgiliNotlar(notMetni, ipucu, sinir) {
    // Metin zaten sınırın altındaysa olduğu gibi döner
    if (notMetni.length <= sinir) return notMetni;
    // İpucundan 3 harften uzun anahtar kelimeler çıkarılır
    const kelimeler = new Set(NABIZ.aramaNormal(ipucu).split(/\s+/).filter((w) => w.length > 3));
    const satirlar = notMetni.split("\n").filter((l) => l.trim());
    // Her satıra kaç anahtar kelime içerdiğine göre puan verilir
    const puanli = satirlar.map((l, i) => {
      const n = NABIZ.aramaNormal(l);
      let p = 0; kelimeler.forEach((w) => { if (n.includes(w)) p++; });
      return { l, i, p };
    });
    // En yüksek puanlı satırlar sınır dolana kadar seçilir
    const secilen = []; let boy = 0;
    for (const x of puanli.slice().sort((a, b) => b.p - a.p || a.i - b.i)) {
      if (boy + x.l.length > sinir) continue;
      secilen.push(x); boy += x.l.length + 1;
    }
    // Seçilenler orijinal sıraya dizilip birleştirilir
    return secilen.sort((a, b) => a.i - b.i).map((x) => x.l).join("\n");
  }

  // İşleri en çok n tanesi aynı anda çalışacak şekilde yürütür; hata veren iş null olur
  async function havuz(isler, n) {
    const sonuc = new Array(isler.length);
    let i = 0;
    // n adet işçi, ortak sayaçtan sırayla iş alır
    await Promise.all(Array.from({ length: n }, async () => {
      while (i < isler.length) {
        const k = i++;
        try { sonuc[k] = await isler[k](); } catch (e) { sonuc[k] = null; }
      }
    }));
    return sonuc;
  }

  /** Arama motorlari: DuckDuckGo HTML + Bing RSS, hep Worker (Cloudflare IP) uzerinden. */
  async function ara(sorgu, dil) {
    const bulunan = [];
    try {
      // DuckDuckGo HTML sonuç sayfası alınır
      const h = (await getirVekil("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(sorgu), 20000)).govde;
      // Sonuç bağlantıları ve başlıkları ayrıştırılır
      for (const m of h.matchAll(/result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
        // DuckDuckGo yönlendirme bağlantısından gerçek adres çıkarılır
        const u = /uddg=([^&"]+)/.exec(m[1]);
        const link = u ? decodeURIComponent(u[1]) : m[1];
        if (/^https?:/.test(link)) bulunan.push({ link, baslik: NABIZ.temizle(m[2]) });
      }
    } catch (e) { /* DuckDuckGo yoksa Bing */ }
    try {
      // Bing RSS sonuçları alınır ve listeye eklenir
      const x = (await getirVekil(AR.A_URL.bingWeb(sorgu, dil === "en" ? "en" : "tr"), 20000)).govde;
      AR.bingWebAyristir(x, NABIZ.temizle).forEach((w) => bulunan.push({ link: w.link, baslik: w.baslik }));
    } catch (e) { /* Bing yoksa eldekiyle */ }
    return bulunan;
  }

  // Aranmayacak siteler: sosyal medya, video, alışveriş, giriş sayfaları ve dosya bağlantıları
  const ELE = /youtube\.com|youtu\.be|facebook\.|twitter\.|x\.com|linkedin\.|instagram\.|tiktok\.|pinterest\.|\.pdf(\?|$)|\.(jpg|jpeg|png|gif|zip|mp4)(\?|$)|amazon\.|trendyol\.|hepsiburada\.|login|signin/i;

  /** Sorgu listesini arar; ayni sayfayi birden cok sorgu getiriyorsa puani artar; ayni siteden en cok 2 sayfa. */
  async function topla(sorgular, sinir, gorulen) {
    // Sorgular en çok 6 paralel aranır
    const sonuclar = await havuz(sorgular.map((s) => () => ara(s.q, s.dil)), 6);
    // Aynı sayfayı getiren her sorgu ve sıra, puanı artırır
    const puan = new Map();
    sonuclar.filter(Boolean).forEach((liste) => liste.forEach((r, sira) => {
      if (ELE.test(r.link)) return;
      const k = r.link.replace(/#.*$/, "").replace(/\/$/, "");
      const o = puan.get(k) || { link: r.link, baslik: r.baslik, puan: 0 };
      o.puan += 10 - Math.min(sira, 9);
      puan.set(k, o);
    }));
    const siteSayac = new Map();
    const secilen = [];
    // En yüksek puanlılardan başlayarak seçilir; görülmüşler atlanır ve aynı siteden en çok 3 sayfa alınır
    for (const o of [...puan.values()].sort((a, b) => b.puan - a.puan)) {
      if (gorulen.has(o.link)) continue;
      let host = ""; try { host = new URL(o.link).hostname.replace(/^www\./, ""); } catch (e) { continue; }
      if ((siteSayac.get(host) || 0) >= 3) continue;
      siteSayac.set(host, (siteSayac.get(host) || 0) + 1);
      gorulen.add(o.link); secilen.push(o);
      if (secilen.length >= sinir) break;
    }
    return secilen;
  }

  // Aday sayfaları okur; çok kısa veya konu dışı sayfaları atar, kaynak numarası verir
  async function oku(adaylar, kaynaklar, uygun) {
    // Sayfalar en çok 12 paralel okunur
    const okunan = await havuz(adaylar.map((a) => async () => {
      const metin = await sayfaOku(a.link, 20000);
      if (!metin || metin.length < 700) return null;
      if (uygun && !uygun(metin)) return null;   // konuyla ilgisiz sayfa (ornegin "graf" -> grafik cizim siteleri)
      return { link: a.link, baslik: a.baslik || a.link, metin: metin.slice(0, SAYFA_METIN_SINIRI) };
    }), 12);
    // Geçerli sayfalar kaynak listesine eklenir ve numaralanır
    const sayfalar = okunan.filter(Boolean);
    sayfalar.forEach((s) => { s.n = kaynaklar.length + 1; kaynaklar.push({ n: s.n, baslik: s.baslik, link: s.link }); });
    return sayfalar;
  }

  /** Sayfa gruplarindan kaynak numarali, olgu odakli notlar cikarir. */
  async function notCikar(sayfalar, konu, sorular) {
    const gruplar = [];
    // Sayfalar NOT_PARTISI kadarlık gruplara ayrılır
    for (let i = 0; i < sayfalar.length; i += NOT_PARTISI) gruplar.push(sayfalar.slice(i, i + NOT_PARTISI));
    // Her grup için not çıkarma isteği hazırlanır ve en çok 6 paralel çalıştırılır
    const notlar = await havuz(gruplar.map((g) => () => gemini(
      "Konu: " + konu + "\nCevaplanacak sorular:\n" + sorular.map((s, i) => (i + 1) + ". " + s).join("\n") +
      "\n\nAsagidaki kaynaklardan SADECE metinde yazan bilgileri TÜRKÇE ve ayrintili notlar halinde cikar: tanimlar, nasil calistigi/adimlar, " +
      "sayilar-tarihler-isimler, ornekler, karsilastirmalar, kaynaklarin birbiriyle celistigi noktalar. Her maddenin sonuna kaynak numarasini [n] yaz. " +
      "Metinde olmayan bir sey ekleme, yorum katma.\n\n" +
      g.map((s) => "=== KAYNAK [" + s.n + "] " + s.baslik + " (" + s.link + ")\n" + s.metin).join("\n\n"),
      { azamiToken: 4096 }
    )), 6);
    return notlar.filter(Boolean);
  }

  /**
   * konu: kullanicinin yazdigi; konuEN: Ingilizce karsiligi; ilerleme(not): adim notu
   * Donus: {ozet, bolumler[{baslik, metin}], sozluk[], celiskiler[], sonrakiAdimlar[], kaynaklar[], istatistik} | null
   */
  // Ana akış: plan, arama, okuma, not, eksik bulma, bölüm bölüm rapor; yetersiz kaynakta null döner
  async function derinArastir(konu, konuEN, ilerleme) {
    const t0 = Date.now();
    // 1) Plan
    let plan;
    // Gemini'den alt sorular, arama sorguları ve değerli siteler istenir
    try {
      plan = await gemini(
        "Bir arastirma ajanisin. Konu: \"" + konu + "\" (Ingilizcesi: \"" + konuEN + "\").\n" +
        "Konudaki HER onemli kelimeyi/kavrami kapsayacak sekilde JSON dondur: " +
        "{\"siteler\":[10-16 bu konuda en degerli alan adi: akademik, dokumantasyon, resmi kurum, forum, soru-cevap, haber, blog, GitHub; yalnizca alan adi, ornek arxiv.org],\"sorular\":[8-12 ayrintili Turkce alt soru: tanim, tarihce, nasil calisir, turleri/yontemleri, kullanim alanlari, avantaj-dezavantaj, " +
        "guncel gelismeler, kritik/tartismali noktalar, populer araclar/urunler, baslangic icin kaynaklar],\"aramalar\":[18-24 {\"q\":\"arama sorgusu\",\"dil\":\"tr\"|\"en\"} " +
        "(yarisi Turkce yarisi Ingilizce, birbirini tekrar etmeyen, her biri farkli bir yonu arasin)]}",
        { json: true, azamiToken: 2048 }
      );
    } catch (e) { plan = null; }
    // Plan alınamazsa varsayılan alt sorular kullanılır
    const sorular = (plan && plan.sorular && plan.sorular.length ? plan.sorular : [
      konu + " nedir?", konu + " nasil calisir?", konu + " turleri ve yontemleri", konu + " kullanim alanlari", konu + " avantaj ve dezavantajlari", konu + " guncel gelismeler"
    ]).slice(0, 12);
    // Plan alınamazsa varsayılan arama sorguları kullanılır
    const aramalar = (plan && plan.aramalar && plan.aramalar.length ? plan.aramalar : [
      { q: konu + " nedir", dil: "tr" }, { q: konu + " nasil calisir", dil: "tr" }, { q: konu + " rehber ayrintili", dil: "tr" },
      { q: konuEN + " explained", dil: "en" }, { q: konuEN + " tutorial guide", dil: "en" }, { q: konuEN + " how it works", dil: "en" },
      { q: konuEN + " applications", dil: "en" }, { q: konuEN + " latest research", dil: "en" }
    ]).filter((a) => a && a.q).slice(0, 24);
    // Gemini'nin sectigi siteler icin siteye ozel aramalar (DuckDuckGo ve Bing site: destekler)
    // Önerilen siteler temizlenip alan adı biçimine uyanlar alınır
    const siteler = ((plan && plan.siteler) || [])
      .map((d) => String(d).replace(/^https?:\/\//, "").replace(/\/.*$/, "").trim())
      .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d)).slice(0, 16);
    siteler.forEach((d) => aramalar.push({ q: konuEN + " site:" + d, dil: "en" }));

    // 2) Arama + okuma (1. tur)
    const gorulen = new Set(), kaynaklar = [];
    // Alaka denetimi: sayfa, konunun anahtar kelimelerinin en az %60'ini (Turkce ya da Ingilizce) icermeli.
    const kelimeler = (t) => [...new Set(NABIZ.aramaNormal(t).split(/\s+/).filter((w) => w.length > 2))];
    const trK = kelimeler(konu), enK = kelimeler(konuEN);
    const uygun = (metin) => {
      const m = NABIZ.aramaNormal(metin);
      const oran = (ks) => !ks.length || ks.filter((w) => m.includes(w)).length >= Math.ceil(ks.length * 0.6);
      return oran(trK) || oran(enK);
    };
    // Aramalar yapılır ve en iyi adaylar seçilir
    const adaylar = await topla(aramalar, ILK_TUR_SAYFA, gorulen);
    let sayfalar = await oku(adaylar, kaynaklar, uygun);
    ilerleme(sayfalar.length + " sayfa okundu (" + adaylar.length + " adaydan, " + aramalar.length + " sorgu, " + siteler.length + " hedef site)");
    if (sayfalar.length < 3) return null;   // yeterli kaynak yok; ham rapor yeterli

    // 3) Notlar
    let notlar = await notCikar(sayfalar, konu, sorular);
    if (!notlar.length) return null;

    // 4) Eksik bul, 2. tur
    // Gemini'den cevaplanamayan noktalar için yeni sorgular istenir, 2. turdaki sayfalar okunur ve notlara eklenir
    try {
      const eksik = await gemini(
        "Konu: " + konu + "\nSorular:\n" + sorular.map((s, i) => (i + 1) + ". " + s).join("\n") + "\n\nMevcut notlar:\n" + notlar.join("\n\n").slice(0, 60000) +
        "\n\nBu notlarla CEVAPLANAMAYAN veya zayif kalan noktalar icin 5-6 yeni arama sorgusu ver. JSON: {\"aramalar\":[{\"q\":\"...\",\"dil\":\"tr\"|\"en\"}]}",
        { json: true, azamiToken: 1024 }
      );
      if (eksik && eksik.aramalar && eksik.aramalar.length) {
        const ek = await topla(eksik.aramalar.slice(0, 6), IKINCI_TUR_SAYFA, gorulen);
        const ekSayfa = await oku(ek, kaynaklar, uygun);
        if (ekSayfa.length) { sayfalar = sayfalar.concat(ekSayfa); notlar = notlar.concat(await notCikar(ekSayfa, konu, sorular)); }
        ilerleme(sayfalar.length + " sayfa okundu (2. turda " + ekSayfa.length + " ek sayfa)");
      }
    } catch (e) { /* 2. tur olmazsa eldeki notlarla devam */ }

    // 5) Anahat + ozet
    // Notlar ve kaynak listesi birleştirilir
    const notMetni = notlar.join("\n\n").slice(0, 100000);
    const kaynakListesi = kaynaklar.map((k) => "[" + k.n + "] " + k.baslik).join("\n");
    // Gemini'den rapor anahattı istenir: özet, bölümler, sözlük, çelişkiler ve sonraki adımlar
    const anahat = await gemini(
      "Konu: " + konu + "\nAsagidaki notlara dayanarak (baska bilgi ekleme) JSON dondur: {" +
      "\"ozet\":\"6-9 cumlelik yonetici ozeti, her iddianin sonunda kaynak numarasi [n]\"," +
      "\"bolumler\":[8-10 {\"baslik\":\"...\",\"kapsam\":\"bu bolumde hangi sorular/noktalar anlatilacak\"}] (tanimdan basla, mantikli sirayla, hicbir onemli noktayi atlama)," +
      "\"sozluk\":[10-20 {\"terim\":\"...\",\"tanim\":\"1-2 cumle [n]\"}]," +
      "\"celiskiler\":[kaynaklarin birbiriyle celistigi veya tartismali noktalar, [n] ile]," +
      "\"sonrakiAdimlar\":[ogrenmek/uygulamak isteyen biri icin 5-8 somut oneri]}\n\nNOTLAR:\n" + notMetni,
      { json: true, azamiToken: 6144 }
    );

    // 6) Bolum bolum yaz (ozet hemen gosterilsin, bolumler bittikce eklensin)
    // Kısmi sonuç hazırlanır; arayüz özeti hemen gösterebilir
    const kismi = { ozet: anahat.ozet || "", sozluk: anahat.sozluk || [], bolumler: [], kaynaklar };
    ilerleme("özet hazır, bölümler yazılıyor…", kismi);
    // Her bölüm paralel yazılır ve tamamlandıkça kısmi sonuca eklenir
    const bolumler = await havuz((anahat.bolumler || []).slice(0, 10).map((b) => () => gemini(
      "Konu: " + konu + "\nBolum: " + b.baslik + "\nKapsam: " + b.kapsam +
      "\n\nAsagidaki notlari kullanarak bu bolumu TÜRKÇE, ayrintili ve akici yaz (300-500 kelime, gerekirse madde listesi/alt baslik; " +
      "sayi, isim, tarih, ornekleri koru). Her olgusal cumlenin sonuna kaynak numarasini [n] ekle. Notlarda olmayan bilgiyi UYDURMA; " +
      "bilgi yetersizse bunu acikca belirt.\n\nNOTLAR:\n" + ilgiliNotlar(notMetni, b.baslik + " " + b.kapsam, 45000),
      { azamiToken: 3072 }
    ).catch((e) => { console.warn("[derin] bolum yazilamadi (" + b.baslik + "): " + e.message.slice(0, 140)); throw e; }).then((metin) => { const o = { baslik: b.baslik, metin }; kismi.bolumler.push(o); ilerleme(kismi.bolumler.length + "/" + anahat.bolumler.length + " bölüm yazıldı", kismi); return o; })), 6);

    // Nihai rapor nesnesi ve istatistikler döndürülür
    return {
      ozet: anahat.ozet || "",
      bolumler: bolumler.filter(Boolean),
      sozluk: anahat.sozluk || [],
      celiskiler: anahat.celiskiler || [],
      sonrakiAdimlar: anahat.sonrakiAdimlar || [],
      sorular,
      kaynaklar,
      istatistik: { sorgu: aramalar.length, hedefSite: siteler.length, sayfa: sayfalar.length, bolum: bolumler.filter(Boolean).length, sureSn: Math.round((Date.now() - t0) / 1000) }
    };
  }

  /** Hazir rapor uzerinde soru-cevap: yalnizca rapordaki bilgiye dayanir, atif [n] ile. */
  async function sor(rapor, soru) {
    const d = rapor.derin;
    // Raporun metinleri tek bağlam metninde toplanır (derin rapor ya da eski biçim)
    const baglam = d
      ? ["OZET: " + d.ozet, ...d.bolumler.map((b) => "## " + b.baslik + "\n" + b.metin),
        "SOZLUK: " + (d.sozluk || []).map((s) => s.terim + ": " + s.tanim).join("; "),
        "KAYNAKLAR:\n" + d.kaynaklar.map((k) => "[" + k.n + "] " + k.baslik).join("\n")].join("\n\n")
      : [(rapor.tanim || []).join(" "), ...(rapor.ayrintili || []).map((b) => b.baslik + ": " + (b.cumleler || []).join(" "))].join("\n");
    // Soru ve rapor Gemini'ye gönderilir, cevap döndürülür
    return gemini(
      "Asagida \"" + rapor.konu + "\" konulu bir arastirma raporu var. Kullanicinin sorusunu YALNIZCA bu rapora dayanarak, TÜRKÇE ve ayrintili cevapla; " +
      "olgularin sonuna kaynak numarasini [n] koy. Raporda yoksa bunu acikca soyle ve ne arastirilabilecegini oner. Uydurma.\n\nSORU: " + soru +
      "\n\nRAPOR:\n" + baglam.slice(0, 90000),
      { azamiToken: 2048 }
    );
  }

  // Dışarıya raporu üreten ve soru yanıtlayan fonksiyonlar verilir
  return { derinArastir, sor };
}

module.exports = { baslat };
