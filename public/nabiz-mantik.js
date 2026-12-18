/**
 * NABIZ - ortak mantik katmani (tarayicida calisir)
 *
 * Kaynak listesi, kategori kurallari, RSS ayristirma, gurultu filtreleri,
 * teknik kunye cikarimi ve cikarimsal ozetleme burada.
 *
 * Neden tarayicida: Cloudflare Workers ucretsiz planda istek basina yalnizca
 * 10 ms CPU veriyor (Cron Trigger dahil) ve 50 alt-istek siniri var. Bu yuzden
 * sunucu tarafi yalnizca kimlik dogrulamali bir vekil; agir is tarayicida.
 * Ayni dosya yerel Node sunucusuyla da calisir.
 */
"use strict";

// Haber kaynakları listesi: her kaynağın adı, içerik dili, ülke rozeti, RSS adresi ve ait olduğu havuzlar (kat). Kategoriler bu havuzlardan beslenir.
/* ============================ KAYNAKLAR ============================ */
/* dil: icerigin gercek dili · ulke: rozet · kat: hangi havuzlara ait */
const KAYNAKLAR = [
  // --- global / dunya ---
  { ad:"BBC News",           dil:"en", ulke:"🇬🇧", url:"https://feeds.bbci.co.uk/news/world/rss.xml",                                   kat:["sondakika","dunya"] },
  { ad:"The Guardian",       dil:"en", ulke:"🇬🇧", url:"https://www.theguardian.com/world/rss",                                          kat:["dunya"] },
  { ad:"The New York Times", dil:"en", ulke:"🇺🇸", url:"https://rss.nytimes.com/services/xml/rss/nyt/World.xml",                         kat:["dunya"] },
  { ad:"Al Jazeera",         dil:"en", ulke:"🌐", url:"https://www.aljazeera.com/xml/rss/all.xml",                                       kat:["sondakika","dunya"] },
  { ad:"CNN International",  dil:"en", ulke:"🇺🇸", url:"http://rss.cnn.com/rss/edition.rss",                                             kat:["sondakika","dunya"] },
  { ad:"Deutsche Welle",     dil:"de", ulke:"🇩🇪", url:"https://rss.dw.com/xml/rss-de-all",                                              kat:["dunya"] },
  { ad:"Der Spiegel",        dil:"de", ulke:"🇩🇪", url:"https://www.spiegel.de/schlagzeilen/index.rss",                                  kat:["dunya"] },
  { ad:"France 24",          dil:"fr", ulke:"🇫🇷", url:"https://www.france24.com/fr/rss",                                                kat:["dunya"] },
  { ad:"Le Monde",           dil:"fr", ulke:"🇫🇷", url:"https://www.lemonde.fr/rss/une.xml",                                             kat:["dunya"] },
  { ad:"El País",            dil:"es", ulke:"🇪🇸", url:"https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/portada",               kat:["dunya"] },
  { ad:"NHK",                dil:"ja", ulke:"🇯🇵", url:"https://www3.nhk.or.jp/rss/news/cat0.xml",                                       kat:["dunya"] },
  { ad:"Times of India",     dil:"en", ulke:"🇮🇳", url:"https://timesofindia.indiatimes.com/rssfeedstopstories.cms",                     kat:["dunya"] },
  { ad:"Euronews",           dil:"en", ulke:"🇪🇺", url:"https://www.euronews.com/rss",                                                   kat:["sondakika","dunya"] },
  { ad:"Sky News",           dil:"en", ulke:"🇬🇧", url:"https://feeds.skynews.com/feeds/rss/home.xml",                                  kat:["sondakika","dunya"] },
  { ad:"ABC News",           dil:"en", ulke:"🇺🇸", url:"https://abcnews.go.com/abcnews/topstories",                                     kat:["sondakika","dunya"] },
  { ad:"NPR",                dil:"en", ulke:"🇺🇸", url:"https://feeds.npr.org/1001/rss.xml",                                            kat:["dunya"] },
  { ad:"SCMP",               dil:"en", ulke:"🇭🇰", url:"https://www.scmp.com/rss/91/feed",                                              kat:["dunya"] },
  { ad:"Tagesschau",         dil:"de", ulke:"🇩🇪", url:"https://www.tagesschau.de/index~rss2.xml",                                      kat:["dunya"] },
  { ad:"FAZ",                dil:"de", ulke:"🇩🇪", url:"https://www.faz.net/rss/aktuell/",                                              kat:["dunya"] },
  { ad:"Le Figaro",          dil:"fr", ulke:"🇫🇷", url:"https://www.lefigaro.fr/rss/figaro_actualites.xml",                             kat:["dunya"] },
  { ad:"ANSA",               dil:"it", ulke:"🇮🇹", url:"https://www.ansa.it/sito/ansait_rss.xml",                                       kat:["dunya"] },

  // --- turkce global (ceviri gerektirmez) ---
  { ad:"Euronews Türkçe",    dil:"tr", ulke:"🇹🇷", url:"https://tr.euronews.com/rss",                                                   kat:["sondakika","dunya","gundem"] },
  { ad:"BBC Türkçe",         dil:"tr", ulke:"🇹🇷", url:"https://feeds.bbci.co.uk/turkce/rss.xml",                                       kat:["dunya","gundem"] },
  { ad:"Independent Türkçe", dil:"tr", ulke:"🇹🇷", url:"https://www.indyturk.com/rss.xml",                                              kat:["dunya","gundem"] },

  // --- turkiye ---
  { ad:"TRT Haber",          dil:"tr", ulke:"🇹🇷", url:"https://www.trthaber.com/sondakika.rss",                                        kat:["sondakika","gundem"] },
  { ad:"Anadolu Ajansı",     dil:"tr", ulke:"🇹🇷", url:"https://www.aa.com.tr/tr/rss/default?cat=guncel",                               kat:["sondakika","gundem"] },
  { ad:"Hürriyet",           dil:"tr", ulke:"🇹🇷", url:"https://www.hurriyet.com.tr/rss/gundem",                                        kat:["gundem"] },
  { ad:"Habertürk",          dil:"tr", ulke:"🇹🇷", url:"https://www.haberturk.com/rss",                                                 kat:["gundem"] },
  { ad:"CNN Türk",           dil:"tr", ulke:"🇹🇷", url:"https://www.cnnturk.com/feed/rss/all/news",                                     kat:["sondakika","gundem"] },
  { ad:"Milliyet",           dil:"tr", ulke:"🇹🇷", url:"https://www.milliyet.com.tr/rss/rssnew/gundemrss.xml",                          kat:["gundem"] },
  { ad:"NTV",                dil:"tr", ulke:"🇹🇷", url:"https://www.ntv.com.tr/son-dakika.rss",                                         kat:["sondakika","gundem"] },
  { ad:"Sözcü",              dil:"tr", ulke:"🇹🇷", url:"https://www.sozcu.com.tr/feeds-rss-category-sondakika",                         kat:["sondakika","gundem"] },
  { ad:"AA Dünya",           dil:"tr", ulke:"🇹🇷", url:"https://www.aa.com.tr/tr/rss/default?cat=dunya",                                kat:["dunya"] },
  { ad:"Hürriyet Dünya",     dil:"tr", ulke:"🇹🇷", url:"https://www.hurriyet.com.tr/rss/dunya",                                         kat:["dunya"] },

  // --- teknoloji ---
  { ad:"The Verge",          dil:"en", ulke:"🇺🇸", url:"https://www.theverge.com/rss/index.xml",                                        kat:["teknoloji"] },
  { ad:"TechCrunch",         dil:"en", ulke:"🇺🇸", url:"https://techcrunch.com/feed/",                                                  kat:["teknoloji"] },
  { ad:"Ars Technica",       dil:"en", ulke:"🇺🇸", url:"https://feeds.arstechnica.com/arstechnica/index",                               kat:["teknoloji"] },
  { ad:"WIRED",              dil:"en", ulke:"🇺🇸", url:"https://www.wired.com/feed/rss",                                                kat:["teknoloji"] },
  { ad:"Engadget",           dil:"en", ulke:"🇺🇸", url:"https://www.engadget.com/rss.xml",                                              kat:["teknoloji"] },
  { ad:"MIT Tech Review",    dil:"en", ulke:"🇺🇸", url:"https://www.technologyreview.com/feed/",                                        kat:["teknoloji"] },
  { ad:"BBC Technology",     dil:"en", ulke:"🇬🇧", url:"https://feeds.bbci.co.uk/news/technology/rss.xml",                              kat:["teknoloji"] },
  { ad:"Guardian Tech",      dil:"en", ulke:"🇬🇧", url:"https://www.theguardian.com/technology/rss",                                    kat:["teknoloji"] },
  { ad:"NYT Technology",     dil:"en", ulke:"🇺🇸", url:"https://rss.nytimes.com/services/xml/rss/nyt/Technology.xml",                    kat:["teknoloji"] },
  { ad:"Webtekno",           dil:"tr", ulke:"🇹🇷", url:"https://www.webtekno.com/rss.xml",                                              kat:["teknoloji"] },
  { ad:"ShiftDelete",        dil:"tr", ulke:"🇹🇷", url:"https://shiftdelete.net/feed",                                                  kat:["teknoloji"] },
  { ad:"Donanım Haber",      dil:"tr", ulke:"🇹🇷", url:"https://www.donanimhaber.com/rss/tum/",                                         kat:["teknoloji"] },
  { ad:"Hürriyet Teknoloji", dil:"tr", ulke:"🇹🇷", url:"https://www.hurriyet.com.tr/rss/teknoloji",                                     kat:["teknoloji"] },
  { ad:"AA Bilim-Teknoloji", dil:"tr", ulke:"🇹🇷", url:"https://www.aa.com.tr/tr/rss/default?cat=bilim-teknoloji",                      kat:["teknoloji","bilim"] },
  { ad:"TechRadar",          dil:"en", ulke:"🇬🇧", url:"https://www.techradar.com/rss",                                                 kat:["teknoloji"] },
  { ad:"9to5Mac",            dil:"en", ulke:"🇺🇸", url:"https://9to5mac.com/feed/",                                                     kat:["teknoloji"] },
  { ad:"Android Authority",  dil:"en", ulke:"🌐", url:"https://www.androidauthority.com/feed/",                                          kat:["teknoloji"] },
  { ad:"GSMArena",           dil:"en", ulke:"🌐", url:"https://www.gsmarena.com/rss-news-reviews.php3",                                  kat:["teknoloji"] },

  // --- ekonomi / kripto ---
  { ad:"BBC Business",       dil:"en", ulke:"🇬🇧", url:"https://feeds.bbci.co.uk/news/business/rss.xml",                                kat:["ekonomi"] },
  { ad:"CNBC",               dil:"en", ulke:"🇺🇸", url:"https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114", kat:["ekonomi"] },
  { ad:"AA Ekonomi",         dil:"tr", ulke:"🇹🇷", url:"https://www.aa.com.tr/tr/rss/default?cat=ekonomi",                              kat:["ekonomi"] },
  { ad:"Hürriyet Ekonomi",   dil:"tr", ulke:"🇹🇷", url:"https://www.hurriyet.com.tr/rss/ekonomi",                                       kat:["ekonomi"] },
  { ad:"CoinDesk",           dil:"en", ulke:"🇺🇸", url:"https://www.coindesk.com/arc/outboundfeeds/rss/",                               kat:["kripto"] },
  { ad:"Cointelegraph",      dil:"en", ulke:"🌐", url:"https://cointelegraph.com/rss",                                                   kat:["kripto"] },
  { ad:"Coinkolik",          dil:"tr", ulke:"🇹🇷", url:"https://coinkolik.com/feed/",                                                    kat:["kripto"] },

  // --- spor ---
  { ad:"BBC Sport",          dil:"en", ulke:"🇬🇧", url:"https://feeds.bbci.co.uk/sport/rss.xml",                                        kat:["spor"] },
  { ad:"Guardian Football",  dil:"en", ulke:"🇬🇧", url:"https://www.theguardian.com/football/rss",                                      kat:["spor"] },
  { ad:"Sky Sports",         dil:"en", ulke:"🇬🇧", url:"https://feeds.skynews.com/feeds/rss/sports.xml",                                kat:["spor"] },
  { ad:"AA Spor",            dil:"tr", ulke:"🇹🇷", url:"https://www.aa.com.tr/tr/rss/default?cat=spor",                                  kat:["spor"] },
  { ad:"Hürriyet Spor",      dil:"tr", ulke:"🇹🇷", url:"https://www.hurriyet.com.tr/rss/spor",                                          kat:["spor"] },
  { ad:"CNN Türk Spor",      dil:"tr", ulke:"🇹🇷", url:"https://www.cnnturk.com/feed/rss/spor/news",                                    kat:["spor"] },

  // --- diger ---
  { ad:"NYT Automobiles",    dil:"en", ulke:"🇺🇸", url:"https://rss.nytimes.com/services/xml/rss/nyt/Automobiles.xml",                   kat:["otomobil"] },
  { ad:"Motor1",             dil:"en", ulke:"🌐", url:"https://www.motor1.com/rss/news/all/",                                            kat:["otomobil"] },
  { ad:"InsideEVs",          dil:"en", ulke:"🌐", url:"https://insideevs.com/rss/news/all/",                                             kat:["otomobil"] },
  { ad:"Electrek",           dil:"en", ulke:"🇺🇸", url:"https://electrek.co/feed/",                                                      kat:["otomobil"] },
  { ad:"BBC Science",        dil:"en", ulke:"🇬🇧", url:"https://feeds.bbci.co.uk/news/science_and_environment/rss.xml",                 kat:["bilim"] },
  { ad:"Phys.org",           dil:"en", ulke:"🌐", url:"https://phys.org/rss-feed/",                                                      kat:["bilim"] },
  { ad:"BBC Health",         dil:"en", ulke:"🇬🇧", url:"https://feeds.bbci.co.uk/news/health/rss.xml",                                  kat:["saglik"] },
  { ad:"AA Sağlık",          dil:"tr", ulke:"🇹🇷", url:"https://www.aa.com.tr/tr/rss/default?cat=saglik",                               kat:["saglik"] },
  { ad:"ScienceDaily",       dil:"en", ulke:"🌐", url:"https://www.sciencedaily.com/rss/all.xml",                                        kat:["bilim"] },
  { ad:"Polygon",            dil:"en", ulke:"🇺🇸", url:"https://www.polygon.com/rss/index.xml",                                          kat:["oyun"] },
  { ad:"IGN",                dil:"en", ulke:"🇺🇸", url:"https://feeds.ign.com/ign/all",                                                  kat:["oyun"] },
  { ad:"Eurogamer",          dil:"en", ulke:"🇬🇧", url:"https://www.eurogamer.net/feed",                                                kat:["oyun"] },
  { ad:"Guardian Film",      dil:"en", ulke:"🇬🇧", url:"https://www.theguardian.com/film/rss",                                          kat:["sinema"] },
  { ad:"NYT Movies",         dil:"en", ulke:"🇺🇸", url:"https://rss.nytimes.com/services/xml/rss/nyt/Movies.xml",                        kat:["sinema"] },
  { ad:"Deadline",           dil:"en", ulke:"🇺🇸", url:"https://deadline.com/feed/",                                                     kat:["sinema","magazin"] },
  { ad:"Hollywood Reporter", dil:"en", ulke:"🇺🇸", url:"https://www.hollywoodreporter.com/feed/",                                        kat:["sinema","magazin"] },
  { ad:"Variety",            dil:"en", ulke:"🇺🇸", url:"https://variety.com/feed/",                                                      kat:["sinema","magazin"] },
  { ad:"Hürriyet Kelebek",   dil:"tr", ulke:"🇹🇷", url:"https://www.hurriyet.com.tr/rss/kelebek",                                       kat:["sinema","magazin"] },
  { ad:"Hürriyet Magazin",   dil:"tr", ulke:"🇹🇷", url:"https://www.hurriyet.com.tr/rss/magazin",                                       kat:["magazin"] },
  // --- dunya geneli (arka plan taramasi): Cin, Afrika, Orta Dogu, Asya, Latin Amerika ---
  { ad:"CGTN", dil:"en", ulke:"🇨🇳", url:"https://www.cgtn.com/subscribe/rss/section/world.xml", kat:["dunya"] },
  { ad:"Daily Nation Kenya", dil:"en", ulke:"🇰🇪", url:"https://nation.africa/kenya/rss.xml", kat:["dunya"] },
  { ad:"Africanews", dil:"en", ulke:"🌍", url:"https://www.africanews.com/feed/rss", kat:["dunya"] },
  { ad:"BBC Africa", dil:"en", ulke:"🌍", url:"https://feeds.bbci.co.uk/news/world/africa/rss.xml", kat:["dunya"] },
  { ad:"AllAfrica", dil:"en", ulke:"🌍", url:"https://allafrica.com/tools/headlines/rdf/latest/headlines.rdf", kat:["dunya"] },
  { ad:"Premium Times Nigeria", dil:"en", ulke:"🇳🇬", url:"https://www.premiumtimesng.com/feed", kat:["dunya"] },
  { ad:"Daily Maverick", dil:"en", ulke:"🇿🇦", url:"https://www.dailymaverick.co.za/dmrss/", kat:["dunya"] },
  { ad:"Punch Nigeria", dil:"en", ulke:"🇳🇬", url:"https://punchng.com/feed/", kat:["dunya"] },
  { ad:"Arab News", dil:"en", ulke:"🇸🇦", url:"https://www.arabnews.com/rss.xml", kat:["dunya"] },
  { ad:"Asharq Al-Awsat", dil:"ar", ulke:"🇸🇦", url:"https://aawsat.com/feed", kat:["dunya"] },
  { ad:"Haaretz", dil:"en", ulke:"🇮🇱", url:"https://www.haaretz.com/srv/haaretz-latest-headlines", kat:["dunya"] },
  { ad:"IOL South Africa", dil:"en", ulke:"🇿🇦", url:"https://www.iol.co.za/rss/iol/news", kat:["dunya"] },
  { ad:"Middle East Eye", dil:"en", ulke:"🌐", url:"https://www.middleeasteye.net/rss", kat:["dunya"] },
  { ad:"Tehran Times", dil:"en", ulke:"🇮🇷", url:"https://www.tehrantimes.com/rss", kat:["dunya"] },
  { ad:"The Hindu", dil:"en", ulke:"🇮🇳", url:"https://www.thehindu.com/news/international/feeder/default.rss", kat:["dunya"] },
  { ad:"Jerusalem Post", dil:"en", ulke:"🇮🇱", url:"https://www.jpost.com/rss/rssfeedsfrontpage.aspx", kat:["dunya"] },
  { ad:"Egypt Independent", dil:"en", ulke:"🇪🇬", url:"https://www.egyptindependent.com/feed/", kat:["dunya"] },
  { ad:"NDTV", dil:"en", ulke:"🇮🇳", url:"https://feeds.feedburner.com/ndtvnews-world-news", kat:["dunya"] },
  { ad:"Dawn Pakistan", dil:"en", ulke:"🇵🇰", url:"https://www.dawn.com/feeds/home", kat:["dunya"] },
  { ad:"CNA Asia", dil:"en", ulke:"🇸🇬", url:"https://www.channelnewsasia.com/rssfeeds/8395986", kat:["dunya"] },
  { ad:"Hindustan Times", dil:"en", ulke:"🇮🇳", url:"https://www.hindustantimes.com/feeds/rss/world-news/rssfeed.xml", kat:["dunya"] },
  { ad:"Straits Times", dil:"en", ulke:"🇸🇬", url:"https://www.straitstimes.com/news/world/rss.xml", kat:["dunya"] },
  { ad:"Geo News", dil:"en", ulke:"🇵🇰", url:"https://www.geo.tv/rss/1/0", kat:["dunya"] },
  { ad:"Rappler", dil:"en", ulke:"🇵🇭", url:"https://www.rappler.com/feed/", kat:["dunya"] },
  { ad:"Taipei Times", dil:"en", ulke:"🇹🇼", url:"https://www.taipeitimes.com/xml/index.rss", kat:["dunya"] },
  { ad:"Asahi", dil:"ja", ulke:"🇯🇵", url:"https://www.asahi.com/rss/asahi/newsheadlines.rdf", kat:["dunya"] },
  { ad:"Japan Times", dil:"en", ulke:"🇯🇵", url:"https://www.japantimes.co.jp/feed/", kat:["dunya"] },
  { ad:"Philippine Daily Inquirer", dil:"en", ulke:"🇵🇭", url:"https://newsinfo.inquirer.net/feed", kat:["dunya"] },
  { ad:"ABC Australia", dil:"en", ulke:"🇦🇺", url:"https://www.abc.net.au/news/feed/2942460/rss.xml", kat:["dunya"] },
  { ad:"Sydney Morning Herald", dil:"en", ulke:"🇦🇺", url:"https://www.smh.com.au/rss/world.xml", kat:["dunya"] },
  { ad:"RNZ", dil:"en", ulke:"🇳🇿", url:"https://www.rnz.co.nz/rss/world.xml", kat:["dunya"] },
  { ad:"VnExpress", dil:"en", ulke:"🇻🇳", url:"https://e.vnexpress.net/rss/news.rss", kat:["dunya"] },
  { ad:"Meduza", dil:"en", ulke:"🇷🇺", url:"https://meduza.io/rss/en/all", kat:["dunya"] },
  { ad:"TASS", dil:"en", ulke:"🇷🇺", url:"https://tass.com/rss/v2.xml", kat:["dunya"] },
  { ad:"Korea Times", dil:"en", ulke:"🇰🇷", url:"https://www.koreatimes.co.kr/www/rss/world.xml", kat:["dunya"] },
  { ad:"Moscow Times", dil:"en", ulke:"🇷🇺", url:"https://www.themoscowtimes.com/rss/news", kat:["dunya"] },
  { ad:"Vanguard Nigeria", dil:"en", ulke:"🇳🇬", url:"https://www.vanguardngr.com/feed/", kat:["dunya"] },
  { ad:"Ukrinform", dil:"en", ulke:"🇺🇦", url:"https://www.ukrinform.net/rss/block-lastnews", kat:["dunya"] },
  { ad:"Bangkok Post", dil:"en", ulke:"🇹🇭", url:"https://www.bangkokpost.com/rss/data/topstories.xml", kat:["dunya"] },
  { ad:"Clarin", dil:"es", ulke:"🇦🇷", url:"https://www.clarin.com/rss/mundo/", kat:["dunya"] },
  { ad:"Lenta", dil:"ru", ulke:"🇷🇺", url:"https://lenta.ru/rss/news", kat:["dunya"] },
  { ad:"NZ Herald", dil:"en", ulke:"🇳🇿", url:"https://www.nzherald.co.nz/arc/outboundfeeds/rss/section/world/?outputType=xml", kat:["dunya"] },
  { ad:"Yonhap", dil:"en", ulke:"🇰🇷", url:"https://en.yna.co.kr/RSS/news.xml", kat:["dunya"] },
  { ad:"Mexico News Daily", dil:"en", ulke:"🇲🇽", url:"https://mexiconewsdaily.com/feed/", kat:["dunya"] },
  { ad:"BBC Arabic", dil:"ar", ulke:"🌐", url:"https://feeds.bbci.co.uk/arabic/rss.xml", kat:["dunya"] },
  { ad:"RT", dil:"en", ulke:"🇷🇺", url:"https://www.rt.com/rss/news/", kat:["dunya"] },
  { ad:"El Tiempo", dil:"es", ulke:"🇨🇴", url:"https://www.eltiempo.com/rss/mundo.xml", kat:["dunya"] },
  { ad:"MercoPress", dil:"en", ulke:"🌎", url:"https://en.mercopress.com/rss", kat:["dunya"] },
  { ad:"NPR", dil:"en", ulke:"🇺🇸", url:"https://feeds.npr.org/1004/rss.xml", kat:["dunya"] },
  { ad:"Kommersant", dil:"ru", ulke:"🇷🇺", url:"https://www.kommersant.ru/RSS/news.xml", kat:["dunya"] },
  { ad:"CBC", dil:"en", ulke:"🇨🇦", url:"https://www.cbc.ca/webfeed/rss/rss-world", kat:["dunya"] },
  { ad:"Buenos Aires Times", dil:"en", ulke:"🇦🇷", url:"https://www.batimes.com.ar/feed", kat:["dunya"] },
  { ad:"Politico Europe", dil:"en", ulke:"🇪🇺", url:"https://www.politico.eu/feed/", kat:["dunya"] },
  { ad:"Washington Post", dil:"en", ulke:"🇺🇸", url:"https://feeds.washingtonpost.com/rss/world", kat:["dunya"] },
  { ad:"RTE", dil:"en", ulke:"🇮🇪", url:"https://www.rte.ie/feeds/rss/?index=/news/world/", kat:["dunya"] },
  { ad:"Sky News", dil:"en", ulke:"🇬🇧", url:"https://feeds.skynews.com/feeds/rss/world.xml", kat:["dunya"] },
  { ad:"Independent", dil:"en", ulke:"🇬🇧", url:"https://www.independent.co.uk/news/world/rss", kat:["dunya"] },
  { ad:"La Tercera", dil:"es", ulke:"🇨🇱", url:"https://www.latercera.com/arc/outboundfeeds/rss/?outputType=xml", kat:["dunya"] },
  { ad:"Folha de S.Paulo", dil:"pt", ulke:"🇧🇷", url:"https://feeds.folha.uol.com.br/mundo/rss091.xml", kat:["dunya"] },
  { ad:"Infobae", dil:"es", ulke:"🇦🇷", url:"https://www.infobae.com/arc/outboundfeeds/rss/", kat:["dunya"] },
  { ad:"El Comercio Peru", dil:"es", ulke:"🇵🇪", url:"https://elcomercio.pe/arcio/rss/", kat:["dunya"] },
  { ad:"Die Zeit", dil:"de", ulke:"🇩🇪", url:"https://newsfeed.zeit.de/index", kat:["dunya"] },
  { ad:"Irish Times", dil:"en", ulke:"🇮🇪", url:"https://www.irishtimes.com/arc/outboundfeeds/feed-world/", kat:["dunya"] },
  { ad:"La Repubblica", dil:"it", ulke:"🇮🇹", url:"https://www.repubblica.it/rss/esteri/rss2.0.xml", kat:["dunya"] },
  { ad:"Le Figaro", dil:"fr", ulke:"🇫🇷", url:"https://www.lefigaro.fr/rss/figaro_international.xml", kat:["dunya"] },
  { ad:"El Mundo", dil:"es", ulke:"🇪🇸", url:"https://e00-elmundo.uecdn.es/elmundo/rss/internacional.xml", kat:["dunya"] },
  { ad:"G1 Globo", dil:"pt", ulke:"🇧🇷", url:"https://g1.globo.com/rss/g1/mundo/", kat:["dunya"] },
  { ad:"RFI", dil:"fr", ulke:"🇫🇷", url:"https://www.rfi.fr/fr/rss", kat:["dunya"] },
  { ad:"Globe and Mail", dil:"en", ulke:"🇨🇦", url:"https://www.theglobeandmail.com/arc/outboundfeeds/rss/category/world/", kat:["dunya"] },
  { ad:"NOS", dil:"nl", ulke:"🇳🇱", url:"https://feeds.nos.nl/nosnieuwsalgemeen", kat:["dunya"] },
  { ad:"YLE", dil:"en", ulke:"🇫🇮", url:"https://feeds.yle.fi/uutiset/v1/majorHeadlines/YLE_UUTISET.rss", kat:["dunya"] },
  { ad:"DutchNews", dil:"en", ulke:"🇳🇱", url:"https://www.dutchnews.nl/feed/", kat:["dunya"] },
  { ad:"Notes from Poland", dil:"en", ulke:"🇵🇱", url:"https://notesfrompoland.com/feed/", kat:["dunya"] },
  { ad:"SVT", dil:"sv", ulke:"🇸🇪", url:"https://www.svt.se/nyheter/rss.xml", kat:["dunya"] },
  { ad:"Anadolu English", dil:"en", ulke:"🇹🇷", url:"https://www.aa.com.tr/en/rss/default?cat=world", kat:["dunya"] },
  { ad:"Daily Sabah", dil:"en", ulke:"🇹🇷", url:"https://www.dailysabah.com/rssFeed/home", kat:["dunya"] },
  { ad:"NRK", dil:"no", ulke:"🇳🇴", url:"https://www.nrk.no/toppsaker.rss", kat:["dunya"] },
  { ad:"Balkan Insight", dil:"en", ulke:"🇷🇸", url:"https://balkaninsight.com/feed/", kat:["dunya"] },
  { ad:"Zambian Observer", dil:"en", ulke:"🇿🇲", url:"https://zambianobserver.com/feed/", kat:["dunya"] },
  { ad:"Jeune Afrique", dil:"fr", ulke:"🌍", url:"https://www.jeuneafrique.com/feed/", kat:["dunya"] },
  { ad:"The Local Sweden", dil:"en", ulke:"🇸🇪", url:"https://www.thelocal.se/feeds/rss.php", kat:["dunya"] },
  { ad:"Libya Herald", dil:"en", ulke:"🇱🇾", url:"https://libyaherald.com/feed/", kat:["dunya"] },
  { ad:"Tolo News", dil:"en", ulke:"🇦🇫", url:"https://tolonews.com/rss.xml", kat:["dunya"] },
  { ad:"Le Soleil Senegal", dil:"fr", ulke:"🇸🇳", url:"https://lesoleil.sn/feed/", kat:["dunya"] },
  // --- indirim / firsat (yalnizca Turkiye): forumlar + teknoloji siteleri ---
  { ad:"Technopat İndirim Köşesi", dil:"tr", ulke:"🇹🇷", url:"https://www.technopat.net/sosyal/bolum/indirim-kosesi.257/index.rss",          kat:["indirim"] },
  { ad:"Technopat Oyun İndirimleri", dil:"tr", ulke:"🇹🇷", url:"https://www.technopat.net/sosyal/bolum/oyun-indirimleri.369/index.rss",    kat:["indirim"] },
  { ad:"Technopat Sonlanan Fırsatlar", dil:"tr", ulke:"🇹🇷", url:"https://www.technopat.net/sosyal/bolum/sonlanan-indirim-ve-kampanyalar.317/index.rss", kat:["indirim"] },
  { ad:"ShiftDelete Forum Fırsatlar", dil:"tr", ulke:"🇹🇷", url:"https://forum.shiftdelete.net/forumlar/kampanyalar-ve-indirimli-firsat-urunleri.352/index.rss", kat:["indirim"] },
  { ad:"ShiftDelete Forum Hepsiburada", dil:"tr", ulke:"🇹🇷", url:"https://forum.shiftdelete.net/forumlar/hepsiburada-sicak-firsatlar.533/index.rss", kat:["indirim"] },
  { ad:"ShiftDelete Forum Amazon", dil:"tr", ulke:"🇹🇷", url:"https://forum.shiftdelete.net/forumlar/amazon-sicak-firsatlar.532/index.rss", kat:["indirim"] },
  { ad:"Webtekno",           dil:"tr", ulke:"🇹🇷", url:"https://www.webtekno.com/rss.xml",                                              kat:["indirim"] },
  { ad:"ShiftDelete",        dil:"tr", ulke:"🇹🇷", url:"https://shiftdelete.net/feed",                                                  kat:["indirim"] },
  { ad:"DonanımHaber",       dil:"tr", ulke:"🇹🇷", url:"https://www.donanimhaber.com/rss/tum/",                                         kat:["indirim"] },
];

// Kategori ayarları: havuz (hangi kaynak gruplarından beslenir), gq (arama sorgusu), filtre (başlık/özette aranacak konu kalıbı), gurultu (elenecek kalıp), onemli (öne çıkarılacak kalıp).
/* ============================ KATEGORILER ============================ */
const KATEGORILER = {
  sondakika: { havuz:["sondakika","gundem","dunya"], gq:"son dakika" },
  gundem:    { havuz:["gundem"], gq:"Türkiye gündem" },
  dunya:     { havuz:["dunya"], gq:"world news" },
  teknoloji: { havuz:["teknoloji"], gq:"yeni telefon tanıtıldı fiyat özellikleri",
    // Teknoloji siteleri otomobil, spor yayın hakları, sinema gibi konuları da
    // yazıyor; kategoriyi konu bazında daraltmazsak sekme karışıyor.
    filtre:/(telefon|phone|iphone|ipad|android|samsung|xiaomi|huawei|oppo|realme|honor|apple|google|microsoft|meta\b|openai|nvidia|\bintel\b|\bamd\b|qualcomm|snapdragon|dimensity|exynos|yazılım|software|uygulama|\bapp\b|işletim sistem|windows|linux|macos|\bios\b|çip|\bchip\b|yonga|işlemci|processor|\bgpu\b|\bcpu\b|\bram\b|\bssd\b|ekran|display|laptop|bilgisayar|\bpc\b|tablet|kulaklık|headphone|akıllı saat|giyilebilir|yapay zek|\bai\b|artificial intelligence|robot|siber|cyber|güvenlik açığ|veri merkez|bulut|cloud|internet|\b5g\b|\b6g\b|wi-?fi|teknoloji|\btech\b|gadget|donanım|hardware|kamera|camera|batarya|battery|şarj|charging|güncelleme|update|sürüm|\bbeta\b|sızıntı|leak)/i,
    gurultu:/(kimdir|kaç yaşında|burç|astroloji|sevgilisi|magazin|süper lig|yayın hakları|maç sonucu|\bgol\b|transfer bomb|box office|gişe)/i,
    onemli:/(tanıtıldı|duyuruldu|piyasaya|lansman|çıkış|fiyat|₺|\bTL\b|\bUSD\b|dolar|özellikler|inceleme|teknik|\bram\b|işlemci|çip|yonga|snapdragon|dimensity|exynos|bionic|ryzen|core i|geforce|rtx|batarya|\bmah\b|kamera|ekran|launch|unveil|announce|hands-on|review|benchmark|spec)/i },
  // Yapay zekâ: teknoloji ve bilim havuzundan, yalnızca yapay zekâ terimleri geçen haberler.
  yapayzeka: { havuz:["teknoloji","bilim"], gq:"yapay zeka artificial intelligence",
    filtre:/\b(a\.?i\.?|artificial intelligence|yapay zek[aâ]|machine learning|deep learning|llm|chatgpt|openai|gemini|claude|anthropic|copilot|nvidia|generative)\b/i },
  ekonomi:   { havuz:["ekonomi"], gq:"ekonomi economy markets" },
  kripto:    { havuz:["kripto"], gq:"kripto para bitcoin crypto" },
  spor:      { havuz:["spor"], gq:"spor sports" },
  // Futbol ve basketbol: spor havuzundan, ilgili branşın terimlerini içerenler.
  futbol:    { havuz:["spor"], gq:"futbol football soccer",
    filtre:/(futbol|football|soccer|süper lig|premier league|la ?liga|serie a|bundesliga|uefa|fifa|şampiyonlar lig|champions league|europa league|transfer|galatasaray|fenerbahçe|beşiktaş|trabzonspor)/i },
  basketbol: { havuz:["spor"], gq:"basketbol basketball NBA EuroLeague",
    filtre:/(basketbol|basketball|nba|euroleague|euroliga|potada|anadolu efes|fenerbahçe beko)/i },
  otomobil:  { havuz:["otomobil","teknoloji"], gq:"yeni otomobil modeli batarya menzil fiyat",
    // Kisa Ingilizce kokler kelime siniriyla yazilir; "car" aksi halde
    // "career", "auto" ise "automatically" icinde eslesiyor.
    // ASCII'ye katlanmis metinde aranir (i/ı/İ ve ç/ğ/ş sorunu yok). Genel "arac" (alet) teknoloji
    // haberlerini sokuyordu; yalnizca arac+baglam ve marka/model kelimeleri kullanilir.
    filtreN:/\b(otomobil|otomotiv|araba|arabalar|suv|sedan|hatchback|crossover|pick ?up|sifir km|ikinci el arac|elektrikli arac|hibrit arac|ticari arac|arac (satis|filo|teslimat|kiralama)|motosiklet|cars?|automotive|electric vehicles?|evs?|tesla|bmw|mercedes|audi|toyota|volkswagen|renault|fiat|ford|honda|hyundai|kia|togg|porsche|ferrari|lamborghini|peugeot|opel|skoda|volvo|nissan|mazda|dacia|citroen|byd|nio|xpeng|lucid|rivian|mclaren|bentley|jeep|suzuki|formula 1|f1|motogp)\b/,
    onemli:/(yeni model|tanıtıldı|duyuruldu|lansman|piyasaya|fiyat|₺|\bTL\b|zam|menzil|\bkm\b|batarya|pil|\bkwh\b|şarj|motor|beygir|\bhp\b|tork|platform|sürüş|test|elektrikli|hibrit|otonom|range|battery|unveil|debut|reveal|review)/i,
    gurultu:/(kimdir|kaç yaşında|sevgilisi|magazin|burç)/i },
  bilim:     { havuz:["bilim"], gq:"bilim uzay science space" },
  saglik:    { havuz:["saglik"], gq:"sağlık health" },
  oyun:      { havuz:["oyun","teknoloji"], gq:"yeni oyun çıkış tarihi fragman inceleme",
    // "oyun(?!c)": "oyuncu" (aktör) sinema haberlerini oyun kategorisine sokuyordu.
    filtre:/(oyun(?!c)|gaming|\bgames?\b|playstation|\bps5\b|xbox|nintendo|\bswitch\b|\bsteam\b|valve|ubisoft|rockstar|esports|espor)/i,
    onemli:/(çıkış tarihi|yayınlandı|duyuruldu|fragman|trailer|inceleme|review|gameplay|dlc|güncelleme|sürüm|erken erişim|release date|announce|reveal|launch|hands-on)/i },
  // Sinema kategorisi: dizi/film haberleri öne çıkarılır, magazin tarzı haberler elenir.
  sinema:    { havuz:["sinema"], gq:"yeni dizi yeni film fragman yayın tarihi",
    onemli:/(yeni dizi|yeni film|dizisi|filmi|fragman|trailer|teaser|sezon|season \d|vizyon|gala|yayın tarihi|çıkış tarihi|konusu|oyuncu kadrosu|netflix|disney\+?|prime video|hbo|exxen|blutv|apple tv|imdb|box office|gişe|premiere|release date|first look|renewed|cancelled|streaming)/i,
    gurultu:/(kimdir|kaç yaş|nereli|sevgilisi|eşi kim|boşan|evlen|nişan|estetik|pozlar|bikini|sosyal medya|instagram|hayranlarını|ifşa|aşk iddia|flört|paylaşımıyla|dikkat çekti|olay yarattı)/i },
  magazin:   { havuz:["magazin"], gq:"magazin celebrity" },
  // Indirimler: yalnizca Turkiye kaynaklari. "Degerli haber" acikken sadece eski fiyati
  // bilinen (metinde yazili ya da kendi fiyat gecmisimizden) ve en az %10 dusen urunler gelir.
  indirim:   { havuz:["indirim"], gq:"indirim fırsat kampanya",
    filtre:/(indirim|fırsat|kampanya|kupon|₺|TL|%\s?\d{2})/i }
};

// Zaman pencereleri (milisaniye): 1 saat, 1 gün, 7 gün, 30 gün, 1 yıl.
const PENCERE = { "1h":36e5, "1d":864e5, "7d":6048e5, "30d":2592e6, "1y":31536e6 };

/** Her kategoride elenen "haber degeri dusuk" icerik: rutin toren/toplanti ve dedikodu. */
const GENEL_GURULTU = new RegExp([
  "toplantı(sı|sında|da)?\\b","istişare","brifing","protokol","çelenk","anma tören",
  "ödül tören","imza tören","açılış tören","temel atma","kabul etti\\b","ziyaret etti\\b",
  "kutlama mesaj","mesajı yayımla","taziye","başsağlığı","tebrik etti","basın açıklaması",
  "kongre(si|sinde)?\\b","genel kurul","panel düzenlen","seminer","konferansında konuştu",
  "kimdir\\b","kaç yaşında","nereli\\b","burç","astroloji","sevgilisi","bikini",
  "pozlar","paylaşımıyla","sosyal medyayı salla","olay yarattı","dikkat çeken pay",
  "ne zaman açıklanacak","işte o anlar","hayranlarını",
  // reklam/kupon/alisveris doldurmasi
  "promo code","coupon","kupon kodu","indirim kodu","\\bdeals?\\b of the",
  "best deals","en ucuz \\d","satın alma rehberi","buying guide","sponsorlu"
].join("|"), "i");

/** "Flas gelisme" kalibi: dakikalar icinde dusen, gelismekte olan olaylar. */
const FLAS = new RegExp([
  "son dakika","sondakika","flaş\\b","acil\\b","az önce","dakikalar önce","yeni gelişme",
  "gelişme:","açıklama yaptı","istifa etti","hayatını kaybetti","patlama","deprem",
  "saldırı","operasyon başlatıl","gözaltına alın","tutuklan","karar açıklan","duyurdu\\b",
  "breaking","just in\\b","urgent\\b","developing\\b","live updates","confirms\\b",
  "announces\\b","resigns\\b","killed in","explosion","earthquake","emergency"
].join("|"), "i");

/** Haber degeri yuksek atilim/urun haberlerini one cikaran kalip. */
const ATILIM = new RegExp([
  "dünyada bir ilk","ilk kez","çığır","devrim","rekor kır","rekor\\b","buluş\\b",
  "icat\\b","patent","prototip","geliştirildi","geliştirdi","üretildi","başardı",
  "keşfetti","keşif","atılım","yeni nesil","tanıtıldı","duyuruldu","piyasaya sür",
  "lansman","çıkış tarihi","fiyatı belli","teknik özellik",
  "breakthrough","world.?first","unveil","announce","launche?[sd]","debut",
  "prototype","record","first.ever","revolution"
].join("|"), "i");

/* ============================ AYRISTIRMA ============================ */
// Metinde kalıba ilk uyan grubu döndürür; yoksa boş metin.
const _cikar = (s,re)=>{ const m=s.match(re); return m?m[1]:""; };

/** HTML varliklarini coz (&lt; &#39; &amp; ...). */
function varlikCoz(s){
  return String(s)
    .replace(/&nbsp;/gi," ")
    .replace(/&#(\d+);/g,(_,d)=>String.fromCharCode(+d))
    .replace(/&#x([0-9a-f]+);/gi,(_,h)=>String.fromCharCode(parseInt(h,16)))
    .replace(/&quot;/gi,'"').replace(/&apos;/gi,"'")
    .replace(/&lt;/gi,"<").replace(/&gt;/gi,">").replace(/&amp;/gi,"&");
}

/** Metni etiketlerden ve varliklardan arindirir.
 *  Bazi akislar (ornegin GSMArena) HTML'i KODLANMIS gonderir: "&lt;img src=...&gt;".
 *  Once ayiklayip sonra cozersek bu etiketler metinde gorunur kalir; bu yuzden
 *  "coz -> ayikla" dongusu iki tur calisir. */
function temizle(s){
  if(!s) return "";
  let t=String(s).replace(/<!\[CDATA\[|\]\]>/g,"");
  for(let i=0;i<2;i++) t=varlikCoz(t).replace(/<[^>]*>/g," ");
  return t.replace(/\s+/g," ").trim();
}
// Bağlantıdan kısa ve kararlı bir kimlik üretir (iki basit karma değerinin 36'lık gösterimi).
/** Link'ten kisa, kararli bir kimlik uretir (md5 yerine basit karma yeter). */
function kimlik(s){
  let h1=0x811c9dc5, h2=0x01000193;
  for(let i=0;i<s.length;i++){
    h1=(h1^s.charCodeAt(i))*16777619>>>0;
    h2=(h2+s.charCodeAt(i)*(i+7))>>>0;
  }
  return h1.toString(36)+h2.toString(36);
}

// RSS/Atom gövdesini ortak biçimli haber nesnelerine çevirir; her kayıt için başlık, bağlantı, özet, tarih, görsel ve kaynak çıkarılır.
/** Bir RSS/Atom govdesini normalize haber nesnelerine cevirir. */
function ayristir(xml, kaynak){
  // Önce <item> blokları (RSS), yoksa <entry> blokları (Atom) alınır.
  let bloklar=[...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)].map(m=>m[0]);
  if(!bloklar.length) bloklar=[...xml.matchAll(/<entry[\s>][\s\S]*?<\/entry>/g)].map(m=>m[0]);

  const cikti=[];
  for(const b of bloklar){
    // Başlık ve bağlantı alınır; bağlantı yoksa href özniteliği, o da yoksa guid kullanılır. Başlık ya da geçerli http bağlantısı yoksa kayıt atlanır.
    const baslik=temizle(_cikar(b,/<title[^>]*>([\s\S]*?)<\/title>/));
    let link=temizle(_cikar(b,/<link[^>]*>([\s\S]*?)<\/link>/));
    if(!link) link=_cikar(b,/<link[^>]*href=["']([^"']+)["']/);
    if(!link) link=temizle(_cikar(b,/<guid[^>]*>([\s\S]*?)<\/guid>/));
    if(!baslik || !/^https?:/.test(link)) continue;

    // Özet alınır; 520 karakterden uzunsa kelime sınırında kısaltılır, başlıkla aynı başlıyorsa boşaltılır.
    let ozet=temizle(_cikar(b,/<(?:description|summary)[^>]*>([\s\S]*?)<\/(?:description|summary)>/));
    if(!ozet) ozet=temizle(_cikar(b,/<content[^>]*>([\s\S]*?)<\/content>/));
    if(ozet.length>520) ozet=ozet.slice(0,517).replace(/\s+\S*$/,"")+"…";
    if(ozet && ozet.toLowerCase().startsWith(baslik.toLowerCase().slice(0,30))) ozet="";

    // Tarih farklı etiketlerden denenir; çözülemeyen tarihli kayıt atlanır.
    const tarihHam=_cikar(b,/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/)
      || _cikar(b,/<published[^>]*>([\s\S]*?)<\/published>/)
      || _cikar(b,/<updated[^>]*>([\s\S]*?)<\/updated>/)
      || _cikar(b,/<dc:date[^>]*>([\s\S]*?)<\/dc:date>/);
    const t=Date.parse(temizle(tarihHam));
    if(!Number.isFinite(t)) continue;

    // Gorsel: once standart alanlar, sonra aciklamanin icindeki <img>
    // (kodlanmis gonderen akislar icin varliklari cozerek bakariz).
    const gorsel=_cikar(b,/<media:thumbnail[^>]*url=["']([^"']+)["']/)
      || _cikar(b,/<media:content[^>]*url=["']([^"']+)["']/)
      || _cikar(b,/<enclosure[^>]*url=["']([^"']+)["'][^>]*type=["']image/)
      || _cikar(b,/<enclosure[^>]*type=["']image[^>]*url=["']([^"']+)["']/)
      || _cikar(varlikCoz(b),/<img[^>]+src=["']([^"']+)["']/) || "";

    // Toplayici akislar (Bing, Google News) gercek yayinciyi item icinde verir.
    const ogeKaynak = temizle(_cikar(b,/<News:Source[^>]*>([\s\S]*?)<\/News:Source>/i))
                   || temizle(_cikar(b,/<source[^>]*>([\s\S]*?)<\/source>/i));

    cikti.push({
      id:kimlik(link), baslik, link, ozet, gorsel,
      tarih:new Date(t).toISOString(),
      kaynak:ogeKaynak || kaynak.ad, dil:kaynak.dil, ulke:kaynak.ulke
    });
  }
  return cikti;
}

/** Google News arama akisi (takviye): ozet tasimaz ama kapsami genisletir. */
function googleAkisUrl(sorgu, when, dil){
  const bolge = dil==="tr" ? "hl=tr&gl=TR&ceid=TR:tr" : "hl=en-US&gl=US&ceid=US:en";
  return "https://news.google.com/rss/search?q="+encodeURIComponent(sorgu+" when:"+when)+"&"+bolge;
}
// Google akışını ayrıştırır; başlığın sonundaki " - Yayıncı" kısmı kaynak adına taşınır, özet boşaltılır ve kayıt dolaylı (yönlendirme bağlantılı) işaretlenir.
function googleAyristir(xml, dil){
  return ayristir(xml,{ad:"Google News",dil,ulke:dil==="tr"?"🇹🇷":"🌐"}).map(h=>{
    const p=h.baslik.lastIndexOf(" - ");
    if(p>25){ h.kaynak=h.baslik.slice(p+3); h.baslik=h.baslik.slice(0,p); }
    h.ozet=""; h.dolayli=true;   // yonlendirme linki: detay analizi yapilamaz
    return h;
  });
}

/** Bing Haber arama akisi. Google News'ten az sonuc verir ama GERCEK ozet
 *  tasir ve linkleri (https'e yukseltilince) yayinciya cozulur. Aramada
 *  Google'in genisligiyle birlikte kullanilir: Bing ozeti besler. */
function bingAkisUrl(sorgu, pazar){
  const p = pazar==="en" ? "setmkt=en-US&setlang=en" : "setmkt=tr-TR&setlang=tr";
  return "https://www.bing.com/news/search?format=RSS&"+p+"&sortbydate=1&q="+
    encodeURIComponent(sorgu);
}
// Bing akışını ayrıştırır; http ile gelen bing bağlantılarını https'e yükseltir.
function bingAyristir(xml, pazar){
  const dil = pazar==="en" ? "en" : "tr";
  return ayristir(xml,{ad:"Bing Haber",dil,ulke:"🌐"}).map(h=>{
    // Bing linkleri http ile gelir ve o sema yonlendirmede takiliyor.
    h.link = h.link.replace(/^http:\/\/(www\.)?bing\.com/i,"https://www.bing.com");
    return h;
  });
}

/** Kategoriye ait kaynaklari dondurur. */
function kategoriKaynaklari(kat){
  const cfg=KATEGORILER[kat];
  if(!cfg) return KAYNAKLAR;
  return KAYNAKLAR.filter(k=>k.kat.some(x=>cfg.havuz.includes(x)));
}

// İndirim ve fiyat çıkarımı. SAYI/PARA: Türk lirası biçimli tutar kalıpları, sayiYap: metni sayıya çevirir.
/* ============================ INDIRIM / FIYAT ============================ */
const SAYI = String.raw`(\d{1,3}(?:\.\d{3})+|\d{2,6})(?:,\d{1,2})?`;
const PARA = String.raw`\s*(?:TL|₺)`;
const sayiYap = (m) => Number(String(m).replace(/\./g, "").replace(",", "."));

// Metindeki TL/₺ tutarlarını sırayla döndürür (10'dan küçükler atılır).
/** Metindeki TL tutarlarini sirayla verir. */
function fiyatlar(metin){
  const t=String(metin||""), r=[];
  for(const m of t.matchAll(new RegExp(SAYI+PARA,"gi"))) r.push(sayiYap(m[0].replace(/\s*(TL|₺)/i,"")));
  for(const m of t.matchAll(new RegExp("₺\\s*"+SAYI,"g"))) r.push(sayiYap(m[0].replace("₺","").trim()));
  return r.filter(n=>n>=10);
}

/** Basliktan/metinden guncel + eski fiyat ve indirim orani cikarir (yoksa null). */
function indirimBilgi(baslik, ozet){
  const t=(baslik||"")+" . "+(ozet||"");
  let fiyat=null, eski=null, m;
  // "1.799 TL'den 1.299 TL'ye"
  m=t.match(new RegExp(SAYI+PARA+String.raw`\s*['’]?(?:den|dan|ten|tan)\s+`+SAYI+String.raw`\s*(?:TL|₺)?\s*['’]?(?:ye|ya)`,"i"));
  if(m){ eski=sayiYap(m[1]); fiyat=sayiYap(m[2]); }
  // "1.799 TL yerine 1.299 TL"
  if(!eski){
    m=t.match(new RegExp(SAYI+PARA+String.raw`[^\d]{0,14}(?:yerine|iken|idi|olan)[^\d]{0,14}`+SAYI,"i"));
    if(m){ eski=sayiYap(m[1]); fiyat=sayiYap(m[2]); }
  }
  // "eski fiyat 1.799 TL"
  if(!eski){
    m=t.match(new RegExp(String.raw`(?:eski|önceki|normal|liste|piyasa|etiket|önceden)\s*(?:fiyat[ıi]?)?[^\d₺]{0,16}`+SAYI,"i"));
    if(m) eski=sayiYap(m[1]);
  }
  // Yeni fiyat bulunamadıysa metindeki ilk (eski fiyattan farklı) tutar alınır.
  const hepsi=fiyatlar(t);
  if(!fiyat){
    const tutarlar=hepsi.filter(n=>n!==eski);
    fiyat=tutarlar.length?tutarlar[0]:(hepsi[0]||null);
  }
  // Eski ve yeni fiyat varsa oran hesaplanır; yalnızca %5-%90 arası "metin" doğrulamalı sayılır.
  if(fiyat && eski && eski>fiyat){
    const oran=Math.round((1-fiyat/eski)*100);
    if(oran>=5 && oran<=90) return { fiyat, eski, oran, dogrulama:"metin" };
  }
  // Metinde "%30 indirim" gibi doğrudan yüzde yazıyorsa o kullanılır.
  const yuzde=t.match(/%\s?(\d{2})\s*(?:'e varan\s*)?indirim/i);
  if(yuzde && fiyat) return { fiyat, eski:null, oran:Number(yuzde[1]), dogrulama:"yuzde" };
  return fiyat ? { fiyat, eski:null, oran:0, dogrulama:null } : null;
}

// Aynı ürünün farklı ilanlarını eşleştirmek için fiyatsız, mağaza/indirim sözcüklerinden arındırılmış kısa anahtar üretir (ilk 6 kelime).
/** Ayni urunun farkli iletilerini eslestirmek icin fiyatsiz, sadelestirilmis anahtar. */
function urunAnahtari(baslik){
  return aramaNormal(String(baslik||"").replace(new RegExp(SAYI+PARA,"gi")," "))
    .replace(/\b(tl|taksit|vade|farksiz|indirim|kupon|firsat|kampanya|amazon|hepsiburada|trendyol|n11|mediamarkt|teknosa|vatan|incehesap|itopya|ay|sepette|son|fiyat|fiyati|ucretsiz|kargo)\b/g," ")
    .replace(/[^a-z0-9 ]+/g," ").split(/\s+/).filter(Boolean).slice(0,6).join(" ");
}

// Toplanan haberleri filtreler, tekilleştirir ve tarihe göre sıralar (en fazla 250). kat: kategori, when: zaman penceresi, arama: arama metni, odak: "değerli haber" modu.
/** Toplanan haberleri filtreler, tekillestirir ve tarihe gore sirala. */
function suz(hepsi, {kat, when, arama, odak}){
  const cfg=KATEGORILER[kat];
  // Seçilen zaman penceresinin başlangıcı (bilinmeyen pencere 1 gün sayılır).
  const sinir=Date.now()-(PENCERE[when]??PENCERE["1d"]);

  if(arama){
    // Aksan/Turkce harf farki aramayi bozmasin: "Şarj" ~ "sarj", "İstanbul" ~ "istanbul"
    const kelimeler=aramaNormal(arama).split(/\s+/).filter(w=>w.length>2);
    if(kelimeler.length){
      // Terimi BASLIKTA gecenler asil sonuclardir; yalnizca metnin icinde
      // gecip gecerken anilanlar ancak sonuc azsa eklenir.
      const baslikta=[], govdede=[];
      for(const h of hepsi){
        const b=aramaNormal(h.baslik);
        const tam=b+" "+aramaNormal(h.ozet);
        if(!kelimeler.every(w=>tam.includes(w))) continue;
        (kelimeler.some(w=>b.includes(w)) ? baslikta : govdede).push(h);
      }
      hepsi = baslikta.length>=8 ? baslikta : baslikta.concat(govdede);
    }
  }else if(cfg && cfg.filtreN){
    // Kendi kategorisinden gelen (ornegin otomobil kaynaklari) haberler zaten uygundur; karisik kaynaklar suzulur.
    hepsi=hepsi.filter(h=>(Array.isArray(h.kat)&&h.kat.includes(kat))||cfg.filtreN.test(aramaNormal(h.baslik+" "+h.ozet)));
  // Aksi halde kategorinin konu filtresi başlık+özete uygulanır.
  }else if(cfg && cfg.filtre){
    hepsi=hepsi.filter(h=>cfg.filtre.test((h.baslik+" "+h.ozet).replace(/İ/g,"i")));
  }

  hepsi=hepsi.filter(h=>Date.parse(h.tarih)>=sinir || h.korunan);   // korunan: okunmamis cok onemli eski haber

  // İndirim kategorisi: her habere fiyat bilgisi eklenir; odak açıksa en az %10 ve doğrulanmış indirimler kalır.
  if(kat==="indirim"){
    hepsi.forEach(h=>{ if(h.oran===undefined) Object.assign(h, indirimBilgi(h.baslik,h.ozet)||{oran:0}); });
    if(odak) hepsi=hepsi.filter(h=>h.oran>=10 && (h.dogrulama==="metin"||h.dogrulama==="gecmis"||h.dogrulama==="yuzde"));
  // Odak modu: genel gürültü ve kategorinin gürültü kalıbı elenir; "önemli" kalıbına uyanlar yeterliyse (10+) yalnız onlar, değilse önce onlar sonra kalanlar gelir.
  }else if(odak){
    hepsi=hepsi.filter(h=>!GENEL_GURULTU.test(h.baslik+" "+h.ozet));
    if(cfg && cfg.gurultu) hepsi=hepsi.filter(h=>!cfg.gurultu.test(h.baslik+" "+h.ozet));
    if(cfg && cfg.onemli){
      const isabet=[], kalan=[];
      for(const h of hepsi) (cfg.onemli.test(h.baslik+" "+h.ozet)?isabet:kalan).push(h);
      hepsi = isabet.length>=10 ? isabet : isabet.concat(kalan);
    }
  }
  // Her habere atılım, flaş (son 2 saatte, gelişen olay) ve yaş (dakika) alanları eklenir.
  const simdi=Date.now();
  hepsi.forEach(h=>{
    const metin=h.baslik+" "+h.ozet;
    const yasDk=(simdi-Date.parse(h.tarih))/60000;
    h.atilim=ATILIM.test(metin);
    // Flaş: son 2 saatte düşmüş ve gelişmekte olan bir olayı anlatıyor.
    h.flas = yasDk<=120 && FLAS.test(metin);
    h.yasDk=Math.round(yasDk);
  });

  // Tekilleştirilip yeniden eskiye sıralanır ve ilk 250 haber döner.
  return tekillestir(hepsi).sort((a,b)=>Date.parse(b.tarih)-Date.parse(a.tarih)).slice(0,250);
}

/* ---------------- Tekillestirme ----------------
   Ayni olayi farkli siteler farkli baslikla verir; birebir karsilastirma
   bunlari yakalamaz. Basliklari anlamli kelimelere ayirip ortusme oranina
   bakariz. Ayni haberin birden fazla kaydindan en zengini (ozetlisi,
   gorselllisi, yenisi) tutulur, kacini birlestirdigimiz `kaynakSayisi`
   alaninda tasinir.                                                        */
// Başlık karşılaştırmasında yok sayılan yaygın sözcükler (Türkçe ve İngilizce).
const DURAK = new Set(("ve ile için bir bu şu da de den dan olarak oldu olan olacak var yok sonra önce göre "+
  "kadar daha çok en gibi ama ancak ise her tüm üzerine hakkında dedi açıkladı yeni son ilk "+
  "the a an and or of to on for with at by from as is are was were be been being has have had "+
  "will would can could its it this that these those after before over more most new say says said "+
  "his her their our your but not you all about into out up down than then").split(/\s+/));

/** Arama karsilastirmasi icin metni sadelestirir: kucuk harf, aksan yok,
 *  noktalama yok. Boylece "Şarj/sarj", "İstanbul/istanbul" ayni sayilir. */
function aramaNormal(s){
  return String(s||"").toLowerCase()
    .replace(/ı/g,"i").replace(/İ/g,"i")
    .normalize("NFD").replace(/[̀-ͯ]/g,"")
    .replace(/[^a-z0-9\s]/g," ")
    .replace(/\s+/g," ").trim();
}

// Kelimeyi kabaca köküne indirir (5 harften uzunlar kırpılır): "agent/agents" gibi biçimler eşleşir.
/** Kelimeyi kabaca kokune indirir: 5 harften uzunlari kirpar.
 *  Boylece "agent/agents", "australia/australian", "tanıtıldı/tanıttı" eslesir. */
const _kok = t => (t.length > 5 ? t.slice(0,5) : t);

// Başlıktan benzersiz, kökü alınmış anlamlı kelimeler (belirteçler) çıkarır.
function _belirtec(baslik){
  return [...new Set(
    String(baslik).toLowerCase()
      .replace(/[’'`´]/g," ")
      .replace(/[^a-z0-9çğıöşü\s]/gi," ")
      .split(/\s+/)
      .filter(t => t && !DURAK.has(t) && (t.length>=3 || /^\d+$/.test(t)))
      .map(_kok)
  )];
}

/** Urun/model belirtecleri: "18", "s27", "x4", "m5". Yil gibi sayilar haric. */
function _modeller(belirtecler){
  return belirtecler.filter(t =>
    (/^\d{1,4}$/.test(t) && !/^(19|20)\d{2}$/.test(t)) ||
    /^[a-z]{1,3}\d{1,3}$/.test(t));
}

// Haber listesinde aynı olayı anlatan kayıtları birleştirir.
function tekillestir(liste){
  // Dogrudan yayinci linki olan kayit tercih edilir (detay analizi ona yapilabilir),
  // sonra ozetli/gorselli olan.
  // Kaydın zenginlik puanı: doğrudan yayıncı bağlantısı 4, özet 2, görsel 1.
  const zenginlik = h => (h.dolayli?0:4) + (h.ozet?2:0) + (h.gorsel?1:0);
  /** Kaybeden kopyadaki eksik alanlari kazanana aktarir. */
  const alanlariBirlestir = (kazanan, kaybeden) => {
    if(!kazanan.ozet && kaybeden.ozet) kazanan.ozet = kaybeden.ozet;
    if(!kazanan.gorsel && kaybeden.gorsel) kazanan.gorsel = kaybeden.gorsel;
  };
  // Aynı bağlantıyı tekrar eden kayıtlar atılır; her kayıt için belirteç, model ve zaman hazırlanır.
  const kayitlar = [];
  const gorulenLink = new Set();
  for(const h of liste){
    if(!h.link || gorulenLink.has(h.link)) continue;
    gorulenLink.add(h.link);
    const t = _belirtec(h.baslik);
    kayitlar.push({ h, t, model:_modeller(t), zaman:Date.parse(h.tarih), sayi:1 });
  }
  // Tek kayıt varsa karşılaştırılacak bir şey yoktur.
  if(kayitlar.length < 2) return kayitlar.map(k=>k.h);

  // Kelime nadirligi (IDF): "tanıtıldı", "özellikleri", "announces" gibi kalip
  // sozler her baslikta gectigi icin benzerlige neredeyse hic katki vermemeli.
  const df = new Map();
  for(const k of kayitlar) for(const tok of k.t) df.set(tok, (df.get(tok)||0)+1);
  const N = kayitlar.length;
  const agirlik = tok => Math.log(1 + N/(1 + (df.get(tok)||0)));
  for(const k of kayitlar){
    k.agirlikSet = new Map(k.t.map(tok=>[tok, agirlik(tok)]));
    k.toplam = [...k.agirlikSet.values()].reduce((a,b)=>a+b, 0);
  }

  const indeks = new Map();    // kelime -> secilen[] indisleri
  const secilen = [];

  // Her kayıt için ortak kelimesi olan önceki kayıtlar aday olur.
  for(const kayit of kayitlar){
    const adaySet = new Set();
    for(const tok of kayit.t){
      const adaylar = indeks.get(tok);
      if(adaylar) for(const i of adaylar) adaySet.add(i);
    }

    let eslesen = -1;
    for(const i of adaySet){
      const o = secilen[i];
      // Model belirtecleri ("18", "s27", "x4") ayriysa bunlar farkli urunlerdir.
      // "Xiaomi Pad 9" ile "Xiaomi Watch S5" kelime olarak cok benzer ama ayni
      // haber degildir; bu veto olmadan birlesiyorlardi.
      if(kayit.model.length && o.model.length &&
         !kayit.model.some(m => o.model.includes(m))) continue;

      // Ortak kelimelerin ağırlıklı oranı hesaplanır; en az 2 ortak kelime ve (birleşime oran 0.45 ya da küçük başlığa oran 0.40) varsa aynı haber sayılır.
      let ortak = 0, ortakSayi = 0;
      for(const [tok, w] of kayit.agirlikSet){
        if(o.agirlikSet.has(tok)){ ortak += w; ortakSayi++; }
      }
      if(ortakSayi < 2) continue;
      const birlesim = kayit.toplam + o.toplam - ortak;
      const kucuk = Math.min(kayit.toplam, o.toplam);
      if((birlesim > 0 && ortak/birlesim >= 0.45) || (kucuk > 0 && ortak/kucuk >= 0.40)){
        eslesen = i; break;
      }
    }

    // Eşleşme varsa daha zengin (eşitse daha yeni) kayıt kalır, eksik alanlar diğerinden alınır ve kaynak sayısı artar.
    if(eslesen >= 0){
      const o = secilen[eslesen];
      const toplamKaynak = o.sayi + 1;
      if(zenginlik(kayit.h) > zenginlik(o.h) ||
         (zenginlik(kayit.h) === zenginlik(o.h) && kayit.zaman > o.zaman)){
        alanlariBirlestir(kayit.h, o.h);     // eskisinin özeti/görseli kaybolmasın
        kayit.sayi = toplamKaynak; secilen[eslesen] = kayit;
      }else{
        alanlariBirlestir(o.h, kayit.h);     // yenisinin özeti/görseli devralınsın
        o.sayi = toplamKaynak;
      }
      continue;
    }

    // Eşleşme yoksa yeni kayıt olarak eklenir ve kelime dizinine yazılır.
    const yeni = secilen.length;
    secilen.push(kayit);
    for(const tok of kayit.t){
      if(!indeks.has(tok)) indeks.set(tok, []);
      indeks.get(tok).push(yeni);
    }
  }

  // Birden çok kaynaktan birleşen haberlere kaynakSayisi yazılır; seçilen haberler döner.
  return secilen.map(k => { if(k.sayi > 1) k.h.kaynakSayisi = k.sayi; return k.h; });
}

/* ============================ KUNYE / OZET ============================ */
/** Sayi metnini (1.500 / 1,500 / 1 500) sayiya cevirir. */
function _sayi(s){
  const t=String(s).match(/[\d.,\s]+/);
  if(!t) return NaN;
  let v=t[0].replace(/\s/g,"");
  const son=Math.max(v.lastIndexOf("."),v.lastIndexOf(","));
  if(son>-1 && v.length-son-1<=2) v=v.slice(0,son).replace(/[.,]/g,"")+"."+v.slice(son+1);
  else v=v.replace(/[.,]/g,"");
  return parseFloat(v);
}
// Değerin verilen alt-üst sınır arasında bir sayı olup olmadığını denetleyen doğrulayıcı üretir.
const _aralik=(min,max)=>h=>{ const v=_sayi(h); return Number.isFinite(v)&&v>=min&&v<=max; };
/** Eslesmenin cevresinde fiyat baglami araniyor; alakasiz sayilari eler. */
const _fiyatGecerli=(h,cevre)=>
  _aralik(50,5e7)(h) && /(fiyat|ücret|etiket|satış|satışa|başlıyor|başlayan|lira|price|cost|msrp|starting|retail)/i.test(cevre);

// Künye kalıpları: [alan adı, değer kalıbı, isteğe bağlı doğrulayıcı]. Fiyat, işlemci, ekran kartı, RAM, depolama, ekran, batarya, menzil, kamera, platform, vizyon tarihi ve sezon aranır.
const KUNYE = [
  ["Fiyat", /(?<![\d.,])((?:\$|€|₺)\s?\d[\d.,]*\d|\d[\d.,]*\d\s?(?:TL|₺|USD|dolar|euro|EUR))(?![\d.,])/gi, _fiyatGecerli],
  ["İşlemci", /\b(Snapdragon(?:\s[\w+.]+){0,3}|Dimensity(?:\s[\w+]+){0,2}|Exynos(?:\s\w+){0,2}|A\d{2}\s?(?:Pro\s)?Bionic|Apple\sM[1-5](?:\s(?:Pro|Max|Ultra))?|Ryzen(?:\s[\w\d]+){0,2}|Core\s?i[3579][\w-]{0,8}|Tensor\sG\d)\b/g],
  ["Ekran kartı", /\b((?:GeForce\s)?RTX\s?\d{4}\s?(?:Ti|Super)?|Radeon\sRX\s?\d{4}\w*)\b/g],
  ["RAM", /(?<![\d.,])(\d{1,3}\s?GB)(?=\s?(?:LPDDR\w*\s?)?(?:RAM|bellek|memory))/gi, _aralik(1,256)],
  ["Depolama", /(?<![\d.,])(\d{2,4}\s?(?:GB|TB))(?=\s?(?:depolama|storage|SSD|UFS|hafıza))/gi, _aralik(16,8192)],
  ["Ekran", /(?<![\d.,])(\d{1,2}[.,]\d\s?(?:inç|inch))/gi, _aralik(3,120)],
  ["Yenileme hızı", /(?<![\d.,])(\d{2,3}\s?Hz)\b/gi, _aralik(24,480)],
  ["Batarya", /(?<![\d.,])((?:\d{1,2}[.,\s])?\d{3}\s?mAh)\b/gi, _aralik(800,30000)],
  ["Batarya (elektrikli)", /(?<![\d.,])(\d{1,3}(?:[.,]\d)?\s?kWh)\b/gi, _aralik(5,400)],
  ["Menzil", /(?<![\d.,])((?:\d{1,2}[.,])?\d{3}\s?km)(?=[^.!?]{0,30}(?:menzil|range))/gi, _aralik(50,3000)],
  ["Motor gücü", /(?<![\d.,])((?:\d{1,2}[.,])?\d{2,3}\s?(?:HP|hp|beygir|PS|kW))\b/g, _aralik(20,3000)],
  ["Kamera", /(?<![\d.,])(\d{1,3}\s?MP)\b/gi, _aralik(2,500)],
  ["Hızlı şarj", /(?<![\d.,])(\d{2,3}\s?W)(?=[^.!?]{0,25}(?:şarj|charg))/gi, _aralik(5,500)],
  ["Platform", /\b(Netflix|Disney\+|Prime Video|HBO Max|Apple TV\+|Exxen|BluTV|Hulu|Paramount\+)\b/g],
  ["Vizyon/Yayın", /\b(\d{1,2}\s(?:Ocak|Şubat|Mart|Nisan|Mayıs|Haziran|Temmuz|Ağustos|Eylül|Ekim|Kasım|Aralık)(?:\s\d{4})?)\b/g],
  ["Sezon", /\b(\d{1,2}\.?\s?sezon|season\s\d{1,2})\b/gi]
];

/** Ozette one cikarilacak, bilgi tasiyan ipuclari. */
const DEGER = /(fiyat|₺|\bTL\b|dolar|\beuro\b|tanıtıl|duyurul|piyasaya|lansman|çıkış tarihi|yayın tarihi|vizyon|fragman|trailer|özellik|teknik|işlemci|çip|\bram\b|depolama|batarya|\bmah\b|\bkwh\b|menzil|şarj|ekran|kamera|performans|hız|sezon|platform|netflix|disney|prime video|yeni model|yeni dizi|yeni film|üretim|teknoloji|geliştir)/i;

// HTML'den og:/meta etiketinin içeriğini alır (özellik adı content'ten önce ya da sonra gelebilir).
function ogEtiket(html, ad){
  const a=html.match(new RegExp('<meta[^>]+(?:property|name)=["\']'+ad+'["\'][^>]*content=["\']([^"\']*)["\']',"i"));
  if(a) return temizle(a[1]);
  const b=html.match(new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']'+ad+'["\']',"i"));
  return b?temizle(b[1]):"";
}

// Sayfanın asıl gövde metnini bulur: betik/menü gibi bölümler silinir, <article> varsa o alınır, bağlantı yoğunluğu düşük uzun paragraflar süzülür ve birbirine yakın (2500 karakter) paragrafların en büyük kümesi döner.
/** Sayfanin asil gövde metnini bulur: birbirine yakin paragraflarin en buyuk kumesi. */
function anaMetin(html){
  // Betik, stil, menü, üst/alt bilgi gibi gövde dışı bölümler silinir.
  let h=html.replace(/<(script|style|noscript|svg|iframe|nav|header|footer|aside|form)[\s\S]*?<\/\1>/gi," ");
  const govde=h.match(/<article[\s>][\s\S]*?<\/article>/i);
  if(govde) h=govde[0];

  // Her <p> için metin, sayfadaki konum ve bağlantı yoğunluğu hesaplanır; kısa, bağlantı ağırlıklı, noktalamasız ve çerez/reklam metinleri elenir.
  const paragraflar=[...h.matchAll(/<p[\s>][\s\S]*?<\/p>/gi)].map(m=>{
    const ham=m[0], metin=temizle(ham);
    const linkMetni=[...ham.matchAll(/<a[\s>][\s\S]*?<\/a>/gi)].map(a=>temizle(a[0])).join(" ");
    return { metin, bas:m.index, son:m.index+ham.length,
             yogunluk: metin.length ? linkMetni.length/metin.length : 1 };
  }).filter(p=>
    p.metin.length>55 && p.yogunluk<0.5 && /[.!?…]/.test(p.metin) &&
    !/çerez|cookie|abone ol|tüm hakları|copyright|reklam|bizi takip|yorum yaz/i.test(p.metin));

  if(!paragraflar.length) return "";

  // Paragraflar yakınlıklarına göre kümelenir; en uzun toplam metinli küme seçilir.
  const kumeler=[[paragraflar[0]]];
  for(let i=1;i<paragraflar.length;i++){
    if(paragraflar[i].bas-paragraflar[i-1].son < 2500) kumeler[kumeler.length-1].push(paragraflar[i]);
    else kumeler.push([paragraflar[i]]);
  }
  const uzunluk=k=>k.reduce((t,p)=>t+p.metin.length,0);
  return kumeler.reduce((a,b)=>uzunluk(b)>uzunluk(a)?b:a).map(p=>p.metin).join(" ");
}

// Metni cümlelere böler (45-400 karakter arası olanlar kalır).
function _cumleler(metin){
  return metin.split(/(?<=[.!?])\s+(?=[A-ZÇĞİÖŞÜ0-9])/)
    .map(c=>c.trim()).filter(c=>c.length>45 && c.length<400);
}
// Basit çıkarımsal özet: bilgi yoğunluğu yüksek cümleleri sırasını bozmadan seçer. Adet verilmezse yazı uzunluğuna göre 4-9 cümle.
/** Basit cikarimsal ozet: bilgi yogunlugu yuksek cumleleri sirasini bozmadan secer.
 *  adet verilmezse yazinin uzunluguna gore 4-9 cumle arasinda kendi ayarlanir. */
function ozetle(metin, adet){
  const liste=_cumleler(metin);
  if(adet==null) adet=Math.min(9, Math.max(4, Math.round(liste.length/3)));
  if(liste.length<=adet) return liste;
  // Cümle puanı: bilgi ipucu +3, rakam +2, ölçü birimi +3, ilk 3 cümle +2, ilerledikçe düşen ceza; en yüksek puanlılar seçilir, özgün sıraya dizilir.
  return liste.map((c,i)=>{
      let p=0;
      if(DEGER.test(c)) p+=3;
      if(/\d/.test(c)) p+=2;
      if(/\b(GB|TB|mAh|kWh|Hz|MP|km|TL|₺|\$|€|MHz|GHz|W)\b/i.test(c)) p+=3;
      if(i<3) p+=2;
      p-=Math.min(2,Math.floor(i/8));
      return {c,i,p};
    })
    .sort((a,b)=>b.p-a.p).slice(0,adet)
    .sort((a,b)=>a.i-b.i).map(x=>x.c);
}
// Metinden künye alanlarını çıkarır: her kalıbın eşleşmeleri çevresiyle birlikte alınır, doğrulayıcıdan geçmeyenler atılır, alan başına en çok 3 tekil değer " · " ile birleştirilir.
function kunyeCikar(metin){
  const sonuc=[];
  for(const [ad,re,dogrula] of KUNYE){
    let bulunan=[...metin.matchAll(re)].map(m=>({
      deger:temizle(m[1]),
      cevre:metin.slice(Math.max(0,m.index-70), m.index+m[0].length+70)
    })).filter(b=>b.deger);
    if(dogrula) bulunan=bulunan.filter(b=>dogrula(b.deger,b.cevre));
    if(!bulunan.length) continue;
    const tekil=[...new Set(bulunan.map(b=>b.deger.replace(/\s+/g," ")))].slice(0,3);
    sonuc.push({ad,deger:tekil.join(" · ")});
  }
  return sonuc;
}
// Makale HTML'inden künye, özet, giriş, görsel ve YouTube fragman bağlantısı (en çok 2) ile kelime sayısını çıkarır.
/** Makale HTML'inden kunye + ozet + fragman cikarir. */
function detayCikar(html, url){
  const metin=anaMetin(html);
  const fragman=[...html.matchAll(/https?:\/\/(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([\w-]{11})/g)]
    .map(m=>"https://www.youtube.com/watch?v="+m[1]);
  return {
    url,
    baslik: ogEtiket(html,"og:title") || temizle(_cikar(html,/<title[^>]*>([\s\S]*?)<\/title>/)),
    giris: ogEtiket(html,"og:description") || ogEtiket(html,"description"),
    gorsel: ogEtiket(html,"og:image"),
    kunye: kunyeCikar(metin||""),
    ozet: ozetle(metin||""),
    fragman: [...new Set(fragman)].slice(0,2),
    kelimeSayisi: metin ? metin.split(/\s+/).filter(Boolean).length : 0
  };
}

// Tarayıcıda window.NABIZ, Node'da module.exports olarak dışa açılan işlevler.
/* Tarayici ve Node icin ortak dısa acım */
const NABIZ = {
  KAYNAKLAR, KATEGORILER, PENCERE, GENEL_GURULTU, ATILIM,
  temizle, varlikCoz, aramaNormal, ayristir,
  googleAkisUrl, googleAyristir, bingAkisUrl, bingAyristir,
  fiyatlar, indirimBilgi, urunAnahtari, kategoriKaynaklari, suz, tekillestir, detayCikar, ozetle, kunyeCikar, anaMetin, ogEtiket
};
if (typeof window !== "undefined") window.NABIZ = NABIZ;
if (typeof module !== "undefined" && module.exports) module.exports = NABIZ;
