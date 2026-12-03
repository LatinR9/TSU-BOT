const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium } = require('playwright');
const AutomationWorker = require('../worker');

test('after reading for five seconds, document navigation verifies the next unit without a URL change', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`
    <main>
      <a href="#page-two" onclick="window.documentNext = true">Next</a>
      <nav class="sequence-navigation">
        <ol>
          <li><button aria-current="page">Sheet 1</button></li>
          <li><button onclick="
            document.querySelector('[aria-current]').removeAttribute('aria-current');
            this.setAttribute('aria-current', 'page');
          ">Sheet 2</button></li>
        </ol>
        <a class="next-btn" href="#" onclick="event.preventDefault()">Next</a>
      </nav>
      <h1>Sheet</h1>
    </main>
  `);
  const worker = new AutomationWorker('doc-next', { speedMode: 'turbo', modes: ['doc'] }, () => {}, () => {});
  worker.page = page;
  const url = page.url();
  const started = Date.now();
  await worker.handleDocument();
  assert.ok(Date.now() - started >= 5000);
  assert.equal(await worker.advanceNextUnit(), true);
  assert.equal(await page.locator('[aria-current="page"]').innerText(), 'Sheet 2');
  assert.equal(page.url(), url);
  assert.equal(await page.evaluate(() => window.documentNext), undefined);
});

test('a Next link that only scrolls within the document does not report a unit change', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<main><a href="#sheet-end">Next</a><div id="sheet-end">End of sheet</div></main>');
  const logs = [];
  const worker = new AutomationWorker('doc-noop', { modes: ['doc'] }, (_, message) => logs.push(message), () => {});
  worker.page = page;
  worker.sleep = async () => {};
  assert.equal(await worker.advanceNextUnit(), false);
  assert.ok(logs.some(message => message.includes('ยังยืนยันการเปลี่ยนหน่วย')));
});

test('an address and tab change cannot mask a document iframe that stays on the old unit', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('http://tsu-course.test/**', route => {
    if (new URL(route.request().url()).pathname.startsWith('/xblock/')) {
      return route.fulfill({ contentType: 'text/html', body: '<p>Sheet</p>' });
    }
    return route.fulfill({ contentType: 'text/html', body: `
      <main>
        <nav class="sequence-navigation">
          <ol><li><button aria-current="page">Sheet 1</button></li><li><button id="next-tab">Sheet 2</button></li></ol>
          <button class="next-btn" onclick="
            history.pushState({}, '', '/learning/course/fixture/sheet2');
            document.querySelector('[aria-current]').removeAttribute('aria-current');
            document.querySelector('#next-tab').setAttribute('aria-current', 'page');
          ">Next</button>
        </nav>
        <iframe id="unit-iframe" src="/xblock/sheet1"></iframe>
      </main>
    ` });
  });
  await page.goto('http://tsu-course.test/learning/course/fixture/sheet1');
  const worker = new AutomationWorker('doc-stale-iframe', { modes: ['doc'] }, () => {}, () => {});
  worker.page = page;
  worker.sleep = async () => {};
  assert.equal(await worker.advanceNextUnit(), false);
  assert.ok(page.url().endsWith('/sheet2'));
  assert.ok(page.frame({ name: 'unit-iframe' }).url().endsWith('/sheet1'));
});
