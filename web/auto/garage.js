// CheckerAuto Garage (garage.html#<car key>): plan a build on a car you found. A low-poly 3D body of the car's type, sized like it,
// with paint/finish, tint, ride height, wheels drawn from real numbers (rim size, J, ET, tyre size) and a fit check; plus repainting the real listing photo.
// Opened from the car page / right-click menu (index.html garage()), which leaves the car in localStorage "autoGarage:<key>". Builds are saved in setting autoGarage.
// Plan: claude.ai doc "CheckerAuto Garage plan". Phase 2 adds real wheels from listings; phase 3 spoilers and body kits.
import * as THREE from "../vendor/three-garage.js";
const { OrbitControls, RoomEnvironment } = THREE;

// ---- helpers ----
const $ = (id) => document.getElementById(id);
const T = (s) => (window.AutoLang ? AutoLang.t(s) : s);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function toast(t) { const d = document.createElement("div"); d.className = "toast"; d.textContent = t; document.body.appendChild(d); setTimeout(() => d.remove(), 2200); }
const key = decodeURIComponent(location.hash.slice(1));

// ---- body types: real-ish sizes (m) and the side profile (f = share of length from the front, heights = share of height) ----
const TYPES = {
  hatchback: { L: 4.15, W: 1.78, H: 1.47, WB: 2.60, fo: 0.84, gc: 0.14, belt: 0.60, hoodY: 0.49, hood: 0.30, roofS: 0.47, roofE: 0.84, rearB: 0.965, tailY: 0.60, rim: 16, j: 6.5, et: 45, tw: 205, tp: 55 },
  kombi: { L: 4.70, W: 1.81, H: 1.48, WB: 2.72, fo: 0.90, gc: 0.14, belt: 0.60, hoodY: 0.49, hood: 0.29, roofS: 0.45, roofE: 0.94, rearB: 0.985, tailY: 0.58, rim: 16, j: 7, et: 45, tw: 205, tp: 55 },
  sedan: { L: 4.70, W: 1.81, H: 1.45, WB: 2.75, fo: 0.90, gc: 0.13, belt: 0.58, hoodY: 0.47, hood: 0.31, roofS: 0.47, roofE: 0.70, rearB: 0.83, tailY: 0.59, rim: 17, j: 7.5, et: 45, tw: 225, tp: 45 },
  suv: { L: 4.50, W: 1.85, H: 1.66, WB: 2.66, fo: 0.88, gc: 0.19, belt: 0.62, hoodY: 0.54, hood: 0.27, roofS: 0.43, roofE: 0.92, rearB: 0.975, tailY: 0.61, rim: 18, j: 7.5, et: 40, tw: 225, tp: 55 }
};
function typeOf(c) {
  const b = String(c.body || "").toLowerCase(), t = String(c.title || "").toLowerCase();
  if (/kombi|van|minivan/.test(b)) return "kombi";
  if (/suv|crossover|pickup/.test(b)) return "suv";
  if (/sedan|liftback|coupe|cabrio/.test(b)) return "sedan";
  if (/city|hatch/.test(b)) return "hatchback";
  if (/kombi|combi|touring|avant|estate|variant|\bsw\b|sports ?tourer|wagon/.test(t)) return "kombi";
  if (/\bsuv\b|\bx[1-7]\b|\bq[2-8]\b|tiguan|kodiaq|karoq|kamiq|sportage|tucson|qashqai|rav4|cx-[3-9]|kuga|t-roc|x-trail|duster|captur|3008|5008|ateca|ix35|outlander|forester/.test(t)) return "suv";
  if (/sedan|limousine|limuzyna/.test(t)) return "sedan";
  return "hatchback";
}

// ---- paint colours; the listing's colour is where the car starts ----
const SWATCH = [["#0b0c0f", "Black"], ["#eef0f2", "White"], ["#b9bec6", "Silver"], ["#5b6069", "Grey"], ["#8a8d8f", "Cement grey"], ["#1c2c4f", "Navy"], ["#1f5fd1", "Blue"], ["#b0161b", "Red"],
  ["#5e1220", "Burgundy"], ["#19402c", "Racing green"], ["#5b6345", "Olive"], ["#e0661c", "Orange"], ["#e8c21b", "Yellow"], ["#4a2a6b", "Purple"], ["#5a3c2a", "Brown"], ["#cdbb9a", "Beige"]];
const WORDS = [[/czarn|black|schwarz|zwart|noir/, "#0b0c0f"], [/bia[lł]|white|wei(ß|ss)|wit\b|blanc/, "#eef0f2"], [/srebr|silver|silber|zilver|argent/, "#b9bec6"], [/szar|gr[ae]y|grau|grijs|gris/, "#5b6069"],
  [/granat|navy/, "#1c2c4f"], [/niebiesk|blue|blau|blauw|bleu/, "#1f5fd1"], [/bordo|burgund|weinrot/, "#5e1220"], [/czerw|red|rot\b|rood|rouge/, "#b0161b"], [/zielon|green|gr(ü|ue)n|groen|vert/, "#19402c"],
  [/br[aą]z|brown|braun|bruin|marron/, "#5a3c2a"], [/be[zż]|beige/, "#cdbb9a"], [/[zż][oó][lł]t|yellow|gelb|geel|jaune/, "#e8c21b"], [/z[lł]ot|gold/, "#b8933a"], [/pomara|orange|oranje/, "#e0661c"], [/fiolet|purple|violet|lila/, "#4a2a6b"]];
function listedColour(c) {
  const sp = c.specs || {}, k = Object.keys(sp).find((x) => /colou?r|kolor|farb|kleur|couleur/i.test(x)), v = String(k ? sp[k] : "").toLowerCase();
  const w = WORDS.find((x) => x[0].test(v)); return w ? w[1] : "#b9bec6";
}
function stock(c, type) {
  const t = TYPES[type];
  return { body: type, paint: listedColour(c), finish: "metallic", tint: 70, drop: 0, style: "5", rim: t.rim, j: t.j, et: t.et, tw: t.tw, tp: t.tp, rimC: "#b9bec6", cal: "#2a2d33", chrome: false };
}

// ---- materials ----
const FIN = { gloss: { metalness: 0.05, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.05 }, metallic: { metalness: 0.6, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08 },
  pearl: { metalness: 0.3, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.05, iridescence: 0.8, iridescenceIOR: 1.6 }, matte: { metalness: 0.1, roughness: 0.82, clearcoat: 0 },
  satin: { metalness: 0.25, roughness: 0.55, clearcoat: 0.35, clearcoatRoughness: 0.5 } };
function mats(s) {
  return {
    paint: new THREE.MeshPhysicalMaterial(Object.assign({ color: s.paint }, FIN[s.finish] || FIN.gloss)),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x0a0f15, metalness: 0, roughness: 0.04, transparent: true, opacity: 0.3 + (1 - s.tint / 100) * 0.68, clearcoat: 1 }),
    black: new THREE.MeshStandardMaterial({ color: 0x0d0e10, roughness: 0.6, metalness: 0.1 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xdadde2, roughness: 0.12, metalness: 1 }),
    rubber: new THREE.MeshStandardMaterial({ color: 0x141416, roughness: 0.92 }),
    rim: new THREE.MeshStandardMaterial({ color: s.rimC, roughness: s.style === "steel" ? 0.55 : 0.28, metalness: s.style === "steel" ? 0.4 : 0.75 }),
    rimIn: new THREE.MeshStandardMaterial({ color: new THREE.Color(s.rimC).multiplyScalar(0.45), roughness: 0.5, metalness: 0.6, side: THREE.DoubleSide }),
    disc: new THREE.MeshStandardMaterial({ color: 0x6d7076, roughness: 0.45, metalness: 0.8 }),
    cal: new THREE.MeshStandardMaterial({ color: s.cal, roughness: 0.4, metalness: 0.2 }),
    head: new THREE.MeshStandardMaterial({ color: 0xe9f1ff, emissive: 0xcfe0ff, emissiveIntensity: 0.6, roughness: 0.2 }),
    tail: new THREE.MeshStandardMaterial({ color: 0x5a0508, emissive: 0xc0101a, emissiveIntensity: 0.7, roughness: 0.3 }),
    plate: new THREE.MeshStandardMaterial({ color: 0xe8e8e8, roughness: 0.6 })
  };
}

// ---- wheel sizes (m) ----
function wheelDims(s) { const rr = s.rim * 0.0254 / 2, R = rr + s.tw * s.tp / 100 / 1000; return { rr, R, rw: s.j * 0.0254, tw: s.tw / 1000 }; }

// ---- one wheel, axis along +Y (outer face up); turned to face out on each side ----
function wheel(s, m, side) {
  const { rr, R, rw, tw } = wheelDims(s), g = new THREE.Group(), w = Math.max(tw, rw);
  const prof = [[rr, -tw / 2 + 0.015], [R - 0.035, -tw / 2], [R - 0.01, -tw / 2 + 0.015], [R, -tw / 2 + 0.04], [R, tw / 2 - 0.04], [R - 0.01, tw / 2 - 0.015], [R - 0.035, tw / 2], [rr, tw / 2 - 0.015]];
  g.add(new THREE.Mesh(new THREE.LatheGeometry(prof.map((p) => new THREE.Vector2(p[0], p[1])), 48), m.rubber));
  g.add(new THREE.Mesh(new THREE.CylinderGeometry(rr - 0.004, rr - 0.004, Math.min(rw, w - 0.01), 40, 1, true), m.rimIn));
  const fy = Math.min(rw, w) / 2 - 0.028;   // spoke face, a little recessed
  const lip = new THREE.Mesh(new THREE.TorusGeometry(rr - 0.01, 0.011, 8, 48), m.rim); lip.rotation.x = Math.PI / 2; lip.position.y = Math.min(rw, w) / 2 - 0.006; g.add(lip);
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(rr - 0.055, rr - 0.055, 0.022, 36), m.disc); disc.position.y = fy - 0.085; g.add(disc);
  const cal = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.17), m.cal), ca = 0.6;
  cal.position.set(Math.cos(ca) * (rr - 0.075), fy - 0.065, Math.sin(ca) * (rr - 0.075)); cal.rotation.y = -ca; g.add(cal);
  if (s.style === "steel") {
    const d = new THREE.Mesh(new THREE.CylinderGeometry(rr - 0.02, rr - 0.02, 0.012, 40), m.rim); d.position.y = fy; g.add(d);
    for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2, h = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.014, 12), m.black); h.position.set(Math.cos(a) * rr * 0.62, fy + 0.002, Math.sin(a) * rr * 0.62); g.add(h); }
  } else {
    const n = { 5: 5, 10: 10, multi: 18, mesh: 12 }[s.style] || 5, sw = { 5: 0.058, 10: 0.03, multi: 0.016, mesh: 0.013 }[s.style] || 0.05, len = rr - 0.02 - 0.065;
    const sets = s.style === "mesh" ? [0.32, -0.32] : [0];
    sets.forEach((yaw, k) => {
      for (let i = 0; i < n; i++) {
        const piv = new THREE.Group(); piv.rotation.y = (i + k * 0.5) / n * Math.PI * 2;
        const sp = new THREE.Mesh(new THREE.BoxGeometry(len, 0.026, sw), m.rim); sp.position.set(0.065 + len / 2, fy, 0); sp.rotation.y = yaw; piv.add(sp); g.add(piv);
      }
    });
  }
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.078, 0.04, 24), m.rim); hub.position.y = fy; g.add(hub);
  for (let i = 0; i < 5; i++) { const a = i / 5 * Math.PI * 2, nut = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.018, 8), m.chrome); nut.position.set(Math.cos(a) * 0.045, fy + 0.026, Math.sin(a) * 0.045); g.add(nut); }
  const o = new THREE.Group(); o.add(g); o.rotation.x = side > 0 ? Math.PI / 2 : -Math.PI / 2; return o;
}

// ---- a box from 2D point a to b (side view), at depth z ----
function beam(a, b, z, th, dep, mat) {
  const dx = b[0] - a[0], dy = b[1] - a[1], m = new THREE.Mesh(new THREE.BoxGeometry(Math.hypot(dx, dy), th, dep), mat);
  m.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, z); m.rotation.z = Math.atan2(dy, dx); return m;
}
function extrude(shape, depth, bevel, mat) {
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel * 0.8, bevelSegments: 2, curveSegments: 14 });
  g.translate(0, 0, -depth / 2); const m = new THREE.Mesh(g, mat); m.castShadow = true; return m;
}

// ---- the whole car; front = +x, y up, ground at y = 0 ----
function buildCar(s) {
  const t = TYPES[s.body] || TYPES.hatchback, m = mats(s), car = new THREE.Group(), body = new THREE.Group();
  const { L, W, H, WB, fo, gc } = t, X = (f) => L / 2 - f * L, belt = t.belt * H;
  const st = wheelDims({ rim: t.rim, j: t.j, tw: t.tw, tp: t.tp }), d = wheelDims(s), yc = st.R, ra = st.R + 0.035;
  const xf = L / 2 - fo, xr = xf - WB;
  // lower body with wheel arches
  const p = new THREE.Shape(), bb = 0.06;
  p.moveTo(L / 2 - 0.08, gc); p.lineTo(L / 2, gc + 0.16); p.lineTo(L / 2 - 0.03, t.hoodY * H - 0.1); p.quadraticCurveTo(L / 2 - 0.05, t.hoodY * H, L / 2 - 0.18, t.hoodY * H + 0.01);
  p.quadraticCurveTo(X(t.hood) + 0.4, belt + 0.01, X(t.hood), belt); p.lineTo(X(t.rearB), belt);
  p.quadraticCurveTo(-L / 2 + 0.02, t.tailY * H + 0.01, -L / 2, t.tailY * H - 0.1); p.lineTo(-L / 2, gc + 0.14); p.lineTo(-L / 2 + 0.05, gc);
  p.lineTo(xr - ra, gc); p.lineTo(xr - ra, yc); p.absarc(xr, yc, ra, Math.PI, 0, true); p.lineTo(xr + ra, gc);
  p.lineTo(xf - ra, gc); p.lineTo(xf - ra, yc); p.absarc(xf, yc, ra, Math.PI, 0, true); p.lineTo(xf + ra, gc); p.lineTo(L / 2 - 0.08, gc);
  body.add(extrude(p, W - 2 * bb, bb, m.paint));
  // glass house + roof + pillars
  const cw = W * 0.84, c = new THREE.Shape();
  c.moveTo(X(t.hood), belt - 0.02); c.lineTo(X(t.roofS), H - 0.02); c.quadraticCurveTo((X(t.roofS) + X(t.roofE)) / 2, H + 0.015, X(t.roofE), H - 0.02); c.lineTo(X(t.rearB), belt - 0.02); c.lineTo(X(t.hood), belt - 0.02);
  body.add(extrude(c, cw - 0.1, 0.05, m.glass));
  const cab = new THREE.Mesh(new THREE.BoxGeometry(X(t.hood) - X(t.rearB) - 0.25, 0.32, cw - 0.16), m.black); cab.position.set((X(t.hood) + X(t.rearB)) / 2 - 0.05, belt + 0.14, 0); body.add(cab);   // dark inside, seen through the glass
  const r = new THREE.Shape();
  r.moveTo(X(t.roofS) - 0.03, H - 0.06); r.lineTo(X(t.roofS), H - 0.015); r.quadraticCurveTo((X(t.roofS) + X(t.roofE)) / 2, H + 0.02, X(t.roofE), H - 0.015); r.lineTo(X(t.roofE) + 0.03, H - 0.06); r.lineTo(X(t.roofS) - 0.03, H - 0.06);
  body.add(extrude(r, cw + 0.006, 0, m.paint));
  const xB = (X(t.hood) + X(t.roofE)) / 2 - 0.05, trim = s.chrome ? m.black : m.chrome;
  [-1, 1].forEach((sd) => {
    const z = sd * (cw / 2 - 0.012);
    body.add(beam([X(t.hood), belt], [X(t.roofS), H - 0.03], z, 0.075, 0.05, m.paint));
    body.add(beam([X(t.rearB), belt], [X(t.roofE), H - 0.03], z, s.body === "sedan" ? 0.18 : 0.12, 0.05, m.paint));
    body.add(beam([xB, belt], [xB + 0.04, H - 0.04], z, 0.07, 0.05, m.black));
    body.add(beam([X(t.hood) + 0.05, belt + 0.012], [X(t.rearB) - 0.06, belt + 0.012], sd * (cw / 2 + 0.03), 0.018, 0.012, trim));   // window line
    const mir = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.08, 0.16), m.paint); mir.position.set(X(t.hood) - 0.1, belt + 0.06, sd * (W / 2 + 0.05)); mir.castShadow = true; body.add(mir);
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.075, 0.34), m.head); hl.position.set(L / 2 - 0.08, t.hoodY * H - 0.08, sd * (W / 2 - 0.27)); body.add(hl);
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.085, 0.36), m.tail); tl.position.set(-L / 2 + 0.03, t.tailY * H - 0.15, sd * (W / 2 - 0.24)); body.add(tl);
    body.add(beam([xr + ra + 0.02, gc + 0.035], [xf - ra - 0.02, gc + 0.035], sd * (W / 2 - 0.01), 0.07, 0.03, m.black));   // side skirt
  });
  const gr = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.15, W * 0.46), m.black); gr.position.set(L / 2 + 0.005, gc + 0.3, 0); body.add(gr);
  const lip = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, W * 0.86), m.black); lip.position.set(L / 2 - 0.02, gc + 0.04, 0); body.add(lip);
  [[L / 2 + 0.012, gc + 0.16], [-L / 2 - 0.012, t.tailY * H - 0.3]].forEach((q) => { const pl = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.11, 0.52), m.plate); pl.position.set(q[0], q[1], 0); body.add(pl); });
  // stance: bigger wheels lift the car; ride height lowers/raises the body
  body.position.y = (d.R - st.R) + s.drop / 1000; car.add(body);
  const hubZ = W / 2 - st.tw / 2 - 0.015 + t.et / 1000, zc = hubZ - s.et / 1000;
  [[xf, 1], [xf, -1], [xr, 1], [xr, -1]].forEach((q) => { const wl = wheel(s, m, q[1]); wl.position.set(q[0], d.R, q[1] * zc); wl.traverse((o) => { if (o.isMesh) o.castShadow = true; }); car.add(wl); });
  return { car, fit: fitCheck(s, t, st, d, zc, hubZ, ra, yc) };
}

// ---- does it fit? (guidance only: real cars differ) ----
function fitCheck(s, t, st, d, zc, hubZ, ra, yc) {
  const out = [], w = Math.max(d.tw, d.rw), poke = (zc + w / 2) - t.W / 2, gap = (yc + ra + (d.R - st.R) + s.drop / 1000) - 2 * d.R, diam = Math.round((d.R / st.R - 1) * 1000) / 10;
  if (gap < 0.004) out.push(["bad", "Tyre touches the arch at this height."]);
  else out.push(["", "Arch gap " + Math.round(gap * 1000) + " mm."]);
  if (poke > 0.006) out.push(["bad", "Sticks out " + Math.round(poke * 1000) + " mm past the body: may rub, needs wider arches."]);
  if (zc - w / 2 < hubZ - 0.16) out.push(["bad", "Very far in: may hit the suspension."]);
  if (Math.abs(diam) >= 3) out.push(["bad", diam > 0 ? "Wheel is " + diam + "% bigger than stock: speedometer reads " + diam + "% low." : "Wheel is " + (-diam) + "% smaller than stock: speedometer reads " + (-diam) + "% high."]);
  else if (Math.abs(diam) >= 1) out.push(["", "Wheel is " + Math.abs(diam) + "% " + (diam > 0 ? "bigger" : "smaller") + " than stock (OK up to 3%)."]);
  if (out.length === 1 && out[0][0] === "") out.unshift(["good", "Fits the arches."]);
  return out;
}

// ---- scene ----
const canvas = $("view"), renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x070b11);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
const cam = new THREE.PerspectiveCamera(35, 1, 0.1, 100); cam.position.set(6.4, 2.2, 5.6);
const ctl = new OrbitControls(cam, canvas); ctl.target.set(0, 0.55, 0); ctl.enableDamping = true; ctl.minDistance = 2.6; ctl.maxDistance = 12; ctl.maxPolarAngle = Math.PI / 2 - 0.04; ctl.autoRotate = true; ctl.autoRotateSpeed = 0.7;
ctl.addEventListener("start", () => { ctl.autoRotate = false; });
const floor = new THREE.Mesh(new THREE.CircleGeometry(9, 72), new THREE.MeshStandardMaterial({ color: 0x0d131c, roughness: 0.85, metalness: 0.1 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
const ring = new THREE.Mesh(new THREE.RingGeometry(3.6, 3.63, 96), new THREE.MeshBasicMaterial({ color: 0x1f2a3a })); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.002; scene.add(ring);
const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(3, 7, 4); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 20 }); sun.shadow.radius = 4; scene.add(sun);
scene.add(new THREE.HemisphereLight(0xbfd4ff, 0x0b0f16, 0.5));
function size() { const r = canvas.parentNode.getBoundingClientRect(); renderer.setSize(r.width, r.height, false); cam.aspect = r.width / Math.max(1, r.height); cam.updateProjectionMatrix(); }
new ResizeObserver(size).observe(canvas.parentNode); size();
(function loop() { ctl.update(); renderer.render(scene, cam); requestAnimationFrame(loop); })();

// ---- state, panel, drawing ----
let car = null, S = null, ST = null, mode = "build", shown = null, builds = [];
function free(o) { o.traverse((x) => { if (x.geometry) x.geometry.dispose(); if (x.material) x.material.dispose(); }); }
function draw() {
  if (shown) { scene.remove(shown); free(shown); }
  const r = buildCar(mode === "stock" ? ST : S); shown = r.car; scene.add(shown);
  $("gFit").innerHTML = r.fit.map((f) => '<span style="color:var(--' + (f[0] || "muted") + ')">' + esc(f[1]) + "</span>").join(" ");
}
const NUM = { gTint: ["tint", (v) => v + "%"], gDrop: ["drop", (v) => (v > 0 ? "+" : "") + v + " mm"], gRim: ["rim", (v) => v + "″"], gJ: ["j", (v) => v + "J"], gET: ["et", (v) => "ET " + v], gTw: ["tw", (v) => v + " mm"], gTp: ["tp", (v) => v + "%"] };
function fill() {
  $("gBody").value = S.body; $("gPaint").value = S.paint; $("gFinish").value = S.finish; $("gStyle").value = S.style; $("gRimC").value = S.rimC; $("gCal").value = S.cal; $("gChrome").checked = S.chrome;
  Object.keys(NUM).forEach((id) => { $(id).value = S[NUM[id][0]]; $(id + "O").textContent = NUM[id][1](S[NUM[id][0]]); });
  $("gTintW").hidden = S.tint >= 70;
  document.querySelectorAll("#gSw button").forEach((b) => b.classList.toggle("on", b.dataset.c === S.paint));
}
function change() {
  S.body = $("gBody").value; S.paint = $("gPaint").value; S.finish = $("gFinish").value; S.style = $("gStyle").value; S.rimC = $("gRimC").value; S.cal = $("gCal").value; S.chrome = $("gChrome").checked;
  Object.keys(NUM).forEach((id) => { S[NUM[id][0]] = +$(id).value; });
  mode = "build"; document.querySelectorAll("#gMode button").forEach((b) => b.classList.toggle("on", b.dataset.m === "build"));
  fill(); draw(); repaint();
}
$("panel").addEventListener("input", (e) => { if (e.target.closest("section.photo")) return; change(); });
$("gBody").addEventListener("change", () => { const t = TYPES[$("gBody").value]; ST = stock(car, $("gBody").value); Object.assign(S, { rim: t.rim, j: t.j, et: t.et, tw: t.tw, tp: t.tp }); fill(); change(); });
$("gSw").innerHTML = SWATCH.map((c) => '<button data-c="' + c[0] + '" title="' + esc(c[1]) + '" aria-label="' + esc(c[1]) + '" style="background:' + c[0] + '"></button>').join("");
$("gSw").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; $("gPaint").value = b.dataset.c; change(); };
$("gMode").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; mode = b.dataset.m; document.querySelectorAll("#gMode button").forEach((x) => x.classList.toggle("on", x === b)); draw(); };
$("gReset").onclick = () => { S = Object.assign({}, ST); fill(); draw(); repaint(); };
$("gShot").onclick = () => {
  renderer.render(scene, cam); const a = document.createElement("a");
  a.href = canvas.toDataURL("image/png"); a.download = "garage-" + String(car.title || "car").replace(/[^\w]+/g, "-").slice(0, 40) + ".png"; a.click(); toast(T("Picture saved"));
};

// ---- saved builds (setting autoGarage: newest first, one per car for now) ----
function drawSaved() {
  $("gSaved").innerHTML = builds.map((b, i) => '<div><span title="' + esc(b.car.title) + '">' + (b.key === key ? "● " : "") + esc(b.car.title) + '</span><button data-o="' + i + '">' + esc(T("Open")) + '</button><button data-x="' + i + '" aria-label="' + esc(T("Delete")) + '">×</button></div>').join("");
}
$("gSaved").onclick = (e) => {
  const o = e.target.dataset.o, x = e.target.dataset.x;
  if (o != null) { const b = builds[+o]; try { localStorage["autoGarage:" + b.key] = JSON.stringify(b.car); } catch (er) {} location.hash = encodeURIComponent(b.key); location.reload(); }
  if (x != null) { builds.splice(+x, 1); DB.setSetting("autoGarage", builds).then(() => toast(T("Removed"))); drawSaved(); }
};
$("gSave").onclick = () => {
  const snap = { key, title: car.title, price: car.price, year: car.year, body: car.body, src: car.src, url: car.url, image: car.image || (car.photos || [])[0] || "", photos: (car.photos || []).slice(0, 6), specs: car.specs || {} };
  builds = [{ key, at: new Date().toISOString(), s: Object.assign({}, S), car: snap }].concat(builds.filter((b) => b.key !== key)).slice(0, 30);
  DB.setSetting("autoGarage", builds).then(() => { toast(T("Build saved")); drawSaved(); }).catch(() => toast(T("Couldn’t save. Check the connection.")));
};

// ---- repaint the real listing photo: click the paint, the same-coloured area around it takes the new colour (shading kept) ----
const pc = $("gPhoto"), px = pc.getContext("2d", { willReadFrequently: true });
let photos = [], pI = 0, orig = null, mask = null, seed = null;
function phMsg(t) { $("gPhMsg").textContent = t ? T(t) : ""; }
function hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2; let h = 0, s = 0;
  if (mx !== mn) { const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; }
  return [h, s, l];
}
function rgb(h, s, l) {
  if (!s) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q, f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}
async function photoSrc(u) {
  const A = window.checkerauto;
  if (A && A.fetchImage) { const r = await A.fetchImage(u).catch(() => null); if (r && r.b64) return "data:" + (r.type || "image/jpeg") + ";base64," + r.b64; }
  return u;
}
async function loadPhoto(i) {
  mask = null; seed = null; orig = null; if (!photos.length) { pc.hidden = true; return phMsg("No photos for this car."); }
  pI = (i + photos.length) % photos.length; phMsg("Loading the photo…");
  const img = new Image(); img.crossOrigin = "anonymous"; img.referrerPolicy = "no-referrer";
  img.onload = () => {
    const sc = Math.min(1, 900 / img.naturalWidth); pc.width = Math.round(img.naturalWidth * sc); pc.height = Math.round(img.naturalHeight * sc);
    px.drawImage(img, 0, 0, pc.width, pc.height); pc.hidden = false;
    try { orig = px.getImageData(0, 0, pc.width, pc.height); phMsg("Photo " + (pI + 1) + " / " + photos.length + ". Click the paint on the car."); }
    catch (e) { orig = null; phMsg(window.checkerauto ? "This photo can’t be repainted." : "This site’s photos can’t be repainted in the browser. Open the Garage in the CheckerAuto desktop app."); }
  };
  img.onerror = () => { pc.hidden = true; phMsg(window.checkerauto ? "Couldn’t load this photo." : "This site’s photos can’t be repainted in the browser. Open the Garage in the CheckerAuto desktop app."); };
  img.src = await photoSrc(photos[pI]);
}
function pick(x, y) {   // flood fill from the clicked pixel: same hue (colourful paint) or same lightness band (black/white/grey/silver paint)
  const W = pc.width, H = pc.height, d = orig.data, tol = +$("gTol").value, i0 = (y * W + x) * 4, s0 = hsl(d[i0], d[i0 + 1], d[i0 + 2]), grey = s0[1] < 0.2;
  const ok = (i) => {
    const c = hsl(d[i], d[i + 1], d[i + 2]);
    if (grey) return c[1] < 0.2 + tol / 300 && Math.abs(c[2] - s0[2]) < tol / 110;
    const dh = Math.min(Math.abs(c[0] - s0[0]), 1 - Math.abs(c[0] - s0[0])) * 360;
    return dh < tol * 0.8 && Math.abs(c[1] - s0[1]) < 0.15 + tol / 160 && c[2] > 0.06 && c[2] < 0.97;
  };
  const m = new Uint8Array(W * H), st = [y * W + x]; let n = 0;
  while (st.length) {
    const p = st.pop(); if (m[p]) continue; if (!ok(p * 4)) { m[p] = 2; continue; }
    m[p] = 1; n++; const px0 = p % W;
    if (px0 > 0) st.push(p - 1); if (px0 < W - 1) st.push(p + 1); if (p >= W) st.push(p - W); if (p < W * (H - 1)) st.push(p + W);
  }
  mask = m; seed = s0; return n / (W * H);
}
function repaint() {
  if (!orig || !mask) return;
  const out = new ImageData(new Uint8ClampedArray(orig.data), orig.width, orig.height), d = out.data, tc = new THREE.Color(S.paint), t = hsl(tc.r * 255, tc.g * 255, tc.b * 255);
  for (let p = 0; p < mask.length; p++) {
    if (mask[p] !== 1) continue; const i = p * 4, c = hsl(d[i], d[i + 1], d[i + 2]), l = Math.max(0, Math.min(1, t[2] + (c[2] - seed[2]) * (t[2] < 0.15 || t[2] > 0.85 ? 0.7 : 1)));
    const o = rgb(t[0], t[1], l); d[i] = o[0]; d[i + 1] = o[1]; d[i + 2] = o[2];
  }
  px.putImageData(out, 0, 0);
}
pc.onclick = (e) => {
  if (!orig) return; const r = pc.getBoundingClientRect(), x = Math.floor((e.clientX - r.left) / r.width * pc.width), y = Math.floor((e.clientY - r.top) / r.height * pc.height);
  const share = pick(x, y); repaint(); phMsg("Repainted " + Math.round(share * 100) + "% of the photo. Too much or too little? Change Area size and click again.");
};
$("gPrev").onclick = () => loadPhoto(pI - 1); $("gNext").onclick = () => loadPhoto(pI + 1);
$("gOrig").onclick = () => { if (orig) { mask = null; px.putImageData(orig, 0, 0); phMsg("Click the paint on the car."); } };

// ---- start: login, owner check (tested on the owner's account first), the car, its saved build ----
async function loadCar() {
  try { const c = JSON.parse(localStorage["autoGarage:" + key] || "null"); if (c && c.key === key) return c; } catch (e) {}
  const b = builds.find((x) => x.key === key); if (b) return b.car;
  for (const tb of ["cars", "cars_shared"]) { const r = await DB.sb.from(tb).select("*").eq("key", key).maybeSingle().catch(() => ({})); if (r && r.data) return r.data; }
  return null;
}
(async function start() {
  const msg = (t) => { $("msg").textContent = T(t); $("msg").hidden = false; };
  if (!key) return msg("No car chosen. Open the Garage from a car (right-click > Garage).");
  if (!(await DB.session().catch(() => null))) return msg("Log in to CheckerAuto first, then open the Garage again.");
  const [own, saved] = await Promise.all([DB.getSetting("autoCrawl").catch(() => null), DB.getSetting("autoGarage").catch(() => null)]);
  if (!own) return msg("The Garage is being tested and is only on for the owner’s account for now.");
  builds = Array.isArray(saved) ? saved : [];
  car = await loadCar(); if (!car) return msg("This car isn’t in the list any more");
  const type = typeOf(car), b = builds.find((x) => x.key === key);
  ST = stock(car, type); S = Object.assign({}, ST, b ? b.s : {}); if (b && b.s.body !== type) ST = stock(car, b.s.body);
  document.title = car.title + " · Garage";
  $("gTitle").textContent = car.title;
  $("gSub").textContent = [car.year, car.price ? Math.round(car.price).toLocaleString("pl-PL") + " zł" : "", car.src].filter(Boolean).join(" · ");
  $("msg").hidden = true; $("panel").hidden = false; fill(); draw(); drawSaved();
  photos = (car.photos && car.photos.length ? car.photos : car.image ? [car.image] : []).slice(0, 12); loadPhoto(0);
  window.__garage = { S: () => S, fit: () => $("gFit").textContent, buildCar };   // for tools/auto-test/smoke.js
})();
