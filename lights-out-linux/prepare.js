// Builds app/index.html from ../lights-out-gallery.html with the pixel font inlined,
// so the app works with no network. Fonts are cached in build-res/fonts.
const fs = require('fs');
const path = require('path');

const here = __dirname;
const fontDir = path.join(here, 'build-res', 'fonts');
const winFontDir = path.join(here, '..', 'lights-out-win', 'build', 'fonts');

async function font(weight) {
  const file = path.join(fontDir, `silkscreen-${weight}.woff2`);
  if (!fs.existsSync(file)) {
    const cached = path.join(winFontDir, `silkscreen-${weight}.woff2`);
    if (fs.existsSync(cached)) {
      fs.copyFileSync(cached, file);
    } else {
      const ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
      const css = await (await fetch(`https://fonts.googleapis.com/css2?family=Silkscreen:wght@${weight}&display=swap`, { headers: { 'User-Agent': ua } })).text();
      const urls = [...css.matchAll(/url\((https:\/\/[^)]+\.woff2)\)/g)].map(m => m[1]);
      const buf = Buffer.from(await (await fetch(urls[urls.length - 1])).arrayBuffer()); // last block = basic Latin
      fs.writeFileSync(file, buf);
    }
  }
  const b64 = fs.readFileSync(file).toString('base64');
  return `@font-face{font-family:'Silkscreen';font-style:normal;font-weight:${weight};font-display:block;src:url(data:font/woff2;base64,${b64}) format('woff2')}`;
}

(async () => {
  fs.mkdirSync(fontDir, { recursive: true });
  fs.mkdirSync(path.join(here, 'app'), { recursive: true });
  const faces = (await font(400)) + (await font(700));
  let body = fs.readFileSync(path.join(here, '..', 'lights-out-gallery.html'), 'utf8');
  body = body.replace(/<link rel="(preconnect|stylesheet)" href="https:\/\/fonts\.googleapis\.com[^>]*>\r?\n?/g, '');
  const doc = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Lights Out</title>' +
    `<style>${faces} body{margin:0}[hidden]{display:none!important}img{max-width:100%}</style></head><body>\n${body}\n</body></html>`;
  fs.writeFileSync(path.join(here, 'app', 'index.html'), doc);
  console.log('app/index.html', doc.length, 'bytes');
})().catch(e => { console.error(e); process.exit(1); });
