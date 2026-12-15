const { test } = require('node:test');
const assert = require('node:assert');
const playwright = require('playwright');
const AutomationWorker = require('../worker');

const launchOpts = { headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) };

function buildSequenceHtml(tabsConfig, initialActive = 0) {
  return `
    <style>
      .seq-nav { display: flex; border: 1px solid #ddd; }
      .seq-btn { width: 80px; height: 44px; background: #fff; border: none; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 4px; }
      .seq-btn.active { border-bottom: 2px solid #00262b; }
      .seq-btn.done-bg { background: rgb(232, 245, 233); }
      .icon-gray { color: rgb(85, 85, 85); }
      .icon-green { color: rgb(0, 128, 0); }
    </style>
    <div class="sequence-navigation">
      <button class="previous-btn">Previous</button>
      <ol>
        ${tabsConfig.map((t, i) => `
          <li>
            <button type="button" class="seq-btn${i === initialActive ? ' active' : ''}${t.greenBg ? ' done-bg' : ''}${t.cls ? ' ' + t.cls : ''}"
              ${i === initialActive ? 'aria-current="page"' : ''}
              data-idx="${i}">
              <svg class="${t.greenIcon ? 'icon-green' : 'icon-gray'}" width="16" height="16"><rect width="12" height="12"/></svg>
              ${t.greenCheckSvg ? '<svg class="icon-green" width="14" height="14"><path d="M2 8 L6 12 L14 4"/></svg>' : ''}
              ${t.checkmarkSpan ? '<span class="complete-checkmark">✓</span>' : ''}
            </button>
          </li>
        `).join('')}
      </ol>
      <button class="sequence-nav-button button-next">Next</button>
    </div>
    <div id="unit-body">unit-${initialActive}</div>
    <script>
      window.__visited = [];
      let cur = ${initialActive};
      const btns = Array.from(document.querySelectorAll('.seq-btn'));
      function activate(idx) {
        cur = idx;
        btns.forEach((b, i) => {
          b.classList.toggle('active', i === idx);
          if (i === idx) b.setAttribute('aria-current', 'page');
          else b.removeAttribute('aria-current');
        });
        document.getElementById('unit-body').textContent = 'unit-' + idx;
      }
      btns.forEach((b, i) => b.addEventListener('click', () => activate(i)));
      document.querySelector('.button-next').addEventListener('click', () => {
        if (cur + 1 < btns.length) activate(cur + 1);
      });
    </script>
  `;
}

test('sequencePosition detects green Paragon SVG tabs and light-green backgrounds while ignoring gray tabs', async () => {
  const browser = await playwright.chromium.launch(launchOpts);
  const page = await browser.newPage();
  await page.setContent(buildSequenceHtml([
    { greenBg: false, greenIcon: false },
    { greenBg: true, greenIcon: true, greenCheckSvg: true },
    { greenBg: true, greenIcon: true, checkmarkSpan: true },
    { greenBg: false, greenIcon: false },
    { greenBg: false, greenIcon: false }
  ], 0));

  const pos = await page.evaluate(AutomationWorker.sequencePosition);
  await browser.close();
  assert.strictEqual(pos.known, true);
  assert.strictEqual(pos.total, 5);
  assert.strictEqual(pos.activeIndex, 0);
  assert.deepStrictEqual(pos.tabs.map(t => t.done), [false, true, true, false, false]);
});

test('workSequence jumps over green tabs in the middle and does not re-process completed units', async () => {
  const browser = await playwright.chromium.launch(launchOpts);
  const page = await browser.newPage();
  // Matches screenshot: [0: video gray, 1: doc green, 2: doc green, 3: video gray, 4: doc gray]
  await page.setContent(buildSequenceHtml([
    { greenBg: false, greenIcon: false },
    { greenBg: true, greenIcon: true, greenCheckSvg: true },
    { greenBg: true, greenIcon: true, greenCheckSvg: true },
    { greenBg: false, greenIcon: false },
    { greenBg: false, greenIcon: false }
  ], 0));

  const logs = [];
  const processed = [];
  const w = new AutomationWorker('seq-1', { speedMode: 'turbo' }, (_id, m) => logs.push(m), () => {});
  w.page = page;
  w.delays = { ...w.delays, clickDelay: 0, randomJitter: 0 };
  w.processCurrentUnit = async () => {
    const txt = await page.locator('#unit-body').textContent();
    processed.push(txt);
    w.lastUnitOutcome = 'doc';
  };

  await w.workSequence({});
  await browser.close();

  assert.deepStrictEqual(processed, ['unit-0', 'unit-3', 'unit-4'], `expected only gray units, got ${processed.join(', ')}`);
  assert.ok(logs.some(m => m.includes('ข้ามหน่วยสีเขียว')), `expected skip log, got: ${logs.join(' | ')}`);
});

test('workSequence skips initial green tabs and trailing green tabs immediately', async () => {
  const browser = await playwright.chromium.launch(launchOpts);
  const page = await browser.newPage();
  // [0: green, 1: green, 2: gray, 3: green, 4: green]
  await page.setContent(buildSequenceHtml([
    { greenBg: true, greenIcon: true, greenCheckSvg: true },
    { greenBg: true, greenIcon: true, greenCheckSvg: true },
    { greenBg: false, greenIcon: false },
    { greenBg: true, greenIcon: true, greenCheckSvg: true },
    { greenBg: true, greenIcon: true, greenCheckSvg: true }
  ], 0));

  const processed = [];
  const w = new AutomationWorker('seq-2', { speedMode: 'turbo' }, () => {}, () => {});
  w.page = page;
  w.delays = { ...w.delays, clickDelay: 0, randomJitter: 0 };
  w.processCurrentUnit = async () => {
    processed.push(await page.locator('#unit-body').textContent());
    w.lastUnitOutcome = 'video';
  };

  await w.workSequence({});
  await browser.close();

  assert.deepStrictEqual(processed, ['unit-2'], `expected only unit-2, got ${processed.join(', ')}`);
});

test('workSequence exits immediately when every tab in subsection is already green', async () => {
  const browser = await playwright.chromium.launch(launchOpts);
  const page = await browser.newPage();
  await page.setContent(buildSequenceHtml([
    { greenBg: true, greenIcon: true, greenCheckSvg: true },
    { greenBg: true, greenIcon: true, greenCheckSvg: true },
    { greenBg: true, greenIcon: true, greenCheckSvg: true }
  ], 0));

  const processed = [];
  const w = new AutomationWorker('seq-3', { speedMode: 'turbo' }, () => {}, () => {});
  w.page = page;
  w.processCurrentUnit = async () => {
    processed.push(await page.locator('#unit-body').textContent());
    w.lastUnitOutcome = 'doc';
  };

  const res = await w.workSequence({});
  await browser.close();

  assert.deepStrictEqual(processed, []);
  assert.deepStrictEqual(res.outcomes, ['complete']);
});

test('Parallel opens the second video with Next when the first video is already checked', async t => {
  const browser = await playwright.chromium.launch(launchOpts);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`
    <nav class="sequence-navigation">
      <button class="previous-btn" disabled>Previous</button>
      <div role="tablist">
        <button role="tab" aria-selected="true" class="completed">First video</button>
        <button role="tab" aria-selected="false" aria-label="What comes next">Second video</button>
      </div>
      <button class="next-btn" onclick="
        document.querySelectorAll('[role=tab]')[0].setAttribute('aria-selected', 'false');
        document.querySelectorAll('[role=tab]')[1].setAttribute('aria-selected', 'true');
        document.querySelector('main').textContent = 'Second video';
      ">Next</button>
    </nav>
    <main>First video</main>
  `);
  const worker = new AutomationWorker('two-videos', { speedMode: 'parallel', modes: 'video' });
  worker.page = page;
  const played = [];
  worker.processCurrentUnit = async () => {
    played.push(await page.locator('main').textContent());
    worker.lastUnitOutcome = 'video';
  };
  const outcome = await worker.workParallelSequence({}, false);
  assert.deepStrictEqual(played, ['Second video']);
  assert.deepStrictEqual(outcome.outcomes, ['video']);
});
