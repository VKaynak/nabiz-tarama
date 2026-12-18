/**
 * NABIZ - yerel gelistirme sunucusu (ince vekil)
 * Sifir bagimlilik. Calistirma:  node sunucu.js  [port]
 *
 * Cloudflare Worker (worker.js) ile ayni API'yi sunar, boylece
 * public/index.html hem yerelde hem yayinda degismeden calisir:
 *   GET  /api/akis?u=<rss adresi>     -> RSS govdesini oldugu gibi verir
 *   GET  /api/sayfa?u=<makale adresi> -> makale HTML'ini oldugu gibi verir
 *   POST /api/ceviri                  -> {metinler:[],hedef:"tr"}
 *   GET  /api/saglik
 *
 * Ayristirma, filtreleme, kunye ve ozet tarayicida yapilir
 * (public/nabiz-mantik.js). Sunucunun isi sadece CORS'u asmak.
 */
// Katı mod
"use strict";

// Node yerleşik modülleri: HTTP sunucusu, dosya, yol ve şifreleme
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Dinlenecek port (komut satırı, ortam değişkeni, yoksa 8777); statik dosya klasörü; isteğe bağlı bulut çeviri anahtarı
const PORT = Number(process.argv[2] || process.env.PORT || 8777);
const KOK = path.join(__dirname, "public");
const CEVIRI_ANAHTARI = process.env.CEVIRI_ANAHTARI || "";
// Yayinda (Hugging Face Space) tanimlanir: Worker bu anahtari baslikta gonderir.
// Yayında tanımlanan erişim anahtarı; doluysa gelen isteklerde başlıkla aranır
const ERISIM_ANAHTARI = process.env.ALTYAZI_ANAHTARI || "";
// Arka plan ve araştırma modülleri açılınca buraya bağlanır
let arkaplanDurum = null;
let arastirmaIs = null;

// Dışarı yapılan isteklerde kullanılan tarayıcı kimliği
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0 Safari/537.36";

// Önbellek süreleri (akış 3 dk, sayfa 1 saat, çeviri 24 saat), istek zaman aşımı ve en büyük gövde boyutu
const AKIS_TTL = 180_000;
const SAYFA_TTL = 3_600_000;
const CEVIRI_TTL = 86_400_000;
const ZAMAN_ASIMI = 15_000;
const AZAMI_GOVDE = 3 * 1024 * 1024;

// Vekil ve çeviri önbellekleri (bellekte)
/** @type {Map<string,{t:number,govde:string,tur:string}>} */
const vekilOnbellek = new Map();
/** @type {Map<string,{t:number,metin:string}>} */
const ceviriOnbellek = new Map();

// Her 5 dakikada süresi dolan önbellek kayıtlarını siler
setInterval(() => {
  const s = Date.now();
  for (const [k, v] of vekilOnbellek) if (s - v.t > SAYFA_TTL) vekilOnbellek.delete(k);
  for (const [k, v] of ceviriOnbellek) if (s - v.t > CEVIRI_TTL) ceviriOnbellek.delete(k);
}, 300_000).unref();

/* ============================ YARDIMCI ============================ */
// JSON cevabı yazar: durum kodu, CORS izni ve önbellek kapalı başlıkları ile
function json(res, kod, govde) {
  res.writeHead(kod, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(govde));
}

/** Ic aga ve yerel adreslere istek atilmasini engeller. */
// Hedef adresi denetler: yalnızca http ve https, yerel veya iç ağ adreslerine istek atılmasına izin vermez
function hedefGecerli(u) {
  let url;
  try { url = new URL(u); } catch { return false; }
  if (!/^https?:$/.test(url.protocol)) return false;
  const h = url.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".internal")) return false;
  if (h.includes(":")) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 192 && b === 168) ||
        (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)) return false;
  }
  return true;
}

// Verilen adresi zaman aşımıyla indirir; gövde, içerik türü ve son adresi döndürür; başarısız veya çok büyükse hata fırlatır
async function uzaktanGetir(url, sn = ZAMAN_ASIMI) {
  const c = new AbortController();
  const zaman = setTimeout(() => c.abort(), sn);
  try {
    const r = await fetch(url, {
      signal: c.signal,
      headers: { "User-Agent": UA, "Accept-Language": "tr,en;q=0.8" }
    });
    if (!r.ok) throw new Error("kaynak HTTP " + r.status);
    const govde = await r.text();
    if (govde.length > AZAMI_GOVDE) throw new Error("kaynak gövdesi çok büyük");
    return { govde, tur: r.headers.get("Content-Type") || "text/plain; charset=utf-8", son: r.url };
  } finally {
    clearTimeout(zaman);
  }
}

// Adresi indirip istemciye iletir; önbellekten sunar, hata olursa varsa eski önbelleği verir
async function vekil(res, hedef, ttl) {
  // Süresi dolmamış önbellek kaydı varsa onu döndürür
  const hit = vekilOnbellek.get(hedef);
  if (hit && Date.now() - hit.t < ttl) {
    res.writeHead(200, { "Content-Type": hit.tur, "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "X-Son-Adres", "X-Son-Adres": encodeURI(hit.son || hedef) });
    return res.end(hit.govde);
  }
  // Uzaktan indirir ve önbelleğe yazar; önbellek en çok 300 kayıtla sınırlıdır
  try {
    const { govde, tur, son } = await uzaktanGetir(hedef);
    vekilOnbellek.set(hedef, { t: Date.now(), govde, tur, son });
    if (vekilOnbellek.size > 300) vekilOnbellek.delete(vekilOnbellek.keys().next().value);
    res.writeHead(200, { "Content-Type": tur, "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "X-Son-Adres", "X-Son-Adres": encodeURI(son || hedef) });
    res.end(govde);
  } catch (err) {
    if (hit) { // bayat veri, hic yoktan iyidir
      res.writeHead(200, { "Content-Type": hit.tur, "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "X-Son-Adres", "X-Son-Adres": encodeURI(hit.son || hedef) });
      return res.end(hit.govde);
    }
    console.error(`[vekil] ${err.message} · ${hedef.slice(0, 70)}`);
    json(res, 502, { error: "kaynağa ulaşılamadı: " + err.message });
  }
}

/* ============================ CEVIRI ============================
   Zincir: resmi bulut API (anahtar varsa) -> Google'in anahtarsiz ucu
   -> MyMemory. Basarisiz ceviri ASLA onbellege yazilmaz, yoksa gecici
   bir hata 24 saat boyunca metni cevrilmemis gosterir.                */

// Google Cloud Translation API ile toplu çeviri yapar; anahtar gerekir
async function bulutCeviri(metinler, hedef) {
  const r = await fetch("https://translation.googleapis.com/language/translate/v2?key=" + CEVIRI_ANAHTARI, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ q: metinler, target: hedef, format: "text" })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error && j.error.message) || "çeviri servisi " + r.status + " döndü");
  const c = (j.data && j.data.translations || []).map((t) => t.translatedText);
  if (c.length !== metinler.length) throw new Error("bulut çeviri hizalanmadı");
  return c;
}

/** Anahtarsiz uc. Veri merkezi IP'lerinde ve yogun kullanimda 429 verir. */
// Anahtarsız Google çeviri ucuyla çeviri yapar; metinler satır satır birleştirilip çıktı tekrar bölünür
async function gtxCeviri(metinler, kaynak, hedef) {
  const url = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=" +
    encodeURIComponent(kaynak || "auto") + "&tl=" + encodeURIComponent(hedef) +
    "&dt=t&q=" + encodeURIComponent(metinler.join("\n"));
  const r = await fetch(url, { headers: { "User-Agent": UA } });
  const govde = await r.text();
  // Yanıt beklenen biçimde değilse hata verilir; 429 ise IP sınırlandığı belirtilir
  if (!r.ok || !govde.trim().startsWith("[")) {
    if (r.status === 429 || /automated queries/i.test(govde)) {
      throw new Error("Google'ın anahtarsız çeviri ucu bu IP'yi geçici olarak sınırladı (429). " +
        "Kalıcı çözüm: CEVIRI_ANAHTARI tanımlayın (KURULUM.md).");
    }
    throw new Error("anahtarsız uç beklenmeyen yanıt verdi (HTTP " + r.status + ")");
  }
  // Yanıt çözülüp satırlara ayrılır, sayı kontrol edilir
  const j = JSON.parse(govde);
  const parca = j[0].map((p) => p[0]).join("").split("\n").map((s) => s.trim());
  if (parca.length !== metinler.length) throw new Error("anahtarsız uç hizalanmadı");
  return parca;
}

/** MyMemory tek metin cevirir ve kaynak dili ZORUNLU ister ("auto" reddedilir). */
// MyMemory ile tek metni çevirir; kaynak dili zorunludur
async function myMemoryCeviri(metin, kaynak, hedef) {
  if (!kaynak || kaynak === "auto") throw new Error("MyMemory için kaynak dil gerekli");
  const eposta = process.env.MYMEMORY_EPOSTA || "";
  const url = "https://api.mymemory.translated.net/get?langpair=" +
    encodeURIComponent(kaynak + "|" + hedef) +
    "&q=" + encodeURIComponent(metin.slice(0, 480)) +
    (eposta ? "&de=" + encodeURIComponent(eposta) : "");
  const r = await fetch(url, { headers: { "User-Agent": UA } });
  const j = await r.json().catch(() => null);
  // Durum 200 değilse hata fırlatılır
  if (!j || Number(j.responseStatus) !== 200) {
    throw new Error("MyMemory " + (j ? j.responseStatus : "yanıt yok"));
  }
  const c = (j.responseData && j.responseData.translatedText) || "";
  // Uyarı veya hata metni çeviri olarak kabul edilmez
  if (!c || /INVALID SOURCE LANGUAGE|QUERY LENGTH LIMIT|MYMEMORY WARNING/i.test(c)) {
    throw new Error("MyMemory çeviriyi reddetti");
  }
  return c;
}

/** Bir grubu zincirden gecirir; hepsi basarisizsa son hatayi firlatir. */
// Bir metin grubunu çeviri zincirinden geçirir: bulut, anahtarsız uç, MyMemory; hepsi başarısızsa hata fırlatır
async function grupCevir(girdi, kaynak, hedef) {
  const hatalar = [];
  if (CEVIRI_ANAHTARI) {
    try { return await bulutCeviri(girdi, hedef); }
    catch (e) { hatalar.push("bulut: " + e.message); }
  }
  try { return await gtxCeviri(girdi, kaynak, hedef); }
  catch (e) { hatalar.push(e.message); }
  try {
    return await Promise.all(girdi.map((m) => myMemoryCeviri(m, kaynak, hedef)));
  } catch (e) { hatalar.push("MyMemory: " + e.message); }
  throw new Error(hatalar.join(" | "));
}

// Metinleri önbelleğe bakarak çevirir; önbellekte olmayanlar gruplanıp zincire gönderilir, başarısız metin olduğu gibi kalır
async function cevir(metinler, kaynak, hedef) {
  const sonuc = new Array(metinler.length);
  const bekleyen = [];
  metinler.forEach((m, i) => {
    // Önbellek anahtarı: hedef dil ve metnin özeti
    const k = hedef + "|" + crypto.createHash("md5").update(m).digest("hex");
    const hit = ceviriOnbellek.get(k);
    if (hit) sonuc[i] = hit.metin; else bekleyen.push({ i, m, k });
  });
  if (!bekleyen.length) return sonuc;

  // URL sinirini asmamak icin ~1200 karakterlik gruplar
  const gruplar = [];
  let g = [], uzunluk = 0;
  for (const b of bekleyen) {
    if (uzunluk + b.m.length > 1200 && g.length) { gruplar.push(g); g = []; uzunluk = 0; }
    g.push(b); uzunluk += b.m.length + 1;
  }
  if (g.length) gruplar.push(g);

  let sonHata = null;
  // Her grup çevrilir; yalnızca başarılı çeviriler önbelleğe yazılır
  for (const grup of gruplar) {
    try {
      const ceviriler = await grupCevir(grup.map((b) => b.m), kaynak, hedef);
      grup.forEach((b, j) => {
        const c = ceviriler[j] || b.m;
        sonuc[b.i] = c;
        if (c !== b.m) ceviriOnbellek.set(b.k, { t: Date.now(), metin: c }); // sadece basariyi onbellekle
      });
    } catch (err) {
      sonHata = err;
      console.error("[ceviri] " + err.message);
      grup.forEach((b) => { sonuc[b.i] = b.m; });   // onbellege YAZMA
    }
  }
  // Hiçbir metin çevrilemediyse hata fırlatılır
  if (sonHata && sonuc.every((s, i) => s === metinler[i])) throw sonHata;
  return sonuc;
}

/* ============================ ALTYAZI (yt-dlp) ============================
   YouTube altyazisi dogrudan cekilemiyor: timedtext ucu oturum belirteci
   istiyor (tum formatlar 0 bayt), InnerTube 0 caption track donuyor,
   Invidious/Piped ornekleri ya olu ya ayni engele takiliyor.
   Calisan tek ucretsiz yol yt-dlp: imza/token isini o cozuyor.
   Kurulu degilse bu uc 501 doner, uygulama aciklama+bolumlerle devam eder.
   NOT: Bu ozellik yereldir; Cloudflare Worker'da ikili calistirilamaz.      */
// yt-dlp çalıştırmak için gerekli modüller
const { execFile } = require("child_process");
const os = require("os");

// Altyazı önbellek süresi ve önbelleği; yt-dlp yolu önceden aranmışsa saklanır
const ALTYAZI_TTL = 24 * 3600_000;
const altyaziOnbellek = new Map();
let ytDlpYolu = null;          // null = henuz aranmadi, false = yok

// yt-dlp programını proje klasöründe, sonra PATH üzerinde arar ve yolunu döndürür; yoksa false
function ytDlpBul() {
  if (ytDlpYolu !== null) return ytDlpYolu;
  const adaylar = process.platform === "win32"
    ? [path.join(__dirname, "yt-dlp.exe"), path.join(__dirname, "araclar", "yt-dlp.exe"), "yt-dlp.exe", "yt-dlp"]
    : [path.join(__dirname, "yt-dlp"), "yt-dlp"];
  for (const a of adaylar) {
    if (a.includes(path.sep)) { if (fs.existsSync(a)) { ytDlpYolu = a; return a; } }
    else {
      // PATH uzerinde ara
      const pathlar = (process.env.PATH || "").split(path.delimiter);
      for (const p of pathlar) {
        const tam = path.join(p, a);
        try { if (fs.existsSync(tam)) { ytDlpYolu = tam; return tam; } } catch (e) {}
      }
    }
  }
  ytDlpYolu = false;
  return false;
}

// Dış programı çalıştırır; çıktı varsa hata olsa bile sonucu verir, yoksa hata mesajıyla reddeder
function calistir(komut, argumanlar, sn = 90000) {
  return new Promise((coz, red) => {
    execFile(komut, argumanlar, { timeout: sn, maxBuffer: 20 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err && !stdout) return red(new Error((stderr || err.message).split("\n").slice(-3).join(" ").slice(0, 200)));
        coz({ stdout, stderr });
      });
  });
}

/** VTT'yi zaman damgali parcalara ve duz metne cevirir.
 *  Otomatik altyazi "kayan" gelir: her parca oncekinin sonunu tekrarlayip
 *  uzerine ekler. Ortusme kirpilmazsa metin 3 katina cikiyor.            */
// VTT altyazıyı zaman damgalı parçalara ve düz metne çevirir; kayan altyazılardaki tekrarlı kısımları kırpar
function vttCoz(vtt) {
  // Altyazı boş satırla ayrılmış bloklara bölünür
  const bloklar = String(vtt).split(/\r?\n\r?\n/);
  const parcalar = [];
  let birikmis = "";

  /** b'nin basi, a'nin sonuyla ne kadar ortusuyor? */
  const ortusme = (a, b) => {
    const en = Math.min(a.length, b.length);
    for (let n = en; n > 0; n--) if (a.endsWith(b.slice(0, n))) return n;
    return 0;
  };

  // Her blokta zaman satırı aranır, metin etiketlerden temizlenir
  for (const blok of bloklar) {
    const m = blok.match(/(\d{2}):(\d{2}):(\d{2})[.,](\d{3})\s*-->/);
    if (!m) continue;
    const sn = (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
    const ham = blok.split(/\r?\n/).slice(1)
      .join(" ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ").trim();
    if (!ham) continue;

    let yeni = ham;
    if (birikmis) {
      if (birikmis.endsWith(ham)) continue;                 // tamamen tekrar
      const k = ortusme(birikmis, ham);
      yeni = ham.slice(k).trim();
      if (!yeni) continue;
    }
    birikmis = (birikmis ? birikmis + " " : "") + yeni;
    parcalar.push({ sn, metin: yeni });
  }
  return { parcalar, metin: birikmis.replace(/\s+/g, " ").trim() };
}

/* ============================ KOPRU ============================
   Telefonda (ev IP'si) calisan kopru.js uzun-yoklama ile is alir; bulut IP'lerinin engellendigi
   sayfalari ve YouTube altyazilarini kendi IP'siyle ceker, sonucu geri yollar.                */
// Telefon veya evdeki PC'de çalışan köprü programının durumu: son temas, bekleyen işler, alınan sonuçlar
const kopru = { son: 0, bekleyen: [], alinan: new Map(), sayac: 0 };
// Köprü son 45 saniyede iş istediyse açık sayılır
const kopruAcik = () => Date.now() - kopru.son < 45000;

// Köprüye iş ekler ve sonucunu bekleyen söz döndürür; zaman aşımında reddedilir
function kopruIs(is, sn) {
  return new Promise((coz, red) => {
    const id = String(++kopru.sayac);
    const zaman = setTimeout(() => { kopru.alinan.delete(id); red(new Error("kopru zaman asimi")); }, sn);
    kopru.alinan.set(id, { coz, red, zaman });
    kopru.bekleyen.push({ id, ...is });
  });
}
// Köprü açıksa sayfayı onun IP'siyle indirtir ve gövdeyi döndürür
const kopruGetir = async (url, sn = 25000) => {
  if (!kopruAcik()) throw new Error("kopru kapali");
  const s = await kopruIs({ tip: "sayfa", url }, sn);
  return s.govde;
};

// Videonun altyazısını alır: önbellek, köprü, sonra yerel yt-dlp sırasıyla denenir
async function altyaziGetir(videoId, dil) {
  const anahtar = videoId + "|" + dil;
  const hit = altyaziOnbellek.get(anahtar);
  if (hit && Date.now() - hit.t < ALTYAZI_TTL) return hit.veri;

  // Köprü açıksa altyazı ondan istenir
  if (kopruAcik()) {
    try {
      const s = await kopruIs({ tip: "altyazi", v: videoId, dil }, 60000);
      if (s.vtt) {
        const veri = { videoId, dil, ...vttCoz(s.vtt) };
        veri.kelime = veri.metin ? veri.metin.split(/\s+/).length : 0;
        altyaziOnbellek.set(anahtar, { t: Date.now(), veri });
        return veri;
      }
    } catch (e) { /* kopru basarisizsa yerel yt-dlp denenir */ }
  }

  // Köprü başarısızsa yerel yt-dlp aranır; yoksa 501 hatası verilir
  const arac = ytDlpBul();
  if (!arac) { const e = new Error("yt-dlp kurulu degil"); e.kod = 501; throw e; }

  // yt-dlp çıktısı için geçici klasör açılır
  const klasor = fs.mkdtempSync(path.join(os.tmpdir(), "nabiz-alt-"));
  try {
    // Bulut IP'lerinde YouTube "bot olmadigini dogrula" diyebiliyor; farkli istemci kimlikleri
    // (yt-dlp extractor-args) bunu sik sik asiyor. Altyazi gelene kadar sirayla denenir.
    const ISTEMCILER = [null, "tv", "mweb"];
    let cikti = { stderr: "" }, dosyalar = [];
    for (const istemci of ISTEMCILER) {
      for (const f of fs.readdirSync(klasor)) fs.rmSync(path.join(klasor, f), { force: true });
      try {
        cikti = await calistir(arac, [
          "--skip-download", "--write-auto-subs", "--write-subs",
          "--sub-langs", dil + ".*," + dil,          // tek dil: coklu istek 429 yiyor
          "--sub-format", "vtt", "--no-playlist",
          ...(istemci ? ["--extractor-args", "youtube:player_client=" + istemci] : []),
          "-o", path.join(klasor, "a"),
          "https://www.youtube.com/watch?v=" + videoId
        ]);
      } catch (err) { cikti = { stderr: err.message }; }
      dosyalar = fs.readdirSync(klasor).filter(f => f.endsWith(".vtt"));
      if (dosyalar.length) break;
      // Altyazi gercekten yoksa (bot engeli yok) diger istemcileri denemenin anlami yok.
      if (!/Sign in to confirm|not a bot|HTTP Error 429|Too Many Requests/i.test(String(cikti.stderr))) break;
    }
    // Hiç altyazı bulunamadıysa 404 hatası verilir
    if (!dosyalar.length) {
      // yt-dlp uyarisi (429, bot dogrulamasi vb.) gercek nedeni gosterir; "yok" demek yaniltici olur.
      const uyari = String(cikti.stderr || "").split(/\r?\n/).filter((l) => /WARNING|ERROR/.test(l)).slice(-2).join(" ").slice(0, 200);
      const e = new Error("bu videoda " + dil + " altyazi yok" + (uyari ? " (" + uyari + ")" : "")); e.kod = 404; throw e;
    }
    // Bulunan VTT dosyası çözülüp kelime sayısı hesaplanır ve önbelleğe yazılır
    const vtt = fs.readFileSync(path.join(klasor, dosyalar[0]), "utf8");
    const veri = { videoId, dil, ...vttCoz(vtt) };
    veri.kelime = veri.metin ? veri.metin.split(/\s+/).length : 0;
    altyaziOnbellek.set(anahtar, { t: Date.now(), veri });
    if (altyaziOnbellek.size > 200) altyaziOnbellek.delete(altyaziOnbellek.keys().next().value);
    return veri;
  // Geçici klasör her durumda silinir
  } finally {
    try { fs.rmSync(klasor, { recursive: true, force: true }); } catch (e) {}
  }
}

/* ============================ STATIK ============================ */
// Statik dosya türleri
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".png": "image/png",
  ".md": "text/markdown; charset=utf-8"
};

// Statik dosyayı public klasöründen okuyup gönderir; klasör dışına çıkmayı engeller
function statikGonder(res, yol) {
  const rel = yol === "/" ? "/index.html" : decodeURIComponent(yol);
  const dosya = path.join(KOK, path.normalize(rel).replace(/^([/\\])+/, ""));
  if (!dosya.startsWith(KOK)) return res.writeHead(403).end("403");
  fs.readFile(dosya, (err, buf) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Bulunamadi: " + rel);
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(dosya).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache"
    });
    res.end(buf);
  });
}

// İstek gövdesini okur; sınır aşılırsa isteği keser ve hata verir
function govdeOku(req, limit = 200_000) {
  return new Promise((coz, red) => {
    let veri = "";
    req.on("data", (p) => {
      veri += p;
      if (veri.length > limit) { req.destroy(); red(new Error("gövde çok büyük")); }
    });
    req.on("end", () => coz(veri));
    req.on("error", red);
  });
}

/* ============================ SUNUCU ============================ */
// HTTP sunucusu: CORS ön istekleri, anahtar kontrolü, köprü, araştırma, altyazı, akış, çeviri uç noktaları ve statik dosyalar
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const yol = url.pathname;

  // CORS ön isteğine izin cevabı
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    });
    return res.end();
  }

  // Anahtar tanımlıysa sağlık hariç tüm isteklerde sabit zamanlı karşılaştırma ile kontrol edilir
  if (ERISIM_ANAHTARI && yol !== "/api/saglik") {
    const gelen = Buffer.from(String(req.headers["x-nabiz-anahtar"] || ""));
    const beklenen = Buffer.from(ERISIM_ANAHTARI);
    if (gelen.length !== beklenen.length || !crypto.timingSafeEqual(gelen, beklenen)) {
      return json(res, 401, { error: "yetkisiz" });
    }
  }

  // Köprü programının kendi dosyasını indirmesi için uç nokta
  if (yol === "/api/kopru-dosya") {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
    return res.end(fs.readFileSync(path.join(__dirname, "kopru.js")));
  }
  // Köprü iş alma (uzun yoklama): en çok 25 saniye bekleyip bekleyen iş varsa verir
  if (yol === "/api/kopru/is") {
    kopru.son = Date.now();
    const bitis = Date.now() + 25000;
    while (Date.now() < bitis && !req.destroyed) {
      const is = kopru.bekleyen.shift();
      if (is) return json(res, 200, is);
      await new Promise((r) => setTimeout(r, 400));
      kopru.son = Date.now();
    }
    return json(res, 200, {});
  }
  // Köprü sonuç gönderme: bekleyen isteği tamamlar veya reddeder
  if (yol === "/api/kopru/sonuc" && req.method === "POST") {
    try {
      const s = JSON.parse(await govdeOku(req));
      const bekleyen = kopru.alinan.get(String(s.id));
      if (bekleyen) {
        clearTimeout(bekleyen.zaman); kopru.alinan.delete(String(s.id));
        s.ok ? bekleyen.coz(s) : bekleyen.red(new Error(s.hata || "kopru hatasi"));
      }
      return json(res, 200, { ok: true });
    } catch (e) { return json(res, 400, { error: e.message }); }
  }

  // Araştırma raporuna soru sorma
  if (yol === "/api/arastirma-sor" && req.method === "POST") {
    if (!arastirmaIs || !arastirmaIs.sor) return json(res, 503, { error: "arastirma gorevi kapali" });
    try {
      const { id, soru } = JSON.parse(await govdeOku(req));
      const s = String(soru || "").trim().slice(0, 600);
      if (s.length < 3 || !/^[a-z0-9-]{1,60}$/.test(String(id || ""))) return json(res, 400, { error: "gecersiz soru/id" });
      return json(res, 200, { cevap: await arastirmaIs.sor(id, s) });
    } catch (e) { return json(res, 502, { error: e.message.slice(0, 160) }); }
  }
  // Okunan haberlerin kimliklerini arka plana bildirme
  if (yol === "/api/okundu" && req.method === "POST") {
    if (!arastirmaIs || !arastirmaIs.okundu) return json(res, 503, { error: "arkaplan kapali" });
    try {
      const { idler } = JSON.parse(await govdeOku(req));
      if (!Array.isArray(idler)) return json(res, 400, { error: "idler dizi olmali" });
      arastirmaIs.okundu(idler.map(String));
      return json(res, 200, { ok: true });
    } catch (e) { return json(res, 400, { error: e.message }); }
  }
  // Yeni araştırma başlatma (konu en az 3 karakter)
  if (yol === "/api/arastirma-baslat" && req.method === "POST") {
    if (!arastirmaIs) return json(res, 503, { error: "arastirma gorevi kapali" });
    try {
      const { konu } = JSON.parse(await govdeOku(req));
      const k = String(konu || "").trim().slice(0, 120);
      if (k.length < 3) return json(res, 400, { error: "en az 3 karakter" });
      return json(res, 200, { id: arastirmaIs.isBaslat(k) });
    } catch (e) { return json(res, 400, { error: e.message }); }
  }
  // Araştırma durumunu sorgulama
  if (yol === "/api/arastirma-durum") {
    const d = arastirmaIs && arastirmaIs.isDurum(url.searchParams.get("id") || "");
    return d ? json(res, 200, d) : json(res, 404, { error: "is bulunamadi" });
  }

  // Arka plan tarayıcının durum özeti
  if (yol === "/api/arkaplan-durum") {
    return json(res, 200, arkaplanDurum || { kapali: true });
  }

  // Sağlık kontrolü: çeviri ve altyazı yeteneği, önbellek boyutu ve çalışma süresi
  if (yol === "/api/saglik") {
    return json(res, 200, {
      ok: true, ortam: "yerel",
      ceviri: CEVIRI_ANAHTARI ? "bulut" : "yedek",
      altyazi: ytDlpBul() ? "yt-dlp var" : "yt-dlp yok",
      onbellek: vekilOnbellek.size,
      calismaSuresi: Math.round(process.uptime())
    });
  }

  // Altyazı uç noktası: video kimliği ve dili doğrular, altyazıyı döndürür; yt-dlp yoksa kurulum bilgisi verir
  if (yol === "/api/altyazi") {
    const v = (url.searchParams.get("v") || "").trim();
    const dil = (url.searchParams.get("dil") || "tr").trim();
    if (!/^[\w-]{11}$/.test(v)) return json(res, 400, { error: "gecersiz video kimligi" });
    if (!/^[a-z]{2}$/.test(dil)) return json(res, 400, { error: "gecersiz dil" });
    try {
      const veri = await altyaziGetir(v, dil);
      console.log(`[altyazi] ${v} ${dil} -> ${veri.kelime} kelime, ${veri.parcalar.length} parca`);
      return json(res, 200, veri);
    } catch (err) {
      const kod = err.kod || 502;
      if (kod === 501) {
        return json(res, 501, {
          error: "yt-dlp kurulu degil",
          cozum: "yt-dlp.exe dosyasini proje klasorune koyun: " +
                 "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
        });
      }
      console.error(`[altyazi] ${v}: ${err.message}`);
      return json(res, kod, { error: err.message });
    }
  }

  // Akış ve sayfa uç noktaları: dış adresi önbellekli vekil olarak getirir
  if (yol === "/api/akis" || yol === "/api/sayfa") {
    const hedef = (url.searchParams.get("u") || "").trim();
    if (!hedefGecerli(hedef)) return json(res, 400, { error: "geçersiz hedef adres" });
    return vekil(res, hedef, yol === "/api/akis" ? AKIS_TTL : SAYFA_TTL);
  }

  // Çeviri uç noktası: en çok 120 metin alır ve çeviri listesi döndürür
  if (yol === "/api/ceviri" && req.method === "POST") {
    try {
      const { metinler, kaynak, hedef } = JSON.parse(await govdeOku(req));
      if (!Array.isArray(metinler) || !metinler.length) {
        return json(res, 400, { error: "metinler dizisi gerekli" });
      }
      if (metinler.length > 120) return json(res, 400, { error: "tek seferde en fazla 120 metin" });
      const dil = /^[a-z]{2}(-[A-Za-z]{2})?$/.test(hedef || "") ? hedef : "tr";
      const kay = /^[a-z]{2}$/.test(kaynak || "") ? kaynak : "auto";
      const ceviriler = await cevir(metinler.map((m) => String(m).slice(0, 600)), kay, dil);
      return json(res, 200, { kaynak: kay, hedef: dil, ceviriler });
    } catch (err) {
      console.error("[ceviri] " + err.message);
      return json(res, 502, { error: err.message });
    }
  }

  // Hiçbir API yoluna uymayan istek statik dosya olarak sunulur
  statikGonder(res, yol);
});

// Yayinda (anahtar tanimliyken) arka plan taramasi: haberleri tarar, cevirir, Worker'in deposuna yazar.
if (ERISIM_ANAHTARI) {
  const arkaplan = require("./arkaplan.js");
  arkaplanDurum = arkaplan.durum;
  arastirmaIs = arkaplan.baslat({
    NABIZ: require("./public/nabiz-mantik.js"),
    uzaktanGetir, cevir, altyazi: altyaziGetir, kopruGetir,
    yazUrl: (process.env.ARSIV_YAZ_URL || "https://nabiz.nabiz-haber.workers.dev").replace(/\/$/, ""),
    anahtar: ERISIM_ANAHTARI
  });
}

// Sunucu dinlemeye başlar ve konsola adresi yazar
server.listen(PORT, () => {
  console.log("");
  console.log("  NABIZ global canli haber merkezi (yerel)");
  console.log("  ->  http://localhost:" + PORT);
  console.log("  ceviri: " + (CEVIRI_ANAHTARI ? "Google Cloud Translation" : "yedek uc (anahtar yok)"));
  console.log("  Durdurmak icin Ctrl+C");
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    console.log("");
    console.log("  NOT: Sisteminizde NODE_TLS_REJECT_UNAUTHORIZED=0 tanimli. Node'un");
    console.log("  yukarida gosterdigi uyari bundan kaynaklaniyor; tum Node programlarinda");
    console.log("  HTTPS sertifika dogrulamasini kapatir. Bu uygulama o ayar olmadan da");
    console.log("  calisiyor - kaldirmak icin KURULUM.md dosyasina bakin.");
  }
  console.log("");
});

// Port doluysa açıklayıcı hata verip çıkar
server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`Port ${PORT} dolu. Baska bir port deneyin:  node sunucu.js 8123`);
    process.exit(1);
  }
  throw err;
});
