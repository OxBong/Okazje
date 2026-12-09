// CheckerAuto archive on the home server's own disk (SQLite, ~/.okazje/archive.db).
// Keeps EVERYTHING forever, compactly: the latest full copy of every car (zlib), every changed version, every price change,
// and when/why it disappeared. Supabase keeps what the app needs; the app reads full data from here through the tunnel (api()).
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import crypto from "node:crypto";
import http from "node:http";

const DIR = path.join(os.homedir(), ".okazje");
const SKIP = { user_id: 1, last_seen: 1, fresh: 1, price_at: 1, price_was: 1, checked_at: 1, fair: 1, deal: 1, deal_n: 1 };   // not "content": no new version for these
const pack = (o) => zlib.deflateRawSync(Buffer.from(JSON.stringify(o)), { level: 9 });
const unpack = (b) => (b ? JSON.parse(zlib.inflateRawSync(Buffer.from(b)).toString()) : null);
const ms = (t) => (t == null ? null : typeof t === "number" ? t : Date.parse(t) || null);
const hashOf = (o) => crypto.createHash("sha1").update(JSON.stringify(Object.keys(o).sort().filter((k) => !SKIP[k] && o[k] != null).map((k) => [k, o[k]]))).digest("base64").slice(0, 16);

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
    create table if not exists meta (k text primary key, v text);`);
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
  };
  const tx = (f) => { db.exec("begin"); try { const r = f(); db.exec("commit"); return r; } catch (e) { db.exec("rollback"); throw e; } };

  // one car (a list-page row, a full listing, or a Supabase row during the first copy): merge into the latest copy
  function put(r, at, opt = {}) {
    if (!r || !r.key) return;
    const now = at || ms(r.last_seen) || Date.now(), o = q.get.get(r.key);
    const old = o ? unpack(o.data) : {};
    const m = Object.assign({}, old);
    for (const k of Object.keys(r)) if (r[k] != null && k !== "user_id") m[k] = r[k];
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
        else if (kind === "alive") q.seen.run(now, d.key);
        else if (kind === "gone") q.gone.run(now, String(d.why || "gone").slice(0, 60), d.key);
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

// Small read-only web API for the app: /car?key=..  /cars?keys=a,b  /stats   (every call needs ?k=<token>)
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
