/* The sliding mile on the map: the class location unit from station w0 to w1, the same
   shape as lrs.window (DECISIONS C42). Each centerline segment between the two stations is
   widened by the half width along its own normal, the outer side of each bend gets a round
   join, and the ends are flat. Built from the true centerline vertices in
   data/centerline.json. The two sides form one ring that can cross itself on the inner side
   of bends, and the outline is the outer boundary of that ring. Plain JavaScript, no map
   library, so a test can run it alone. */
(function (root) {
  'use strict';

  const A = 6378137.0;                 // GRS 80
  const F = 1 / 298.257222101;
  const E2 = F * (2 - F);
  const FT = 1200 / 3937;              // metres in a US survey foot (EPSG:2276)
  const QUAD = 16;                     // arc segments per quarter circle, as lrs.corridor

  // Feet per degree of longitude and latitude at a latitude (local plane on the ellipsoid).
  function scale(lat) {
    const r = lat * Math.PI / 180;
    const s = Math.sin(r);
    const w = 1 - E2 * s * s;
    const m = A * (1 - E2) / Math.pow(w, 1.5);
    const n = A / Math.sqrt(w);
    return {kx: n * Math.cos(r) * Math.PI / 180 / FT, ky: m * Math.PI / 180 / FT};
  }

  function index(st, s) {
    let lo = 0;
    let hi = st.length - 1;
    if (s <= st[0]) return 0;
    if (s >= st[hi]) return hi - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (st[mid] <= s) lo = mid; else hi = mid;
    }
    return lo;
  }

  function at(cl, s) {
    const st = cl.station;
    const i = index(st, s);
    const t = st[i + 1] > st[i] ? Math.max(0, Math.min(1, (s - st[i]) / (st[i + 1] - st[i]))) : 0;
    return [cl.lon[i] + (cl.lon[i + 1] - cl.lon[i]) * t, cl.lat[i] + (cl.lat[i + 1] - cl.lat[i]) * t];
  }

  // The centerline from w0 to w1 as [lon, lat] points: both ends and every vertex between.
  function substring(cl, w0, w1) {
    const st = cl.station;
    const out = [at(cl, w0)];
    for (let i = index(st, w0) + 1; i < st.length && st[i] < w1; i++) {
      if (st[i] > w0) out.push([cl.lon[i], cl.lat[i]]);
    }
    out.push(at(cl, w1));
    return out;
  }

  // Parameters (t on a-b, u on c-d) where two segments meet, ends included, or null.
  function meet(a, b, c, d) {
    const rx = b[0] - a[0];
    const ry = b[1] - a[1];
    const sx = d[0] - c[0];
    const sy = d[1] - c[1];
    const den = rx * sy - ry * sx;
    if (Math.abs(den) < 1e-12) return null;
    const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den;
    const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
    const e = 1e-9;
    return t >= -e && t <= 1 + e && u >= -e && u <= 1 + e ? [Math.max(0, Math.min(1, t)), Math.max(0, Math.min(1, u))] : null;
  }

  // One side of the window: side +1 is the left of the direction of stationing.
  function edge(p, h, side) {
    const n = p.length - 1;
    const u = [];
    for (let k = 0; k < n; k++) {
      const dx = p[k + 1][0] - p[k][0];
      const dy = p[k + 1][1] - p[k][1];
      const len = Math.hypot(dx, dy);
      u.push([dx / len, dy / len]);
    }
    const off = function (q, k) { return [q[0] - side * h * u[k][1], q[1] + side * h * u[k][0]]; };
    const out = [off(p[0], 0)];
    for (let k = 0; k < n; k++) {
      out.push(off(p[k + 1], k));
      if (k === n - 1) break;
      const turn = u[k][0] * u[k + 1][1] - u[k][1] * u[k + 1][0];
      const dot = u[k][0] * u[k + 1][0] + u[k][1] * u[k + 1][1];
      const outer = side * turn < 0;
      if (Math.abs(turn) < 1e-12 && dot > 0) {
        out.push(off(p[k + 1], k + 1));
      } else if (outer) {
        const a0 = Math.atan2(side * u[k][0], -side * u[k][1]);
        let a1 = Math.atan2(side * u[k + 1][0], -side * u[k + 1][1]);
        let da = a1 - a0;
        if (side > 0 && da > 0) da -= 2 * Math.PI;
        if (side < 0 && da < 0) da += 2 * Math.PI;
        const m = Math.max(1, Math.round(Math.abs(da) / (Math.PI / 2 / QUAD)));
        for (let j = 1; j < m; j++) {
          const a = a0 + da * j / m;
          out.push([p[k + 1][0] + h * Math.cos(a), p[k + 1][1] + h * Math.sin(a)]);
        }
        out.push(off(p[k + 1], k + 1));
      } else {
        out.push([p[k + 1][0], p[k + 1][1]]);
        out.push(off(p[k + 1], k + 1));
      }
    }
    return out;
  }

  // The outer boundary of a ring that crosses itself: split every segment where it meets
  // another one, then walk the outer face from the westernmost point, always taking the
  // leftmost turn (the outside stays on the left, the window on the right). Null when the
  // walk does not close.
  function outline(ring) {
    const segs = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-9) segs.push([a, b]);
    }
    const m = segs.length;
    const cuts = segs.map(function (s) { return [[0, s[0]], [1, s[1]]]; });
    for (let i = 0; i < m; i++) {
      const a = segs[i][0];
      const b = segs[i][1];
      const ax0 = Math.min(a[0], b[0]);
      const ax1 = Math.max(a[0], b[0]);
      const ay0 = Math.min(a[1], b[1]);
      const ay1 = Math.max(a[1], b[1]);
      for (let j = i + 2; j < m; j++) {
        if (i === 0 && j === m - 1) continue;
        const c = segs[j][0];
        const d = segs[j][1];
        if (Math.max(c[0], d[0]) < ax0 || Math.min(c[0], d[0]) > ax1 ||
            Math.max(c[1], d[1]) < ay0 || Math.min(c[1], d[1]) > ay1) continue;
        const tu = meet(a, b, c, d);
        if (!tu) continue;
        let x;
        if (tu[0] === 0) x = a; else if (tu[0] === 1) x = b;
        else if (tu[1] === 0) x = c; else if (tu[1] === 1) x = d;
        else x = [a[0] + (b[0] - a[0]) * tu[0], a[1] + (b[1] - a[1]) * tu[0]];
        cuts[i].push([tu[0], x]);
        cuts[j].push([tu[1], x]);
      }
    }
    const key = function (q) { return Math.round(q[0] * 1e4) + ',' + Math.round(q[1] * 1e4); };
    const nodes = new Map();
    const node = function (q) {
      const k = key(q);
      if (!nodes.has(k)) nodes.set(k, {p: q, out: new Set()});
      return k;
    };
    cuts.forEach(function (c) {
      c.sort(function (x, y) { return x[0] - y[0]; });
      for (let i = 0; i + 1 < c.length; i++) {
        const k0 = node(c[i][1]);
        const k1 = node(c[i + 1][1]);
        if (k0 === k1) continue;
        nodes.get(k0).out.add(k1);
        nodes.get(k1).out.add(k0);
      }
    });
    let start = null;
    nodes.forEach(function (v, k) {
      if (!start || v.p[0] < nodes.get(start).p[0] ||
          (v.p[0] === nodes.get(start).p[0] && v.p[1] < nodes.get(start).p[1])) start = k;
    });
    if (!start) return null;
    const path = [nodes.get(start).p];
    let cur = start;
    let din = [0, 1];
    for (let step = 0; step < 4 * nodes.size + 8; step++) {
      const c = nodes.get(cur);
      let best = null;
      let bestTurn = -Infinity;
      c.out.forEach(function (k) {
        const q = nodes.get(k).p;
        const dx = q[0] - c.p[0];
        const dy = q[1] - c.p[1];
        let turn = Math.atan2(din[0] * dy - din[1] * dx, din[0] * dx + din[1] * dy);
        if (turn >= Math.PI - 1e-12) turn = -Math.PI;
        if (turn > bestTurn) { bestTurn = turn; best = k; }
      });
      if (best === null) return null;
      if (best === start) { path.push(path[0]); return path; }
      const q = nodes.get(best).p;
      const len = Math.hypot(q[0] - c.p[0], q[1] - c.p[1]);
      din = [(q[0] - c.p[0]) / len, (q[1] - c.p[1]) / len];
      path.push(q);
      cur = best;
    }
    return null;
  }

  // The outline of the window from w0 to w1 as a closed ring of [lon, lat].
  function windowRing(cl, w0, w1, half) {
    const h = half == null ? cl.half_width_ft : half;
    const ll = substring(cl, w0, w1);
    const lat0 = ll[Math.floor(ll.length / 2)][1];
    const lon0 = ll[Math.floor(ll.length / 2)][0];
    const k = scale(lat0);
    // planar feet around the middle of the window, without repeated points
    const p = [];
    ll.forEach(function (q) {
      const xy = [(q[0] - lon0) * k.kx, (q[1] - lat0) * k.ky];
      const last = p[p.length - 1];
      if (!last || Math.hypot(xy[0] - last[0], xy[1] - last[1]) > 1e-6) p.push(xy);
    });
    if (p.length < 2) return [];
    const left = edge(p, h, 1);
    const right = edge(p, h, -1);
    const ring = left.concat(right.reverse());
    let clean = outline(ring);
    if (!clean) { clean = ring.slice(); clean.push(ring[0]); }
    return clean.map(function (q) { return [lon0 + q[0] / k.kx, lat0 + q[1] / k.ky]; });
  }

  root.ClasslocWindow = {windowRing: windowRing, substring: substring, scale: scale};
})(typeof window !== 'undefined' ? window : this);
