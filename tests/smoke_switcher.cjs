// Run only against tests/create_ui_fixture.py output, never a personal library.
const { readFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
function option(name, fallback) { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; }
const { chromium } = require(option('--playwright-module', 'playwright'));
const root = option('--fixture-root', '');
const marker = JSON.parse(readFileSync(join(root, 'ui-fixture.json'), 'utf8'));
assert(marker.synthetic && marker.version >= 4);
const output = option('--output', '/tmp/astrolibrary-switcher-review');
mkdirSync(output, { recursive: true });

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: option('--browser') });
  try {
    const page = await browser.newPage({ viewport: { width: 1240, height: 820 }, reducedMotion: 'reduce', colorScheme: 'dark' });
    const errors = [], checks = [];
    page.on('pageerror', error => errors.push(error.message));
    const check = (name, result) => { assert(result, name); checks.push(name); };
    const current = () => page.locator('.switcher-card.is-current');
    const position = () => page.locator('.switcher-position').innerText();
    const ready = () => page.waitForFunction(() => document.querySelector('#gallery').getAttribute('aria-busy') === 'false');
    const images = () => page.locator('.switcher-card img').evaluateAll(imgs => Promise.all(imgs.map(img => img.decode())));
    await page.goto(option('--url', 'http://127.0.0.1:18965'));
    await ready(); await images();
    const source = await page.evaluate(async () => (await (await fetch('/api/library')).json()).sourceStatus.path);
    check('uses disposable gallery', source === root + '/gallery' || source === '/private' + root + '/gallery');
    check('cards are the default view', await page.locator('#switcher-view').getAttribute('aria-pressed') === 'true' && await position() === '1 / 6');
    check('first card has no previous item', await page.locator('[data-card-step="-1"]').isDisabled());
    check('only nearby cards mount', await page.locator('.switcher-card').count() <= 5);
    check('card images keep their complete frame', await current().locator('img').evaluate(img => getComputedStyle(img).objectFit === 'contain'));
    await page.screenshot({ path: join(output, 'first-card.png') });

    await page.locator('[data-card-step="1"]').click();
    check('next control selects the next card', await position() === '2 / 6');
    await images();
    await page.screenshot({ path: join(output, 'desktop-dark.png') });
    await page.locator('#gallery').focus(); await page.keyboard.press('ArrowRight');
    check('keyboard advances without opening preview', await position() === '3 / 6' && await page.locator('#lightbox').getAttribute('aria-hidden') === 'true');
    await page.keyboard.press('Enter');
    check('Enter opens the selected photograph', await page.locator('#lightbox-position').innerText() === '3 / 6');
    await page.keyboard.press('Escape');
    check('Escape restores keyboard focus to the cards', await page.locator('#gallery').evaluate(el => document.activeElement === el));
    await page.keyboard.press('End');
    check('End reaches last card and disables next', await position() === '6 / 6' && await page.locator('[data-card-step="1"]').isDisabled());
    await page.keyboard.press('Home');
    check('Home returns to first card', await position() === '1 / 6');
    const neighbor = page.locator('[data-card-index="1"] .photo-preview');
    const neighborBox = await neighbor.boundingBox();
    await page.mouse.click(neighborBox.x + neighborBox.width - 20, neighborBox.y + neighborBox.height / 2);
    check('clicking an adjacent card selects it before previewing', await position() === '2 / 6' && await page.locator('#lightbox').getAttribute('aria-hidden') === 'true');
    await page.locator('#gallery').focus(); await page.keyboard.press('Home');

    // Drag the photo itself: it must select a card, not open or drag an image.
    const box = await current().locator('.photo-preview').boundingBox();
    await page.mouse.move(box.x + box.width * .65, box.y + box.height * .5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * .65 - 100, box.y + box.height * .5, { steps: 10 });
    await page.mouse.up();
    check('horizontal drag switches exactly one card', await position() === '2 / 6' && await page.locator('#lightbox').getAttribute('aria-hidden') === 'true');
    await page.locator('#gallery').focus(); await page.keyboard.press('Home');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(150, 0);
    await page.waitForFunction(() => document.querySelector('.switcher-position').textContent === '2 / 6');
    check('trackpad horizontal scrolling switches cards', true);

    await page.locator('#search').fill('M 31');
    check('filtering leaves one reachable card', await position() === '1 / 1' && await current().locator('.card-title').innerText() === 'M 31');
    check('both directions stop at single item', await page.locator('[data-card-step="-1"]').isDisabled() && await page.locator('[data-card-step="1"]').isDisabled());
    await page.locator('#search').fill('nothing-matches-this-query');
    check('empty result removes the deck and controls', await page.locator('.switcher-stage').count() === 0 && await page.locator('.empty-state').isVisible());
    await page.locator('#search').fill('');
    check('clearing search restores first card', await position() === '1 / 6');
    await page.locator('#gallery').focus(); await page.keyboard.press('ArrowRight');
    await page.locator('#grid-view').click();
    check('grid remains available', await page.locator('.media-card').count() === 6 && await page.locator('.switcher-stage').count() === 0);
    await page.reload(); await ready();
    check('explicit grid choice survives restart', await page.locator('#grid-view').getAttribute('aria-pressed') === 'true');
    await page.locator('#list-view').click();
    check('list remains available', await page.locator('#gallery').evaluate(el => el.classList.contains('is-list')));
    await page.locator('#switcher-view').click();
    await page.reload(); await ready();
    check('card view choice survives restart', await page.locator('#switcher-view').getAttribute('aria-pressed') === 'true');

    await page.locator('#toggle-layout').click();
    check('irrelevant grid and crop settings are disabled', await page.locator('#grid-columns').isDisabled() && await page.locator('#grid-rows').isDisabled() && await page.locator('#frame-fit').isDisabled());
    await page.locator('#toggle-layout').click();
    await page.locator('#toggle-filters').click();
    const unmerge = page.waitForResponse(r => r.url().endsWith('/api/settings') && r.request().method() === 'POST');
    await page.locator('#merge-targets').uncheck(); await unmerge;
    await page.waitForFunction(() => document.querySelector('.switcher-position')?.textContent === '1 / 125');
    await page.locator('#toggle-filters').click();
    await page.locator('#gallery').focus(); await page.keyboard.press('End');
    check('large galleries reach the last photo without mounting all thumbnails', await position() === '125 / 125' && await page.locator('.switcher-card').count() <= 5);
    await page.keyboard.press('Enter');
    check('last card opens correct position in full viewer', await page.locator('#lightbox-position').innerText() === '125 / 125');
    await page.keyboard.press('Escape');
    await page.locator('#toggle-filters').click();
    await page.locator('#merge-targets').check();
    await page.waitForFunction(() => document.querySelector('.switcher-position')?.textContent === '1 / 6');
    await page.locator('#toggle-filters').click();

    await page.setViewportSize({ width: 390, height: 844 }); await images();
    await page.screenshot({ path: join(output, 'mobile.png') });
    check('mobile does not overflow horizontally', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const mobileCard = await current().boundingBox(), mobileNavigation = await page.locator('.switcher-navigation').boundingBox();
    check(`mobile current card and controls fit the viewport: ${JSON.stringify({ mobileCard, mobileNavigation })}`, mobileCard.x >= 0 && mobileCard.x + mobileCard.width <= 390 && mobileNavigation.y + mobileNavigation.height <= 844);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => getComputedStyle(document.documentElement).colorScheme === 'light');
    await page.setViewportSize({ width: 1240, height: 820 });
    await page.screenshot({ path: join(output, 'desktop-light.png') });
    check('photo border follows the image aspect ratio', await current().locator('img').evaluate(img => Math.abs((img.clientWidth / img.clientHeight) - (img.naturalWidth / img.naturalHeight)) < .01));
    await page.evaluate(() => localStorage.setItem('astrolibrary.view', JSON.stringify({ viewMode: 'grid', columns: '3', imageFit: 'contain' })));
    await page.reload(); await ready();
    check('older preferences adopt cards while retaining grid settings', await page.locator('#switcher-view').getAttribute('aria-pressed') === 'true' && await page.locator('#grid-columns').inputValue() === '3');
    check('no runtime errors', errors.length === 0);
    console.log(JSON.stringify({ checksPassed: checks.length, checks, errors, output }, null, 2));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
