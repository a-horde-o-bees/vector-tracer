"""Accuracy of an SVG against its source (not part of the test suite):
    python3 tools/measure/accuracy.py IMAGE.png [--crop X,Y] FILE.svg [FILE.svg ...]
(--crop: where the SVG's canvas starts in the image, for an ink image traced on a cropped canvas)
Renders each SVG with rsvg-convert at 1x and 4x and compares with the source:
  mismatch  - sum over pixels of |rendered - source| / 255 (mean of RGB), in px: the area painted wrong
  wrong px  - pixels (at 1x) off by more than 25% of full scale
  largest miss - at 4x, how far (source px) a pixel painted solidly in one palette color (not an edge blend) lies
                 from the nearest source pixel of that color (the source's own flat colors, upscaled): the largest boundary displacement
"""
import subprocess, sys, numpy as np
from PIL import Image
from scipy import ndimage
def flat(im): im = im.convert('RGBA'); bg = Image.new('RGBA', im.size, (255, 255, 255, 255)); return Image.alpha_composite(bg, im).convert('RGB')   # on white
args = sys.argv[2:]; cx = cy = 0
if args and args[0] == '--crop': cx, cy = map(int, args[1].split(',')); args = args[2:]
src = np.array(flat(Image.open(sys.argv[1])), float); H, W = src.shape[:2]
# the source's flat colors and a nearest-color label map at 4x (box-upscaled source, nearest color)
def labels(img, pal): d = ((img[:, :, None, :] - pal[None, None]) ** 2).sum(-1); return d.argmin(-1), np.sqrt(d.min(-1))
cols, cnt = np.unique(src.reshape(-1, 3), axis=0, return_counts=True); pal = cols[np.argsort(-cnt)][:8]
pal = np.array([c for i, c in enumerate(pal) if all(np.abs(c - pal[:i]).max(1) > 30)] if len(pal) else pal)
big = np.array(flat(Image.open(sys.argv[1])).resize((W * 4, H * 4), Image.BICUBIC), float)
Ls, _ = labels(big, pal)
for svg in args:
    subprocess.run(['rsvg-convert', '-z', '1', '-b', 'white', svg, '-o', '/tmp/acc1.png'], check=True)
    subprocess.run(['rsvg-convert', '-z', '4', '-b', 'white', svg, '-o', '/tmp/acc4.png'], check=True)
    def place(im, k):   # the render, put at its place on a white image the source's size
        a = np.full((H * k, W * k, 3), 255.0); r = np.array(im.convert('RGB'), float)[:H * k - cy * k, :W * k - cx * k]; a[cy * k:cy * k + r.shape[0], cx * k:cx * k + r.shape[1]] = r; return a
    r1 = place(Image.open('/tmp/acc1.png'), 1); r4 = place(Image.open('/tmp/acc4.png'), 4)
    diff = np.abs(r1 - src).mean(-1) / 255
    Lr, dist = labels(r4, pal); far = 0.0
    for k in range(len(pal)):
        m = ndimage.binary_erosion((Lr == k) & (dist < 30), np.ones((5, 5))) & (Ls != k)   # flat paint only, not blended edge pixels
        if not m.any(): continue
        far = max(far, float(ndimage.distance_transform_edt(Ls != k)[m].max()) / 4)
    print(f'{svg}: mismatch {diff.sum():.1f} px, wrong px {(diff > 0.25).sum()}, largest miss {far:.2f} px')
