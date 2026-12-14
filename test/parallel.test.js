const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const Worker = require('../worker');
const { startCourseServer } = require('./fixtures/course/server');

test('parallel uses three tabs in one session, closes helpers and checks progress once', async t => {
  const section = 'Unit 1 : Entertainment';
  const courseCode = 'TSUGE00152';
  const server = await startCourseServer({
    courseCode, courseName: 'English', outline: [section],
    units: [
      { id: 'movies', type: 'quiz', section, title: 'Quiz : Unit 1 : Chapter 1', problems: [
        { id: 'q1', stem: 'A second film made to continue the story started in the first',
          choices: ['animated', 'star', 'sequel', 'stuntman'], answer: 2 }
      ] },
      { id: 'notes', type: 'doc', section, title: 'Sheet : Movies', docText: 'Vocabulary' },
      { id: 'movie', type: 'video', section, title: 'Video : Movies', clip: 'clip180s.webm' }
    ]
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(async () => {
    await browser.close();
    await server.close();
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(server.homeUrl);
  await page.evaluate(() => document.cookie = 'session=shared; path=/');
  const visited = new Map();
  context.on('request', req => {
    if (req.isNavigationRequest() && req.url().includes('type@vertical') && !req.frame().parentFrame()) {
      visited.set(req.frame().page(), req.headerValue('cookie'));
    }
  });
  const logs = [];
  const summaries = [];
  const worker = new Worker('test', { courseCode, speedMode: 'parallel', onProgress: s => summaries.push(s) },
    (_, msg) => logs.push(msg));
  worker.page = page;
  worker.browserContext = context;
  assert.equal(await worker.outlineFirst(), true);
  assert.equal(visited.size, 3, logs.join('\n'));
  for (const cookie of visited.values()) assert.match(await cookie, /session=shared/);
  for (const label of ['แบบฝึก', 'เอกสาร', 'วิดีโอ']) {
    assert.ok(logs.some(msg => msg.startsWith('[' + label + '] เปิด ')));
  }
  assert.deepEqual(context.pages(), [page]);
  assert.equal(summaries.length, 1);
  assert.equal(server.state.attempts.q1, 1);
  assert.equal(server.progressData().completion, 100, logs.join('\n'));
});

test('parallel respects selected modes, skips duplicates, and propagates pause and stop', async t => {
  const worker = new Worker('profile', { speedMode: 'parallel', modes: 'quiz,doc' });
  const page = () => ({
    url: () => 'https://example.org/home',
    isClosed: () => false,
    close: async () => { closed++; }
  });
  let closed = 0;
  worker.page = page();
  worker.browserContext = {newPage: async () => page()};
  const items = ['Quiz', 'Sheet', 'Video', 'Quiz', 'Sheet'].map((name, i) => ({
    name, href: 'https://example.org/' + (i === 3 ? 0 : i)
  }));
  worker.openCourseOutline = async () => ({items});
  const children = [];
  let bothStarted;
  const started = new Promise(resolve => { bothStarted = resolve; });
  t.mock.method(Worker.prototype, 'workOutlineItem', async function () {
    children.push(this);
    if (children.length === 2) bothStarted();
    await started;
  });
  worker.pause();
  const run = worker.runParallelTabs();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(children.length, 0);
  worker.resume();
  await started;
  worker.shouldStop = true;
  await run;
  assert.deepEqual(children.map(child => [...child.modes]), [['quiz'], ['doc']]);
  assert.ok(children.every(child => child.shouldStop));
  assert.equal(closed, 1);
});
