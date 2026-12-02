import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/db.js';
import { hashPasswordSync } from '../src/auth.js';
import { closeServer, createPlatformServer, listen } from '../src/server.js';

const require = createRequire(import.meta.url);
const root = dirname(dirname(fileURLToPath(import.meta.url)));

function loadPlaywrightCore() {
  const candidates = [];
  const loadErrors = [];
  if (process.env.PLAYWRIGHT_CORE_PATH) candidates.push(resolve(process.env.PLAYWRIGHT_CORE_PATH));
  try {
    return require('playwright-core');
  } catch (error) {
    loadErrors.push(error.message);
  }
  const globalRoots = process.platform === 'win32'
    ? [
        process.env.APPDATA && join(process.env.APPDATA, 'npm', 'node_modules'),
        join(homedir(), 'AppData', 'Roaming', 'npm', 'node_modules'),
        process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'npm', 'node_modules'),
        'C:/Program Files/nodejs/node_modules'
      ].filter(Boolean)
    : [
        join(homedir(), '.npm-global', 'lib', 'node_modules'),
        '/usr/local/lib/node_modules',
        '/usr/lib/node_modules',
        '/opt/homebrew/lib/node_modules'
      ];
  for (const globalRoot of globalRoots) {
    candidates.push(
      join(globalRoot, '@playwright', 'mcp', 'node_modules', 'playwright-core'),
      join(globalRoot, 'playwright-core'),
      join(globalRoot, 'playwright', 'node_modules', 'playwright-core')
    );
  }
  for (const candidate of [...new Set(candidates)]) {
    if (!existsSync(candidate)) continue;
    try { return require(candidate); } catch (error) { loadErrors.push(`${candidate}: ${error.message}`); }
  }
  throw new Error(`未找到 playwright-core，请设置 PLAYWRIGHT_CORE_PATH 或安装本地/全局 Playwright。${loadErrors.join('；')}`);
}

function findChromePath() {
  if (process.env.CHROME_PATH) {
    if (!existsSync(process.env.CHROME_PATH)) throw new Error(`CHROME_PATH 不存在：${process.env.CHROME_PATH}`);
    return process.env.CHROME_PATH;
  }
  const candidates = process.platform === 'win32'
    ? [
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe')
      ].filter(Boolean)
    : process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium'
        ]
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'];
  return candidates.find(candidate => existsSync(candidate));
}

const { chromium } = loadPlaywrightCore();
const artifactDir = join(root, 'artifacts');
mkdirSync(artifactDir, { recursive: true });
const externalBase = process.env.BASE_URL?.trim();
const adminUsername = externalBase ? process.env.BROWSER_ADMIN_USERNAME : 'browser-admin';
const adminPassword = externalBase ? process.env.BROWSER_ADMIN_PASSWORD : 'BrowserCheck-2026!';
if (!adminUsername || !adminPassword) throw new Error('外部站点验收需设置 BROWSER_ADMIN_USERNAME 和 BROWSER_ADMIN_PASSWORD');
const uploadDir = externalBase ? null : mkdtempSync(join(tmpdir(), 'cityhealth-browser-'));
const db = externalBase ? null : openDatabase({ filename: ':memory:' });
if (db) {
  db.prepare(`UPDATE users SET username = ?, password_hash = ?, must_change_password = 0, active = 1
    WHERE id = 'admin-1'`).run(adminUsername, hashPasswordSync(adminPassword));
  db.prepare("UPDATE users SET username = id WHERE role <> 'admin'").run();
}
let server = null;
let browser = null;
let base = externalBase;

const errors = [];
const watch = (page, label) => {
  page.cityhealthAllowInitialSessionError = true;
  page.on('pageerror', error => errors.push(`${label} pageerror: ${error.message}`));
  page.on('response', response => {
    const initialSession = page.cityhealthAllowInitialSessionError && response.url().endsWith('/api/session') && response.status() === 403;
    const logoutTransition = page.cityhealthExpectLogoutErrors && response.status() === 403 && /\/api\/(session|dashboard)$/.test(response.url());
    if (response.status() >= 400 && !initialSession && !logoutTransition) {
      errors.push(`${label} HTTP ${response.status()}: ${response.url()}`);
    }
  });
  page.on('console', message => {
    const initialSession = page.cityhealthAllowInitialSessionError && message.text().includes('status of 403');
    const locationUrl = message.location().url || '';
    const logoutTransition = page.cityhealthExpectLogoutErrors && message.text().includes('status of 403') && /\/api\/(session|dashboard)$/.test(locationUrl);
    if (message.type() === 'error' && !message.text().includes('favicon') && !initialSession && !logoutTransition) {
      errors.push(`${label} console: ${message.text()}`);
    }
  });
};

async function assertRendered(page, marker, label) {
  try {
    await page.waitForFunction(text => document.body.innerText.includes(text) && !document.querySelector('.loading-state') && !document.querySelector('.state.error-state'), marker);
  } catch (error) {
    const body = (await page.locator('body').innerText()).slice(0, 1200);
    throw new Error(`${label} 未完成渲染：${body || '页面为空'}\n${errors.join('\n') || error.message}`);
  }
  const text = await page.locator('body').innerText();
  if (text.includes('undefined') || text.includes('NaN')) {
    const invalid = text.split('\n').filter(line => line.includes('undefined') || line.includes('NaN')).join(' | ');
    const firstInvalid = text.search(/undefined|NaN/);
    const context = text.slice(Math.max(0, firstInvalid - 120), firstInvalid + 160).replaceAll('\n', ' | ');
    throw new Error(`${label} 渲染了无效值：${invalid}\n上下文：${context}`);
  }
  if (await page.locator('.state.error-state').count()) throw new Error(`${label} 停留在错误状态`);
  if (await page.locator('.loading-state').count()) throw new Error(`${label} 未完成加载`);
}

async function selectDemoUser(page, userId, displayName) {
  await page.locator('#account-button').click();
  await page.waitForTimeout(350);
  if (!await page.locator('.modal-overlay:not(.is-leaving)').count()) {
    await page.screenshot({ path: join(artifactDir, 'debug-account-modal.png'), fullPage: true });
    throw new Error(`账号弹窗未打开：${(await page.locator('body').innerText()).slice(-900)}`);
  }
  if (!await page.locator('[data-account-action="switch"]').count()) {
    throw new Error(`当前会话未开放演示角色切换：${await page.locator('.modal-overlay').innerText()}`);
  }
  await page.locator('[data-account-action="switch"]').click();
  const roleModal = page.locator('.modal-overlay:not(.is-leaving)');
  await roleModal.locator(`[data-demo-user="${userId}"]`).click();
  await page.waitForFunction(expected => document.querySelector('#user-name')?.textContent === expected && !document.querySelector('.modal-overlay:not(.is-leaving)'), displayName);
}

async function assertCurrentCitizenTab(page, tab) {
  await page.waitForFunction(expected => {
    const current = [...document.querySelectorAll('.bottom-nav [data-tab][aria-current="page"]')];
    return current.length === 1 && current[0].dataset.tab === expected;
  }, tab);
}

async function settleEntranceAnimations(page) {
  await page.evaluate(async () => {
    const animations = document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(animations.map(animation => animation.finished.catch(() => {})));
  });
}

async function findDefectMarkerCandidates(page, mobile = false) {
  return page.locator('#drone-canvas').evaluate((canvas, mobile) => {
    const context = canvas.getContext('2d');
    const { width, height } = canvas;
    const pixels = context.getImageData(0, 0, width, height).data;
    const rect = canvas.getBoundingClientRect();
    const pixelScale = canvas.width / rect.width;
    const colors = mobile ? [[115, 189, 232], [242, 182, 95], [255, 107, 107]] : [[85, 230, 196], [115, 189, 232], [242, 182, 95], [255, 107, 107]];
    const matches = [];
    const whiteRadius = mobile ? Math.max(8, Math.ceil(8 * pixelScale)) : 3;
    const isWhite = (x, y) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return false;
      const offset = (y * width + x) * 4;
      return pixels[offset] > 225 && pixels[offset + 1] > 235 && pixels[offset + 2] > 225;
    };
    for (let y = 2; y < height - 2; y += 1) {
      for (let x = 2; x < width - 2; x += 1) {
        const offset = (y * width + x) * 4;
        const tolerance = mobile ? 24 : 0;
        if (!colors.some(color => Math.max(Math.abs(pixels[offset] - color[0]), Math.abs(pixels[offset + 1] - color[1]), Math.abs(pixels[offset + 2] - color[2])) <= tolerance)) continue;
        let whiteNearby = false;
        for (let dy = -whiteRadius; dy <= whiteRadius && !whiteNearby; dy += 1) {
          for (let dx = -whiteRadius; dx <= whiteRadius; dx += 1) {
            if (isWhite(x + dx, y + dy)) {
              whiteNearby = true;
              break;
            }
          }
        }
        if (!whiteNearby) continue;
        if (matches.some(point => Math.hypot(point.x - x, point.y - y) < 22 * pixelScale)) continue;
        matches.push({ x, y });
      }
    }
    return matches.map(point => ({
      x: rect.left + point.x * rect.width / width,
      y: rect.top + point.y * rect.height / height
    }));
  });
}

async function assertPhotoZoom(page, selector) {
  const scope = page.locator(selector);
  const viewport = scope.locator('[data-photo-zoom-viewport]');
  const readout = scope.locator('[data-photo-zoom-readout]');
  await page.waitForFunction(() => {
    const image = document.querySelector('.photo-zoom [data-photo-zoom-image]');
    return image?.complete && image.naturalWidth > 0;
  });
  if ((await readout.innerText()).trim() !== '100%') throw new Error('照片查看器初始缩放不是 100%');
  await scope.getByRole('button', { name: '放大照片' }).click();
  await page.waitForFunction(() => Number(document.querySelector('.photo-zoom [data-photo-zoom-viewport]')?.dataset.zoomScale) > 1);
  const buttonScale = Number(await viewport.getAttribute('data-zoom-scale'));
  const box = await viewport.boundingBox();
  if (!box) throw new Error('照片缩放视口不可见');
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.45);
  await page.mouse.wheel(0, -240);
  await page.waitForFunction(previous => Number(document.querySelector('.photo-zoom [data-photo-zoom-viewport]')?.dataset.zoomScale) > previous, buttonScale);
  const beforePan = await viewport.getAttribute('data-pan-x');
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.58, { steps: 5 });
  await page.mouse.up();
  if (await viewport.getAttribute('data-pan-x') === beforePan) throw new Error('照片放大后拖动未改变画面位置');
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width + 900, box.y + box.height + 700, { steps: 4 });
  await page.mouse.up();
  const bounded = await viewport.evaluate(element => {
    const image = element.querySelector('[data-photo-zoom-image]');
    const scale = Number(element.dataset.zoomScale);
    const limitX = Math.max(0, (image.offsetWidth * scale - element.clientWidth) / 2);
    const limitY = Math.max(0, (image.offsetHeight * scale - element.clientHeight) / 2);
    return Math.abs(Number(element.dataset.panX)) <= limitX + 1 && Math.abs(Number(element.dataset.panY)) <= limitY + 1;
  });
  if (!bounded) throw new Error('照片拖动越界，画面被移出可视区域');
  await scope.getByRole('button', { name: '复位照片' }).click();
  await page.waitForFunction(() => {
    const element = document.querySelector('.photo-zoom [data-photo-zoom-viewport]');
    return element?.dataset.zoomScale === '1.000' && element.dataset.panX === '0.00' && element.dataset.panY === '0.00';
  });
  if ((await readout.innerText()).trim() !== '100%') throw new Error('照片复位后百分比未恢复');
  if (!(await scope.getByRole('button', { name: '缩小照片' }).isDisabled())) throw new Error('照片 100% 时缩小按钮仍可点击');
}

const mediaSessions = new WeakMap();

async function emulateReducedPreferences(page) {
  // Keep the session alive so Chrome retains emulated media features.
  const cdp = await page.context().newCDPSession(page);
  mediaSessions.set(page, cdp);
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-reduced-motion', value: 'reduce' },
      { name: 'prefers-reduced-transparency', value: 'reduce' }
    ]
  });
  await page.waitForFunction(() => {
    const surface = document.querySelector('.sidebar, .citizen-header');
    if (!surface) return false;
    const style = getComputedStyle(surface);
    return style.backgroundColor === 'rgb(255, 255, 255)' && style.backdropFilter === 'none';
  });
}

try {
  if (!externalBase) {
    server = createPlatformServer({ db, uploadDir, demoMode: true });
    ({ url: base } = await listen(server, 0));
  }
  browser = await chromium.launch({
    headless: true,
    executablePath: findChromePath(),
    args: ['--disable-dev-shm-usage']
  });

  const adminContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const admin = await adminContext.newPage();
  watch(admin, 'admin');
  await admin.goto(`${base}/admin/#/dashboard`, { waitUntil: 'networkidle' });
  await assertRendered(admin, '登录管理平台', '管理端/登录页');
  const demoAccount = await admin.evaluate(async () => {
    const { api } = await import('/shared/api.js');
    return (await api('/api/auth/demo-users')).find(user => user.id === 'gov-1');
  });
  await admin.locator(`[data-demo-fill="${demoAccount.id}"]`).click();
  assert.equal(await admin.locator('#login-username').inputValue(), demoAccount.username, '演示账号未一键填入用户名');
  assert.equal(await admin.locator('#login-password').inputValue(), demoAccount.demoPassword, '演示账号未一键填入密码');
  await admin.locator('#login-username').fill(adminUsername);
  await admin.locator('#login-password').fill(adminPassword);
  await admin.getByRole('button', { name: '安全登录', exact: true }).click();
  await admin.waitForFunction(() => !document.querySelector('#admin-shell')?.hidden && document.querySelector('#auth-screen')?.hidden);
  await assertRendered(admin, '健康总览', '管理端/正式登录');
  admin.cityhealthAllowInitialSessionError = false;
  const routes = [
    ['dashboard', '健康总览'],
    ['facilities', '设施台账'],
    ['facility/fac-1', '桂花苑小区'],
    ['inspections', '巡检任务'],
    ['flight', '无人机飞行预演'],
    ['detections', '识别记录'],
    ['reviews', '复核任务'],
    ['responses', '响应台账'],
    ['workorders', '工单列表'],
    ['public', '线索台账'],
    ['audit', '操作记录']
  ];
  for (const [route, marker] of routes) {
    if (route === 'flight') await selectDemoUser(admin, 'gov-1', '陈监管');
    await admin.goto(`${base}/admin/#/${route}`, { waitUntil: 'networkidle' });
    await assertRendered(admin, marker, `管理端/${route}`);
    if (route === 'facility/fac-1' && /\b(crack|spall|hollow|corrosion|leak|sealant)\b/.test(await admin.locator('#app').innerText())) {
      const english = (await admin.locator('#app').innerText()).split('\n').filter(line => /\b(crack|spall|hollow|corrosion|leak|sealant)\b/.test(line));
      throw new Error(`设施详情仍显示英文缺陷枚举：${english.join(' | ')}`);
    }
    if (route === 'facility/fac-1') {
      await admin.getByRole('button', { name: '参数化模型', exact: true }).click();
      await admin.waitForSelector('.modal');
      const modelText = await admin.locator('.modal').innerText();
      if (!modelText.includes('台账参数化生成') || !modelText.includes('净空通过') || !modelText.includes('逐段采样碰撞校核') || !modelText.includes('非实测三维模型')) {
        throw new Error(`参数化模型验收缺少来源或净空证据：${modelText}`);
      }
      await admin.screenshot({ path: join(artifactDir, 'admin-facility-parametric-model.png'), fullPage: true });
      await admin.locator('.modal').getByRole('button', { name: '完成' }).click();
      await admin.locator('.assessment-reference').first().scrollIntoViewIfNeeded();
      await admin.waitForFunction(() => {
        const image = document.querySelector('.assessment-reference img');
        return image?.complete && image.naturalWidth > 0 && image.src.includes('/assets/defect-references/') && !image.src.startsWith('data:');
      });
      const facilityReference = await admin.locator('.assessment-reference').first().evaluate(figure => ({
        src: figure.querySelector('img').src,
        alt: figure.querySelector('img').alt,
        text: figure.innerText
      }));
      if (!facilityReference.alt.includes('真实参考照片') || !facilityReference.text.includes('非本设施实拍') || !facilityReference.text.includes('CC BY 4.0')) {
        throw new Error(`设施详情参考照片缺少真实性或授权说明：${JSON.stringify(facilityReference)}`);
      }
      await settleEntranceAnimations(admin);
      await admin.screenshot({ path: join(artifactDir, 'admin-facility-defect-references.png'), fullPage: true });
      const facilityPhotoButton = admin.locator('.assessment-reference-open').first();
      await facilityPhotoButton.click();
      await admin.waitForSelector('.modal .photo-zoom-viewport');
      await assertPhotoZoom(admin, '.modal .photo-zoom');
      await admin.locator('.modal').getByRole('button', { name: '放大照片' }).click();
      await admin.locator('.modal').getByRole('button', { name: '放大照片' }).click();
      await settleEntranceAnimations(admin);
      await admin.screenshot({ path: join(artifactDir, 'admin-facility-defect-zoom.png'), fullPage: true });
      await admin.locator('.modal').getByRole('button', { name: '复位照片' }).click();
      await admin.keyboard.press('Escape');
      await admin.waitForTimeout(250);
      const facilityFocusState = await admin.evaluate(() => ({
        overlayCount: document.querySelectorAll('.modal-overlay').length,
        active: document.activeElement?.outerHTML?.slice(0, 300),
        triggerCount: document.querySelectorAll('.assessment-reference-open').length
      }));
      if (facilityFocusState.overlayCount || !await admin.evaluate(() => document.activeElement?.matches('.assessment-reference-open'))) {
        throw new Error(`设施照片弹窗关闭后焦点未恢复：${JSON.stringify(facilityFocusState)}`);
      }
    }
    const overflow = await admin.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    if (overflow) throw new Error(`管理端/${route} 存在横向溢出`);
    await settleEntranceAnimations(admin);
    await admin.screenshot({ path: join(artifactDir, `admin-${route.split('/')[0]}.png`), fullPage: true });
  }

  await admin.goto(`${base}/admin/#/flight`, { waitUntil: 'networkidle' });
  await assertRendered(admin, '无人机飞行预演', '管理端/时间线回放');
  await admin.waitForFunction(() => !document.querySelector('[data-drone-control="timeline"]')?.disabled);
  await admin.locator('[data-drone-action="timeline-toggle"]').click();
  try {
    await admin.waitForFunction(() => document.querySelector('#drone-canvas')?.dataset.healthGrade, null, { timeout: 5000 });
  } catch (error) {
    const timelineDebug = await admin.evaluate(() => ({
      buttons: [...document.querySelectorAll('[data-drone-action="timeline-toggle"]')].map(button => ({ text: button.textContent, pressed: button.getAttribute('aria-pressed') })),
      position: document.querySelector('[data-drone-readout="timelinePosition"]')?.textContent,
      event: document.querySelector('[data-drone-readout="timelineEvent"]')?.textContent,
      grade: document.querySelector('[data-drone-readout="timelineGrade"]')?.textContent,
      canvasGrade: document.querySelector('#drone-canvas')?.dataset.healthGrade,
      timelineDisabled: document.querySelector('[data-drone-control="timeline"]')?.disabled
    }));
    throw new Error(`时间线回放未同步：${JSON.stringify(timelineDebug)}\n${errors.join('\n') || error.message}`);
  }
  const timelineGrade = await admin.locator('#drone-canvas').getAttribute('data-health-grade');
  if (!['I', 'II', 'III', 'IV'].includes(timelineGrade)) throw new Error(`时间线回放未生成有效健康等级：${timelineGrade}`);
  await admin.locator('[data-drone-control="timeline"]').evaluate(input => {
    input.value = '0';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await admin.waitForFunction(() => document.querySelector('[data-drone-readout="timelinePosition"]')?.textContent.startsWith('1 /'));
  await admin.locator('[data-drone-action="timeline-play"]').click();
  await admin.waitForFunction(() => document.querySelector('[data-drone-readout="timelinePosition"]')?.textContent.startsWith('2 /'));
  await admin.locator('[data-drone-action="timeline-play"]').click();
  await admin.locator('[data-drone-action="timeline-toggle"]').click();
  await admin.waitForFunction(() => !document.querySelector('#drone-canvas')?.dataset.healthGrade);
  await admin.screenshot({ path: join(artifactDir, 'admin-flight-timeline.png'), fullPage: true });

  await admin.goto(`${base}/admin/#/flight`, { waitUntil: 'networkidle' });
  await assertRendered(admin, '无人机飞行预演', '管理端/无人机飞行预演');
  await admin.waitForFunction(() => {
    const canvas = document.querySelector('#drone-canvas');
    return canvas && canvas.width > 600 && canvas.height > 500;
  });
  await admin.locator('#drone-canvas').scrollIntoViewIfNeeded();
  const canvasInfo = await admin.locator('#drone-canvas').evaluate(canvas => ({
    width: canvas.width,
    height: canvas.height,
    pngLength: canvas.toDataURL('image/png').length
  }));
  if (canvasInfo.pngLength < 50_000) throw new Error(`无人机三维画布未绘制有效画面（PNG 长度 ${canvasInfo.pngLength}）\n${errors.join('\n')}`);
  const defectCandidates = await findDefectMarkerCandidates(admin);
  assert.ok(defectCandidates.length > 0, '无人机画布中未找到可点击的缺陷标记');
  let defectOpened = false;
  const defectAttempts = [];
  for (const point of defectCandidates.slice(0, 24)) {
    await admin.mouse.click(point.x, point.y);
    await admin.waitForTimeout(140);
    if (await admin.locator('.flight-defect-overlay').isVisible()) {
      defectOpened = true;
      break;
    }
    defectAttempts.push({ point, selected: await admin.locator('.flight-selection').isVisible() ? await admin.locator('[data-drone-selection="title"]').innerText() : '' });
    if (await admin.locator('.flight-selection').isVisible()) {
      await admin.getByRole('button', { name: '关闭对象详情' }).click();
    }
    await admin.getByRole('button', { name: '等距', exact: true }).click();
    await admin.waitForTimeout(100);
  }
  if (!defectOpened) throw new Error(`点击缺陷标记后未打开真实参考照片：${JSON.stringify(defectAttempts)}`);
  const defectOverlayBox = await admin.locator('.flight-defect-overlay').boundingBox();
  if (!defectOverlayBox || Math.abs(defectOverlayBox.x) > 1 || Math.abs(defectOverlayBox.y) > 1 || Math.abs(defectOverlayBox.width - 1440) > 1 || Math.abs(defectOverlayBox.height - 1000) > 1) {
    throw new Error(`桌面端缺陷详情未覆盖整个视口：${JSON.stringify(defectOverlayBox)}`);
  }
  await admin.waitForFunction(() => {
    const image = document.querySelector('[data-drone-defect-detail="image"]');
    return image?.complete && image.naturalWidth > 0 && image.src.includes('/assets/defect-references/') && !image.src.startsWith('data:');
  });
  const defectDetailText = await admin.locator('.flight-defect-dialog').innerText();
  const defectAlt = await admin.locator('[data-drone-defect-detail="image"]').getAttribute('alt');
  if (!defectDetailText.includes('非本设施实拍') || !defectDetailText.includes('非检测证据') || !defectDetailText.includes('CC BY 4.0') || !defectDetailText.includes('模拟置信度') || !defectAlt.includes('真实参考照片')) {
    throw new Error(`真实参考照片缺少来源或模拟数据说明：${defectDetailText}\n${defectAlt}`);
  }
  await settleEntranceAnimations(admin);
  await admin.screenshot({ path: join(artifactDir, 'admin-flight-defect-detail.png'), fullPage: true });
  await assertPhotoZoom(admin, '.flight-defect-dialog .photo-zoom');
  await admin.locator('.flight-defect-dialog').getByRole('button', { name: '放大照片' }).click();
  await admin.locator('.flight-defect-dialog').getByRole('button', { name: '放大照片' }).click();
  await admin.screenshot({ path: join(artifactDir, 'admin-flight-defect-zoom.png'), fullPage: true });
  await admin.locator('.flight-defect-dialog').getByRole('button', { name: '复位照片' }).click();
  await admin.keyboard.press('Escape');
  await admin.waitForFunction(() => document.querySelector('[data-drone-defect-detail]')?.hidden && document.activeElement?.id === 'drone-canvas');
  const detailVariants = await admin.evaluate(async () => {
    const { DEFECT_REFERENCES } = await import('/admin/drone/defect-detail.js');
    return Promise.all(Object.entries(DEFECT_REFERENCES).map(async ([type, reference]) => {
      const image = new Image();
      image.src = new URL(reference.image, location.href).href;
      await image.decode();
      return { type, src: image.src, width: image.naturalWidth, height: image.naturalHeight };
    }));
  });
  assert.equal(detailVariants.length, 6);
  assert.ok(detailVariants.every(item => item.width > 0 && item.height > 0), '部分真实参考照片无法解码');
  assert.equal(new Set(detailVariants.map(item => item.src)).size, 6, '六类缺陷应使用不同的真实参考照片');
  assert.ok(detailVariants.find(item => item.type === 'crack').width >= 1189, '墙面裂缝照片未保留高清原图');
  assert.ok(detailVariants.find(item => item.type === 'spall').width >= 2206, '饰面缺失照片未恢复原生分辨率');

  const routeOptions = await admin.locator('[data-drone-control="route"] option').evaluateAll(options => options.map(option => ({ value: option.value, label: option.textContent.trim() })));
  assert.deepEqual(routeOptions.map(option => option.value), ['facade', 'roof', 'orbit', 'perimeter', 'public']);
  assert.equal(routeOptions.length, 5, '无人机预演应提供五条社区航线');
  const progressBefore = Number(await admin.locator('[data-drone-control="progress"]').inputValue());
  if ((await admin.locator('[data-drone-readout="play"]').innerText()).includes('继续')) {
    await admin.locator('[data-drone-action="toggle"]').click();
  }
  await admin.waitForFunction(previous => Number(document.querySelector('[data-drone-control="progress"]').value) > previous, progressBefore);
  await admin.locator('[data-drone-action="toggle"]').click();
  await admin.getByRole('button', { name: '俯视', exact: true }).click();
  await admin.waitForFunction(() => document.querySelector('[data-drone-readout="scene"]')?.textContent.includes('俯视视角'));

  const canvasBox = await admin.locator('#drone-canvas').boundingBox();
  if (!canvasBox) throw new Error('无人机画布不可见，无法验证对象拾取');
  const pickCandidates = [[0.38, 0.53], [0.62, 0.57], [0.5, 0.42], [0.42, 0.65], [0.58, 0.68]];
  let picked = false;
  for (const [xRatio, yRatio] of pickCandidates) {
    await admin.mouse.click(canvasBox.x + canvasBox.width * xRatio, canvasBox.y + canvasBox.height * yRatio);
    await admin.waitForTimeout(140);
    if (await admin.locator('.flight-selection').isVisible()) {
      picked = true;
      break;
    }
  }
  if (!picked) throw new Error('无人机场景未通过画布点击选中任何对象');
  if (await admin.locator('div[data-drone-defect-detail=""]').isVisible()) {
    await admin.keyboard.press('Escape');
    await admin.waitForFunction(() => document.querySelector('[data-drone-defect-detail]')?.hidden);
  }
  if (!(await admin.locator('[data-drone-selection="title"]').innerText()).trim()) throw new Error('对象选中详情缺少标题');
  await admin.getByRole('button', { name: '聚焦对象' }).click();
  await admin.getByRole('button', { name: '关闭对象详情' }).click();
  if (await admin.locator('.flight-selection').isVisible()) throw new Error('对象详情关闭后面板仍可见');

  const tourButton = admin.locator('[data-drone-action="tour"]');
  await tourButton.click();
  if ((await tourButton.getAttribute('aria-pressed')) !== 'true') throw new Error('自动巡游未开启');
  await admin.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.5);
  await admin.mouse.wheel(0, -120);
  if ((await tourButton.getAttribute('aria-pressed')) !== 'false') throw new Error('鼠标滚轮未接管自动巡游');

  await admin.getByRole('button', { name: '俯视', exact: true }).click();
  await admin.waitForTimeout(350);
  await admin.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.55);
  await admin.mouse.down({ button: 'right' });
  await admin.mouse.move(canvasBox.x + canvasBox.width * 0.58, canvasBox.y + canvasBox.height * 0.6, { steps: 6 });
  await admin.mouse.up({ button: 'right' });
  await admin.waitForFunction(() => document.querySelector('[data-drone-readout="scene"]')?.textContent.includes('自由视角'));

  await admin.locator('[data-drone-action="fault"]').click();
  await admin.waitForFunction(() => document.querySelector('[data-drone-readout="traffic"]')?.textContent.includes('故障警报'));
  await admin.waitForFunction(() => document.querySelector('[data-drone-list="events"]')?.textContent.includes('模拟车辆故障停车'));
  await admin.locator('[data-drone-action="fault"]').click();
  await admin.waitForFunction(() => document.querySelector('[data-drone-readout="traffic"]')?.textContent.includes('路网正常'));

  await admin.locator('[data-drone-action="toggle"]').click();
  const pausedProgress = Number(await admin.locator('[data-drone-control="progress"]').inputValue());
  await admin.waitForTimeout(350);
  if (Number(await admin.locator('[data-drone-control="progress"]').inputValue()) !== pausedProgress) throw new Error('暂停后飞行进度仍继续变化');
  await admin.locator('[data-drone-action="toggle"]').click();
  await admin.waitForFunction(previous => Number(document.querySelector('[data-drone-control="progress"]').value) > previous, pausedProgress);

  await admin.getByRole('button', { name: '屋面', exact: true }).click();
  await admin.waitForFunction(() => document.querySelector('[data-drone-readout="scene"]')?.textContent.includes('屋面细节'));
  await admin.getByRole('button', { name: '跟随', exact: true }).click();
  await admin.waitForFunction(() => document.querySelector('[data-drone-readout="scene"]')?.textContent.includes('无人机跟随'));
  await admin.locator('[data-drone-control="route"]').selectOption('roof');
  await admin.waitForFunction(() => document.querySelector('[data-drone-readout="description"]')?.textContent.includes('排水构件'));
  for (const [route, marker] of [['perimeter', '围栏'], ['public', '公共活动空间'], ['orbit', '十二栋'], ['facade', '十二栋']]) {
    await admin.locator('[data-drone-control="route"]').selectOption(route);
    await admin.waitForFunction(expected => document.querySelector('[data-drone-readout="description"]')?.textContent.includes(expected), marker);
    assert.equal(await admin.locator('[data-drone-control="route"]').inputValue(), route);
  }
  await admin.locator('[data-drone-control="facility"]').selectOption('fac-2');
  await admin.waitForFunction(() => document.querySelector('[data-drone-readout="scene"]')?.textContent.includes('文晖公寓'));
  const flightDownloadPromise = admin.waitForEvent('download');
  await admin.getByRole('button', { name: '导出预演图' }).click();
  const flightDownload = await flightDownloadPromise;
  if (!flightDownload.suggestedFilename().endsWith('.png')) throw new Error('无人机预演图下载文件名不是 PNG');
  await flightDownload.saveAs(resolve(artifactDir, flightDownload.suggestedFilename()));
  const exportedPng = await readFile(resolve(artifactDir, flightDownload.suggestedFilename()));
  const exportPixels = await admin.evaluate(async base64 => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, Math.floor(image.naturalHeight * 0.88), image.naturalWidth, Math.ceil(image.naturalHeight * 0.12)).data;
    let dark = 0;
    let gold = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index] < 30 && pixels[index + 1] < 45 && pixels[index + 2] < 55) dark += 1;
      if (pixels[index] > 180 && pixels[index + 1] > 140 && pixels[index + 1] < 230 && pixels[index + 2] < 150) gold += 1;
    }
    return { width: image.naturalWidth, height: image.naturalHeight, dark, gold };
  }, exportedPng.toString('base64'));
  if (exportPixels.dark < 1000 || exportPixels.gold < 100) throw new Error(`导出PNG缺少模拟声明水印图层：${JSON.stringify(exportPixels)}`);
  await settleEntranceAnimations(admin);
  await admin.screenshot({ path: join(artifactDir, 'admin-flight-interaction.png'), fullPage: true });

  await admin.goto(`${base}/admin/#/facilities`, { waitUntil: 'networkidle' });
  await assertRendered(admin, '设施台账', '管理端/本地检索');
  let facilityRequests = 0;
  const countFacilityRequests = request => {
    if (new URL(request.url()).pathname === '/api/facilities') facilityRequests += 1;
  };
  admin.on('request', countFacilityRequests);
  try {
    const beforeSearch = facilityRequests;
    const query = '桂花苑小区';
    await admin.locator('[data-filter="q"]').fill(query);
    await admin.waitForFunction(() => document.querySelectorAll('.facility-card').length === 1);
    await admin.waitForFunction(expected => {
      const input = document.querySelector('[data-filter="q"]');
      return input?.value === expected && document.activeElement === input
        && input.selectionStart === expected.length && input.selectionEnd === expected.length;
    }, query);
    assert.equal(facilityRequests, beforeSearch, '本地检索不应再次请求 /api/facilities');
  } finally {
    admin.off('request', countFacilityRequests);
  }

  await admin.goto(`${base}/admin/#/dashboard`, { waitUntil: 'networkidle' });
  await assertRendered(admin, '文晖公寓', '管理端/看板数据');
  if (!(await admin.locator('body').innerText()).includes('文晖公寓')) throw new Error('看板未加载真实高风险设施数据');
  if (!(await admin.locator('.trend-line').getAttribute('d'))?.includes('L')) throw new Error('巡检趋势图未绘制');
  const downloadPromise = admin.waitForEvent('download');
  await admin.getByRole('button', { name: '导出监管报表' }).click();
  const download = await downloadPromise;
  if (!download.suggestedFilename().endsWith('.csv')) throw new Error('监管报表下载文件名不是 CSV');
  const csvPath = resolve(artifactDir, download.suggestedFilename());
  await download.saveAs(csvPath);
  const csv = await readFile(csvPath, 'utf8');
  if (!csv.includes('设施') || !csv.includes('桂花苑小区')) throw new Error('监管报表内容不完整');

  await admin.goto(`${base}/admin/#/dashboard`, { waitUntil: 'networkidle' });
  await assertRendered(admin, '健康总览', '管理端/角色切换');
  await selectDemoUser(admin, 'repair-1', '李维修');
  if (await admin.locator('[data-nav="public"]').getAttribute('hidden') === null) throw new Error('维修角色仍显示公众线索导航');
  if (await admin.locator('[data-nav="audit"]').getAttribute('hidden') === null) throw new Error('维修角色仍显示审计导航');
  if (await admin.getByRole('button', { name: '导出监管报表' }).count()) throw new Error('维修角色仍显示监管报表导出');
  await admin.goto(`${base}/admin/#/workorders`, { waitUntil: 'networkidle' });
  await assertRendered(admin, '整改工单', '管理端/维修角色工单范围');
  if ((await admin.locator('tbody').innerText()).includes('桂花苑小区')) throw new Error('维修角色看到了其他处置单位的工单');
  await selectDemoUser(admin, 'gov-1', '陈监管');
  if (await admin.locator('[data-nav="public"]').getAttribute('hidden') !== null) throw new Error('监管角色未恢复公众线索导航');

  await admin.goto(`${base}/admin/#/detections`, { waitUntil: 'networkidle' });
  await assertRendered(admin, 'AI 缺陷识别', '管理端/检测修正表单');
  await admin.getByRole('button', { name: '人工复核' }).first().click();
  await admin.locator('[name="status"]').selectOption('修正');
  if (!(await admin.locator('[name="defectType"]').count())) throw new Error('修正复核表单缺少缺陷类型字段');
  await admin.locator('[name="note"]').fill('浏览器验收修正复核必填项');
  await admin.getByRole('button', { name: '提交复核' }).click();
  await admin.waitForFunction(() => document.body.innerText.includes('修正检测结果时必须选择缺陷类型'));
  await admin.locator('[data-close-modal]').first().click();

  const calibrationIndex = await admin.evaluate(async () => {
    const { api } = await import('/shared/api.js');
    const rows = await api('/api/detections');
    return rows.findIndex(row => row.id === 'det-6');
  });
  assert.ok(calibrationIndex >= 0, '未找到用于标定的 det-6 记录');
  const calibrationRow = admin.locator('#app tbody tr').nth(calibrationIndex);
  await calibrationRow.getByRole('button', { name: '尺寸标定' }).click();
  await admin.locator('[name="imageWidthPx"]').fill('4000');
  await admin.locator('[name="imageHeightPx"]').fill('3000');
  await admin.locator('[name="lengthPx"]').fill('250');
  await admin.locator('[name="widthPx"]').fill('25');
  await admin.locator('[name="referenceLengthPx"]').fill('500');
  await admin.locator('[name="referenceLengthMeters"]').fill('1');
  await admin.getByRole('button', { name: '保存标定' }).click();
  await admin.waitForFunction(() => document.body.innerText.includes('尺寸标定已保存'));
  await admin.waitForFunction(() => document.body.innerText.includes('0.5 × 0.05 m'));

  await admin.goto(`${base}/admin/#/inspections`, { waitUntil: 'networkidle' });
  await admin.getByRole('button', { name: '新建巡检任务' }).click();
  await admin.locator('[name="facilityId"]').fill('fac-3');
  await admin.locator('[name="buildingId"]').fill('bld-3-2');
  await admin.locator('[name="componentId"]').fill('cmp-3-2-roof');
  await admin.locator('[name="scope"]').fill('浏览器验收：屋面及排水系统');
  await admin.locator('[name="plannedAt"]').fill(new Date(Date.now() + 3_600_000).toISOString().slice(0, 16));
  await admin.locator('[name="assignee"]').fill('林巡检');
  await admin.getByRole('button', { name: '创建任务' }).click();
  await admin.waitForFunction(() => document.body.innerText.includes('浏览器验收：屋面及排水系统'));
  const taskRow = admin.locator('tbody tr').filter({ hasText: '浏览器验收：屋面及排水系统' }).first();
  const inspectionTransitions = {
    待执行: ['采集中', '异常终止'], 采集中: ['待上传', '异常终止'], 待上传: ['数据质检中', '异常终止'],
    数据质检中: ['待分析', '异常终止'], 待分析: ['分析中', '异常终止'], 分析中: ['已完成', '异常终止']
  };
  let currentStatus = '待执行';
  for (const status of ['采集中', '待上传', '数据质检中', '待分析']) {
    await taskRow.getByRole('button', { name: '更新状态' }).click();
    await admin.waitForSelector('#modal-title:text-is("更新巡检状态")');
    await admin.waitForFunction(() => document.querySelectorAll('.modal-overlay:not(.is-leaving)').length === 1);
    const selectedStatus = await admin.locator('.modal-overlay:not(.is-leaving) [name="status"]').inputValue();
    assert.ok(inspectionTransitions[currentStatus].includes(selectedStatus), `状态弹窗展示了非法目标状态：${currentStatus} → ${selectedStatus}`);
    await admin.locator('.modal-overlay:not(.is-leaving) [name="status"]').selectOption(status);
    await admin.getByRole('button', { name: '保存状态' }).click();
    await admin.waitForFunction(expected => {
      const rows = [...document.querySelectorAll('tbody tr')];
      return rows.some(row => row.innerText.includes('浏览器验收：屋面及排水系统') && row.innerText.includes(expected));
    }, status);
    await admin.waitForFunction(() => !document.querySelector('.modal-overlay:not(.is-leaving)'));
    currentStatus = status;
  }
  await taskRow.getByRole('button', { name: '轻量分析' }).click();
  await admin.locator('[name="defectType"]').selectOption('spall');
  await admin.locator('[name="severity"]').fill('95');
  await admin.locator('[name="componentImportance"]').selectOption('structural');
  await admin.locator('[name="environment"]').fill('80');
  await admin.locator('[name="location"]').fill('浏览器验收屋面区域');
  await admin.getByRole('button', { name: '开始分析' }).click();
  await admin.waitForSelector('#modal-title:text-is("分析结果")');
  const analysisText = await admin.locator('.modal').innerText();
  if (!analysisText.includes('IV 级 · 紧急') || !analysisText.includes('演示规则')) throw new Error('浏览器分析结果未正确展示');
  if (analysisText.includes('{') || analysisText.includes('"id"')) throw new Error('分析结果弹窗暴露了原始 JSON');
  if (/"(?:analysis|assessment|detection|dimensions|reasons)"\s*:/.test(analysisText) || await admin.locator('.modal pre').count()) {
    throw new Error('分析结果弹窗包含原始 JSON 载荷');
  }
  if (!analysisText.includes('综合得分') || !analysisText.includes('主体结构构件')) throw new Error('分析结果缺少四维评分说明');
  await settleEntranceAnimations(admin);
  await admin.screenshot({ path: join(artifactDir, 'admin-analysis-result.png'), fullPage: true });
  await admin.getByRole('button', { name: '完成' }).click();

  const closure = await admin.evaluate(async () => {
    const { api } = await import('/shared/api.js');
    const rows = await api('/api/detections');
    const detection = rows[0];
    return { assessmentId: detection?.assessment?.id, detectionId: detection?.id };
  });
  assert.ok(closure.assessmentId, '浏览器初判后未生成关联评估');

  await admin.goto(`${base}/admin/#/reviews`, { waitUntil: 'networkidle' });
  await selectDemoUser(admin, 'expert-1', '赵工');
  await admin.waitForFunction(() => !document.querySelector('.loading-state'));
  const reviewState = await admin.evaluate(async assessmentId => {
    const { api } = await import('/shared/api.js');
    const rows = await api('/api/reviews');
    return rows.some(row => row.assessmentId === assessmentId);
  }, closure.assessmentId);
  assert.ok(reviewState, '专家复核任务未分配给当前专家');
  const reviewRow = admin.locator('#app tbody tr').filter({ hasText: closure.assessmentId });
  for (const status of ['待接单', '复核中']) {
    const currentReviewStatus = await admin.evaluate(async assessmentId => {
      const { api } = await import('/shared/api.js');
      const rows = await api('/api/reviews');
      return rows.find(row => row.assessmentId === assessmentId)?.status;
    }, closure.assessmentId);
    if (currentReviewStatus === status) continue;
    await reviewRow.locator('[data-action="update-review"]').click();
    const reviewModal = admin.locator('.modal-overlay:not(.is-leaving)');
    await reviewModal.locator('[name="status"]').selectOption(status);
    await admin.getByRole('button', { name: '保存复核' }).click();
    await admin.waitForFunction(expected => {
      const row = [...document.querySelectorAll('#app tbody tr')].find(item => item.innerText.includes(expected.id));
      return row?.innerText.includes(expected.status);
    }, { id: closure.assessmentId, status });
    await admin.waitForFunction(() => !document.querySelector('.modal-overlay:not(.is-leaving)'));
  }
  const expertOpinion = '确认紧急风险，建议立即临时管控并开展专业维修。';
  await reviewRow.locator('[data-action="update-review"]').click();
  const reviewCompletionModal = admin.locator('.modal-overlay:not(.is-leaving)');
  await reviewCompletionModal.locator('[name="status"]').selectOption('已完成');
  await reviewCompletionModal.locator('[name="expertGrade"]').selectOption('IV');
  await reviewCompletionModal.locator('[name="conclusion"]').fill('确认');
  await reviewCompletionModal.locator('[name="opinion"]').fill(expertOpinion);
  await admin.getByRole('button', { name: '保存复核' }).click();
  await admin.waitForFunction(expected => {
    const row = [...document.querySelectorAll('#app tbody tr')].find(item => item.innerText.includes(expected));
    return row?.innerText.includes('已完成') && row.innerText.includes('专家 IV');
  }, closure.assessmentId);
  await admin.screenshot({ path: join(artifactDir, 'admin-governance-review.png'), fullPage: true });

  await admin.goto(`${base}/admin/#/responses`, { waitUntil: 'networkidle' });
  await selectDemoUser(admin, 'gov-1', '陈监管');
  const responseRow = admin.locator('#app tbody tr').filter({ hasText: closure.assessmentId });
  await responseRow.getByRole('button', { name: '响应处置' }).click();
  await admin.locator('[name="status"]').selectOption('已响应');
  await admin.locator('[name="action"]').fill('责任部门确认接收，已启动现场核查与临时管控。');
  await admin.getByRole('button', { name: '保存响应' }).click();
  await admin.waitForFunction(expected => {
    const row = [...document.querySelectorAll('#app tbody tr')].find(item => item.innerText.includes(expected));
    return row?.innerText.includes('已响应') && row.innerText.includes('临时管控');
  }, closure.assessmentId);

  await admin.goto(`${base}/admin/#/workorders`, { waitUntil: 'networkidle' });
  await admin.getByRole('button', { name: '新建工单' }).click();
  const orderRequirement = '浏览器验收：临时管控后完成屋面结构专业维修。';
  await admin.locator('[name="assessmentId"]').fill(closure.assessmentId);
  await admin.locator('[name="unitId"]').selectOption('org-city-maintenance');
  await admin.locator('[name="owner"]').fill('李维修');
  await admin.locator('[name="dueAt"]').fill(new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 16));
  await admin.locator('[name="requirement"]').fill(orderRequirement);
  await admin.getByRole('button', { name: '创建工单' }).click();
  await admin.waitForFunction(expected => document.body.innerText.includes(expected), orderRequirement);
  const orderRow = admin.locator('#app tbody tr').filter({ hasText: orderRequirement });
  const orderId = await orderRow.getByRole('button', { name: '详情' }).getAttribute('data-id');
  assert.ok(orderId, '新建工单后未取得工单ID');

  await selectDemoUser(admin, 'repair-1', '李维修');
  for (const status of ['待接单', '处理中', '待复检']) {
    const currentStatus = await admin.evaluate(async workorderId => {
      const { api } = await import('/shared/api.js');
      const rows = await api('/api/workorders');
      return rows.find(row => row.id === workorderId)?.status;
    }, orderId);
    if (currentStatus === status) continue;
    await orderRow.getByRole('button', { name: '流转' }).click();
    const workorderModal = admin.locator('.modal-overlay:not(.is-leaving)');
    await workorderModal.locator('[name="status"]').selectOption(status);
    await workorderModal.locator('[name="note"]').fill(`浏览器验收：${status}`);
    await admin.getByRole('button', { name: '确认流转' }).click();
    await admin.waitForFunction(expected => {
      const row = [...document.querySelectorAll('#app tbody tr')].find(item => item.innerText.includes(expected.requirement));
      return row?.innerText.includes(expected.status);
    }, { requirement: orderRequirement, status });
    await admin.waitForFunction(() => !document.querySelector('.modal-overlay:not(.is-leaving)'));
  }

  await selectDemoUser(admin, 'accept-1', '何验收');
  await orderRow.getByRole('button', { name: '提交复检' }).click();
  const acceptanceModal = admin.locator('.modal-overlay:not(.is-leaving)');
  const acceptancePhotos = await admin.evaluate(() => ['整改前', '整改后'].map((label, index) => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const context = canvas.getContext('2d');
    context.fillStyle = index ? '#dcfce7' : '#fee2e2';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.strokeStyle = index ? '#15803d' : '#b91c1c';
    context.lineWidth = 8;
    context.strokeRect(12, 12, canvas.width - 24, canvas.height - 24);
    context.fillStyle = index ? '#14532d' : '#7f1d1d';
    context.font = 'bold 38px sans-serif';
    context.textAlign = 'center';
    context.fillText(label, canvas.width / 2, canvas.height / 2 + 13);
    return canvas.toDataURL('image/png').split(',')[1];
  }));
  await acceptanceModal.locator('[name="beforePhoto"]').setInputFiles({ name: 'before.png', mimeType: 'image/png', buffer: Buffer.from(acceptancePhotos[0], 'base64') });
  await acceptanceModal.locator('[name="afterPhoto"]').setInputFiles({ name: 'after.png', mimeType: 'image/png', buffer: Buffer.from(acceptancePhotos[1], 'base64') });
  await acceptanceModal.locator('[name="result"]').selectOption('通过');
  await acceptanceModal.locator('[name="reviewer"]').fill('何验收');
  const acceptanceOpinion = '浏览器验收：整改资料完整，复检通过并销号。';
  await acceptanceModal.locator('[name="opinion"]').fill(acceptanceOpinion);
  await acceptanceModal.getByRole('button', { name: '提交复检' }).click();
  await admin.waitForFunction(() => document.body.innerText.includes('复检结果已提交'));
  await admin.waitForFunction(expected => {
    const row = [...document.querySelectorAll('#app tbody tr')].find(item => item.innerText.includes(expected));
    return row?.innerText.includes('已销号');
  }, orderRequirement);
  await orderRow.getByRole('button', { name: '详情' }).click();
  await admin.locator('.modal').getByText(acceptanceOpinion, { exact: true }).waitFor();
  await admin.waitForFunction(() => [...document.querySelectorAll('.acceptance-record img')].length === 2 && [...document.querySelectorAll('.acceptance-record img')].every(image => image.complete && image.naturalWidth >= 320 && image.naturalHeight >= 180));
  await admin.waitForSelector('.modal-overlay.is-open');
  await settleEntranceAnimations(admin);
  await admin.screenshot({ path: join(artifactDir, 'admin-governance-acceptance.png'), fullPage: true });
  await admin.locator('.acceptance-record').scrollIntoViewIfNeeded();
  await admin.waitForFunction(() => [...document.querySelectorAll('.acceptance-record img')].length === 2 && [...document.querySelectorAll('.acceptance-record img')].every(image => image.complete && image.naturalWidth >= 320 && image.naturalHeight >= 180));
  await admin.screenshot({ path: join(artifactDir, 'admin-governance-acceptance-photos.png'), fullPage: true });
  await admin.locator('.modal-footer').getByRole('button', { name: '关闭' }).click();

  await selectDemoUser(admin, 'gov-1', '陈监管');
  const closureEvidence = await admin.evaluate(async ({ facilityId, workorderId, opinion }) => {
    const { api } = await import('/shared/api.js');
    const [timeline, audit] = await Promise.all([
      api(`/api/facilities/${facilityId}/timeline`),
      api('/api/audit')
    ]);
    return {
      replayed: timeline.events.some(event => event.title === '复检通过' && event.detail === opinion),
      audited: audit.some(event => event.action === '提交复检结论' && event.objectId === workorderId)
    };
  }, { facilityId: 'fac-3', workorderId: orderId, opinion: acceptanceOpinion });
  assert.equal(closureEvidence.replayed, true, '复检销号未进入设施时间线回放');
  assert.equal(closureEvidence.audited, true, '复检销号未写入审计日志');

  if (!externalBase) {
    await selectDemoUser(admin, 'admin-1', '系统管理员');
    await admin.goto(`${base}/admin/#/users`, { waitUntil: 'networkidle' });
    await assertRendered(admin, '用户与权限', '管理端/新建社区账号');
    await admin.getByRole('button', { name: '新建用户' }).click();
    const browserUsername = `browser-community-${Date.now()}`;
    const initialPassword = 'BrowserInitial-2026!';
    const changedPassword = 'BrowserChanged-2026!';
    const userForm = admin.locator('#user-form');
    await userForm.locator('[name="name"]').fill('验收社区账号');
    await userForm.locator('[name="username"]').fill(browserUsername);
    await userForm.locator('[name="role"]').selectOption('community');
    await userForm.locator('[name="roleLabel"]').fill('社区管理人员');
    await userForm.locator('[name="org"]').fill('文晖社区');
    await userForm.locator('[name="regionId"]').selectOption('community-2');
    await userForm.locator('[name="password"]').fill(initialPassword);
    await admin.getByRole('button', { name: '保存账号' }).click();
    await admin.waitForFunction(expected => document.body.innerText.includes(expected), browserUsername);
    const createdAccount = await admin.evaluate(async username => {
      const { api } = await import('/shared/api.js');
      const rows = await api('/api/users');
      return rows.find(row => row.username === username);
    }, browserUsername);
    assert.equal(createdAccount.regionId, 'community-2');
    assert.equal(Boolean(createdAccount.mustChangePassword), true);

    admin.cityhealthExpectLogoutErrors = true;
    await admin.locator('#account-button').click();
    await admin.locator('[data-account-action="logout"]').click();
    await admin.waitForSelector('#login-form');
    await admin.locator('#login-username').fill(browserUsername);
    await admin.locator('#login-password').fill(initialPassword);
    await admin.getByRole('button', { name: '安全登录', exact: true }).click();
    await admin.waitForSelector('#password-form');
    await admin.locator('[name="currentPassword"]').fill(initialPassword);
    await admin.locator('[name="newPassword"]').fill(changedPassword);
    await admin.locator('[name="confirmPassword"]').fill(changedPassword);
    await admin.getByRole('button', { name: '确认修改' }).click();
    await admin.waitForFunction(() => document.body.innerText.includes('密码已更新'));
    await admin.waitForFunction(() => !document.querySelector('.modal-overlay:not(.is-leaving)'));
    const scopedFacilities = await admin.evaluate(async () => {
      const { api } = await import('/shared/api.js');
      return api('/api/facilities');
    });
    assert.ok(scopedFacilities.length > 0, '新社区账号修改密码后无法读取本社区设施');
    assert.deepEqual(scopedFacilities.map(row => row.id), ['fac-2'], '新社区账号辖区绑定未生效');
    assert.ok(!scopedFacilities.some(row => row.id === 'fac-1' || row.id === 'fac-3'), '新社区账号看到了其他社区设施');
    admin.cityhealthExpectLogoutErrors = false;
    await admin.locator('#account-button').click();
    admin.cityhealthExpectLogoutErrors = true;
    await admin.locator('[data-account-action="logout"]').click();
    await admin.waitForSelector('#login-form');
    await admin.locator('#login-username').fill(adminUsername);
    await admin.locator('#login-password').fill(adminPassword);
    await admin.getByRole('button', { name: '安全登录', exact: true }).click();
    await admin.waitForFunction(() => !document.querySelector('#admin-shell')?.hidden && document.querySelector('#auth-screen')?.hidden);
    admin.cityhealthExpectLogoutErrors = false;
    await selectDemoUser(admin, 'gov-1', '陈监管');

    await admin.goto(`${base}/admin/#/facilities`, { waitUntil: 'networkidle' });
    await assertRendered(admin, '设施台账', '管理端/CSV导入');
    await admin.getByRole('button', { name: 'CSV 导入' }).click();
    const importedFacilityName = `浏览器导入设施-${Date.now()}`;
    const importCsv = '\uFEFF设施名称,地址,分类,街道ID,社区ID,管理单位,建成年份,结构类型,经度,纬度,外部编号\n'
      + `${importedFacilityName},文晖路验收地址,老旧住宅小区,street-1,community-2,文晖公寓物业,2003,框架结构,120.15,30.29,BROWSER-IMPORT\n`;
    await admin.locator('[data-form="facility-import"] [name="csv"]').setInputFiles({
      name: 'browser-facilities.csv', mimeType: 'text/csv', buffer: Buffer.from(importCsv, 'utf8')
    });
    await admin.getByRole('button', { name: '开始导入' }).click();
    try {
      await admin.waitForFunction(() => document.body.innerText.includes('导入完成，共新增 1 条设施记录。'));
      const importedFacility = await admin.evaluate(async name => {
        const { api } = await import('/shared/api.js');
        return (await api('/api/facilities')).find(row => row.name === name);
      }, importedFacilityName);
      assert.ok(importedFacility, 'CSV导入记录未真实写入设施台账');
      assert.equal(importedFacility.externalCode, 'BROWSER-IMPORT');
      assert.equal(importedFacility.riskGrade, 'I');
      await admin.getByRole('button', { name: '重置筛选' }).click();
      await admin.waitForFunction(expected => document.body.innerText.includes(expected), importedFacilityName);
    } catch (error) {
      throw new Error(`CSV导入未完成：${(await admin.locator('body').innerText()).slice(-1600)}\n${errors.join('\n') || error.message}`);
    }

    await admin.goto(`${base}/admin/#/public`, { waitUntil: 'networkidle' });
    await assertRendered(admin, '线索台账', '管理端/公众线索转工单');
    const publicRow = admin.locator('#app tbody tr').filter({ hasText: 'PUB-202611-0003' });
    await publicRow.getByRole('button', { name: '转为工单' }).click();
    const publicRequirement = '浏览器验收：公众线索转工单后完成屋面渗漏排查。';
    await admin.locator('[name="buildingId"]').selectOption('bld-3-1');
    await admin.locator('[name="expertGrade"]').selectOption('III');
    await admin.locator('[name="severity"]').fill('75');
    await admin.locator('[name="unitId"]').selectOption('org-city-maintenance');
    await admin.locator('[name="owner"]').fill('李维修');
    await admin.locator('[name="dueAt"]').fill(new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 16));
    await admin.locator('[name="requirement"]').fill(publicRequirement);
    await admin.getByRole('button', { name: '确认转为工单' }).click();
    await admin.waitForFunction(expected => {
      const row = [...document.querySelectorAll('#app tbody tr')].find(item => item.innerText.includes('PUB-202611-0003'));
      return row?.innerText.includes('已转工单');
    }, publicRequirement);
    const convertedOrder = await admin.evaluate(async requirement => {
      const { api } = await import('/shared/api.js');
      const rows = await api('/api/workorders');
      return rows.find(row => row.requirement === requirement);
    }, publicRequirement);
    assert.equal(convertedOrder.sourceType, 'public', '公众线索未生成公众来源工单');
    assert.ok(convertedOrder.publicReportId, '公众来源工单未保留线索关联');

    await admin.goto(`${base}/admin/#/workorders`, { waitUntil: 'networkidle' });
    await assertRendered(admin, '工单列表', '管理端/手动转派');
    const transferRow = admin.locator('#app tbody tr').filter({ hasText: 'GD-2026-0001' });
    await transferRow.getByRole('button', { name: '转派' }).click();
    await admin.waitForFunction(() => document.querySelectorAll('#workorder-assign-form').length === 1
      && document.querySelector('#workorder-assign-form')?.closest('.modal-overlay')?.classList.contains('is-open'));
    await settleEntranceAnimations(admin);
    const assignModal = admin.locator('.modal-overlay.is-open').filter({ has: admin.locator('#workorder-assign-form') });
    await assignModal.locator('[name="unitId"]').selectOption('org-osmanthus-property');
    await assignModal.locator('[name="owner"]').fill('钱物业');
    await assignModal.locator('[name="dueAt"]').fill(new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 16));
    await assignModal.locator('[name="reason"]').fill('浏览器验收：按属地责任调整处置单位');
    const assignFormState = await assignModal.locator('#workorder-assign-form').evaluate(form => ({
      valid: form.checkValidity(),
      invalid: [...form.elements].filter(element => !element.checkValidity()).map(element => ({ name: element.name, value: element.value, message: element.validationMessage })),
      values: Object.fromEntries(new FormData(form).entries())
    }));
    assert.equal(assignFormState.valid, true, `转派表单校验失败：${JSON.stringify(assignFormState)}`);
    await admin.getByRole('button', { name: '确认转派' }).click();
    try {
      await admin.waitForFunction(() => {
        const row = [...document.querySelectorAll('#app tbody tr')].find(item => item.innerText.includes('GD-2026-0001'));
        return row?.innerText.includes('桂花苑物业服务中心');
      });
    } catch (error) {
      const currentOrder = await admin.evaluate(async () => {
        const { api } = await import('/shared/api.js');
        return (await api('/api/workorders')).find(row => row.id === 'wo-1');
      });
      throw new Error(`转派界面未刷新：${JSON.stringify(currentOrder)}\n${(await admin.locator('body').innerText()).slice(-1600)}\n${errors.join('\n') || error.message}`);
    }
    const transferredOrder = await admin.evaluate(async () => {
      const { api } = await import('/shared/api.js');
      return (await api('/api/workorders')).find(row => row.id === 'wo-1');
    });
    assert.equal(transferredOrder.unit, '桂花苑物业服务中心');
    assert.equal(transferredOrder.status, '待接单', '转派给已有负责账号的单位后未自动进入待接单');

    db.prepare(`INSERT INTO notifications (id, user_id, type, title, body, entity_type, entity_id, created_at)
      VALUES (?, 'gov-1', 'browser_check', '浏览器验收消息', '验证消息中心全部已读闭环。', NULL, NULL, ?)`)
      .run(`browser-notification-${Date.now()}`, new Date().toISOString());
    await admin.locator('#notifications-button').click();
    await admin.waitForSelector('.sla-summary');
    assert.ok((await admin.locator('.notification-list').innerText()).includes('浏览器验收消息'), '消息中心未加载新消息');
    await admin.getByRole('button', { name: '全部已读', exact: true }).click();
    await admin.waitForFunction(() => document.body.innerText.includes('全部消息已标记为已读'));
    const unread = await admin.evaluate(async () => {
      const { api } = await import('/shared/api.js');
      return (await api('/api/notifications')).unread;
    });
    assert.equal(unread, 0, '全部已读后仍有未读消息');
    await admin.locator('.modal-footer').getByRole('button', { name: '关闭' }).click();
    await admin.screenshot({ path: join(artifactDir, 'admin-production-workflows.png'), fullPage: true });

    await admin.goto(`${base}/admin/#/facility/fac-1`, { waitUntil: 'networkidle' });
    await assertRendered(admin, '桂花苑小区', '管理端/附件证据链');
    await admin.getByRole('button', { name: '管理证据附件' }).click();
    const evidencePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64');
    await admin.locator('#attachment-upload-form [name="file"]').setInputFiles({ name: 'browser-evidence.png', mimeType: 'image/png', buffer: evidencePng });
    await admin.getByRole('button', { name: '上传证据' }).click();
    await admin.waitForFunction(() => document.querySelector('[data-attachment-list]')?.innerText.includes('browser-evidence.png'));
    const evidenceRow = admin.locator('[data-attachment-list] tbody tr').filter({ hasText: 'browser-evidence.png' });
    const evidenceDownloadPromise = admin.waitForEvent('download');
    await evidenceRow.getByRole('link', { name: '下载' }).click();
    const evidenceDownload = await evidenceDownloadPromise;
    const evidencePath = resolve(artifactDir, evidenceDownload.suggestedFilename());
    await evidenceDownload.saveAs(evidencePath);
    assert.deepEqual(await readFile(evidencePath), evidencePng, '附件下载内容与上传文件不一致');
    await evidenceRow.getByRole('button', { name: '封存' }).click();
    await admin.waitForFunction(() => {
      const row = [...document.querySelectorAll('[data-attachment-list] tbody tr')].find(item => item.innerText.includes('browser-evidence.png'));
      return row?.innerText.includes('已封存') && !row.innerText.includes('未封存') && !row.querySelector('[data-action="attachment-seal"]');
    });
    const sealedEvidence = await admin.evaluate(async () => {
      const { api } = await import('/shared/api.js');
      return (await api('/api/attachments?entityType=facility&entityId=fac-1')).items.find(row => row.fileName === 'browser-evidence.png');
    });
    assert.equal(sealedEvidence.immutable, true, '附件封存状态未落库');
    await admin.locator('.modal-footer').getByRole('button', { name: '关闭' }).click();

    await admin.getByRole('button', { name: '设施报告' }).click();
    await admin.waitForSelector('.report-document');
    await admin.getByRole('button', { name: '保存报告快照' }).click();
    await admin.waitForFunction(() => document.querySelector('.report-summary')?.innerText.includes('RPT-'));
    const facilitySnapshotNo = (await admin.locator('.report-summary').innerText()).match(/RPT-\d{8}-[A-F0-9]{8}/)?.[0];
    assert.ok(facilitySnapshotNo, '设施报告快照编号未显示');
    assert.equal(await admin.getByRole('button', { name: '保存报告快照' }).count(), 0, '已保存快照仍可重复保存');
    await settleEntranceAnimations(admin);
    await admin.screenshot({ path: join(artifactDir, 'admin-facility-report-snapshot.png'), fullPage: true });
    await admin.locator('.modal-footer').getByRole('button', { name: '关闭' }).click();
    await admin.waitForFunction(() => !document.querySelector('.modal-overlay'));

    await admin.goto(`${base}/admin/#/reports`, { waitUntil: 'networkidle' });
    await assertRendered(admin, '已保存报告快照', '管理端/报告历史');
    assert.ok((await admin.locator('#app').innerText()).includes(facilitySnapshotNo), '报告历史未显示设施快照');
    await admin.getByRole('button', { name: '生成周期报告' }).click();
    await admin.getByRole('button', { name: '生成报告', exact: true }).click();
    await admin.waitForSelector('.report-periodic');
    await admin.getByRole('button', { name: '保存报告快照' }).click();
    await admin.waitForFunction(() => document.querySelector('.report-summary')?.innerText.includes('RPT-'));
    const periodicSnapshotNo = (await admin.locator('.report-summary').innerText()).match(/RPT-\d{8}-[A-F0-9]{8}/)?.[0];
    assert.ok(periodicSnapshotNo, '周期报告快照编号未显示');
    await admin.emulateMedia({ media: 'print' });
    const printState = await admin.evaluate(() => ({
      reportVisible: getComputedStyle(document.querySelector('.report-document')).display !== 'none',
      footerHidden: getComputedStyle(document.querySelector('.modal-footer')).display === 'none'
    }));
    assert.deepEqual(printState, { reportVisible: true, footerHidden: true }, '报告打印样式未隐藏操作区');
    await admin.emulateMedia({ media: 'screen' });
    await settleEntranceAnimations(admin);
    await admin.screenshot({ path: join(artifactDir, 'admin-periodic-report-snapshot.png'), fullPage: true });
    await admin.locator('.modal-footer').getByRole('button', { name: '关闭' }).click();
    const periodicHistoryRow = admin.locator('#app tbody tr').filter({ hasText: periodicSnapshotNo });
    await periodicHistoryRow.getByRole('button', { name: '查看' }).click();
    await admin.waitForSelector('.report-periodic');
    assert.ok((await admin.locator('.report-summary').innerText()).includes(periodicSnapshotNo), '历史快照打开后编号不一致');
    await admin.locator('.modal-footer').getByRole('button', { name: '关闭' }).click();
  }

  const citizen = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  watch(citizen, 'citizen');
  await citizen.goto(`${base}/citizen/`, { waitUntil: 'networkidle' });
  await assertRendered(citizen, '提交隐患线索', '公众端/提交');
  if (!(await citizen.locator('body').innerText()).includes('隐私说明')) throw new Error('公众端隐私说明未渲染');
  await assertCurrentCitizenTab(citizen, 'report');
  await citizen.locator('.bottom-nav [data-tab="query"]').click();
  await assertCurrentCitizenTab(citizen, 'query');
  await citizen.locator('.bottom-nav [data-tab="about"]').click();
  await assertCurrentCitizenTab(citizen, 'about');
  await citizen.locator('.bottom-nav [data-tab="report"]').click();
  await assertCurrentCitizenTab(citizen, 'report');
  const citizenOverflow = await citizen.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
  if (citizenOverflow) throw new Error('公众端存在横向溢出');
  await citizen.locator('[name="communityId"]').selectOption('community-1');
  if ((await citizen.locator('[name="buildingId"] option').count()) !== 5) throw new Error('公众端建筑未按社区过滤');
  await citizen.locator('[name="buildingId"]').selectOption('bld-1-1');
  await settleEntranceAnimations(citizen);
  await citizen.screenshot({ path: join(artifactDir, 'citizen-report.png'), fullPage: true });

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64');
  await citizen.locator('#camera-input').setInputFiles({ name: 'facade.png', mimeType: 'image/png', buffer: png });
  await citizen.locator('[name="type"]').selectOption('crack');
  await citizen.locator('#report-form [name="description"]').fill('住宅楼外墙发现一条明显裂缝，希望安排工作人员现场核查。');
  await citizen.locator('[name="location"]').fill('桂花苑社区1幢南侧');
  await citizen.locator('[name="consent"]').check();
  await citizen.getByRole('button', { name: '提交隐患线索' }).click();
  await citizen.waitForSelector('#success-panel', { timeout: 10_000 });
  await citizen.waitForFunction(() => {
    const code = document.querySelector('#success-panel .success-code strong');
    return code !== null && document.activeElement === code;
  });
  const successText = await citizen.locator('#success-panel').innerText();
  if (!successText.includes('墙体裂缝') || /\bcrack\b/.test(successText)) throw new Error('公众端提交回执未正确显示中文线索分类');
  const code = (await citizen.locator('.success-code strong').innerText()).trim();
  if (!/^PUB-\d{8}-\d{4}-[A-F0-9]{10}$/.test(code)) throw new Error('公众报告编号格式不正确');
  await settleEntranceAnimations(citizen);
  await citizen.screenshot({ path: join(artifactDir, 'citizen-success.png'), fullPage: true });
  await citizen.locator('#success-panel').getByRole('button', { name: '查询进度' }).click();
  await citizen.waitForFunction(() => document.querySelector('#query-result')?.innerText.includes('处理进度'));
  if (!(await citizen.locator('#query-result').innerText()).includes(code)) throw new Error('公众端未查询到刚提交的线索');
  const privateFields = await citizen.locator('#query-result').innerText();
  if (privateFields.includes('桂花苑') || privateFields.includes('13800000000')) throw new Error('公众查询泄露位置或联系方式');
  await settleEntranceAnimations(citizen);
  await citizen.screenshot({ path: join(artifactDir, 'citizen-query.png'), fullPage: true });

  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true,
    storageState: await adminContext.storageState()
  });
  const flightMobile = await mobileContext.newPage();
  watch(flightMobile, 'flight-mobile');
  await flightMobile.goto(`${base}/admin/#/flight`, { waitUntil: 'networkidle' });
  await assertRendered(flightMobile, '无人机飞行预演', '管理端移动端/无人机飞行预演');
  await flightMobile.waitForFunction(() => {
    const canvas = document.querySelector('#drone-canvas');
    return canvas && canvas.width > 300 && canvas.height > 400;
  });
  const flightMobileOverflow = await flightMobile.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
  if (flightMobileOverflow) throw new Error('无人机飞行预演移动端存在横向溢出');
  await settleEntranceAnimations(flightMobile);
  await flightMobile.screenshot({ path: join(artifactDir, 'admin-flight-mobile.png'), fullPage: true });
  await flightMobile.locator('#drone-canvas').scrollIntoViewIfNeeded();
  let mobileDefectOpened = false;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    await flightMobile.locator('#drone-canvas').scrollIntoViewIfNeeded();
    const mobileDefectCandidates = await findDefectMarkerCandidates(flightMobile, true);
    if (!mobileDefectCandidates.length) {
      await flightMobile.getByRole('button', { name: '等距', exact: true }).tap();
      await flightMobile.waitForTimeout(350);
      continue;
    }
    const point = mobileDefectCandidates[attempt % mobileDefectCandidates.length];
    await flightMobile.touchscreen.tap(point.x, point.y);
    await flightMobile.waitForTimeout(140);
    if (await flightMobile.locator('.flight-defect-overlay').isVisible()) {
      mobileDefectOpened = true;
      break;
    }
    if (await flightMobile.locator('.flight-selection').isVisible()) {
      await flightMobile.getByRole('button', { name: '关闭对象详情' }).tap();
    }
    await flightMobile.getByRole('button', { name: '等距', exact: true }).tap();
    await flightMobile.waitForTimeout(350);
  }
  if (!mobileDefectOpened) throw new Error('移动端点击缺陷标记后未打开真实参考照片');
  const mobileOverlayBox = await flightMobile.locator('.flight-defect-overlay').boundingBox();
  if (!mobileOverlayBox || Math.abs(mobileOverlayBox.x) > 1 || Math.abs(mobileOverlayBox.y) > 1 || Math.abs(mobileOverlayBox.width - 390) > 1 || Math.abs(mobileOverlayBox.height - 844) > 1) {
    throw new Error(`移动端缺陷详情未覆盖整个视口：${JSON.stringify(mobileOverlayBox)}`);
  }
  await flightMobile.waitForFunction(() => {
    const image = document.querySelector('[data-drone-defect-detail="image"]');
    return image?.complete && image.naturalWidth > 0 && image.src.includes('/assets/defect-references/') && !image.src.startsWith('data:');
  });
  const mobileReferenceText = await flightMobile.locator('.flight-defect-dialog').innerText();
  if (!mobileReferenceText.includes('非本设施实拍') || !mobileReferenceText.includes('CC BY 4.0')) throw new Error('移动端参考照片缺少真实性或授权说明');
  const mobileViewport = flightMobile.locator('.flight-defect-dialog [data-photo-zoom-viewport]');
  const mobileViewportBox = await mobileViewport.boundingBox();
  if (!mobileViewportBox) throw new Error('移动端照片缩放视口不可见');
  const touchSession = await flightMobile.context().newCDPSession(flightMobile);
  const centerX = mobileViewportBox.x + mobileViewportBox.width / 2;
  const centerY = mobileViewportBox.y + mobileViewportBox.height / 2;
  await touchSession.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: centerX - 28, y: centerY, id: 1 }, { x: centerX + 28, y: centerY, id: 2 }]
  });
  for (let step = 1; step <= 4; step += 1) {
    const distance = 28 + step * 12;
    await touchSession.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: centerX - distance, y: centerY, id: 1 }, { x: centerX + distance, y: centerY, id: 2 }]
    });
  }
  await touchSession.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await flightMobile.waitForFunction(() => Number(document.querySelector('.flight-defect-dialog [data-photo-zoom-viewport]')?.dataset.zoomScale) > 1.2);
  await flightMobile.screenshot({ path: join(artifactDir, 'admin-flight-defect-mobile-zoom.png'), fullPage: true });
  await flightMobile.getByRole('button', { name: '复位照片' }).tap();
  await flightMobile.waitForFunction(() => document.querySelector('.flight-defect-dialog [data-photo-zoom-readout]')?.textContent === '100%');
  if (await flightMobile.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2)) throw new Error('移动端缺陷细节弹窗存在横向溢出');
  await flightMobile.screenshot({ path: join(artifactDir, 'admin-flight-defect-mobile.png'), fullPage: true });
  await flightMobile.getByRole('button', { name: '关闭缺陷参考照片' }).tap();
  await flightMobile.waitForFunction(() => document.querySelector('.flight-defect-overlay')?.hidden);
  await flightMobile.close();

  await admin.goto(`${base}/admin/#/dashboard`, { waitUntil: 'networkidle' });
  await emulateReducedPreferences(admin);
  await assertRendered(admin, '健康总览', '管理端/无障碍偏好');
  const adminPreferences = await admin.evaluate(() => {
    const surfaces = ['.sidebar', '.topbar'].map(selector => {
      const style = getComputedStyle(document.querySelector(selector));
      return { background: style.backgroundColor, backdrop: style.backdropFilter };
    });
    const entrance = getComputedStyle(document.querySelector('.app-main > *'));
    return {
      surfaces,
      animationDuration: entrance.animationDuration,
      transitionDuration: entrance.transitionDuration,
      reducedTransparency: matchMedia('(prefers-reduced-transparency: reduce)').matches,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches
    };
  });
  if (adminPreferences.surfaces.some(surface => surface.background !== 'rgb(255, 255, 255)' || surface.backdrop !== 'none')) {
    throw new Error(`管理端未按减少透明度偏好切换为不透明导航：${JSON.stringify(adminPreferences)}`);
  }
  if (parseFloat(adminPreferences.animationDuration) > 0.001 || parseFloat(adminPreferences.transitionDuration) > 0.001) {
    throw new Error('管理端未按减少动态效果偏好停用入场动画');
  }

  await citizen.goto(`${base}/citizen/`, { waitUntil: 'networkidle' });
  await emulateReducedPreferences(citizen);
  await assertRendered(citizen, '提交隐患线索', '公众端/无障碍偏好');
  await assertCurrentCitizenTab(citizen, 'report');
  const citizenPreferences = await citizen.evaluate(() => {
    const surfaces = ['.citizen-header', '.bottom-nav'].map(selector => {
      const style = getComputedStyle(document.querySelector(selector));
      return { background: style.backgroundColor, backdrop: style.backdropFilter };
    });
    const button = getComputedStyle(document.querySelector('.bottom-nav button'));
    return { surfaces, transitionDuration: button.transitionDuration };
  });
  if (citizenPreferences.surfaces.some(surface => surface.background !== 'rgb(255, 255, 255)' || surface.backdrop !== 'none')) {
    throw new Error('公众端未按减少透明度偏好切换为不透明导航');
  }
  if (citizenPreferences.transitionDuration.split(',').some(value => parseFloat(value) > 0.001)) {
    throw new Error('公众端未按减少动态效果偏好停用导航过渡');
  }

  await admin.emulateMedia({ forcedColors: 'active' });
  await admin.reload({ waitUntil: 'networkidle' });
  await assertRendered(admin, '健康总览', '管理端/强制颜色');
  const forcedColorBorder = await admin.locator('.metric-card').first().evaluate(element => {
    const style = getComputedStyle(element);
    return { width: style.borderTopWidth, style: style.borderTopStyle };
  });
  if (forcedColorBorder.width !== '1px' || forcedColorBorder.style !== 'solid') throw new Error('管理端强制颜色模式缺少可见边框');

  await citizen.emulateMedia({ forcedColors: 'active' });
  await citizen.reload({ waitUntil: 'networkidle' });
  await assertRendered(citizen, '提交隐患线索', '公众端/强制颜色');
  const citizenForcedColorBorder = await citizen.locator('.form-section').first().evaluate(element => {
    const style = getComputedStyle(element);
    return { width: style.borderTopWidth, style: style.borderTopStyle };
  });
  if (citizenForcedColorBorder.width !== '1px' || citizenForcedColorBorder.style !== 'solid') throw new Error('公众端强制颜色模式缺少可见边框');

  if (errors.length) throw new Error(errors.join('\n'));
  console.log('浏览器验收通过：管理端11页、演示账号一键填入、参数化模型与净空校核、缺陷尺寸标定、时间线回放着色、无人机三维预演与PNG水印导出、真实登录/首次改密/社区辖区隔离、CSV导入导出、公众线索转工单、自动与手动派发、SLA提醒与消息中心、附件上传/下载/封存、设施报告与周期报告快照、新建巡检→状态流转→AI初判→专家复核→政府响应→工单流转→复检照片→销号→审计与时间线、公众端上报→进度查询。');
  console.log('验收结果：无控制台错误、无页面异常、无横向溢出、公众查询无位置或联系方式泄露。');
  console.log('无障碍验收：减少动态效果、减少透明度与强制颜色模式均通过。');
  console.log(`截图目录：${artifactDir}`);
} finally {
  try {
    if (browser) await browser.close();
  } finally {
    try {
      if (server) await closeServer(server);
      else if (db) db.close();
    } finally {
      if (uploadDir) rmSync(uploadDir, { recursive: true, force: true });
    }
  }
}
