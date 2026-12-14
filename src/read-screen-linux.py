"""Linux OCR adapter. Output matches the existing guarded TV-screen interface."""
import base64, csv, io, json, subprocess, sys, os, math
from PIL import Image

def read_screen(filename):
    with Image.open(filename) as source:
        image = source.convert("RGB")
    width, height = image.size
    blank = not any(max(image.getpixel((x, y))) > 12 for y in range(0, height, 16) for x in range(0, width, 16))
    lines = []
    if not blank:
        frames = [(image, 0, 0, 11), (image.crop((0, 0, int(width * .55), int(height * .18))), 0, 0, 11), (image.crop((int(width * .06), int(height * .12), int(width * .24), int(height * .55))), int(width * .06), int(height * .12), 11)]
        # Sparse OCR can treat a selected white button as one low-confidence box.
        # Read only its inner text, keeping the original confidence threshold.
        bands = []
        for y in range(int(height * .12), int(height * .55)):
            if all(min(image.getpixel((int(width * f), y))) > 225 for f in (.14, .22)):
                if not bands or y > bands[-1][-1] + 1:
                    bands.append([y])
                else:
                    bands[-1].append(y)
        for band in bands:
            if height * .035 < len(band) < height * .10:
                x, y = int(width * .06), band[0] + 8
                frames.append((image.crop((x, y, int(width * .23), band[-1] - 8)), x, y, 7))
                break
        # Some TVs add a glow around the selected Home search field, which
        # sparse OCR reads as one box. Read its inner label when white-focused.
        if len(frames)<4 and all(min(image.getpixel((int(width*x),int(height*y))))>225 for x,y in [(.2,.07),(.4,.07),(.2,.12),(.4,.12)]):
            x,y=int(width*.095),int(height*.074)
            frames.append((image.crop((x,y,int(width*.18),int(height*.116))),x,y,7))
        # YouTube's highlighted bottom keyboard button has the same sparse-OCR
        # failure. Read the inner text of its verified white background.
        if len(frames)<4:
            for fraction in (.3825,.458,.533):
                left,right=int(width*fraction),int(width*(fraction+.07))
                top,bottom=int(height*.405),int(height*.456)
                if all(min(image.getpixel((x,y)))>225 for x,y in [(left+8,top+8),(right-8,top+8),(left+8,bottom-8),(right-8,bottom-8)]):
                    x,y=left+12,top+10
                    frames.append((image.crop((x,y,right-12,bottom-10)),x,y,7))
                    break
        for frame, offset_x, offset_y, mode in frames:
            stream = io.BytesIO()
            frame.save(stream, format="PNG")
            output = subprocess.run(["tesseract", "stdin", "stdout", "-l", "eng", "--psm", str(mode), "tsv"], input=stream.getvalue(), capture_output=True, check=True, timeout=6, env={**os.environ, "OMP_THREAD_LIMIT": "1"}).stdout.decode("utf-8")
            grouped = {}
            for row in csv.DictReader(io.StringIO(output), delimiter="\t", quoting=csv.QUOTE_NONE):
                if row.get("level") != "5" or not row.get("text", "").strip() or float(row["conf"]) < 40:
                    continue
                key = tuple(row[k] for k in ("page_num", "block_num", "par_num", "line_num"))
                if row['text'].strip().upper() in ('SPACE','CLEAR','SEARCH') and int(row['left'])+offset_x>width*.32 and int(row['top'])+offset_y<height*.6:
                    key=key+(row['word_num'],)
                grouped.setdefault(key, []).append(dict(text=row["text"], x=int(row["left"]) + offset_x, y=int(row["top"]) + offset_y, width=int(row["width"]), height=int(row["height"])))
            for words in grouped.values():
                y = min(height - 1, int(words[0]["y"] + words[0]["height"] / 2))
                focused = words[0]["x"] > width * .6 and all(min(image.getpixel((int(width * f), y))) >= 225 for f in (.86, .90, .94))
                left=min(w['x'] for w in words);right=max(w['x']+w['width'] for w in words)
                top=min(w['y'] for w in words);bottom=max(w['y']+w['height'] for w in words)
                # A separate signal for white remote-focus controls. Do not treat
                # the sidebar's active Home styling as verified keyboard focus.
                control_focused=all(0 <= x < width and 0 <= y < height and min(image.getpixel((x,y)))>225 for x,y in [(left-6,top-6),(right+6,top-6),(left-6,bottom+6),(right+6,bottom+6)])
                if not control_focused:
                    pixels=[min(image.getpixel((x,y)))>225 for x in range(left,min(right,width),2) for y in range(top,min(bottom,height),2)]
                    control_focused=bool(pixels) and sum(pixels)/len(pixels)>.70
                text=" ".join(w["text"] for w in words)
                profile_focused=False
                if text.strip() and text.strip().lower()==os.getenv('STELLA_YOUTUBE_PROFILE','').strip().lower() and height*.5<top<height*.8:
                    cx=(left+right)/2;cy=top-height*.183
                    for radius in range(int(height*.155),int(height*.166)):
                        samples=[(round(cx+radius*math.cos(a*math.pi/18)),round(cy+radius*math.sin(a*math.pi/18))) for a in range(36)]
                        if all(0<=x<width and 0<=y<height for x,y in samples) and sum(min(image.getpixel((x,y)))>225 for x,y in samples)>=34:
                            profile_focused=True;break
                lines.append(dict(text=text, words=words, focused=focused, controlFocused=control_focused, profileFocused=profile_focused))
    return dict(width=width, height=height, lines=lines, blank=blank, remoteNavigation=True)

if __name__ == "__main__":
    print(base64.b64encode(json.dumps(read_screen(sys.argv[1])).encode()).decode())
