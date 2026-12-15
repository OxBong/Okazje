// CheckerAuto privacy: listings are stored without the seller's personal data (GDPR; see the money plan).
// Phone numbers and e-mails are cut out of descriptions, and spec rows about the seller (name, phone, address, contact) are dropped.
// Used by the crawler (auto-checker.js, before anything is saved) and by the home server archive (server/archive.mjs, one-time clean-up).
(function (root) {
  var PHONE = /(?:\+|\b00)\d{2,3}[\s.\-/]?(?:\(?\d{1,4}\)?[\s.\-/]?){2,5}\d{2,4}(?!\d)|(?:\b48[\s.\-]?)?\b\d{3}[\s.\-]?\d{3}[\s.\-]?\d{3}(?![\d.,a-z]|\s?(?:km|zł|zl|pln|eur|€|cm|kg|kw))|\(?\b\d{2}\)?[\s.\-]\d{3}[\s.\-]\d{2}[\s.\-]\d{2}(?![\d.,a-z])/gi;
  var MAIL = /[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/gi;
  var KEY = /sprzedaj|sprzedawc|seller|verk[aä]ufer|verkoper|vendeur|venditore|h[aä]ndler|dealer|kontakt|contact|telefon|phone|\btel\b|e-?mail|whats ?app|adres|address|anschrift|stra(ss|ß)e|ulica|imi[eę]|nazwisk|\bname\b|osoba|ansprechpartner|firma|company|nip\b|regon/i;
  function text(s) {
    if (s == null) return s;
    return String(s).replace(MAIL, "[e-mail usunięty]").replace(PHONE, "[tel. usunięty]");
  }
  function specs(o) {
    if (!o || typeof o !== "object") return o;
    var out = {};
    Object.keys(o).forEach(function (k) { if (!KEY.test(k)) out[k] = typeof o[k] === "string" ? text(o[k]) : o[k]; });
    return out;
  }
  // one car row/object: description fields and specs
  function car(c) {
    if (!c || typeof c !== "object") return c;
    ["descr", "desc", "fullDesc"].forEach(function (k) { if (typeof c[k] === "string") c[k] = text(c[k]); });
    if (c.specs) c.specs = specs(c.specs);
    ["seller", "seller_name", "phone", "phones", "contact", "user", "owner", "dealer"].forEach(function (k) { if (k in c) delete c[k]; });
    return c;
  }
  var P = { text: text, specs: specs, car: car };
  if (typeof module === "object" && module.exports) module.exports = P; else root.AutoPrivacy = P;
})(typeof window !== "undefined" ? window : this);
