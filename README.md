<p align="center"><img src="icons/logo-large.png" alt="Huesight logo" width="220"></p>

# Huesight

A color-guessing trainer for artists. Pick a color from an artwork, find it on the color wheel, and see how close your eye got.

**Try it online:** https://akaanoner.github.io/HueSight/

## Run it

- **Online:** open the link above. Use **Download → Install app** to install it as an app that works offline (Chrome/Edge on desktop or Android, or Safari "Add to Home Screen" on iPhone/iPad).
- **Offline copy:** **Download → Download .zip**, unzip it, and open `index.html`. There's no build step and nothing to install.

## How a round works

1. **Pick a target.** Use the eyedropper on the artwork, or press `R` for a random spot.
2. **Guess.** Click the wheel to set hue and saturation, then set brightness with the **B** slider. Scroll on the wheel to zoom in for fine placement.
3. **Lock in** (`Enter`). You get an accuracy score, a hue/saturation/brightness breakdown, and the target's real position on the wheel.

## Scoring

The score uses **CIEDE2000 (ΔE₀₀)**, the industry-standard measure of how different two colors *look*. It's not a plain RGB distance, so an error in a range your eye is sensitive to costs more than one in a range it isn't.

| ΔE₀₀ | Accuracy | Meaning |
|---|---|---|
| 1 | ~97% | indistinguishable |
| 2.3 | ~93% | just noticeable |
| 5 | ~83% | noticeable side by side |
| 10 | ~65% | clearly different |
| 20 | ~37% | very different |

`accuracy = 100 · exp(−(ΔE/20)^1.2)`. You can tune this in `js/color.js`.

## Tools

| Tool | Key | What it's for |
|---|---|---|
| Eyedropper | `I` | Pick the target. A loupe shows the pixels under the cursor. |
| Pan | `H` / hold `Space` | Move around. Middle- or right-drag also pans. |
| Zoom in/out, Fit | `+` `−` `0` | Scroll to zoom at the cursor. A pixel grid appears when you're zoomed far in. |
| Sample size | `S` | Average 1px, 3×3, 5×5, 9×9 or 15×15, like a brush would pick up. |
| Value check | `G` | Shows the artwork in grayscale so you can judge values. |
| Isolate | `X` | Shows the target on neutral gray, away from the surrounding colors that change how it looks. |
| Random target | `R` | Training mode. `Enter` after a round gives you another random target. |
| Upload | `U` | Load your own artwork. You can also drag and drop it or paste it with `Ctrl+V`. |

**Picker styles:** use the four icons above the picker, or keys `1`–`4`: Wheel (default), Square + hue strip (Photoshop style), Hue ring + square (Procreate style) and Hue ring + triangle (Krita style). They all set the same hue, saturation and brightness values, so scoring works the same in each.

**Main button:** it sits directly under the picker and says what to do next: *Step 1 · Pick a color* → *Step 2 · Find it* → *Step 3 · Lock in guess* → *Next color*. `Enter` presses it.

**Wheel:** scroll to zoom (up to 6000%) inside a round lens, with hue/saturation guide lines; right-drag to pan. Arrow keys nudge hue and saturation, `[` `]` nudge brightness, and `Shift` makes steps 5× bigger.

The big **Target | Your color** panel under the wheel updates live as you drag, so you can compare the two side by side. **Blind mode** (`B`, off by default) hides your color until you lock in, for a harder challenge.

History and settings are saved in the browser (localStorage). After a few rounds, the app points out consistent biases, like "you tend to guess brighter than the real color."

## Files

```
index.html
css/style.css
js/color.js      color conversions, CIEDE2000, scoring
js/artworks.js   built-in practice paintings (procedurally generated, no image files)
js/app.js        UI, artwork view, wheel, rounds, history
js/paint.js       Mix it: palettes, pigment mixing and best-recipe search
js/vendor/spectral.js   Kubelka–Munk mixing library (MIT, unmodified)
```

## What Huesight trains, and what it doesn't

- **Trains:** judging the hue, value, saturation and temperature of colors in context, and (in **Mix it** mode) predicting what paint mixes will give. Your score measures your judgment on *that* screen: the target and your answer are drawn by the same display, so most display error affects both equally. Rounds are tagged per display, so a laptop's scores don't mix with a calibrated monitor's.
- **Doesn't replace:** physical color matching, print proofing, a calibrated workflow (calibrated monitor plus viewing booth) or a medical color-vision test. Mix it uses a paint *simulation*, not measured paint from a specific brand.

## Mix it (paint mode)

Instead of finding the target on a picker, you mix it from a limited palette: Zorn, modern primaries, split primary or earth colors. Add paint in whole parts (or ½ parts with the **½ steps** toggle); the mix uses Kubelka–Munk pigment mixing via [spectral.js](https://github.com/rvanwijnen/spectral.js) (MIT), so blue and yellow make green the way paint does. After you lock in, Huesight shows the **best recipe that palette can make**, or tells you when a color is simply out of the palette's reach.

## Color pipeline

Huesight treats color precisely, and the **Settings** dialog (gear icon or `,`) lets you tune it:

- **Working color space:** sRGB or **Display P3**. Auto picks P3 on wide-gamut screens (iPad, iPhone, Macs and many newer monitors), so saturated colors in P3 images aren't clipped. P3 covers about 36% more of the color diagram than sRGB.
- **Internal bit depth:** 16-bit float canvases where the browser supports them, otherwise 8-bit with dithering to prevent banding. All color math runs in full floating point either way.
- **Answer precision:** 8-bit (like most paint apps), 10-bit, 16-bit or continuous. For scale: one 8-bit step in sRGB averages ΔE00 ≈ 0.24, about a quarter of a just-noticeable difference.
- **Eyedropper averaging:** gamma (like Photoshop) or linear light.
- **Scoring:** CIEDE2000 (default), CIE94, CIE76 or OKLab, with four strictness levels.
- **Display checks:** detected gamut, HDR and canvas support, plus gradient-banding, black/white-level and P3 tests, and tips for trustworthy viewing (neutral surround, no Night Shift or True Tone, calibration).

Your screen still sets the limit: an uncalibrated screen or one with Night Shift on will mislead you more than 8-bit rounding ever could.

## Support

Huesight is free, with no ads or accounts. If it helps your art, you can support it on **[GitHub Sponsors](https://github.com/sponsors/akaanoner)** ♥

## Credits

Made by **Ahmet Kaan Oner**

- Website: https://www.ahmetkaanoner.me/
- Instagram: https://www.instagram.com/akaanoner/
- X: https://x.com/TheRealKaanOner
