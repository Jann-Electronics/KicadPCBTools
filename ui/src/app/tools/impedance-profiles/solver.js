/*
 * ImpSolver — 2D quasi-static field solver for PCB transmission lines.
 *
 * Finite-volume Laplace equation on a graded rectilinear grid (half domain,
 * using the left/right symmetry of every supported structure), solved with
 * MIC(0)-preconditioned conjugate gradients. Capacitance per unit length is
 * taken from the charge on the signal conductor, once with the real
 * dielectrics and once in air:  Z = eta0 / sqrt(C * C_air),  eeff = C / C_air.
 *
 * All lengths are in mm (any consistent unit works; only ratios matter).
 */
(function (G) {
  'use strict';

  var ETA0 = 376.730313668; // 1 / (c0 * eps0), ohm
  var C0 = 299792458;       // m/s

  // ---------------------------------------------------------------- grid --

  // Graded 1D axis: every value in `keys` becomes a grid line; spacing is
  // hMin at the points in `fine` and grows linearly with distance from them.
  function gradedAxis(keys, fine, hMin, growth, hMax) {
    keys = keys.slice().sort(function (a, b) { return a - b; });
    var lo = keys[0], hi = keys[keys.length - 1];
    var tol = hMin * 0.04;
    var K = [lo];
    for (var i = 1; i < keys.length; i++) {
      if (keys[i] - K[K.length - 1] > tol) K.push(keys[i]);
    }
    if (K.length === 1) K.push(hi); else K[K.length - 1] = hi;

    var g = growth - 1;
    function h(x) {
      var d = Infinity;
      for (var i = 0; i < fine.length; i++) {
        var t = Math.abs(x - fine[i]);
        if (t < d) d = t;
      }
      return Math.min(hMax, hMin + g * d);
    }

    var out = [K[0]];
    for (var s = 0; s < K.length - 1; s++) {
      var a = K[s], b = K[s + 1];
      var raw = [a], x = a;
      while (x < b) { x += h(x); raw.push(x); }
      var n = raw.length;
      var S = (n - 2) + (b - raw[n - 2]) / (raw[n - 1] - raw[n - 2]);
      var N = Math.max(1, Math.round(S));
      for (var k = 1; k < N; k++) {
        var t = k * S / N, idx = Math.floor(t), fr = t - idx;
        out.push(raw[idx] + fr * (raw[idx + 1] - raw[idx]));
      }
      out.push(b);
    }
    return out;
  }

  // ------------------------------------------------------------ geometry --

  // g = {
  //   kind: 'single' | 'diff', coplanar: bool,
  //   W1 (base width), etch (Altium etch factor T/((W1-W2)/2), 0 = none),
  //   T (copper thickness), gap (pair spacing, base to base), clr (to coplanar ground),
  //   baseBottom: bool (wide side of the trapezoid faces down),
  //   ys: y of trace bottom, slabs: [{y0, y1, er}] bottom to top,
  //   gndBottom, gndTop: reference plane at the bottom / top of the slabs,
  //   mask: null | {er, c1, c2}  (conformal coat; only for surface traces)
  // }
  function topWidth(g) {
    if (!(g.etch > 0)) return g.W1;
    return g.W1 - 2 * g.T / g.etch;
  }

  function buildModel(g, res, growth) {
    var T = g.T, W1 = g.W1, W2 = topWidth(g);
    if (!(W2 > 0)) throw new Error('The top width W2 is negative: lower the etch factor or widen W1.');
    if (!(T > 0) || !(W1 > 0)) throw new Error('Copper width and thickness must be greater than zero.');
    var rec = (W1 - W2) / 2;             // edge recession at the top of the trace
    var diff = g.kind === 'diff';
    var gap = diff ? g.gap : 0;
    if (diff && !(gap > 0)) throw new Error('The gap between tracks must be greater than zero.');
    if (g.coplanar && !(g.clr > 0)) throw new Error('The coplanar gap to ground must be greater than zero.');

    var slabs = g.slabs;
    var yS0 = slabs[0].y0, yS1 = slabs[slabs.length - 1].y1;
    var ys = g.ys, yt = ys + T;
    if (!g.gndBottom && !g.gndTop) throw new Error('At least one reference plane is needed.');
    var Hs = Infinity;
    if (g.gndBottom) Hs = Math.min(Hs, ys - yS0);
    if (g.gndTop) Hs = Math.min(Hs, yS1 - yt);
    if (!(Hs > 0)) throw new Error('The distance to the reference plane must be greater than zero.');

    // edges at the base (half domain, x >= 0)
    var xIn = diff ? gap / 2 : 0;
    var xOut = diff ? gap / 2 + W1 : W1 / 2;
    var xg = g.coplanar ? xOut + g.clr : Infinity;
    var span = g.coplanar ? xg : xOut;
    var E = 20 * Hs + 3 * span;
    var xMax = span + E;
    var yMin = g.gndBottom ? yS0 : yS0 - E;
    var yMax = g.gndTop ? yS1 : yS1 + E;

    var f = Math.min(T, W2, Hs);
    if (diff) f = Math.min(f, gap);
    if (g.coplanar) f = Math.min(f, g.clr);
    var hMin = f / res;

    var mask = g.mask && g.mask.er > 0 ? g.mask : null;
    var c1 = mask ? mask.c1 : 0, c2 = mask ? mask.c2 : 0;

    var xk = [0, xMax, xOut, xOut - rec];
    var xf = [xOut, xOut - rec];
    if (diff) { xk.push(xIn, xIn + rec); xf.push(xIn, xIn + rec); }
    if (g.coplanar) { xk.push(xg, xg + rec); xf.push(xg, xg + rec); }
    if (mask && c2 > 0) {
      xk.push(xOut + c2, xOut - rec + c2);
      if (diff) xk.push(xIn - c2, xIn + rec - c2);
      if (g.coplanar) xk.push(xg - c2, xg + rec - c2);
    }
    var yk = [yMin, yMax, ys, yt];
    for (var i = 0; i < slabs.length; i++) yk.push(slabs[i].y0, slabs[i].y1);
    if (mask) { if (c1 > 0) yk.push(ys + c1); if (c2 > 0) yk.push(yt + c2); }
    var yf = [ys, yt];

    xk = xk.filter(function (v) { return v >= 0 && v <= xMax; });
    yk = yk.filter(function (v) { return v >= yMin && v <= yMax; });
    var xs = gradedAxis(xk, xf, hMin, growth, Infinity);
    var yv = gradedAxis(yk, yf, hMin, growth, Infinity);

    var tol = hMin * 1e-6;
    function recessAt(y) { // 0 at the base, rec at the top
      var t = g.baseBottom ? (y - ys) / T : (yt - y) / T;
      return rec * Math.min(1, Math.max(0, t));
    }
    function condAt(x, y) { // 1 signal, 0 ground, -1 dielectric
      if (y < ys - tol || y > yt + tol) return -1;
      var d = recessAt(y);
      if (diff) { if (x >= xIn + d - tol && x <= xOut - d + tol) return 1; }
      else if (x <= xOut - d + tol) return 1;
      if (g.coplanar && x >= xg + d - tol) return 0;
      return -1;
    }
    function inMask(x, y) {
      if (!mask || y < ys) return false;
      if (y <= ys + c1) return true;
      if (y > yt + c2) return false;
      var d = recessAt(Math.min(y, yt));
      if (diff) { if (x >= xIn + d - c2 && x <= xOut - d + c2) return true; }
      else if (x <= xOut - d + c2) return true;
      if (g.coplanar && x >= xg + d - c2) return true;
      return false;
    }
    function slabEr(y) {
      for (var i = 0; i < slabs.length; i++) if (y >= slabs[i].y0 && y < slabs[i].y1) return slabs[i].er;
      return 1;
    }

    var nx = xs.length, ny = yv.length;
    var node = new Int8Array(nx * ny);
    for (var j = 0; j < ny; j++) {
      for (var i2 = 0; i2 < nx; i2++) node[j * nx + i2] = condAt(xs[i2], yv[j]);
    }
    var eps = new Float64Array((nx - 1) * (ny - 1));
    for (var j2 = 0; j2 < ny - 1; j2++) {
      var yc = 0.5 * (yv[j2] + yv[j2 + 1]);
      var er = slabEr(yc);
      for (var i3 = 0; i3 < nx - 1; i3++) {
        var xc = 0.5 * (xs[i3] + xs[i3 + 1]);
        eps[j2 * (nx - 1) + i3] = inMask(xc, yc) ? mask.er : er;
      }
    }
    return {
      xs: xs, ys: yv, nx: nx, ny: ny, node: node, eps: eps,
      W2: W2, xMax: xMax, yMin: yMin, yMax: yMax, Hs: Hs
    };
  }

  // -------------------------------------------------------------- solver --

  function assemble(m, eps) {
    var nx = m.nx, ny = m.ny, xs = m.xs, ys = m.ys, N = nx * ny, nc = nx - 1;
    var aE = new Float64Array(N), aN = new Float64Array(N);
    for (var j = 0; j < ny; j++) {
      for (var i = 0; i < nx; i++) {
        var k = j * nx + i, e1, e2;
        if (i < nx - 1) {
          e1 = j < ny - 1 ? eps[j * nc + i] * (ys[j + 1] - ys[j]) : 0;
          e2 = j > 0 ? eps[(j - 1) * nc + i] * (ys[j] - ys[j - 1]) : 0;
          aE[k] = (e1 + e2) / (2 * (xs[i + 1] - xs[i]));
        }
        if (j < ny - 1) {
          e1 = i < nx - 1 ? eps[j * nc + i] * (xs[i + 1] - xs[i]) : 0;
          e2 = i > 0 ? eps[j * nc + i - 1] * (xs[i] - xs[i - 1]) : 0;
          aN[k] = (e1 + e2) / (2 * (ys[j + 1] - ys[j]));
        }
      }
    }
    return { aE: aE, aN: aN };
  }

  // Solves with the signal conductor at 1 V and every ground at 0 V.
  // symOdd: the x = 0 symmetry line is held at 0 V (odd mode); otherwise it
  // is a Neumann (zero normal field) boundary.
  function solveMode(m, eps, symOdd, tol) {
    var nx = m.nx, ny = m.ny, N = nx * ny, node = m.node;
    var A = assemble(m, eps), aE = A.aE, aN = A.aN;

    var fixed = new Uint8Array(N), phi = new Float64Array(N);
    for (var j = 0; j < ny; j++) {
      for (var i = 0; i < nx; i++) {
        var k = j * nx + i;
        if (node[k] >= 0 || j === 0 || j === ny - 1 || i === nx - 1 || (symOdd && i === 0)) {
          fixed[k] = 1;
          phi[k] = node[k] === 1 ? 1 : 0;
        }
      }
    }
    var free = [];
    for (var k2 = 0; k2 < N; k2++) if (!fixed[k2]) free.push(k2);
    var F = Int32Array.from(free), nf = F.length;

    // couplings inside the free system, diagonal, right-hand side
    var cE = new Float64Array(N), cN = new Float64Array(N);
    var D = new Float64Array(N), b = new Float64Array(N);
    for (var q = 0; q < nf; q++) {
      var k3 = F[q];
      var w = k3 - 1, s = k3 - nx, e = k3 + 1, n = k3 + nx;
      D[k3] = aE[k3] + aE[w] + aN[k3] + aN[s];
      cE[k3] = fixed[e] ? 0 : aE[k3];
      cN[k3] = fixed[n] ? 0 : aN[k3];
      b[k3] = aE[k3] * (fixed[e] ? phi[e] : 0) + aE[w] * (fixed[w] ? phi[w] : 0) +
              aN[k3] * (fixed[n] ? phi[n] : 0) + aN[s] * (fixed[s] ? phi[s] : 0);
    }

    // MIC(0) factorisation
    var alpha = 0.97, d = new Float64Array(N);
    for (var q2 = 0; q2 < nf; q2++) {
      var k4 = F[q2], w2 = k4 - 1, s2 = k4 - nx, v = D[k4];
      if (cE[w2]) v -= cE[w2] * (cE[w2] + alpha * cN[w2]) / d[w2];
      if (cN[s2]) v -= cN[s2] * (cN[s2] + alpha * cE[s2]) / d[s2];
      d[k4] = v > 1e-3 * D[k4] ? v : D[k4];
    }

    var x = new Float64Array(N), r = new Float64Array(N), z = new Float64Array(N);
    var p = new Float64Array(N), Ap = new Float64Array(N);
    function precond(rr, zz) {
      var q, k, t;
      for (q = 0; q < nf; q++) {
        k = F[q];
        zz[k] = (rr[k] + cE[k - 1] * zz[k - 1] + cN[k - nx] * zz[k - nx]) / d[k];
      }
      for (q = nf - 1; q >= 0; q--) {
        k = F[q];
        t = cE[k] * zz[k + 1] + cN[k] * zz[k + nx];
        if (t) zz[k] += t / d[k];
      }
    }
    var bn = 0;
    for (var q3 = 0; q3 < nf; q3++) { var kk = F[q3]; r[kk] = b[kk]; bn += b[kk] * b[kk]; }
    bn = Math.sqrt(bn) || 1;
    precond(r, z);
    var rz = 0;
    for (var q4 = 0; q4 < nf; q4++) { var k5 = F[q4]; p[k5] = z[k5]; rz += r[k5] * z[k5]; }
    var it = 0, maxIt = 20000, rn = bn;
    for (; it < maxIt; it++) {
      var pAp = 0, q5, k6;
      for (q5 = 0; q5 < nf; q5++) {
        k6 = F[q5];
        var a = D[k6] * p[k6] - cE[k6] * p[k6 + 1] - cE[k6 - 1] * p[k6 - 1] -
                cN[k6] * p[k6 + nx] - cN[k6 - nx] * p[k6 - nx];
        Ap[k6] = a; pAp += p[k6] * a;
      }
      var al = rz / pAp; rn = 0;
      for (q5 = 0; q5 < nf; q5++) {
        k6 = F[q5];
        x[k6] += al * p[k6]; r[k6] -= al * Ap[k6]; rn += r[k6] * r[k6];
      }
      if (Math.sqrt(rn) < tol * bn) { it++; break; }
      precond(r, z);
      var rz2 = 0;
      for (q5 = 0; q5 < nf; q5++) { k6 = F[q5]; rz2 += r[k6] * z[k6]; }
      var be = rz2 / rz; rz = rz2;
      for (q5 = 0; q5 < nf; q5++) { k6 = F[q5]; p[k6] = z[k6] + be * p[k6]; }
    }
    for (var q6 = 0; q6 < nf; q6++) phi[F[q6]] = x[F[q6]];

    // charge on the signal conductor (units of eps0, per unit length)
    var Q = 0;
    for (var k7 = 0; k7 < N; k7++) {
      if (node[k7] !== 1) continue;
      var i7 = k7 % nx, j7 = (k7 - i7) / nx;
      if (i7 < nx - 1) Q += aE[k7] * (1 - phi[k7 + 1]);
      if (i7 > 0) Q += aE[k7 - 1] * (1 - phi[k7 - 1]);
      if (j7 < ny - 1) Q += aN[k7] * (1 - phi[k7 + nx]);
      if (j7 > 0) Q += aN[k7 - nx] * (1 - phi[k7 - nx]);
    }
    return { Q: Q, phi: phi, iters: it };
  }

  // ------------------------------------------------------------- results --

  function modeZ(m, symOdd, scale, tol, keepField) {
    var air = new Float64Array(m.eps.length).fill(1);
    var sd = solveMode(m, m.eps, symOdd, tol);
    var sa = solveMode(m, air, symOdd, tol);
    var C = sd.Q * scale, Ca = sa.Q * scale;
    return {
      Z: ETA0 / Math.sqrt(C * Ca), eeff: C / Ca,
      C: C, Ca: Ca, iters: sd.iters + sa.iters,
      phi: keepField ? sd.phi : null
    };
  }

  function precisionParams(p) {
    // grid-convergence error vs. a 500x500 reference: fast ~0.5 %, normal ~0.15 %, fine ~0.05 %
    if (p === 'fast') return { res: 12, growth: 1.14, tol: 1e-9 };
    if (p === 'fine') return { res: 40, growth: 1.04, tol: 1e-10 };
    return { res: 24, growth: 1.07, tol: 1e-10 };
  }

  // opts: {precision: 'fast'|'normal'|'fine', oddOnly: bool, field: bool}
  function compute(g, opts) {
    opts = opts || {};
    var t0 = Date.now();
    var P = precisionParams(opts.precision);
    var m = buildModel(g, P.res, P.growth);
    var out = { kind: g.kind, W1: g.W1, W2: m.W2, grid: m.nx + '×' + m.ny };
    var primary;
    if (g.kind === 'diff') {
      var odd = modeZ(m, true, 1, P.tol, opts.field);
      primary = odd;
      out.Zodd = odd.Z; out.eeffOdd = odd.eeff;
      out.Zdiff = 2 * odd.Z;
      out.Z = out.Zdiff;
      out.eeff = odd.eeff;
      out.iters = odd.iters;
      if (!opts.oddOnly) {
        var even = modeZ(m, false, 1, P.tol, false);
        out.Zeven = even.Z; out.eeffEven = even.eeff;
        out.Zcomm = even.Z / 2;
        out.iters += even.iters;
      }
    } else {
      var se = modeZ(m, false, 2, P.tol, opts.field);
      primary = se;
      out.Z = se.Z; out.eeff = se.eeff; out.iters = se.iters;
    }
    out.Tp = Math.sqrt(out.eeff) / C0;          // s/m
    if (out.eeffEven) {
      // Altium's pair delay matches the mean of the odd- and even-mode delays
      out.TpOdd = out.Tp;
      out.TpEven = Math.sqrt(out.eeffEven) / C0;
      out.Tp = (out.TpOdd + out.TpEven) / 2;
    }
    out.L = out.Z * out.Tp;                     // H/m  (Altium reports L, C from Zdiff for pairs)
    out.C = out.Tp / out.Z;                     // F/m
    if (opts.field) {
      out.field = {
        xs: Float64Array.from(m.xs), ys: Float64Array.from(m.ys),
        phi: Float32Array.from(primary.phi), odd: g.kind === 'diff'
      };
    }
    out.ms = Date.now() - t0;
    return out;
  }

  // Finds W1 so that Z (Zdiff for pairs) hits `target`. Secant on log-log.
  function solveWidth(g, target, opts) {
    opts = opts || {};
    var q = Object.assign({}, opts, { oddOnly: true, field: false });
    var wMin = g.etch > 0 ? 2 * g.T / g.etch * 1.001 : 1e-4;
    function Z(W) { return compute(Object.assign({}, g, { W1: W }), q).Z; }
    var W = Math.max(g.W1 || 0.2, wMin * 1.5), z = Z(W), slope = -0.75, n = 0;
    for (; n < 14; n++) {
      if (Math.abs(z / target - 1) < 2e-4) break;
      var step = (Math.log(target) - Math.log(z)) / slope;
      step = Math.max(-1.1, Math.min(1.1, step));
      var Wn = Math.max(wMin, W * Math.exp(step));
      var zn = Z(Wn);
      var sl = (Math.log(zn) - Math.log(z)) / (Math.log(Wn) - Math.log(W));
      if (isFinite(sl) && sl < -0.02) slope = sl;
      W = Wn; z = zn;
      if (W <= wMin && z > target) break;
    }
    var res = compute(Object.assign({}, g, { W1: W }), opts);
    res.converged = Math.abs(res.Z / target - 1) < 1e-3;
    return res;
  }

  var api = { compute: compute, solveWidth: solveWidth, topWidth: topWidth, ETA0: ETA0, C0: C0 };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else G.ImpSolver = api;

  // Web Worker entry point
  if (typeof importScripts === 'function' && typeof G.postMessage === 'function') {
    G.onmessage = function (ev) {
      var msg = ev.data, reply = { id: msg.id };
      try {
        reply.result = msg.op === 'solveWidth'
          ? solveWidth(msg.g, msg.target, msg.opts)
          : compute(msg.g, msg.opts);
        reply.ok = true;
      } catch (err) {
        reply.ok = false; reply.error = String(err && err.message || err);
      }
      var tr = reply.result && reply.result.field ? [reply.result.field.xs.buffer, reply.result.field.ys.buffer, reply.result.field.phi.buffer] : [];
      G.postMessage(reply, tr);
    };
  }
})(typeof self !== 'undefined' ? self : this);
