/*
 * Генерирует иконки приложения (PNG для Android/iOS и favicon.svg) из одного рисунка: пересекающиеся орбиты.
 * Запуск (нужен Playwright с Chromium): NODE_PATH=$(npm root -g) node client/scripts/make-icons.cjs
 * Maskable-иконка держит рисунок внутри безопасной зоны (центральные 80%), чтобы Android мог обрезать её в круг или «каплю».
 */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const OUT = path.resolve(__dirname, '../public');
const BG = '#09090b';
const art = `
  <g stroke-width="26" fill="none" transform="translate(256 256)">
    <ellipse rx="212" ry="76" stroke="#93c5fd" transform="rotate(-18)"/>
    <ellipse rx="212" ry="76" stroke="#f4f4f5" transform="rotate(-62)"/>
    <circle r="38" fill="#f4f4f5"/>
  </g>`;

const svg = (rounded) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="${rounded ? 112 : 0}" fill="${BG}"/>${art}</svg>`;

/** Плитка с запасом по краям: для maskable рисунок уменьшается, чтобы вписаться в центральные 80% (иконка 512 → рисунок ~410) */
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${BG}"/><g transform="translate(256 256) scale(.86) translate(-256 -256)">${art}</g></svg>`;

(async () => {
  fs.writeFileSync(path.join(OUT, 'favicon.svg'), svg(true) + '\n');
  const browser = await chromium.launch();
  const render = async (markup, size, file) => {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<style>html,body{margin:0;background:${BG}}svg{display:block;width:${size}px;height:${size}px}</style>${markup}`);
    await page.screenshot({ path: path.join(OUT, file), clip: { x: 0, y: 0, width: size, height: size } });
    await page.close();
  };
  await render(svg(false), 192, 'icon-192.png');
  await render(svg(false), 512, 'icon-512.png');
  await render(maskable, 512, 'icon-maskable-512.png');
  await render(svg(false), 180, 'apple-touch-icon.png');
  await browser.close();
  console.log('Иконки записаны в', OUT);
})();
