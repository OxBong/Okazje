// CheckerAuto engine (home server only). Nonstop, slow crawl of the car listings on Otomoto and OLX (plus any pasted
// search links) into the "cars" table, so the page's tabs can filter them instantly. Claude verdicts for each tab's new
// matches, and "load photos" / "ask Claude" requests from the page. Plain public pages, one request every few seconds.
(function () {
  var B = window.okazje;
  var sb = window.DB && window.DB.sb, Q = window.AutoQuery;
  var crawling = false, jobsBusy = false;
  function must(r) { if (r.error) throw r.error; return r.data; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function pause() { return sleep(5000 + Math.random() * 4000); }
  function nowIso() { return new Date().toISOString(); }
  function norm(t) { return String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l"); }
  function slug(t) { return norm(t).trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }
  function num(v) {
    if (v == null) return null;
    if (typeof v === "number") return isFinite(v) ? Math.round(v) : null;
    var n = parseFloat(String(v).replace(/\s|&nbsp;|\u00a0/g, "").replace(/[^0-9.,]/g, "").replace(",", "."));
    return isFinite(n) ? Math.round(n) : null;
  }
  function blocked(r) { return r.status === 403 || r.status === 429 || /<title>\s*(Cierpliwości|Just a moment|Access Denied|Attention Required|Captcha)/i.test(r.text || ""); }
  function fuelCode(f) {
    var t = norm(f); if (!t) return null;
    if (/hybr/.test(t)) return "hybrid";
    if (/lpg|cng/.test(t)) return "lpg";
    if (/diesel/.test(t)) return "diesel";
    if (/elektr|electric/.test(t)) return "electric";
    if (/benzyn|benzin|petrol|gasoline/.test(t)) return "petrol";
    return "other";
  }
  function ccOf(e) {
    if (e == null) return null; var t = String(e).replace(/cm3|cm³|ccm|cm\^3/gi, ""), n = parseFloat(t.replace(/\s|\u00a0/g, "").replace(",", "."));
    if (!isFinite(n)) return null; if (n < 20) n *= 1000; return n >= 400 && n <= 9000 ? Math.round(n) : null;
  }
  function hpOf(p) {
    if (p == null) return null; var t = String(p), n = parseFloat(t.replace(/\s|\u00a0/g, "").replace(",", "."));
    if (!isFinite(n)) return null; if (/kw/i.test(t)) n *= 1.36; return n >= 20 && n <= 1500 ? Math.round(n) : null;
  }
  function bodyCode(b) {
    var t = norm(b); if (!t) return null;
    if (/kombi|combi|estate|wagon|touring|variant|avant|sportstourer|shooting/.test(t)) return "kombi";
    if (/crossover/.test(t)) return "crossover";
    if (/suv|terenow|off.?road|4x4/.test(t)) return "suv";
    if (/cabrio|kabriolet|convertible|roadster|spider/.test(t)) return "cabrio";
    if (/coupe/.test(t)) return "coupe";
    if (/pick.?up/.test(t)) return "pickup";
    if (/minivan|mpv/.test(t)) return "minivan";
    if (/\bvan\b|bus|dostawcz|furgon/.test(t)) return "van";
    if (/liftback|fastback|sportback/.test(t)) return "liftback";
    if (/sedan|limuzyn|saloon/.test(t)) return "sedan";
    if (/miejsk|city|small|\bmal[ey]\b|\bmini\b/.test(t)) return "city";
    if (/hatch|kompakt|compact/.test(t)) return "hatchback";
    return null;
  }
  function gearCode(g) { var t = norm(g); return /autom/.test(t) ? "automatic" : /manual|handgeschakeld|schalt|manuell/.test(t) ? "manual" : null; }
  function regionName(r) { var t = String(r || "").toLowerCase().trim(); return Q.REGIONS.indexOf(t) >= 0 ? t : (Q.REGIONS.find(function (x) { return norm(x) === norm(t); }) || null); }

  // ---- reading listings out of a search page (Otomoto and most modern sites keep them as JSON in the page) ----
  function jsonBlobs(html) {
    var out = [], re = /<script[^>]*type="application\/(?:ld\+)?json"[^>]*>([\s\S]*?)<\/script>/gi, m;
    while ((m = re.exec(html))) { try { out.push(JSON.parse(m[1].trim())); } catch (e) {} }
    return out;
  }
  function walk(root, fn) {
    var stack = [root], n = 0;
    while (stack.length && n++ < 200000) {
      var x = stack.pop();
      if (typeof x === "string") {
        if (x.length > 50 && /^\s*[\[{]/.test(x) && /"(title|name|url)"/.test(x)) { try { stack.push(JSON.parse(x)); } catch (e) {} }   // Otomoto keeps its results as a JSON string
        continue;
      }
      if (!x || typeof x !== "object") continue;
      if (!Array.isArray(x)) fn(x);
      for (var k in x) if (x[k] && (typeof x[k] === "object" || typeof x[k] === "string")) stack.push(x[k]);
    }
  }
  function priceOf(o) {
    var p = o.price != null ? o.price : o.offers ? [].concat(o.offers)[0] : null;
    if (p == null) return null;
    if (typeof p !== "object") return num(p);
    if (p.amount) return num(p.amount.units != null ? p.amount.units : p.amount.value != null ? p.amount.value : p.amount);
    if (p.priceRaw != null) return num(p.priceRaw);
    if (p.priceSpecification) return priceOf({ price: [].concat(p.priceSpecification)[0] });
    return num(p.value != null ? p.value : p.price != null ? p.price : p.units);
  }
  function paramsOf(o) {
    var out = {};
    [].concat(o.parameters || o.params || o.attributes || []).forEach(function (p) {
      if (!p || typeof p !== "object") return;
      var k = String(p.key || p.code || p.name || "").toLowerCase();
      var v = p.displayValue || p.label || (p.value && typeof p.value === "object" ? p.value.label || p.value.value : p.value) || p.normalizedValue;
      if (k && v != null) out[k] = String(v);
    });
    if (o.brand && !out.make) out.make = String(o.brand.name || o.brand);
    if (o.model && typeof o.model !== "object" && !out.model) out.model = String(o.model);
    if (o.vehicleModelDate || o.productionDate || o.modelDate) out.year = String(o.vehicleModelDate || o.productionDate || o.modelDate);
    if (o.mileageFromOdometer) out.mileage = String(o.mileageFromOdometer.value != null ? o.mileageFromOdometer.value : o.mileageFromOdometer);
    if (o.fuelType) out.fuel = String(o.fuelType);
    if (o.vehicleTransmission) out.gearbox = String(o.vehicleTransmission);
    return out;
  }
  function pick(params, re) { for (var k in params) if (re.test(k)) return params[k]; return null; }
  var EUR = 4.25;   // AutoScout24 prices are in euro
  function carFrom(src, o, base) {
    // JSON-LD list items keep the url outside the car (Autoplac), offers keep it inside (Gratka)
    if (o.item && typeof o.item === "object" && !Array.isArray(o.item) && (o.item.name || o.item.title)) o = Object.assign({}, o.item, { url: o.url || o.item.url, offers: o.item.offers || o.offers });
    var off0 = o.offers && typeof o.offers === "object" ? [].concat(o.offers)[0] : null;
    var url = o.url || o.link || o.href || (off0 && off0.url) || o["@id"];
    var v = o.vehicle && typeof o.vehicle === "object" ? o.vehicle : null, tr = o.tracking && typeof o.tracking === "object" ? o.tracking : null;
    var title = o.title || o.name || (v && [v.make, v.model, v.modelVersionInput].filter(Boolean).join(" "));
    if (v) o = Object.assign({}, o, { fuelType: o.fuelType || v.fuel, vehicleTransmission: o.vehicleTransmission || v.transmission,
      mileageFromOdometer: tr && tr.mileage || v.mileageInKm, vehicleModelDate: tr && tr.firstRegistration ? String(tr.firstRegistration).slice(-4) : null });
    if (typeof url !== "string" || typeof title !== "string") return null;
    try { url = new URL(url, base).href; } catch (e) { return null; }
    if (!/^https:\/\//.test(url) || url === base) return null;
    var price = priceOf(o); if (!price) return null;
    if ((o.price && o.price.priceRaw != null) || /€|EUR/.test(JSON.stringify(o.price || "").slice(0, 200)) || (off0 && off0.priceCurrency === "EUR")) price = Math.round(price * EUR);
    if (price < 1000) return null;
    var pr = paramsOf(o);
    var loc = o.location || o.address || {};
    var city = (loc.city && (loc.city.name || loc.city)) || loc.addressLocality || loc.cityName || null;
    var th = o.thumbnail || o.image || o.photo || o.mainImage || o.images || o.photos || o.pictures;
    if (Array.isArray(th)) th = th[0];
    if (th && typeof th === "object") th = th.x2 || th.x1 || th.url || th.src || [].concat(th)[0];
    if (Array.isArray(th)) th = th[0];
    return {
      src: src, id: String((url.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/) || [])[0] || o.id || url).slice(0, 200), title: title.trim().slice(0, 160), url: url, price: price, city: typeof city === "string" ? city : null,
      region: loc.region ? (loc.region.name || loc.region) : loc.addressRegion || null, make: pick(pr, /^make$/), model: pick(pr, /^model$/),
      year: num(pick(pr, /^(year|rok|vehiclemodeldate)/)), mileage: num(pick(pr, /mil(e)?age|przebieg/)),
      fuel: pick(pr, /fuel|petrol|paliwo/), gearbox: pick(pr, /gearbox|transmission|skrzynia/),
      engine: pick(pr, /engine_capacity|enginesize|pojemnosc/), power: pick(pr, /engine_power|power|moc/), body: pick(pr, /body|nadwozie/) || (typeof o.bodyType === "string" ? o.bodyType : null),
      image: typeof th === "string" ? th : null, desc: String(o.shortDescription || o.description || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 600)
    };
  }
  function extractListings(src, html, base) {
    var cars = {}, roots = jsonBlobs(html);
    roots.forEach(function (r) {
      walk(r, function (o) {
        var c = carFrom(src, o, base);
        if (c && !cars[c.url]) cars[c.url] = c;
      });
    });
    return Object.keys(cars).map(function (k) { return cars[k]; });
  }
  // Photos and full description from a listing page
  function listingDetails(html) {
    var t = html.replace(/\\u002F/g, "/").replace(/\\\//g, "/");
    var photos = [], seen = {};
    function add(u) {
      u = String(u).replace(/&amp;/g, "&").replace(/:443\//, "/");
      if (/olxcdn\.com/.test(u)) u = u.replace(/;s=\d+x\d+.*$/, ";s=1280x960").replace(/\{width\}/, "1280").replace(/\{height\}/, "960");
      var key = u.replace(/[;?].*$/, "");
      if (!seen[key] && photos.length < 10) { seen[key] = 1; photos.push(u); }
    }
    var re = /https:\/\/[a-z0-9.-]*apollo\.olxcdn\.com[^"'\s\\<>)]+\/image[^"'\s\\<>)]*/g, m;
    while ((m = re.exec(t))) add(m[0]);
    var desc = "", specs = {}, nSpecs = 0, extra = {};
    function lv(x) {   // one spec row: {label, value} in its many shapes
      if (!x || typeof x !== "object") return null;
      var l = x.label || x.name || x.title, v = x.displayValue != null ? x.displayValue : x.value != null ? x.value : x.values;
      if (v && typeof v === "object") v = Array.isArray(v) ? v.map(function (y) { return y && (y.label || y.name || y.value) || y; }).join(", ") : v.label || v.name || v.value;
      return typeof l === "string" && v != null && typeof v !== "object" && String(v).length < 200 ? [l.trim(), String(v).trim()] : null;
    }
    jsonBlobs(html).forEach(function (r) {
      walk(r, function (o) {
        if (typeof o.description === "string" && o.description.length > desc.length) desc = o.description;
        ["details", "parameters", "params", "attributes", "specs", "technicalData", "mainFeatures"].forEach(function (k) {
          var a = o[k]; if (!Array.isArray(a) || a.length < 3) return;
          var m = {}, n = 0; a.forEach(function (x) { var p = lv(x); if (p && p[1]) { m[p[0]] = p[1]; n++; } });
          if (n > nSpecs) { specs = m; nSpecs = n; }
        });
        if (/Car|Vehicle/.test([].concat(o["@type"] || []).join(" "))) {
          [["color", "Colour"], ["numberOfDoors", "Doors"], ["vehicleEngine", "Engine"], ["bodyType", "Body"], ["vehicleIdentificationNumber", "VIN"], ["numberOfPreviousOwners", "Previous owners"], ["itemCondition", "Condition"]].forEach(function (f) {
            var v = o[f[0]]; if (v && typeof v === "object") v = v.name || v.engineDisplacement && (v.engineDisplacement.value || v.engineDisplacement) || null;
            if (v != null && typeof v !== "object") extra[f[1]] = String(v).replace(/^https?:\/\/schema\.org\//, "");
          });
        }
        if (!photos.length) [].concat(o.image || o.images || o.photos || []).forEach(function (x) {
          var u = typeof x === "string" ? x : x && (x.url || x.contentUrl || x.src);
          if (typeof u === "string" && /^https:\/\/.+\.(jpe?g|webp|png)|image/i.test(u)) add(u);
        });
      });
    });
    if (!photos.length) { var og = html.match(/property="og:image"\s+content="([^"]+)"/); if (og) add(og[1]); }
    if (!desc) { var od = html.match(/property="og:description"\s+content="([^"]+)"/); if (od) desc = od[1]; }
    if (desc.length < 300) { var hd = html.match(/<(div|section)[^>]+(?:class|id)="[^"]*(?:[dD]escription|opis)[^"]*"[^>]*>([\s\S]{40,12000}?)<\/\1>/); if (hd && hd[2].replace(/<[^>]+>/g, "").trim().length > desc.length) desc = hd[2]; }
    // Spec tables in the page itself (<dt>/<dd>, table rows of label/value cells, <li><span>label</span><span>value</span>)
    function txt(h) { return String(h).replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&sup3;/g, "³").replace(/\s+/g, " ").trim(); }
    var hs = {}, hn = 0, mm;
    function addPair(l, v) { l = txt(l).replace(/:$/, ""); v = txt(v); if (l && v && l.length <= 40 && v.length <= 80 && !/^\d+$/.test(l) && !hs[l]) { hs[l] = v; hn++; } }
    var reDl = /<dt[^>]*>([\s\S]{1,200}?)<\/dt>\s*<dd[^>]*>([\s\S]{1,400}?)<\/dd>/gi;
    while ((mm = reDl.exec(html))) addPair(mm[1], mm[2]);
    var reTr = /<tr[^>]*>([\s\S]{1,3000}?)<\/tr>/gi;
    while ((mm = reTr.exec(html))) {
      var cells = [], reTd = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi, c2;
      while ((c2 = reTd.exec(mm[1]))) cells.push(c2[1]);
      if (cells.length >= 2 && cells.length % 2 === 0) for (var ci = 0; ci < cells.length; ci += 2) addPair(cells[ci], cells[ci + 1]);
    }
    var reLi = /<li[^>]*>\s*<(span|div|p)[^>]*>([^<]{1,40})<\/\1>\s*<(span|div|p|strong|b|a)[^>]*>([\s\S]{1,200}?)<\/\3>\s*<\/li>/gi;
    while ((mm = reLi.exec(html))) addPair(mm[2], mm[4]);
    if (hn >= 3 && hn > nSpecs) specs = hs;
    Object.keys(extra).forEach(function (k) { if (!specs[k]) specs[k] = extra[k]; });
    desc = desc.replace(/<br\s*\/?>|<\/p>|<\/li>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
    var PV = window.AutoPrivacy;   // no seller phone numbers, e-mails or name/contact rows are kept (privacy.js)
    return { photos: photos.slice(0, 10), desc: PV ? PV.text(desc.slice(0, 6000)) : desc.slice(0, 6000), specs: PV ? PV.specs(specs) : specs };
  }


  // ---- VIN, plate and first registration from the listing; the VIN decoded offline (maker, country, model year) ----
  var WMI = { WVW: "Volkswagen", WVG: "Volkswagen", WV1: "Volkswagen", WV2: "Volkswagen", "1VW": "Volkswagen", "3VW": "Volkswagen", WAU: "Audi", WA1: "Audi", WUA: "Audi", TRU: "Audi",
    TMB: "Skoda", VSS: "Seat", WBA: "BMW", WBS: "BMW", WBY: "BMW", "5UX": "BMW", "5YM": "BMW", WMW: "Mini", WDD: "Mercedes-Benz", WDB: "Mercedes-Benz", WDC: "Mercedes-Benz", W1K: "Mercedes-Benz", W1N: "Mercedes-Benz", W1V: "Mercedes-Benz", "4JG": "Mercedes-Benz", "55S": "Mercedes-Benz",
    WP0: "Porsche", WP1: "Porsche", WF0: "Ford", "1FA": "Ford", "1FM": "Ford", "1FT": "Ford", "3FA": "Ford", W0L: "Opel", W0V: "Opel", VF1: "Renault", VF3: "Peugeot", VF7: "Citroen", VR3: "Peugeot", VR7: "Citroen", VR1: "DS",
    ZFA: "Fiat", ZFF: "Ferrari", ZAR: "Alfa Romeo", ZAA: "Alfa Romeo", ZCF: "Iveco", "1C4": "Jeep", "1J4": "Jeep", "1J8": "Jeep", ZAC: "Jeep", JT: "Toyota", SB1: "Toyota", VNK: "Toyota", NMT: "Toyota", "4T1": "Toyota", "5TD": "Toyota", JTH: "Lexus", "2T2": "Lexus",
    JHM: "Honda", SHH: "Honda", SHS: "Honda", "1HG": "Honda", "2HG": "Honda", JMZ: "Mazda", JM1: "Mazda", JN1: "Nissan", SJN: "Nissan", VSK: "Nissan", "1N4": "Nissan", "5N1": "Nissan", JMB: "Mitsubishi", JA3: "Mitsubishi", JS: "Suzuki", TSM: "Suzuki",
    KMH: "Hyundai", TMA: "Hyundai", NLH: "Hyundai", "5NP": "Hyundai", KNA: "Kia", KND: "Kia", U5Y: "Kia", "5XY": "Kia", YV1: "Volvo", YV4: "Volvo", LYV: "Volvo", YS3: "Saab", SAL: "Land Rover", SAJ: "Jaguar", UU1: "Dacia", VGA: "Dacia",
    "5YJ": "Tesla", LRW: "Tesla", XP7: "Tesla", JF1: "Subaru", JF2: "Subaru", "4S4": "Subaru", "1G1": "Chevrolet", "1GN": "Chevrolet", KL1: "Chevrolet", "2C3": "Dodge", "1C3": "Chrysler", "2C4": "Chrysler", "1LN": "Lincoln", "1G6": "Cadillac" };
  // makers whose 10th character reliably is the model year (European Mercedes, Renault, Peugeot etc. don't use it)
  var YEAR_OK = /^(Volkswagen|Audi|Skoda|Seat|BMW|Mini|Porsche|Ford|Toyota|Lexus|Honda|Hyundai|Kia|Volvo|Tesla|Subaru|Nissan|Mazda|Jeep|Chevrolet|Dodge|Chrysler|Lincoln|Cadillac)$/;
  var CY = { W: "Germany", S: "United Kingdom", V: "France or Spain", Z: "Italy", T: "Czechia, Hungary or Switzerland", U: "Romania or Slovakia", Y: "Sweden or Finland", X: "Russia or the Netherlands", J: "Japan", K: "South Korea", L: "China", N: "Turkey", "1": "USA", "4": "USA", "5": "USA", "2": "Canada", "3": "Mexico" };
  var YC = "ABCDEFGHJKLMNPRSTVWXY123456789";
  function vinInfo(c) {
    var sp = c.specs || {}, out = { vin: null, plate: null, firstReg: null, bad: null };
    Object.keys(sp).forEach(function (k) {
      var key = norm(k), v = String(sp[k] || "").trim();
      if (/\bvin\b|numer vin|nr vin/.test(key)) out.vin = v.toUpperCase().replace(/[\s-]/g, "");
      else if (/rejestracyjn|registration (number|plate)|licen[cs]e plate|tablic/.test(key) && !/data|date|kraj|country/.test(key)) out.plate = v.toUpperCase().replace(/\s+/g, "");
      else if (/pierwszej rejestracji|first registration|erstzulassung/.test(key)) out.firstReg = v;
    });
    if (!out.vin) { var m = String(c.descr || c.desc || "").toUpperCase().match(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-HJ-NPR-Z0-9]{17}\b/); if (m) out.vin = m[0]; }
    if (!out.vin) return out;
    var v = out.vin;
    if (v.length !== 17) { out.bad = "is " + v.length + " characters long instead of 17"; return out; }
    if (/[IOQ]/.test(v)) { out.bad = "contains the letters I, O or Q, which a real VIN never has"; return out; }
    if (/^[1-5]/.test(v)) {   // North American VINs carry a check digit
      var map = "0123456789.ABCDEFGH..JKLMN.P.R..STUVWXYZ", w = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2], sum = 0;
      for (var i = 0; i < 17; i++) { var ch = v[i], n = /\d/.test(ch) ? +ch : (map.indexOf(ch) % 10); sum += n * w[i]; }
      var cd = sum % 11 === 10 ? "X" : String(sum % 11); if (v[8] !== cd) out.bad = "fails the check-digit test (typo or fake)";
    }
    out.maker = WMI[v.slice(0, 3)] || WMI[v.slice(0, 2)] || null;
    out.country = CY[v[0]] || null;
    var yi = YC.indexOf(v[9]);
    if (yi >= 0 && out.maker && YEAR_OK.test(out.maker)) {
      var y1 = 1980 + yi, y2 = y1 + 30, cur = new Date().getFullYear() + 1, want = c.year || cur;
      out.vinYear = y2 > cur ? y1 : Math.abs(y2 - want) <= Math.abs(y1 - want) ? y2 : y1;
    }
    return out;
  }
  var BRANDS = { Volkswagen: /\bvolkswagen\b|\bvw\b/, Audi: /\baudi\b/, Skoda: /\bskoda\b/, Seat: /\bseat\b|\bcupra\b/, BMW: /\bbmw\b/, "Mercedes-Benz": /mercedes|\bbenz\b/, Opel: /\bopel\b/, Ford: /\bford\b/,
    Toyota: /\btoyota\b/, Lexus: /\blexus\b/, Honda: /\bhonda\b/, Mazda: /\bmazda\b/, Nissan: /\bnissan\b/, Hyundai: /\bhyundai\b/, Kia: /\bkia\b/, Volvo: /\bvolvo\b/, Renault: /\brenault\b/, Dacia: /\bdacia\b/,
    Peugeot: /\bpeugeot\b/, Citroen: /\bcitroen\b/, Fiat: /\bfiat\b/, Porsche: /\bporsche\b/, Mitsubishi: /\bmitsubishi\b/, Suzuki: /\bsuzuki\b/, Subaru: /\bsubaru\b/, Tesla: /\btesla\b/, Jeep: /\bjeep\b/, Mini: /\bmini\b/ };
  var BRAND_OK = { Volkswagen: /volkswagen|\bvw\b|seat|skoda|audi|cupra/, Audi: /audi|volkswagen|\bvw\b/, Skoda: /skoda|volkswagen|\bvw\b/, Seat: /seat|cupra|volkswagen|\bvw\b/, BMW: /bmw|mini/, Mini: /mini|bmw/,
    Toyota: /toyota|lexus|suzuki/, Lexus: /lexus|toyota/, Opel: /opel|chevrolet|vauxhall/, Renault: /renault|dacia|nissan|mercedes/, Dacia: /dacia|renault/, Nissan: /nissan|renault|infiniti/,
    Peugeot: /peugeot|citroen|\bds\b|opel|toyota/, Citroen: /citroen|peugeot|\bds\b|toyota/, Fiat: /fiat|abarth|lancia|jeep|alfa/, Jeep: /jeep|fiat/, Hyundai: /hyundai|kia/, Kia: /kia|hyundai/, Ford: /ford|mazda|volvo/, Mazda: /mazda|ford/, Suzuki: /suzuki|toyota/ };
  function vinFlags(c, vi) {
    var f = []; if (!vi.vin) return f;
    if (vi.bad) { f.push("The VIN in the listing " + vi.bad); return f; }
    // flag only when the title clearly names ANOTHER brand (titles often give just the model)
    var t = norm(c.title + " " + (c.make || "")), mine = BRAND_OK[vi.maker] || BRANDS[vi.maker] || new RegExp("\\b" + norm(vi.maker || "-") + "\\b");
    var other = vi.maker && !mine.test(t) && Object.keys(BRANDS).filter(function (b) { return b !== vi.maker && BRANDS[b].test(t); })[0];
    if (other) f.push("The VIN belongs to a " + vi.maker + ", but the listing says " + other);
    if (vi.vinYear && c.year && Math.abs(vi.vinYear - c.year) > 1) f.push("The VIN says model year " + vi.vinYear + ", the listing says " + c.year);
    return f;
  }

  // ---- condition (new / used / repaired / damaged) and red flags, from the title, the site's specs and the description ----
  var DAMAGED = /uszkodzon|do naprawy|rozbit|na cz[eę][sś]ci|nie ?odpala|zatarty|niesprawn|zalan|po po[zż]arze|spalon|\bdamaged\b|salvage/,
      REPAIRED = /powypadk|po wypadku|po kolizji|po st[lł]uczce|po szkodzie|po dzwonie|naprawian|po naprawie|wymienion\w* (b[lł]otnik|drzwi|mask|pas|zderzak|maska)|szpachl|accident/,
      PAINT = /lakierowan|malowan|po lakierniku|grubo[sś][cć] lakieru/,
      CLEAN = /bezwypadk|nieuszkodzon|nie ?by[lł] bity|bez wypadk|nie ?malowan|orygina\w* lakier|w oryginale|no accident|accident.?free/;
  function inspect(c) {
    var sp = c.specs || {}, spec = Object.keys(sp).map(function (k) { return norm(k) + ": " + norm(sp[k]); }).join("\n");
    var title = norm(c.title), desc = norm(c.descr || c.desc || ""), all = title + "\n" + spec + "\n" + desc;
    var cond = "used", flags = [];
    var specSaysDamaged = /(uszkodzon\w*|stan techniczny|damaged|stan)\s*:\s*(tak|uszkodzon|yes|damaged)/.test(spec);
    var specSaysClean = /(uszkodzon\w*|damaged)\s*:\s*(nie|no)\b|stan techniczny: nieuszkodzon|bezwypadkowy\s*:\s*(tak|yes)/.test(spec);
    if (/stan\s*:\s*now|condition\s*:\s*new|(typ ogloszenia|offer type)\s*:\s*now/.test(spec)) cond = "new";
    if (REPAIRED.test(title + "\n" + spec + "\n" + desc.replace(CLEAN, ""))) cond = "repaired";
    if (specSaysDamaged || DAMAGED.test(title) || DAMAGED.test(desc.replace(/nieuszkodzon\w*|nie (jest |byl )?uszkodzon\w*/g, ""))) cond = "damaged";
    var claimsClean = specSaysClean || CLEAN.test(all);
    if (specSaysClean && DAMAGED.test(title)) flags.push("Site says not damaged, but the title says otherwise");
    else if (claimsClean && (cond === "damaged" || cond === "repaired")) flags.push("Says accident-free, but the listing also mentions damage or repairs");
    else if (claimsClean && PAINT.test(desc.replace(/nie ?malowan\w*|nie ?lakierowan\w*/g, ""))) flags.push("Says accident-free, but mentions repainted parts");
    if (/sprowadzon\w* z (usa|stan|ameryki|kanady)|\busa\b|copart|iaai/.test(all)) flags.push("Imported from the USA: these are often insurance write-offs, check the VIN history");
    var age = c.year ? new Date().getFullYear() - c.year : 0;
    if (c.mileage && age >= 8 && c.mileage / age < 5000) flags.push("Very low mileage for its age (" + Math.round(c.mileage / age).toLocaleString("pl-PL") + " km a year): possible rolled-back odometer");
    if (/anglik|kierownic\w* po prawej|\buk\b.*prawostronn/.test(all)) flags.push("Right-hand drive (UK car)");
    flags = flags.concat(vinFlags(c, vinInfo(c)));
    return { cond: cond, flags: flags };
  }

  // ---- fuel use the listing states (site specs, or the seller's description), l/100 km ----
  function fuelUse(c) {
    if (c.fuel === "electric" || /elektr|electric/.test(norm(c.fuel))) return null;
    var sp = c.specs || {}, comb = null, vals = [];
    function nums(t) { var out = []; String(t).replace(/(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:l\b|litr\w*)?\s*(?:\/|na)?\s*(?:100\s*km)?/g, function (m, n) { var v = parseFloat(n.replace(",", ".")); if (v >= 2.5 && v <= 25) out.push(v); }); return out; }
    Object.keys(sp).forEach(function (k) {
      var key = norm(k); if (!/spalani|zuzycie paliwa|fuel consumption|consumption|verbrauch/.test(key) || /co2|emisj|kwh|prad/.test(key)) return;
      var v = nums(sp[k]); if (!v.length) return;
      if (/miesz|komb|combined|sredni/.test(key + " " + norm(sp[k]))) comb = v[0]; else vals.push(v[0]);
    });
    if (comb == null && !vals.length) {
      var d = norm(c.descr || c.desc || "");
      var add = function (m, a, b) { var x = parseFloat(a.replace(",", ".")), y = b ? parseFloat(b.replace(",", ".")) : x; vals.push(y > x && y - x < 5 ? (x + y) / 2 : x); };   // "7-8 l" = 7.5
      d.replace(/(\d{1,2}(?:[.,]\d)?)\s*(?:-\s*(\d{1,2}(?:[.,]\d)?)\s*)?(?:l|litr\w*)\s*(?:\/|na)\s*100\s*km/g, add);
      if (!vals.length) d.replace(/\b(?:spala\w*|pali|spalanie\w*|zuzycie paliwa|zuzywa)\b\D{0,30}?(\d{1,2}(?:[.,]\d)?)\s*(?:-\s*(\d{1,2}(?:[.,]\d)?)\s*)?(?:l\b|litr)/g, add);
      vals = vals.filter(function (v) { return v >= 2.5 && v <= 25; });
    }
    var v = comb != null ? comb : vals.length ? vals.reduce(function (a, b) { return a + b; }, 0) / vals.length : null;
    return v == null ? null : Math.round(v * 10) / 10;
  }

  // The page (desktop app) uses the same readers to open a listing itself; everything below runs only on the server
  // For AI verdicts made in the desktop app (other users, their own Claude / ChatGPT / Gemini): same facts + prompt as the server
  function carHit(car, L) {
    var hit = { name: car.title + (car.year ? " (" + car.year + ")" : ""), price: car.price, city: car.city, url: car.url, year: car.year, mileage: car.mileage,
      fuel: car.fuel, gearbox: car.gearbox, engine: car.engine, power: car.power, body: car.body, photos: car.photos || [], fullDesc: car.descr || "", flags: car.flags || [] };
    if (L && Q) hit.fullDesc = "IMPORT: this car is in " + Q.ABROAD[L.country] + " (price converted to zł). Registered in Poland it costs about " + L.total + " zł (akcyza " + L.excise + ", transport " + L.transport + ", fees " + L.fees + "). Judge it on that total vs Polish prices, and mention import risks (history, mileage records, docs).\n\n" + hit.fullDesc;
    return hit;
  }
  function carPrompt(hit, criteria, lang) {
    var facts = [hit.year && "year " + hit.year, hit.mileage && hit.mileage + " km", hit.fuel, hit.gearbox, hit.engine && "engine " + hit.engine, hit.power && "power " + hit.power, hit.body].filter(Boolean).join(", ");
    var pl = lang === "pl";
    return "You are an experienced used-car inspector helping a buyer in Poland. Plain text, " + (pl ? "Polish (but keep the first word BUY, MAYBE or SKIP and the headers \"Details:\" and \"Ask the seller:\" in English)" : "English") + ", no markdown except \"- \" bullets. Don't claim a defect you can't clearly see; say \"looks like\" when unsure.\n" +
      "Answer in exactly this shape:\n" +
      "Line 1: BUY, MAYBE or SKIP, then one short sentence why (max 200 characters). If MAYBE but the buyer should look at it now (rare, strong deal), start with \"MAYBE (worth a look)\".\n" +
      "Blank line, then \"Details:\" and 4-8 short lines starting with \"- \": price vs typical Polish market price for this model, year, mileage and engine; known weak points of this engine/gearbox/model year; what each photo shows (say photo numbers: rust, paint or panel-gap differences, dents, tyres, interior wear vs the mileage, dashboard warning lights, odometer matching the stated mileage, stock or mismatched photos); red flags (import without docs, \"anglik\", too cheap = scam, deposit requests, damaged, no service history, mileage that looks rolled back); and a fair offer price in zl.\n" +
      "If anything suggests damage or repairs the seller doesn't admit (listing says accident-free but photos or text say otherwise, repainted panels, uneven gaps, airbag light, salvage import), make the first Details line \"- 🚩 RED FLAG: \" plus what and why (say \"might be\" when it's only from a photo).\n" +
      "Blank line, then \"Ask the seller:\" and one short message in Polish starting \"Dzień dobry,\" asking only what the listing doesn't answer, always including the VIN, registration number and first registration date (to check on historiapojazdu.gov.pl). No price offer in it.\n" +
      "Buyer wants: " + criteria + "\nListing: " + hit.name + "\nPrice: " + hit.price + " zl" + (hit.city ? " in " + hit.city : "") + "\nFacts: " + (facts || "see description") +
      "\nDescription: " + String(hit.fullDesc || "").slice(0, 6000) + "\nAutomatic checks flagged: " + ((hit.flags || []).join("; ") || "nothing") + "\nLink: " + hit.url + "\n";
  }
  window.AutoParse = { listingDetails: listingDetails, extractListings: extractListings, inspect: inspect, fuelUse: fuelUse, vinInfo: vinInfo, carHit: carHit, carPrompt: carPrompt };
  if (!B || B.platform !== "server") return;

  // home server only: a copy of everything goes to its own disk archive (server/archive.mjs); never breaks the crawl
  function arch(kind, d) { if (B && B.archive) try { B.archive(kind, d); } catch (e) {} }
  // ---- one car -> one row in "cars" ----
  function row(c) {
    var r = { user_id: window.DB.uid, key: c.id, src: c.src, title: String(c.title).slice(0, 160), make: c.make || null, model: c.model || null,
      price: num(c.price), year: num(c.year), mileage: num(c.mileage), fuel: fuelCode(c.fuel), gearbox: gearCode(c.gearbox), body: bodyCode(c.body),
      engine_cc: ccOf(c.engine), power_hp: hpOf(c.power),
      engine: c.engine ? String(c.engine).slice(0, 30) : null, power: c.power ? String(c.power).slice(0, 30) : null,
      city: c.city || null, region: regionName(c.region), url: c.url, image: c.image || null, last_seen: nowIso() };
    if (c.specs) r.specs = window.AutoPrivacy ? window.AutoPrivacy.specs(c.specs) : c.specs;
    var ins = inspect(c); r.cond = ins.cond; r.flags = ins.flags;
    r.l100_listed = fuelUse({ fuel: r.fuel, specs: c.specs, desc: c.desc });
    return r;
  }
  var OLD_COLS = ["key,price,price_was,price_at,cond,flags,l100_listed", "key,price,price_was,price_at,cond,flags", "key,price"], oldCols = 0, noPriceCols = false, noFresh = false, RANK = { new: 1, used: 1, repaired: 2, damaged: 3 };
  async function save(cars, fresh) {
    var byKey = {};   // a page can list the same car twice (promoted + normal): one row per car
    cars.forEach(function (c) { if (c && c.price && c.url && c.title) byKey[c.id] = c; });
    var rows = Object.keys(byKey).map(function (k) { var r = row(byKey[k]); if (!noFresh) r.fresh = !!fresh; return r; });
    if (!rows.length) return 0;
    var keys = rows.map(function (r) { return r.key; });
    var old;   // older databases miss newer columns: fall back step by step
    for (;;) { old = await sb.from("cars").select(OLD_COLS[oldCols]).in("key", keys); if (!old.error || !/column|does not exist/.test(old.error.message || "") || oldCols >= OLD_COLS.length - 1) break; oldCols++; }
    noPriceCols = oldCols >= 2;
    if (oldCols >= 1) rows.forEach(function (r) { delete r.l100_listed; });
    var known = {}; (old.data || []).forEach(function (x) { known[x.key] = x; });
    // price changes: keep the previous price so the page can show "was 32 000 zł" (every row carries the columns, so none get blanked)
    if (!noPriceCols) rows.forEach(function (r) {
      var o = known[r.key];
      if (o && o.price && r.price && o.price !== r.price) { r.price_was = o.price; r.price_at = nowIso(); }
      else { r.price_was = o ? o.price_was : null; r.price_at = o ? o.price_at : null; }
    });
    // the list page has no description: keep the condition and red flags already found in the full listing
    rows.forEach(function (r) {
      var o = known[r.key]; if (!o || !o.cond) return;
      if (r.cond === "used" || (RANK[o.cond] || 0) > (RANK[r.cond] || 0)) r.cond = o.cond;
      if (o.flags && o.flags.length) r.flags = o.flags.concat((r.flags || []).filter(function (f) { return o.flags.indexOf(f) < 0; }));
    });
    rows.forEach(function (r) { var o = known[r.key]; if ("l100_listed" in r && r.l100_listed == null && o && o.l100_listed != null) r.l100_listed = o.l100_listed; });
    // .select: the archive's search (server/archive.mjs) also needs what the database works out itself (place, fuel-use estimate, model, relisting)
    var DER = "key,seg,lat,lon,geo_q,l100,relist,fair,deal,deal_n";
    var up = await sb.from("cars").upsert(rows, { onConflict: "user_id,key" }).select(DER);
    if (up.error && /cars\.(seg|lat|lon|geo_q|l100|relist|fair|deal|deal_n)\b/.test(up.error.message || "")) up = await sb.from("cars").upsert(rows, { onConflict: "user_id,key" });
    if (up.error && /fresh/.test(up.error.message || "")) { noFresh = true; rows.forEach(function (r) { delete r.fresh; }); up = await sb.from("cars").upsert(rows, { onConflict: "user_id,key" }); }
    if (up.error && /cond|flags|price_was|price_at|column/.test(up.error.message || "")) {   // newer columns not added yet (supabase/auto.sql): save without them
      rows.forEach(function (r) { delete r.cond; delete r.flags; delete r.price_was; delete r.price_at; delete r.l100_listed; });
      noPriceCols = true; oldCols = OLD_COLS.length - 1;
      up = await sb.from("cars").upsert(rows, { onConflict: "user_id,key" });
    }
    must(up);
    var der = {}; (up.data || []).forEach(function (d) { der[d.key] = d; });
    arch("seen", rows.map(function (r) { return der[r.key] ? Object.assign({}, der[r.key], r) : r; }));
    return rows.filter(function (r) { return !known[r.key]; }).length;   // how many were new
  }

  // ---- sources: one page of listings each ----
  async function getPage(url) {
    var r = await B.fetchText(url);
    if (blocked(r)) throw new Error("the site blocked the check");
    if (r.status >= 400) throw new Error("HTTP " + r.status);
    return r.text;
  }
  async function olxPage(band, offset) {
    var url = "https://www.olx.pl/api/v1/offers/?offset=" + offset + "&limit=50&category_id=84&sort_by=created_at:desc" +
      (band ? "&filter_float_price:from=" + band[0] + "&filter_float_price:to=" + band[1] : "");
    var data = JSON.parse(await getPage(url)).data || [];
    return data.map(function (o) {
      var pr = {}; (o.params || []).forEach(function (p) { pr[p.key] = p.value ? (p.value.label || p.value.key || p.value.value) : ""; });
      var pp = (o.params || []).find(function (p) { return p.key === "price"; });
      if (!pick(pr, /^year$|mil(e)?age/)) return null;   // not a car
      var ph = (o.photos || [])[0], specs = {};
      (o.params || []).forEach(function (p) { if (p.key !== "price" && p.name && p.value && (p.value.label || p.value.key)) specs[p.name] = String(p.value.label || p.value.key); });
      return { src: "OLX", id: "olx:" + o.id, title: o.title, url: o.url, price: pp && pp.value ? pp.value.value : null,
        city: o.location && o.location.city ? o.location.city.name : null, region: o.location && o.location.region ? o.location.region.name : null,
        model: pr.model || null, year: pick(pr, /^year$/), mileage: pick(pr, /mil(e)?age/), fuel: pick(pr, /petrol|fuel/), gearbox: pick(pr, /transmission|gearbox/),
        engine: pick(pr, /enginesize|engine_capacity/), power: pick(pr, /enginepower|engine_power/), body: pick(pr, /car_body|body/),
        specs: specs, image: ph ? ph.link.replace("{width}", "640").replace("{height}", "480").replace(":443/", "/") : null };
    }).filter(Boolean);
  }
  async function otoPage(band, page) {
    var url = "https://www.otomoto.pl/osobowe?search%5Border%5D=created_at_first%3Adesc" + (page > 1 ? "&page=" + page : "") +
      (band ? "&search%5Bfilter_float_price%3Afrom%5D=" + band[0] + "&search%5Bfilter_float_price%3Ato%5D=" + band[1] : "");
    return extractListings("Otomoto", await getPage(url), url).filter(function (c) { return /otomoto\.pl\/.*oferta/.test(c.url); })
      .map(function (c) { c.id = "otomoto:" + c.id; return c; });
  }
  // Other sites: a search results page, read with the same generic reader (JSON-LD / page data)
  var SITES = {
    Autoplac: { url: function (p) { return "https://autoplac.pl/oferty/samochody-osobowe" + (p > 1 ? "?p=" + p : ""); }, max: 400 },
    Gratka: { url: function (p) { return "https://motogratka.pl/motoryzacja/osobowe" + (p > 1 ? "?page=" + p : ""); }, max: 400 },
    Sprzedajemy: { url: function (p) { return "https://sprzedajemy.pl/motoryzacja/samochody-osobowe" + (p > 1 ? "?offset=" + (p - 1) * 30 : ""); }, max: 300 },
    // (AutoScout24 has no "cars in Poland" search: cy=PL returns 0 results plus filler cars from abroad, so it's only read per country below)
    // classifieds abroad (mostly private sellers): their own readers below; cc = country (landed cost, "Where the car is")
    "Marktplaats NL": { cc: "NL", lane: "marktplaats", page: function (p) { return hzPage("Marktplaats NL", p); }, max: 200 },
    "2dehands BE": { cc: "BE", lane: "2dehands", page: function (p) { return hzPage("2dehands BE", p); }, max: 200 },
    "willhaben AT": { cc: "AT", lane: "willhaben", page: function (p) { return whPage(p); }, max: 200 }
  };
  // ---- Marktplaats (NL) and 2dehands (BE): one platform, the listings sit in the page's __NEXT_DATA__ ----
  function nextData(html) { var m = String(html).match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/); try { return m ? JSON.parse(m[1]) : null; } catch (e) { return null; } }
  var HZ = { "Marktplaats NL": { host: "https://www.marktplaats.nl", id: "mp" }, "2dehands BE": { host: "https://www.2dehands.be", id: "2dh" } };
  function digits(v) { var t = String(v == null ? "" : v).replace(/\D/g, ""); return t ? +t : null; }   // "85.000 km" -> 85000
  async function hzPage(name, p) {
    var S = HZ[name], url = S.host + "/l/auto-s/" + (p > 1 ? "p/" + p + "/" : ""), d = nextData(await getPage(url));
    var R = d && d.props && d.props.pageProps && d.props.pageProps.searchRequestAndResponse;
    if (!R || !Array.isArray(R.listings)) throw new Error("no listings in the page (layout changed?)");
    return R.listings.map(function (l) {
      var a = {}; (l.attributes || []).concat(l.extendedAttributes || []).forEach(function (x) { if (x && x.key && x.value != null) a[x.key] = String(x.value); });
      var pi = l.priceInfo || {}, eur = (pi.priceCents || 0) / 100;
      if (eur < 300 || /SEE_DESCRIPTION|ON_REQUEST|RESERVED|EXCHANGE|FREE|NOTK/.test(pi.priceType || "") || !l.vipUrl) return null;
      var specs = {}; Object.keys(a).forEach(function (k) { if (a[k].length < 80) specs[k] = a[k]; });
      var ph = (l.pictures || [])[0] || {};
      return { src: name, id: S.id + ":" + l.itemId, title: l.title, url: S.host + l.vipUrl, price: Math.round(eur * EUR), city: l.location && l.location.cityName || null, region: null,
        make: pick(a, /^(brand|make|merk)$/i), model: pick(a, /^model$/i), year: num(pick(a, /constructionyear|^year$|bouwjaar/i)), mileage: digits(pick(a, /mileage|kilometer|kmstand/i)),
        fuel: pick(a, /fuel|brandstof/i), gearbox: pick(a, /transmission|gear|transmissie/i), power: pick(a, /power|vermogen/i), engine: pick(a, /enginecapacity|engine_size|cilinderinhoud/i), body: pick(a, /body|carrosserie/i),
        specs: specs, image: ph.largeUrl || ph.mediumUrl || ph.url || null };
    }).filter(function (c) { return c && c.title; });
  }
  // ---- willhaben (AT): listings in __NEXT_DATA__ (searchResult.advertSummaryList), key facts in dmpParameters ----
  async function whPage(p) {
    var url = "https://www.willhaben.at/iad/gebrauchtwagen/auto/gebrauchtwagenboerse?rows=30" + (p > 1 ? "&page=" + p : ""), d = nextData(await getPage(url));
    var A = d && d.props && d.props.pageProps && d.props.pageProps.searchResult && d.props.pageProps.searchResult.advertSummaryList;
    if (!A || !Array.isArray(A.advertSummary)) throw new Error("no listings in the page (layout changed?)");
    var first = function (v) { return Array.isArray(v) ? v[0] : v; };
    return A.advertSummary.map(function (o) {
      var m = o.dmpParameters || {}, at = {}; ((o.attributes || {}).attribute || []).forEach(function (x) { if (x && x.name && x.values) at[x.name] = x.values[0]; });
      var eur = num(m.price || at.PRICE), seo = at.SEO_URL, img = ((o.advertImageList || {}).advertImage || [])[0] || {};
      if (!eur || eur < 300) return null;
      var specs = {}; Object.keys(at).forEach(function (k) { if (!/HEADING|DESCRIPTION|BODY_DYN|SEO_URL|IMAGE|URL|ADDRESS/i.test(k) && String(at[k]).length < 80) specs[k] = String(at[k]); });
      return { src: "willhaben AT", id: "wh:" + o.id, title: first(m.heading) || at.HEADING || o.description, url: seo ? "https://www.willhaben.at/iad/" + String(seo).replace(/^\//, "") : "https://www.willhaben.at/iad/object?adId=" + o.id,
        price: Math.round(eur * EUR), city: first(m.city) || at.LOCATION || null, region: null, make: first(m.make), model: first(m.model), year: num(m.registrationfirstyear || at.YEAR_MODEL),
        mileage: digits(m.mileage || at.MILEAGE), fuel: first(m.fuel), gearbox: first(m.transmission), power: m.effect ? m.effect + " PS" : null, specs: specs,
        image: img.mainImageUrl || img.referenceImageUrl || null };
    }).filter(function (c) { return c && c.title; });
  }
  async function sitePage(name, p) {
    if (SITES[name].page) return SITES[name].page(p);
    var url = SITES[name].url(p), host = new URL(url).hostname.replace(/^www\./, "");
    return extractListings(name, await getPage(url), url).filter(function (c) { return new URL(c.url).hostname.replace(/^www\./, "") === host && c.url !== url; })
      .map(function (c) { c.id = name.toLowerCase() + ":" + (/^[0-9a-f-]{6,}$|^\d+$/i.test(c.id) ? c.id : c.url.replace(/^https:\/\/[^/]+/, "").replace(/[?#].*$/, "")); return c; });
  }
  // Cars abroad (AutoScout24 per country; Marktplaats NL, 2dehands BE, willhaben AT have own readers in SITES), newest first, walked through price bands (AutoScout24 shows max 20 pages per search)
  var AS_CY = { DE: "D", AT: "A", NL: "NL", BE: "B" };
  async function abroadPage(cc, band, p) {
    var url = "https://www.autoscout24.pl/lst?sort=age&desc=1&atype=C&cy=" + AS_CY[cc] + (p > 1 ? "&page=" + p : "") +
      (band ? "&pricefrom=" + Math.floor(band[0] / EUR) + "&priceto=" + Math.ceil(band[1] / EUR) : "");
    return extractListings("AutoScout24 " + cc, await getPage(url), url).filter(function (c) { return /autoscout24\./.test(c.url) && c.url !== url; })
      .map(function (c) { c.id = "autoscout24:" + (/^[0-9a-f-]{6,}$|^\d+$/i.test(c.id) ? c.id : c.url.replace(/^https:\/\/[^/]+/, "").replace(/[?#].*$/, "")); return c; });
  }
  if (window.AutoParse) window.AutoParse.sitePage = sitePage;   // tests (tools/auto-test)
  async function linkPage(link) {
    var host = new URL(link).hostname.replace(/^www\./, "");
    return extractListings(host, await getPage(link), link).map(function (c) { c.id = host + ":" + c.id; return c; });
  }

  // ---- crawl: newest listings every round, plus a slow walk through all price bands (fills the database over ~1-2 days) ----
  var BANDS = [[0, 5000], [5000, 10000], [10000, 15000], [15000, 20000], [20000, 25000], [25000, 30000], [30000, 40000], [40000, 50000],
    [50000, 70000], [70000, 100000], [100000, 150000], [150000, 250000], [250000, 100000000]];
  var st = null;
  // ---- what to read: one "step" = one page; each site is its own lane (AutoScout24 PL + abroad share one, same host) ----
  async function plan() {
    if (!st) st = (await window.DB.getSetting("autoCrawl").catch(function () { return null; })) || {};
    st.src = st.src || {}; st.pause = st.pause || {};
    delete st.src.AutoScout24; if (st.pg) delete st.pg.AutoScout24;   // the old "AutoScout24 in Poland" source (removed: it only found cars abroad)
    var tabs = (await window.DB.getSetting("autoTabs").catch(function () { return null; })) || [];
    var cfg = (await window.DB.getSetting("autoCrawlCfg").catch(function () { return null; })) || {};
    var maxPrice = cfg.maxPrice || Math.max.apply(null, [100000].concat(tabs.map(function (t) { return (t.f && t.f.max) || 0; })));
    var bands = BANDS.filter(function (b) { return b[0] < maxPrice; }); NB = bands.length;
    if (!st.eurAt || Date.now() - new Date(st.eurAt) > 12 * 3600e3) {   // today's euro rate from NBP (prices abroad are in euro)
      try { var nb = JSON.parse((await B.fetchText("https://api.nbp.pl/api/exchangerates/rates/a/eur/?format=json")).text); var mid = nb.rates[0].mid; if (mid > 3 && mid < 6) { st.eur = mid; st.eurAt = nowIso(); } } catch (e) {}
    }
    if (st.eur) EUR = st.eur;
    var steps = [];
    steps.push({ s: "OTOMOTO", lane: "otomoto", run: function () { return otoPage(null, 1); } });
    steps.push({ s: "OTOMOTO", lane: "otomoto", back: "oto", run: function () {
      var p = st.oto || (st.oto = { b: 0, page: 1 }); if (p.b >= bands.length) { p.b = 0; p.page = 1; p.laps = (p.laps || 0) + 1; }
      return otoPage(bands[p.b], p.page);
    } });
    steps.push({ s: "OLX", lane: "olx", run: function () { return olxPage(null, 0); } });
    steps.push({ s: "OLX", lane: "olx", back: "olx", run: function () {
      var p = st.olx || (st.olx = { b: 0, off: 0 }); if (p.b >= bands.length) { p.b = 0; p.off = 0; p.laps = (p.laps || 0) + 1; }
      return olxPage(bands[p.b], p.off);
    } });
    var abroadOn = Array.isArray(cfg.abroad) ? cfg.abroad : ["DE", "AT", "NL", "BE"];
    Object.keys(SITES).forEach(function (name) {
      if (SITES[name].cc && abroadOn.indexOf(SITES[name].cc) < 0) return;
      var lane = SITES[name].lane || name.toLowerCase();
      steps.push({ s: name, lane: lane, run: function () { return sitePage(name, 1); } });
      steps.push({ s: name, lane: lane, back: name, run: function () { var p = st.pg || (st.pg = {}); p[name] = p[name] || 2; return sitePage(name, p[name]); } });
    });
    (Array.isArray(cfg.abroad) ? cfg.abroad : Object.keys(AS_CY)).filter(function (cc) { return AS_CY[cc]; }).forEach(function (cc) {
      var name = "AutoScout24 " + cc;
      steps.push({ s: name, lane: "autoscout24", run: function () { return abroadPage(cc, null, 1); } });
      steps.push({ s: name, lane: "autoscout24", back: "ab:" + cc, run: function () {
        var a = st.ab || (st.ab = {}), p = a[cc] || (a[cc] = { b: 0, page: 1 }); if (p.b >= bands.length) { p.b = 0; p.page = 1; }
        return abroadPage(cc, bands[p.b], p.page);
      } });
    });
    String(cfg.links || "").split(/\s+/).filter(function (l) { return /^https:\/\//.test(l); }).slice(0, 10).forEach(function (l) {
      steps.push({ s: new URL(l).hostname.replace(/^www\./, ""), lane: "links", run: function () { return linkPage(l); } });
    });
    return { steps: steps, tabs: tabs };
  }
  // One page: read, save, move the backfill pointer. A block (403/429/captcha) pauses the whole site for 6 hours,
  // so we never keep knocking (your home IP is shared by everyone at home).
  var errRun = {}, NB = 99;
  // a site's backfill went through every page: count it, so the status can say "all read"
  function lapCheck(j, info, wrapped) {
    var b = j.back || "";
    if (b === "oto" && st.oto && st.oto.b >= NB || b === "olx" && st.olx && st.olx.b >= NB ||
        /^ab:/.test(b) && st.ab && st.ab[b.slice(3)] && st.ab[b.slice(3)].b >= NB || wrapped) { info.laps = (info.laps || 0) + 1; info.lapAt = nowIso(); }
  }
  async function runStep(j) {
    var info = st.src[j.s] || (st.src[j.s] = { read: 0, added: 0 });
    try {
      var cars = await j.run(), added = await save(cars, !j.back);   // newest pages: first_seen ≈ when it was listed
      info.read += cars.length; info.added += added; info.ok = nowIso(); delete info.error; errRun[j.lane] = 0; if (st.backoff) delete st.backoff[j.lane];
      if (j.back === "oto") { var p = st.oto; if (cars.length < 5 || p.page >= 500) { p.b++; p.page = 1; } else p.page++; }
      if (j.back === "olx") { var q = st.olx; if (cars.length < 5 || q.off >= 950) { q.b++; q.off = 0; } else q.off += 50; }
      if (/^ab:/.test(j.back || "")) { var ab = st.ab[j.back.slice(3)]; if (cars.length < 5 || ab.page >= 20) { ab.b++; ab.page = 1; } else ab.page++; }
      var wrapped = SITES[j.back] && (cars.length < 5 || st.pg[j.back] >= SITES[j.back].max);
      if (SITES[j.back]) { st.pg[j.back] = wrapped ? 2 : st.pg[j.back] + 1; }
      lapCheck(j, info, wrapped);
    } catch (e) {
      var msg = String(e.message || e).slice(0, 120), isBlock = /blocked|HTTP 403|HTTP 429/.test(msg);
      info.failed = nowIso();
      if (j.back === "oto" && st.oto) { st.oto.b++; st.oto.page = 1; }
      if (j.back === "olx" && st.olx) { st.olx.b++; st.olx.off = 0; }
      if (/^ab:/.test(j.back || "") && st.ab) { var ab2 = st.ab[j.back.slice(3)]; if (ab2) { ab2.b++; ab2.page = 1; } }
      // past the last results page some sites answer 404: start the backfill over instead of asking for that page forever
      if (SITES[j.back] && st.pg && /HTTP 404|HTTP 410/.test(msg)) { st.pg[j.back] = 2; errRun[j.lane] = 0; delete info.error; delete info.failed; lapCheck(j, info, true); return; }
      lapCheck(j, info, false);
      info.error = laneFailed(j.lane, msg, isBlock);
      B.log("CheckerAuto " + j.s + ": " + info.error);
    }
  }
  function laneFailed(lane, msg, isBlock) {
    errRun[lane] = (errRun[lane] || 0) + 1;
    var pauseMin = isBlock ? 360 : errRun[lane] >= 5 ? 30 : 0;
    if (!pauseMin || lane === "links") return msg;
    // a site that keeps failing (e.g. HTTP 503 for hours) is asked less and less often: 30 min, 1 h, 2 h ... up to 12 h
    if (!isBlock) { st.backoff = st.backoff || {}; var n = st.backoff[lane] = (st.backoff[lane] || 0) + 1; pauseMin = Math.min(720, 30 * Math.pow(2, n - 1)); }
    var until = new Date(Date.now() + pauseMin * 60e3);
    st.pause[lane] = until.toISOString(); errRun[lane] = 0;
    return (isBlock ? "the site blocked us, paused until " : "keeps failing, paused until ") + until.toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Warsaw" });
  }
  // ---- read the full listing of cars your tabs show, so damage written only in the description is known before you see them ----
  function laneOf(src) {
    src = String(src || ""); if (/^AutoScout24/.test(src)) return "autoscout24";
    if (SITES[src] && SITES[src].lane) return SITES[src].lane;
    return { Otomoto: "otomoto", OLX: "olx", Autoplac: "autoplac", Gratka: "gratka", Sprzedajemy: "sprzedajemy" }[src] || null;
  }
  var detQ = {}, detKeys = {}, detAt = 0;
  // when the queue runs low: the newest cars of each site whose full listing (condition is often only there) wasn't read yet
  async function fillNewest() {
    var names = Object.keys(lanes);
    for (var i = 0; i < names.length; i++) {
      var l = names[i], q = detQ[l] || (detQ[l] = []); if (q.length >= 50) continue;
      var srcs = ["Otomoto", "OLX", "Autoplac", "Gratka", "Sprzedajemy", "AutoScout24 DE", "AutoScout24 AT", "AutoScout24 NL", "AutoScout24 BE", "Marktplaats NL", "2dehands BE", "willhaben AT"].filter(function (n) { return laneOf(n) === l; }); if (!srcs.length) continue;
      var r = await sb.from("cars").select("*").in("src", srcs).is("descr", null).gte("last_seen", new Date(Date.now() - 2 * 864e5).toISOString()).order("first_seen", { ascending: false }).limit(100);
      (r.data || []).forEach(function (c) { if (detKeys[c.key] || q.length >= 150) return; detKeys[c.key] = 1; q.push(c); });
    }
  }
  // cars the app showed to someone (any account) before their listing was read: read those first
  var wantAt = 0;
  async function fillWanted() {
    if (Date.now() - wantAt < 2 * 60e3) return;
    wantAt = Date.now();
    var w = await sb.from("car_wanted").select("key").order("at", { ascending: false }).limit(200);
    if (w.error || !w.data.length) return;
    var keys = w.data.map(function (x) { return x.key; });
    await sb.from("car_wanted").delete().in("key", keys);
    var r = await sb.from("cars").select("*").in("key", keys).is("descr", null);
    (r.data || []).forEach(function (c) {
      var l = laneOf(c.src); if (!l || detKeys[c.key]) return;
      var q = detQ[l] || (detQ[l] = []); if (q.length >= 400) return;
      detKeys[c.key] = 1; c._want = 1; q.unshift(c);
    });
  }
  async function fillDetails(tabs) {
    await fillWanted().catch(function () {});
    if (Date.now() - detAt < 10 * 60e3) return;
    detAt = Date.now();
    await fillNewest().catch(function () {});
    for (var i = 0; i < tabs.length; i++) {
      var r = await Q.apply(sb.from("cars").select("*"), tabs[i].f || {}).is("descr", null).order("first_seen", { ascending: false }).limit(100);
      (r.data || []).forEach(function (c) {
        var l = laneOf(c.src); if (!l || detKeys[c.key]) return;
        var q = detQ[l] || (detQ[l] = []); if (q.length >= 300) return;
        detKeys[c.key] = 1; q.push(c);
      });
    }
  }
  async function detailStep(lane) {
    var c = detQ[lane].shift(); delete detKeys[c.key];
    try { await details(c); errRun[lane] = 0; st.det = (st.det || 0) + 1; }
    catch (e) {
      var msg = String(e.message || e).slice(0, 120);
      if (/removed/.test(msg)) return;
      msg = laneFailed(lane, msg, /blocked|HTTP 403|HTTP 429/.test(msg));
      if (st.pause[lane]) B.log("CheckerAuto " + lane + " details: " + msg);
    }
  }
  // Test crawl (GitHub runner): one sequential pass over every step
  async function crawl(asked) {
    if (crawling || !window.DB.uid) return;
    crawling = true;
    try {
      var pl = await plan(), round = (st.round = (st.round || 0) + 1);
      for (var i = 0; i < pl.steps.length; i++) {
        var j = pl.steps[i];
        if (j.lane === "links" && round % 10) continue;
        if (st.pause[j.lane] && new Date(st.pause[j.lane]) > Date.now()) continue;
        await runStep(j); await pause();
      }
      await saveStatus(asked);
      await autoVerdicts(pl.tabs);
    } catch (e) { B.log("CheckerAuto crawl error: " + (e.message || e)); }
    finally { crawling = false; }
  }
  async function saveStatus(asked) {
    if (!st) return;
    st.at = nowIso();
    if (asked) st.checkNowDone = { at: nowIso(), asked: asked };
    if (B.archiveStats) try { st.archive = B.archiveStats(); } catch (e) {}
    if (!st.countAt || Date.now() - new Date(st.countAt) > 5 * 60e3 || asked) {
      var cnt = await sb.from("cars").select("key", { count: "estimated", head: true })   // exact made the database read every row (30-50 s)
       .gte("last_seen", new Date(Date.now() - 5 * 864e5).toISOString());
      if (cnt.count != null) { st.total = cnt.count; st.countAt = nowIso(); }
      if (Math.random() < 0.02) sb.rpc("cars_cleanup").then(function () {}, function () {});
    }
    await window.DB.setSetting("autoCrawl", st);
  }

  // ---- "Is it still listed?": cars the crawl hasn't seen for 2+ days (and Selected cars every 6 h) are opened once.
  // Gone (404/410, sent back to search, "ogłoszenie nieaktywne") -> car_gone() archives it as removed (market memory, supabase/auto.sql);
  // still there -> last_seen/checked_at = now. Counts per site in st.gone so the checks can be tuned.
  var goneQ = {}, goneKeys = {}, goneAt = 0, GONE_RE = /(ogłoszenie|oferta)\s+(jest\s+)?(już\s+)?(nieaktywn|nieaktualn|zakończon|wygasł|usunięt|zostało usunięte)|nie jest już dostępn|no longer available|not available anymore|nicht mehr verfügbar|niet meer beschikbaar|n.est plus disponible/i;
  async function fillGone() {
    if (Date.now() - goneAt < 15 * 60e3) return;
    goneAt = Date.now();
    var sel = (await window.DB.getSetting("autoSelected").catch(function () { return null; })) || [];
    var sk = sel.map(function (x) { return x.key; }).filter(Boolean).slice(0, 100);
    if (sk.length) {
      var w = await sb.from("cars").select("key,src,url,price,last_seen,checked_at").in("key", sk).or('checked_at.is.null,checked_at.lt."' + new Date(Date.now() - 6 * 3600e3).toISOString() + '"');
      (w.data || []).forEach(function (c) { var l = laneOf(c.src); if (!l || goneKeys[c.key]) return; goneKeys[c.key] = 1; c._sel = 1; (goneQ[l] = goneQ[l] || []).unshift(c); });
    }
    var old = new Date(Date.now() - 2 * 864e5).toISOString();
    var r = await sb.from("cars").select("key,src,url,price,last_seen,checked_at").lt("last_seen", old).or('checked_at.is.null,checked_at.lt."' + old + '"').order("last_seen").limit(600);
    (r.data || []).forEach(function (c) { var l = laneOf(c.src); if (!l || goneKeys[c.key]) return; var q = goneQ[l] || (goneQ[l] = []); if (q.length >= 150) return; goneKeys[c.key] = 1; q.push(c); });
  }
  // sent somewhere else = a search/category page (fewer path parts, or a search path); a listing whose slug changed is not "gone"
  function redirectedAway(to, from) {
    try {
      var x = new URL(to), y = new URL(from), px = x.pathname.replace(/\/$/, ""), py = y.pathname.replace(/\/$/, "");
      if (px === py) return false;
      return x.hostname.replace(/^www\./, "") !== y.hostname.replace(/^www\./, "") || px.split("/").length < py.split("/").length ||
        /(\/lst|\/szukaj|\/search|\/osobowe|\/samochody-osobowe|\/motoryzacja|\/samochody)$/.test(px);
    } catch (e) { return false; }
  }
  function isGone(r, c) {
    if (r.status === 404 || r.status === 410) return "HTTP " + r.status;
    if (r.url && redirectedAway(r.url, c.url)) return "redirected";
    var head = String(r.text || "").slice(0, 400000), t = (head.match(/<title[^>]*>([^<]*)/i) || [])[1] || "", h1 = (head.match(/<h1[^>]*>([\s\S]{0,300}?)<\/h1>/i) || [])[1] || "";
    var og = (head.match(/property="og:title"\s+content="([^"]*)"/i) || [])[1] || "";
    return GONE_RE.test(t + " | " + h1.replace(/<[^>]+>/g, " ") + " | " + og) ? "says inactive" : null;
  }
  async function goneStep(lane) {
    var c = goneQ[lane].shift(); delete goneKeys[c.key];
    var g = (st.gone = st.gone || {}), n = g[lane] || (g[lane] = { alive: 0, gone: 0, err: 0 });
    try {
      var r = await B.fetchText(c.url);
      if (blocked(r)) throw new Error("the site blocked the page");
      var why = isGone(r, c);
      if (why) { await sb.rpc("car_gone", { keys: [c.key] }); arch("gone", { key: c.key, why: why }); n.gone++; n.last = why; }
      else if (r.status >= 400) throw new Error("HTTP " + r.status);
      else { await sb.from("cars").update({ last_seen: nowIso(), checked_at: nowIso() }).eq("key", c.key); arch("alive", { key: c.key }); n.alive++; }
      errRun[lane] = 0;
    } catch (e) {
      n.err++; var msg = String(e.message || e).slice(0, 120);
      msg = laneFailed(lane, msg, /blocked|HTTP 403|HTTP 429/.test(msg));
      if (st.pause[lane]) B.log("CheckerAuto " + lane + " still-listed check: " + msg);
    }
  }
  // Selected cars: phone push when the price drops or the car is gone (owner's server; friends see it in the Selected window)
  var watchAt = 0;
  function pushWatch(topic, title, msg, car) {
    var p = { topic: topic, title: title, message: msg, tags: ["star"], priority: 4, click: car.url, actions: [{ action: "view", label: "Open listing", url: car.url }] };
    if (car.image) { p.attach = String(car.image).replace(":443/", "/"); p.filename = "car.jpg"; }
    return B.fetchText("https://ntfy.sh/", { method: "POST", body: JSON.stringify(p), headers: { "Content-Type": "application/json; charset=utf-8" } }).catch(function () {});
  }
  async function watchSelected() {
    if (Date.now() - watchAt < 10 * 60e3 || !st) return;
    watchAt = Date.now();
    var sel = (await window.DB.getSetting("autoSelected").catch(function () { return null; })) || [];
    var w = st.watch || (st.watch = {}), keys = sel.map(function (x) { return x.key; }).filter(Boolean).slice(0, 100);
    Object.keys(w).forEach(function (k) { if (keys.indexOf(k) < 0) delete w[k]; });
    if (!keys.length) return;
    var topic = await window.DB.getSetting("ntfy").catch(function () { return null; });
    var live = await sb.from("cars").select("key,title,price,url,image").in("key", keys), gone = await sb.from("car_sold").select("key,why,last_price").in("key", keys);
    if (live.error) return;
    var L = {}, G = {}; live.data.forEach(function (c) { L[c.key] = c; }); (gone.data || []).forEach(function (c) { G[c.key] = c; });
    for (var i = 0; i < sel.length; i++) {
      var s = sel[i], c = L[s.key], x = w[s.key] || (w[s.key] = { p: s.price || null }); if (!s.key) continue;
      if (c && c.price) {
        delete x.gone;
        if (x.p && c.price < x.p) {
          var pct = Math.round((x.p - c.price) / x.p * 100);
          if (topic) await pushWatch(topic, "Price dropped " + pct + "%: " + c.title, x.p.toLocaleString("pl-PL") + " → " + c.price.toLocaleString("pl-PL") + " zł (one of your Selected cars)", c);
        }
        x.p = c.price;
      } else if (G[s.key] && !x.gone) {
        x.gone = 1;
        if (topic) await pushWatch(topic, "Gone: " + (s.title || "a Selected car"), (G[s.key].why === "removed" ? "The listing was removed (probably sold)" : "Not listed any more") + " · last price " + (G[s.key].last_price || 0).toLocaleString("pl-PL") + " zł", { url: s.url || "", image: s.image });
      }
    }
  }

  // car hunter: a new order from the offer page (web/hunter/) -> phone push (no client name or contact in the push; they are in Settings > Client orders)
  var ordersAt = 0;
  async function watchOrders() {
    if (Date.now() - ordersAt < 10 * 60e3) return;
    ordersAt = Date.now();
    var r = await sb.from("hunter_orders").select("id,budget,body,makes").eq("notified", false).limit(20);
    if (r.error || !r.data.length) return;
    var topic = await window.DB.getSetting("ntfy").catch(function () { return null; });
    for (var i = 0; i < r.data.length; i++) {
      var o = r.data[i];
      if (topic) await B.fetchText("https://ntfy.sh/", { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ topic: topic, title: "New car hunt order", message: [o.budget ? "Budget " + o.budget.toLocaleString("pl-PL") + " zł" : "", o.body, o.makes].filter(Boolean).join(" · ") || "Open CheckerAuto > Settings > Client orders", tags: ["moneybag"], priority: 4 }) }).catch(function () {});
      await sb.from("hunter_orders").update({ notified: true }).eq("id", o.id);
    }
  }

  // ---- Home server: every site crawls in its own lane at the same time, one page per ~20-28 s per site ----
  var LANE_GAP = 60000,   // 2026-12-12: was 20 s; the free database ran out of disk speed (logins timed out), so 3x fewer writes until it recovers
      lanes = {}, planCache = null, planAt = 0;
  async function currentPlan() {
    if (!planCache || Date.now() - planAt > 5 * 60e3) { planCache = await plan(); planAt = Date.now(); }
    fillDetails(planCache.tabs).catch(function (e) { B.log("CheckerAuto details queue: " + (e.message || e)); });
    fillGone().catch(function (e) { B.log("CheckerAuto still-listed queue: " + (e.message || e)); });
    watchSelected().catch(function (e) { B.log("CheckerAuto watch: " + (e.message || e)); });
    watchOrders().catch(function () {});
    return planCache;
  }
  async function laneLoop(name) {
    var L = lanes[name];
    for (;;) {
      var gap = name === "links" ? 10 * 60e3 : LANE_GAP + Math.random() * 8000;
      try {
        if (!window.DB.uid) { await sleep(30e3); continue; }
        var pl = await currentPlan(), steps = pl.steps.filter(function (s) { return s.lane === name; });
        var newest = steps.filter(function (s) { return !s.back; }), back = steps.filter(function (s) { return s.back; });
        if (st.pause[name] && new Date(st.pause[name]) > Date.now()) { L.rush = false; await sleep(60e3); continue; }
        if (st.pause[name]) delete st.pause[name];
        if (!steps.length) { L.rush = false; await sleep(5 * 60e3); continue; }
        if (L.rush) {                               // "Check now": the newest page of every market of this site
          for (var i = 0; i < newest.length; i++) { await runStep(newest[i]); if (i < newest.length - 1) await sleep(gap); }
          L.rush = false;
        } else if (goneQ[name] && goneQ[name].length && (goneQ[name][0]._sel || (L.g = (L.g || 0) + 1) % 4 === 0)) {
          await goneStep(name);                     // every 4th turn (Selected cars first): is an old listing still there?
        } else if (detQ[name] && detQ[name].length && (detQ[name][0]._want || (L.flip = !L.flip))) {
          await detailStep(name);                   // every other turn (every turn for cars someone is looking at): one full listing, same pace
        } else {
          var t = L.turn = (L.turn || 0) + 1;      // newest listings every 3rd page, the rest walks the backlog
          await runStep(t % 3 === 1 || !back.length ? newest[Math.floor(t / 3) % newest.length] : back[t % back.length]);
        }
      } catch (e) { B.log("CheckerAuto lane " + name + ": " + (e.message || e)); }
      await sleep(gap);
    }
  }
  async function startLanes() {
    if (!window.DB.uid) return setTimeout(startLanes, 30e3);
    var pl = await currentPlan();
    pl.steps.forEach(function (s) { if (!lanes[s.lane]) { lanes[s.lane] = {}; } });
    Object.keys(lanes).forEach(function (n, i) { setTimeout(function () { laneLoop(n); }, i * 3000); });   // staggered start
    B.log("CheckerAuto: " + Object.keys(lanes).length + " crawlers running (" + Object.keys(lanes).join(", ") + ")");
    setInterval(function () { saveStatus().catch(function () {}); }, 60e3);
    setInterval(function () { if (!crawling) { crawling = true; currentPlan().then(function (p) { return autoVerdicts(p.tabs); }).catch(function () {}).then(function () { crawling = false; }); } }, 3 * 60e3);
  }
  async function checkNow(ask) {
    if (!Object.keys(lanes).length) return crawl(ask);
    planAt = 0;                                     // pick up new tabs / settings
    Object.keys(lanes).forEach(function (n) { if (n !== "links") lanes[n].rush = true; });
    for (var k = 0; k < 36 && Object.keys(lanes).some(function (n) { return lanes[n].rush; }); k++) await sleep(5000);
    await saveStatus(ask);
    var pl = await currentPlan(); await autoVerdicts(pl.tabs);
  }

  // ---- photos + description of one listing (on demand, and before every verdict) ----
  async function details(car) {
    var full = B.archiveGet && B.archiveGet(car.key);   // home server: Supabase has a short copy, its own archive the full one
    if (full) ["descr", "photos", "specs"].forEach(function (k) { var a = full[k], b = car[k]; if (a && (!b || (k === "specs" ? Object.keys(a).length > Object.keys(b).length : a.length > b.length))) car[k] = a; });
    if (car.photos && car.photos.length && car.descr && car.specs) return car;
    var r = await B.fetchText(car.url);
    if (r.status === 404 || r.status === 410) { await sb.from("cars").delete().eq("key", car.key); arch("gone", { key: car.key, why: "HTTP " + r.status }); throw new Error("the listing was removed"); }
    if (r.status >= 400 || blocked(r)) throw new Error(blocked(r) ? "the site blocked the page" : "HTTP " + r.status);
    var d = listingDetails(r.text);
    car.photos = d.photos.length ? d.photos : car.image ? [car.image] : [];
    car.descr = d.desc || car.descr || "";
    car.specs = Object.assign({}, car.specs || {}, d.specs);
    var ins = inspect(car); car.cond = ins.cond; car.flags = ins.flags;
    var lu = fuelUse(car); if (lu != null) car.l100_listed = lu;
    var full = { photos: car.photos, descr: car.descr, specs: car.specs, cond: car.cond, flags: car.flags };
    if (lu != null) full.l100_listed = lu;
    var u = await sb.from("cars").update(full).eq("key", car.key);
    if (u.error && lu != null) { delete full.l100_listed; u = await sb.from("cars").update(full).eq("key", car.key); }
    if (u.error) await sb.from("cars").update({ photos: car.photos, descr: car.descr, specs: car.specs }).eq("key", car.key);
    arch("details", Object.assign({ key: car.key, read_at: nowIso() }, full));
    return car;
  }

  // ---- Claude ----
  function push(topic, car, tab, v) {
    var msg = "Claude: " + v + "\n\n" + car.price.toLocaleString("pl-PL") + " zł" + [car.year, car.mileage ? car.mileage.toLocaleString("pl-PL") + " km" : null, car.city].filter(Boolean).map(function (x) { return " · " + x; }).join("");
    var p = { topic: topic, title: "CheckerAuto (" + tab.name + "): " + car.title, message: msg, tags: ["red_car"], priority: 4, click: car.url, actions: [{ action: "view", label: "Open listing", url: car.url }] };
    if (car.image) { p.attach = String(car.image).replace(":443/", "/"); p.filename = "car.jpg"; }
    return B.fetchText("https://ntfy.sh/", { method: "POST", body: JSON.stringify(p), headers: { "Content-Type": "application/json; charset=utf-8" } });
  }
  async function judge(car, tab, topic) {
    try { await details(car); } catch (e) { B.log("CheckerAuto details: " + e.message); }
    var hit = { name: car.title + (car.year ? " (" + car.year + ")" : ""), price: car.price, city: car.city, url: car.url, year: car.year, mileage: car.mileage,
      fuel: car.fuel, gearbox: car.gearbox, engine: car.engine, power: car.power, body: car.body, photos: car.photos || [], fullDesc: car.descr || "", flags: car.flags || [] };
    var L = Q.landed(car, await window.DB.getSetting("autoImport").catch(function () { return null; }));
    if (L) hit.fullDesc = "IMPORT: this car is in " + Q.ABROAD[L.country] + " (price converted to zł). Registered in Poland it costs about " + L.total + " zł (akcyza " + L.excise + ", transport " + L.transport + ", fees " + L.fees + "). Judge it on that total vs Polish prices, and mention import risks (history, mileage records, docs).\n\n" + hit.fullDesc;
    var cl = (await window.DB.getSetting("autoClaude").catch(function () { return null; })) || {};
    var v = await B.carVerdict(hit, Q.describe(tab.f, tab.want) + ". Judge this exact used car for this buyer: is it what they want, is the price fair for its year, mileage and engine in Poland, and is it safe to buy.", { perDay: cl.perDay, model: cl.model }).catch(function () { return null; });
    if (v && st) { var day = new Date().toISOString().slice(0, 10); if (st.vday !== day) { st.vday = day; st.vn = 0; } st.vn++; }
    if (!v) return false;
    var parts = String(v).split(/\n\s*\n/);
    var line = parts[0].trim().slice(0, 300);
    must(await sb.from("car_verdicts").upsert({ user_id: window.DB.uid, tab: tab.id, key: car.key, verdict: line, analysis: parts.slice(1).join("\n\n").trim() || null }));
    if (tab.notify && topic && /^(BUY|MAYBE \(worth a look\))/i.test(line)) { try { await push(topic, car, tab, line); } catch (e) {} }
    return true;
  }
  // New matches of each tab (with "Claude checks new cars" on): a few verdicts per tab per round
  async function autoVerdicts(tabs) {
    if (!B.carVerdict) return;
    var cl = (await window.DB.getSetting("autoClaude").catch(function () { return null; })) || {};
    if (cl.mode === "off") return;
    var topic = await window.DB.getSetting("ntfy").catch(function () { return null; });
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i]; if (!t.auto) continue;
      var r = await Q.apply(sb.from("cars").select("*"), t.f, { since: t.created || new Date(Date.now() - 864e5).toISOString() }).order("first_seen", { ascending: false }).limit(15);
      if (r.error || !r.data.length) continue;
      var done = await sb.from("car_verdicts").select("key").eq("tab", t.id).in("key", r.data.map(function (c) { return c.key; }));
      var have = {}; (done.data || []).forEach(function (x) { have[x.key] = 1; });
      var n = 0;
      for (var k = 0; k < r.data.length && n < 3; k++) if (!have[r.data[k].key]) { n++; await judge(r.data[k], t, topic); }
    }
  }
  // Requests from the page: "Load photos" and "Ask Claude"
  async function jobs() {
    if (jobsBusy || !window.DB.uid) return;
    jobsBusy = true;
    try {
      var r = await sb.from("car_jobs").select("*").order("created_at").limit(5);
      if (r.error || !r.data.length) return;
      var tabs = (await window.DB.getSetting("autoTabs").catch(function () { return null; })) || [];
      for (var i = 0; i < r.data.length; i++) {
        var j = r.data[i];
        await sb.from("car_jobs").delete().eq("id", j.id);
        var c = await sb.from("cars").select("*").eq("key", j.key).maybeSingle();
        if (!c.data) continue;
        try {
          if (j.kind === "photos" || j.kind === "details") await details(c.data);
          else {
            var tab = tabs.find(function (t) { return t.id === j.tab; }) || { id: j.tab || "any", name: "", f: {} };
            if (!(await judge(c.data, tab, null))) await sb.from("car_verdicts").upsert({ user_id: window.DB.uid, tab: tab.id, key: j.key, verdict: "ERROR Claude didn't answer (daily limit or not logged in on the server). Try again later.", analysis: null });
          }
        } catch (e) { B.log("CheckerAuto job " + j.kind + ": " + (e.message || e)); }
      }
    } finally { jobsBusy = false; }
  }

  window.AutoChecker = { crawl: crawl, _test: { extractListings: extractListings, listingDetails: listingDetails, row: row, fuelCode: fuelCode } };
  if (!B.noLanes) setTimeout(startLanes, 60000);   // the GitHub test runner calls crawl() itself
  setInterval(jobs, 15000);
  // "Check now" on the page (settings "autoCheckNow"): crawl the newest listings right away
  var lastAsk = null, checking = false;
  setInterval(function () {
    if (!window.DB.uid || checking) return;
    window.DB.getSetting("autoCheckNow").then(function (ask) {
      if (!ask) return;
      if (lastAsk === null) { lastAsk = ask; if (Date.now() - new Date(ask) > 120e3) return; }
      else if (ask === lastAsk) return;
      lastAsk = ask; B.log("CheckerAuto: check requested from the app");
      checking = true;
      return checkNow(ask).finally(function () { checking = false; });
    }).catch(function () { checking = false; });
  }, 20000);
})();
