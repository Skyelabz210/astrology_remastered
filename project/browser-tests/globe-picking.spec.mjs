// browser-tests/globe-picking.spec.mjs — choosing a birthplace on the globe.
//
// The bug this pins: the old globe stacked 340 click targets over each other, so
// clicking Austin selected Fort Cavazos and clicking Fort Liberty selected
// Durham — silently, and the chart was cast for the wrong place. A fingertip
// that wobbled 4 px was discarded, the chosen place drifted out of view after
// two seconds, and on a phone the globe swallowed vertical swipes.
//
// Positions are computed from the same projection the globe draws with
// (window.GlobePicker + the view the element publishes in data-view), so these
// tests tap exactly where a person would see a place.

import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('https://**/*', (route) => route.abort());   // the app is offline-first; nothing here needs the network
});

const gotoLanding = async (page) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/resonance-spread.html');
  await expect(page.getByRole('button', { name: /Cast the spread/i })).toBeVisible();
  await page.locator('.glb').scrollIntoViewIfNeeded();
  await settled(page);
  return errors;
};
const view = (page) => page.evaluate(() => JSON.parse(document.querySelector('.glb').dataset.view));
// Wait until the globe has stopped easing toward its target.
const settled = async (page) => {
  let prev = '';
  await expect.poll(async () => { const now = await page.evaluate(() => document.querySelector('.glb').dataset.view); const same = now === prev; prev = now; return same; }, { intervals: [150], timeout: 8000 }).toBe(true);
};
// Viewport position of a listed place.
const where = async (page, key) => {
  await page.locator('.glb').scrollIntoViewIfNeeded();
  return page.evaluate((key) => {
    const g = document.querySelector('.glb'); const v = JSON.parse(g.dataset.view);
    const c = window.CITIES.find((x) => window.cityKey(x) === key);
    const q = window.GlobePicker.project(c.lat, c.lng, v); const r = g.getBoundingClientRect();
    return { x: r.left + (q.x * r.width) / v.size, y: r.top + (q.y * r.height) / v.size, z: q.z };
  }, key);
};
const cityBox = (page) => page.getByRole('combobox', { name: 'City', exact: true });
const chosen = (page) => cityBox(page).inputValue();
// The city box is the source of truth for the chosen birthplace; wait for React to show it.
const expectChosen = (page, text) => expect(cityBox(page)).toHaveValue(text);
const zoomTo = async (page, min) => {
  for (let i = 0; i < 6 && (await view(page)).zoom < min; i++) { await page.getByRole('button', { name: 'Zoom in', exact: true }).click(); await settled(page); }
};

test('the globe draws land and has no per-city buttons to tab through', async ({ page }) => {
  const errors = await gotoLanding(page);
  await expect(page.locator('.glb-city')).toHaveCount(0);
  const lit = await page.evaluate(() => { const c = document.querySelector('.glb-canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++; return n / (d.length / 4); });
  expect(lit, 'a dotted Earth lights a visible share of the canvas').toBeGreaterThan(0.01);
  const stops = await page.locator('.glb-wrap').locator('button, [tabindex="0"]').count();
  expect(stops, 'tool buttons + the globe itself, not hundreds of pins').toBeLessThanOrEqual(12);
  expect(errors).toEqual([]);
});

test('tapping a crowded spot asks which place — it never guesses — and Austin means Austin', async ({ page }) => {
  const errors = await gotoLanding(page);
  const a = await where(page, 'Austin · TX');
  await page.mouse.click(a.x, a.y);
  const chooser = page.getByRole('dialog', { name: 'Nearby places' });
  await expect(chooser).toBeVisible();
  const names = await chooser.locator('.glb-chooser-name').allInnerTexts();
  expect(names[0], 'the place that was tapped is listed first').toMatch(/^Austin/);
  expect(await chosen(page), 'nothing is chosen until the person picks').toContain('Fort Liberty');
  await chooser.getByRole('button', { name: /^Austin/ }).click();
  await expectChosen(page, 'Austin · TX');
  await expect(page.locator('.glb-readout-name')).toHaveText('Austin');
  await expect(chooser).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('zooming in separates neighbours so a single tap selects exactly that place', async ({ page }) => {
  await gotoLanding(page);
  await page.getByRole('combobox', { name: 'City', exact: true }).fill('Austin');
  await page.getByRole('option', { name: /^Austin/ }).first().click();
  await settled(page);
  await zoomTo(page, 5);
  const sa = await where(page, 'San Antonio · TX');
  await page.mouse.click(sa.x, sa.y);
  await expectChosen(page, 'San Antonio · TX');
  await expect(page.locator('.glb-readout-name')).toHaveText('San Antonio');
  await expect(page.getByRole('dialog', { name: 'Nearby places' })).toHaveCount(0);
});

test('every place in a tight cluster is reachable: Fort Cavazos and Killeen are offered together', async ({ page }) => {
  await gotoLanding(page);
  await page.getByRole('combobox', { name: 'City', exact: true }).fill('Killeen');
  await page.getByRole('option', { name: /^Killeen/ }).first().click();
  await settled(page);
  await zoomTo(page, 6);
  const p = await where(page, 'Killeen · TX');
  await page.mouse.click(p.x, p.y);
  const chooser = page.getByRole('dialog', { name: 'Nearby places' });
  await expect(chooser).toBeVisible();
  const names = (await chooser.locator('.glb-chooser-name').allInnerTexts()).join(' | ');
  expect(names).toMatch(/Killeen/);
  expect(names).toMatch(/Fort Cavazos/);
  await chooser.getByRole('button', { name: /Fort Cavazos/ }).click();
  await expectChosen(page, 'Fort Cavazos (Hood) · TX');
});

test('the chosen place stays put; dragging turns the globe without choosing anything', async ({ page }) => {
  await gotoLanding(page);
  const a = await where(page, 'Houston · TX');
  await page.mouse.click(a.x, a.y);
  const chooser = page.getByRole('dialog', { name: 'Nearby places' });
  if (await chooser.isVisible()) await chooser.getByRole('button', { name: /^Houston/ }).click();   // crowded at this zoom: pick it from the list
  await expectChosen(page, 'Houston · TX');
  await page.mouse.move(5, 5);                            // park the pointer off the globe so the readout shows the chosen place
  await settled(page);
  const v0 = await view(page);
  await page.waitForTimeout(3500);
  const v1 = await view(page);
  expect(Math.abs(v1.yaw - v0.yaw) + Math.abs(v1.tilt - v0.tilt), 'no idle spin once a place is chosen').toBeLessThan(0.05);

  await page.locator('.glb').scrollIntoViewIfNeeded();
  const box = await page.locator('.glb').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + box.width / 2 + i * 10, box.y + box.height / 2 + i * 3);
  await page.mouse.up();
  await settled(page);
  const v2 = await view(page);
  expect(Math.abs(v2.yaw - v1.yaw), 'a drag turns the globe').toBeGreaterThan(5);
  expect(await chosen(page), 'a drag never changes the chosen place').toBe('Houston · TX');
});

test('tapping open sea chooses nothing and says where the nearest listed place is', async ({ page }) => {
  await gotoLanding(page);
  for (let i = 0; i < 6; i++) { await page.getByRole('button', { name: 'Turn the globe west' }).click(); }
  await settled(page);
  await page.locator('.glb').scrollIntoViewIfNeeded();
  const b = await page.locator('.glb').boundingBox();
  await page.mouse.click(b.x + b.width / 2 + 120, b.y + b.height / 2 + 120);
  expect(await chosen(page)).toContain('Fort Liberty');
  const note = page.locator('.glb-note');
  const chooser = page.getByRole('dialog', { name: 'Nearby places' });
  await expect(note.or(chooser)).toBeVisible();
});

test('keyboard: arrows turn, + zooms, Enter chooses what is under the ring, Escape closes', async ({ page }) => {
  await gotoLanding(page);
  await page.getByRole('combobox', { name: 'City', exact: true }).fill('Houston');
  await page.getByRole('option', { name: /^Houston/ }).first().click();
  await settled(page);
  await page.locator('.glb').focus();
  const y0 = (await view(page)).yaw;
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => Math.abs((await view(page)).yaw - y0)).toBeGreaterThan(1);
  await page.getByRole('button', { name: 'Centre on the chosen place' }).click();
  await settled(page);
  await page.locator('.glb').focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('+');
  await settled(page);
  await page.keyboard.press('Enter');
  const chooser = page.getByRole('dialog', { name: 'Nearby places' });
  if (await chooser.isVisible()) await chooser.getByRole('button', { name: /^Houston/ }).click();   // several places share the ring at this zoom
  await expectChosen(page, 'Houston · TX');
});

test('keyboard: an ambiguous ring opens the chooser, the arrows move through it, Escape returns to the globe', async ({ page }) => {
  await gotoLanding(page);
  await page.getByRole('combobox', { name: 'City', exact: true }).fill('Killeen');
  await page.getByRole('option', { name: /^Killeen/ }).first().click();
  await settled(page);
  await page.locator('.glb').focus();
  await page.keyboard.press('Enter');
  const chooser = page.getByRole('dialog', { name: 'Nearby places' });
  await expect(chooser).toBeVisible();
  const first = chooser.getByRole('button').first();
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(chooser.getByRole('button').nth(1)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(chooser).toHaveCount(0);
  await expect(page.locator('.glb')).toBeFocused();
  expect(await chosen(page)).toBe('Killeen · TX');
});

test.describe('on a phone', () => {
  // A 390x844 touch phone. (devices['iPhone 13'] would force the WebKit engine, which this suite does not install.)
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
  // One CDP session per page: a touch must be started and moved in the same session.
  const touchFor = async (page) => {
    const cdp = await page.context().newCDPSession(page);
    return (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
  };

  test('a fingertip tap — even a wobbly one — reaches the place and the follow-up click cannot choose a different one', async ({ page }) => {
    const errors = await gotoLanding(page);
    for (let i = 0; i < 3; i++) { await page.getByRole('button', { name: 'Zoom in', exact: true }).click(); await settled(page); }
    await page.getByRole('combobox', { name: 'City', exact: true }).fill('Houston');
    await page.getByRole('option', { name: /^Houston/ }).first().click();
    await settled(page);
    const send = await touchFor(page);
    for (const wobble of [0, 4, 8, 10]) {
      await page.locator('.glb').scrollIntoViewIfNeeded();
      await settled(page);
      const a = await where(page, 'Austin · TX');
      await send('touchStart', a.x, a.y);
      if (wobble) await send('touchMove', a.x + wobble, a.y + Math.round(wobble / 2));
      await send('touchEnd', a.x + wobble, a.y + Math.round(wobble / 2));
      const chooser = page.getByRole('dialog', { name: 'Nearby places' });
      await expect(chooser, `a ${wobble}px wobble is still a tap`).toBeVisible();
      await page.waitForTimeout(900);                                  // long enough for the browser's follow-up click
      await expect(chooser, 'the follow-up click must not choose anything').toBeVisible();
      expect(await chosen(page)).toBe('Houston · TX');
      expect((await chooser.locator('.glb-chooser-name').first().innerText()), 'the tapped place is listed first').toMatch(/^Austin/);
      await chooser.getByRole('button', { name: 'Cancel' }).click();
      await expect(chooser).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });

  test('a vertical swipe that starts on the globe scrolls the page; a sideways swipe turns the globe', async ({ page }) => {
    await gotoLanding(page);
    const touch = await touchFor(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    const b = await page.locator('.glb').boundingBox();
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    const y0 = await page.evaluate(() => scrollY);
    await touch('touchStart', cx, cy + 100);
    for (let i = 1; i <= 12; i++) await touch('touchMove', cx, cy + 100 - i * 16);
    await touch('touchEnd', cx, cy - 90);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(y0 + 20);

    await page.evaluate(() => window.scrollTo(0, 0));
    await settled(page);
    const yaw0 = (await view(page)).yaw;
    const b2 = await page.locator('.glb').boundingBox();
    await touch('touchStart', b2.x + b2.width / 2 - 60, b2.y + b2.height / 2);
    for (let i = 1; i <= 10; i++) await touch('touchMove', b2.x + b2.width / 2 - 60 + i * 12, b2.y + b2.height / 2 + i);
    await touch('touchEnd', b2.x + b2.width / 2 + 60, b2.y + b2.height / 2 + 10);
    await expect.poll(async () => Math.abs((await view(page)).yaw - yaw0)).toBeGreaterThan(3);
  });

  test('the globe controls are fingertip-sized and nothing overflows the screen', async ({ page }) => {
    await gotoLanding(page);
    const sizes = await page.evaluate(() => [...document.querySelectorAll('.glb-tool')].map((b) => Math.round(b.getBoundingClientRect().width)));
    expect(sizes.length).toBe(7);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const rows = await page.evaluate(() => new Set([...document.querySelectorAll('.glb-tool')].map((b) => Math.round(b.getBoundingClientRect().top))).size);
    expect(rows, 'the seven controls fit on one row').toBe(1);
  });
});
