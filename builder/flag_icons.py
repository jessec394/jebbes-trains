"""Small copies of the flags for lists and panels: a browser shrinking a 1920px flag to 12px blurs and shimmers it differently row to row"""
import glob, os
from core import paths
HEIGHT_PX = 36                 # three times the list flag's 12px, twice the panel's 18px
SRC_DIR = os.path.join(paths.IMAGES_DIR, 'flags')
OUT_DIR = os.path.join(SRC_DIR, 'small')
def build() -> int:
    """Writes flags/small/<code>.webp for each flag newer than its copy (or this script); -> how many were made"""
    try: from PIL import Image
    except ImportError: print("Note: `pip install pillow` to make the small flag icons."); return 0
    os.makedirs(OUT_DIR, exist_ok=True)
    made = 0
    for src in glob.glob(os.path.join(SRC_DIR, '*.webp')):
        out = os.path.join(OUT_DIR, os.path.basename(src))
        if os.path.exists(out) and os.path.getmtime(out) >= max(os.path.getmtime(src), os.path.getmtime(__file__)): continue
        with Image.open(src) as im:
            im = im.convert('RGBA')
            im.resize((max(1, round(im.width * HEIGHT_PX / im.height)), HEIGHT_PX), Image.LANCZOS, reducing_gap=3.0).save(out, 'WEBP', lossless=True, method=6)

        made += 1

    if made: print(f"[flags] {made} small flag icon(s) made")
    return made