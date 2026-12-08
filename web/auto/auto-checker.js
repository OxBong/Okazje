// CheckerAuto engine: finds used cars that match the buyer's profile on OLX, Otomoto and any pasted search link,
// stores them in car_hits with photos, gets a Claude verdict per car and pushes BUY / "worth a look" cars to the phone.
// Runs on the home server (server/server.mjs loads it next to web/checker.js). Plain public pages only, ~1 request every few seconds.
(function () {
  var B = window.okazje;
  if (!B || B.platform !== "server") return;
  var sb = window.DB.sb;
  var running = false;
  var HOME = { lat: 54.5189, lon: 18.5305, city: "gdynia" };   // distances are measured from Gdynia
  var VERDICTS_PER_RUN = 10;
  function must(r) { if (r.error) throw r.error; return r.data; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function nowIso() { return new Date().toISOString(); }
  function norm(t) { return String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l"); }
  function slug(t) { return norm(t).trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }
  function num(v) {
    if (v == null) return null;
    if (typeof v === "number") return isFinite(v) ? v : null;
    var n = parseFloat(String(v).replace(/\s|&nbsp;| /g, "").replace(/[^0-9.,]/g, "").replace(",", "."));
    return isFinite(n) ? n : null;
  }
  function km(a, b, c, d) {
    var R = 6371, x = (c - a) * Math.PI / 180, y = (d - b) * Math.PI / 180;
    var h = Math.sin(x / 2) * Math.sin(x / 2) + Math.cos(a * Math.PI / 180) * Math.cos(c * Math.PI / 180) * Math.sin(y / 2) * Math.sin(y / 2);
    return Math.round(2 * R * Math.asin(Math.sqrt(h)));
  }
  function blocked(r) { return r.status === 403 || r.status === 429 || /<title>\s*(Cierpliwości|Just a moment|Access Denied|Attention Required|Captcha)/i.test(r.text || ""); }

  // ---- buyer's profile (settings "autoProfile", edited on the CheckerAuto page) ----
  function models(P) {
    return String(P.models || "").split(/[,;\n]+/).map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 12).map(function (s) {
      var w = s.split(/\s+/);
      return { text: s, make: w[0], model: w.slice(1).join(" ") };
    });
  }
  function profileText(P) {
    var f = [];
    if (P.min || P.max) f.push("budget " + (P.min || 0) + "-" + (P.max || "any") + " zł");
    if (P.models) f.push("models: " + P.models);
    if (P.yearFrom) f.push("year from " + P.yearFrom);
    if (P.mileageMax) f.push("mileage up to " + P.mileageMax + " km");
    if ((P.fuels || []).length) f.push("fuel: " + P.fuels.join("/"));
    if (P.gearbox && P.gearbox !== "any") f.push("gearbox: " + P.gearbox);
    if (P.body) f.push("body: " + P.body);
    f.push(P.km ? "within " + P.km + " km of Gdynia" : "anywhere in Poland");
    if (P.avoid) f.push("avoid: " + P.avoid);
    if (P.want) f.push("notes: " + P.want);
    return f.join("; ");
  }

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
    if (o.vehicleModelDate || o.productionDate || o.modelDate) out.year = String(o.vehicleModelDate || o.productionDate || o.modelDate);
    if (o.mileageFromOdometer) out.mileage = String(o.mileageFromOdometer.value != null ? o.mileageFromOdometer.value : o.mileageFromOdometer);
    if (o.fuelType) out.fuel = String(o.fuelType);
    if (o.vehicleTransmission) out.gearbox = String(o.vehicleTransmission);
    return out;
  }
  function pick(params, re) { for (var k in params) if (re.test(k)) return params[k]; return null; }
  function carFrom(src, o, base) {
    var url = o.url || o.link || o.href || o["@id"];
    var title = o.title || o.name;
    if (typeof url !== "string" || typeof title !== "string") return null;
    try { url = new URL(url, base).href; } catch (e) { return null; }
    if (!/^https:\/\//.test(url) || url === base) return null;
    var price = priceOf(o); if (!price || price < 1000) return null;
    var pr = paramsOf(o);
    var loc = o.location || o.address || {};
    var city = (loc.city && (loc.city.name || loc.city)) || loc.addressLocality || loc.cityName || null;
    var th = o.thumbnail || o.image || o.photo || o.mainImage;
    if (th && typeof th === "object") th = th.x2 || th.x1 || th.url || th.src || [].concat(th)[0];
    if (Array.isArray(th)) th = th[0];
    return {
      src: src, id: String(o.id || url).slice(0, 200), title: title.trim().slice(0, 160), url: url, price: price, city: typeof city === "string" ? city : null,
      year: num(pick(pr, /^(year|rok|vehiclemodeldate)/)), mileage: num(pick(pr, /mil(e)?age|przebieg/)),
      fuel: pick(pr, /fuel|petrol|paliwo/), gearbox: pick(pr, /gearbox|transmission|skrzynia/),
      engine: pick(pr, /engine_capacity|enginesize|pojemnosc/), power: pick(pr, /engine_power|power|moc/),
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
    var desc = "";
    jsonBlobs(html).forEach(function (r) {
      walk(r, function (o) {
        if (typeof o.description === "string" && o.description.length > desc.length) desc = o.description;
        if (!photos.length) [].concat(o.image || o.images || o.photos || []).forEach(function (x) {
          var u = typeof x === "string" ? x : x && (x.url || x.contentUrl || x.src);
          if (typeof u === "string" && /^https:\/\/.+\.(jpe?g|webp|png)|image/i.test(u)) add(u);
        });
      });
    });
    if (!photos.length) { var og = html.match(/property="og:image"\s+content="([^"]+)"/); if (og) add(og[1]); }
    if (!desc) { var od = html.match(/property="og:description"\s+content="([^"]+)"/); if (od) desc = od[1]; }
    return { photos: photos.slice(0, 8), desc: desc.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim().slice(0, 3000) };
  }

  // ---- hard filters (everything else is for Claude to judge) ----
  function fuelOk(fuel, want) {
    if (!want || !want.length || !fuel) return true;
    var f = norm(fuel);
    return want.some(function (w) {
      if (w === "petrol") return /benzyn|petrol|gasoline/.test(f) && !/lpg|hybr|elektr/.test(f);
      if (w === "lpg") return /lpg|cng/.test(f);
      if (w === "diesel") return /diesel/.test(f);
      if (w === "hybrid") return /hybr/.test(f);
      if (w === "electric") return /elektr|electric/.test(f) && !/hybr/.test(f);
      return false;
    });
  }
  function passes(c, P, mod) {
    if (P.min && c.price < P.min) return "price";
    if (P.max && c.price > P.max) return "price";
    if (P.yearFrom && c.year && c.year < P.yearFrom) return "year";
    if (P.mileageMax && c.mileage && c.mileage > P.mileageMax) return "mileage";
    if (!fuelOk(c.fuel, P.fuels)) return "fuel";
    if (P.gearbox === "manual" && c.gearbox && /autom/i.test(c.gearbox)) return "gearbox";
    if (P.gearbox === "automatic" && c.gearbox && /manual/i.test(c.gearbox)) return "gearbox";
    if (P.km && c.dist != null && c.dist > P.km) return "distance";
    var text = norm(c.title + " " + c.desc);
    var avoid = String(P.avoid || "").split(/[,;\n]+/).map(function (s) { return norm(s).trim(); }).filter(function (s) { return s.length >= 3; });
    if (avoid.some(function (a) { return text.indexOf(a) >= 0; })) return "avoid";
    if (mod && mod.model) {   // the listing must name the model (e.g. "yaris")
      var mw = norm(mod.model).split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 1; });
      if (mw.length && !mw.every(function (w) { return norm(c.title).indexOf(w) >= 0; })) return "model";
    }
    return null;
  }

  // ---- sources ----
  async function getJsonOrPage(url) {
    var r = await B.fetchText(url);
    if (blocked(r)) throw new Error("the site blocked the check");
    if (r.status >= 400) throw new Error("HTTP " + r.status);
    return r.text;
  }
  async function fromOlx(P, mod) {
    var url = "https://www.olx.pl/api/v1/offers/?offset=0&limit=50&category_id=84&sort_by=created_at:desc" +
      (mod ? "&query=" + encodeURIComponent(mod.text) : "") +
      (P.min ? "&filter_float_price:from=" + P.min : "") + (P.max ? "&filter_float_price:to=" + P.max : "");
    var data = JSON.parse(await getJsonOrPage(url)).data || [];
    return data.map(function (o) {
      var pr = {}; (o.params || []).forEach(function (p) { pr[p.key] = p.value ? (p.value.label || p.value.key || p.value.value) : ""; });
      var pp = (o.params || []).find(function (p) { return p.key === "price"; });
      if (!pick(pr, /^year$|mil(e)?age/)) return null;   // not a car listing
      var ph = (o.photos || []).map(function (x) { return x.link.replace("{width}", "1280").replace("{height}", "960").replace(":443/", "/"); });
      var desc = String(o.description || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      var c = { src: "OLX", id: "olx:" + o.id, title: o.title, url: o.url, price: pp && pp.value ? num(pp.value.value) : null,
        city: o.location && o.location.city ? o.location.city.name : null,
        year: num(pick(pr, /^year$/)), mileage: num(pick(pr, /mil(e)?age/)), fuel: pick(pr, /petrol|fuel/), gearbox: pick(pr, /transmission|gearbox/),
        engine: pick(pr, /enginesize|engine_capacity/), power: pick(pr, /enginepower|engine_power/), body: pick(pr, /car_body|body/),
        image: ph[0] || null, photos: ph.slice(0, 8), desc: desc.slice(0, 600), fullDesc: desc.slice(0, 3000), detailed: true };
      if (o.map && o.map.lat) c.dist = km(HOME.lat, HOME.lon, o.map.lat, o.map.lon);
      return c.price ? c : null;
    }).filter(Boolean);
  }
  function otomotoUrl(P, make, model) {
    var path = "https://www.otomoto.pl/osobowe" + (make ? "/" + slug(make) : "") + (make && model ? "/" + slug(model) : "") + (P.km ? "/" + HOME.city : "");
    var q = ["search%5Border%5D=created_at_first%3Adesc"];
    if (P.km) q.push("search%5Bdist%5D=" + P.km);
    if (P.min) q.push("search%5Bfilter_float_price%3Afrom%5D=" + P.min);
    if (P.max) q.push("search%5Bfilter_float_price%3Ato%5D=" + P.max);
    if (P.yearFrom) q.push("search%5Bfilter_float_year%3Afrom%5D=" + P.yearFrom);
    if (P.mileageMax) q.push("search%5Bfilter_float_mileage%3Ato%5D=" + P.mileageMax);
    return path + "?" + q.join("&");
  }
  async function fromOtomoto(P, mod) {
    var url = otomotoUrl(P, mod && mod.make, mod && mod.model), html;
    try { html = await getJsonOrPage(url); }
    catch (e) {   // unknown model slug (404): search the whole make and match the model in the title
      if (!(mod && mod.model && /HTTP 404/.test(e.message))) throw e;
      html = await getJsonOrPage(otomotoUrl(P, mod.make, null));
    }
    return extractListings("Otomoto", html, url).filter(function (c) { return /otomoto\.pl\/.*oferta/.test(c.url); })
      .map(function (c) { c.id = "otomoto:" + c.id; return c; });
  }
  async function fromLink(link) {
    var html = await getJsonOrPage(link), host = new URL(link).hostname.replace(/^www\./, "");
    return extractListings(host, html, link).map(function (c) { c.id = host + ":" + c.id; return c; });
  }

  // ---- storing, verdicts, pushes ----
  function hitName(c) { return c.title + (c.year ? " (" + c.year + ")" : ""); }
  async function store(c) {
    var r = await sb.from("car_hits").upsert({ user_id: window.DB.uid, key: c.id, data: c }, { onConflict: "user_id,key", ignoreDuplicates: true }).select("id");
    must(r); return r.data && r.data.length ? r.data[0].id : null;
  }
  async function details(c) {
    if (c.detailed) return;
    try {
      var r = await B.fetchText(c.url);
      if (r.status < 400 && !blocked(r)) {
        var d = listingDetails(r.text);
        c.photos = d.photos.length ? d.photos : c.image ? [c.image] : [];
        if (d.desc) { c.fullDesc = d.desc; if (!c.desc) c.desc = d.desc.slice(0, 600); }
        if (!c.image && c.photos[0]) c.image = c.photos[0];
      }
    } catch (e) {}
    c.detailed = true;
    await sleep(2500 + Math.random() * 3000);
  }
  function criteria(P) {
    return profileText(P) + ". Judge this exact used car for this buyer: is it what they want, is the price fair for its year, mileage and engine in Poland, and is it safe to buy.";
  }
  function push(topic, c) {
    var msg = "Claude: " + c.verdict + "\n\n" + c.price.toLocaleString("pl-PL") + " zł" + [c.year, c.mileage ? c.mileage.toLocaleString("pl-PL") + " km" : null, c.fuel, c.city].filter(Boolean).map(function (x) { return " · " + x; }).join("");
    var p = { topic: topic, title: "CheckerAuto: " + hitName(c), message: msg, tags: ["red_car"], priority: 4, click: c.url, actions: [{ action: "view", label: "Open listing", url: c.url }] };
    if (c.image) { p.attach = String(c.image).replace(":443/", "/"); p.filename = "car.jpg"; }
    return B.fetchText("https://ntfy.sh/", { method: "POST", body: JSON.stringify(p), headers: { "Content-Type": "application/json; charset=utf-8" } });
  }
  async function judge(row, P, topic, quiet) {
    var c = row.data;
    await details(c);
    var v = null;
    try { v = B.carVerdict ? await B.carVerdict(Object.assign({ name: hitName(c) }, c), criteria(P)) : await B.verdict(Object.assign({ name: hitName(c) }, c), criteria(P)); } catch (e) {}
    if (v) {
      var parts = String(v).split(/\n\s*\n/);
      c.verdict = parts[0].trim().slice(0, 300);
      var rest = parts.slice(1).join("\n\n").trim();
      if (rest) c.analysis = rest;
    } else c.verdictTries = (c.verdictTries || 0) + 1;
    await sb.from("car_hits").update({ data: c }).eq("id", row.id);
    if (!quiet && topic && c.verdict && /^(BUY|MAYBE \(worth a look\))/i.test(c.verdict)) { try { await push(topic, c); } catch (e) { B.log("CheckerAuto push failed: " + e); } }
    return !!v;
  }

  async function runOnce(force) {
    if (running || !window.DB.uid) return "busy";
    running = true;
    var st = { at: nowIso(), by: await B.device(), sources: {} }, found = 0;
    try {
      var P = await window.DB.getSetting("autoProfile");
      if (!P || !(P.max || P.models)) return "no profile yet";
      var topic = await window.DB.getSetting("ntfy");
      var sites = P.sites || {}, mods = models(P), jobs = [];
      var list = mods.length ? mods : [null];
      list.forEach(function (m) {
        var tag = m ? slug(m.text) : "all";
        if (sites.olx !== false) jobs.push({ name: "OLX", sid: "auto-olx-" + tag, mod: m, run: function () { return fromOlx(P, m); } });
        if (sites.otomoto !== false) jobs.push({ name: "Otomoto", sid: "auto-oto-" + tag, mod: m, run: function () { return fromOtomoto(P, m); } });
      });
      String(P.links || "").split(/\s+/).filter(function (l) { return /^https:\/\//.test(l); }).slice(0, 10).forEach(function (l) {
        jobs.push({ name: new URL(l).hostname.replace(/^www\./, ""), sid: "auto-link-" + slug(l).slice(-60), mod: null, run: function () { return fromLink(l); } });
      });
      for (var i = 0; i < jobs.length; i++) {
        var j = jobs[i], s = st.sources[j.name] || (st.sources[j.name] = { ok: 0, fail: 0, found: 0 });
        try {
          var cars = await j.run();
          var firstRun = !(await sb.from("seen").select("offer_id", { head: true, count: "exact" }).eq("search_id", j.sid)).count;
          var fresh = cars.length ? await sb.rpc("mark_seen", { sid: j.sid, ids: cars.map(function (c) { return c.id; }) }).then(must) : [];
          var good = cars.filter(function (c) { return fresh.indexOf(c.id) >= 0 && !passes(c, P, j.mod); });
          if (firstRun) good = good.slice(0, 6);   // first time: show a few current cars, then only new ones
          for (var k = 0; k < good.length; k++) {
            var c = good[k]; c.found = nowIso(); c.first = firstRun || undefined; c.search = j.mod ? j.mod.text : "any";
            if (await store(c)) { found++; s.found++; }
          }
          s.ok++; s.seen = (s.seen || 0) + cars.length;
          if (!cars.length) s.note = "no listings read from the page";
        } catch (e) { s.fail++; s.error = String(e.message || e).slice(0, 120); B.log("CheckerAuto " + j.name + " failed: " + s.error); }
        await sleep(4000 + Math.random() * 5000);
      }
      // Claude verdicts for cars that don't have one yet (newest first, a few per run so the daily limit lasts)
      var q = await sb.from("car_hits").select("id,data").is("data->>verdict", null).order("created_at", { ascending: false }).limit(VERDICTS_PER_RUN * 2);
      var n = 0;
      for (var x = 0; x < (q.data || []).length && n < VERDICTS_PER_RUN; x++) {
        var row = q.data[x];
        if (row.data.dismissed || (row.data.verdictTries || 0) >= 3) continue;
        n++; await judge(row, P, topic, row.data.first);
      }
      await sweep(P, topic, force).catch(function (e) { B.log("CheckerAuto web sweep error: " + (e.message || e)); });
      if (Math.random() < 0.05) await sb.from("car_hits").delete().lt("created_at", new Date(Date.now() - 90 * 864e5).toISOString()).or("data->>saved.is.null,data->>saved.neq.true");
      st.found = found;
      B.log("CheckerAuto: " + found + " new car(s), " + n + " verdict(s)");
      return found + " new car(s)";
    } catch (e) { st.error = String(e.message || e); B.log("CheckerAuto error: " + st.error); return "error: " + st.error; }
    finally {
      var prev = await window.DB.getSetting("autoStatus").catch(function () { return null; });
      if (prev && prev.sweep) st.sweep = prev.sweep;
      if (sweepInfo) st.sweep = sweepInfo;
      await window.DB.setSetting("autoStatus", st).catch(function () {});
      running = false;
    }
  }

  // ---- once a day: Claude searches the rest of the web (Autoplac, Gratka, Sprzedajemy, AutoScout24, mobile.de, dealers...) ----
  var sweepInfo = null;
  async function sweep(P, topic, force) {
    if (!B.carSweep || (P.sites || {}).web === false || new Date().getHours() < 7) return;
    var ask = await window.DB.getSetting("autoSweepNow").catch(function () { return null; });
    var prev = await window.DB.getSetting("autoStatus").catch(function () { return null; });
    var last = prev && prev.sweep && prev.sweep.at;
    var asked = ask && (!last || ask > last);
    if (!asked && last && Date.now() - new Date(last) < 22 * 3600e3) return;
    sweepInfo = { at: nowIso(), busy: true };
    await window.DB.setSetting("autoStatus", Object.assign({}, prev || {}, { sweep: sweepInfo }));
    B.log("CheckerAuto web sweep started");
    var res = await B.carSweep(profileText(P));
    var n = 0;
    for (var i = 0; res && i < res.length && i < 15; i++) {
      var x = res[i];
      if (!x || !/^https:\/\//.test(x.url || "") || !(num(x.price) > 0)) continue;
      var c = { src: String(x.site || new URL(x.url).hostname.replace(/^www\./, "")).slice(0, 40), id: "web:" + x.url, title: String(x.title || "").slice(0, 160), url: x.url,
        price: num(x.price), year: num(x.year), mileage: num(x.mileage), fuel: x.fuel || null, gearbox: x.gearbox || null, city: x.city || null,
        image: /^https:\/\//.test(x.image || "") ? x.image : null, found: nowIso(), search: "web sweep" };
      if (passes(c, P, null)) continue;
      var id = await store(c);
      if (id) { n++; await judge({ id: id, data: c }, P, topic, false); }
    }
    sweepInfo = { at: nowIso(), found: n, error: res ? null : "Claude gave no answer" };
    B.log("CheckerAuto web sweep done: " + n + " new car(s)");
  }

  window.AutoChecker = { runOnce: runOnce, _test: { extractListings: extractListings, listingDetails: listingDetails, passes: passes, otomotoUrl: otomotoUrl, models: models } };
  // Every 15-25 min, plus "Check now" from the page (settings "autoCheckNow")
  setTimeout(function () { runOnce(false); }, 90000);
  (function next() { setTimeout(function () { runOnce(false).finally(next); }, (15 + Math.random() * 10) * 60e3); })();
  var lastAsk = null;
  setInterval(function () {
    if (!window.DB.uid || running) return;
    window.DB.getSetting("autoCheckNow").then(function (ask) {
      if (!ask) return;
      if (lastAsk === null) { lastAsk = ask; if (Date.now() - new Date(ask) > 120e3) return; }
      else if (ask === lastAsk) return;
      lastAsk = ask;
      B.log("CheckerAuto: check requested from the page");
      return runOnce(true);
    }).catch(function () {});
  }, 30000);
})();
