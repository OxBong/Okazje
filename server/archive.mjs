// CheckerAuto archive on the home server's own disk (SQLite, ~/.okazje/archive.db).
// Keeps everything for 90 days after a car leaves the sites (prices forever), compactly: the latest full copy of every car (zlib), every changed version, every price change,
// and when/why it disappeared. Supabase keeps what the app needs; the app reads full data from here through the tunnel (api()).
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import crypto from "node:crypto";
import http from "node:http";
import { createRequire } from "node:module";
const P = createRequire(import.meta.url)("../web/auto/privacy.js");   // no seller phone numbers, e-mails or contact rows
const KEEP_DAYS = 90;   // a car that left the sites is kept this long (its price history stays: no personal data in it)

const DIR = path.join(os.homedir(), ".okazje");
const SKIP = { user_id: 1, last_seen: 1, fresh: 1, price_at: 1, price_was: 1, checked_at: 1, fair: 1, deal: 1, deal_n: 1 };   // not "content": no new version for these
const pack = (o) => zlib.deflateRawSync(Buffer.from(JSON.stringify(o)), { level: 9 });
const unpack = (b) => (b ? JSON.parse(zlib.inflateRawSync(Buffer.from(b)).toString()) : null);
const ms = (t) => (t == null ? null : typeof t === "number" ? t : Date.parse(t) || null);
const hashOf = (o) => crypto.createHash("sha1").update(JSON.stringify(Object.keys(o).sort().filter((k) => !SKIP[k] && o[k] != null).map((k) => [k, o[k]]))).digest("base64").slice(0, 16);

// what a car card needs (the page's LIST_COLS + market columns)
const LIST = ["src", "title", "price", "year", "mileage", "fuel", "gearbox", "engine", "engine_cc", "power", "power_hp", "body", "city", "region", "url", "image", "photos", "first_seen",
  "cond", "flags", "price_was", "price_at", "l100", "l100_listed", "seg", "fair", "deal", "deal_n", "lat", "lon", "geo_q", "relist", "fresh"];
// AutoQuery.apply's PostgREST calls -> SQL (columns whitelisted; values always bound as parameters)
const COLS = { title: "t", src: "src", price: "price", year: "year", mileage: "mileage", fuel: "fuel", gearbox: "gearbox", power_hp: "power_hp", engine_cc: "engine_cc",
  body: "body", region: "region", cond: "cond", flags: "flags", first_seen: "first_seen", last_seen: "last_seen", l100: "l100", deal: "deal", lat: "lat", lon: "lon", price_at: "price_at" };
function col(c) { const x = COLS[c]; if (!x) throw new Error("unknown column " + c); return x; }
function listVals(v) {   // ["a","b"] or '("a","b")' or "(a,b)"
  if (Array.isArray(v)) return v.map(String);
  const s = String(v).trim().replace(/^\(|\)$/g, ""), out = []; let cur = "", qd = false;
  for (const ch of s) { if (ch === '"') qd = !qd; else if (ch === "," && !qd) { out.push(cur); cur = ""; } else cur += ch; }
  if (cur !== "" || out.length) out.push(cur);
  return out.map((x) => x.trim());
}
// titles are searched without accents ("citroën" = "citroen", "škoda" = "skoda"); "_" (any one letter) comes from the page for unusual letters
const plain = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l");
const like = (v) => "%" + plain(String(v).replace(/[%*]/g, "")) + "%";
function inSql(c, vals, args, not) { if (!vals.length) return not ? "1" : "0"; args.push(...vals); return c + (not ? " not in (" : " in (") + vals.map(() => "?").join(",") + ")"; }
function cond1(c, op, v, args, not) {   // one PostgREST condition
  const C = col(c);
  if (op === "ilike") { args.push(like(v)); return (not ? "coalesce(" + C + ", '') not like ?" : C + " like ?"); }
  if (op === "in") return inSql(C, listVals(v), args, not);
  if (op === "is") return C + (not ? " is not null" : " is null");
  const sym = { eq: "=", gte: ">=", lte: "<=", gt: ">", lt: "<" }[op]; if (!sym) throw new Error("unknown op " + op);
  args.push(v); return (not ? "not " : "") + C + " " + sym + " ?";
}
function splitTop(s) { const out = []; let d = 0, cur = ""; for (const ch of s) { if (ch === "(") d++; if (ch === ")") d--; if (ch === "," && d === 0) { out.push(cur); cur = ""; } else cur += ch; } if (cur) out.push(cur); return out; }
function orItem(s, args) {   // "title.ilike.*x*", "cond.in.(a,b)", "col.not.in.(..)", "cond.is.null", "and(a,b)"
  if (/^and\(/.test(s)) return "(" + splitTop(s.slice(4, -1)).map((x) => orItem(x, args)).join(" and ") + ")";
  const m = /^([a-z_0-9]+)\.(not\.)?([a-z]+)\.(.*)$/.exec(s); if (!m) throw new Error("bad filter " + s);
  return cond1(m[1], m[3], m[4], args, !!m[2]);
}
function toSql(calls) {
  const where = [], args = [];
  for (const c of calls) {
    const [m, a, b, d] = c;
    if (m === "or") where.push("(" + splitTop(String(a)).map((x) => orItem(x, args)).join(" or ") + ")");
    else if (m === "not") where.push(cond1(a, b, d, args, true));
    else if (m === "is") where.push(cond1(a, "is", null, args, false));
    else if (m === "in") where.push(inSql(col(a), listVals(b), args, false));
    else if (["gte", "lte", "eq", "gt", "lt"].includes(m)) where.push(cond1(a, m, b, args, false));
    else throw new Error("unknown call " + m);
  }
  return { where: where.length ? where : ["1"], args };
}
export const _toSql = toSql;   // tests

export async function openArchive(log) {
  let Db;
  try { ({ DatabaseSync: Db } = await import("node:sqlite")); } catch (e) { log("archive off: this Node has no built-in SQLite (" + e.message + ")"); return null; }
  fs.mkdirSync(DIR, { recursive: true });
  const db = new Db(path.join(DIR, "archive.db"));
  db.exec(`pragma journal_mode = wal; pragma synchronous = normal;
    create table if not exists cars (key text primary key, src text, first_seen int, last_seen int, gone_at int, gone_why text, price int, hash text, data blob);
    create table if not exists versions (key text not null, at int not null, data blob);
    create index if not exists versions_key on versions (key, at);
    create table if not exists prices (key text not null, at int not null, price int);
    create index if not exists prices_key on prices (key, at);
    create table if not exists meta (k text primary key, v text);
    create table if not exists search (key text primary key, src text, t text, price int, year int, mileage int, fuel text, gearbox text, power_hp int, engine_cc int,
      body text, region text, cond text, flags text, first_seen text, last_seen text, l100 real, deal int, lat real, lon real, price_at text, gone int);
    create index if not exists search_first on search (first_seen);
    create index if not exists search_last on search (last_seen);
    create index if not exists search_price on search (price);
    create index if not exists search_deal on search (deal);
    create index if not exists search_l100 on search (l100);`);
  const q = {
    get: db.prepare("select * from cars where key = ?"),
    ins: db.prepare("insert into cars (key, src, first_seen, last_seen, gone_at, gone_why, price, hash, data) values (?, ?, ?, ?, null, null, ?, ?, ?)"),
    upd: db.prepare("update cars set src = ?, last_seen = max(coalesce(last_seen, 0), ?), first_seen = min(coalesce(first_seen, ?), ?), gone_at = ?, gone_why = ?, price = ?, hash = ?, data = ? where key = ?"),
    ver: db.prepare("insert into versions (key, at, data) values (?, ?, ?)"),
    price: db.prepare("insert into prices (key, at, price) values (?, ?, ?)"),
    hasPrice: db.prepare("select 1 from prices where key = ? and at = ?"),
    seen: db.prepare("update cars set last_seen = max(coalesce(last_seen, 0), ?), gone_at = null, gone_why = null where key = ?"),
    gone: db.prepare("update cars set gone_at = ?, gone_why = ? where key = ? and gone_at is null"),
    meta: db.prepare("select v from meta where k = ?"),
    setMeta: db.prepare("insert into meta (k, v) values (?, ?) on conflict (k) do update set v = excluded.v"),
    times: db.prepare("select first_seen, last_seen, gone_at from cars where key = ?"),
    sIns: db.prepare(`insert into search (key, src, t, price, year, mileage, fuel, gearbox, power_hp, engine_cc, body, region, cond, flags, first_seen, last_seen, l100, deal, lat, lon, price_at, gone)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (key) do update set src = excluded.src, t = excluded.t, price = excluded.price, year = excluded.year,
      mileage = excluded.mileage, fuel = excluded.fuel, gearbox = excluded.gearbox, power_hp = excluded.power_hp, engine_cc = excluded.engine_cc, body = excluded.body, region = excluded.region,
      cond = excluded.cond, flags = excluded.flags, first_seen = excluded.first_seen, last_seen = excluded.last_seen, l100 = excluded.l100, deal = excluded.deal, lat = excluded.lat,
      lon = excluded.lon, price_at = excluded.price_at, gone = excluded.gone`),
    sSeen: db.prepare("update search set last_seen = ?, gone = 0 where key = ?"),
    sGone: db.prepare("update search set gone = 1 where key = ?"),
  };
  const tx = (f) => { db.exec("begin"); try { const r = f(); db.exec("commit"); return r; } catch (e) { db.exec("rollback"); throw e; } };

  // one car (a list-page row, a full listing, or a Supabase row during the first copy): merge into the latest copy
  function put(r, at, opt = {}) {
    if (!r || !r.key) return;
    const now = at || ms(r.last_seen) || Date.now(), o = q.get.get(r.key);
    const old = o ? unpack(o.data) : {};
    const m = Object.assign({}, old);
    for (const k of Object.keys(r)) if (r[k] != null && k !== "user_id") m[k] = r[k];
    P.car(m);
    const h = hashOf(m), price = m.price ?? null;
    if (!o) {
      q.ins.run(r.key, m.src || null, ms(m.first_seen) || now, now, price, h, pack(m));
      q.ver.run(r.key, now, pack(m));
    } else {
      // seen on a site again = not gone any more (the first copy keeps what it had)
      q.upd.run(m.src || o.src, now, ms(m.first_seen) || now, ms(m.first_seen) || o.first_seen || now, opt.back ? o.gone_at : null, opt.back ? o.gone_why : null, price, h, pack(m), r.key);
      if (h !== o.hash) q.ver.run(r.key, now, pack(m));
    }
    if (price != null && (!o || o.price !== price) && !opt.noPrice) q.price.run(r.key, now, price);
    index(r.key, m);
  }
  // the search table (typed columns + indexes) behind /search: what the app filters and sorts on
  const iso = (t) => (t == null ? null : new Date(t).toISOString());
  const n = (v) => (v == null || v === "" || isNaN(+v) ? null : +v);
  function index(key, m) {
    const t = q.times.get(key); if (!t) return;
    q.sIns.run(key, m.src || null, plain(m.title), n(m.price), n(m.year), n(m.mileage), m.fuel || null, m.gearbox || null, n(m.power_hp), n(m.engine_cc),
      m.body || null, m.region || null, m.cond || null, Array.isArray(m.flags) && m.flags.length ? "x" : null, iso(t.first_seen), iso(t.last_seen),
      n(m.l100 ?? m.l100_listed), n(m.deal), n(m.lat), n(m.lon), m.price_at ? iso(ms(m.price_at)) : null, t.gone_at ? 1 : 0);
  }

  const A = {
    db,
    stats() {
      const one = (s) => db.prepare(s).get();
      return { cars: one("select count(*) n from cars").n, gone: one("select count(*) n from cars where gone_at is not null").n,
        versions: one("select count(*) n from versions").n, prices: one("select count(*) n from prices").n,
        mb: Math.round(fs.statSync(path.join(DIR, "archive.db")).size / 1048576), copied: q.meta.get("backfill_done")?.v || null };
    },
    // called by auto-checker.js through window.okazje.archive(kind, data); never throws into the crawler
    write(kind, d) {
      try {
        const now = Date.now();
        if (kind === "seen") tx(() => d.forEach((r) => put(r, now)));
        else if (kind === "details") tx(() => put(d, now));
        else if (kind === "alive") { q.seen.run(now, d.key); q.sSeen.run(iso(now), d.key); }
        else if (kind === "gone") { q.gone.run(now, String(d.why || "gone").slice(0, 60), d.key); q.sGone.run(d.key); }
      } catch (e) { log("archive " + kind + ": " + e.message); }
    },
    meta: (k) => q.meta.get(k)?.v ?? null,
    setMeta: (k, v) => q.setMeta.run(k, String(v)),
    // first copy from Supabase (and older history), in pages; safe to stop and restart (resumes after the last key)
    async backfill(sb, owner) {
      if (A.meta("backfill_done")) return;
      let after = A.meta("backfill_key") || "", n = 0;
      for (;;) {
        const r = await sb.from("cars").select("*").eq("user_id", owner).gt("key", after).order("key").limit(500);
        if (r.error) throw new Error(r.error.message);
        if (!r.data.length) break;
        tx(() => r.data.forEach((c) => put(c, ms(c.last_seen), { back: true, noPrice: true })));
        after = r.data[r.data.length - 1].key; A.setMeta("backfill_key", after); n += r.data.length;
        await new Promise((s) => setTimeout(s, 300));
      }
      for (const [tbl, map] of [["car_prices", (p) => q.hasPrice.get(p.key, ms(p.at)) || q.price.run(p.key, ms(p.at), p.price)],
        ["car_sold", (s) => { put(Object.assign({}, s.data || {}, { key: s.key }), ms(s.gone_at), { back: true, noPrice: true }); q.gone.run(ms(s.gone_at), s.why || "sold", s.key); }]]) {
        let from = 0;
        for (;;) {
          const r = await sb.from(tbl).select("*").eq("user_id", owner).order("key").range(from, from + 999);
          if (r.error) { log("archive copy " + tbl + ": " + r.error.message); break; }
          if (!r.data.length) break;
          tx(() => r.data.forEach(map)); from += r.data.length;
          await new Promise((s) => setTimeout(s, 300));
        }
      }
      A.setMeta("backfill_done", new Date().toISOString());
      log("archive: copied " + n + " cars from Supabase; " + JSON.stringify(A.stats()));
    },
    // a consistent copy for the Mac to download weekly (server/mac-backup.sh): ~/.okazje/archive-backup.db, made every 3 days
    snapshot() {
      try {
        const out = path.join(DIR, "archive-backup.db"), tmp = out + ".part";
        if (fs.existsSync(out) && Date.now() - fs.statSync(out).mtimeMs < 3 * 864e5) return;
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        db.exec("vacuum into '" + tmp.replace(/'/g, "''") + "'"); fs.renameSync(tmp, out);
        log("archive: backup copy ready (" + Math.round(fs.statSync(out).size / 1048576) + " MB)");
      } catch (e) { log("archive backup: " + e.message); }
    },
    // one-time: fill the search table from the cars already archived (in slices, so the crawler keeps running)
    async buildSearch() {
      if (A.meta("search_v2")) return;   // v2: titles without accents
      let after = A.meta("search_key2") || "", done = 0;
      const page = db.prepare("select key, data from cars where key > ? order by key limit 2000");
      for (;;) {
        const rows = page.all(after); if (!rows.length) break;
        tx(() => rows.forEach((r) => { try { index(r.key, unpack(r.data)); } catch (e) {} }));
        after = rows[rows.length - 1].key; A.setMeta("search_key2", after); done += rows.length;
        await new Promise((s) => setTimeout(s, 50));
      }
      A.setMeta("search_v2", new Date().toISOString());
      log("archive: search table ready (" + done + " cars)");
    },
    // one-time: take seller phone numbers, e-mails and contact rows out of every stored copy and version (in slices)
    async privacyClean() {
      if (A.meta("privacy_v1")) return;
      let n = 0;
      for (const [tbl, idc] of [["cars", "key"], ["versions", "rowid"]]) {
        let after = A.meta("privacy_" + tbl) || (idc === "key" ? "" : 0);
        const page = db.prepare("select " + idc + " id, data from " + tbl + " where " + idc + " > ? order by " + idc + " limit 1000");
        const upd = db.prepare("update " + tbl + " set data = ? where " + idc + " = ?");
        for (;;) {
          const rows = page.all(after); if (!rows.length) break;
          tx(() => rows.forEach((r) => { try { const d = unpack(r.data), before = JSON.stringify(d); P.car(d); if (JSON.stringify(d) !== before) { upd.run(pack(d), r.id); n++; } } catch (e) {} }));
          after = rows[rows.length - 1].id; A.setMeta("privacy_" + tbl, after);
          await new Promise((s) => setTimeout(s, 50));
        }
      }
      A.setMeta("privacy_v1", new Date().toISOString());
      log("archive: privacy clean-up done (" + n + " copies changed)");
    },
    // cars gone from the sites for KEEP_DAYS+ (or not seen for KEEP_DAYS+30) are deleted with their versions; prices stay for market stats
    purgeOld() {
      try {
        const cut = Date.now() - KEEP_DAYS * 864e5, cut2 = cut - 30 * 864e5;
        const gone = "select key from cars where (gone_at is not null and gone_at < ?) or last_seen < ?";
        const r = tx(() => {
          db.prepare("delete from versions where key in (" + gone + ")").run(cut, cut2);
          db.prepare("delete from search where key in (" + gone + ")").run(cut, cut2);
          return db.prepare("delete from cars where (gone_at is not null and gone_at < ?) or last_seen < ?").run(cut, cut2).changes;
        });
        if (r) log("archive: deleted " + r + " cars gone for " + KEEP_DAYS + "+ days");
        return r;
      } catch (e) { log("archive purge: " + e.message); return 0; }
    },
    searchReady: () => !!(A.meta("search_v2") || A.meta("search_v1")),   // old table keeps answering while v2 builds
    // a tab's filters, recorded from AutoQuery.apply in the page (gte/lte/eq/in/is/not/or calls), as SQL on the search table
    search(o) {
      const { where, args } = toSql(o.calls || []);
      const so = o.sort || "", from = Math.max(0, +o.from || 0), lim = Math.min(100, Math.max(1, (+o.to || 47) - from + 1));
      let w = where.concat(["gone = 0"]), order;
      if (so === "fuel") order = "l100 is null, l100";
      else if (so === "drop") { w.push("price_at is not null"); order = "price_at desc"; }
      else if (so === "deal") { w.push("deal is not null"); order = "deal, first_seen desc"; }
      else order = { price: "price", year: "year is null, year desc", km: "mileage is null, mileage" }[so] || "first_seen desc";
      const W = " where " + w.join(" and ");
      const keys = db.prepare("select key, first_seen from search" + W + " order by " + order + " limit ? offset ?").all(...args, lim, from);
      const count = from ? null : db.prepare("select count(*) n from search" + W).get(...args).n;
      const rows = keys.map((k) => {
        const d = A.get(k.key); if (!d) return null;
        const r = { key: k.key, first_seen: k.first_seen };
        for (const c of LIST) if (d[c] != null && c !== "first_seen") r[c] = d[c];
        if (Array.isArray(r.photos)) r.photos = r.photos.slice(0, 8);
        return r;
      }).filter(Boolean);
      return { rows, count };
    },
    get(key) { try { const o = q.get.get(key); return o ? unpack(o.data) : null; } catch (e) { return null; } },
    car(key) {
      const o = q.get.get(key); if (!o) return null;
      const vers = db.prepare("select at, data from versions where key = ? order by at").all(key).map((v) => ({ at: v.at, data: unpack(v.data) }));
      const changes = [];
      for (let i = 1; i < vers.length; i++) {
        const a = vers[i - 1].data, b = vers[i].data, ch = {};
        for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!SKIP[k] && JSON.stringify(a[k]) !== JSON.stringify(b[k])) ch[k] = k === "descr" ? "changed" : b[k];
        if (Object.keys(ch).length) changes.push({ at: vers[i].at, ch });
      }
      return { car: unpack(o.data), first_seen: o.first_seen, last_seen: o.last_seen, gone_at: o.gone_at, gone_why: o.gone_why,
        prices: db.prepare("select at, price from prices where key = ? order by at").all(key), changes };
    },
  };
  return A;
}

// Small read-only web API for the app: /car?key=..  /cars?keys=a,b  /stats  /search?q={calls,sort,from,to}   (every call needs ?k=<token>)
export function serveArchive(A, token, port, log) {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x"), send = (code, o) => {
      res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" });
      res.end(JSON.stringify(o));
    };
    if (req.method === "OPTIONS") return send(204, {});
    if (u.searchParams.get("k") !== token) return send(403, { error: "bad key" });
    try {
      if (u.pathname === "/stats") return send(200, A.stats());
      if (u.pathname === "/search") {
        if (!A.searchReady()) return send(503, { error: "search table still being built" });
        return send(200, A.search(JSON.parse(u.searchParams.get("q") || "{}")));
      }
      if (u.pathname === "/car") return send(200, A.car(u.searchParams.get("key") || "") || { error: "not found" });
      if (u.pathname === "/cars") {
        const keys = (u.searchParams.get("keys") || "").split(",").filter(Boolean).slice(0, 100), out = {};
        for (const k of keys) { const o = A.db.prepare("select data from cars where key = ?").get(k); if (o) out[k] = unpack(o.data); }
        return send(200, out);
      }
      send(404, { error: "no such path" });
    } catch (e) { send(500, { error: e.message }); }
  });
  srv.listen(port, "127.0.0.1", () => log("archive API on 127.0.0.1:" + port));
  return srv;
}
