"""Cuts the avatar pose sheets in sheets/ into the sprite strips the desktop avatars use.

Each sheet is a 4 x 2 grid of poses on a transparent background, in this order:
idle, greeting, working, needs attention / finished, failed, petted, sleeping.
Every pose is cut out, cleaned, and placed bottom-centre in an equally sized cell, so
all strips share one cell size and one scale. Output: ../public/pet/<agent>.webp.

Needs Pillow, NumPy and SciPy:  python build-sprites.py
"""
from pathlib import Path
import numpy as np
from PIL import Image
from scipy import ndimage

HERE = Path(__file__).parent
OUT = HERE.parent / 'public' / 'pet'
AGENTS = ['codex', 'claude', 'antigravity', 'cursor-agent']
POSES = 8
CELL_HEIGHT = 400   # output pixels; the largest avatar is drawn at half this
CELL_WIDTH = 315    # keep the frame aspect used by src/pet.js and public/pet.css
PADDING = 6

def clean(pixels):
    """Background removal leaves a faint coloured haze and slightly see-through figures."""
    alpha = pixels[..., 3].astype(int)
    pixels[alpha < 48] = 0
    pixels[..., 3] = np.where(alpha >= 200, 255, pixels[..., 3])
    return pixels

# Where the logo sits on the laptop lid in sheets/codex.png: x0, y0, x1, y1.
CODEX_LOGO_BOX = (872, 250, 922, 294)

def plain_laptop_lid(pixels):
    """The Codex working pose was drawn with a company logo on the laptop; make the lid plain."""
    x0, y0, x1, y1 = CODEX_LOGO_BOX
    box = pixels[y0:y1, x0:x1]
    light = box[..., :3].astype(int).sum(axis=2)
    lid = np.median(box[..., :3].reshape(-1, 3), axis=0)
    logo = ndimage.binary_dilation(light > lid.sum() + 24, iterations=2)
    box[logo, :3] = lid
    return pixels

def figures(pixels):
    """The eight poses as (x0, y0, x1, y1) boxes with their own pixels, in reading order."""
    solid = pixels[..., 3] > 0
    # Bridge small gaps so tears, tassels and floating ornaments stay with their figure.
    labels, count = ndimage.label(ndimage.binary_dilation(solid, iterations=5))
    sizes = ndimage.sum(solid, labels, range(1, count + 1))
    keep = [i + 1 for i in np.argsort(sizes)[::-1][:POSES]]
    if len(keep) != POSES or min(sizes[i - 1] for i in keep) < 20000:
        raise SystemExit(f'expected {POSES} separate figures, found sizes {sorted(sizes, reverse=True)[:10]}')
    found = []
    for label in keep:
        mask = (labels == label) & solid
        ys, xs = np.nonzero(mask)
        box = (xs.min(), ys.min(), xs.max() + 1, ys.max() + 1)
        cut = pixels[box[1]:box[3], box[0]:box[2]].copy()
        cut[~mask[box[1]:box[3], box[0]:box[2]]] = 0
        found.append((box, cut))
    found.sort(key=lambda item: (item[0][1] + item[0][3]) / 2)
    rows = [sorted(found[i:i + 4], key=lambda item: item[0][0]) for i in (0, 4)]
    return [cut for row in rows for _, cut in row]

def main():
    cut = {}
    for agent in AGENTS:
        pixels = clean(np.array(Image.open(HERE / 'sheets' / f'{agent}.png').convert('RGBA')))
        if agent == 'codex': pixels = plain_laptop_lid(pixels)
        cut[agent] = figures(pixels)
    width = max(f.shape[1] for poses in cut.values() for f in poses)
    height = max(f.shape[0] for poses in cut.values() for f in poses)
    scale = min((CELL_HEIGHT - 2 * PADDING) / height, (CELL_WIDTH - 2 * PADDING) / width)
    cell_w = CELL_WIDTH
    OUT.mkdir(parents=True, exist_ok=True)
    for agent, poses in cut.items():
        strip = Image.new('RGBA', (cell_w * POSES, CELL_HEIGHT))
        for index, figure in enumerate(poses):
            image = Image.fromarray(figure)
            image = image.resize((round(image.width * scale), round(image.height * scale)), Image.LANCZOS)
            strip.alpha_composite(image, (index * cell_w + (cell_w - image.width) // 2, CELL_HEIGHT - PADDING - image.height))
        strip.save(OUT / f'{agent}.webp', quality=90, method=6)
        print(agent, strip.size, (OUT / f'{agent}.webp').stat().st_size)
    print(f'cell {cell_w} x {CELL_HEIGHT}; set PET_ASPECT in src/pet.js and --aspect in public/pet.css to {cell_w}/{CELL_HEIGHT}')

if __name__ == '__main__':
    main()
