"""How stiff is a printed back? Compares case designs (STL files) by how far
they give when pulled, with the two long screws done up. See README.md here.

    python stress.py ../cardputer_back_fdm_v2.stl other.stl
    python stress.py --hook with_hook.stl      the case hooks over the keyboard edge
    python stress.py --check                   test the sums against a textbook beam

How it works: the case is cut into small blocks (0.75 x 0.75 x 1 mm), each a
little spring block of the plastic (finite elements). The Cardputer is taken as
rigid. The rim can press on it but not pull; so can a spacer. Each screw pulls
its post towards the Cardputer, and then stays that length.

The slow part (one big factorisation per STL) is kept in hardware/out/stress/,
so trying other screw forces or spacers on the same STL takes about a second.

Coordinates are the drawing's (cardputer_back.scad): x along the Cardputer, y
from the EXT edge, z up from the floor. mm, N, N/mm2."""
import argparse
import hashlib
import os
import sys
import time
import warnings

import numpy as np
import scipy.sparse as sp
from scipy.sparse.linalg import splu

warnings.filterwarnings("ignore", message=".*encountered in matmul")  # false alarms from Apple's maths library

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "..", "..", "out", "stress")

E, NU = 2000.0, 0.35            # PC-ABS: stiffness, and how much it bulges sideways
HX = HY = 0.75                  # block size; along z it is about 1 mm, to land exactly on the rim
POSTS = [(13.0, 18.0), (54.5, 18.0)]   # the long screws: H3 (GPS side), H4 (beside the EXT legs)
SOCKET_Z = 9.8                  # the bottom of the spacers' sockets
SCREW_K = 8000.0                # one M2 screw, stretching, with its thread and seat
RIM_K = 3000.0                  # the rim pressed on the Cardputer, per mm2: nearly rigid
SPACER_K = 2550.0               # a 10 mm acetal spacer, squashing
HOOK_GAP, HOOK_K = 0.1, 0.05    # play under the hook's lip; its stiffness, as a share of RIM_K
SIDE_K = 60.0                   # each screw holds its post sideways, loosely
WEAK_K = 0.1                    # keeps the sums solvable before the screws hold: must stay tiny
PULL = 20.0                     # N: about 2 kg

EDGE_Y = 54.0                   # the Cardputer's own edge: a case may reach further out
LOADS = ("kbd middle", "kbd corner", "EXT corner", "floor press", "side squeeze")


# ── from STL to blocks ──

def read_stl(path):
    with open(path, "rb") as f:
        raw = f.read()
    n = int.from_bytes(raw[80:84], "little") if len(raw) > 84 else -1
    if len(raw) != 84 + 50 * n:
        sys.exit(f"{path}: not a binary STL file")
    t = np.frombuffer(raw, dtype=[("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")], offset=84)["v"].astype(float)
    t[:, :, 1] *= -1            # the drawing's last step mirrors y: undo it
    return t


def blocks(tri, rim):
    """True where a block's middle is inside the plastic, from the floor to the rim."""
    lo, hi = tri.reshape(-1, 3).min(0), tri.reshape(-1, 3).max(0)
    if lo.min() < -0.5:
        sys.exit("the case isn't where the drawing puts it (its floor at z 0, its corner at x 0, y 0)")
    nx, ny, nz = int(np.ceil(hi[0] / HX - 0.01)), int(np.ceil(hi[1] / HY - 0.5)), int(round(rim))
    hz = rim / nz
    xs, ys, zs = (np.arange(nx) + .5) * HX + 1.3e-4, (np.arange(ny) + .5) * HY + 1.7e-4, (np.arange(nz) + .5) * hz
    crossings = np.zeros((nx, ny, nz), int)
    for a, b, c in tri:
        d = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        if abs(d) < 1e-12:
            continue
        i0, i1 = np.searchsorted(xs, [min(a[0], b[0], c[0]), max(a[0], b[0], c[0])])
        j0, j1 = np.searchsorted(ys, [min(a[1], b[1], c[1]), max(a[1], b[1], c[1])])
        for i in range(i0, i1):
            for j in range(j0, j1):
                x, y = xs[i], ys[j]
                u = ((x - a[0]) * (c[1] - a[1]) - (y - a[1]) * (c[0] - a[0])) / d
                v = ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / d
                if u >= 0 and v >= 0 and u + v <= 1:
                    crossings[i, j, zs > a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2])] += 1
    return crossings % 2 == 1, hz


# ── one block's stiffness, and the whole case's ──

CORNERS = np.array([[i, j, k] for i in (0, 1) for j in (0, 1) for k in (0, 1)])


def block_stiffness(hz):
    """8 corners, with extra bending shapes so that thin walls bend as they should."""
    lam, mu = E * NU / ((1 + NU) * (1 - 2 * NU)), E / (2 * (1 + NU))
    D = np.diag([2 * mu] * 3 + [mu] * 3)
    D[:3, :3] += lam
    C, h, g = CORNERS * 2 - 1, np.array([HX, HY, hz]), 1 / np.sqrt(3)

    def strain(slopes):
        return np.hstack([[[x, 0, 0], [0, y, 0], [0, 0, z], [y, x, 0], [0, z, y], [z, 0, x]] for x, y, z in slopes])
    K = np.zeros((33, 33))
    for p in (CORNERS * 2 - 1) * g:
        a = 1 + C * p
        slopes = np.stack([C[:, 0] * a[:, 1] * a[:, 2], C[:, 1] * a[:, 0] * a[:, 2], C[:, 2] * a[:, 0] * a[:, 1]], 1) / 8
        b = np.hstack([strain(slopes * 2 / h), strain(np.diag(-2 * p) * 2 / h)])
        K += b.T @ D @ b * HX * HY * hz / 8
    return K[:24, :24] - K[:24, 24:] @ np.linalg.solve(K[24:, 24:], K[24:, :24])


def assemble(solid, hz):
    """The whole stiffness matrix, the corners' positions, and how many blocks share each corner."""
    el = np.argwhere(solid)
    nodes = el[:, None, :] + CORNERS[None]
    key = nodes[..., 0] * 10**6 + nodes[..., 1] * 10**3 + nodes[..., 2]
    uniq, inv = np.unique(key, return_inverse=True)
    inv = inv.reshape(key.shape)
    X = np.stack([uniq // 10**6 * HX, uniq // 10**3 % 1000 * HY, uniq % 1000 * hz], 1)
    dof = (inv[:, :, None] * 3 + np.arange(3)).reshape(len(el), 24)
    K = sp.csr_matrix((np.tile(block_stiffness(hz).ravel(), len(el)),
                       (np.repeat(dof, 24, 1).ravel(), np.tile(dof, (1, 24)).ravel())), shape=(3 * len(uniq),) * 2)
    return K, X, np.bincount(inv.ravel()).astype(float)


def cut_order(X, h):
    """An order for the corners that keeps the factorisation small: cut the case in two, again and again."""
    out = []

    def cut(ix):
        Y = X[ix]
        ax = np.argmax((Y.max(0) - Y.min(0)) / h)
        v = np.round(Y[:, ax] / h[ax]).astype(int)
        layers, count = np.unique(v, return_counts=True)
        if len(ix) < 60 or len(layers) < 3:
            out.append(ix)
            return
        part = np.cumsum(count) / len(v)
        ok = (part > .3) & (part < .7)
        ok[0] = ok[-1] = False
        if not ok.any():
            ok[len(layers) // 2] = True
        k = layers[np.where(ok)[0][np.argmin(count[ok])]]
        cut(ix[v < k])
        cut(ix[v > k])
        out.append(ix[v == k])
    cut(np.arange(len(X)))
    return np.concatenate(out)


# ── the slow part: how the rim, the screw seats and the pulls move each other ──

def squash(path, seat, rim):
    """One factorisation boils the case down to a small table F: F[i, j] is how far point i moves
    when point j is pushed with 1 N. Points: the rim's corners (up), the two screw seats, the two
    spacer sockets, then the five loads (each as a whole)."""
    with open(path, "rb") as f, open(os.path.abspath(__file__), "rb") as me:
        tag = hashlib.sha1(f.read() + me.read() + repr((seat, rim)).encode()).hexdigest()[:16]
    kept = os.path.join(CACHE, tag + ".npz")
    if os.path.exists(kept):
        return dict(np.load(kept))
    solid, hz = blocks(read_stl(path), rim)
    K, X, share = assemble(solid, hz)
    n3, zmid = 3 * len(X), X[:, 2]

    def ring(p, z, r0, r1):
        r, z = np.hypot(X[:, 0] - p[0], X[:, 1] - p[1]), round(z / hz) * hz
        q = np.where((abs(zmid - z) < 1e-6) & (r >= r0) & (r <= r1))[0]
        if len(q) < 6:
            sys.exit(f"{path}: no plastic to press on at x {p[0]}, y {p[1]}, z {z:.1f}. Is --seat right?")
        return q
    seats = [ring(p, seat, 1.0, 2.5) for p in POSTS]
    sockets = [ring(p, SOCKET_Z, 1.0, 2.3) for p in POSTS]
    hold = np.zeros(n3)
    for q in seats:
        hold[3 * q] += SIDE_K / len(q)
        hold[3 * q + 1] += SIDE_K / len(q)
        hold[3 * q + 2] += WEAK_K / len(q)

    def spread(where, axis, force):
        q = np.where(where)[0]
        if len(q) < 4:
            sys.exit(f"{path}: nowhere to pull")
        f = np.zeros(n3)
        f[3 * q + axis] = force * share[q] / share[q].sum()
        return f
    x, y, back = X[:, 0], X[:, 1], X[:, 1].max()
    low = zmid < 4
    loads = [spread(low & (y > back - 2) & (abs(x - 42) < 10), 2, -PULL),
             spread(low & (y > back - 3) & (x > 74), 2, -PULL),
             spread(low & (y < 4) & (x > 74), 2, -PULL),
             spread((zmid < 1e-6) & (np.hypot(x - 42, y - 36) < 6), 2, PULL),
             spread((y > back - 1) & (abs(zmid - rim + 3) < 2) & (abs(x - 42) < 8), 1, -PULL)]
    few = []
    for q in seats + sockets:
        f = np.zeros(n3)
        f[3 * q + 2] = 1 / len(q)
        few.append(f)
    few = np.stack(few + loads, 1)

    on_rim = np.where((abs(zmid - rim) < 1e-6) & (y < EDGE_Y + 0.1))[0]
    last = 3 * on_rim + 2       # the rim goes last: the factorisation's last corner is then the rim's own stiffness
    order = (cut_order(X, np.array([HX, HY, hz]))[:, None] * 3 + np.arange(3)).ravel()
    order = np.concatenate([order[~np.isin(order, last)], last])
    A = (K + sp.diags(hold)).tocsr()[order][:, order].tocsc()
    lu = splu(A, permc_spec="NATURAL", diag_pivot_thresh=0.0, options=dict(SymmetricMode=True))
    if (lu.perm_r != np.arange(n3)).any() or (lu.perm_c != np.arange(n3)).any():
        raise RuntimeError("the factorisation changed the order: the rim's part can't be read off")
    m = n3 - len(last)
    F_rim = np.linalg.inv(lu.L[m:, m:].toarray() @ lu.U[m:, m:].toarray())
    moved = np.empty_like(few)
    moved[order] = lu.solve(few[order])
    F = np.block([[F_rim, moved[last]], [moved[last].T, few.T @ moved]])
    out = dict(F=(F + F.T) / 2, at=X[on_rim], area=share[on_rim] / 4 * HX * HY, cm3=solid.sum() * HX * HY * hz / 1000)
    os.makedirs(CACHE, exist_ok=True)
    np.savez(kept, **out)
    return out


# ── the quick part: screws, rim, spacers and hook ──

def give(s, screw=60.0, gap=None, hook=False):
    """Do up the screws to `screw` N each, then pull. gap: how far a spacer ends under the rim (None: no
    spacers). Returns the lift of H4's post, how far the seam opens for each pull, and how far the floor
    and the side give, in mm."""
    F, at = s["F"], s["at"]
    n = len(at)
    N = n + 4                   # the rim's corners, two seats, two sockets
    k_rim = RIM_K * s["area"]
    kbd, ext = at[:, 1] > EDGE_Y - 1.6, at[:, 1] < 1.8
    hooked = kbd & hook & (at[:, 0] > 4) & (at[:, 0] < 80)

    def settle(push, seats_at=None):
        """Which points touch? Guess, solve, look, and guess again until nothing changes."""
        touch, sp_on = np.ones(n, int), np.array([gap is not None] * 2)
        for _ in range(300):
            k, pre = np.zeros(N), np.zeros(N)
            k[:n] = np.where(touch == 1, k_rim, np.where(touch == -1, k_rim * HOOK_K, 0))
            pre[:n] = np.where(touch == -1, -k[:n] * HOOK_GAP, 0)
            q = push
            if seats_at is None:
                q = q + screw * (F[:N, n] + F[:N, n + 1])
            else:
                k[n:n + 2], pre[n:n + 2] = SCREW_K, SCREW_K * seats_at
            k[n + 2:] = np.where(sp_on, SPACER_K, 0)
            pre[n + 2:] = k[n + 2:] * (gap or 0)
            u = np.linalg.solve(np.eye(N) + F[:N, :N] * k, q + F[:N, :N] @ pre)
            t2 = np.where(u[:n] > 0, 1, np.where(hooked & (u[:n] < -HOOK_GAP), -1, 0))
            s2 = np.array([gap is not None and u[n + 2 + i] > gap for i in (0, 1)])
            if (t2 == touch).all() and (s2 == sp_on).all():
                return u, pre - k * u
            touch, sp_on = t2, s2
        raise RuntimeError("the contact between case and Cardputer never settled")
    u0, r0 = settle(np.zeros(N))
    left = 2 * screw + r0.sum()  # the screws' pull must all arrive at the rim and the spacers
    if abs(left) > 0.02 * 2 * screw:
        raise RuntimeError(f"the forces don't add up: {left:.1f} N left over")
    r0 = r0.copy()
    r0[n:n + 2] += screw
    out = {"lift at H4": u0[n + 1]}
    for i, name in enumerate(LOADS):
        u, r = settle(F[:N, N + i], seats_at=u0[n:n + 2] + screw / SCREW_K)
        if i < 3:
            out[name] = max(0.0, -u[:n][ext if i == 2 else kbd].min())
        else:
            out[name] = (F[N + i, N + i] + F[N + i, :N] @ (r - r0)) / PULL
    return out


# ── is it right? ──

def check():
    """A 60 x 9 x 2 mm strip held at one end must bend as the textbook says."""
    K, X, share = assemble(np.ones((80, 12, 2), bool), 1.0)
    free = np.where(np.repeat(X[:, 0], 3) > 1e-6)[0]
    end = np.where(X[:, 0] > 59.99)[0]
    f = np.zeros(3 * len(X))
    f[3 * end + 2] = share[end] / share[end].sum()
    u = np.zeros(3 * len(X))
    u[free] = splu(K[free][:, free].tocsc()).solve(f[free])
    got, want = u[3 * end + 2].mean(), 60**3 / (3 * E * 9 * 2**3 / 12)
    print(f"strip pushed with 1 N: bends {got:.3f} mm; textbook {want:.3f} mm; {100 * (got / want - 1):+.1f} %")
    return 0 if abs(got / want - 1) < 0.05 else 1


def main():
    p = argparse.ArgumentParser(description="How far does a printed back give? Compares STL files.")
    p.add_argument("stl", nargs="*")
    p.add_argument("--screw", type=float, nargs="+", default=[60.0], metavar="N", help="pull of each long screw (60)")
    p.add_argument("--hook", action="store_true", help="the case hooks over the Cardputer's keyboard edge")
    p.add_argument("--spacer-gap", type=float, default=0.1, metavar="MM", help="a spacer ends this far under the rim (0.1)")
    p.add_argument("--seat", type=float, default=6.9, metavar="MM", help="height of the long screws' heads (6.9)")
    p.add_argument("--rim", type=float, default=19.9, metavar="MM", help="height of the rim (19.9)")
    p.add_argument("--check", action="store_true", help="test the sums against a textbook beam")
    a = p.parse_args()
    if a.check:
        return check()
    if not a.stl:
        p.error("give at least one STL file, or --check")
    names = [os.path.basename(f)[:-4] for f in a.stl]
    w = max(map(len, names))
    print(f"mm, for a pull or push of {PULL:.0f} N (about 2 kg){'; with the hook' if a.hook else ''}")
    print(f"{'':{w}}  screws  spacers  lift at H4 | seam opens: {LOADS[0]}  {LOADS[1]}  {LOADS[2]} | {LOADS[3]}  {LOADS[4]}")
    for f, name in zip(a.stl, names):
        t = time.time()
        s = squash(f, a.seat, a.rim)
        if time.time() - t > 3:
            print(f"({name}: {s['cm3']:.1f} cm3 of plastic, worked out in {time.time() - t:.0f} s)", flush=True)
        for screw in a.screw:
            for gap in (None, a.spacer_gap):
                r = give(s, screw, gap, a.hook)
                print(f"{name:{w}}  {screw:4.0f} N  {'yes' if gap is not None else 'no ':>7}  {r['lift at H4']:10.2f} |"
                      f"             {r[LOADS[0]]:10.2f}  {r[LOADS[1]]:10.2f}  {r[LOADS[2]]:10.2f} |"
                      f" {r[LOADS[3]]:11.2f}  {r[LOADS[4]]:12.2f}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
