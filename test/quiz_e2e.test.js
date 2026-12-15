// End-to-end: run the real AutomationWorker.handleQuiz against Open edX-style quiz HTML in Chromium.
// Run: node --test test/   (uses CHROME_PATH or Playwright's bundled Chromium)
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const AutomationWorker = require('../worker');

const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf-8');
let browser;

before(async () => {
  const opts = { headless: true };
  if (process.env.CHROME_PATH) opts.executablePath = process.env.CHROME_PATH;
  browser = await chromium.launch(opts);
});
after(async () => { if (browser) await browser.close(); });

async function runQuiz(courseCode, html, { inIframe = false, acknowledge = true } = {}) {
  const page = await browser.newPage();
  if (inIframe) {
    // Learning MFE shell: course outline sidebar (mentions the pre-test) + unit iframe.
    const shell = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Course | TSU</title></head><body>
      <nav class="course-outline"><ul><li>แบบทดสอบก่อนเรียน (Pre-Test)</li><li>Unit 1 Chapter 1</li></ul></nav>
      <iframe id="unit-iframe" style="width:900px;height:1200px"></iframe></body></html>`;
    await page.setContent(shell);
    await page.$eval('#unit-iframe', (f, srcdoc) => new Promise(res => { f.onload = res; f.srcdoc = srcdoc; }), html);
  } else {
    await page.setContent(html);
  }
  const frame = inIframe ? page.frames().find(f => f !== page.mainFrame()) : page.mainFrame();
  if (acknowledge) {
    await frame.evaluate(() => {
      document.addEventListener('click', event => {
        const block = event.target.closest('button.submit')?.closest('.problems-wrapper');
        if (block) block.insertAdjacentHTML('beforeend', '<span class="status correct">Correct</span>');
      });
    });
  }
  const logs = [];
  const worker = new AutomationWorker('T', { courseCode, speedMode: 'turbo' }, (id, msg) => logs.push(msg));
  worker.page = page;
  worker.delays = { ...worker.delays, clickDelay: 0, randomJitter: 0 };
  await worker.handleQuiz(page.mainFrame());
  const checked = await frame.$$eval('input[type="radio"]:checked', els => els.map(e => e.id));
  const submitted = await frame.evaluate(() => window.__submitted || 0);
  await page.close();
  return { checked, submitted, logs, complete: worker.lastQuizAllDone };
}

test('English capa quiz: picks the bank answer, not the first choice', async () => {
  const { checked, submitted, logs } = await runQuiz('TSUGE00152', fixture('edx_quiz_en.html'));
  assert.deepStrictEqual(checked, ['input_q1_2_1_choice_2', 'input_q2_2_1_choice_2'], logs.join('\n'));
  assert.strictEqual(submitted, 2);
  assert.ok(logs.some(l => l.includes('"sequel"')), 'logs the chosen answer');
});

test('Thai quiz with NBSP / zero-width / dash variants inside the unit iframe', async () => {
  const { checked, submitted, logs } = await runQuiz('TSUGE000111', fixture('edx_quiz_th.html'), { inIframe: true });
  assert.deepStrictEqual(checked, ['input_t1_choice_2', 'input_t2_choice_1'], logs.join('\n'));
  assert.strictEqual(submitted, 2, 'question without a bank match is not submitted');
  assert.ok(!logs.some(l => l.includes('[Pre-test]')), 'sidebar mention of the pre-test does not switch to random mode');
  assert.ok(logs.some(l => l.includes('[no match]')), 'unknown question is reported as no match');
});

test('TSUGE07272 Post-Test submits known option sets with no readable stem', async () => {
  const planning = [
    'ก. การทำ Job analysis, ทำ Job Description และ Job Specification',
    'ข. การทำ Job Description , Job Specification และ Job analysis',
    'ค. การทำ Organizational Structure, Job and Job Description',
    'ง. การทำ Job Design and Job Analysis', 'จ. ข้อ ก และ ข้อ ข ถูกต้อง'
  ];
  const presentation = [
    'การแชร์ความคิดใหม่ ๆ', 'การโน้มน้าวลูกค้า',
    'ข้อใดไม่ใช่เป้าหมายหลักในการนำเสนอ', 'การขอรับเงินทุน'
  ];
  const environment = [
    '3. PESTEL', '2. McKinsey 7-s', '1. Value Chain (ลูกโซ่แห่งคุณค่า)',
    '5. ข้อ 1, 2 และ 3 ถูกต้องมากที่สุด', '4. ข้อ 1 และข้อ 2 ถูก'
  ];
  const selection = [
    'คัดเลือกจากภายในองค์กร คัดเลือกจากภายนอกองค์กร และคัดเลือกโดยใช้ระบบอุปถัมภ์',
    'คัดเลือกจำนวนกำลังแรงงานที่ขาดหายไปจากองค์กร',
    'คัดเลือกโดยการสอบสัมภาษณ์ คัดเลือกโดยสอบข้อเขียน หรือคัดเลือกโดยสอบปฏิบัติ',
    'คัดเลือกโดยคณะกรรมการสอบที่องค์กรแต่งตั้ง',
    'คัดเลือกโดยการสอบสัมภาษณ์ คัดเลือกโดยสอบข้อเขียน หรือคัดเลือกโดยสอบปฏิบัติ'
  ];
  const problem = (id, choices, done = false) => `<div class="problems-wrapper">
    <h3 class="problem-header">problem</h3>
    <div class="problem">
      <div class="wrapper-problem-response">${choices.map((label, i) =>
        `<div><input type="radio" id="${id}-${i}" name="${id}">
        <label for="${id}-${i}">${label}</label></div>`).join('')}</div>
      ${done ? '<span class="status correct">Correct</span>' : ''}
      <button class="submit" onclick="window.__submitted = (window.__submitted || 0) + 1">Submit</button>
    </div>
  </div>`;
  const { checked, submitted } = await runQuiz('TSUGE07272', `<h2 class="unit-title">Post-Test</h2>
    ${problem('q9', planning)}
    ${problem('q10', presentation)}
    ${problem('q30', [...selection.slice(0, -1), 'คัดเลือกจากภายในองค์กร และคัดเลือกจากภายนอกองค์กร'])}
    ${problem('q43', environment)}
    ${problem('q63', selection)}
    ${problem('q78', planning)}
    ${problem('q91', environment)}
    ${problem('done', environment, true)}
    ${problem('different', [...environment.slice(0, -1), 'ตัวเลือกอื่น'])}
    ${problem('reordered', [...selection].reverse())}`);
  assert.deepStrictEqual(checked, ['q9-3', 'q10-2', 'q30-2', 'q43-1', 'q63-2', 'q78-3', 'q91-1']);
  assert.strictEqual(submitted, 7);
});

test('a click alone does not close a quiz and a revisit only fills unacknowledged answers', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.setContent(fixture('edx_quiz_en.html'));
  const worker = new AutomationWorker('retry', { courseCode: 'TSUGE00152', speedMode: 'turbo' }, () => {});
  worker.page = page;
  worker.sleep = async () => {};
  await worker.handleQuiz(page.mainFrame());
  assert.strictEqual(worker.lastQuizAllDone, false);
  assert.strictEqual(await page.evaluate(() => window.__submitted), 2);
  await page.locator('.status').first().evaluate(el => el.className = 'status correct');
  await worker.handleQuiz(page.mainFrame());
  assert.strictEqual(await page.evaluate(() => window.__submitted), 3);
  await page.locator('.problem').last().evaluate(el => el.append('You have used 1 of 3 attempts'));
  await worker.handleQuiz(page.mainFrame());
  assert.strictEqual(worker.lastQuizAllDone, true);
  assert.strictEqual(await page.evaluate(() => window.__submitted), 3);
});

test('TSUPT00014 Post-Test fills the reported seed-size option and waits for a receipt', async () => {
  const choices = [
    'เมล็ดผักชี เมล็ดฟักทอง เมล็ดยาสูบ เมล็ดคะน้า เมล็ดมะเขือ',
    'เมล็ดยาสูบ เมล็ดคะน้า เมล็ดมะเขือ เมล็ดผักชี เมล็ดฟักทอง',
    'เมล็ดผักชี เมล็ดยาสูบ เมล็ดฟักทอง เมล็ดมะเขือ เมล็ดคะน้า'
  ];
  const quiz = `<title>แบบทดสอบหลังเรียน</title>
    <div class="problems-wrapper">
      <div class="problem">
        <p>ข้อใดเปรียบเทียบขนาดของเมล็ดโดยเรียงลำดับจากเมล็ดเล็กไปหาเมล็ดใหญ่ถูกต้อง</p>
        <fieldset>${choices.map((choice, i) => `<label><input type="radio" name="seeds" id="seed-${i}">${choice}</label>`).join('')}</fieldset>
        <button class="submit" onclick="window.__submitted = 1">Submit</button>
      </div>
    </div>`;
  const accepted = await runQuiz('TSUPT00014', quiz);
  assert.deepStrictEqual(accepted.checked, ['seed-1'], accepted.logs.join('\n'));
  assert.strictEqual(accepted.complete, true);
  const unconfirmed = await runQuiz('TSUPT00014', quiz, { acknowledge: false });
  assert.strictEqual(unconfirmed.submitted, 1);
  assert.strictEqual(unconfirmed.complete, false);
  assert.ok(unconfirmed.logs.some(message => message.includes('ยังยืนยันการส่งคำตอบจากระบบไม่ได้')));
});
