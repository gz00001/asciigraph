# Asciigraph

Turn any photo into ASCII art, right in the browser. Nothing is uploaded: decoding, conversion and export all happen on your device.

![Asciigraph](public/og.png)

## Features

- **Drop, paste or choose** a photo (JPEG, PNG, WebP, GIF; HEIC in Safari), or try the built-in test image.
- **Width** from 32 to 260 columns, with the glyph aspect ratio measured from the font so proportions stay true.
- **Four character sets:** Standard (10 tones), Detailed (70 tones), Blocks (`░▒▓█`) or your own characters.
- **Three outputs:** Ink (light on black), Colour (each glyph takes the colour of its pixels) and Paper (dark on light, ready to print).
- **Tone controls:** brightness, contrast, auto levels (1st to 99th percentile stretch), Floyd–Steinberg dithering and invert.
- **Export:** copy as text or as an image, save as `.txt`, save as a self-contained `.html` page (keeps the colours), or save a high-resolution `.png`.
- **Shareable settings:** every setting lives in the URL hash, so a link reproduces a look.
- **Installable app (PWA):** works offline once loaded, and on Android the installed app appears in the share sheet for photos.

## How it works

1. The photo is decoded with `createImageBitmap` (respecting EXIF orientation) and downscaled in halving steps so detail averages cleanly instead of aliasing.
2. It is sampled to one pixel per character cell. Rows are derived from the measured width of a monospace glyph, so a circle stays a circle.
3. Each cell's luminance (Rec. 709 weights) goes through auto levels, contrast and brightness, then maps onto the character ramp, with optional error-diffusion dithering.
4. The result renders as text in a `<pre>`, sized to fit the screen, and exports to PNG by drawing each glyph onto a canvas.

No framework and no build step: plain HTML, CSS and JavaScript.

## Run locally

```sh
npx http-server public -p 8788
```

## Deploy to Cloudflare Pages

```sh
npx wrangler pages deploy public --project-name asciigraph
```

`public/_headers` sets a strict Content Security Policy and caching rules. `tools/make-assets.mjs` regenerates the favicon, app icons and social image (needs Chrome or Edge installed).
