"""Repeatable browser/native acceptance data; standard library only."""
from pathlib import Path
import argparse, json, math, random, tempfile
from fixture_helpers import write_fits
parser = argparse.ArgumentParser(description="Create disposable synthetic FITS for gallery UI checks; never uses real photographs.")
parser.add_argument("--output", type=Path, help="New directory to create (must not already exist). Default: a temporary directory.")
args = parser.parse_args()
if args.output:
    root = args.output.resolve()
    root.mkdir(parents=True, exist_ok=False)
else:
    root = Path(tempfile.mkdtemp(prefix="astrolibrary-ui-fixture-"))
(root / "ui-fixture.json").write_text(json.dumps({"synthetic": True, "generator": "AstroLibrary UI fixture", "version": 4, "portraitTarget": "SH2-157"}))
gallery=root/'gallery'
for index, name in enumerate(['M 31 - 仙女座星系','M 42 - 猎户座星云','NGC 7000 - 北美洲星云','M 45 - 昴星团','M 51 - 涡状星系','SH2-157 - 龙虾钳星云']):
    folder=gallery/name
    folder.mkdir(parents=True,exist_ok=True)
    # The portrait case catches WebKit percentage-height/implicit-grid stretching.
    width,height=(270,480) if index == 5 else (480,320)
    random.seed(index)
    stars=[(random.random()*width,random.random()*height,random.uniform(.1,.8),random.uniform(.4,1.4)) for _ in range(90)]
    planes=[]
    for channel in range(3):
        pixels=[]
        color=[(.7,.7,.9),(.8,.3,.5),(.7,.15,.2),(.25,.5,.9),(.5,.7,.9),(.8,.3,.2)][index][channel]
        for y in range(height):
            for x in range(width):
                dx=(x-width/2)/140;dy=(y-height/2)/80
                r=(dx*dx+dy*dy)**.5
                cloud=color*math.exp(-r*r*1.7)*(.23+.08*math.sin(9*r-2*math.atan2(dy,dx)))
                pixels.append(.014+cloud+random.random()*.004)
        for sx,sy,brightness,radius in stars:
            for y in range(max(0,int(sy)-4),min(height,int(sy)+5)):
                for x in range(max(0,int(sx)-4),min(width,int(sx)+5)):
                    pixels[y*width+x]+=brightness*math.exp(-((x-sx)**2+(y-sy)**2)/(radius*radius))
        if index == 5:
            # Distinct markers at both extremes make real screenshot crop checks possible.
            for y in range(height):
                if y < 20 or y >= height - 20:
                    marker = (.85, .7, .03) if y < 20 else (.03, .7, .85)
                    pixels[y*width:(y+1)*width] = [marker[channel]] * width
        planes+=pixels
    write_fits(folder/f'QA_{index}_202610{20+index}-220000.fit',planes,width,height,-32,3,{'DATE-OBS':f"'2026-10-{20+index}T22:00:00'",'EXPTIME':'120','INSTRUME':"'QA synthetic camera'",'OBJECT':f"'{name.split(' - ')[0]}'"})
# Extra versions for one target exercise paging without changing the six representatives.
versions = gallery / 'M 31 - 仙女座星系'
for index in range(119):
    write_fits(versions / f'archive-{index:03d}.fit', [0, 2, 9, 17],
               extra={'DATE-OBS': "'2026-09-19T00:00:00Z'", 'INSTRUME': "'QA synthetic camera'"})
# A target containing only SUB data must be reachable, including the final page.
folder = gallery / 'M 8_sub'
folder.mkdir()
for index in range(13):
    day = 20 if index == 0 else 21
    write_fits(folder / f'frame-{index:02d}.fit', [1, 3, 7, 12],
               extra={'DATE-OBS': f"'2026-10-{day}T01:{index:02d}:00Z'", 'INSTRUME': "'QA synthetic camera'"})
print(root)
