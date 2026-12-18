/**
 * NABIZ - Arastirma modu
 *
 * Bir konu verilir; Wikipedia (tr+en), Bing web + haber, Google News ve
 * YouTube taranir, en iyi sayfalarin tam metni cekilir ve yapilandirilmis
 * bir rapor uretilir: tanim, temel kavramlar, nasil yapilir, araclar,
 * kullanim ornekleri, videolar, kaynaklar.
 *
 * Onemli sinir: bu modul metin URETMEZ, CIKARIR. Cumleler kaynaklardan
 * secilip duzenlenir. Gercek bir "yazi" istenirse arastirmaLLM() devreye
 * girer (kullanicinin anahtar tanimlamasi gerekir).
 */
"use strict";

// Dış kaynakların arama adresleri. WIKI: Vikipedi API adresini dile ve parametrelere göre kurar.
/* ============================ SORGU ADRESLERI ============================ */
const WIKI = (dil, yol) => `https://${dil}.wikipedia.org/w/api.php?${yol}&format=json&origin=*`;

// Her kaynak için sorgu adresi üreten işlevler: Vikipedi arama ve tam metin, Bing web ve haber, Google Haber, YouTube arama.
const A_URL = {
  wikiAra: (dil, konu) =>
    WIKI(dil, "action=query&list=search&srlimit=5&srsearch=" + encodeURIComponent(konu)),
  wikiMetin: (dil, baslik) =>
    WIKI(dil, "action=query&prop=extracts&explaintext=1&redirects=1&titles=" + encodeURIComponent(baslik)),
  // Bolge parametresi sart: yok iken bulut IP'lerinde sonuc listesi bos geliyor.
  bingWeb: (konu, pazar="tr") =>
    "https://www.bing.com/search?format=RSS&count=20&setmkt=" + (pazar==="en" ? "en-US&setlang=en" : "tr-TR&setlang=tr") +
    "&q=" + encodeURIComponent(konu),
  bingHaber: (konu) =>
    "https://www.bing.com/news/search?format=RSS&setmkt=tr-TR&setlang=tr&q=" + encodeURIComponent(konu),
  googleHaber: (konu) =>
    "https://news.google.com/rss/search?q=" + encodeURIComponent(konu) + "&hl=tr&gl=TR&ceid=TR:tr",
  youtube: (konu) =>
    "https://www.youtube.com/results?search_query=" + encodeURIComponent(konu)
};

/* ============================ SOZLUKLER ============================ */
/* Arac/kutuphane sozlugu. Kisaltmalar BUYUK harfe duyarli eslesir; aksi halde
   "PIL" Turkce "pil" kelimesiyle, "GO" da "go" ile eslesiyor.               */
const ARAC_ADLAR = [
  "OpenCV","TensorFlow","PyTorch","Keras","scikit-learn","scikit-image","NumPy","SciPy","Pandas",
  "MATLAB","Simulink","cuDNN","Hugging Face","Transformers","Detectron","ResNet","AlexNet",
  "Stable Diffusion","Pillow","ImageJ","GIMP","Photoshop","FFmpeg","GStreamer","Halcon","LabVIEW",
  "Roboflow","Python","JavaScript","TypeScript","Julia","Docker","Kubernetes","Jupyter","Colab",
  "Kaggle","Raspberry Pi","Arduino","Jetson","Azure","Google Cloud","Node\\.js","React","Django",
  "Flask","FastAPI","PostgreSQL","MongoDB","Redis","Kafka","Spark","Blender","Unity","Unreal",
  "Figma","Linux","Windows","Android","Solidworks","AutoCAD","Ansys","COMSOL"
];
const ARAC_KISALTMA = [
  "CUDA","ONNX","YOLO","VGG","U-Net","GAN","CNN","RNN","LSTM","BERT","PIL","FPGA","GPU","TPU",
  "AWS","API","SDK","ASIC","DSP","LiDAR","SLAM","OCR","XML","JSON","SQL","REST","MRI","CT"
];
// Araç adları için eşleşme kalıbı (büyük/küçük harf fark etmez); önünde ve arkasında harf/rakam olmamalı.
const ARAC_RE_AD  = new RegExp("(?<![\\w])(" + ARAC_ADLAR.join("|") + ")(?![\\w])", "gi");
// Kısaltmalar için kalıp: yalnızca BÜYÜK harfle eşleşir, böylece "PIL" ile Türkçe "pil" karışmaz.
const ARAC_RE_KIS = new RegExp("(?<![\\w])(" + ARAC_KISALTMA.join("|") + ")(?![\\w])", "g");
/** Geriye donuk uyum: ikisini birden tarayan kalip. */
const ARAC_RE = new RegExp(ARAC_RE_AD.source + "|" + ARAC_RE_KIS.source, "g");

// "Nasıl yapılır" anlatan cümleleri yakalayan kalıp (adım, önce, sonra, algoritma, step, then vb.).
/** "Nasil yapilir" cumlelerini yakalayan kalip. */
const NASIL_RE = /(adım|aşama|önce\b|sonra\b|ardından|ilk olarak|son olarak|uygulanır|yapılır|gerçekleştirilir|kullanılarak|elde edilir|hesaplanır|dönüştürülür|eğitilir|işlenir|yöntemi|tekniği|algoritması|süreci|\bstep\b|first,|then,|finally,|is performed|is applied|is computed|is trained|by using|in order to)/i;

// Kullanım ve örnek anlatan cümleleri yakalayan kalıp.
/** Kullanim/ornek cumleleri. */
const ORNEK_RE = /(örneğin|örnek olarak|mesela|kullanılır|kullanılmaktadır|uygulama alan|alanlarında|sayesinde|amacıyla|for example|such as|used in|used for|applications include|is used to|commonly used)/i;

// Tanım cümlelerini yakalayan kalıp ("...dır", "olarak tanımlanır", "is a" vb.).
/** Tanim cumleleri. */
const TANIM_RE = /(\bdir\b|\bdır\b|olarak tanımlan|anlamına gel|demektir|ifade eder|bir tür|bir yöntem|bir teknik|bir alan|is a |is the |refers to|is defined as|is known as)/i;

// Anahtar kavram çıkarılırken yok sayılacak sözcükler: bağlaçlar, matematik biçim artıkları ve anlam taşımayan dolgu kelimeler.
const DURAK_KELIME = new Set(("ve ile için bir bu şu da de den dan daha çok en gibi ama ancak ise her tüm "+
  "olarak olan oldu olur ya ki mi mu mı diye kadar sonra önce göre üzere hem veya ya da yani ayrıca "+
  "the a an and or of to in on for with at by from as is are was were be been being has have had will "+
  "would can could its it this that these those not but you all about into out up down than then there "+
  "which who what when where how why more most other some such only own same so too very just "+
  // Wikipedia matematik/biçim artıkları
  "displaystyle bmatrix pmatrix vmatrix begin end cdot frac sqrt mathbf mathrm partial infty alpha beta gamma theta "+
  // anlam tasimayan dolgu kelimeler
  "örneğin genellikle birçok belirli ayrıca özellikle şekilde şekilde durumda zaman bazı kendi arasında "+
  "üzerinde içinde birlikte nedeniyle sayesinde yaklaşık günümüzde bunun ancak eğer hangi nasıl neden "+
  "however therefore although because while during between within example examples various different").split(/\s+/));

/* ============================ YARDIMCI ============================ */
// Boşlukları teke indirip kırpan yardımcı.
const _temiz = s => String(s||"").replace(/\s+/g," ").trim();

// Metni cümlelere böler; başlık işaretlerini ("== Başlık ==") önce siler, 50-420 karakter dışındaki cümleleri atar.
/** Metni cumlelere ayirir. Wikipedia bolum isaretcileri ("== Donanim ==")
 *  cumle icine sizabildigi icin once temizlenir. */
function cumleler(metin){
  return String(metin||"")
    .replace(/={2,}[^=\n]{1,60}={2,}/g," ")
    .replace(/\s+/g," ")
    .split(/(?<=[.!?])\s+(?=[A-ZÇĞİÖŞÜ0-9"“(])/)
    .map(c=>c.trim())
    .filter(c=>c.length>=50 && c.length<=420 && !/^=|=$/.test(c));
}

// Küçük harfe çevirir ve Türkçe "İ" harfinden doğan birleşik noktayı siler.
/** Kucuk harfe cevirirken Turkce "İ" birlesik noktasini atar.
 *  Aksi halde "İşleme" -> "i̇şleme" -> token bozulup "şleme" oluyor. */
const _kucuk = s => String(s||"").toLowerCase().replace(/̇/g,"");

// Uzun cümleyi azami uzunlukta, kelime ortasında kesmeden kısaltır ve sonuna "…" ekler.
/** Cumleyi rapora koymadan once temizler; alintiyi bozmadan kirpar. */
function kirp(c, azami=300){
  if(c.length<=azami) return c;
  return c.slice(0,azami).replace(/\s+\S*$/,"")+"…";
}

// Aynı ya da çok benzeyen cümleleri eler: ilk 70 harf-rakam karakteri anahtar olarak kullanılır; azami sayıya ulaşınca durur.
/** Tekrar eden/cok benzeyen cumleleri eler. */
function cumleTekille(liste, azami){
  const cikti=[], gorulen=new Set();
  for(const c of liste){
    const anahtar=c.toLowerCase().replace(/[^a-zçğıöşü0-9]/gi,"").slice(0,70);
    if(gorulen.has(anahtar)) continue;
    gorulen.add(anahtar);
    cikti.push(c);
    if(azami && cikti.length>=azami) break;
  }
  return cikti;
}

/* ============================ AYRISTIRICILAR ============================ */
/** Aksansiz, kucuk harfli karsilastirma metni. */
const _sade = s => _kucuk(s)
  .replace(/ı/g,"i").normalize("NFD").replace(/[̀-ͯ]/g,"")
  .replace(/[^a-z0-9\s]/g," ").replace(/\s+/g," ").trim();

// Vikipedi başlığı konuyla ilgili mi? Konunun 4+ harfli kelimelerinin ilk 4 harfinden biri başlıkta geçmelidir.
/** Wikipedia tam metin aramasi, madde yoksa tamamen alakasiz sonuc dondurur
 *  ("katı hal batarya" -> "MIM-14 Nike Hercules"). Basligin konuyla gercekten
 *  ilgili olmasini sart kosariz. */
function wikiAlakali(baslik, konu){
  const b=_sade(baslik);
  const kokler=_sade(konu).split(/\s+/).filter(w=>w.length>=4).map(w=>w.slice(0,4));
  if(!kokler.length) return true;
  return kokler.some(k=>b.includes(k));
}

// Vikipedi arama yanıtını (JSON) {baslik, parcacik, kelime} listesine çevirir; bozuksa boş liste döner.
function wikiAramaAyristir(govde){
  try{
    const j=JSON.parse(govde);
    return (j.query&&j.query.search||[]).map(s=>({
      baslik:s.title,
      parcacik:_temiz(String(s.snippet||"").replace(/<[^>]+>/g,"")),
      kelime:s.wordcount||0
    }));
  }catch(e){ return []; }
}
// Vikipedi metnindeki LaTeX/matematik kalıntılarını siler; yoksa "displaystyle" gibi kelimeler kavram listesine girer.
/** Wikipedia metnindeki LaTeX/matematik blogunu temizler.
 *  Bunlar temizlenmezse "displaystyle", "bmatrix" gibi tokenlar
 *  kavram listesinin tepesine cikiyor. */
function wikiTemizle(metin){
  return String(metin||"")
    .replace(/\{\s*\\displaystyle[\s\S]{0,4000}?\}/g," ")
    .replace(/\\[a-zA-Z]+/g," ")
    .replace(/[{}]/g," ")
    .replace(/[ \t]{2,}/g," ");
}

// Vikipedi sayfa metni yanıtından ilk sayfanın başlığını ve temizlenmiş metnini döndürür; yoksa null.
function wikiMetinAyristir(govde){
  try{
    const j=JSON.parse(govde);
    const sayfalar=(j.query&&j.query.pages)||{};
    const ilk=Object.values(sayfalar)[0];
    if(!ilk||!ilk.extract) return null;
    return { baslik:ilk.title, metin:wikiTemizle(ilk.extract) };
  }catch(e){ return null; }
}

// Bing web arama RSS'inden her <item> için başlık, özet ve bağlantıyı çıkarır; http bing adreslerini https'e çevirir.
/** Bing web arama RSS'i: baslik + parcacik + dogrudan link. */
function bingWebAyristir(xml, temizle){
  const bloklar=[...String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m=>m[1]);
  // Her blok içinden verilen etiketin içeriğini temizleyerek alır.
  return bloklar.map(b=>{
    const al=(t)=>{ const m=b.match(new RegExp("<"+t+">([\\s\\S]*?)<\\/"+t+">")); return m?temizle(m[1]):""; };
    let link=al("link");
    link=link.replace(/^http:\/\/(www\.)?bing\.com/i,"https://www.bing.com");
    return { baslik:al("title"), ozet:al("description"), link };
  }).filter(x=>x.baslik && /^https?:/.test(x.link));
}

// YouTube arama sayfasından video kartlarını çıkarır: sayfaya gömülü ytInitialData JSON'u okunur.
/** YouTube arama sayfasindan video kartlarini cikarir. */
function youtubeAyristir(html){
  const m=String(html).match(/ytInitialData\s*=\s*(\{[\s\S]*?\})\s*;\s*<\/script>/);
  if(!m) return [];
  let kok;
  try{ kok=JSON.parse(m[1]); }catch(e){ return []; }

  const videolar=[];
  // JSON ağacını (en fazla 18 düzey) gezerek videoRenderer düğümlerini toplar.
  const gez=(o,derinlik)=>{
    if(!o || typeof o!=="object" || derinlik>18) return;
    if(o.videoRenderer && o.videoRenderer.videoId){
      const v=o.videoRenderer;
      // YouTube metin alanı ya düz metin ya da parça dizisidir; ikisini de metne çevirir.
      const yaz=(x)=>x ? (x.simpleText || (x.runs||[]).map(r=>r.text).join("")) : "";
      videolar.push({
        id:v.videoId,
        link:"https://www.youtube.com/watch?v="+v.videoId,
        baslik:yaz(v.title),
        kanal:yaz(v.ownerText)||yaz(v.longBylineText),
        sure:yaz(v.lengthText),
        izlenme:yaz(v.viewCountText),
        tarih:yaz(v.publishedTimeText),
        aciklama:(v.detailedMetadataSnippets&&v.detailedMetadataSnippets[0]
          ? yaz(v.detailedMetadataSnippets[0].snippetText) : "")
      });
    }
    for(const k in o){
      const d=o[k];
      if(d && typeof d==="object") gez(d, derinlik+1);
    }
  };
  gez(kok,0);

  // Tekilleştir, çok kısa/çok uzun olanları ele
  const gorulen=new Set();
  return videolar.filter(v=>{
    if(!v.baslik || gorulen.has(v.id)) return false;
    gorulen.add(v.id);
    return true;
  });
}

/** Video izleme sayfasindan tam aciklama, sure ve bolum basliklarini cikarir.
 *
 *  NOT: YouTube'un yapay zeka ozeti sayfa kaynaginda YOKTUR - oturum acmis
 *  kullanicida tarayicida sonradan olusur, sunucu tarafindan cekilemez.
 *  Altyazi ucu (timedtext) da oturum belirteci istedigi icin bos doner.
 *  Erisilebilen en zengin icerik: tam aciklama + varsa bolum basliklari.  */
function videoDetayAyristir(html){
  const sonuc={ aciklama:"", sure:0, bolumler:[] };
  let hamAciklama="";   // satır sonları korunur; bölüm ayrıştırması buna bakar

  // Sayfaya gömülü oynatıcı yanıtından (ytInitialPlayerResponse) açıklama ve süre okunur.
  const pr=String(html).match(/ytInitialPlayerResponse\s*=\s*(\{[\s\S]*?\})\s*;\s*(?:var|<\/script>)/);
  if(pr){
    try{
      const j=JSON.parse(pr[1]);
      const vd=j.videoDetails||{};
      hamAciklama=String(vd.shortDescription||"");
      sonuc.aciklama=_temiz(hamAciklama);
      sonuc.sure=Number(vd.lengthSeconds||0);
    }catch(e){}
  }

  // Sayfa verisindeki (ytInitialData) bölüm (chapterRenderer) düğümleri gezilip başlık ve başlangıç saniyesi toplanır.
  const id=String(html).match(/ytInitialData\s*=\s*(\{[\s\S]*?\})\s*;\s*<\/script>/);
  if(id){
    try{
      const kok=JSON.parse(id[1]);
      const bulunan=[];
      const gez=(o,d)=>{
        if(!o||typeof o!=="object"||d>20) return;
        if(o.chapterRenderer){
          const c=o.chapterRenderer;
          const ad=c.title ? (c.title.simpleText||(c.title.runs||[]).map(r=>r.text).join("")) : "";
          if(ad) bulunan.push({ad:_temiz(ad), sn:Math.round((c.timeRangeStartMillis||0)/1000)});
        }
        for(const k in o) if(o[k]&&typeof o[k]==="object") gez(o[k],d+1);
      };
      gez(kok,0);
      // Aynı saniyedeki bölüm tekrarları atılır.
      const gorulen=new Set();
      sonuc.bolumler=bulunan.filter(b=>{ if(gorulen.has(b.sn)) return false; gorulen.add(b.sn); return true; });
    }catch(e){}
  }

  // Bölüm yoksa açıklamadaki zaman damgası listesini dene. Satır sonları
  // korunmuş ham metin üzerinde çalışır; aksi halde başlık bir sonraki
  // damgayı da yutuyordu.
  if(!sonuc.bolumler.length && hamAciklama){
    sonuc.bolumler=hamAciklama.split(/\r?\n/)
      .map(satir=>{
        const m=satir.trim().match(/^\(?(\d{1,2}):(\d{2})(?::(\d{2}))?\)?\s*[-–—:.|]?\s*(.{2,70})$/);
        if(!m) return null;
        const ad=_temiz(m[4]);
        if(!ad || /^https?:/.test(ad)) return null;
        return { ad, sn: m[3] ? (+m[1])*3600+(+m[2])*60+(+m[3]) : (+m[1])*60+(+m[2]) };
      })
      .filter(Boolean)
      .slice(0,20);
    // Tek bir damga bölüm listesi sayılmaz
    if(sonuc.bolumler.length<2) sonuc.bolumler=[];
  }
  return sonuc;
}

/** Altyazidan zaman damgali "one cikan anlar" cikarir.
 *  Otomatik altyazida noktalama olmadigi icin cumleye bolemeyiz; bunun
 *  yerine ~25 saniyelik pencereler kurup konu ve bilgi yogunluguna gore
 *  puanlariz. Sonuc: "su dakikada sundan bahsediyor" listesi.            */
function altyaziOneCikan(parcalar, konu, adet=5, pencereSn=25){
  if(!parcalar || !parcalar.length) return [];
  // Konunun 4+ harfli kelimelerinin ilk 5 harfi kök olarak alınır.
  const kokler=_sade(konu).split(/\s+/).filter(w=>w.length>=4).map(w=>w.slice(0,5));

  // Altyazı parçalarını pencereSn saniyelik pencerelerde birleştirir.
  const pencereler=[];
  let simdi=null;
  for(const p of parcalar){
    if(!simdi || p.sn - simdi.sn >= pencereSn){
      simdi={sn:p.sn, metin:p.metin};
      pencereler.push(simdi);
    }else{
      simdi.metin += " " + p.metin;
    }
  }

  // Her pencereye puan verilir: konu geçmesi, nasıl yapılır kalıbı, örnek kalıbı, rakam, araç adı ve uygun uzunluk.
  return pencereler.map(w=>{
    const sade=_sade(w.metin);
    let puan=0;
    if(kokler.some(k=>sade.includes(k))) puan+=4;
    if(NASIL_RE.test(w.metin)) puan+=3;
    if(ORNEK_RE.test(w.metin)) puan+=2;
    if(/\d/.test(w.metin)) puan+=1;
    // Araç adı geçiyorsa +3 (yeni RegExp, global kalıbın lastIndex durumunu karıştırmasın diye).
    { const r=new RegExp(ARAC_RE_AD.source,"gi"); if(r.test(w.metin)) puan+=3; }
    const kelime=w.metin.split(/\s+/).length;
    if(kelime>=25 && kelime<=90) puan+=2;
    return {...w, puan};
  })
  // En az 4 puanlı ve 12+ kelimelik pencereler, puana göre ilk "adet" tanesi alınır, sonra zamana göre dizilir.
  .filter(w=>w.puan>=4 && w.metin.split(/\s+/).length>=12)
  .sort((a,b)=>b.puan-a.puan)
  .slice(0,adet)
  .sort((a,b)=>a.sn-b.sn)
  .map(w=>({sn:w.sn, metin:kirp(w.metin,260)}));
}

/** Saniyeyi 3:05 biçimine çevirir. */
function sureYaz(sn){
  sn=Math.max(0,Math.round(sn));
  const s=sn%60, d=Math.floor(sn/60)%60, h=Math.floor(sn/3600);
  return h ? h+":"+String(d).padStart(2,"0")+":"+String(s).padStart(2,"0")
           : d+":"+String(s).padStart(2,"0");
}

// Metinlerden analiz işlevleri (kavram, araç, cümle seçimi, tanım, bölüm başlıkları).
/* ============================ ANALIZ ============================ */
// Metinlerde en çok geçen anlamlı tek ve iki kelimelik terimleri puanlayıp döndürür (konunun kendi kelimeleri hariç).
/** Konuyla ilgili en cok gecen anlamli terimler (1-2 kelimelik). */
function kavramlar(metinler, konu, adet=18){
  const konuKelime=new Set(_kucuk(konu).split(/\s+/));
  const sayac=new Map();
  const ekle=(t,agirlik)=>{ if(t) sayac.set(t,(sayac.get(t)||0)+agirlik); };

  for(const metin of metinler){
    const kelimeler=_kucuk(metin)
      .replace(/[^a-zçğıöşü0-9\s]/gi," ").split(/\s+/)
      .filter(w=>w.length>3 && !DURAK_KELIME.has(w) && !/^\d+$/.test(w));
    // Her kelime 1 puan, ardışık kelime çifti 2 puan sayılır.
    for(let i=0;i<kelimeler.length;i++){
      if(!konuKelime.has(kelimeler[i])) ekle(kelimeler[i],1);
      if(i+1<kelimeler.length){
        const ikili=kelimeler[i]+" "+kelimeler[i+1];
        if(!konuKelime.has(kelimeler[i]) || !konuKelime.has(kelimeler[i+1])) ekle(ikili,2);
      }
    }
  }
  // Tek kelimesi zaten ikilide gecen ve ikiliden zayif olanlari ele
  const siralanmis=[...sayac.entries()].sort((a,b)=>b[1]-a[1]);
  const secilen=[];
  for(const [terim,puan] of siralanmis){
    if(puan<3) continue;
    if(secilen.some(s=>s.terim.includes(terim) || terim.includes(s.terim))) continue;
    secilen.push({terim,puan});
    if(secilen.length>=adet) break;
  }
  return secilen;
}

// Sözlükteki araç adlarını sayar; yalnız en az 2 kez geçenler (gürültüyü azaltmak için) geçme sayısına göre çoktan aza döner.
/** Sozlukteki araclari ve kac kez gectiklerini bulur. */
function araclar(metinler){
  const sayac=new Map();
  const say=(metin,kalip)=>{
    for(const m of String(metin).matchAll(kalip)){
      const ad=m[1]||m[2];
      if(!ad) continue;
      const anahtar=ad.toLowerCase();
      if(!sayac.has(anahtar)) sayac.set(anahtar,{ad,adet:0});
      sayac.get(anahtar).adet++;
    }
  };
  for(const metin of metinler){
    say(metin, new RegExp(ARAC_RE_AD.source,"gi"));
    say(metin, new RegExp(ARAC_RE_KIS.source,"g"));
  }
  // Tek kez gecenler gurultu olabilir; en az 2 kez gecenleri tut.
  return [...sayac.values()].filter(a=>a.adet>=2).sort((a,b)=>b.adet-a.adet);
}

// Verilen kalıba uyan cümleleri puanlar (konu geçmesi, rakam, araç adı, uygun uzunluk) ve tekrarsız en iyi "adet" tanesini döndürür.
/** Verilen kalıba uyan, bilgi yogunlugu yuksek cumleleri secer. */
function cumleSec(metinler, kalip, adet, konu){
  const konuKok=String(konu).toLowerCase().split(/\s+/).filter(w=>w.length>3).map(w=>w.slice(0,5));
  const adaylar=[];
  for(const metin of metinler){
    for(const c of cumleler(metin)){
      if(!kalip.test(c)) continue;
      let puan=0;
      const kucuk=c.toLowerCase();
      if(konuKok.some(k=>kucuk.includes(k))) puan+=3;
      if(/\d/.test(c)) puan+=1;
      // Genel (global) kalıp kullanıldığı için lastIndex bir sonraki satırda sıfırlanır.
      if(ARAC_RE.test(c)) puan+=2;
      ARAC_RE.lastIndex=0;
      if(c.length>110 && c.length<300) puan+=1;
      adaylar.push({c,puan});
    }
  }
  return cumleTekille(
    adaylar.sort((a,b)=>b.puan-a.puan).map(x=>kirp(x.c)),
    adet
  );
}

// Vikipedi metninin giriş bölümünden ilk cümleleri tanım olarak döndürür.
/** Wikipedia metninden tanim paragrafi. */
function tanimCikar(wikiMetin, adet=3){
  if(!wikiMetin) return [];
  const giris=String(wikiMetin).split(/\n==/)[0];      // ilk bolum
  const c=cumleler(giris);
  if(c.length) return c.slice(0,adet).map(x=>kirp(x,340));
  const kaba=_temiz(giris);
  return kaba ? [kirp(kaba,340)] : [];
}

// Vikipedi metnindeki bölüm başlıklarını (konu haritası) çıkarır; kaynak, dış bağlantı gibi başlıklar hariç.
/** Wikipedia metnindeki bolum basliklarini cikarir (konu haritasi). */
function bolumler(wikiMetin, adet=14){
  if(!wikiMetin) return [];
  return [...String(wikiMetin).matchAll(/\n=+\s*([^=\n]{3,60})\s*=+\s*\n/g)]
    .map(m=>_temiz(m[1]))
    .filter(b=>b && !/kaynak|dış bağlantı|ayrıca bak|references|external links|see also|bibliography/i.test(b))
    .slice(0,adet);
}

// Dışa açılan işlevler: tarayıcıda window.NABIZ_ARASTIRMA, Node'da module.exports.
/* ============================ DISA ACIM ============================ */
const NABIZ_ARASTIRMA = {
  A_URL, ARAC_RE,
  NASIL_RE, ORNEK_RE, TANIM_RE,
  cumleler, kirp, cumleTekille,
  wikiAramaAyristir, wikiMetinAyristir, wikiTemizle, wikiAlakali,
  bingWebAyristir, youtubeAyristir, videoDetayAyristir, altyaziOneCikan, sureYaz,
  kavramlar, araclar, cumleSec, tanimCikar, bolumler
};
if (typeof window !== "undefined") window.NABIZ_ARASTIRMA = NABIZ_ARASTIRMA;
if (typeof module !== "undefined" && module.exports) module.exports = NABIZ_ARASTIRMA;
