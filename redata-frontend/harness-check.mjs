// SPIKE-ONLY visual pass for the uPlot port — drives the harness page in
// real Chromium: initial render, hover, wheel zoom, drag zoom, reset.
// Screenshots land in the session temp dir for review. Delete with the
// harness when the spike lands or is abandoned.
import { mkdirSync } from 'node:fs';
import { chromium } from '@playwright/test';

const SHOTS =
  '/private/var/folders/zy/pc_ggv8j6n3gtsx3h9gc8mmm0000gn/T/opencode/uplot-spike';
mkdirSync(SHOTS, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 780 } });
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto('http://localhost:5173/harness.html');
await page.waitForSelector('canvas');
await page.waitForTimeout(800);
await page.screenshot({ path: `${SHOTS}/1-initial.png`, fullPage: true });

// Hover the middle of the plot area → crosshair dots + hairline + readout.
const box = await page.locator('canvas').first().boundingBox();
const cx = box.x + box.width * 0.45;
const cy = box.y + box.height * 0.5;
await page.mouse.move(cx, cy);
await page.waitForTimeout(120);
await page.mouse.move(cx + 2, cy); // nudge past the move threshold
await page.waitForTimeout(400);
await page.screenshot({ path: `${SHOTS}/2-hover.png` });

// Wheel zoom in around the cursor.
for (let i = 0; i < 6; i++) {
  await page.mouse.wheel(0, -120);
  await page.waitForTimeout(80);
}
await page.waitForTimeout(400);
await page.screenshot({ path: `${SHOTS}/3-wheel-zoom.png` });
await page.click('text=Zoom state');
await page.waitForTimeout(200);
await page.screenshot({ path: `${SHOTS}/3b-wheel-state.png` });

// Drag-zoom rectangle (uPlot's native cursor drag).
const dragFrom = { x: box.x + box.width * 0.3, y: cy };
const dragTo = { x: box.x + box.width * 0.55, y: cy };
await page.mouse.move(dragFrom.x, dragFrom.y);
await page.mouse.down();
await page.mouse.move(dragTo.x, dragTo.y, { steps: 14 });
await page.screenshot({ path: `${SHOTS}/4a-drag-mid.png` });
await page.mouse.up();
await page.waitForTimeout(400);
await page.screenshot({ path: `${SHOTS}/4b-drag-zoom.png` });
await page.click('text=Zoom state');
await page.waitForTimeout(200);

// Reset via the handle.
await page.click('text=Reset zoom');
await page.waitForTimeout(400);
await page.screenshot({ path: `${SHOTS}/5-reset.png` });
await page.click('text=Zoom state');
await page.waitForTimeout(200);

// Deep zoom to check sub-second UTC tick labels.
await page.mouse.move(cx, cy);
for (let i = 0; i < 26; i++) {
  await page.mouse.wheel(0, -120);
  await page.waitForTimeout(30);
}
await page.waitForTimeout(500);
await page.screenshot({ path: `${SHOTS}/6-deep-zoom.png` });

console.log('console errors:', errors.length ? JSON.stringify(errors, null, 2) : 'none');
await browser.close();
