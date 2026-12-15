"""Best fit for each shape (mirrors the explorer page).

fit.rms(k) and fit.mx(k) are the error of the best k-point outline: root-mean-square edge shift
over the whole outline, and the largest shift anywhere on it.

best fit: the fewest points at which adding more stops helping: the largest miss is under
          SETTLE x noise floor, or within NEAR of the lowest this outline reaches. Never fewer than
          the shape's structural points (one per corner drawn sharp, two per corner drawn rounded,
          pins).
A shape can then be moved off its best fit by a number of points, within fit.kmin .. fit.kmax.
"""
SETTLE = 2.5
NEAR = 1.15


def best_k(f):
    top = f.kmax; lim = max(SETTLE * f.noise, NEAR * f.mx(top))
    k = f.kmin
    while k < top and f.mx(k) > lim: k += 1
    return min(top, max(k, f.struct))
