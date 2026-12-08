// CheckerAuto filters: shared by the page (tabs) and the home server (auto verdicts), so both see the same cars.
(function () {
  var REGIONS = ["dolnośląskie", "kujawsko-pomorskie", "lubelskie", "lubuskie", "łódzkie", "małopolskie", "mazowieckie", "opolskie",
    "podkarpackie", "podlaskie", "pomorskie", "śląskie", "świętokrzyskie", "warmińsko-mazurskie", "wielkopolskie", "zachodniopomorskie"];
  function words(s) { return String(s || "").toLowerCase().split(/\s+/).map(function (w) { return w.replace(/[^0-9a-ząćęłńóśźż.\-]/g, ""); }).filter(Boolean); }
  // f = { q: "toyota yaris, honda jazz", min, max, yearFrom, yearTo, kmMax, fuels: [], gearbox, regions: [], avoid: "anglik, uszkodzony", src: [] }
  function apply(qb, f, opt) {
    f = f || {};
    qb = qb.gte("last_seen", new Date(Date.now() - 5 * 864e5).toISOString());          // still listed (seen in the last 5 days)
    var alts = String(f.q || "").split(/[,;]+/).map(words).filter(function (a) { return a.length; });
    if (alts.length) qb = qb.or(alts.map(function (a) {
      return a.length === 1 ? "title.ilike.*" + a[0] + "*" : "and(" + a.map(function (w) { return "title.ilike.*" + w + "*"; }).join(",") + ")";
    }).join(","));
    String(f.avoid || "").split(/[,;]+/).map(function (s) { return s.trim().toLowerCase().replace(/[%*,()]/g, ""); }).filter(function (s) { return s.length >= 3; })
      .forEach(function (w) { qb = qb.not("title", "ilike", "%" + w + "%"); });
    if (f.min) qb = qb.gte("price", f.min);
    if (f.max) qb = qb.lte("price", f.max);
    if (f.yearFrom) qb = qb.gte("year", f.yearFrom);
    if (f.yearTo) qb = qb.lte("year", f.yearTo);
    if (f.kmMax) qb = qb.lte("mileage", f.kmMax);
    if (f.fuels && f.fuels.length) qb = qb.in("fuel", f.fuels);
    if (f.gearbox && f.gearbox !== "any") qb = qb.eq("gearbox", f.gearbox);
    if (f.regions && f.regions.length) qb = qb.in("region", f.regions);
    if (f.src && f.src.length) qb = qb.in("src", f.src);
    if (opt && opt.since) qb = qb.gte("first_seen", opt.since);
    return qb;
  }
  function describe(f, want) {
    f = f || {}; var p = [];
    if (f.q) p.push("models: " + f.q);
    if (f.min || f.max) p.push("price " + (f.min || 0) + "-" + (f.max || "any") + " zł");
    if (f.yearFrom || f.yearTo) p.push("year " + (f.yearFrom || "any") + "-" + (f.yearTo || "now"));
    if (f.kmMax) p.push("mileage up to " + f.kmMax + " km");
    if (f.fuels && f.fuels.length) p.push("fuel: " + f.fuels.join("/"));
    if (f.gearbox && f.gearbox !== "any") p.push("gearbox: " + f.gearbox);
    if (f.regions && f.regions.length) p.push("regions: " + f.regions.join(", "));
    if (f.avoid) p.push("avoid: " + f.avoid);
    if (want) p.push("buyer's notes: " + want);
    return p.join("; ") || "any car";
  }
  window.AutoQuery = { apply: apply, describe: describe, REGIONS: REGIONS };
})();
