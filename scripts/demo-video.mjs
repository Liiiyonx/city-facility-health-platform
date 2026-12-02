import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { openDatabase } from '../src/db.js';
import { closeServer, createPlatformServer, listen } from '../src/server.js';

const require = createRequire(import.meta.url);
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outputDir = join(root, 'artifacts', 'demo-video');
const rawDir = join(outputDir, 'raw');
const qaDir = join(outputDir, 'qa');
const manifestPath = join(outputDir, 'demo-manifest.json');
const contentVideo = join(outputDir, '城建设施健康平台-完整功能演示-导航母版.mp4');
if (process.env.REUSE_RAW !== '1') rmSync(rawDir, { recursive: true, force: true });
mkdirSync(rawDir, { recursive: true });
mkdirSync(qaDir, { recursive: true });
process.env.DEMO_MODE = 'true';
process.env.COOKIE_SECURE = 'false';

const chapters = [
  '项目概览',
  '健康总览',
  '设施台账',
  '巡检识别',
  '复核处置',
  '报告治理',
  '飞行预演',
  '公众服务'
];

function loadFrom(candidate) {
  return require(candidate);
}

function loadPlaywright() {
  if (process.env.PLAYWRIGHT_CORE_PATH) return loadFrom(resolve(process.env.PLAYWRIGHT_CORE_PATH));
  try { return loadFrom('playwright-core'); } catch {}
  const roots = process.platform === 'win32'
    ? [join(homedir(), 'AppData', 'Roaming', 'npm', 'node_modules'), join(homedir(), 'AppData', 'Local', 'npm', 'node_modules'), 'C:/Program Files/nodejs/node_modules']
    : [join(homedir(), '.npm-global', 'lib', 'node_modules'), '/usr/local/lib/node_modules', '/usr/lib/node_modules'];
  for (const base of roots) {
    for (const candidate of [join(base, '@playwright', 'mcp', 'node_modules', 'playwright-core'), join(base, 'playwright-core'), join(base, 'playwright', 'node_modules', 'playwright-core')]) {
      if (existsSync(candidate)) return loadFrom(candidate);
    }
  }
  throw new Error('未找到 playwright-core，请设置 PLAYWRIGHT_CORE_PATH。');
}

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = process.platform === 'win32'
    ? ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe')].filter(Boolean)
    : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  const found = candidates.find(candidate => existsSync(candidate));
  if (!found) throw new Error('未找到 Chrome，请设置 CHROME_PATH。');
  return found;
}

function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...options });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolvePromise() : reject(new Error(`${command} 退出码 ${code}`)));
  });
}

function probeDuration(path) {
  const result = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', path], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const duration = Number(result.stdout.trim());
  assert.ok(Number.isFinite(duration) && duration > 0, `无法读取视频时长：${path}`);
  return duration;
}

const { chromium } = loadPlaywright();
const uploadDir = mkdtempSync(join(tmpdir(), 'cityhealth-video-full-'));
const db = openDatabase({ filename: ':memory:' });
let server;
let browser;
const errors = [];

function watch(page, label) {
  let authenticated = false;
  page.on('pageerror', error => errors.push(`${label}: ${error.message}`));
  page.on('console', message => {
    if (message.type() !== 'error' || message.text().includes('favicon')) return;
    const location = new URL(message.location().url || 'http://localhost/');
    if (!authenticated && location.pathname === '/api/session' && message.text().includes('status of 403')) return;
    errors.push(`${label}: ${message.text()}`);
  });
  page.on('response', response => {
    const request = response.request();
    const path = new URL(response.url()).pathname;
    if (request.method() === 'GET' && path === '/api/session' && response.status() === 403 && !authenticated) return;
    if (response.ok() && ((request.method() === 'GET' && path === '/api/session') || (request.method() === 'POST' && path === '/api/auth/login'))) authenticated = true;
    if (response.status() >= 400) errors.push(`${label}: HTTP ${response.status()} ${response.url()}`);
  });
}

async function ready(page, marker) {
  await page.waitForFunction(text => {
    const auth = document.querySelector('#auth-screen');
    const scope = auth && !auth.hidden ? auth : document.querySelector('#app') || document.body;
    return scope.innerText.includes(text) && !document.querySelector('.loading-state') && !document.querySelector('.state.error-state');
  }, marker, { timeout: 20_000 });
  await page.waitForTimeout(220);
}

async function installCursor(page) {
  await page.addStyleTag({ content: `
    .presentation-cursor{position:fixed;left:0;top:0;width:24px;height:24px;margin:-12px 0 0 -12px;z-index:2147483647;border:2px solid #f7c873;border-radius:50%;background:rgba(247,200,115,.1);box-shadow:0 0 0 6px rgba(247,200,115,.12);opacity:0;transition:opacity .15s,transform .06s linear,background .1s;pointer-events:none}
    .presentation-cursor.is-visible{opacity:1}.presentation-cursor.is-down{background:rgba(247,200,115,.4);box-shadow:0 0 0 9px rgba(247,200,115,.14)}
  ` });
  await page.evaluate(() => {
    const cursor = document.createElement('div');
    cursor.className = 'presentation-cursor';
    document.body.append(cursor);
    document.addEventListener('mousemove', event => {
      cursor.style.transform = `translate(${event.clientX}px,${event.clientY}px)`;
      cursor.classList.add('is-visible');
    });
    document.addEventListener('mousedown', () => cursor.classList.add('is-down'));
    document.addEventListener('mouseup', () => cursor.classList.remove('is-down'));
    document.addEventListener('mouseleave', () => cursor.classList.remove('is-visible'));
  });
}

async function goRoute(page, route, marker) {
  await page.evaluate(next => { location.hash = `#/${next}`; }, route);
  await ready(page, marker);
}

async function moveTo(page, locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('演示目标不可见');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
  await page.waitForTimeout(140);
}

async function click(page, locator) {
  await moveTo(page, locator);
  await locator.click();
  await page.waitForTimeout(240);
}

async function selectDemoUser(page, userId, displayName) {
  await click(page, page.locator('#account-button'));
  await page.waitForSelector('.modal-overlay:not(.is-leaving)');
  await click(page, page.locator('[data-account-action="switch"]'));
  await page.waitForSelector('.modal-overlay:not(.is-leaving)');
  await click(page, page.locator(`[data-demo-user="${userId}"]`));
  await page.waitForFunction(expected => document.querySelector('#user-name')?.textContent === expected && !document.querySelector('.modal-overlay:not(.is-leaving)'), displayName);
}

async function ensureDemoSession(page, base, userId = 'gov-1', displayName = '陈监管') {
  await page.goto(`${base}/admin/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => !document.querySelector('#auth-screen')?.hidden || !document.querySelector('#admin-shell')?.hidden);
  if (await page.locator('#auth-screen').isVisible()) {
    await page.waitForSelector('[data-demo-fill="gov-1"]');
    await click(page, page.locator('[data-demo-fill="gov-1"]'));
    await click(page, page.getByRole('button', { name: '安全登录', exact: true }));
    await page.waitForFunction(() => document.querySelector('#user-name')?.textContent === '陈监管');
  }
  if (userId !== 'gov-1') await selectDemoUser(page, userId, displayName);
  await goRoute(page, 'dashboard', '健康总览');
}

async function beat(page, timing, id, narration, action) {
  const start = (performance.now() - timing.origin) / 1000;
  await action();
  const elapsed = (performance.now() - timing.origin) / 1000 - start;
  const target = Math.max(3.8, narration.length / 4.05 + 1.15);
  if (elapsed < target) await page.waitForTimeout((target - elapsed) * 1000);
  const end = (performance.now() - timing.origin) / 1000;
  timing.beats.push({ id, start, end, narration });
}

async function startScreenRecorder(page, capture, outputPath) {
  const session = await page.context().newCDPSession(page);
  await session.send('Page.enable');
  const encoder = spawn('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'image2pipe', '-framerate', '30', '-vcodec', 'mjpeg', '-i', 'pipe:0',
    '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '15', '-pix_fmt', 'yuv420p', '-r', '30', outputPath
  ], { stdio: ['pipe', 'ignore', 'pipe'] });
  let encoderError = '';
  let latestFrame = null;
  let writeQueue = Promise.resolve();
  encoder.stderr.on('data', chunk => { encoderError += chunk.toString(); });
  encoder.stdin.on('error', error => { encoderError += error.message; });
  const exited = new Promise(resolvePromise => encoder.once('exit', resolvePromise));
  session.on('Page.screencastFrame', event => {
    latestFrame = Buffer.from(event.data, 'base64');
    void session.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
  });
  await session.send('Page.startScreencast', {
    format: 'jpeg', quality: 96, maxWidth: capture.width, maxHeight: capture.height, everyNthFrame: 1
  });
  const timer = setInterval(() => {
    if (!latestFrame || encoder.stdin.destroyed) return;
    const frame = latestFrame;
    writeQueue = writeQueue.then(() => new Promise(resolvePromise => {
      if (encoder.stdin.write(frame)) resolvePromise();
      else encoder.stdin.once('drain', resolvePromise);
    }));
  }, 1000 / 30);
  return async () => {
    clearInterval(timer);
    await session.send('Page.stopScreencast').catch(() => {});
    await writeQueue;
    encoder.stdin.end();
    const code = await exited;
    await session.detach().catch(() => {});
    if (code !== 0) throw new Error(`屏幕录制编码失败：${encoderError || `退出码 ${code}`}`);
    if (!existsSync(outputPath)) throw new Error('屏幕录制未生成文件');
  };
}

async function recordSegment(name, viewport, runner, options = {}) {
  const outputPath = join(rawDir, `${name}.mp4`);
  const force = (process.env.FORCE_SEGMENTS || '').split(',').includes(name);
  const reuse = !force && process.env.REUSE_RAW === '1' && existsSync(outputPath) && existsSync(join(rawDir, `${name}.json`));
  if (reuse) {
    console.log(`复用已录制片段 ${name}: ${outputPath}`);
    const segment = JSON.parse(readFileSync(join(rawDir, `${name}.json`), 'utf8'));
    segment.chapter = options.chapter;
    return segment;
  }
  const deviceScaleFactor = options.deviceScaleFactor || 1;
  const capture = { width: viewport.width * deviceScaleFactor, height: viewport.height * deviceScaleFactor };
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor,
    isMobile: Boolean(options.mobile),
    hasTouch: Boolean(options.mobile),
    colorScheme: 'light',
    reducedMotion: 'reduce'
  });
  const page = await context.newPage();
  watch(page, name);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let stopRecording;
  const timing = { origin: performance.now(), beats: [] };
  try {
    stopRecording = await startScreenRecorder(page, capture, outputPath);
    await runner(page, timing);
  } finally {
    await stopRecording?.();
  }
  await context.close();
  assert.ok(existsSync(outputPath), `${name} 未生成录像`);
  const wallDuration = (performance.now() - timing.origin) / 1000;
  const duration = probeDuration(outputPath);
  const timeScale = duration / wallDuration;
  const segment = {
    id: name,
    kind: 'video',
    path: outputPath,
    duration,
    capture,
    timeScale,
    chapter: options.chapter,
    beats: timing.beats.map(item => ({ ...item, start: item.start * timeScale, end: item.end * timeScale }))
  };
  writeFileSync(join(rawDir, `${name}.json`), JSON.stringify(segment, null, 2), 'utf8');
  console.log(`已录制 ${name}: ${duration.toFixed(2)}s, ${segment.beats.length} 个旁白节点`);
  return segment;
}

async function findDefectMarkers(page) {
  return page.locator('#drone-canvas').evaluate(canvas => {
    const context = canvas.getContext('2d');
    const { width, height } = canvas;
    const pixels = context.getImageData(0, 0, width, height).data;
    const rect = canvas.getBoundingClientRect();
    const colors = [[85, 230, 196], [115, 189, 232], [242, 182, 95], [255, 107, 107]];
    const points = [];
    const white = (x, y) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return false;
      const offset = (y * width + x) * 4;
      return pixels[offset] > 225 && pixels[offset + 1] > 235 && pixels[offset + 2] > 225;
    };
    for (let y = 3; y < height - 3; y += 2) {
      for (let x = 3; x < width - 3; x += 2) {
        const offset = (y * width + x) * 4;
        if (!colors.some(color => color.every((value, index) => Math.abs(pixels[offset + index] - value) <= 2))) continue;
        let nearby = false;
        for (let dy = -4; dy <= 4 && !nearby; dy += 1) {
          for (let dx = -4; dx <= 4; dx += 1) {
            if (white(x + dx, y + dy)) { nearby = true; break; }
          }
        }
        if (!nearby || points.some(point => Math.hypot(point.x - x, point.y - y) < 26)) continue;
        points.push({ x, y });
      }
    }
    return points.map(point => ({ x: rect.left + point.x * rect.width / width, y: rect.top + point.y * rect.height / height }));
  });
}

async function createNavAssets() {
  for (let index = 0; index < chapters.length; index += 1) {
    const page = await browser.newPage({ viewport: { width: 1920, height: 56 }, deviceScaleFactor: 1 });
    await page.setContent(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
      *{box-sizing:border-box}html,body{margin:0;width:1920px;height:56px;overflow:hidden;font-family:"Microsoft YaHei",sans-serif;background:#08191f;color:#9fb6b9}
      body{display:flex;align-items:center;padding:0 28px;border-bottom:1px solid #24424a}
      .brand{display:flex;align-items:center;gap:11px;width:310px;flex:0 0 310px;color:#eaf8f5;font-size:17px;font-weight:700;letter-spacing:.02em}
      .mark{display:grid;place-items:center;width:30px;height:30px;border-radius:9px;background:linear-gradient(145deg,#59b8ff,#007aff 48%,#0a9f92);font-size:12px;color:#fff}
      nav{display:flex;align-items:center;gap:8px;flex:1}
      nav span{padding:8px 15px;border-radius:999px;font-size:15px;font-weight:600;white-space:nowrap}
      nav span.active{color:#b8f3e4;background:#123b3a;box-shadow:inset 0 0 0 1px #285855}
      .quality{width:180px;text-align:right;color:#75e2c5;font-size:13px;font-weight:700;letter-spacing:.08em}
    </style></head><body><div class="brand"><span class="mark">CH</span><span>城建设施健康平台</span></div><nav>${chapters.map((label, itemIndex) => `<span class="${itemIndex === index ? 'active' : ''}">${String(itemIndex + 1).padStart(2, '0')} ${label}</span>`).join('')}</nav><div class="quality">1080P · 完整演示</div></body></html>`, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(outputDir, `nav-${index}.png`), type: 'png' });
    await page.close();
  }
}

async function createCards() {
  const buildingSvg = readFileSync(join(root, 'public', 'assets', 'civic-building.svg'), 'utf8');
  const page = await browser.newPage({ viewport: { width: 1920, height: 1024 }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}html,body{margin:0;width:1920px;height:1024px;overflow:hidden;font-family:"Microsoft YaHei",sans-serif;color:#f4fbf9;background:#08191f}
    body:before{content:"";position:absolute;inset:0;background:radial-gradient(circle at 78% 32%,rgba(63,197,164,.22),transparent 34%),linear-gradient(120deg,#07171d,#0b2730 58%,#07171d)}
    body:after{content:"";position:absolute;inset:0;background-image:linear-gradient(rgba(255,255,255,.025) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.025) 1px,transparent 1px);background-size:56px 56px;mask-image:linear-gradient(90deg,transparent,#000 60%,transparent)}
    main{position:relative;z-index:2;padding:104px 118px;height:100%;display:grid;grid-template-columns:1.15fr .85fr;gap:70px;align-items:center}
    .eyebrow{color:#75e2c5;font-size:18px;font-weight:700;letter-spacing:.2em;margin-bottom:30px}h1{margin:0;font-size:72px;line-height:1.22;letter-spacing:.01em;font-weight:750}h1 em{font-style:normal;color:#9be8d4}.lead{margin:30px 0 0;color:#c8d9dc;font-size:26px;line-height:1.65}.chips{display:flex;flex-wrap:wrap;gap:12px;margin-top:38px}.chips span{padding:11px 17px;border:1px solid rgba(255,255,255,.16);border-radius:999px;background:rgba(255,255,255,.05);color:#dcebea;font-size:16px}.footer{position:absolute;left:118px;right:118px;bottom:58px;padding-top:22px;border-top:1px solid rgba(255,255,255,.13);color:#9fb6b9;font-size:16px;letter-spacing:.06em}.art{align-self:center;padding:26px;border:1px solid rgba(255,255,255,.14);border-radius:30px;background:rgba(255,255,255,.06);box-shadow:0 30px 90px rgba(0,0,0,.24)}.art svg{width:100%;height:auto;border-radius:22px}.art-caption{margin-top:18px;color:#a9c2c3;font-size:15px;line-height:1.6}
  </style></head><body><main><section><span class="eyebrow">CITY FACILITY HEALTH · PRODUCT DEMO</span><h1>AI 驱动的城建设施<br><em>轻量化体检与健康评估平台</em></h1><p class="lead">从设施台账、轻量巡检到专家复核与整改闭环<br>让城市设施风险看得见、查得到、跟得闭环</p><div class="chips"><span>本地 / 私有部署</span><span>零第三方运行时依赖</span><span>管理端 + 公众端</span><span>AI / 专家 / 政府分离</span></div></section><section class="art">${buildingSvg}<div class="art-caption">设施档案、构件参数、巡检影像与处置记录在同一业务链路中关联。</div></section></main><div class="footer">真实运行画面 · 本地演示数据 · 非正式安全鉴定</div></body></html>`, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(outputDir, 'intro-full.png'), type: 'png' });
    await page.setContent(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
      *{box-sizing:border-box}html,body{margin:0;width:1920px;height:1024px;overflow:hidden;font-family:"Microsoft YaHei",sans-serif;color:#f4fbf9;background:#08191f}
      body:before{content:"";position:absolute;inset:0;background:radial-gradient(circle at 50% 20%,rgba(63,197,164,.2),transparent 38%),linear-gradient(145deg,#07171d,#0b2730 60%,#07171d)}
      main{position:relative;z-index:2;padding:120px 130px;height:100%;display:flex;flex-direction:column;justify-content:center}.eyebrow{color:#75e2c5;font-size:18px;font-weight:700;letter-spacing:.2em;margin-bottom:30px}h1{margin:0;font-size:66px;line-height:1.25}h1 em{font-style:normal;color:#9be8d4}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;margin-top:48px}.grid article{padding:26px 28px;border:1px solid rgba(255,255,255,.14);border-radius:18px;background:rgba(255,255,255,.055)}.grid b{display:block;color:#75e2c5;font-size:16px;letter-spacing:.16em;margin-bottom:24px}.grid strong{font-size:28px}.grid p{margin:13px 0 0;color:#bdd0d2;font-size:18px;line-height:1.6}.disclaimer{max-width:1500px;margin-top:34px;padding:19px 24px;border-left:3px solid #e7bd6c;background:rgba(231,189,108,.08);color:#d5dedb;font-size:18px;line-height:1.65}.footer{position:absolute;left:130px;right:130px;bottom:58px;padding-top:22px;border-top:1px solid rgba(255,255,255,.13);color:#9fb6b9;font-size:16px;letter-spacing:.06em}
    </style></head><body><main><span class="eyebrow">CITY FACILITY HEALTH · LOCAL DEMO</span><h1>让设施风险<br><em>看得见、查得到、跟得闭环</em></h1><div class="grid"><article><b>01</b><strong>轻量体检</strong><p>台账、构件、航线与缺陷尺寸联动</p></article><article><b>02</b><strong>协同治理</strong><p>AI 建议、专家结论与政府处置分离</p></article><article><b>03</b><strong>公众参与</strong><p>线索提交、脱敏查询与进度反馈</p></article></div><div class="disclaimer">本视频展示首期本地演示原型。AI 识别、无人机飞行与评估结果为模拟或规则辅助内容，不构成正式安全鉴定。</div></main><div class="footer">2026 · 城建设施健康平台</div></body></html>`, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(outputDir, 'outro-full.png'), type: 'png' });
    await page.setContent(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
      *{box-sizing:border-box}html,body{margin:0;width:1920px;height:1024px;overflow:hidden;font-family:"Microsoft YaHei",sans-serif;color:#eef8f6;background:radial-gradient(circle at 76% 40%,rgba(33,166,154,.18),transparent 32%),linear-gradient(125deg,#07171d,#0b2730 62%,#07171d)}
      main{padding:110px 120px;height:100%;display:grid;grid-template-columns:1fr 500px;gap:70px;align-items:center}.eyebrow{color:#75e2c5;font-size:18px;font-weight:700;letter-spacing:.18em;margin-bottom:28px}h1{margin:0;font-size:64px;line-height:1.24}h1 em{font-style:normal;color:#9be8d4}.lead{margin:26px 0 0;color:#bdd0d2;font-size:24px;line-height:1.65}.points{display:grid;gap:16px;margin-top:38px}.points div{display:flex;gap:14px;align-items:flex-start;color:#d8e7e5;font-size:19px;line-height:1.55}.points b{display:grid;place-items:center;width:30px;height:30px;flex:0 0 30px;border-radius:50%;background:#123b3a;color:#9be8d4;font-size:14px}.phone{position:relative;height:944px;border:2px solid #3c5c63;border-radius:42px;background:#0a1c23;box-shadow:0 35px 90px rgba(0,0,0,.35);overflow:hidden}.phone:before{content:"";position:absolute;left:50%;top:12px;width:120px;height:8px;border-radius:999px;background:#29434a;transform:translateX(-50%);z-index:2}.note{margin-top:26px;color:#8fa8ab;font-size:15px;line-height:1.6}
    </style></head><body><main><section><span class="eyebrow">PUBLIC PARTICIPATION · DESENSITIZED</span><h1>公众共治<br><em>线索提交与进度反馈</em></h1><p class="lead">无需注册，凭报告编号查询处理进度。<br>内部缺陷、专家意见和建筑敏感信息不向公众展示。</p><div class="points"><div><b>01</b><span>分类、描述、位置和照片按需填写</span></div><div><b>02</b><span>提交后生成唯一编号，便于持续跟踪</span></div><div><b>03</b><span>只反馈处理状态与安全提示</span></div><div><b>04</b><span>紧急危险仍优先联系属地应急部门</span></div></div></section><section><div class="phone"></div><div class="note">右侧为原生移动端页面实录，非静态截图。</div></section></main></body></html>`, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(outputDir, 'citizen-backdrop.png'), type: 'png' });
    await page.close();
}

function imageSegment(id, path, duration, chapter, beats) {
  return { id, kind: 'image', path, duration, chapter, beats };
}

async function composeCitizen(segment) {
  const outputPath = join(rawDir, '09-citizen-composite.mp4');
  if (process.env.REUSE_RAW === '1' && existsSync(outputPath)) return outputPath;
  await run('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-loop', '1', '-framerate', '30', '-i', join(outputDir, 'citizen-backdrop.png'),
    '-i', segment.path,
    '-filter_complex', '[1:v]fps=30,scale=436:944:flags=lanczos,setsar=1[phone];[0:v][phone]overlay=1370:40:shortest=1,format=yuv420p[v]',
    '-map', '[v]', '-an', '-t', segment.duration.toFixed(3), '-r', '30', '-c:v', 'libx264', '-preset', 'medium', '-crf', '15', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outputPath
  ]);
  return outputPath;
}

async function composeNavigationVideo(segments) {
  const args = ['-y', '-hide_banner', '-loglevel', 'warning'];
  segments.forEach((segment, index) => {
    if (segment.kind === 'image') args.push('-loop', '1', '-framerate', '30', '-t', segment.duration.toFixed(3), '-i', segment.path);
    else args.push('-i', segment.path);
    args.push('-loop', '1', '-framerate', '30', '-t', segment.duration.toFixed(3), '-i', join(outputDir, `nav-${segment.chapter}.png`));
  });
  const filters = [];
  segments.forEach((segment, index) => {
    const contentIndex = index * 2;
    const navIndex = contentIndex + 1;
    filters.push(`[${contentIndex}:v]fps=30,scale=1920:1024:flags=lanczos,setsar=1,format=yuv420p[c${index}]`);
    filters.push(`[${navIndex}:v]fps=30,scale=1920:56:flags=lanczos,setsar=1,format=yuv420p[n${index}]`);
    filters.push(`[c${index}]pad=1920:1080:0:56:color=0x08191f[p${index}]`);
    filters.push(`[p${index}][n${index}]overlay=0:0:shortest=1[s${index}]`);
  });
  const concatInputs = segments.map((_, index) => `[s${index}]`).join('');
  const totalDuration = segments.reduce((sum, segment) => sum + segment.duration, 0);
  filters.push(`${concatInputs}concat=n=${segments.length}:v=1:a=0,fade=t=in:st=0:d=0.35,fade=t=out:st=${Math.max(0, totalDuration - 0.55).toFixed(3)}:d=0.55,format=yuv420p[v]`);
  args.push(
    '-filter_complex', filters.join(';'),
    '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '15', '-r', '30', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', '-metadata', 'title=城建设施健康平台完整功能演示（导航母版）', contentVideo
  );
  console.log('合成原生 1080P 导航母版…');
  await run('ffmpeg', args);
  return contentVideo;
}

try {
  server = createPlatformServer({ db, uploadDir, demoMode: true });
  const { url: base } = await listen(server, 0);
  browser = await chromium.launch({ headless: true, executablePath: findChrome(), args: ['--disable-dev-shm-usage', '--hide-scrollbars', '--force-color-profile=srgb'] });
  if (!existsSync(join(outputDir, 'intro-full.png')) || !existsSync(join(outputDir, 'outro-full.png')) || !existsSync(join(outputDir, 'citizen-backdrop.png'))) await createCards();
  if (chapters.some((_, index) => !existsSync(join(outputDir, `nav-${index}.png`)))) await createNavAssets();

  const segments = [];
  segments.push(imageSegment('00-intro', join(outputDir, 'intro-full.png'), 14, 0, [
    { id: 'intro-1', start: 0.6, end: 6.2, narration: '这是一套面向城市建设设施的轻量化体检与健康评估平台。' },
    { id: 'intro-2', start: 6.5, end: 13.6, narration: '台账、巡检、识别、复核与整改闭环串成一条完整业务链。' }
  ]));

  segments.push(await recordSegment('01-login-overview', { width: 1920, height: 1024 }, async (page, timing) => {
    await page.goto(`${base}/admin/`, { waitUntil: 'networkidle' });
    await ready(page, '登录管理平台');
    await installCursor(page);
    await beat(page, timing, 'login-demo', '管理端提供本地演示入口，不同角色可以一键进入；正式部署时仍使用独立账号和权限校验。', async () => {
      await page.locator('#demo-users').scrollIntoViewIfNeeded();
      await page.waitForTimeout(800);
    });
    await beat(page, timing, 'login-role', '本次演示以政府监管角色贯穿主要业务流程。', async () => {
      await click(page, page.locator('[data-demo-fill="gov-1"]'));
      await click(page, page.getByRole('button', { name: '安全登录', exact: true }));
      await page.waitForFunction(() => document.querySelector('#user-name')?.textContent === '陈监管');
      await ready(page, '健康总览');
    });
    await beat(page, timing, 'overview-metrics', '健康总览集中展示设施总数、楼栋、巡检次数、高风险设施、待复核评估和在办工单。', async () => {
      await page.locator('.metric-grid').scrollIntoViewIfNeeded();
      await page.waitForTimeout(900);
    });
    await beat(page, timing, 'overview-charts', '下方同时呈现四级健康分布、巡检趋势、街道风险和最近预警，帮助监管人员快速判断重点。', async () => {
      await page.locator('.dashboard-grid').scrollIntoViewIfNeeded();
      await page.waitForTimeout(900);
    });
    await beat(page, timing, 'overview-source', '所有指标来自服务端统计，页面不自行补造数据。', async () => {
      await page.locator('.dashboard-hero').scrollIntoViewIfNeeded();
      await page.waitForTimeout(700);
    });
  }, { chapter: 1 }));

  segments.push(await recordSegment('02-facilities-master', { width: 1920, height: 1024 }, async (page, timing) => {
    await ensureDemoSession(page, base, 'gov-1', '陈监管');
    await installCursor(page);
    await beat(page, timing, 'facility-filter', '设施台账支持按名称、地址、管理人、类型和风险等级组合检索。', async () => {
      await goRoute(page, 'facilities', '设施台账');
      await page.locator('[data-filter="q"]').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'facility-search', '例如检索桂花苑小区，可以快速定位单个设施及其风险标签。', async () => {
      await page.locator('[data-filter="q"]').fill('桂花苑小区');
      await page.waitForFunction(() => document.querySelectorAll('.facility-card').length === 1);
      await page.waitForTimeout(700);
    });
    await beat(page, timing, 'facility-detail', '进入详情后，建筑、构件、近期巡检、健康评估和关联工单集中绑定。', async () => {
      await page.locator('.facility-card h3 a').click();
      await ready(page, '桂花苑小区');
      await page.locator('.detail-hero').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'facility-components', '楼栋层数、高度、面积、结构和构件重要性形成后续分析的基础参数。', async () => {
      await page.locator('.component-grid').scrollIntoViewIfNeeded();
      await page.waitForTimeout(700);
    });
    await beat(page, timing, 'facility-model', '参数化模型根据台账生成建筑体量，并对巡检航线逐段采样，输出长度、预计时间和最小净空。', async () => {
      await click(page, page.getByRole('button', { name: '参数化模型', exact: true }));
      await page.waitForSelector('.modal');
      await page.locator('.modal .table-scroll').first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(700);
    });
    await beat(page, timing, 'master-data', '主数据管理维护街道、社区、设施分类与协作单位，保证台账和工单选项一致。', async () => {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-overlay:not(.is-leaving)'));
      await goRoute(page, 'master-data', '主数据管理');
      await page.locator('.master-data-grid').scrollIntoViewIfNeeded();
    });
  }, { chapter: 2 }));

  segments.push(await recordSegment('03-inspections', { width: 1920, height: 1024 }, async (page, timing) => {
    await ensureDemoSession(page, base, 'gov-1', '陈监管');
    await installCursor(page);
    await beat(page, timing, 'inspection-states', '巡检任务覆盖待执行、采集中、待上传、数据质检、待分析、分析中和已完成等状态。', async () => {
      await goRoute(page, 'inspections', '巡检任务');
      await page.locator('tbody').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'inspection-create', '新建任务时关联设施、建筑和构件，填写巡检范围、计划时间与负责人。', async () => {
      await click(page, page.getByRole('button', { name: '新建巡检任务' }));
      await page.waitForSelector('.modal');
      await page.locator('[name="facilityId"]').fill('fac-3');
      await page.locator('[name="buildingId"]').fill('bld-3-2');
      await page.locator('[name="componentId"]').fill('cmp-3-2-roof');
      await page.locator('[name="scope"]').fill('演示巡检：屋面及排水系统');
      await page.locator('[name="plannedAt"]').fill(new Date(Date.now() + 7_200_000).toISOString().slice(0, 16));
      await page.locator('[name="assignee"]').fill('林巡检');
    });
    await beat(page, timing, 'inspection-created', '创建后，任务进入待执行状态，后续每次状态变化都保留操作记录。', async () => {
      await click(page, page.getByRole('button', { name: '创建任务' }));
      await page.waitForFunction(() => document.body.innerText.includes('演示巡检：屋面及排水系统'));
    });
    await beat(page, timing, 'inspection-transition', '状态弹窗只提供合法迁移，避免跳过质检或分析环节。', async () => {
      const row = page.locator('tbody tr').filter({ hasText: '演示巡检：屋面及排水系统' }).first();
      await click(page, row.getByRole('button', { name: '更新状态' }));
      await page.waitForSelector('.modal');
      await page.locator('.modal [name="status"]').selectOption('采集中');
      await click(page, page.getByRole('button', { name: '保存状态' }));
      await page.waitForFunction(() => !document.querySelector('.modal-overlay:not(.is-leaving)'));
    });
    await beat(page, timing, 'inspection-progress', '巡检人员可按实际采集进度持续推进，管理端实时看到任务状态。', async () => {
      const row = page.locator('tbody tr').filter({ hasText: '演示巡检：屋面及排水系统' }).first();
      await row.scrollIntoViewIfNeeded();
      await page.waitForTimeout(700);
    });
  }, { chapter: 3 }));

  segments.push(await recordSegment('04-detections', { width: 1920, height: 1024 }, async (page, timing) => {
    await ensureDemoSession(page, base, 'gov-1', '陈监管');
    await installCursor(page);
    await beat(page, timing, 'detection-table', 'AI 缺陷识别页面展示定位框、缺陷类型、几何量、模型置信度和评估等级。', async () => {
      await goRoute(page, 'detections', 'AI 缺陷识别');
      await page.locator('tbody').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'detection-review-boundary', '识别结果默认需要复核，AI 建议不会直接替代专家结论。', async () => {
      await page.locator('[data-filter="reviewStatus"]').selectOption('待复核');
      await page.waitForTimeout(700);
    });
    await beat(page, timing, 'detection-calibration', '尺寸标定支持参照物尺度和相机针孔模型两种方法。', async () => {
      await page.getByRole('button', { name: '尺寸标定' }).first().click();
      await page.waitForSelector('.modal');
      await page.locator('.modal [name="method"]').selectOption('reference');
    });
    await beat(page, timing, 'detection-calibration-boundary', '标定只更新几何量，不自动改变风险等级、置信度或专家意见。', async () => {
      await page.locator('.modal [name="referenceLengthPx"]').fill('500');
      await page.locator('.modal [name="referenceLengthMeters"]').fill('1');
      await page.locator('.modal .form-tip').scrollIntoViewIfNeeded();
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-overlay:not(.is-leaving)'));
    });
    await beat(page, timing, 'detection-reference', '设施详情中的真实参考照片用于说明缺陷形态，并明确标注非本设施实拍、非检测证据。', async () => {
      await goRoute(page, 'facility/fac-1', '桂花苑小区');
      await page.locator('.assessment-reference').first().scrollIntoViewIfNeeded();
      await click(page, page.locator('.assessment-reference-open').first());
      await page.waitForSelector('.modal');
    });
    await beat(page, timing, 'detection-photo-zoom', '照片支持滚轮缩放、拖动和复位，便于查看裂缝、剥落或露筋等细节。', async () => {
      await page.waitForFunction(() => {
        const image = document.querySelector('[data-photo-zoom-image]');
        return image?.complete && image.naturalWidth > 0;
      });
      await click(page, page.getByRole('button', { name: '放大照片' }));
      await page.waitForTimeout(700);
      await click(page, page.getByRole('button', { name: '复位照片' }));
    });
  }, { chapter: 3 }));

  segments.push(await recordSegment('05-reviews-responses', { width: 1920, height: 1024 }, async (page, timing) => {
    await ensureDemoSession(page, base, 'expert-1', '赵工');
    await installCursor(page);
    await beat(page, timing, 'review-assignment', '三、四级评估会进入专家复核，系统按角色分配任务并记录时限。', async () => {
      await goRoute(page, 'reviews', '专家复核');
      await page.locator('tbody').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'review-form', '专家可以接单、复核、确认、修正或否决，并填写专业意见和定级。', async () => {
      await page.locator('[data-action="update-review"]').first().click();
      await page.waitForSelector('.modal');
      await page.locator('.modal [name="opinion"]').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'response-handoff', '复核完成后，风险告知进入部门响应环节，责任部门和办理时限同步明确。', async () => {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-overlay:not(.is-leaving)'));
      await selectDemoUser(page, 'gov-1', '陈监管');
      await goRoute(page, 'responses', '部门响应');
      await page.locator('tbody').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'response-form', '处置部门填写响应状态和措施说明，响应时长自动进入监管统计。', async () => {
      await page.locator('[data-action="update-response"]').first().click();
      await page.waitForSelector('.modal');
      await page.locator('.modal [name="action"]').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'response-separation', 'AI 建议、专家结论与政府处置分别存储，避免结论混用。', async () => {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-overlay:not(.is-leaving)'));
      await page.locator('.page-head').scrollIntoViewIfNeeded();
    });
  }, { chapter: 4 }));

  segments.push(await recordSegment('06-workorders', { width: 1920, height: 1024 }, async (page, timing) => {
    await ensureDemoSession(page, base, 'gov-1', '陈监管');
    await installCursor(page);
    await beat(page, timing, 'workorder-states', '整改工单覆盖派单、接单、处理、待复检、整改不通过和已销号等状态。', async () => {
      await goRoute(page, 'workorders', '整改工单');
      await page.locator('tbody').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'workorder-detail', '工单详情集中展示关联评估、处置单位、整改要求、截止时间和当前状态。', async () => {
      const row = page.locator('tbody tr').filter({ hasText: 'GD-2026-0003' });
      await click(page, row.getByRole('button', { name: '详情' }));
      await page.waitForSelector('.modal');
    });
    await beat(page, timing, 'workorder-timeline', '流转时间线记录每次状态变更、操作人和说明，形成连续证据链。', async () => {
      await page.locator('.modal .timeline').scrollIntoViewIfNeeded();
      await page.waitForTimeout(700);
    });
    await beat(page, timing, 'workorder-acceptance', '复检记录包含整改前后照片和验收意见，通过后才能销号。', async () => {
      await page.locator('.modal .acceptance-record').first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(700);
    });
    await beat(page, timing, 'workorder-return', '如果复检不通过，工单会返回整改，继续跟踪到问题关闭。', async () => {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-overlay:not(.is-leaving)'));
      await page.locator('.page-head').scrollIntoViewIfNeeded();
    });
  }, { chapter: 4 }));

  segments.push(await recordSegment('07-reports-governance', { width: 1920, height: 1024 }, async (page, timing) => {
    await ensureDemoSession(page, base, 'gov-1', '陈监管');
    await installCursor(page);
    await beat(page, timing, 'reports-snapshots', '周期报告按日期范围生成服务端统计，并保存不可修改的版本快照。', async () => {
      await goRoute(page, 'reports', '周期报告');
      await page.locator('.table-card').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'reports-print', '报告可以查看、打印或保存为 PDF，便于归档和监管报送。', async () => {
      await click(page, page.locator('[data-action="periodic-report"]').first());
      await page.waitForSelector('.modal');
      await click(page, page.getByRole('button', { name: '生成报告', exact: true }));
      await page.waitForFunction(() => document.querySelector('.modal')?.innerText.includes('周期健康评估报告'));
      await click(page, page.getByRole('button', { name: '保存报告快照', exact: true }));
      await page.locator('.modal').getByRole('button', { name: '打印 / 保存 PDF' }).scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'audit-logs', '审计日志记录登录、复核、响应、工单流转和报告生成等关键操作。', async () => {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.modal-overlay:not(.is-leaving)'));
      await goRoute(page, 'audit', '审计日志');
      await page.locator('tbody').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'audit-export', '监管报表可按当前筛选结果导出，支持后续留档和核对。', async () => {
      const downloadPromise = page.waitForEvent('download');
      await click(page, page.getByRole('button', { name: '导出监管报表' }));
      const download = await downloadPromise;
      await download.saveAs(join(outputDir, '完整演示监管报表.csv'));
    });
    await beat(page, timing, 'users-permissions', '用户与权限模块管理账号、角色、辖区和启用状态，权限变化会立即生效。', async () => {
      await selectDemoUser(page, 'admin-1', '系统管理员');
      await goRoute(page, 'users', '用户与权限');
      await page.locator('tbody').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'notifications', '消息中心集中提示待复核、超时和工单更新，减少遗漏。', async () => {
      await click(page, page.locator('#notifications-button'));
      await page.waitForSelector('.modal');
      await page.locator('.modal').getByRole('button', { name: '关闭', exact: true }).first().click();
    });
  }, { chapter: 5 }));

  segments.push(await recordSegment('08-flight', { width: 1920, height: 1024 }, async (page, timing) => {
    await ensureDemoSession(page, base, 'gov-1', '陈监管');
    await installCursor(page);
    await beat(page, timing, 'flight-overview', '飞行预演在参数化园区中展示航线、飞行姿态和车辆协同，用于执行前演练。', async () => {
      await goRoute(page, 'flight', '无人机飞行预演');
      await page.waitForFunction(() => document.querySelector('#drone-canvas')?.width > 600);
      await page.locator('#drone-canvas').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'flight-views', '可以选择沿街、立面、屋面、缺陷或跟随视角，检查不同高度的覆盖情况。', async () => {
      await page.locator('[data-drone-control="route"]').selectOption('roof');
      await click(page, page.locator('[data-drone-action="view"][data-view="roof"]'));
      await page.waitForTimeout(600);
      await click(page, page.locator('[data-drone-action="view"][data-view="top"]'));
      await page.waitForTimeout(600);
      await click(page, page.locator('[data-drone-action="view"][data-view="iso"]'));
    });
    await beat(page, timing, 'flight-defect', '点击缺陷标记可查看模拟检测记录和真实参考照片，照片支持高清缩放。', async () => {
      let opened = false;
      for (let attempt = 0; attempt < 24 && !opened; attempt += 1) {
        await page.locator('#drone-canvas').scrollIntoViewIfNeeded();
        const points = await findDefectMarkers(page);
        if (!points.length) {
          await page.locator('[data-drone-action="view"][data-view="iso"]').click();
          await page.waitForTimeout(220);
          continue;
        }
        const point = points[attempt % points.length];
        await page.mouse.click(point.x, point.y);
        await page.waitForTimeout(160);
        if (await page.locator('.flight-defect-overlay').isVisible()) opened = true;
        else if (await page.locator('.flight-selection').isVisible()) await page.getByRole('button', { name: '关闭对象详情' }).click();
      }
      assert.ok(opened, '未能打开无人机缺陷详情');
      await page.waitForFunction(() => {
        const image = document.querySelector('[data-drone-defect-detail="image"]');
        return image?.complete && image.naturalWidth > 0;
      });
    });
    await beat(page, timing, 'flight-photo-boundary', '参考照片只说明缺陷形态，不构成本设施的检测证据。', async () => {
      await click(page, page.getByRole('button', { name: '放大照片' }));
      await page.waitForTimeout(600);
      await click(page, page.getByRole('button', { name: '复位照片' }));
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
    });
    await beat(page, timing, 'flight-fault', '故障演练可以模拟跟车、交通灯和异常停车，验证预演过程的交互与提示。', async () => {
      await click(page, page.locator('[data-drone-action="fault"]'));
      await page.waitForTimeout(700);
      await click(page, page.locator('[data-drone-action="fault"]'));
    });
    await beat(page, timing, 'flight-timeline', '业务时间线把巡检、复核、响应、工单和复检节点映射到三维着色。', async () => {
      await click(page, page.locator('[data-drone-action="timeline-toggle"]'));
      await page.waitForFunction(() => !document.querySelector('[data-drone-control="timeline"]')?.disabled);
      await page.locator('[data-drone-control="timeline"]').evaluate(input => { input.value = '0'; input.dispatchEvent(new Event('input', { bubbles: true })); });
      await click(page, page.locator('[data-drone-action="timeline-play"]'));
      await page.waitForTimeout(1200);
      await click(page, page.locator('[data-drone-action="timeline-play"]'));
    });
    await beat(page, timing, 'flight-boundary', '飞行高度、速度、覆盖范围和事件状态均为模拟数据，不连接或控制真实无人机。', async () => {
      await page.locator('.flight-panel').scrollIntoViewIfNeeded();
      await page.waitForTimeout(700);
    });
  }, { chapter: 6 }));

  const citizen = await recordSegment('09-citizen', { width: 540, height: 1170 }, async (page, timing) => {
    await page.goto(`${base}/citizen/`, { waitUntil: 'networkidle' });
    await ready(page, '提交隐患线索');
    await installCursor(page);
    await beat(page, timing, 'citizen-intro', '公众端无需注册，即可提交建筑隐患线索。', async () => {
      await page.locator('.welcome-card').scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
    });
    await beat(page, timing, 'citizen-form', '分类、描述、位置和照片按需填写，联系方式仅用于核查沟通。', async () => {
      const photo = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 800;
        canvas.height = 450;
        const context = canvas.getContext('2d');
        context.fillStyle = '#d7dde0';
        context.fillRect(0, 0, 800, 450);
        context.strokeStyle = '#56646b';
        context.lineWidth = 4;
        for (let x = 0; x < 800; x += 100) { context.beginPath(); context.moveTo(x, 0); context.lineTo(x, 450); context.stroke(); }
        for (let y = 0; y < 450; y += 75) { context.beginPath(); context.moveTo(0, y); context.lineTo(800, y); context.stroke(); }
        context.strokeStyle = '#b33a32';
        context.lineWidth = 9;
        context.beginPath(); context.moveTo(500, 80); context.lineTo(470, 160); context.lineTo(520, 235); context.lineTo(455, 330); context.stroke();
        context.fillStyle = 'rgba(8,25,31,.82)';
        context.fillRect(24, 372, 290, 52);
        context.fillStyle = '#fff';
        context.font = 'bold 25px sans-serif';
        context.fillText('演示照片 · 合成', 42, 407);
        return canvas.toDataURL('image/png').split(',')[1];
      });
      await page.locator('#album-input').setInputFiles({ name: 'demo-facade.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') });
      await page.locator('[name="type"]').selectOption('crack');
      await page.locator('#report-form [name="description"]').fill('住宅楼外墙发现一条明显裂缝，希望安排工作人员现场核查。');
      await page.locator('[name="communityId"]').selectOption('community-1');
      await page.locator('[name="buildingId"]').selectOption('bld-1-1');
      await page.locator('[name="location"]').fill('桂花苑社区1幢南侧');
      await page.locator('[name="consent"]').check();
      await page.locator('.privacy-details').scrollIntoViewIfNeeded();
    });
    await beat(page, timing, 'citizen-privacy', '隐私说明明确告知信息用途，并提醒不要拍摄人脸、车牌等无关信息。', async () => {
      await page.locator('.privacy-details summary').click();
      await page.waitForTimeout(500);
      await page.locator('.privacy-details summary').click();
    });
    await beat(page, timing, 'citizen-submit', '提交后生成唯一报告编号，后续凭编号查询处理进度。', async () => {
      await click(page, page.getByRole('button', { name: '提交隐患线索' }));
      await page.waitForSelector('#success-panel', { timeout: 10_000 });
    });
    await beat(page, timing, 'citizen-query', '查询结果只返回线索类型、状态和安全反馈，不公开内部缺陷、专家意见或建筑敏感信息。', async () => {
      await click(page, page.locator('#success-panel').getByRole('button', { name: '查询进度' }));
      await page.waitForFunction(() => document.querySelector('#query-result')?.innerText.includes('处理进度'));
    });
    await beat(page, timing, 'citizen-emergency', '紧急危险仍应优先联系属地应急部门，平台不替代紧急求助。', async () => {
      await click(page, page.locator('.bottom-nav [data-tab="about"]'));
      await ready(page, '关于公众服务');
      await page.locator('.demo-disclaimer').scrollIntoViewIfNeeded();
    });
  }, { mobile: true, deviceScaleFactor: 2, chapter: 7 });
  citizen.path = await composeCitizen(citizen);
  citizen.capture = { width: 1920, height: 1024 };
  segments.push(citizen);

  segments.push(imageSegment('10-outro', join(outputDir, 'outro-full.png'), 15, 0, [
    { id: 'outro-1', start: 0.6, end: 7.0, narration: '平台形成了从设施建档、轻量巡检到复核处置和公众协同的完整闭环。' },
    { id: 'outro-2', start: 7.3, end: 14.6, narration: '本片展示本地演示原型，AI 识别、无人机飞行和评估结果不构成正式安全鉴定。' }
  ]));

  assert.deepEqual(errors, [], `录制期间出现浏览器错误：${errors.join('\n')}`);
  let cursor = 0;
  for (const segment of segments) {
    segment.start = cursor;
    for (const item of segment.beats) {
      item.start += cursor;
      item.end += cursor;
    }
    cursor += segment.duration;
  }
  const totalDuration = cursor;
  assert.ok(totalDuration >= 300 && totalDuration <= 480, `视频时长不在 5–8 分钟范围：${totalDuration.toFixed(2)}s`);
  const manifest = { createdAt: new Date().toISOString(), duration: totalDuration, width: 1920, height: 1080, fps: 30, chapters, segments };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`分镜总时长 ${totalDuration.toFixed(2)}s，旁白节点 ${segments.reduce((sum, segment) => sum + segment.beats.length, 0)} 个`);
  const navigationVideo = await composeNavigationVideo(segments);
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size:stream=codec_name,width,height,r_frame_rate', '-of', 'json', navigationVideo], { encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
  const info = JSON.parse(probe.stdout);
  const video = info.streams[0];
  assert.equal(video.width, 1920);
  assert.equal(video.height, 1080);
  assert.equal(video.r_frame_rate, '30/1');
  assert.ok(Math.abs(Number(info.format.duration) - totalDuration) < 0.6, '导航母版时长与分镜不一致');
  console.log(JSON.stringify({ manifestPath, navigationVideo, ...info }, null, 2));
} finally {
  await browser?.close();
  if (server) await closeServer(server);
  rmSync(uploadDir, { recursive: true, force: true });
}
