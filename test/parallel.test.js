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
      { id: 'movie', type: 'video', section, title: 'Video : Movies', clip: 'clip40s.webm' }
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
  const steps = [];
  const worker = new Worker('test', { courseCode, speedMode: 'parallel', onProgress: s => summaries.push(s) },
    (_, msg) => logs.push(msg), (_, status) => steps.push(status.step));
  worker.page = page;
  worker.browserContext = context;
  assert.equal(await worker.outlineFirst(), true);
  assert.equal(visited.size, 3, logs.join('\n'));
  for (const cookie of visited.values()) assert.match(await cookie, /session=shared/);
  for (const label of ['แบบฝึก', 'เอกสาร', 'วิดีโอ']) {
    assert.ok(logs.some(msg => msg.startsWith('[' + label + '] เปิด ')));
  }
  assert.deepEqual(context.pages(), [page]);
  assert.equal(page.url(), server.progressUrl);
  assert.equal(summaries.length, 1);
  assert.ok(steps.includes('Progress 0% (0/3)'));
  assert.ok(steps.includes('Parallel แบบฝึก 0/1 working | เอกสาร 0/1 working | วิดีโอ 0/1 working'));
  assert.ok(steps.includes('Parallel แบบฝึก 1/1 done | เอกสาร 1/1 done | วิดีโอ 1/1 done'));
  assert.ok(steps.indexOf('Parallel closed') > steps.indexOf('Parallel แบบฝึก 1/1 done | เอกสาร 1/1 done | วิดีโอ 1/1 done'));
  assert.ok(steps.includes('Progress 100% (3/3)'));
  assert.equal(server.state.attempts.q1, 1, logs.join('\n'));
  assert.ok(logs.some(msg => msg.includes('ตามจุดที่ตัวเล่นใช้บันทึกความคืบหน้า')), logs.join('\n'));
  assert.equal(server.state.completeReports.movie, 1, logs.join('\n'));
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
    return { handoffs: [] };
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

test('TSUGE000271 opens three tabs when only quizzes have recognizable titles', async t => {
  const section = 'บทที่ 1 :การเป็นผู้ประกอบการ';
  const courseCode = 'TSUGE000271';
  const server = await startCourseServer({
    courseCode, courseName: 'การเป็นผู้ประกอบการ', outline: ['แนะนำวิชา', section],
    units: [
      { id: 'pre', type: 'quiz', section: 'แนะนำวิชา', title: 'แบบทดสอบก่อนเรียน (Pre-Test)', pretest: true,
        problems: [{ id: 'q1', stem: 'ขั้นตอนแรกของแนวคิด Design Thinking เริ่มต้นด้วย', choices: ['A', 'B'], answer: 0 }] },
      { id: 'notes', type: 'doc', section, title: '1.1 การเป็นผู้ประกอบการ', docText: 'Business' },
      { id: 'movie', type: 'video', section, title: '1.2ประเมินความเป็นผู้ประกอบการในตัวเอง', clip: 'clip180s.webm' }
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
  const logs = [];
  const worker = new Worker('test', { courseCode, speedMode: 'parallel' }, (_, msg) => logs.push(msg));
  worker.browserContext = context;
  worker.page = page;
  let tabsAtQuiz = 0;
  context.on('request', req => {
    if (req.url().includes('type@vertical+block@pre')) tabsAtQuiz = context.pages().length;
  });
  await worker.outlineFirst();
  assert.equal(tabsAtQuiz, 3, logs.join('\n'));
  assert.ok(logs.some(msg => msg.includes('ส่งต่อให้แท็บวิดีโอ')), logs.join('\n'));
  assert.ok(logs.some(msg => msg.includes('ส่งต่อให้แท็บเอกสาร')), logs.join('\n'));
  assert.equal(server.state.attempts.q1, 1, logs.join('\n'));
  assert.equal(server.progressData().completion, 100, logs.join('\n'));
  assert.deepEqual(context.pages(), [page]);
  assert.equal(page.url(), server.progressUrl);
});

test('profile percentage follows confirmed course items while a topic changes tabs', async t => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const steps = [];
  const worker = new Worker('profile', {speedMode: 'parallel'}, () => {}, (_, status) => steps.push(status.step));
  const page = () => ({
    url: () => 'https://example.org/home', isClosed: () => false,
    close: async () => {}, goto: async () => {}
  });
  worker.page = page();
  worker.browserContext = {newPage: async () => page()};
  const items = ['Quiz', 'Intro', 'Video', 'Sheet'].map((name, i) => ({
    name, href: 'https://example.org/' + i, done: i === 3
  }));
  t.mock.method(Worker.prototype, 'openCourseOutline', async () => ({items}));
  t.mock.method(Worker.prototype, 'workOutlineItem', async function (item) {
    if (item.name === 'Intro' && this.modes.has('video')) return {scanned: true, kinds: new Set(['doc']), handoffs: [{kind: 'doc', href: item.href, index: 0}]};
    if (item.name === 'Quiz') {
      item.done = true;
      now = 21000;
    }
    return {scanned: !item.courseHref, kinds: new Set(this.modes), handoffs: []};
  });
  let rounds = 0;
  worker.onOutline = () => { if (++rounds === 7) worker.shouldStop = true; };
  worker.sleep = async () => {};
  await worker.outlineFirst();
  assert.equal(rounds, 7);
  const updates = steps.filter(step => step.startsWith('Progress '));
  assert.equal(updates[0], 'Progress 25% (1/4)');
  assert.ok(updates.length >= 2 + worker.outlineMaxPasses);
  assert.ok(updates.slice(1).every(step => step === 'Progress 50% (2/4)'));
  assert.ok(steps.includes('Parallel retrying'));
  assert.ok(!steps.includes('Parallel closed'));
  assert.ok(steps.includes('Parallel แบบฝึก 1/1 done | เอกสาร 0/1 pending | วิดีโอ 0/1 pending'), steps.join('\n'));
});

test('mixed video and document hand back the exact vertical and keep tabs for an unchecked retry', async t => {
  const section = 'บทที่ 1';
  const courseCode = 'TSUGE000271';
  const server = await startCourseServer({
    courseCode, courseName: 'Parallel', outline: [section],
    units: [
      {id: 'intro', type: 'doc', section, title: '1.1 บทนำ', completeAfter: 2},
      {id: 'green', seq: 'mixed', type: 'video', section, title: '1.2 Video', clip: 'clip180s.webm', complete: true},
      {id: 'file-first', seq: 'mixed', type: 'doc', section, title: 'เอกสารแรก'},
      {id: 'clip', seq: 'mixed', type: 'video', section, title: 'วิดีโอต่อ', clip: 'clip180s.webm'},
      {id: 'file', seq: 'mixed', type: 'doc', section, title: 'เอกสาร', docText: 'Notes'}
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
  const logs = [];
  const tabsAtCheck = [];
  const worker = new Worker('mixed', {
    courseCode, speedMode: 'parallel',
    onOutline: () => tabsAtCheck.push(context.pages().length)
  }, (_, msg) => logs.push(msg));
  worker.browserContext = context;
  worker.page = page;
  await worker.outlineFirst();
  assert.equal(server.progressData().completion, 100, logs.join('\n'));
  assert.ok(tabsAtCheck.length, logs.join('\n'));
  assert.ok(tabsAtCheck.every(count => count === 3), logs.join('\n'));
  assert.equal(server.state.completeReports.intro, 2, logs.join('\n'));
  assert.ok(logs.some(msg => msg.includes('[วิดีโอ] ส่งต่อให้แท็บเอกสาร › 1.2')), logs.join('\n'));
  assert.equal(server.state.completeReports.clip, 1);
  assert.equal(server.state.completeReports.file, 1);
  assert.equal(server.state.complete['file-first'], true);
  assert.equal(server.state.completeReports.green, undefined);
  assert.deepEqual(context.pages(), [page]);
  assert.equal(page.url(), server.progressUrl);
});

for (const readings of [[99, 99, 99, 99, 100], [null, null, null], [99, 100]]) {
  test('parallel verifies Progress before closing helpers ' + JSON.stringify(readings), async () => {
    const outlineUrl = 'https://example.test/home';
    const progressUrl = 'https://example.test/progress';
    let url = outlineUrl;
    let checks = 0;
    const events = [];
    const worker = new Worker('verify', { speedMode: 'parallel' },
      (_, msg) => events.push(msg), (_, status) => events.push(status.step));
    const page = worker.page = {
      url: () => url, goto: async dest => { url = dest; },
      reload: async () => {}, bringToFront: async () => {}
    };
    const closedAt = [];
    const helper = () => ({
      close: async () => { closedAt.push(readings[checks - 1]); },
      isClosed: () => closedAt.length === 2
    });
    worker.runParallelTabs = async () => ({
      readable: true, open: [], pages: [page, helper(), helper()], outlineUrl
    });
    worker.sleep = async () => {
      if (checks === readings.length) worker.shouldStop = true;
    };
    worker.openProgressPage = async () => {
      url = progressUrl;
      const completion = readings[checks++];
      return completion === null ? null : { completion, rows: [] };
    };
    await worker.outlineFirst();
    const verified = readings.includes(100);
    assert.equal(checks, readings.length);
    assert.deepEqual(closedAt, verified ? [100, 100] : []);
    assert.equal(url, progressUrl);
    assert.equal(worker.status, verified ? 'completed' : 'running');
    assert.equal(events.at(-1), verified ? 'Parallel closed' : 'Parallel progress');
  });
}

test('Parallel skips checked videos even when the Course row is still unchecked', async () => {
  const worker = new Worker('retry', { speedMode: 'parallel', modes: 'video' });
  worker.page = { url: () => 'https://example.test/block-v1:course+type@sequential+block@topic' };
  worker.getSequencePosition = async () => ({
    known: true, activeIndex: 0, tabs: [{ index: 0, done: true }, { index: 1, done: true }], total: 2
  });
  worker.processCurrentUnit = async () => assert.fail('a checked video must not be played');
  const result = await worker.workParallelSequence({}, true);
  assert.deepEqual(result.outcomes, []);
  assert.equal(result.scanned, false);
});

test('Parallel does not play the first video while the unit checklist is unavailable', async () => {
  const worker = new Worker('loading', { speedMode: 'parallel', modes: 'video' });
  worker.page = { url: () => 'https://example.test/block-v1:course+type@sequential+block@topic' };
  worker.getSequencePosition = async () => ({ known: false, tabs: [] });
  worker.sleep = async () => {};
  worker.processCurrentUnit = async () => assert.fail('a video without a readable checklist must not be played blindly');
  assert.deepEqual((await worker.workParallelSequence({}, true)).outcomes, []);
});

test('parallel keeps working on an unchecked document after the former five-pass limit', async t => {
  const worker = new Worker('retry-doc', { speedMode: 'parallel', modes: 'doc,video' });
  const makePage = () => {
    let url = 'https://example.test/home';
    return {
      url: () => url, isClosed: () => false, goto: async dest => { url = dest; },
      bringToFront: async () => {}, close: async () => {}
    };
  };
  worker.page = makePage();
  worker.browserContext = { newPage: async () => makePage() };
  worker.sleep = async () => {};
  let visits = 0;
  const sheet = { name: 'Sheet', href: 'https://example.test/sheet', done: false };
  const video = { name: 'Video', href: 'https://example.test/video', done: true };
  t.mock.method(Worker.prototype, 'openCourseOutline', async () => ({ items: [{ ...sheet }, video] }));
  t.mock.method(Worker.prototype, 'workOutlineItem', async function (item) {
    assert.equal(item.href, sheet.href);
    sheet.done = ++visits === 7;
    return { scanned: true, kinds: new Set(['doc']), handoffs: [] };
  });
  const sweep = await worker.runParallelTabs();
  assert.equal(visits, 7);
  assert.deepEqual(sweep.open, []);
});

test('parallel uses verified Next when a document tab cannot be opened directly', async () => {
  const worker = new Worker('next-doc', { speedMode: 'parallel', modes: 'doc' });
  let active = 0;
  const tabs = [{ index: 0, done: true }, { index: 1, done: false }];
  worker.page = { url: () => 'https://example.test/course' };
  worker.getSequencePosition = async () => ({
    known: true, activeIndex: active, total: tabs.length, tabs, isLast: active === 1
  });
  worker.clickSequenceTab = async () => false;
  const nextCalls = [];
  worker.advanceNextUnit = async index => {
    nextCalls.push(index);
    if (index !== undefined) active = index;
    return true;
  };
  worker.processCurrentUnit = async () => {
    assert.equal(active, 1);
    worker.lastUnitOutcome = 'doc';
  };
  const result = await worker.workParallelSequence({}, true);
  assert.deepEqual(nextCalls, [1, undefined]);
  assert.deepEqual(result.outcomes, ['doc']);
});

for (const failure of ['stalled', 'video-incomplete', 'TimeoutError']) {
  test('Parallel rechecks Course after ' + failure + ' without restarting its sibling', async t => {
    const outlineUrl = 'https://example.test/home';
    const worker = new Worker('stalled', { speedMode: 'parallel', modes: 'doc,video', parallelIdleMs: 30 });
    const pages = [];
    const makePage = () => {
      let closed = false;
      let url = outlineUrl;
      const page = {
        url: () => url, isClosed: () => closed,
        goto: async dest => { url = dest; },
        close: async () => { closed = true; }
      };
      pages.push(page);
      return page;
    };
    worker.page = makePage();
    worker.browserContext = { newPage: async () => makePage() };
    const items = [
      { name: 'Sheet', href: 'https://example.test/sheet', done: false },
      { name: 'Video', href: 'https://example.test/video', done: false }
    ];
    const visits = [];
    const refreshes = [];
    t.mock.method(Worker.prototype, 'openCourseOutline', async function () {
      refreshes.push(this.page);
      return { items };
    });
    t.mock.method(Worker.prototype, 'workOutlineItem', async function (item) {
      visits.push([item.name, this.page]);
      if (item.name === 'Video' && visits.filter(([name]) => name === 'Video').length === 1) {
        if (failure === 'stalled') return new Promise(() => {});
        if (failure === 'TimeoutError') throw Object.assign(new Error('page timeout'), { name: failure });
        return { outcomes: ['video-incomplete'], handoffs: [] };
      }
      if (item.name === 'Video') assert.ok(refreshes.includes(this.page));
      item.done = true;
      return { handoffs: [] };
    });
    const sweep = await worker.runParallelTabs();
    assert.deepEqual(sweep.open, []);
    const recoveredPage = failure === 'stalled' ? pages[2] : pages[1];
    assert.deepEqual(visits, [['Sheet', pages[0]], ['Video', pages[1]], ['Video', recoveredPage]]);
    assert.equal(pages[0].isClosed(), false);
    assert.equal(pages[1].isClosed(), failure === 'stalled');
    assert.deepEqual(sweep.pages, [pages[0], recoveredPage]);
  });
}

test('quiz and document tabs recheck their own unfinished work while the video tab is busy', async t => {
  const worker = new Worker('independent-recheck', { speedMode: 'parallel', parallelIdleMs: 300 });
  const makePage = () => ({
    url: () => 'https://example.test/home', isClosed: () => false,
    goto: async () => {}, close: async () => {}
  });
  worker.page = makePage();
  worker.browserContext = { newPage: async () => makePage() };
  const items = ['Quiz', 'Sheet', 'Video'].map(name => ({
    name, href: 'https://example.test/' + name, done: false
  }));
  const visits = [];
  let releaseVideo;
  const waitingForRechecks = new Promise(resolve => { releaseVideo = resolve; });
  t.mock.method(Worker.prototype, 'openCourseOutline', async () => ({ items }));
  t.mock.method(Worker.prototype, 'workOutlineItem', async function (item, options) {
    visits.push([item.name, !!options.retry]);
    const row = items.find(candidate => candidate.href === item.href);
    if (item.name === 'Video') {
      await waitingForRechecks;
      row.done = true;
    } else if (options.retry) {
      row.done = true;
      if (items[0].done && items[1].done) releaseVideo();
    }
    return { handoffs: [] };
  });
  const passes = [];
  worker.onOutline = snapshot => passes.push(snapshot.pass);
  const sweep = await worker.runParallelTabs();
  assert.deepEqual(sweep.open, []);
  assert.deepEqual(passes, [1]);
  assert.deepEqual(visits.filter(([name]) => name === 'Quiz'), [['Quiz', false], ['Quiz', true]]);
  assert.deepEqual(visits.filter(([name]) => name === 'Sheet'), [['Sheet', false], ['Sheet', true]]);
  assert.deepEqual(visits.filter(([name]) => name === 'Video'), [['Video', false]]);
});

test('an idle document tab switches from waiting to done while the video still plays', async t => {
  const statuses = [];
  const worker = new Worker('tab-status', { speedMode: 'parallel', modes: 'doc,video' },
    () => {}, (_, status) => statuses.push(status.step));
  const makePage = () => ({
    url: () => 'https://example.test/home', isClosed: () => false,
    goto: async () => {}, close: async () => {}
  });
  worker.page = makePage();
  worker.browserContext = { newPage: async () => makePage() };
  const video = { name: 'Video', href: 'https://example.test/video', done: false };
  t.mock.method(Worker.prototype, 'openCourseOutline', async () => ({ items: [video] }));
  t.mock.method(Worker.prototype, 'workOutlineItem', async function (item, { onKinds }) {
    assert.ok(statuses.some(step => step.includes('เอกสาร 0/0 waiting')));
    onKinds(new Set(['video']));
    assert.ok(statuses.some(step => step.includes('เอกสาร 0/0 done | วิดีโอ 0/1 working')));
    assert.equal(video.done, false);
    video.done = true;
    return { scanned: true, kinds: new Set(['video']), handoffs: [] };
  });
  const sweep = await worker.runParallelTabs();
  assert.deepEqual(sweep.open, []);
  assert.ok(statuses.some(step => step.includes('วิดีโอ 0/1 checking')));
});
