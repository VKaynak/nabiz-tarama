/**
 * NABIZ - Sinema & Dizi paneli
 * Vizyondakiler + vizyon takvimi (Beyazperde) ve yılın en iyi listeleri
 * (haber aramasından bulunan liste makalelerinden sıralı madde çıkarımı).
 */
"use strict";

// Dışarıdan çekilen kaynakların adresleri: Beyazperde vizyondakiler, vizyon takvimi ve Bing haber arama RSS'i (liste makalelerini bulmak için).
const SIN_URL = {
  vizyon: "https://www.beyazperde.com/filmler/vizyondakiler/",
  takvim: "https://www.beyazperde.com/filmler/takvim/",
  // liste: verilen arama sorgusunu adrese çevirir (Türkiye pazarı, Türkçe).
  liste: (sorgu) => "https://www.bing.com/news/search?format=RSS&setmkt=tr-TR&setlang=tr&q=" + encodeURIComponent(sorgu)
};

// Beyazperde HTML sayfasını film kartlarına bölüp her karttan ad, tarih, süre, tür, afiş ve bağlantı çıkarır; adı olmayan kartları atar. "temizle" HTML etiketlerini düz metne çeviren dışarıdan verilen fonksiyondur.
/** Beyazperde film kartlarını ayrıştırır. */
function vizyonAyristir(html, temizle){
  // Sayfa "entity-card" sınıfından bölünür; ilk parça kart öncesi olduğu için atlanır (slice(1)).
  return String(html).split(/class="[^"]*card[^"]*entity-card/).slice(1).map(k=>{
    // Kart metninde verilen kalıba uyan ilk eşleşmeyi döndüren yardımcı; yoksa boş metin.
    const al=re=>{ const m=k.match(re); return m?m[1]:""; };
    // Kartın "süre | tür" bilgisi satırı "|" ile parçalara ayrılır.
    const bilgi=temizle(al(/class="[^"]*meta-body-info[^"]*"[^>]*>([\s\S]*?)<\/div>/));
    const parca=bilgi.split("|").map(s=>s.trim());
    const lnk=al(/class="[^"]*meta-title-link[^"]*"[^>]*href="([^"]+)"/);
    return {
      // Ad: bağlantı metninden; tarih: "date" sınıflı etiketten alınır.
      ad: temizle(al(/class="[^"]*meta-title-link[^"]*"[^>]*>([\s\S]*?)<\/a>/)),
      tarih: temizle(al(/class="[^"]*date[^"]*"[^>]*>([\s\S]*?)<\/span>/)),
      // Süre: "1s 45dk" gibi saat/dakika içeren parça.
      sure: parca.find(p=>/\d+s|\d+dk/.test(p)) || "",
      // Tür: rakam içermeyen, virgüllü ya da büyük harfle başlayan parça; virgüllerin etrafı düzenlenir.
      tur: (parca.find(p=>/,|[A-ZÇĞİÖŞÜ][a-zçğıöşü]+/.test(p) && !/\d/.test(p)) || "").replace(/\s*,\s*/g,", "),
      // Afiş: tembel yüklemede kullanılan data-src, yoksa doğrudan görsel adresi.
      afis: al(/data-src="([^"]+)"/) || al(/src="(https:\/\/[^"]*\.(?:jpg|jpeg|png|webp)[^"]*)"/),
      // Bağlantı: göreli ya da tam adres alan adından arındırılıp Beyazperde adresine bağlanır.
      link: lnk ? "https://www.beyazperde.com"+lnk.replace(/^https?:\/\/[^/]+/,"") : ""
    };
  }).filter(f=>f.ad);
}

// Türkçe ay adı -> ay sırası (0 = Ocak), Date nesnesi için.
const AYLAR_TR={ocak:0,şubat:1,mart:2,nisan:3,mayıs:4,haziran:5,temmuz:6,ağustos:7,eylül:8,ekim:9,kasım:10,aralık:11};
/** "2 Ekim 2026" -> Date */
function trTarih(s){
  const m=String(s).toLocaleLowerCase("tr").match(/(\d{1,2})\s+([a-zçğıöşü]+)\s+(\d{4})/);
  if(!m || AYLAR_TR[m[2]]==null) return null;
  return new Date(+m[3], AYLAR_TR[m[2]], +m[1]);
}

// Çıkarılan metnin gerçek bir liste maddesi (film/dizi adı) olup olmadığını denetler; tarih, sayı, menü, betik kalıntısı gibi gürültüyü eler.
/** Liste maddesi mi, yoksa sayı/tarih/fiyat gürültüsü mü? */
function gecerliMadde(t){
  // Çok kısa ya da çok uzun metin madde olamaz.
  if(!t || t.length<2 || t.length>90) return false;
  // Yeterli harf yoksa ya da harf oranı düşükse (sayı ağırlıklı) elenir.
  const harf=(t.match(/[A-Za-zÇĞİÖŞÜçğıöşü]/g)||[]).length;
  if(harf<3 || harf/t.length<0.3) return false;
  if(/\d{1,2}[.\/]\d{4}|\d{2}:\d{2}/.test(t)) return false;           // tarih/saat
  if(/^\d[\d.,\s]*$/.test(t)) return false;                            // salt sayı
  // Reklam, yorum, abonelik gibi sayfa kalabalığı sözcükleri içerenler elenir.
  if(/abone|yorum|paylaş|reklam|çerez|haber|tıklayın|devamı/i.test(t)) return false;
  // öznitelik/betik sızıntısı: "Slow Horses a').click(); event.preventDefault();">Tam Boyutta Gör"
  if(/[<>{};=]|\bevent\.|\.click\(|preventDefault|function\s*\(|javascript:/i.test(t)) return false;
  // sayfalama/menü kalıntıları ("3. Sayfa", "Sonraki")
  if(/^(sayfa|ana ?sayfa|giriş|menü|önceki|sonraki|next|prev(ious)?|page|home|top|başa dön)$/i.test(t.trim())) return false;
  return true;
}

// Makale HTML'inden numaralı liste çıkarır ("10. Atlanta", "20) Send Help" ya da <h3>1. X</h3>); {no, ad} dizisi döndürür, liste değilse boş dizi.
/** Makaleden sıralı liste çıkarır ("10. Atlanta", "20) Send Help", <h3>1. X</h3>). */
function listeCikar(html, temizle){
  // Numara -> ad eşlemesi; aynı numara ikinci kez eklenmez.
  const madde=new Map();
  // Maddeyi temizleyip (tırnak ve iki nokta kenarları atılır) 1-50 arası numara ve geçerli ad ise kaydeder.
  const ekle=(no,ad)=>{
    ad=temizle(ad).replace(/^["'“”‘’]+|["'“”‘’:]+$/g,"").trim();
    no=+no;
    if(no<1 || no>50 || madde.has(no) || !gecerliMadde(ad)) return;
    madde.set(no, ad);
  };
  const h=String(html);
  // Önce başlık etiketlerindeki (h2-h4) numaralı maddeler taranır.
  for(const m of h.matchAll(/<h[2-4][^>]*>\s*(?:<[^>]+>\s*)*(\d{1,2})\s*[.)\-–:]\s*([\s\S]{2,120}?)<\/h[2-4]>/g)) ekle(m[1],m[2]);
  // Sonra herhangi bir etiket arasındaki "N. Ad" biçimindeki metinler taranır.
  for(const m of h.matchAll(/>\s*(\d{1,2})\s*[.)]\s*([^<>\n]{2,80})</g)) ekle(m[1],m[2]);

  // Gerçek liste sayılması için en az 5 madde ve numaraların en az %70'inin ardışık olması gerekir; aksi halde boş döner.
  // Gerçek bir liste: en az 5 madde ve numaralar büyük ölçüde ardışık olmalı.
  const nolar=[...madde.keys()].sort((a,b)=>a-b);
  if(nolar.length<5) return [];
  const aralik=nolar[nolar.length-1]-nolar[0]+1;
  if(nolar.length/aralik<0.7) return [];
  return nolar.map(n=>({no:n, ad:madde.get(n)}));
}

/** Yılın listeleri için türler. Her tür için birkaç arama sorgusu denenir. */
const TURLER = [
  { id:"genel",     ad:"Genel",        ikon:"⭐", sorgu:y=>["en iyi diziler "+y, y+" yılının en iyi dizileri", "en iyi filmler "+y] },
  { id:"bilimkurgu",ad:"Bilim Kurgu",  ikon:"🚀", sorgu:y=>["en iyi bilim kurgu dizileri "+y, "en iyi bilim kurgu filmleri "+y] },
  { id:"korku",     ad:"Korku",        ikon:"👻", sorgu:y=>["en iyi korku filmleri "+y, "en iyi korku dizileri "+y] },
  { id:"gerilim",   ad:"Gerilim & Suç",ikon:"🔪", sorgu:y=>["en iyi gerilim dizileri "+y, "en iyi suç dizileri "+y] },
  { id:"aksiyon",   ad:"Aksiyon",      ikon:"💥", sorgu:y=>["en iyi aksiyon filmleri "+y] },
  { id:"komedi",    ad:"Komedi",       ikon:"😂", sorgu:y=>["en iyi komedi dizileri "+y, "en iyi komedi filmleri "+y] },
  { id:"dram",      ad:"Dram",         ikon:"🎭", sorgu:y=>["en iyi dram dizileri "+y, "en iyi dram filmleri "+y] },
  { id:"fantastik", ad:"Fantastik",    ikon:"🐉", sorgu:y=>["en iyi fantastik diziler "+y, "en iyi fantastik filmler "+y] },
  { id:"animasyon", ad:"Animasyon",    ikon:"🎨", sorgu:y=>["en iyi animasyon filmleri "+y, "en iyi anime "+y] },
  { id:"belgesel",  ad:"Belgesel",     ikon:"🎥", sorgu:y=>["en iyi belgeseller "+y] },
  { id:"romantik",  ad:"Romantik",     ikon:"❤️", sorgu:y=>["en iyi romantik filmler "+y, "en iyi romantik diziler "+y] },
  { id:"platform",  ad:"Netflix & Platformlar", ikon:"📺", sorgu:y=>["netflix en iyi diziler "+y, "disney plus en iyi diziler "+y, "prime video en iyi diziler "+y] }
];

/** Makale başlığından türü bulur. Arama motoru "korku filmleri" sorgusuna
 *  genel film listeleri de döndürdüğü için tür, sorguya göre değil başlığa
 *  göre atanır. Önce aranan türe bakılır, sonra diğerlerine; hiçbiri
 *  tutmazsa "genel". */
// Her türün başlıkta aranacak anahtar sözcük kalıbı.
const TUR_KALIP = {
  bilimkurgu:/bilim.?kurgu|sci.?fi|science fiction/i,
  korku:/korku|horror|dehşet/i,
  gerilim:/gerilim|suç|polisiye|thriller|crime|dedektif/i,
  aksiyon:/aksiyon|action/i,
  komedi:/komedi|comedy|komik/i,
  dram:/\bdram|drama/i,
  fantastik:/fantastik|fantasy/i,
  animasyon:/animasyon|anime|animated|çizgi film/i,
  belgesel:/belgesel|documentar/i,
  romantik:/romantik|romance|romantic|aşk/i,
  platform:/netflix|disney|prime video|apple tv|\bhbo\b|\bmax\b|exxen|blutv|tabii|\bgain\b/i
};
// Başlıktan türü bulur: önce aranan tür, sonra diğer türler denenir, hiçbiri tutmazsa "genel".
function turBul(baslik, aranan){
  const b=String(baslik||"");
  if(aranan && TUR_KALIP[aranan] && TUR_KALIP[aranan].test(b)) return aranan;
  for(const [id,re] of Object.entries(TUR_KALIP)) if(re.test(b)) return id;
  return "genel";
}
// Başlık bu yılın listesi mi? "Tüm zamanlar", "son 15 yıl" gibi listeleri dışlar; yıl ya da "yılın / bu yıl" ifadesi aranır.
/** Liste bu yıla mı ait? "Tüm zamanlar", "son 15 yıl" gibi listeleri ayırmak için. */
function yilListesiMi(baslik, yil){
  const b=String(baslik||"");
  if(/tüm zamanlar|all.?time|son \d+ yıl|tarihin en|yüzyıl|century|decade|on yılın/i.test(b)) return false;
  // "yılın" kelime olarak geçmeli ("yüzyılın" içindeki "yılın" sayılmaz)
  return b.includes(String(yil)) || /(^|[\s'’"])(bu yıl|yılın|this year)(?=[\s,.:!?]|$)/i.test(b);
}

/** Film/dizi adını karşılaştırma için sadeleştirir: "Westworld (2016-2022)" ~ "westworld". */
function adAnahtari(ad){
  return String(ad||"").toLowerCase().replace(/ı/g,"i").replace(/̇/g,"")
    .normalize("NFD").replace(/[̀-ͯ]/g,"")
    .replace(/\(.*?\)|\[.*?\]/g," ")                 // (2016-2022), [dizi]
    .trim()
    .replace(/^(the|a|an)\s+/,"")
    .replace(/[^a-z0-9]/g,"");
}

/** Listeler arası tekrarları siler: bir yapım ilk (daha öncelikli) listede
 *  kalır, sonraki listelerden çıkarılır. Tek liste içindeki tekrar da atılır.
 *  Az maddesi kalan listeler (< enAz) gizlenir. */
function listeleriTekille(listeler, enAz=3){
  // Anahtar -> ilk görüldüğü liste başlığı.
  const gorulen=new Map();   // anahtar -> ilk görüldüğü liste başlığı
  const cikti=[];
  for(const l of listeler){
    const kalan=[], silinen=[];
    for(const m of l.maddeler){
      const k=adAnahtari(m.ad);
      // Anahtarı boş ya da çok kısa maddeler atlanır.
      if(!k || k.length<2){ continue; }
      // Daha önce görülmüşse silinenler arasına (nerede görüldüğüyle) yazılır.
      if(gorulen.has(k)){ silinen.push({ad:m.ad, nerede:gorulen.get(k)}); continue; }
      gorulen.set(k, l.baslik);
      kalan.push(m);
    }
    // Yeterince maddesi kalan liste, silinenlerle birlikte çıktıya alınır.
    if(kalan.length>=enAz) cikti.push({...l, maddeler:kalan, silinen});
  }
  return cikti;
}

// Dışa açılan işlevler: tarayıcıda window.NABIZ_SINEMA, Node'da module.exports olarak kullanılabilir.
const NABIZ_SINEMA={ SIN_URL, TURLER, vizyonAyristir, trTarih, gecerliMadde, listeCikar,
  turBul, yilListesiMi, adAnahtari, listeleriTekille };
if (typeof window!=="undefined") window.NABIZ_SINEMA=NABIZ_SINEMA;
if (typeof module!=="undefined" && module.exports) module.exports=NABIZ_SINEMA;
