const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const AutomationWorker = require('../worker');

const launchOpts = { headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) };

const simulatedPlayback = `
  window.played = [];
  for (const video of document.querySelectorAll('video')) {
    let position = 0;
    let paused = true;
    Object.defineProperties(video, {
      currentTime: { get: () => position, set: () => { throw new Error('unexpected seek'); } },
      paused: { get: () => paused },
      ended: { get: () => position >= 3 }
    });
    video.play = async () => {
      if (!paused) return;
      paused = false;
      window.played.push('start:' + video.id);
      const timer = setInterval(() => {
        position++;
        if (video.ended) {
          clearInterval(timer);
          window.played.push('end:' + video.id);
        }
      }, 80);
    };
  }
`;

async function setup(t, html) {
  const browser = await chromium.launch(launchOpts);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(html);
  const worker = new AutomationWorker('video', { speedMode: 'turbo', modes: 'video' });
  worker.page = page;
  return { worker, page };
}

test('plays two videos in the same unit through to the end in order', async t => {
  const { worker, page } = await setup(t, `
    <video id="first" width="250" height="140"></video>
    <video id="second" width="250" height="140"></video>
    <script>${simulatedPlayback}</script>`);
  assert.equal(await worker.handleVideo(), true);
  assert.deepEqual(await page.evaluate(() => window.played), [
    'start:first', 'end:first', 'start:second', 'end:second'
  ]);
});

test('leaves the first video tab pending and still plays the second video tab', async t => {
  const { worker, page } = await setup(t, `
    <nav class="sequence-navigation">
      <div role="tablist">
        <button role="tab" aria-selected="true">First video</button>
        <button role="tab" aria-selected="false">Second video</button>
      </div>
      <button class="next-button">Next</button>
    </nav>
    <video id="first" width="250" height="140"></video>
    <video id="second" width="250" height="140" hidden></video>
    <script>
      ${simulatedPlayback}
      document.querySelector('#first').play = async () => {};
      const tabs = [...document.querySelectorAll('[role=tab]')];
      document.querySelector('.next-button').onclick = () => tabs[1].click();
      tabs[1].onclick = () => {
        tabs[0].setAttribute('aria-selected', 'false');
        tabs[1].setAttribute('aria-selected', 'true');
        document.querySelector('#first').hidden = true;
        document.querySelector('#second').hidden = false;
      };
    </script>`);
  worker.sleep = async () => new Promise(resolve => setTimeout(resolve, 12));
  const result = await worker.workSequence();
  assert.deepEqual(result.outcomes, ['video-incomplete', 'video']);
  assert.deepEqual(await page.evaluate(() => window.played), ['start:second', 'end:second']);
});

test('plays a YouTube iframe separately from native video in the same unit', async t => {
  const { worker, page } = await setup(t, '<video id="native" width="250" height="140"></video><script>' + simulatedPlayback + '</script>');
  await page.route('https://www.youtube.com/embed/test-clip', route => route.fulfill({
    contentType: 'text/html',
    body: '<video id="embedded" width="250" height="140"></video><script>' + simulatedPlayback + '</script>'
  }));
  await page.evaluate(() => new Promise(resolve => {
    const frame = document.createElement('iframe');
    frame.src = 'https://www.youtube.com/embed/test-clip';
    frame.onload = resolve;
    document.body.append(frame);
  }));
  assert.equal(await worker.handleVideo(), true);
  const embed = page.frame({ url: /youtube\.com/ });
  assert.deepEqual(await page.evaluate(() => window.played), ['start:native', 'end:native']);
  assert.deepEqual(await embed.evaluate(() => window.played), ['start:embedded', 'end:embedded']);
});
