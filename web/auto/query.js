// CheckerAuto filters: shared by the page (tabs) and the home server (auto verdicts), so both see the same cars.
(function () {
  var REGIONS = ["dolnośląskie", "kujawsko-pomorskie", "lubelskie", "lubuskie", "łódzkie", "małopolskie", "mazowieckie", "opolskie",
    "podkarpackie", "podlaskie", "pomorskie", "śląskie", "świętokrzyskie", "warmińsko-mazurskie", "wielkopolskie", "zachodniopomorskie"];
  // Cars from abroad: src is "<site> <country code>" (AutoScout24 DE, Marktplaats NL, 2dehands BE, willhaben AT)
  var ABROAD = { DE: "Germany", AT: "Austria", NL: "Netherlands", BE: "Belgium" };
  var ABROAD_SITES = { DE: ["AutoScout24 DE"], AT: ["AutoScout24 AT", "willhaben AT"], NL: ["AutoScout24 NL", "Marktplaats NL"], BE: ["AutoScout24 BE", "2dehands BE"] };
  var ABROAD_SRC = [].concat.apply([], Object.keys(ABROAD_SITES).map(function (k) { return ABROAD_SITES[k]; }));
  function countryOf(src) { var m = / ([A-Z]{2})$/.exec(src || ""); return m && ABROAD[m[1]] ? m[1] : null; }
  // What a car from abroad costs once it's registered in Poland (2026 rules): excise (akcyza) on the price,
  // transport, and import fees (recycling fee 500 zł, inspection, translations). cfg = settings "autoImport".
  var IMPORT_DEFAULT = { DE: 2000, AT: 2800, NL: 3000, BE: 3200, fees: 950 };
  function exciseRate(c) {
    var cc = c.engine_cc || 0, hy = c.fuel === "hybrid";
    if (c.fuel === "electric") return 0;
    if (hy) return cc > 2000 ? 0.093 : 0.0155;
    return cc > 2000 ? 0.186 : 0.031;
  }
  function landed(c, cfg) {
    var cc = countryOf(c.src); if (!cc || !c.price) return null;
    cfg = Object.assign({}, IMPORT_DEFAULT, cfg || {});
    var rate = exciseRate(c), excise = Math.round(c.price * rate), transport = +cfg[cc] || 0, fees = +cfg.fees || 0;
    return { country: cc, rate: rate, excise: excise, transport: transport, fees: fees, total: c.price + excise + transport + fees, ccUnknown: !c.engine_cc };
  }
  // straight-line distance in km (road distance is usually ~1.25x)
  function km(a, b) {
    if (!a || !b || a.lat == null || b.lat == null) return null;
    var r = Math.PI / 180, x = Math.sin((b.lat - a.lat) * r / 2), y = Math.sin((b.lon - a.lon) * r / 2);
    return Math.round(12742 * Math.asin(Math.sqrt(x * x + Math.cos(a.lat * r) * Math.cos(b.lat * r) * y * y)));
  }
  var HOME_DEFAULT = { name: "Gdynia", lat: 54.5189, lon: 18.5319 };
  function words(s) { return String(s || "").toLowerCase().split(/\s+/).map(function (w) { return w.replace(/[^0-9a-ząćęłńóśźż.\-\u00c0-\u024f]/g, "").replace(/[^\x00-\x7fąćęłńóśźż]/g, "_"); }).filter(Boolean); }
  // f = { q: "toyota yaris, honda jazz", min, max, yearFrom, yearTo, kmMax, fuels: [], gearbox, regions: [], avoid: "anglik, uszkodzony", src: [] }
  function apply(qb, f, opt) {
    f = f || {};
    qb = qb.gte("last_seen", new Date(Date.now() - 5 * 864e5).toISOString());          // still listed (seen in the last 5 days)
    var alts = String(f.q || "").split(/[,;]+/).map(words).filter(function (a) { return a.length; });
    if (alts.length) qb = qb.or(alts.map(function (a) {
      return a.length === 1 ? "title.ilike.*" + a[0] + "*" : "and(" + a.map(function (w) { return "title.ilike.*" + w + "*"; }).join(",") + ")";
    }).join(","));
    // blocked makes/models (picker chip clicked to 🚫): hide titles with all of the label's words
    (f.blocked || []).map(words).filter(function (a) { return a.length; }).forEach(function (a) {
      qb = a.length === 1 ? qb.not("title", "ilike", "%" + a[0] + "%") : qb.or(a.map(function (w) { return "title.not.ilike.*" + w + "*"; }).join(","));
    });
    String(f.avoid || "").split(/[,;]+/).map(function (s) { return s.trim().toLowerCase().replace(/[%*,()]/g, ""); }).filter(function (s) { return s.length >= 3; })
      .forEach(function (w) { qb = qb.not("title", "ilike", "%" + w + "%"); });
    if (f.min) qb = qb.gte("price", f.min);
    if (f.max) qb = qb.lte("price", f.max);
    if (f.yearFrom) qb = qb.gte("year", f.yearFrom);
    if (f.yearTo) qb = qb.lte("year", f.yearTo);
    if (f.kmMax) qb = qb.lte("mileage", f.kmMax);
    if (f.kmMin) qb = qb.gte("mileage", f.kmMin);
    if (f.powerMin) qb = qb.gte("power_hp", f.powerMin);
    if (f.powerMax) qb = qb.lte("power_hp", f.powerMax);
    if (f.ccMin) qb = qb.gte("engine_cc", f.ccMin);
    if (f.ccMax) qb = qb.lte("engine_cc", f.ccMax);
    if (f.l100Max) qb = qb.lte("l100", f.l100Max);
    if (f.dealMax != null && f.dealMax !== "") qb = qb.lte("deal", f.dealMax);   // e.g. -10 = at least 10% under the market price
    // within N km of "where you are" (f.near = {lat, lon}, copied from Settings when the filter is set): a box around it; cars with no place drop out
    if (f.distKm && f.near && f.near.lat) {
      var dLat = f.distKm / 111, dLon = f.distKm / (111 * Math.cos(f.near.lat * Math.PI / 180));
      qb = qb.gte("lat", f.near.lat - dLat).lte("lat", f.near.lat + dLat).gte("lon", f.near.lon - dLon).lte("lon", f.near.lon + dLon);
    }
    // old "hatchback" rows include city cars, old "suv" rows include crossovers (re-sorted as the server re-reads them)
    if (f.bodies && f.bodies.length) { var bs = f.bodies.slice(); if (bs.indexOf("city") >= 0 && bs.indexOf("hatchback") < 0) bs.push("hatchback"); if (bs.indexOf("crossover") >= 0 && bs.indexOf("suv") < 0) bs.push("suv"); qb = qb.in("body", bs); }
    var bt = String(f.bodyText || "").split(/[,;]+/).map(function (s) { return s.trim().toLowerCase().replace(/[%*,()."]/g, ""); }).filter(function (s) { return s.length >= 2; });
    if (bt.length) qb = qb.or(bt.map(function (w) { return "body.ilike.*" + w + "*,title.ilike.*" + w + "*"; }).join(","));
    if (f.days) qb = qb.gte("first_seen", new Date(Date.now() - f.days * 864e5).toISOString());
    if (f.fuels && f.fuels.length) qb = qb.in("fuel", f.fuels);
    if (f.gearbox && f.gearbox !== "any") qb = qb.eq("gearbox", f.gearbox);
    if (f.conds && f.conds.length) qb = f.conds.indexOf("used") >= 0 ? qb.or("cond.is.null,cond.in.(" + f.conds.join(",") + ")") : qb.in("cond", f.conds);   // older rows have no condition yet: count them as used
    if (f.regions && f.regions.length) qb = qb.in("region", f.regions);
    if (f.src && f.src.length) qb = qb.in("src", f.src);
    // blocked chips (clicked twice): hide these; cars whose site doesn't say stay
    var no = f.not || {}, qv = function (a) { return "(" + a.map(function (x) { return '"' + String(x).replace(/"/g, "") + '"'; }).join(",") + ")"; };
    ["body", "fuel", "region", "src"].forEach(function (col) { if (no[col] && no[col].length) qb = col === "src" ? qb.not("src", "in", qv(no[col])) : qb.or(col + ".is.null," + col + ".not.in." + qv(no[col])); });
    if (no.cond && no.cond.length) qb = no.cond.indexOf("used") >= 0 ? qb.not("cond", "is", null).not("cond", "in", qv(no.cond)) : qb.or("cond.is.null,cond.not.in." + qv(no.cond));
    if (!f.showFlagged) qb = qb.is("flags", null);   // red-flagged cars only when asked (the page also hides its own computed flags)
    var mk = f.market || "pl";   // pl (default) / abroad / all / one country code
    // f.abroadOn = countries shown (Settings); the server reads all of them anyway, for market prices. A country picked by name always shows.
    var on = Array.isArray(f.abroadOn) ? f.abroadOn : Object.keys(ABROAD), onSrc = [].concat.apply([], on.filter(function (c) { return ABROAD_SITES[c]; }).map(function (c) { return ABROAD_SITES[c]; }));
    var offSrc = ABROAD_SRC.filter(function (x) { return onSrc.indexOf(x) < 0; });
    if (mk === "abroad") qb = qb.in("src", onSrc.length ? onSrc : ["-"]);
    else if (ABROAD[mk]) qb = qb.in("src", ABROAD_SITES[mk]);
    else if (mk === "all") { if (offSrc.length) qb = qb.not("src", "in", "(" + offSrc.map(function (x) { return '"' + x + '"'; }).join(",") + ")"); }
    else qb = qb.not("src", "in", "(" + ABROAD_SRC.map(function (x) { return '"' + x + '"'; }).join(",") + ")");
    if (opt && opt.since) qb = qb.gte("first_seen", opt.since);
    return qb;
  }
  function describe(f, want) {
    f = f || {}; var p = [];
    if (f.q) p.push("models: " + f.q);
    if (f.min || f.max) p.push("price " + (f.min || 0) + "-" + (f.max || "any") + " zł");
    if (f.yearFrom || f.yearTo) p.push("year " + (f.yearFrom || "any") + "-" + (f.yearTo || "now"));
    if (f.kmMax || f.kmMin) p.push("mileage " + (f.kmMin || 0) + "-" + (f.kmMax || "any") + " km");
    if (f.powerMin || f.powerMax) p.push("power " + (f.powerMin || 0) + "-" + (f.powerMax || "any") + " hp");
    if (f.ccMin || f.ccMax) p.push("engine " + (f.ccMin || 0) + "-" + (f.ccMax || "any") + " cm3");
    if (f.bodies && f.bodies.length) p.push("body: " + f.bodies.join("/"));
    if (f.bodyText) p.push("body/shape: " + f.bodyText);
    var no = f.not || {}; Object.keys(no).forEach(function (k) { if (no[k] && no[k].length) p.push("NOT " + k + ": " + no[k].join("/")); });
    if (f.l100Max) p.push("fuel use at most " + f.l100Max + " l/100 km");
    if (f.distKm) p.push("within " + f.distKm + " km of " + ((f.near && f.near.name) || "home"));
    if (f.dealMax != null && f.dealMax !== "") p.push("priced at least " + Math.abs(f.dealMax) + "% under similar cars");
    if (f.fuels && f.fuels.length) p.push("fuel: " + f.fuels.join("/"));
    if (f.gearbox && f.gearbox !== "any") p.push("gearbox: " + f.gearbox);
    if (f.conds && f.conds.length) p.push("condition: " + f.conds.join(" or "));
    if (f.regions && f.regions.length) p.push("regions: " + f.regions.join(", "));
    if (f.avoid) p.push("avoid: " + f.avoid);
    if (f.showFlagged) p.push("red-flagged cars included");
    if (f.blocked && f.blocked.length) p.push("never: " + f.blocked.join(", "));
    if (f.market && f.market !== "pl") p.push("market: " + (f.market === "all" ? "Poland and abroad" : f.market === "abroad" ? "cars abroad to import to Poland" : (ABROAD[f.market] || f.market) + ", to import to Poland"));
    if (want) p.push("buyer's notes: " + want);
    return p.join("; ") || "any car";
  }
  // Fuel use per 100 km to show: l100 comes from the database (the listing's figure, or an estimate); electric cars get an estimate in kWh
  function fuelUse(c) {
    if (c.fuel === "electric") { var k = Math.round((14 + 0.02 * (c.power_hp || 150)) * (/suv|minivan|pickup/.test(c.body || "") ? 1.1 : 1)); return { n: k, unit: "kWh", text: "~" + k + " kWh/100 km", est: true }; }
    if (c.l100 == null) return null;
    var listed = c.l100_listed != null, v = +c.l100, f1 = function (x) { return x.toFixed(1).replace(".", ","); };
    return { n: v, unit: c.fuel === "lpg" ? "lpg" : "l", text: (listed ? "" : "~") + f1(v) + " l/100 km" + (c.fuel === "lpg" ? " (≈" + f1(v * 1.2) + " l of LPG)" : ""), est: !listed };
  }
  window.AutoQuery = { km: km, HOME_DEFAULT: HOME_DEFAULT, fuelUse: fuelUse, apply: apply, describe: describe, REGIONS: REGIONS, ABROAD: ABROAD, ABROAD_SRC: ABROAD_SRC, countryOf: countryOf, landed: landed, IMPORT_DEFAULT: IMPORT_DEFAULT };
})();
