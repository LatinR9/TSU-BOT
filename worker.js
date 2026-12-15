// C:\Users\acer\.gemini\antigravity\scratch\elearn_bot\worker.js
const { chromium } = require('playwright');
const path = require('path');
const dbManager = require('./db_manager');

const USER_DATA_DIR = path.join(__dirname, 'user_profile');

// Runs inside the quiz frame (serialized by Playwright): must not reference anything outside itself.
// One entry per problem block; `slots` are its answer inputs in page order (radio group, checkbox
// group, <select>, text input). Block titles ("problem", "Dropdown", ...) are never question text.
function collectQuizResponses() {
  const clean = s => String(s || '').replace(/[\u200b-\u200d\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim();
  const textOf = el => clean(el ? (el.innerText || el.textContent) : '');
  const BOILERPLATE = /^(?:question\s*\d+|ข้อ(?:ที่)?\s*\d+|problem|text input|multiple choice|dropdown|checkbox(?:es)?|numerical input|explanation|review|show answer|submit|save|reset|bookmark this page|select an option|ส่งคำตอบ|ส่ง|ตรวจคำตอบ|graded|ungraded|unanswered|correct|incorrect|\(?\d{1,2}\)?|\(?\d+(?:\.\d+)?\s*(?:\/\s*\d+(?:\.\d+)?\s*)?points?.*|.*\bpoints? possible\b.*|some problems have options.*|you have used .*|answer received.*|your answer has been receive.*)$/i;
  const outermost = list => list.filter(el => !list.some(o => o !== el && o.contains(el)));
  const labelFor = el => {
    let label = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
    if (!label) label = el.closest('label');
    return label;
  };

  let problems = outermost(Array.from(document.querySelectorAll('.problems-wrapper, .xblock-student_view[data-block-type="problem"], div[data-block-type="problem"], .problem, .que')));
  if (problems.length === 0) {
    problems = outermost(Array.from(document.querySelectorAll('fieldset, .choicegroup'))
      .filter(g => g.querySelector('input[type="radio"], input[type="checkbox"], select, input[type="text"]')));
  }

  return problems.map((p, pi) => {
    p.setAttribute('data-tsubot-p', String(pi));
    const header = textOf(p.querySelector('.problem-header'));
    let responses = outermost(Array.from(p.querySelectorAll('.wrapper-problem-response')));
    if (responses.length === 0) responses = [p];

    const slots = [];
    const optionTexts = new Set();
    const respOut = responses.map((r, ri) => {
      const key = `${pi}-${ri}`;
      r.setAttribute('data-tsubot-r', key);
      const groups = new Map();
      const slotIdx = [];
      const labelTexts = [];
      r.querySelectorAll('input, select, textarea').forEach(el => {
        const type = (el.getAttribute('type') || '').toLowerCase();
        if (el.tagName === 'SELECT') {
          if (el.disabled) return;
          const opts = Array.from(el.options).filter(o => o.value !== '' && !/^select an option|^เลือก/i.test(clean(o.textContent)));
          const si = slots.length;
          el.setAttribute('data-tsubot-slot', `${pi}-${si}`);
          slots.push({ si, id: `${pi}-${si}`, kind: 'select', rkey: key, choices: opts.map(o => clean(o.textContent)), values: opts.map(o => o.value) });
          opts.forEach(o => optionTexts.add(clean(o.textContent)));
          slotIdx.push(si);
          const l = labelFor(el);
          if (l) labelTexts.push(textOf(l));
        } else if (type === 'radio' || type === 'checkbox') {
          const gk = `${type}:${el.name || key}`;
          let slot = groups.get(gk);
          if (!slot) {
            slot = { si: slots.length, id: `${pi}-${slots.length}`, kind: type === 'radio' ? 'choice' : 'checkbox', rkey: key, choices: [], values: [] };
            groups.set(gk, slot);
            slots.push(slot);
            slotIdx.push(slot.si);
          }
          el.setAttribute('data-tsubot-slot', `${pi}-${slot.si}`);
          el.setAttribute('data-tsubot-c', String(slot.choices.length));
          let t = textOf(labelFor(el));
          if (!t) t = clean(el.getAttribute('aria-label'));
          if (!t && el.parentElement) t = textOf(el.parentElement);
          slot.choices.push(t);
          slot.values.push(el.value);
          optionTexts.add(t);
        } else if (el.tagName === 'TEXTAREA' || type === 'text' || type === '') {
          if (el.disabled) return;
          const si = slots.length;
          el.setAttribute('data-tsubot-slot', `${pi}-${si}`);
          slots.push({ si, id: `${pi}-${si}`, kind: 'text', rkey: key });
          slotIdx.push(si);
          const l = labelFor(el);
          if (l) labelTexts.push(textOf(l));
          if (el.getAttribute('aria-label')) labelTexts.push(clean(el.getAttribute('aria-label')));
        }
      });
      for (const { choices } of groups.values()) {
        optionTexts.add(clean(choices.join('')));
        optionTexts.add(clean(choices.join(' ')));
      }
      return { key, slotIdx, labelTexts, el: r };
    });

    const usable = t => t.length > 1 && t !== header && !BOILERPLATE.test(t) && !optionTexts.has(t);
    const linesOf = el => String(el.innerText || el.textContent || '').split('\n').map(clean).filter(usable);
    const uniq = list => list.filter((t, i) => list.indexOf(t) === i);
    const body = p.querySelector('.problem') || p;

    const responsesOut = respOut.map(({ key, slotIdx, labelTexts, el: r }) => {
      const texts = [];
      r.querySelectorAll('legend, .response-fieldset-legend, .question-title, .qtext').forEach(el => texts.push(textOf(el)));
      texts.push(...labelTexts);
      // Stem written as plain <p> before the response inside the problem.
      for (let node = r; node && node !== p; node = node.parentElement) {
        const found = [];
        let blocked = false;
        for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
          if (sib.matches('.wrapper-problem-response') || sib.querySelector('.wrapper-problem-response')) { blocked = true; break; }
          if (sib.matches('.problem-header, .problem-progress, script, style, .sr, .sr-only')) continue;
          const t = textOf(sib);
          if (t) found.unshift(t);
        }
        texts.push(...found);
        if (found.length || blocked) break;
      }
      texts.push(...linesOf(r));
      return { key, slotIdx, lines: uniq(texts.filter(usable)) };
    });

    const lines = uniq(linesOf(body));
    return { pi, header, lines, slots, responses: responsesOut };
  });
}

// Runs inside the page (passed to evaluate). Returns why a problem must not be answered again
// ('' = still open). A problem counts as done once it was submitted at all — graded correct,
// graded wrong/partial, or out of attempts — so the bot never resubmits an answered question.
// Open edX prints the WEIGHT as "0/1 point (graded)" / "1/1 point (graded)" before any submit;
// that is not a grade. Only grader status, used attempts, or a received-answer notice count.
function problemDoneReason(el) {
  const text = el.innerText || '';
  // Only real grader marks — not a hollow check-circle, not .status.unanswered, not problem-progress weight.
  if (el.querySelector('.status.correct, .message.correct, .indicator-container .correct, span.status.correct')) {
    return 'มีเครื่องหมายถูกต้อง (Correct / ติ๊กเขียว)';
  }
  if (el.querySelector('.status.incorrect, .status.partially-correct, .message.incorrect, .indicator-container .incorrect, .partially-correct, span.status.incorrect')) {
    return 'ส่งคำตอบไปแล้ว (ตรวจแล้ว) — ไม่ส่งซ้ำ';
  }
  const used = text.match(/used\s*(\d+)\s*of\s*(\d+)\s*attempts?/i);
  if (used && parseInt(used[1], 10) >= 1) {
    return used[1] === used[2] ? `ใช้โควตาส่งคำตอบครบแล้ว (${used[0]})` : `ส่งคำตอบไปแล้ว (${used[0]}) — ไม่ส่งซ้ำ`;
  }
  if (/Your answer has been receive|คำตอบของคุณถูกบันทึกแล้ว/i.test(text)) return 'ส่งคำตอบเรียบร้อยแล้ว';
  const inputs = Array.from(el.querySelectorAll('input:not([type="hidden"]), select, textarea'));
  if (inputs.length && inputs.every(i => i.disabled)) {
    return 'ช่องตอบถูกล็อกแล้ว (ส่งไปแล้ว) — ไม่ส่งซ้ำ';
  }
  return '';
}

// Runs inside the Progress page (learning MFE progress tab). Reads the "Course completion"
// donut and every graded subsection row ("Pre Test 0/30", "Quiz : Unit 1 : Chapter 3 17/19").
function parseProgressPage() {
  const clean = s => String(s || '').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  const SCORE = /^(\d+(?:\.\d+)?)\s*(?:\/|of|จาก)\s*(\d+(?:\.\d+)?)$/i;
  const out = { completion: null, rows: [] };

  const donut = Array.from(document.querySelectorAll('.donut-chart-number, .donut-chart text, [class*="donut"] text, [class*="completion"] [class*="number"]'))
    .map(el => clean(el.textContent)).find(t => /\d+\s*%?$/.test(t) && /\d/.test(t));
  if (donut) out.completion = parseFloat(donut);
  if (out.completion === null) {
    const m = clean(document.body.innerText).match(/(\d{1,3}(?:\.\d+)?)\s*%\s*(?:completed?|เสร็จสิ้น|สำเร็จ|เรียนแล้ว)/i);
    if (m) out.completion = parseFloat(m[1]);
  }

  const seen = new Set();
  const push = (section, name, link, scoreText) => {
    const m = clean(scoreText).match(SCORE);
    if (!m || !name) return;
    const href = link ? link.href : '';
    // Identity is section + title + href. TSUGE000111 names every chapter quiz
    // "แบบทดสอบหลังบทเรียน" — title alone would collapse them into one row.
    const key = `${section}|${name}|${href}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.rows.push({ section, name, href, hrefAttr: link ? link.getAttribute('href') : '', earned: parseFloat(m[1]), possible: parseFloat(m[2]) });
  };

  for (const tr of document.querySelectorAll('tr')) {
    const cells = tr.querySelectorAll('td, th');
    if (cells.length < 2) continue;
    const link = tr.querySelector('a[href]');
    const name = clean(link ? link.textContent : cells[0].innerText.split('\n')[0]);
    const table = tr.closest('table');
    const th = table && table.querySelector('thead th');
    push(th ? clean(th.textContent) : '', name, link, cells[cells.length - 1].innerText);
  }
  if (!out.rows.length) {
    // Non-table layouts: a subsection link whose row ends with the score.
    for (const link of document.querySelectorAll('main a[href], #main-content a[href], a[href*="block-v1:"], a[href*="jump_to"]')) {
      const row = link.closest('li, [role="row"], .row, [class*="row"]');
      if (!row) continue;
      const lines = row.innerText.split('\n').map(clean).filter(Boolean);
      push('', clean(link.textContent), link, lines[lines.length - 1] || '');
    }
  }
  return out;
}

// Runs on the Course tab (course home outline). Every subsection/unit link with its check icon:
// done true = filled check (fas / text-success / ", Completed"), false = hollow grey check-circle
// (far / text-gray / ", Incomplete") or a content-type icon (play/file/pencil) with no filled check,
// null = icon state unreadable. TSU identity courses (อัตลักษณ์) name items แบบฝึก / แบบทดสอบ /
// Pre Test without the Language-course "Quiz :" prefix, and may use LMS courseware / jump_to_id /
// type@vertical hrefs rather than only type@sequential.
function parseCourseOutline() {
  const clean = s => String(s || '').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  const strip = s => clean(s)
    .replace(/,\s*(?:in)?complete(?:d)?(?:\s+(?:section|assignment|subsection|unit))?\s*$/i, '')
    .replace(/,\s*(?:ยังไม่(?:ได้)?(?:เสร็จ|สมบูรณ์|เรียน)|เสร็จ(?:สิ้น|สมบูรณ์)?|ไม่สมบูรณ์).*$/u, '')
    .replace(/\(\s*\d+\s*questions?\s*\)\s*$/i, '')
    .trim();
  const waiting = !!document.querySelector('.spinner, [role="status"], .loading, [class*="skeleton"]');
  const roots = Array.from(document.querySelectorAll(
    '#courseHome-outline, #course-outline-block-tree, #course-outline, .course-outline, ol.outline-sections, ol.block-tree, [id*="course-outline"], [class*="course-outline"], .accordion.block-tree'
  )).filter(r => !r.closest('aside, .course-outline-sidebar, .sequence-navigation, nav.course-tabs-navigation'))
    .filter((r, i, all) => !all.some(o => o !== r && o.contains(r)));
  // Without a real outline container, do not scrape "Resume course" / random unit links — that is
  // not the Course tab outline, and the Progress-driven fallback should take over.
  if (!roots.length) {
    return { items: [], rendered: false, waiting };
  }
  const COURSE_HREF = /type@(?:sequential|vertical|chapter)|jump_to(?:_id)?|\/courseware\/|block-v1:|\/xblock\/|\/learning\/course\/[^/]+\/(?!home(?:[/?#]|$)|progress(?:[/?#]|$)|dates(?:[/?#]|$))/i;
  const SKIP_TEXT = /^(?:resume|start)\s*course$|^(?:เริ่มเรียน|เรียนต่อ)$/i;
  const SKIP_HREF = /\/(?:home|progress|dates|discussion)(?:[/?#]|$)/i;
  let links = roots.flatMap(r => Array.from(r.querySelectorAll('a[href]')))
    .filter(a => COURSE_HREF.test(a.getAttribute('href') || a.href || ''))
    .filter(a => !SKIP_HREF.test(a.getAttribute('href') || a.href || ''))
    .filter(a => !SKIP_TEXT.test(clean(a.innerText || a.textContent)));

  const iconState = icon => {
    const prefix = icon.getAttribute('data-prefix') || '';
    const name = (icon.getAttribute('data-icon') || '').toLowerCase();
    const label = clean([icon.getAttribute('title'), icon.getAttribute('aria-label'), icon.querySelector('title') && icon.querySelector('title').textContent].join(' ')).toLowerCase();
    const cls = String((icon.getAttribute('class') || '') + ' ' + ((icon.parentElement && icon.parentElement.getAttribute('class')) || '')).toLowerCase();
    const blob = `${name} ${cls} ${label}`;
    if (/incomplete|not completed|ยังไม่/.test(label)) return { done: false, how: 'icon title' };
    if (/\bcompleted?\b|เสร็จ/.test(label) && !/incomplete|not completed/.test(label)) return { done: true, how: 'icon title' };
    if (/check/.test(name) && prefix === 'far') return { done: false, how: 'far check-circle' };
    if (/check/.test(name) && prefix === 'fas') return { done: true, how: 'fas check-circle' };
    if (/outline|-o\b/.test(name + ' ' + cls)) return { done: false, how: 'outline icon' };
    if (/text-gray|text-muted|text-light|incomplete/.test(cls)) return { done: false, how: 'grey icon class' };
    // A content-type icon (play / file / pencil / book) is not a completion check — treat as open.
    if (/(?:^|[\s_-])(?:play|video|film|book|file|document|pencil|pen|edit|html|problem|question)(?:$|[\s_-])/.test(blob)
        && !/check/.test(blob)) {
      const iconKind = /(?:^|[\s_-])(?:play|video|film)(?:$|[\s_-])/.test(blob) ? 'video'
        : /(?:^|[\s_-])(?:book|file|document|html)(?:$|[\s_-])/.test(blob) ? 'doc'
        : 'quiz';
      return { done: false, how: 'content-type icon', iconKind };
    }
    if (/text-success|complete/.test(cls) && /check/.test(blob)) return { done: true, how: 'success icon class' };
    if (/text-success/.test(cls) && /check/.test(blob)) return { done: true, how: 'success icon class' };
    // Colour heuristic only for explicit check/complete icons, never for unrelated content icons.
    const m = getComputedStyle(icon).color.match(/(\d+),\s*(\d+),\s*(\d+)/);
    if (m && (/check/.test(blob) || /complete/.test(blob))) {
      const [r, g, b] = m.slice(1).map(Number);
      return Math.max(r, g, b) - Math.min(r, g, b) < 24 && r > 120 ? { done: false, how: 'grey icon colour' } : { done: true, how: 'coloured icon' };
    }
    return null;
  };

  const seen = new Set();
  const items = [];
  for (const a of links) {
    const href = a.href;
    if (!href || seen.has(href)) continue;
    seen.add(href);
    const row = a.closest('li, .outline-item, [class*="subsection"]') || a.parentElement;
    const sr = clean(Array.from(row.querySelectorAll('.sr-only, .sr, .visually-hidden')).map(e => e.textContent).join(' ')).toLowerCase();
    let st = null;
    if (/incomplete|not completed|ยังไม่/.test(sr)) st = { done: false, how: 'sr-only text' };
    else if (/\bcompleted?\b|เสร็จ/.test(sr) && !/incomplete|not completed/.test(sr)) st = { done: true, how: 'sr-only text' };
    const icons = Array.from(row.querySelectorAll('svg, .fa, [class*="fa-"], [class*="pgn__icon"]'));
    let typeIcon = null;
    for (const icon of icons) {
      const s = iconState(icon);
      if (!s) continue;
      if (s.how === 'content-type icon' && !typeIcon) typeIcon = s;
    }
    if (!st) {
      // A completed video/sheet often keeps its type icon (play/file) *and* a filled check.
      // The first SVG is the type glyph — looking only at that would reopen a finished item.
      for (const icon of icons) {
        const s = iconState(icon);
        if (!s) continue;
        if (s.done === true) { st = s; break; }
        if (s.how !== 'content-type icon' && !st) st = s;
      }
      if (!st) st = typeIcon;
    }
    const secLi = row.parentElement && row.parentElement.closest('li, section, .outline-item.section');
    const secTitleEl = secLi && secLi.querySelector('.collapsible-title, .section-title, .section-name, h2, h3, [role="button"], button');
    items.push({
      name: strip(a.innerText || a.textContent),
      section: secTitleEl ? strip((secTitleEl.innerText || secTitleEl.textContent).split('\n').map(clean).filter(Boolean)[0]) : '',
      href,
      hrefAttr: a.getAttribute('href'),
      done: st ? st.done : null,
      how: st ? st.how : 'no icon',
      iconKind: (typeIcon && typeIcon.iconKind) || ''
    });
  }
  return { items, rendered: true, waiting };
}

// Runs in the courseware page: where the active unit sits inside the current sequence nav
// and which tabs in that sequence bar are already green / completed.
function sequencePosition() {
  const inBreadcrumb = el => !!el.closest('[aria-label*="breadcrumb" i], .breadcrumbs, .breadcrumb');
  const nav = Array.from(document.querySelectorAll('.sequence-navigation, .sequence-navigation-tabs, nav[aria-label*="unit" i], nav[aria-label*="sequence" i]'))
    .find(el => !inBreadcrumb(el));
  const root = nav || document;
  const controlSelector = 'button, a, [role="tab"]';
  const unitList = root.matches?.('.sequence-navigation-tabs, [role="tablist"]')
    ? root : root.querySelector('.sequence-navigation-tabs, [role="tablist"]');
  const controls = unitList || nav;
  const isNavigationControl = el => /(?:^|[\s-])(?:previous|next)(?:$|[\s-])/i.test(String(el.className || '')) ||
    /^(?:previous|next)(?:\s+(?:unit|section))?$|^(?:ก่อนหน้า|ถัดไป|บทถัดไป|หน่วยถัดไป)$/i
      .test((el.getAttribute('aria-label') || el.textContent || '').trim());
  const candidates = controls ? [...controls.querySelectorAll(controlSelector)] :
    [...root.querySelectorAll('.sequence-navigation-tabs-nav-item')]
      .map(el => el.matches(controlSelector) ? el : el.querySelector(controlSelector)).filter(Boolean);
  const rawUnits = candidates.filter(el => !isNavigationControl(el) && !inBreadcrumb(el));
  const units = rawUnits.filter(el => !rawUnits.some(other => other !== el && el.contains(other)));
  const isActive = el => el.matches('[aria-current="page"], [aria-current="step"], [aria-current="true"], [aria-selected="true"], .active') ||
    !!el.closest('li.active');
  const unitIndex = units.findIndex(isActive);

  const parseRgb = str => {
    const m = String(str || '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    const a = m[4] === undefined ? 1 : parseFloat(m[4]);
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a };
  };
  const isGreenTone = c => c && c.a > 0.05 && c.g >= 70 && c.g > c.r + 18 && c.g > c.b + 10;
  const isGreenBg = c => c && c.a > 0.05 && ((c.g >= 180 && c.g > c.r + 6 && c.g > c.b + 6) || isGreenTone(c));

  const tabDoneReason = el => {
    if (!el) return '';
    const li = el.closest('li');
    const containers = li ? [el, li] : [el];
    const label = containers.map(c => [
      c.getAttribute('aria-label') || '',
      c.getAttribute('title') || '',
      Array.from(c.querySelectorAll('.sr-only, .sr, .visually-hidden')).map(s => s.textContent || '').join(' ')
    ].join(' ')).join(' ').toLowerCase();
    if (/(?:^|[\s,(])completed?(?:$|[\s,)])|เสร็จสิ้น|ผ่านแล้ว/i.test(label) && !/incomplete|not completed|ยังไม่/i.test(label)) {
      return 'aria-label/ข้อความระบุว่าเสร็จสิ้น';
    }
    const txt = el.innerText || el.textContent || '';
    if (txt.includes('✓') || txt.includes('✔')) return 'มีเครื่องหมาย ✓ บนแท็บ';
    const cls = containers.map(c => c.className || '').join(' ').toLowerCase();
    if (/(?:^|\s)(?:is-complete|completed?|done|nav-complete|unit-complete)(?:\s|$)/.test(cls) && !/incomplete/.test(cls)) {
      return 'แท็บมีคลาส complete';
    }
    if (el.querySelector('.complete-checkmark, [class*="complete-check"], [class*="checkmark"]') ||
        (li && li.querySelector('.complete-checkmark, [class*="complete-check"], [class*="checkmark"]'))) {
      return 'ตรวจพบไอคอนติ๊กถูกสีเขียวบนแท็บ';
    }
    for (const c of containers) {
      if (isGreenBg(parseRgb(getComputedStyle(c).backgroundColor))) return 'แท็บเป็นพื้นหลังสีเขียว';
    }
    const icons = Array.from((li || el).querySelectorAll('svg, path, .fa, i, [data-icon], [class*="fa-"], [class*="pgn__icon"]'));
    for (const icon of icons) {
      const prefix = (icon.getAttribute('data-prefix') || '').toLowerCase();
      const name = (icon.getAttribute('data-icon') || '').toLowerCase();
      const iCls = `${icon.getAttribute('class') || ''} ${icon.parentElement ? icon.parentElement.getAttribute('class') || '' : ''}`.toLowerCase();
      if (prefix === 'far') continue;
      if (/incomplete|not completed|outline|-o\b|text-gray|text-muted|text-light/.test(`${name} ${iCls}`)) continue;
      const cs = getComputedStyle(icon);
      if (isGreenTone(parseRgb(cs.color)) || isGreenTone(parseRgb(cs.fill)) || isGreenTone(parseRgb(cs.stroke))) {
        return 'ตรวจพบไอคอน/ติ๊กถูกสีเขียวบนแท็บ';
      }
      if (/check/.test(name) || /complete-checkmark|fa-check/.test(iCls)) {
        const c = parseRgb(cs.color);
        if (!c || !(Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) < 24 && c.r > 120)) {
          return 'ตรวจพบไอคอนติ๊กถูกบนแท็บ';
        }
      }
    }
    return '';
  };

  const tabs = units.map((u, idx) => {
    u.setAttribute('data-tsubot-seq-tab', String(idx));
    const li = u.closest('li');
    const isAct = idx === unitIndex;
    const reason = tabDoneReason(u);
    return { index: idx, active: isAct, done: !!reason, reason };
  });

  const prev = document.querySelector('.sequence-navigation .previous-btn, .sequence-navigation button.previous-button, .sequence-nav-button.button-previous, button.previous-btn, button.previous-button');
  return {
    known: units.length > 0,
    total: units.length,
    activeIndex: unitIndex,
    unitIndex,
    tabs,
    isLast: unitIndex >= 0 && unitIndex === units.length - 1,
    atCourseStart: prev ? (prev.disabled || prev.getAttribute('aria-disabled') === 'true') : null
  };
}

// Runs inside each frame (serialized by Playwright): must not reference anything outside itself.
function unitCompletionProbe(problemDoneReason) {
  const out = { navDone: '', hasNav: false, problems: 0, problemsDone: 0 };
  const parseRgb = str => {
    const m = String(str || '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    const a = m[4] === undefined ? 1 : parseFloat(m[4]);
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a };
  };
  const isGreenTone = c => c && c.a > 0.05 && c.g >= 70 && c.g > c.r + 18 && c.g > c.b + 10;
  const isGreenBg = c => c && c.a > 0.05 && ((c.g >= 180 && c.g > c.r + 6 && c.g > c.b + 6) || isGreenTone(c));

  // Filled completion only. Hollow far check-circle is NOT done. TSUGE000111 / TSUGE000271 sequence tabs
  // may keep the type icon and show a green checkmark SVG, text-success, or pale green background.
  const filledCheck = root => {
    if (!root) return false;
    if (root.querySelector('.complete-checkmark, [class*="complete-check"], [class*="checkmark"]')) return true;
    if (isGreenBg(parseRgb(getComputedStyle(root).backgroundColor))) return true;
    const icons = Array.from(root.querySelectorAll('svg, path, .fa, i, [data-icon], [class*="fa-"], [class*="pgn__icon"]'));
    for (const icon of icons) {
      const prefix = (icon.getAttribute('data-prefix') || '').toLowerCase();
      const name = (icon.getAttribute('data-icon') || '').toLowerCase();
      const cls = `${icon.getAttribute('class') || ''} ${icon.parentElement ? icon.parentElement.getAttribute('class') : ''}`.toLowerCase();
      if (prefix === 'far') continue;
      if (/incomplete|not completed|outline|-o\b|text-gray|text-muted|text-light/.test(`${name} ${cls}`)) continue;
      const cs = getComputedStyle(icon);
      if (isGreenTone(parseRgb(cs.color)) || isGreenTone(parseRgb(cs.fill)) || isGreenTone(parseRgb(cs.stroke))) return true;
      if (/check/.test(name) || /complete-checkmark|fa-check/.test(cls)) {
        const c = parseRgb(cs.color);
        if (c && Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) < 24 && c.r > 120) continue;
        return true;
      }
    }
    return false;
  };
  const inBreadcrumb = el => !!el.closest('[aria-label*="breadcrumb" i], .breadcrumbs, .breadcrumb');
  const ACTIVE = [
    '.sequence-navigation button[aria-current]', '.sequence-navigation button.active',
    '.sequence-navigation [aria-current="page"]', '.sequence-navigation-tabs [aria-current]',
    '.sequence-navigation-tabs .nav-item.active, .sequence-navigation-tabs-nav-item.active',
    'nav button[aria-current="page"]', 'nav button[aria-current="step"]', 'nav button[aria-current="true"]',
    'nav [aria-current="page"]', 'nav [aria-current="step"]', 'nav li.active button', 'nav button.active',
    'button[aria-current="page"]', 'button[aria-current="step"]', 'button[aria-current="true"]'
  ];
  let active = null;
  for (const sel of ACTIVE) {
    active = Array.from(document.querySelectorAll(sel)).find(el => !inBreadcrumb(el)) || null;
    if (active) break;
  }
  if (active) {
    out.hasNav = true;
    const li = active.closest('li');
    const label = ((active.getAttribute('aria-label') || '') + ' ' + (active.getAttribute('title') || '') + ' ' +
                   (li ? li.getAttribute('aria-label') || '' : '')).toLowerCase();
    const txt = active.innerText || '';
    const cls = `${active.className || ''} ${li ? li.className : ''}`.toLowerCase();
    if (filledCheck(active) || filledCheck(li)) out.navDone = 'ตรวจพบไอคอนติ๊กถูกสีเขียวบนปุ่มบทเรียนปัจจุบัน';
    else if (txt.includes('✓') || txt.includes('✔')) out.navDone = 'พบสัญลักษณ์ติ๊กถูก (✓) บนปุ่มบทเรียนปัจจุบัน';
    else if (/(?:^|[\s,(])completed?(?:$|[\s,)])|ผ่านแล้ว|เสร็จสิ้น/.test(label) && !/incomplete|not completed|ยังไม่/.test(label)) out.navDone = `aria-label ระบุว่าเสร็จสิ้น (${label.trim()})`;
    else if (/(?:^|\s)(?:is-complete|completed?|done|nav-complete|unit-complete)(?:\s|$)/.test(cls) && !/incomplete/.test(cls)) out.navDone = 'ปุ่มบทเรียนปัจจุบันมีคลาส complete';
  }

  const all = Array.from(document.querySelectorAll('.problems-wrapper, .xblock-student_view[data-block-type="problem"], div[data-block-type="problem"], .problem'));
  const problems = all.filter(p => !all.some(o => o !== p && o.contains(p)));
  for (const p of problems) {
    const hasInput = p.querySelector('input:not([type="hidden"]), select, textarea');
    const graded = p.querySelector('.status.correct, .status.incorrect, .status.partially-correct, .indicator-container .correct, .indicator-container .incorrect');
    if (!hasInput && !graded) continue; // instructional text / คำชี้แจง — not a question
    out.problems++;
    if (problemDoneReason(p)) out.problemsDone++;
  }
  return out;
}

class AutomationWorker {
  constructor(id, options = {}, onLog = () => {}, onStatus = () => {}) {
    this.id = id;
    this.courseCode = options.courseCode || '';
    this.targetUrl = options.targetUrl || '';
    this.speedMode = options.speedMode || 'normal'; // turbo, normal, safe, parallel
    this.profileName = options.profileName || '';
    this.userDataDir = options.userDataDir || USER_DATA_DIR;
    const modeList = String(options.modes || '').toLowerCase().split(',').map(m => m.trim())
      .filter(m => m === 'quiz' || m === 'video' || m === 'doc');
    this.modes = new Set(modeList.length ? modeList : ['quiz', 'video', 'doc']);
    this.onLog = onLog;
    this.onStatus = onStatus;
    this.onProgress = options.onProgress || (() => {});
    this.progressOnly = !!options.progressOnly;
    this.courseId = '';
    this.progressFirstDone = false;
    this.outlineFirstDone = false;
    this.outlineUnreadable = false;
    this.mainPassAtCourseStart = null;
    this.leftIncomplete = new Set();
    this.workedProgressItems = new Set();
    this.leftovers = new Map();
    this.lastHandledType = null;
    this.lastUnitOutcome = null;
    this.outlineMaxPasses = options.outlineMaxPasses || 3;
    this.parallelIdleMs = options.parallelIdleMs || 90000;
    this.onOutline = options.onOutline || (() => {});

    this.status = 'idle';
    this.currentStep = 'Ready';
    this.itemsCompleted = 0;
    this.shouldStop = false;
    this.isPaused = false;

    this.browserContext = null;
    this.page = null;

    this.delays = this.resolveDelays(this.speedMode);
  }

  resolveDelays(mode) {
    if (mode === 'turbo' || mode === 'parallel') {
      return { clickDelay: 300, randomJitter: 0 };
    } else if (mode === 'safe') {
      return { clickDelay: 1500, randomJitter: 800 };
    }
    // Normal / balanced
    return { clickDelay: 800, randomJitter: 400 };
  }

  log(msg, level = 'info') {
    this.onLog(this.id, msg, level);
  }

  setStatus(status, step = '') {
    this.status = status;
    if (step) this.currentStep = step;
    this.onStatus(this.id, { status: this.status, step: this.currentStep, itemsCompleted: this.itemsCompleted });
  }

  async sleep(ms, { jitter = true } = {}) {
    const total = ms + (jitter ? Math.floor(Math.random() * this.delays.randomJitter) : 0);
    const interval = 200;
    let elapsed = 0;
    while (elapsed < total && !this.shouldStop) {
      while (this.isPaused && !this.shouldStop) {
        await new Promise(r => setTimeout(r, 300));
      }
      const slice = Math.min(interval, total - elapsed);
      await new Promise(r => setTimeout(r, slice));
      elapsed += slice;
    }
  }

  async start() {
    this.shouldStop = false;
    this.isPaused = false;
    this.setStatus('running', 'Starting Browser');
    const profTag = this.profileName ? ` [Profile: ${this.profileName}]` : '';
    this.log(`🚀 Starting Worker [${this.id}]${profTag} for course ${this.courseCode || 'General'} (Mode: ${this.speedMode}, Tasks: ${[...this.modes].join(',')})`);

    try {
      this.browserContext = await chromium.launchPersistentContext(this.userDataDir || USER_DATA_DIR, {
        headless: false,
        viewport: null,
        args: ['--disable-blink-features=AutomationControlled', '--mute-audio', '--start-maximized']
      });

      // Close accidental external/YouTube tabs if an embedded video link is triggered
      this.browserContext.on('page', async (newPage) => {
        try {
          if (this.page && newPage !== this.page) {
            const u = newPage.url() || '';
            if (/youtube\.com|youtu\.be/i.test(u)) {
              await newPage.close().catch(() => {});
              await this.page.bringToFront().catch(() => {});
            }
          }
        } catch (e) {}
      });

      this.page = this.browserContext.pages().length > 0 ? this.browserContext.pages()[0] : await this.browserContext.newPage();
      this.targetUrl = this.resolveTargetUrl(this.targetUrl, this.courseCode);
      const startUrl = this.targetUrl || 'https://apps.course.tsu.ac.th/learning/courses';
      this.log(`🌐 Navigating to ${startUrl}...`);
      await this.page.goto(startUrl, { timeout: 60000 }).catch(e => this.log(`Nav warning: ${e.message}`, 'warn'));

      await this.sleep(2500);
      this.adoptCourseCodeFromUrl();

      if (this.progressOnly) {
        const data = await this.openProgressPage();
        if (data) this.summarizeProgress(data, '');
        this.setStatus(data ? 'completed' : 'error', 'Progress checked');
        return;
      }
      if (this.courseIdFromUrl(this.page.url())) {
        if (await this.outlineFirst()) {
          if (this.status !== 'pending') this.setStatus(this.shouldStop ? 'stopped' : 'completed', 'Course outline checked');
          return;
        }
        await this.progressFirst();
      }

      this.setStatus('running', 'Entering Course');

      // If landed on Course Outline (/home), automatically enter the first lesson
      if (this.page.url().includes('/home')) {
        await this.enterCourseFromOutline();
      }

      this.setStatus('running', 'Executing Loop');

      while (!this.shouldStop) {
        while (this.isPaused && !this.shouldStop) {
          this.setStatus('paused', 'Paused by user');
          await this.sleep(1000);
        }
        if (this.shouldStop) break;

        // Ensure we are inside courseware, not stuck on syllabus outline
        if (this.page.url().includes('/home')) {
          await this.enterCourseFromOutline();
          if (this.page.url().includes('/home')) {
            this.log(`⏳ กำลังรอให้เข้าสู่หน้าบทเรียนหลัก...`);
            await this.sleep(3000);
            continue;
          }
        }

        if (!this.outlineFirstDone && this.courseIdFromUrl(this.page.url())) {
          if (await this.outlineFirst()) {
            if (this.status !== 'pending') this.setStatus(this.shouldStop ? 'stopped' : 'completed', 'Course outline checked');
            break;
          }
        }
        if (!this.progressFirstDone && this.courseIdFromUrl(this.page.url())) {
          await this.progressFirst();
          continue;
        }
        if (this.mainPassAtCourseStart === null) {
          const pos = await this.page.evaluate(sequencePosition).catch(() => ({}));
          this.mainPassAtCourseStart = pos.atCourseStart === true;
        }

        await this.processCurrentUnit();
        if (this.shouldStop) break;
        if (this.lastUnitOutcome === 'video-incomplete') {
          this.setStatus('error', 'Video incomplete');
          break;
        }
        await this.noteIfLeftIncomplete();

        const moved = await this.advanceNextUnit();
        if (!moved) {
          this.log(`🏁 ไม่พบปุ่ม 'Next' หรือเรียนจบทุกบทแล้ว (Course Finished).`, 'info');
          await this.finalProgressCheck();
          this.setStatus('completed', 'Course Finished / Reached End');
          break;
        }

        this.itemsCompleted++;
        this.setStatus('running', `Completed ${this.itemsCompleted} units`);
        await this.sleep(this.delays.clickDelay);
      }
    } catch (err) {
      this.log(`❌ Error in worker: ${err.message}`, 'error');
      this.setStatus('error', err.message);
    }
  }

  async enterCourseFromOutline() {
    const curUrl = this.page.url();
    if (curUrl.includes('/home') || curUrl.includes('/courseware') || !curUrl.includes('/block-v1:')) {
      this.log(`🔍 ตรวจสอบหน้าโครงสร้างรายวิชา เพื่อค้นหาปุ่มเริ่มเรียน / เรียนต่อ (Resume Course)...`);

      const resumeSelectors = [
        'a:has-text("Resume course")',
        'a:has-text("Resume Course")',
        'a:has-text("Start course")',
        'a:has-text("Start Course")',
        'a:has-text("เริ่มเรียน")',
        'a:has-text("เรียนต่อ")',
        '.action-resume-course',
        'a.resume-course-btn',
        'a.outline-button',
        'a.course-target-link',
        'ol.outline-sections a',
        '.course-outline a[href*="/block-v1:"]',
        'a[href*="/block-v1:"]',
        'a[href*="/jump_to/"]',
        '.outline-item a',
        'a.unit-link'
      ];

      for (let attempt = 0; attempt < 10; attempt++) {
        if (this.shouldStop) return;

        for (const sel of resumeSelectors) {
          try {
            const btn = await this.page.$(sel);
            if (btn) {
              const isVisible = await btn.isVisible().catch(() => false);
              if (isVisible) {
                const text = await btn.innerText().catch(() => '');
                this.log(`🎯 กดเข้าสู่บทเรียน: "${text || sel}"...`);
                await btn.click().catch(() => {});
                await this.page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
                await this.sleep(3000);
                return;
              }
            }
          } catch (e) {}
        }
        await this.sleep(1000);
      }
    }
  }

  async processCurrentUnit(opts = {}) {
    this.lastHandledType = null;
    this.lastUnitOutcome = null;
    if (!this.page || this.page.isClosed()) return;
    const expectQuiz = !!opts.expectQuiz;

    // Wait a brief moment for dynamic React / Open edX MFE DOM to settle
    await this.sleep(1500);
    // The MFE swaps units without a page load; wait for the unit iframe's document too.
    for (const f of this.page.frames()) {
      if (f !== this.page.mainFrame()) await f.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
    }

    // This vertical's sequence-nav / in-unit filled check. Never replay a completed video or sheet.
    // When the Course tab row is still unchecked (expectQuiz), a green check on an intro/video
    // vertical or a leftover "all submitted" from another iframe must not skip the quiz: keep
    // looking for CAPA and answer+submit every still-open problem.
    const probe = await this.probeUnitCompletion();
    if (probe.problemsDone > 0 && probe.problems > probe.problemsDone) {
      this.log(`ℹ️ หน่วยนี้ส่งคำตอบแล้ว ${probe.problemsDone}/${probe.problems} ข้อ — จะทำเฉพาะข้อที่ยังไม่ได้ส่ง (ไม่ส่งข้อเดิมซ้ำ)`);
    }
    const looksFinished = (probe.navDone || (probe.problems > 0 && probe.problemsDone === probe.problems)) && !probe.hasOpenProblems;
    if (looksFinished && !expectQuiz && !opts.recheck) {
      this.lastUnitOutcome = 'complete';
      if (probe.navDone) this.log(`⏭️ [ข้ามทันที] ${probe.navDone} ข้ามไปบทเรียนถัดไปตามที่กำหนด!`);
      else this.log(`⏭️ [ข้ามทันที] ข้อสอบทั้ง ${probe.problems} ข้อในหน่วยนี้ส่งคำตอบครบแล้ว -> ข้ามทันที!`);
      this.log(`⏭️ [ข้ามทันที] หน่วยนี้ขึ้นติ๊กถูกสีเขียว/ได้คะแนนเต็มแล้ว (Completed) ข้ามไปหน่วยถัดไปทันทีตามเกณฑ์ TSU...`);
      return;
    }
    if (expectQuiz && looksFinished) {
      this.log(`ℹ️ Course tab ยังไม่ติ๊กแบบทดสอบนี้ — ไม่ข้ามทั้งหน้าจากติ๊ก/คะแนนของหน่วยอื่น ตรวจหาช่องตอบที่ยังไม่ได้ส่ง`);
    } else if (probe.navDone && probe.hasOpenProblems) {
      this.log(`ℹ️ หน่วยนี้ขึ้นติ๊กบนแถบลำดับ แต่ยังมีข้อที่ยังไม่ได้ส่ง — จะทำเฉพาะข้อที่ยังไม่ได้ส่ง`);
    }

    this.log(`🔍 กำลังตรวจสอบเนื้อหาของหน่วยเรียน...`);

    let videoFrame = null;
    let quizFrame = null;
    const polls = expectQuiz ? 12 : 6;

    // Poll to allow React / edX MFE components to render. When we came from a quiz Progress
    // link, keep looking for real CAPA inputs — an intro HTML "sheet" is not the quiz.
    for (let attempt = 0; attempt < polls; attempt++) {
      if (this.shouldStop) return;

      const allFrames = this.page.frames();
      let hasDocument = false;
      videoFrame = null;
      quizFrame = null;

      for (const f of allFrames) {
        try {
          const hasQ = await f.evaluate(() => {
            return !!document.querySelector('fieldset input[type="radio"], fieldset input[type="checkbox"], .capa_inputtype input, .capa_inputtype select, .wrapper-problem-response input, .wrapper-problem-response select, .problem input[type="radio"], .problem input[type="checkbox"], .problem select, .problem input[type="text"], .que input');
          }).catch(() => false);

          if (hasQ) {
            quizFrame = f;
            break;
          }

          const hasV = await f.evaluate(() => {
            return !!document.querySelector('video, .video-player, div[data-component-type="video"], div[data-block-type="video"], .video-wrapper, .video, iframe[src*="youtube"], .btn-play, .video-play-button');
          }).catch(() => false);

          if (hasV) {
            videoFrame = f;
            if (!expectQuiz) break;
          }
          if (!expectQuiz && !hasDocument) {
            hasDocument = await f.evaluate(() => !!document.querySelector(
              '.xblock-student_view-html, .xblock[data-block-type="html"], .xblock[data-block-type="pdf"], iframe[src*=".pdf" i]'
            )).catch(() => false);
          }
        } catch (e) {}
      }

      if (quizFrame || (!expectQuiz && (videoFrame || hasDocument))) break;
      await this.sleep(1000);
    }

    if (quizFrame) {
      opts.onUnitKind?.('quiz');
      if (!this.modes.has('quiz')) {
        this.lastUnitOutcome = 'skip:quiz';
        this.log(`⏭️ [ข้ามตามที่เลือก] หน่วยนี้เป็นแบบฝึก แต่ไม่ได้เลือกให้ทำแบบฝึก — ไปหน่วยถัดไป`);
        return;
      }
      this.lastUnitOutcome = 'quiz';
      await this.handleQuiz(quizFrame);
      return;
    }

    if (expectQuiz) {
      this.lastUnitOutcome = 'need-quiz';
      this.log(`ℹ️ หน้านี้ยังไม่ใช่แบบทดสอบ (อาจเป็นคำชี้แจง/ชีทนำ) — ไปหน่วยถัดไปในลำดับเดียวกันเพื่อหาแบบฝึก`);
      return;
    }

    if (videoFrame) {
      opts.onUnitKind?.('video');
      if (!this.modes.has('video')) {
        this.lastUnitOutcome = 'skip:video';
        this.log(`⏭️ [ข้ามตามที่เลือก] หน่วยนี้เป็นวิดีโอ แต่ไม่ได้เลือกให้ทำวิดีโอ — ไปหน่วยถัดไป`);
        return;
      }
      const position = this.parallelTab ? await this.getSequencePosition() : null;
      if (opts.expectedUnit >= 0 && position?.activeIndex !== opts.expectedUnit) {
        this.lastUnitOutcome = 'video-incomplete';
        this.log('ยังยืนยันหน่วยของวิดีโอไม่ได้ จะตรวจใหม่จากหน้า Course', 'warn');
        return;
      }
      if (position?.tabs[position.activeIndex]?.done) {
        this.lastUnitOutcome = 'complete';
        this.log('ข้ามคลิปที่ขึ้นติ๊กแล้ว');
        return;
      }
      this.lastHandledType = 'video';
      this.lastUnitOutcome = await this.handleVideo(videoFrame, { retryCompletion: opts.retryVideo }) ? 'video' : 'video-incomplete';
      return;
    }

    // Otherwise handle as document / slide reading unit
    if (!this.modes.has('doc')) {
      this.lastUnitOutcome = 'skip:doc';
      this.log(`⏭️ [ข้ามตามที่เลือก] หน่วยนี้เป็นเอกสาร แต่ไม่ได้เลือกให้ทำเอกสาร — ไปหน่วยถัดไป`);
      return;
    }
    this.lastHandledType = this.lastUnitOutcome = 'doc';
    await this.handleDocument();
  }

  async probeUnitCompletion() {
    const empty = { navDone: '', problems: 0, problemsDone: 0, hasOpenProblems: false };
    try {
      const probes = [];
      for (const f of this.page.frames()) {
        const r = await f.evaluate(`(${unitCompletionProbe})(${problemDoneReason})`).catch(() => null);
        if (!r) continue;
        let frameId = '';
        try {
          const el = await f.frameElement();
          if (el) frameId = (await el.getAttribute('id')) || (await el.getAttribute('name')) || '';
        } catch (e) {}
        probes.push({ main: f === this.page.mainFrame(), url: f.url(), name: f.name() || frameId, ...r });
      }
      const nav = probes.find(p => p.main && p.navDone);
      // Count CAPA in this unit's iframe only. Summing every frame treats a leftover บทที่-3
      // 10/10 iframe as "ข้อสอบทั้ง 10 ข้อส่งครบแล้ว" on the next chapter's intro page.
      const unitFrames = probes.filter(p => !p.main && (/unit-iframe/i.test(p.name) || /\/xblock\/|unit-iframe/i.test(p.url)));
      const unit = unitFrames.length ? unitFrames[unitFrames.length - 1] : probes.find(p => p.main);
      const srcs = unit ? [unit] : probes;
      const problems = srcs.reduce((n, p) => n + p.problems, 0);
      const problemsDone = srcs.reduce((n, p) => n + p.problemsDone, 0);
      return {
        navDone: nav ? nav.navDone : (unit && unit.navDone) || '',
        problems,
        problemsDone,
        hasOpenProblems: problems > problemsDone
      };
    } catch (e) {
      return empty;
    }
  }

  async isCurrentUnitCompleted() {
    const p = await this.probeUnitCompletion();
    if (p.navDone && !p.hasOpenProblems) {
      this.log(`⏭️ [ข้ามทันที] ${p.navDone} ข้ามไปบทเรียนถัดไปตามที่กำหนด!`);
      return true;
    }
    if (p.problems > 0 && p.problemsDone === p.problems) {
      this.log(`⏭️ [ข้ามทันที] ข้อสอบทั้ง ${p.problems} ข้อในหน่วยนี้ส่งคำตอบครบแล้ว -> ข้ามทันที!`);
      return true;
    }
    if (p.problemsDone > 0) {
      this.log(`ℹ️ หน่วยนี้ส่งคำตอบแล้ว ${p.problemsDone}/${p.problems} ข้อ — จะทำเฉพาะข้อที่ยังไม่ได้ส่ง (ไม่ส่งข้อเดิมซ้ำ)`);
    }
    return false;
  }

  async isProblemCompleted(qEl) {
    try {
      const reason = await qEl.evaluate(problemDoneReason);
      return reason ? { completed: true, reason } : { completed: false };
    } catch (e) {
      return { completed: false };
    }
  }

  async handleDocument() {
    this.setStatus('running', 'Loading Document/Sheet');
    this.log('📄 เปิดเอกสาร/ชีทเรียน รอให้โหลดแล้วอยู่ในหน้า 5 วินาที...');

    await this.page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
    await Promise.all(this.page.frames().filter(frame => frame !== this.page.mainFrame())
      .map(frame => frame.waitForLoadState('load', { timeout: 10000 }).catch(() => {})));

    await this.sleep(5000, { jitter: false });
    if (!this.shouldStop) this.log('✅ เปิดหน้าเอกสาร/ชีทครบ 5 วินาทีแล้ว');
  }

  async closeAccidentalYoutubeTabs() {
    if (!this.browserContext) return;
    for (const pg of this.browserContext.pages()) {
      if (pg !== this.page && /youtube\.com|youtu\.be/i.test(pg.url() || '')) {
        await pg.close().catch(() => {});
        await this.page.bringToFront().catch(() => {});
      }
    }
  }

  static parseDurationText(text) {
    const clean = String(text || '').trim();
    if (!clean.includes(':')) return 0;
    const parts = clean.split(':').map(p => Number(p.trim()));
    if (parts.some(n => !Number.isFinite(n) || n < 0)) return 0;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
  }

  getFrames() {
    if (!this.page || this.page.isClosed()) return [];
    const main = this.page.mainFrame();
    return [main, ...this.page.frames().filter(f => f !== main)];
  }

  // Read currentTime from any accessible <video> element. Returns { cur, dur, paused, ended } or null.
  async readVideoTime(allFrames) {
    const frames = (allFrames && allFrames.length) ? allFrames : this.getFrames();
    for (const f of frames) {
      const info = await f.evaluate(() => {
        const v = document.querySelector('video');
        if (!v) return null;
        return {
          cur: Number(v.currentTime) || 0,
          dur: Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0,
          paused: !!v.paused,
          seeking: !!v.seeking,
          rate: v.playbackRate || 1,
          ended: !!v.ended
        };
      }).catch(() => null);
      if (info) return info;
    }
    return null;
  }

  async clickInitialPlayButtons(allFrames) {
    const playBtnSelectors = [
      '.ytp-large-play-button',
      '.vjs-big-play-button',
      '.btn-play',
      '.video-play-button',
      'button.control.play',
      'button[aria-label="Play"]',
      'button[aria-label="Play video" i]',
      'button[aria-label="เล่น"]',
      'button[aria-label="เล่นวิดีโอ"]'
    ];
    for (const f of allFrames) {
      for (const sel of playBtnSelectors) {
        try {
          const btn = await f.$(sel);
          if (btn && await btn.isVisible().catch(() => false)) {
            await btn.click({ force: true }).catch(() => {});
            return true;
          }
        } catch (e) {}
      }
    }
    return false;
  }

  // Fire all play actions unconditionally: click center, programmatic play, click initial play buttons.
  // No state checking before acting — just make the video start, avoiding toggle controls after playback begins.
  async fireAllPlayActions(allFrames, playerBox) {
    // A. Physical click on the exact center of the video player (avoids YouTube title bar)
    if (playerBox) {
      const cx = playerBox.x + playerBox.width / 2;
      const cy = playerBox.y + playerBox.height / 2;
      await this.page.mouse.click(cx, cy).catch(() => {});
      await this.sleep(600);
    }

    // Close any accidental YouTube tab
    await this.closeAccidentalYoutubeTabs();

    const liveFrames = this.getFrames();
    const frames = liveFrames.length ? liveFrames : allFrames;

    // B. Programmatic muted play on every HTML5 <video>
    for (const f of frames) {
      await f.evaluate(() => {
        document.querySelectorAll('video').forEach(v => {
          try {
            v.muted = true;
            v.volume = 0;
            const p = v.play();
            if (p && p.catch) p.catch(() => {});
          } catch (e) {}
        });
      }).catch(() => {});
    }

    // C. Click explicit initial/overlay play buttons only if still paused or no HTML5 video detected
    const state = await this.readVideoTime(frames);
    if (!state || state.paused) {
      await this.clickInitialPlayButtons(frames);
    }

    await this.closeAccidentalYoutubeTabs();
  }

  // Verify video is ACTUALLY advancing by comparing two readings 1s apart.
  // Returns true if currentTime moved forward by >= 0.3s.
  async isVideoActuallyAdvancing(allFrames) {
    const frames1 = this.getFrames();
    const t1 = await this.readVideoTime(frames1.length ? frames1 : allFrames);
    if (!t1 || t1.seeking || t1.ended) return false;
    const sampledAt = Date.now();
    await this.sleep(1000);
    const frames2 = this.getFrames();
    const t2 = await this.readVideoTime(frames2.length ? frames2 : allFrames);
    if (!t2 || t2.seeking) return false;
    if (t2.ended && t2.dur <= 10 && t2.cur > t1.cur) return true;
    if (t2.paused || t2.ended) return false;
    const elapsed = (Date.now() - sampledAt) / 1000;
    const delta = t2.cur - t1.cur;
    return delta >= 0.3 && delta <= elapsed * Math.max(3, t2.rate || 1) + 0.75;
  }

  async clickVideoProgressBar(allFrames, playerBox, targetRatio) {
    const ratio = Math.min(1, Math.max(0, targetRatio));
    if (playerBox) {
      // Hover near bottom of player so auto-hiding progress bars become visible
      await this.page.mouse.move(
        playerBox.x + playerBox.width * 0.5,
        playerBox.y + Math.max(10, playerBox.height - 24)
      ).catch(() => {});
      await this.sleep(150);
    }

    const progressSelectors = [
      '.ytp-progress-bar',
      '.ytp-progress-bar-container',
      '.vjs-progress-holder',
      '.vjs-progress-control',
      '.video-slider',
      '.slider',
      '[role="slider"]'
    ];

    for (const f of allFrames) {
      for (const pSel of progressSelectors) {
        try {
          const bars = await f.$$(pSel);
          for (const bar of bars) {
            const meta = await bar.evaluate(el => {
              const cls = String(el.className || '') + ' ' + String(el.getAttribute('aria-label') || '') + ' ' + String(el.getAttribute('title') || '');
              return cls.toLowerCase();
            }).catch(() => '');
            if (/volume|เสียง|speed|playback/.test(meta)) continue;
            const b = await bar.boundingBox();
            if (!b || b.width <= 40 || b.height <= 0) continue;
            if (playerBox && (b.x + b.width < playerBox.x - 10 || b.x > playerBox.x + playerBox.width + 10)) continue;
            const clickX = Math.min(b.x + b.width - 8, b.x + b.width * ratio);
            const clickY = b.y + b.height / 2;
            await this.page.mouse.click(clickX, clickY).catch(() => {});
            await this.closeAccidentalYoutubeTabs();
            return true;
          }
        } catch (e) {}
      }
    }

    if (playerBox) {
      const clickX = Math.min(playerBox.x + playerBox.width - 12, playerBox.x + playerBox.width * ratio);
      const clickY = playerBox.y + playerBox.height - 18;
      await this.page.mouse.click(clickX, clickY).catch(() => {});
      await this.closeAccidentalYoutubeTabs();
      return true;
    }
    return false;
  }

  async resolveVideoDuration(allFrames) {
    // 1. HTML5 <video> duration
    const vt = await this.readVideoTime(allFrames);
    if (vt && vt.dur > 0) return vt.dur;

    // 2. edX video xblock data-metadata
    for (const f of allFrames) {
      const metaDur = await f.evaluate(() => {
        const el = document.querySelector('.video[data-metadata]');
        if (el) {
          try { return JSON.parse(el.getAttribute('data-metadata')).duration || 0; } catch (e) {}
        }
        return 0;
      }).catch(() => 0);
      if (metaDur > 0) return metaDur;
    }

    // 3. Duration text on screen (mm:ss or hh:mm:ss)
    for (const f of allFrames) {
      const durText = await f.evaluate(() => {
        const el = document.querySelector('.duration, .vjs-duration-display, .ytp-time-duration, span[class*="duration"]');
        return el ? el.innerText.trim() : '';
      }).catch(() => '');
      const parsed = AutomationWorker.parseDurationText(durText);
      if (parsed > 0) return parsed;
    }

    // 4. YouTube progress bar aria-valuemax
    for (const f of allFrames) {
      const ytDur = await f.evaluate(() => {
        const bar = document.querySelector('.ytp-progress-bar[aria-valuemax]');
        if (bar) { const v = parseFloat(bar.getAttribute('aria-valuemax')); if (v > 0) return v; }
        return 0;
      }).catch(() => 0);
      if (ytDur > 0) return ytDur;
    }
    return 0;
  }

  async seekHtml5Video(allFrames, targetSec) {
    for (const f of allFrames) {
      const ok = await f.evaluate((t) => {
        const v = document.querySelector('video');
        if (!v) return false;
        try {
          v.muted = true;
          v.currentTime = t;
          v.dispatchEvent(new Event('seeking'));
          v.dispatchEvent(new Event('timeupdate'));
          v.dispatchEvent(new Event('seeked'));
          if (v.paused && !v.ended) {
            const p = v.play();
            if (p && p.catch) p.catch(() => {});
          }
          return true;
        } catch (e) { return false; }
      }, targetSec).catch(() => false);
      if (ok) return true;
    }
    return false;
  }

  async handleVideo(frame, { retryCompletion = false } = {}) {
    this.setStatus('running', 'Watching Video');
    this.log(`🎬 ตรวจพบคลิปวิดีโอ เริ่มต้นขั้นตอนการเล่นและข้ามไป 10 วินาทีสุดท้าย...`);

    let allFrames = this.getFrames();

    // 1. Check if video has already been watched/completed
    const preRead = await this.readVideoTime(allFrames);
    if (preRead && preRead.ended && preRead.dur <= 10) return true;

    // Wait briefly if a YouTube/video iframe is still booting before clicking
    if (!preRead) {
      for (let w = 0; w < 5 && !this.shouldStop; w++) {
        await this.sleep(400);
        allFrames = this.getFrames();
        if (await this.readVideoTime(allFrames)) break;
      }
    }

    // 2. Locate video player element on the page (prefer exact <video> or YouTube iframe over outer wrappers)
    const videoSelectors = [
      'video', 'iframe[src*="youtube"]', 'iframe[src*="youtu.be"]',
      '.video-player', '.video-wrapper',
      'div[data-component-type="video"]', 'div[data-block-type="video"]',
      '.video', 'iframe#unit-iframe', '.tc-wrapper'
    ];
    const playerSelectors = videoSelectors.filter(s => s !== 'iframe#unit-iframe');
    const locatePlayerBox = async (frames) => {
      const searchFrames = [frame, ...frames.filter(f => f !== frame)].filter(Boolean);
      for (const f of searchFrames) {
        for (const sel of playerSelectors) {
          try {
            const el = await f.$(sel);
            if (el) {
              await el.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
              await this.sleep(150);
              const b = await el.boundingBox();
              if (b && b.width > 60 && b.height > 60) return b;
            }
          } catch (e) {}
        }
      }
      for (const sel of videoSelectors) {
        try {
          const el = await this.page.mainFrame().$(sel);
          if (el) {
            await el.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
            await this.sleep(150);
            const b = await el.boundingBox();
            if (b && b.width > 60 && b.height > 60) return b;
          }
        } catch (e) {}
      }
      return null;
    };
    let playerBox = await locatePlayerBox(allFrames);

    // ===== STEP 1: MAKE VIDEO START PLAYING =====
    // Verify playback even if the player restores a saved timestamp.
    this.log(`▶️ [ขั้นตอนที่ 1] สั่งให้วิดีโอเริ่มเล่น (คลิกตรงกลางวิดีโอเพื่อไม่ให้โดนชื่อคลิป)...`);

    let videoConfirmedPlaying = false;
    for (let attempt = 0; attempt < 5 && !this.shouldStop; attempt++) {
      allFrames = this.getFrames();
      if (!playerBox) playerBox = await locatePlayerBox(allFrames);

      if (attempt === 1 && this.parallelTab) await this.page.bringToFront().catch(() => {});
      const state = await this.readVideoTime(allFrames);
      // A restored position at the end can finish before we take two samples.
      if (state && state.dur > 10 && state.cur >= state.dur - 2 && state.cur > 0) {
        this.log('▶️ เปิดมาที่ท้ายคลิป กำลังเริ่มเล่นใหม่เพื่อยืนยันว่าเวลาเดิน');
        await this.seekHtml5Video(allFrames, 0);
        await this.sleep(400);
      } else if (attempt === 0) {
        await this.fireAllPlayActions(allFrames, playerBox);
        await this.sleep(800);
      } else {
        this.log(`▶️ วิดีโอยังไม่เดิน ลองกดเล่นอีกครั้ง (ครั้งที่ ${attempt + 1})...`);
        const curState = state;
        // Only click center toggle when explicitly paused, or once on attempt 1 if iframe had no readable <video>.
        // Never blindly toggle-click an already-unpaused or buffered player 5 times.
        if (curState && curState.paused) {
          if (playerBox) {
            await this.page.mouse.click(playerBox.x + playerBox.width / 2, playerBox.y + playerBox.height / 2).catch(() => {});
            await this.sleep(400);
          }
          await this.clickInitialPlayButtons(this.getFrames());
        } else if (!curState) {
          const clickedBtn = await this.clickInitialPlayButtons(allFrames);
          if (!clickedBtn && attempt === 1 && playerBox) {
            await this.page.mouse.click(playerBox.x + playerBox.width / 2, playerBox.y + playerBox.height / 2).catch(() => {});
            await this.sleep(400);
          }
        }
        for (const f of this.getFrames()) {
          await f.evaluate(() => {
            document.querySelectorAll('video').forEach(v => {
              try { v.muted = true; const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
            });
          }).catch(() => {});
        }
        await this.closeAccidentalYoutubeTabs();
        await this.sleep(800);
      }

      // Verify: take two readings 1s apart — currentTime must advance by >= 0.3s
      allFrames = this.getFrames();
      const advancing = await this.isVideoActuallyAdvancing(allFrames);
      if (advancing) {
        const t = await this.readVideoTime(this.getFrames());
        this.log(`▶️ คลิปวิดีโอเริ่มเล่นแล้ว (ตำแหน่ง ${t ? t.cur.toFixed(1) : '?'}s)...`);
        videoConfirmedPlaying = true;
        break;
      }
    }

    allFrames = this.getFrames();

    if (this.shouldStop) return false;
    if (!videoConfirmedPlaying) {
      this.log('⚠️ ยังยืนยันไม่ได้ว่าวิดีโอเริ่มเล่น ระบบจะเก็บหน่วยนี้ไว้ตรวจอีกครั้ง', 'warn');
      return false;
    }

    const totalDur = await this.resolveVideoDuration(allFrames);
    let seekMargin = 10;
    // On a retry, use the player's published completion threshold when the
    // normal two seconds of playback would end before it.
    if (retryCompletion && totalDur > 0 && frame) {
      const threshold = await frame.evaluate(() => {
        const player = document.querySelector('.video[data-metadata]');
        if (!player) return null;
        try {
          return JSON.parse(player.getAttribute('data-metadata')).completionPercentage;
        } catch {
          return null;
        }
      }).catch(() => null);
      if (Number.isFinite(threshold) && threshold > 0 && threshold <= 1) {
        seekMargin = Math.min(seekMargin, Math.max(2, totalDur * (1 - threshold) + 1.5));
      }
    }
    this.log('⏩ [ขั้นตอนที่ 2] ข้ามไปช่วงท้ายคลิป' +
      (seekMargin < 10 ? 'ตามจุดที่ตัวเล่นใช้บันทึกความคืบหน้า' : ' 10 วินาทีสุดท้าย'));
    let seekVerified = totalDur > 0 && totalDur <= seekMargin;

    if (totalDur > seekMargin) {
      const seekTarget = Math.max(0, totalDur - seekMargin);
      const targetRatio = seekTarget / totalDur;

      // Try seeking up to 3 times: HTML5 set + verify → progress bar click + verify
      for (let seekAttempt = 0; seekAttempt < 3 && !seekVerified && !this.shouldStop; seekAttempt++) {
        if (seekAttempt > 0) {
          this.log(`⏩ เลื่อนไม่สำเร็จ — ลองคลิกแถบเวลา (ครั้งที่ ${seekAttempt + 1})...`);
          await this.clickVideoProgressBar(allFrames, playerBox, targetRatio);
          await this.sleep(500);
        }
        await this.seekHtml5Video(allFrames, seekTarget);
        // Begin sampling immediately when the player accepts the seek.
        let afterSeek = await this.readVideoTime(allFrames);
        if (!afterSeek || afterSeek.cur < seekTarget - 1) {
          await this.sleep(600);
          afterSeek = await this.readVideoTime(allFrames);
        }
        if (afterSeek && afterSeek.cur >= seekTarget - 1) {
          this.log(`⏩ เลื่อนคลิปไปที่ ${Math.round(afterSeek.cur)}s / ${Math.round(totalDur)}s เรียบร้อย`);
          seekVerified = true;
        }
      }
    }

    if (this.shouldStop) return false;
    if (!seekVerified) {
      this.log('⚠️ ยืนยันการเลื่อนไปช่วงท้ายวิดีโอไม่ได้ ระบบจะเก็บหน่วยนี้ไว้ตรวจอีกครั้ง', 'warn');
      return false;
    }

    this.log('⏳ รอให้วิดีโอเล่นจริง 2 วินาทีในช่วงท้ายคลิป...');
    const result = await this.waitForVideoCompletion(allFrames, {
      playerBox, seekMargin, confirmCompletion: retryCompletion
    });
    if (this.shouldStop) return false;
    if (!result) {
      this.log(retryCompletion
        ? '⚠️ ยังไม่พบติ๊กหรือคลิปเล่นไม่ถึงจุดจบ จะตรวจหน่วยนี้อีกครั้ง'
        : '⚠️ ยังยืนยันการเล่นช่วงท้าย 2 วินาทีไม่ได้ ระบบจะเก็บหน่วยนี้ไว้ตรวจอีกครั้ง', 'warn');
      return false;
    }
    this.log(result.ended ? '✅ คลิปจบแล้ว เตรียมไปหน่วยถัดไป' : '✅ เล่นช่วงท้ายครบ 2 วินาทีแล้ว เตรียมไปหน่วยถัดไป');
    return true;
  }

  // Count media time in the tail. A stalled clock or a seek is not playback.
  async waitForVideoCompletion(frames, opts = {}) {
    const playerBox = opts.playerBox || null;
    const seekMargin = opts.seekMargin || 10;
    const started = Date.now();
    let played = 0;
    let sampledAt = started;
    let lastSeekAt = started;
    let reseekCount = 0;
    let last = null;
    let lastMovement = started;

    while (!this.shouldStop && Date.now() - started < 28000) {
      const liveFrames = this.getFrames();
      if (liveFrames.length) frames = liveFrames;
      let info = null;
      for (const f of frames) {
        info = await f.evaluate(() => {
          const v = document.querySelector('video');
          if (!v || !v.duration || !isFinite(v.duration)) return null;
          if (v.paused && !v.ended) {
            v.muted = true;
            const p = v.play();
            if (p && p.catch) p.catch(() => {});
          }
          return { cur: v.currentTime, dur: v.duration, ended: v.ended, seeking: v.seeking, rate: v.playbackRate };
        }).catch(() => null);
        if (info) break;
      }
      if (!info) {
        last = null;
        played = 0;
        await this.sleep(200);
        continue;
      }
      const now = Date.now();
      const tailStart = Math.max(0, info.dur - seekMargin);
      const reset = info.cur < tailStart - 1;
      if (info.ended && !info.seeking) return info;
      if (!last || info.seeking || last.seeking || info.dur !== last.dur || info.cur < tailStart) {
        played = 0;
      } else {
        const delta = info.cur - Math.max(last.cur, tailStart);
        const expected = (now - sampledAt) * (info.rate || 1) / 1000;
        if (delta < 0 || delta > expected + 0.5) played = 0;
        else played += delta;
        if (played >= 2) {
          if (!opts.confirmCompletion) return info;
          const position = await this.getSequencePosition();
          if (position.tabs[position.activeIndex]?.done) return info;
        }
      }
      if (!last || Math.abs(info.cur - last.cur) > 0.01) lastMovement = now;
      last = info;
      sampledAt = now;

      const stalled = Date.now() - lastMovement >= 5000;
      if ((reset || stalled) && reseekCount < 4 && Date.now() - lastSeekAt >= 2000) {
        if (stalled && this.parallelTab && reseekCount === 0) {
          await this.page.bringToFront().catch(() => {});
        }
        if (stalled) {
          this.log(`⏩ วิดีโอค้างที่ ${info.cur.toFixed(1)}/${info.dur.toFixed(1)} วินาที ลองเล่นช่วงท้ายใหม่`);
          await this.clickInitialPlayButtons(frames);
        }
        lastMovement = Date.now();
        reseekCount++;
        lastSeekAt = Date.now();
        last = null;
        played = 0;
        const seekTarget = Math.max(0, info.dur - seekMargin);
        const ratio = seekTarget / info.dur;
        if (reset || reseekCount > 1) await this.clickVideoProgressBar(frames, playerBox, ratio);
        await this.seekHtml5Video(frames, seekTarget);
      }

      await this.sleep(200, { jitter: false });
    }
    return null;
  }

  async findQuizFrame() {
    let best = null;
    for (let attempt = 0; attempt < 8 && !this.shouldStop; attempt++) {
      best = null;
      for (const f of this.page.frames()) {
        const stats = await f.evaluate(() => ({
          problems: document.querySelectorAll('.problems-wrapper, [data-block-type="problem"], .problem, .wrapper-problem-response, .que').length,
          inputs: document.querySelectorAll('.problem input, .problem select, .problem textarea, .que input, fieldset input, .wrapper-problem-response input, .wrapper-problem-response select').length
        })).catch(() => null);
        if (stats && stats.problems > 0 && (!best || stats.problems > best.stats.problems)) {
          best = { frame: f, stats };
        }
      }
      if (best && best.stats.inputs > 0) return best.frame;
      await this.sleep(1000);
    }
    return best ? best.frame : null;
  }

  async getSectionContext(quizFrame) {
    const grab = () => {
      const parts = [document.title];
      document.querySelectorAll('nav[aria-label*="breadcrumb" i], .breadcrumbs, .unit-title, .sequence-title, h1, h2, .problem-header, [aria-current="page"], [aria-current="step"]')
        .forEach(el => parts.push((el.innerText || el.textContent || '').trim()));
      return parts.filter(Boolean).join(' | ').slice(0, 4000);
    };
    const mainCtx = await this.page.evaluate(grab).catch(() => '');
    const frameCtx = quizFrame && quizFrame !== this.page.mainFrame() ? await quizFrame.evaluate(grab).catch(() => '') : '';
    return `${mainCtx} | ${frameCtx}`;
  }

  async handleQuiz(frame) {
    this.lastQuizAllDone = false;
    this.setStatus('running', 'Solving Quiz');
    this.log(`📝 ตรวจพบแบบทดสอบ (Quiz) กำลังวิเคราะห์โจทย์...`);

    const quizFrame = (await this.findQuizFrame()) || frame;
    if (!quizFrame) return;

    this.adoptCourseCodeFromUrl();
    const context = await this.getSectionContext(quizFrame);
    const pageUrl = this.page.url().toLowerCase();
    const section = dbManager.resolveSection(this.courseCode, context);
    const ctxTokens = dbManager.sectionTokens(context);
    // The bank has no pre-test sections; a resolved bank section means this is a graded quiz.
    const isPretest = !section && (pageUrl.includes('pre-test') || pageUrl.includes('pretest') ||
                      (ctxTokens.has('pre') && !ctxTokens.has('post')));
    this.log(`📚 บทที่ตรวจพบ: ${section || '(ไม่ทราบ — จับคู่ด้วยข้อความโจทย์อย่างเดียว)'}${isPretest ? ' [Pre-test]' : ''}`);

    const problems = await quizFrame.evaluate(collectQuizResponses).catch(e => {
      this.log(`⚠️ อ่านโครงสร้างข้อสอบไม่สำเร็จ: ${e.message}`, 'warn');
      return [];
    });
    const totalSlots = problems.reduce((n, p) => n + p.slots.length, 0);
    const answerable = problems.filter(p => p.slots.length);
    this.log(`📝 พบ ${problems.length} problem blocks (${totalSlots} ช่องคำตอบ${problems.length !== answerable.length ? `, ข้ามคำชี้แจง ${problems.length - answerable.length} บล็อก` : ''})`);
    if (totalSlots === 0) return;
    this.prepareQuestionTexts(problems, section);

    let allCompleted = true;
    const completedMap = new Map();
    for (const p of problems) {
      if (!p.slots.length) {
        completedMap.set(p.pi, { completed: true, reason: 'ข้อความอธิบาย ไม่มีช่องตอบ' });
        continue;
      }
      const handle = await quizFrame.$(`[data-tsubot-p="${p.pi}"]`);
      const chk = handle ? await this.isProblemCompleted(handle) : { completed: false };
      completedMap.set(p.pi, chk);
      if (!chk.completed) allCompleted = false;
    }
    if (allCompleted) {
      this.lastQuizAllDone = true;
      this.log(`⏭️ [ข้ามทั้งแบบทดสอบ] แบบทดสอบทุกข้อในหน้านี้ส่งแล้วหรือช่องตอบถูกล็อก ข้ามไปหน่วยถัดไปทันที...`);
      problems.forEach(p => this.leftovers.delete(this.leftoverKey(p)));
      return;
    }

    const anyMultiSlot = answerable.some(p => p.slots.length > 1);
    const ctx = { section, isPretest, problemCount: answerable.length, anyMultiSlot };
    let respIndex = 0;
    let anyAnswered = false;
    let unsubmitted = 0;
    const leftHere = [];
    let answerableIndex = -1;

    for (const p of problems) {
      if (this.shouldStop) return;
      const qNo = p.pi + 1;
      const firstResp = respIndex;
      respIndex += p.responses.length;
      if (!p.slots.length) {
        this.log(`ℹ️ ข้อ ${qNo}: เป็นข้อความอธิบาย ไม่มีช่องตอบ — ไม่นับเป็นข้อสอบ`);
        this.leftovers.delete(this.leftoverKey(p));
        continue;
      }
      answerableIndex++;
      const chk = completedMap.get(p.pi);
      if (chk && chk.completed) {
        this.log(`⏭️ [ข้ามข้อนี้] ข้อ ${qNo}: ${chk.reason} ข้ามไปข้อถัดไป ไม่แตะต้องคำตอบเดิม`);
        this.leftovers.delete(this.leftoverKey(p));
        continue;
      }

      let res = { filled: false, reason: 'error' };
      try {
        res = await this.answerProblem(quizFrame, p, { ...ctx, qNo, firstResp, problemIndex: answerableIndex });
      } catch (e) {
        this.log(`⚠️ ข้อ ${qNo} เกิดข้อผิดพลาดเล็กน้อย: ${e.message}`, 'warn');
      }
      if (!res.filled) {
        const item = { section: section || context.split('|')[0].trim(), qNo, text: p.texts[0] || p.header || '', reason: res.reason, url: this.page.url() };
        this.leftovers.set(this.leftoverKey(p), item);
        leftHere.push(item);
        continue;
      }
      this.leftovers.delete(this.leftoverKey(p));
      anyAnswered = true;

      const submitSel = 'button.submit, button[data-value="Submit"], button:has-text("Submit"), button:has-text("ส่งคำตอบ"), button:has-text("ตรวจคำตอบ")';
      const pHandle = await quizFrame.$(`[data-tsubot-p="${p.pi}"]`).catch(() => null);
      const qSubmitBtn = pHandle ? await pHandle.$(submitSel).catch(() => null) : null;
      if (!qSubmitBtn) { unsubmitted++; continue; }
      let isEn = false;
      for (let t = 0; t < 6; t++) {
        isEn = await qSubmitBtn.isEnabled().catch(() => false);
        if (isEn) break;
        await this.sleep(400);
      }
      if (isEn) {
        try {
          await qSubmitBtn.click({ force: true, timeout: 5000 });
        } catch (error) {
          this.log(`⚠️ [ข้อ ${qNo}] คลิก Submit ไม่สำเร็จ จะตรวจอีกครั้งเมื่อเปิดหน้าแบบฝึกใหม่`, 'warn');
          continue;
        }
        this.log(`📤 [ข้อ ${qNo}] กดปุ่ม Submit เรียบร้อย`);
        await this.sleep(Math.max(800, this.delays.clickDelay));
      } else {
        this.log(`⚠️ [ข้อ ${qNo}] ปุ่ม Submit ยังกดไม่ได้หลังกรอกคำตอบครบ`, 'warn');
      }
    }

    // Some quiz layouts have a single submit for the whole page instead of one per problem.
    if (anyAnswered && unsubmitted > 0) {
      const globalSubmit = await quizFrame.$('button.submit, button[data-value="Submit"], button:has-text("Submit"), button:has-text("ส่งคำตอบ")').catch(() => null);
      const outsideProblem = globalSubmit && await globalSubmit.evaluate(btn => !btn.closest('[data-tsubot-p]')).catch(() => false);
      if (outsideProblem && await globalSubmit.isEnabled().catch(() => false)) {
        this.log(`📤 กำลังกดส่งคำตอบรวม (Global Submit)...`);
        await globalSubmit.click({ timeout: 5000 }).catch(() => this.log('⚠️ คลิกส่งคำตอบรวมไม่สำเร็จ', 'warn'));
        await this.sleep(2500);
      }
    }
    if (leftHere.length) {
      this.log(`📋 หน้านี้ยังค้าง ${leftHere.length} ข้อที่ไม่ได้ตอบ/ไม่ได้ส่ง (ไม่มีเฉลยที่ใช้ได้): ${leftHere.map(l => `ข้อ ${l.qNo} (${l.reason})`).join(', ')}`, 'warn');
    } else if (anyAnswered) {
      // Only a subsequent read of grader state can confirm that the LMS received every click.
      this.log('📋 กรอกคำตอบแล้ว จะตรวจสถานะอีกครั้งหากหน้า Course ยังไม่ขึ้นติ๊ก');
    }
  }

  leftoverKey(p) {
    return `${this.page.url().split('#')[0]}|${p.pi}`;
  }

  // Shared instructions usually identify no single question, but a quiz can repeat a real stem.
  prepareQuestionTexts(problems, section) {
    const seen = new Map();
    problems.forEach(p => new Set([...p.lines, ...p.responses.flatMap(r => r.lines)])
      .forEach(t => seen.set(t, (seen.get(t) || 0) + 1)));
    const shared = new Set([...seen].filter(([, n]) => problems.length > 1 && n > 1).map(([t]) => t));
    const knownRepeatedStems = new Set();
    if (this.courseCode && section) {
      for (const text of shared) {
        const matches = dbManager.findAnswerCandidates(this.courseCode, [text], { section });
        if (matches.some(m => m.section === section && ['exact', 'exact-loose'].includes(m.method))) {
          knownRepeatedStems.add(text);
        }
      }
    }
    const build = lines => {
      const own = lines.filter(t => !shared.has(t));
      if (!own.length) {
        const stems = lines.filter(t => knownRepeatedStems.has(t));
        if (stems.length === 1) return stems;
      }
      return own.length > 1 ? [...own, own.join(' ')] : own;
    };
    problems.forEach(p => {
      p.texts = build(p.lines);
      p.responses.forEach(r => { r.texts = build(r.lines); });
    });
  }

  // Fills every answer slot of one problem block. Returns { filled, reason }.
  async answerProblem(quizFrame, p, { section, isPretest, problemCount, anyMultiSlot, qNo, firstResp, problemIndex }) {
    const qText = (p.texts[0] || p.header || '').replace(/\s+/g, ' ').slice(0, 90);
    const slotInfo = s => ({ kind: s.kind, choices: s.choices, values: s.values });
    const idx = problemIndex != null ? problemIndex : p.pi;

    if (isPretest) {
      const fills = p.slots.map(s => (s.choices && s.choices.length
        ? (s.kind === 'checkbox' ? { kind: s.kind, indices: [Math.floor(Math.random() * s.choices.length)] } : { kind: s.kind, index: Math.floor(Math.random() * s.choices.length) })
        : null));
      if (fills.some(f => !f)) {
        this.log(`📢 [Pre-test] ข้อ ${qNo}: เป็นช่องพิมพ์คำตอบ ไม่มีตัวเลือกให้สุ่ม — ข้าม`, 'warn');
        return { filled: false, reason: 'pre-test text input' };
      }
      const ok = await this.applyFills(quizFrame, p.slots, fills, qNo);
      if (ok) this.log(`🎲 [Pre-test] ข้อ ${qNo}: สุ่มเลือก "${fills.map((f, i) => p.slots[i].choices[f.index != null ? f.index : f.indices[0]]).join(' ; ')}"`);
      return { filled: ok, reason: ok ? '' : 'click failed' };
    }

    const base = { courseCode: this.courseCode, section };
    let decision = dbManager.decideProblem({
      ...base, texts: p.texts, slots: p.slots.map(slotInfo),
      index: anyMultiSlot ? idx : firstResp, problemIndex: idx, problemCount
    });
    this.log(`🔎 ข้อ ${qNo}: โจทย์ "${qText}"${p.slots.length > 1 ? ` (${p.slots.length} ช่อง)` : ''}`);

    let plan = null;
    if (decision.action === 'fill') {
      plan = [{ slots: p.slots, decision }];
    } else if (p.responses.length > 1) {
      // Several independent questions inside one block: each response is its own bank item.
      const perResp = p.responses.map((r, ri) => ({
        slots: r.slotIdx.map(i => p.slots[i]),
        decision: dbManager.decideProblem({ ...base, texts: r.texts, slots: r.slotIdx.map(i => slotInfo(p.slots[i])), index: firstResp + ri })
      }));
      if (perResp.every(x => x.decision.action === 'fill')) plan = perResp;
    }

    if (!plan) {
      this.logNoMatch(qNo, qText, decision, p.slots);
      return { filled: false, reason: decision.reason };
    }

    for (const { slots, decision: d } of plan) {
      if (d.match) {
        const m = d.match;
        this.log(`   ↳ จับคู่ฐาน: "${String(m.question).slice(0, 90)}" [${m.section} #${m.index + 1}, ${m.method}, ${Math.round((m.score || 0) * 100)}%, ${m.status}]`);
      }
      if (!(await this.applyFills(quizFrame, slots, d.fills, qNo))) {
        return { filled: false, reason: 'could not fill the inputs' };
      }
      const shown = d.fills.map(f => (f.kind === 'text' ? `พิมพ์ "${f.value}"` : `เลือก "${f.choiceText}"`)).join(' + ');
      const tag = d.inferred ? ' [inferred — คำตอบที่อนุมาน ยังไม่ยืนยัน]' : d.userSupplied ? ' [user-supplied — คำตอบที่ผู้ใช้เลือก ยังไม่ยืนยัน]' : d.hint ? ', จากคำแนะนำ tsu_missing.json' : '';
      this.log(`🎯 ข้อ ${qNo}: ${shown} (เฉลย "${d.answer}"${tag})`);
    }
    return { filled: true, reason: '' };
  }

  // Returns true when every slot holds the intended answer.
  async applyFills(quizFrame, slots, fills, qNo) {
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i], f = fills[i];
      const sel = `[data-tsubot-slot="${s.id}"]`;
      if (s.kind === 'choice' || s.kind === 'checkbox') {
        const want = s.kind === 'checkbox' ? f.indices : [f.index];
        for (let ci = 0; ci < s.choices.length; ci++) {
          const input = await quizFrame.$(`${sel}[data-tsubot-c="${ci}"]`);
          if (!input) continue;
          const on = want.includes(ci);
          const checked = await input.isChecked().catch(() => false);
          if (on && !checked) await input.check({ force: true, timeout: 3000 }).catch(async () => { await input.click({ force: true }).catch(() => {}); });
          if (!on && checked && s.kind === 'checkbox') await input.uncheck({ force: true, timeout: 3000 }).catch(() => {});
          if (on && !(await input.isChecked().catch(() => false))) {
            this.log(`⚠️ ข้อ ${qNo}: คลิกตัวเลือก "${s.choices[ci]}" ไม่สำเร็จ`, 'warn');
            return false;
          }
        }
      } else if (s.kind === 'select') {
        const el = await quizFrame.$(sel);
        const value = s.values[f.index];
        if (!el) return false;
        await el.selectOption(value).catch(() => {});
        if ((await el.inputValue().catch(() => '')) !== value) {
          this.log(`⚠️ ข้อ ${qNo}: เลือก "${s.choices[f.index]}" ในช่อง ${i + 1} ไม่สำเร็จ`, 'warn');
          return false;
        }
      } else {
        const el = await quizFrame.$(sel);
        if (!el || !(await this.typeText(el, f.value))) {
          this.log(`⚠️ ข้อ ${qNo}: พิมพ์ "${f.value}" ลงช่อง ${i + 1} ไม่สำเร็จ (ค่าในช่องไม่ตรง)`, 'warn');
          return false;
        }
      }
    }
    return true;
  }

  // The grader compares characters exactly (apostrophe style included), so check what the box holds.
  async typeText(el, value) {
    await el.click().catch(() => {});
    await el.fill('').catch(() => {});
    await el.fill(value).catch(() => {});
    if ((await el.inputValue().catch(() => null)) !== value) {
      await el.fill('').catch(() => {});
      await el.pressSequentially(value, { delay: 20 }).catch(() => {});
    }
    await el.dispatchEvent('input').catch(() => {});
    await el.dispatchEvent('change').catch(() => {});
    await el.press('Tab').catch(() => {});
    return (await el.inputValue().catch(() => null)) === value;
  }

  logNoMatch(qNo, qText, decision, slots) {
    this.log(`📢 [no match] ข้อ ${qNo}: ${decision.reason} — "${qText}"`, 'warn');
    slots.forEach((s, i) => {
      if (s.choices && s.choices.length) this.log(`   ตัวเลือกบนหน้า${slots.length > 1 ? ` (ช่อง ${i + 1})` : ''}: ${s.choices.join(' | ')}`, 'warn');
    });
    const m = decision.match;
    if (m && m.correct_answer && ['confirmed', 'inferred', 'user_supplied'].includes(m.status)) {
      this.log(`   เฉลยในฐาน: "${m.correct_answer}" [${m.status}] (ไม่ตรงกับตัวเลือก/ช่องในข้อนี้)`, 'warn');
    }
    if (decision.hint && decision.hint.hint) this.log(`   💡 คำแนะนำ: ${decision.hint.hint}`, 'warn');
    if (decision.hint && decision.hint.wrong_answers.length) {
      this.log(`   🚫 ตัวเลือกที่เคยผิด (ห้ามกา): ${decision.hint.wrong_answers.join(' | ')}`, 'warn');
    }
    this.log(`   🛑 ข้ามข้อนี้ ไม่สุ่มตอบและไม่ส่ง เพื่อป้องกันการตอบผิด/เสียคะแนน`, 'warn');
  }

  async readUnitState() {
    const frameElement = await this.page.$('iframe#unit-iframe, iframe[name="unit-iframe"], main iframe[src*="/xblock/"]').catch(() => null);
    const frame = frameElement && await frameElement.contentFrame().catch(() => null);
    const frameUrl = frame ? frame.url().split('#')[0] : '';
    const content = /^https?:/.test(frameUrl) ? await frame.evaluate(() => {
      const unit = document.querySelector('main, .xblock') || document.body;
      if (!unit || document.readyState === 'loading') return '';
      const parts = Array.from(unit.querySelectorAll('[data-usage-id], [data-block-id], h1, h2, h3'))
        .map(el => el.getAttribute('data-usage-id') || el.getAttribute('data-block-id') || el.textContent.trim())
        .filter(Boolean).slice(0, 12);
      if (!parts.length) {
        const text = unit.innerText.trim();
        if (!/^(?:loading|กำลังโหลด)[.…]*$/i.test(text)) parts.push(text.slice(0, 500));
      }
      return parts.join('|');
    }).catch(() => '') : '';
    return {
      url: this.page.url().split('#')[0],
      frameUrl,
      content,
      position: await this.getSequencePosition()
    };
  }

  async hasChangedUnit(before, targetIndex) {
    const current = await this.readUnitState();
    const beforeIndex = before.position.unitIndex;
    const currentIndex = current.position.unitIndex;
    if (targetIndex !== undefined && currentIndex !== targetIndex) return false;
    const shellChanged = current.url !== before.url ||
      (beforeIndex >= 0 && currentIndex >= 0 && currentIndex !== beforeIndex);
    if (/^https?:/.test(before.frameUrl)) {
      if (!/^https?:/.test(current.frameUrl)) return false;
      if (current.frameUrl !== before.frameUrl) return true;
      return !!(shellChanged && before.content && current.content && current.content !== before.content);
    }
    return shellChanged;
  }

  async waitForUnitChange(before, targetIndex) {
    for (let i = 0; i < 20 && !this.shouldStop && !this.page.isClosed(); i++) {
      if (await this.hasChangedUnit(before, targetIndex)) return true;
      await this.sleep(250, { jitter: false });
    }
    return false;
  }

  async advanceNextUnit(targetIndex) {
    const before = await this.readUnitState();
    const nextName = /^(?:next(?: unit| section)?|ถัดไป|บทถัดไป|หน่วยถัดไป)$/i;
    const nextButtons = this.page.locator(
      '.sequence-navigation .next-btn, .sequence-navigation .next-button, ' +
      '.sequence-navigation-tabs .next-btn, .sequence-navigation-tabs .next-button, ' +
      '.unit-navigation .next-btn, .unit-navigation .next-button, .sequence-nav-button.button-next, ' +
      'main a.next-btn, main a.btn-next'
    );
    const namedNext = this.page.getByRole('button', { name: nextName })
      .or(this.page.getByRole('link', { name: nextName }));

    const clickAndVerify = async control => {
      if (this.shouldStop) return false;
      if (await this.hasChangedUnit(before)) return this.hasChangedUnit(before, targetIndex);
      if (!(await control.isVisible().catch(() => false)) ||
          !(await control.isEnabled().catch(() => false))) return false;
      const isCourseControl = await control.evaluate(el => {
        const href = el.getAttribute('href');
        if (!href || href.startsWith('#')) return true;
        const target = new URL(href, location.href);
        return target.origin === location.origin &&
          (!/\/(?:learning\/course|courses)\//.test(location.pathname) ||
            /\/(?:learning\/course|courses|courseware|jump_to(?:_id)?)\//.test(target.pathname));
      }).catch(() => false);
      if (!isCourseControl) return false;
      try {
        await control.click({ timeout: 1500 });
      } catch (e) {
        return false;
      }
      return this.waitForUnitChange(before, targetIndex);
    };

    const tried = [];
    const tryCandidates = async candidates => {
      for (const control of await candidates) {
        const seen = await control.evaluate((el, previous) => previous.includes(el), tried).catch(() => false);
        if (seen) continue;
        tried.push(control);
        if (await clickAndVerify(control)) {
          this.log('⏭️ เปลี่ยนไปหน่วยถัดไปแล้ว');
          return true;
        }
      }
      return false;
    };

    const nextIndex = before.position.unitIndex + 1;
    const nextTab = before.position.unitIndex >= 0
      ? await this.page.$(`[data-tsubot-seq-tab="${nextIndex}"]`).catch(() => null)
      : null;
    // Prefer controls owned by the course over links that happen to say Next.
    if (await tryCandidates(nextButtons.elementHandles().catch(() => []))) return true;
    if (nextTab && await clickAndVerify(nextTab)) {
      this.log('⏭️ เปลี่ยนไปหน่วยถัดไปผ่านแถบลำดับด้านบนแล้ว');
      return true;
    }

    if (await tryCandidates(namedNext.elementHandles().catch(() => []))) return true;
    if (!this.shouldStop && tried.length) {
      this.log('⚠️ ยังยืนยันการเปลี่ยนหน่วยหลังลองปุ่มถัดไปไม่ได้', 'warn');
    }
    return false;
  }

  courseIdFromUrl(url) {
    const m = String(url || '').match(/(course-v1:[^/?#]+)/);
    return m ? decodeURIComponent(m[1]) : '';
  }

  // course-v1:{org}+{course}+{run} → TSUGE000111 / TSUGE00152 / ...
  courseCodeFromId(courseId) {
    const m = String(courseId || '').match(/^course-v1:[^+]+\+([^+]+)\+/i);
    return m ? m[1] : '';
  }

  seqIdFromHref(href) {
    let s = String(href || '');
    try { s = decodeURIComponent(s); } catch (e) {}
    return (s.match(/type@(?:sequential|vertical)\+block@([^/?#&]+)/) || [])[1]
      || (s.match(/jump_to_id\/([^/?#]+)/) || [])[1]
      || (s.match(/\/courseware\/[^/]+\/([^/?#]+)/) || [])[1]
      || '';
  }

  // Subsection id only (not the vertical). Next at the end of a sequence otherwise walks into the next chapter.
  sequentialIdFromUrl(url) {
    const s = decodeURIComponent(String(url || ''));
    return (s.match(/type@sequential\+block@([^/?#&]+)/) || [])[1]
      || (s.match(/\/courseware\/[^/]+\/([^/?#]+)/) || [])[1]
      || '';
  }

  progressRowKey(row) {
    return [row.section || '', row.name || '', this.seqIdFromHref(row.href) || row.href || ''].join('|');
  }

  // Desktop txtUrl is not cleared when switching to a course with no stored URL, so a worker
  // started as TSUGE000111 can still be pointed at TSUGE00152 / TSUGE07272. Prefer the bank URL.
  resolveTargetUrl(url, courseCode) {
    if (!courseCode) return url || '';
    const urlCode = this.courseCodeFromId(this.courseIdFromUrl(url));
    if (!urlCode || urlCode === courseCode) return url || '';
    const bank = typeof dbManager.courseUrl === 'function' ? dbManager.courseUrl(courseCode) : '';
    this.log(`⚠️ URL เป็นรายวิชา ${urlCode} แต่เลือกไว้ ${courseCode} — ${bank ? 'ใช้ URL จากฐานข้อมูลแทน' : 'ไม่เปิด URL นี้'}`);
    return bank || '';
  }

  async waitForTargetSequence(href, section) {
    const seq = this.seqIdFromHref(href);
    for (let i = 0; i < 20 && !this.shouldStop; i++) {
      const u = this.page.url();
      if (/\/progress(?:[/?#]|$)/.test(u) || /\/home(?:[/?#]|$)/.test(u)) {
        await this.sleep(250);
        continue;
      }
      if (seq && decodeURIComponent(u).includes(seq)) return;
      const ctx = await this.page.evaluate(() =>
        Array.from(document.querySelectorAll('.breadcrumbs, [aria-label*="breadcrumb" i], .unit-title, h1'))
          .map(el => el.innerText || '').join(' ')).catch(() => '');
      if (section && ctx && ctx.includes(String(section).slice(0, 10))) return;
      await this.sleep(250);
    }
    if (href) await this.page.goto(href, { timeout: 60000 }).catch(e => this.log(`Nav warning: ${e.message}`, 'warn'));
    await this.sleep(800);
  }

  adoptCourseCodeFromUrl() {
    const id = this.courseIdFromUrl(this.page && this.page.url()) || this.courseIdFromUrl(this.targetUrl) || this.courseId;
    const code = this.courseCodeFromId(id);
    if (!code) return;
    if (this.courseCode && this.courseCode !== code) {
      this.log(`📚 URL เป็นรายวิชา ${code} (ตั้งค่าไว้ ${this.courseCode}) — ใช้รหัสจาก URL`);
    } else if (!this.courseCode) {
      this.log(`📚 ใช้รหัสวิชาจาก URL: ${code}`);
    }
    this.courseCode = code;
    if (id) this.courseId = id;
  }

  // Opens the Progress tab (click "Progress"/"ความคืบหน้า"; falls back to /learning/course/<id>/progress)
  // and returns { completion, rows } or null if the page could not be read.
  async openProgressPage() {
    const courseId = this.courseIdFromUrl(this.page.url()) || this.courseIdFromUrl(this.targetUrl) || this.courseId;
    if (!courseId) {
      this.log(`⚠️ ยังไม่ทราบรหัสรายวิชา (course-v1:...) จึงเปิดหน้า Progress ไม่ได้`, 'warn');
      return null;
    }
    this.courseId = courseId;
    if (!/\/progress(?:[/?#]|$)/.test(this.page.url())) {
      let clicked = false;
      for (const sel of ['nav a[href$="/progress"]', 'a.nav-link[href*="/progress"]', '.course-tabs-navigation a:has-text("Progress")',
        'nav a:has-text("Progress")', 'nav a:has-text("ความคืบหน้า")', 'a[role="tab"]:has-text("Progress")']) {
        const tab = await this.page.$(sel).catch(() => null);
        if (tab && await tab.isVisible().catch(() => false)) {
          await tab.click().catch(() => {});
          clicked = await this.page.waitForURL(/\/progress/, { timeout: 8000 }).then(() => true).catch(() => false);
          if (clicked) break;
        }
      }
      if (!clicked) {
        let origin = 'https://apps.course.tsu.ac.th';
        try { origin = new URL(/^https?:/.test(this.page.url()) ? this.page.url() : this.targetUrl).origin; } catch (e) {}
        const url = `${origin}/learning/course/${courseId}/progress`;
        this.log(`🌐 ไม่พบแท็บ Progress บนหน้านี้ เปิดตรงที่ ${url}`);
        await this.page.goto(url, { timeout: 60000 }).catch(e => this.log(`Nav warning: ${e.message}`, 'warn'));
      }
    }
    // The MFE renders the progress tab after its API call returns.
    let data = null;
    for (let i = 0; i < 15 && !this.shouldStop; i++) {
      await this.sleep(1000);
      data = await this.page.evaluate(parseProgressPage).catch(() => null);
      if (data && data.completion !== null && data.rows.length) break;
    }
    if (!data || (data.completion === null && !data.rows.length)) {
      this.log(`⚠️ อ่านหน้า Progress ไม่สำเร็จ (ไม่พบเปอร์เซ็นต์ความคืบหน้าหรือตารางคะแนน)`, 'warn');
      return null;
    }
    return data;
  }

  summarizeProgress(data, phase) {
    const rowName = r => `${r.section ? r.section + ' › ' : ''}${r.name} (${r.earned}/${r.possible})`;
    const zero = data.rows.filter(r => r.possible > 0 && r.earned === 0);
    const partial = data.rows.filter(r => r.earned > 0 && r.earned < r.possible);
    const full = data.rows.filter(r => r.possible > 0 && r.earned >= r.possible);
    const pct = data.completion === null ? 'อ่านไม่ได้' : `${data.completion}%`;
    this.log(`📊 [ความคืบหน้า${phase}] Course completion: ${pct} | แบบฝึกที่มีคะแนน ${data.rows.length} รายการ`);
    if (zero.length) {
      this.log(`❌ ยังไม่ได้ทำ / ได้ 0 คะแนน ${zero.length} รายการ:`);
      zero.forEach(r => this.log(`   • ${rowName(r)}${this.workedProgressItems.has(this.progressRowKey(r)) ? ' — เข้าไปทำแล้วในรอบนี้ (ส่งแล้วแต่ได้ 0 / แบบทดสอบก่อนเรียนที่สุ่มตอบ / ไม่มีเฉลยในฐานข้อมูล)' : ''}`));
    } else {
      this.log(`✅ ไม่มีแบบฝึกที่ได้ 0 คะแนน`);
    }
    if (partial.length) {
      this.log(`🟡 ทำแล้วบางส่วน ${partial.length} รายการ (ไม่ส่งข้อเดิมซ้ำ จะทำเฉพาะข้อที่ยังไม่ได้ส่ง):`);
      partial.forEach(r => this.log(`   • ${rowName(r)}`));
    }
    if (full.length) this.log(`🟢 ได้คะแนนเต็มแล้ว ${full.length} รายการ`);
    this.onProgress({ phase: phase.replace(/^\s*-\s*/, ''), completion: data.completion, zero, partial, full: full.length });
    return { zero, partial, full };
  }

  // Opens one graded subsection from the Progress page (its link; direct URL as fallback) and works
  // through the units of that subsection only.
  async workProgressItem(row) {
    if (!row.href) {
      this.log(`⚠️ "${row.section ? row.section + ' › ' : ''}${row.name}" ไม่มีลิงก์ในหน้า Progress — ข้าม`, 'warn');
      return;
    }
    const label = `${row.section ? row.section + ' › ' : ''}${row.name}`;
    this.log(`🎯 เปิดแบบฝึกจากหน้า Progress: ${label} (${row.earned}/${row.possible})`);
    this.workedProgressItems.add(this.progressRowKey(row));
    // Click the unique href for this subsection. Titles repeat (แบบทดสอบหลังบทเรียน); href does not.
    // Playwright evaluate() takes one arg — do not pass section/name/href as extra args (they become options and throw).
    let link = null;
    if (/\/progress(?:[/?#]|$)/.test(this.page.url()) && row.hrefAttr) {
      const hits = await this.page.$$(`a[href="${row.hrefAttr.replace(/["\\]/g, '\\$&')}"]`).catch(() => []);
      if (hits.length === 1) {
        link = hits[0];
      } else if (hits.length > 1) {
        const want = { section: row.section || '', name: row.name || '' };
        for (const a of hits) {
          const info = await a.evaluate((el, w) => {
            const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
            const table = el.closest('table');
            const th = table && table.querySelector('thead th');
            return { section: th ? clean(th.textContent) : '', name: clean(el.textContent) };
          }, want).catch(() => null);
          if (info && (!want.section || info.section === want.section) && (!want.name || info.name === want.name)) {
            link = a;
            break;
          }
        }
        if (!link) link = hits[0];
      }
    }
    if (link && await link.isVisible().catch(() => false)) {
      await link.click().catch(() => {});
      await this.page.waitForURL(u => !/\/progress(?:[/?#]|$)/.test(String(u)), { timeout: 15000 }).catch(() => {});
    } else {
      await this.page.goto(row.href, { timeout: 60000 }).catch(e => this.log(`Nav warning: ${e.message}`, 'warn'));
    }
    await this.page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
    await this.waitForTargetSequence(row.href, row.section);
    const expectQuiz = row.possible > 0;
    await this.workSequence({ expectQuiz, href: row.href });
  }

  async getSequencePosition() {
    if (!this.page || this.page.isClosed()) return { known: false, total: 0, activeIndex: -1, unitIndex: -1, tabs: [], isLast: false, atCourseStart: null };
    return await this.page.evaluate(sequencePosition).catch(() => ({
      known: false, total: 0, activeIndex: -1, unitIndex: -1, tabs: [], isLast: false, atCourseStart: null
    }));
  }

  async clickSequenceTab(targetIndex, labelMsg = '') {
    const before = await this.readUnitState();
    const tab = await this.page.$(`[data-tsubot-seq-tab="${targetIndex}"]`).catch(() => null);
    if (!tab || this.shouldStop) return false;
    const clicked = await tab.click({ timeout: 1500 }).then(() => true, () => false);
    if (!clicked || !(await this.waitForUnitChange(before, targetIndex))) return false;
    if (labelMsg) this.log(labelMsg);
    return true;
  }

  // The outline describes subsections. Inspect every unchecked vertical before
  // deciding which tabs still have work in a mixed subsection.
  async workParallelSequence(item, retry, onKinds) {
    let pos = await this.getSequencePosition();
    for (let attempt = 0; !pos.known && attempt < 8 && !this.shouldStop; attempt++) {
      await this.sleep(500, { jitter: false });
      pos = await this.getSequencePosition();
    }
    const targeted = Number.isInteger(item.unitIndex) && item.unitIndex >= 0;
    const sequence = this.sequentialIdFromUrl(this.page.url());
    const hasUnchecked = pos.tabs?.some(tab => !tab.done);
    // Modern course URLs carry a sequence ID even when the navigation is
    // still loading. Wait for the checklist before using the player.
    if ((!pos.known && (sequence || targeted)) || (pos.known && !hasUnchecked)) {
      if (pos.known && !targeted) onKinds?.(new Set());
      this.log(pos.known
        ? 'หน่วยย่อยขึ้นติ๊กครบแล้ว จะรอหน้า Course อัปเดต'
        : 'ยังอ่านติ๊กของหน่วยย่อยไม่ได้ จะตรวจใหม่จากหน้า Course');
      return { outcomes: [], handoffs: [], scanned: false, kinds: new Set(), endedOnDocument: false };
    }
    const targets = targeted ? [item.unitIndex] :
      pos.known ? pos.tabs.filter(tab => !tab.done).map(tab => tab.index) : [-1];
    const outcomes = [];
    const handoffs = [];
    const kinds = new Set();
    const identified = new Map();
    const recordKind = (index, kind) => {
      if (targeted || !pos.known || !onKinds) return;
      identified.set(index, kind);
      if (targets.every(target => identified.has(target))) {
        onKinds(new Set([...identified.values()].filter(Boolean)));
      }
    };
    let scanned = !targeted && pos.known && targets.length > 0;
    for (const index of targets) {
      if (this.shouldStop) {
        scanned = false;
        break;
      }
      if (index >= 0) {
        const current = await this.getSequencePosition();
        if (!current.known || current.total !== pos.total || !current.tabs[index]) {
          scanned = false;
          break;
        }
        if (current.tabs[index].done) {
          recordKind(index, null);
          continue;
        }
        if (current.activeIndex !== index) {
          const adjacent = current.activeIndex >= 0 && current.activeIndex === index - 1;
          let opened = adjacent && await this.advanceNextUnit(index);
          if (!opened && !this.shouldStop && this.sequentialIdFromUrl(this.page.url()) === sequence) {
            opened = await this.clickSequenceTab(index);
          }
          if (!opened || this.sequentialIdFromUrl(this.page.url()) !== sequence) {
            scanned = false;
            this.log('⚠️ ยังยืนยันการเปิดหน่วยย่อยที่ ' + (index + 1) + ' ไม่ได้', 'warn');
            if (this.sequentialIdFromUrl(this.page.url()) !== sequence) break;
            continue;
          }
        }
      }
      if (index >= 0) this.log('ตรวจหน่วยย่อย ' + (index + 1) + '/' + pos.total);
      await this.processCurrentUnit({
        retryVideo: retry, expectedUnit: index, onUnitKind: kind => recordKind(index, kind)
      });
      const outcome = this.lastUnitOutcome;
      outcomes.push(outcome);
      const kind = outcome === 'video-incomplete' ? 'video' : outcome?.replace(/^skip:/, '');
      if (kind === 'doc' || kind === 'video' || kind === 'quiz') {
        kinds.add(kind);
        recordKind(index, kind);
      } else if (kind === 'complete') {
        recordKind(index, null);
      } else scanned = false;
      if (!targeted && outcome?.startsWith('skip:')) {
        handoffs.push({ kind, href: this.page.url(), index });
      }
    }
    if (retry && outcomes.at(-1) === 'doc' && !this.shouldStop) {
      // On retry, use the normal course control when the final document still
      // has no check after viewing. The next subsection is never processed here.
      const position = await this.getSequencePosition();
      if (position.isLast && !position.tabs[position.activeIndex]?.done) {
        await this.advanceNextUnit();
      }
    }
    return { outcomes, handoffs, scanned, kinds, endedOnDocument: outcomes.at(-1) === 'doc' };
  }

  // Works the units of the subsection that is open, skipping tabs already marked green/completed.
  // Returns the outcome of each unit (processCurrentUnit's lastUnitOutcome) and the unit URLs.
  async workSequence(opts = {}) {
    const expectQuiz = !!opts.expectQuiz;
    const startSeq = this.sequentialIdFromUrl(opts.href || this.page.url()) || this.sequentialIdFromUrl(this.page.url());
    const outcomes = [];
    const urls = new Set();
    let foundQuiz = false;
    let endedOnDocument = false;
    const jumpedFromTab = new Set();

    let pos = await this.getSequencePosition();
    if (!pos.known) {
      await this.sleep(800);
      pos = await this.getSequencePosition();
    }

    for (let n = 0; n < 40 && !this.shouldStop; n++) {
      const hereSeq = this.sequentialIdFromUrl(this.page.url());
      if (startSeq && hereSeq && hereSeq !== startSeq) {
        this.log(`ℹ️ ออกจากลำดับย่อยนี้แล้ว — กลับไปเปิดรายการถัดไปในแท็บ Course`);
        break;
      }

      // If landing on an already-green tab, jump directly to the next incomplete tab.
      pos = await this.getSequencePosition();
      // If Course still disagrees after a pass, inspect the content even when
      // every local icon looks complete. Graded quiz answers remain protected.
      const recheck = opts.retry && (!pos.known || pos.tabs.every(tab => tab.done));
      if (!recheck && pos.known && pos.activeIndex >= 0 && pos.tabs[pos.activeIndex] && pos.tabs[pos.activeIndex].done && !jumpedFromTab.has(pos.activeIndex)) {
        const probe = expectQuiz && !foundQuiz ? await this.probeUnitCompletion() : null;
        const mustSolveQuizHere = !!(probe && probe.hasOpenProblems);
        if (!mustSolveQuizHere) {
          const nextTodo = pos.tabs.slice(pos.activeIndex + 1).find(t => !t.done)
            || pos.tabs.find(t => !t.done);
          if (!nextTodo) {
            if (!(expectQuiz && !foundQuiz)) {
              this.log(`⏭️ [ข้ามทันที] หน่วยย่อยทั้งหมด ${pos.total} รายการในบทนี้ขึ้นติ๊กสีเขียวครบแล้ว — กลับไปแท็บ Course`);
              if (!outcomes.length) outcomes.push('complete');
              break;
            }
          } else if (nextTodo.index !== pos.activeIndex) {
            jumpedFromTab.add(pos.activeIndex);
            const skippedRange = pos.tabs
              .filter(t => t.done && t.index >= Math.min(pos.activeIndex, nextTodo.index) && t.index < Math.max(pos.activeIndex, nextTodo.index))
              .map(t => t.index + 1);
            const msg = skippedRange.length
              ? `⏭️ [ข้ามหน่วยสีเขียว] หน่วยที่ ${skippedRange.join(', ')} ขึ้นติ๊กสีเขียวแล้ว → กดข้ามไปหน่วยที่ ${nextTodo.index + 1}/${pos.total} ทันที`
              : `⏭️ [ข้ามหน่วยสีเขียว] หน่วยที่ ${pos.activeIndex + 1} ขึ้นติ๊กสีเขียวแล้ว → กดข้ามไปหน่วยที่ ${nextTodo.index + 1}/${pos.total} ทันที`;
            if (await this.clickSequenceTab(nextTodo.index, msg)) continue;
          }
        }
      }

      await this.processCurrentUnit({ expectQuiz: expectQuiz && !foundQuiz, recheck });
      outcomes.push(this.lastUnitOutcome);
      urls.add(this.page.url().split('#')[0]);
      if (this.lastUnitOutcome === 'video-incomplete') break;
      if (this.lastUnitOutcome === 'quiz') {
        foundQuiz = true;
        // Quiz outline/Progress item is done; do not Next into the next chapter's videos.
        if (expectQuiz) break;
      }
      // If we entered a non-quiz subsection and its unit is an unselected video/quiz (or two skipped
      // units in a row), stop walking Next through the rest of the unselected subsection.
      if (!expectQuiz && this.lastUnitOutcome && this.lastUnitOutcome.startsWith('skip:')) {
        if (this.lastUnitOutcome === 'skip:video' || this.lastUnitOutcome === 'skip:quiz') break;
        if (outcomes.length >= 2 && outcomes.every(o => o && o.startsWith('skip:'))) break;
      }
      if (this.shouldStop) break;
      pos = await this.getSequencePosition();
      if (pos.known && pos.isLast) {
        endedOnDocument = this.lastUnitOutcome === 'doc';
        break;
      }
      if (!recheck && pos.known && pos.activeIndex >= 0) {
        const after = pos.tabs.slice(pos.activeIndex + 1);
        const nextTodo = after.find(t => !t.done);
        if (!nextTodo) {
          if (!(expectQuiz && !foundQuiz)) {
            if (after.length) {
              this.log(`⏭️ [ข้ามหน่วยสีเขียว] หน่วยที่เหลือ (${after.map(t => t.index + 1).join(', ')}) ขึ้นติ๊กสีเขียวครบแล้ว — กลับไปแท็บ Course`);
            }
            break;
          }
        } else if (nextTodo.index > pos.activeIndex + 1) {
          const skipped = after.filter(t => t.index < nextTodo.index).map(t => t.index + 1);
          const jumped = await this.clickSequenceTab(
            nextTodo.index,
            `⏭️ [ข้ามหน่วยสีเขียว] ข้ามหน่วยที่ ${skipped.join(', ')} (ขึ้นติ๊กสีเขียวแล้ว) → กดไปหน่วยที่ ${nextTodo.index + 1}/${pos.total} ทันที`
          );
          if (jumped) {
            const afterSeq = this.sequentialIdFromUrl(this.page.url());
            if (startSeq && afterSeq && afterSeq !== startSeq) {
              this.log(`ℹ️ ออกนอกลำดับย่อยแล้ว — กลับไปเปิดรายการถัดไปในแท็บ Course`);
              break;
            }
            continue;
          }
        }
      }
      if (!(await this.advanceNextUnit())) break;
      const afterSeq = this.sequentialIdFromUrl(this.page.url());
      if (startSeq && afterSeq && afterSeq !== startSeq) {
        this.log(`ℹ️ Next ออกนอกลำดับย่อยแล้ว — กลับไปเปิดรายการถัดไปในแท็บ Course`);
        break;
      }
    }
    return { outcomes, urls, endedOnDocument };
  }

  // Quiz subsections not finished yet: 0/N, or partial scores that may still have unsubmitted problems.
  async workOpenQuizzes(data) {
    const targets = data.rows.filter(r => r.possible > 0 && r.earned < r.possible);
    if (!targets.length) return;
    if (!this.modes.has('quiz')) {
      this.log(`⏭️ [ข้ามตามที่เลือก] มีแบบฝึกที่ยังไม่ครบ ${targets.length} รายการ แต่ไม่ได้เลือกให้ทำแบบฝึก`);
      return;
    }
    for (const [i, row] of targets.entries()) {
      if (this.shouldStop) return;
      if (i > 0) await this.openProgressPage();
      await this.workProgressItem(row);
    }
  }

  // Fallback only (Course tab unreadable). Before the unit-by-unit pass: read Progress, then go
  // straight into every unfinished quiz.
  async progressFirst() {
    this.progressFirstDone = true;
    const returnUrl = this.page.url();
    this.setStatus('running', 'Checking Progress');
    this.log(`📊 เปิดหน้า Progress ก่อนเริ่ม เพื่อดูแบบฝึกที่ยังไม่ได้ทำ...`);
    const data = await this.openProgressPage();
    if (data) {
      this.summarizeProgress(data, ' - ก่อนเริ่ม');
      await this.workOpenQuizzes(data);
    }
    if (this.shouldStop) return;
    this.log(`↩️ กลับไปเรียนตามลำดับบทเรียนต่อ...`);
    await this.page.goto(returnUrl, { timeout: 60000 }).catch(e => this.log(`Nav warning: ${e.message}`, 'warn'));
    await this.sleep(2000);
  }

  // Fallback only. After the last unit: re-read Progress; if not 100% or quizzes are still 0 points, do one extra
  // pass: unfinished quizzes from Progress, then (still below 100%) the Course tab sweep over every
  // outline item without a filled check. Then read Progress again and log the final result.
  async finalProgressCheck() {
    this.log(`📊 เรียนจบรอบแล้ว ตรวจหน้า Progress อีกครั้ง...`);
    let data = await this.openProgressPage();
    let s = data ? this.summarizeProgress(data, ' - หลังเรียนจบรอบ') : null;
    const below100 = d => !d || d.completion === null || d.completion < 100;
    const needs = below100(data) || s.zero.length > 0;
    if (needs && !this.shouldStop) {
      this.log(`🔁 ยังไม่ครบ 100% หรือยังมีแบบฝึก 0 คะแนน — ทำรอบเก็บตกอีก 1 รอบ (ตามโหมดที่เลือก)`);
      if (data) await this.workOpenQuizzes(data);
      let sweep = null;
      if (below100(data) && !this.shouldStop) {
        sweep = this.outlineUnreadable ? { readable: false, open: [] } : await this.courseOutlineSweep(data);
      }
      if (sweep && !sweep.readable && !this.shouldStop) await this.legacyCatchUp(data);
      if (this.shouldStop) return;
      data = await this.openProgressPage();
      if (!data) return;
      s = this.summarizeProgress(data, ' - หลังรอบเก็บตก');
      if (sweep && sweep.readable && !sweep.open.length && below100(data)) {
        this.log(`ℹ️ Course tab ติ๊กครบทุกรายการแล้ว แต่ Progress ยังแสดง ${data.completion === null ? '?' : data.completion + '%'} (อาจมีเนื้อหาที่ยังไม่เปิดให้เรียน หรือ Progress ยังไม่อัปเดต)`, 'warn');
      }
    }
    if (!data) return;
    this.logFinalSummary(data, s);
  }

  logFinalSummary(data, s, outlineOpen = null) {
    const done = data.completion === 100 && !outlineOpen && !this.leftovers.size;
    const skippedModes = ['quiz', 'video', 'doc'].filter(m => !this.modes.has(m));
    if (!done && skippedModes.length) {
      const names = { quiz: 'แบบฝึก', video: 'วิดีโอ', doc: 'เอกสาร' };
      this.log(`ℹ️ ไม่ได้เลือกทำ ${skippedModes.map(m => names[m]).join('/')} จึงอาจยังไม่ถึง 100%`);
    }
    this.logQuizLeftovers();
    this.log(`🏁 สรุป: ความคืบหน้า ${data.completion === null ? '?' : data.completion + '%'}`
      + ` | แบบฝึก 0 คะแนนเหลือ ${s.zero.length} รายการ${s.zero.length ? ` (${s.zero.map(r => r.name).join(', ')})` : ''}`
      + `${outlineOpen === null ? '' : ` | Course tab ยังไม่ติ๊ก ${outlineOpen} รายการ`}`
      + ` | ${done ? 'ครบ 100% แล้ว 🎉' : 'ยังไม่ครบ 100%'}`);
  }

  logQuizLeftovers() {
    if (this.leftovers.size) {
      this.log(`📋 ข้อที่ยังไม่ได้ส่งเพราะไม่มีเฉลยที่ใช้ได้ ${this.leftovers.size} ข้อ:`, 'warn');
      this.leftovers.forEach(l => this.log(`   • ${l.section} ข้อ ${l.qNo}: "${String(l.text).slice(0, 80)}" — ${l.reason}`, 'warn'));
    } else if (this.modes.has('quiz')) {
      this.log(`✅ ไม่มีข้อที่ค้างไม่ได้ส่งในแบบฝึกที่เปิดไป`);
    }
  }

  // Keep the same tabs through handoffs and verification passes. Only a fresh
  // Course snapshot can confirm completion, not the number of dequeued items.
  async runParallelTabs() {
    let outline = await this.openCourseOutline();
    if (!outline || this.shouldStop) return;
    const labels = { quiz: 'แบบฝึก', doc: 'เอกสาร', video: 'วิดีโอ' };
    const queues = new Map(Object.keys(labels).filter(kind => this.modes.has(kind)).map(kind => [kind, []]));
    const jobs = [...queues];
    const inspectors = ['video', 'doc', 'quiz'].filter(kind => queues.has(kind));
    const itemKey = item => item.courseHref || item.href.split('#')[0];
    const counts = new Map(jobs.map(([kind]) => [kind, 0]));
    const owners = new Map(jobs.map(([kind]) => [kind, new Set()]));
    const parked = new Set();
    const checkingCourse = new Set();
    let confirmed = new Set();
    let pass = 0;
    let verifiedPass = false;
    const scannedTopics = new Map();
    const assigned = new Set();
    const enqueue = (kind, item) => {
      const key = [kind, itemKey(item), item.unitIndex ?? -1].join('|');
      if (!queues.has(kind) || assigned.has(key)) return false;
      assigned.add(key);
      owners.get(kind).add(itemKey(item));
      queues.get(kind).push(item);
      return true;
    };
    const schedule = snapshot => {
      assigned.clear();
      for (const [kind, queue] of jobs) {
        queue.length = 0;
        counts.set(kind, 0);
      }
      verifiedPass = false;
      const claimed = new Set(snapshot.items.filter(item => item.done).map(itemKey));
      let unknown = 0;
      for (const item of snapshot.items) {
        const key = itemKey(item);
        if (claimed.has(key)) continue;
        claimed.add(key);
        const kind = this.outlineItemKind(item);
        if (queues.has(kind)) enqueue(kind, item);
        else if (inspectors.length) enqueue(inspectors[unknown++ % inspectors.length], item);
      }
      if (unknown) this.log('Parallel พบ ' + unknown + ' หัวข้อที่ไม่ระบุประเภท จะเปิดตรวจเนื้อหาจริงและส่งต่อให้แท็บที่ตรงกัน');
      return assigned.size;
    };
    if (!schedule(outline)) return { readable: true, open: outline.items.filter(item => !item.done), pages: [this.page], outlineUrl: this.page.url() };

    // The profile percentage comes from course checkmarks. A routed topic can
    // appear in two tab queues, so adding the tab counts would double-count it.
    let courseRead = 0;
    let latestCourseRead = 0;
    let uncheckedTopics = [];
    const reportCourse = (snapshot, read = ++courseRead) => {
      if (read < latestCourseRead) return;
      latestCourseRead = read;
      uncheckedTopics = snapshot.items.filter(item => item.done !== true).map(itemKey);
      const nowConfirmed = new Set(snapshot.items.filter(item => item.done === true).map(itemKey));
      for (const key of confirmed) {
        if (!nowConfirmed.has(key)) scannedTopics.delete(key);
      }
      confirmed = nowConfirmed;
      const total = snapshot.items.length;
      const done = snapshot.items.filter(item => item.done === true).length;
      if (total && !this.shouldStop && !this.isPaused) {
        this.setStatus('running', 'Progress ' + Math.min(done === total ? 100 : 99, Math.round(done * 100 / total)) + '% (' + done + '/' + total + ')');
      }
    };
    reportCourse(outline);
    const outlineUrl = this.page.url();
    const pages = [this.page];
    const roundStarts = new Map();
    const recheckedTabs = new Set();
    const report = () => {
      const step = jobs.map(([kind, items]) => {
        const keys = owners.get(kind);
        const done = [...keys].filter(key => confirmed.has(key) ||
          (scannedTopics.has(key) && !scannedTopics.get(key).has(kind))).length;
        let state = 'working';
        if (checkingCourse.has(kind)) state = 'checking';
        else if (counts.get(kind) >= items.length) {
          if (kind === 'quiz' && this.leftovers.size) state = 'unanswered';
          else if (done < keys.size || uncheckedTopics.some(key => scannedTopics.get(key)?.has(kind))) state = 'pending';
          else if (!parked.has(kind)) state = 'unverified';
          else if (uncheckedTopics.some(key => !scannedTopics.has(key))) state = verifiedPass ? 'unverified' : 'waiting';
          else state = 'done';
        }
        return labels[kind] + ' ' + done + '/' + keys.size + ' ' + state;
      }).join(' | ');
      if (this.shouldStop || this.isPaused) return;
      this.setStatus('running', 'Parallel ' + step);
    };
    const active = new Map();
    const startTab = kind => {
      if (active.has(kind) || this.shouldStop) return;
      const index = jobs.findIndex(([task]) => task === kind);
      if (pages[index].isClosed() || counts.get(kind) >= queues.get(kind).length) return;
      const task = Promise.resolve().then(() => runTab(jobs[index], index)).catch(err => {
        counts.set(kind, queues.get(kind).length);
        if (!this.shouldStop) this.log('Parallel ' + err.message, 'warn');
      }).finally(() => active.delete(kind));
      active.set(kind, task);
    };
    const runTab = async ([kind, items], index) => {
      const label = labels[kind];
      let lastActivity = Date.now();
      let nextCheck = lastActivity + 20000;
      const makeChild = page => {
        const worker = new AutomationWorker(this.id, {
          courseCode: this.courseCode, targetUrl: this.targetUrl, speedMode: 'turbo', modes: kind
        }, (id, msg, level) => {
          if (worker.shouldStop) return;
          lastActivity = Date.now();
          this.log('[' + label + '] ' + msg, level);
        });
        worker.page = page;
        worker.browserContext = this.browserContext;
        worker.courseId = this.courseId;
        worker.parallelTab = kind;
        if (kind === 'quiz') worker.leftovers = this.leftovers;
        Object.defineProperties(worker, {
          shouldStop: { get: () => this.shouldStop || page.isClosed() },
          isPaused: { get: () => this.isPaused }
        });
        return worker;
      };
      let child = makeChild(pages[index]);
      const stalled = Symbol('parallel tab stalled');
      const watch = async task => {
        lastActivity = Date.now();
        let timer;
        try {
          return await Promise.race([task(), new Promise((resolve, reject) => {
            timer = setInterval(() => {
              if (this.isPaused) lastActivity = Date.now();
              if (this.shouldStop || child.page.isClosed() ||
                  Date.now() - lastActivity >= this.parallelIdleMs) reject(stalled);
            }, Math.min(1000, this.parallelIdleMs));
          })]);
        } finally {
          clearInterval(timer);
        }
      };
      const replacePage = async () => {
        // Closing the stalled page cancels its Playwright calls. Keep that
        // worker bound to the old page so it cannot act on the replacement.
        parked.delete(kind);
        await child.page.close({ reason: 'Parallel tab recovery' });
        if (this.shouldStop) return;
        const replacement = await this.browserContext.newPage();
        pages[index] = replacement;
        if (index === 0) this.page = replacement;
        child = makeChild(replacement);
      };
      const refreshOutline = async () => {
        await child.page.goto(outlineUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
        return child.openCourseOutline();
      };
      while (counts.get(kind) < items.length) {
        const item = items[counts.get(kind)];
        if (child.isPaused) await child.sleep(1);
        if (child.shouldStop) break;
        parked.delete(kind);
        child.log('เปิด ' + item.section + ' › ' + item.name);
        try {
          let result;
          for (let attempt = 0; attempt < 2 && !this.shouldStop; attempt++) {
            try {
              if (attempt) {
                child.log('โหลด Course ใหม่เพื่อตรวจงานที่เหลือ');
                const snapshot = await watch(refreshOutline);
                if (snapshot?.items.some(row => itemKey(row) === itemKey(item) && row.done === true)) break;
              }
              const attemptChild = child;
              result = await watch(() => attemptChild.workOutlineItem(item, {
                direct: true, parallel: true, retry: item.localRecheck || pass > 1 || attempt > 0,
                onKinds: kinds => {
                  if (attemptChild.shouldStop) return;
                  scannedTopics.set(itemKey(item), kinds);
                  report();
                }
              }));
              if (attempt || !result.outcomes?.includes('video-incomplete')) break;
              child.log('วิดีโอเล่นไม่สำเร็จ จะโหลดบทเรียนใหม่แล้วลองอีกครั้ง', 'warn');
            } catch (err) {
              if (!attempt && err?.name === 'TimeoutError') {
                child.log('หมดเวลารอหน้าเรียน จะโหลดใหม่และตรวจรายการนี้อีกครั้ง', 'warn');
                continue;
              }
              if (err !== stalled) throw err;
              if (this.shouldStop) return;
              this.log('[' + label + '] แท็บไม่ตอบสนอง เปิดแท็บใหม่เพื่อเก็บงานที่เหลือ › ' + item.name, 'warn');
              await replacePage();
              if (attempt && !this.shouldStop) await watch(refreshOutline).catch(() => {});
            }
          }
          if (this.shouldStop) return;
          if (!result) result = { handoffs: [] };
          if (result.scanned) {
            scannedTopics.set(itemKey(item), result.kinds);
            if (!result.kinds.has(kind)) owners.get(kind).delete(itemKey(item));
          }
          for (const unit of result.handoffs) {
            const next = { ...item, courseHref: itemKey(item), href: unit.href, unitIndex: unit.index };
            if (!enqueue(unit.kind, next)) continue;
            child.log('ส่งต่อให้แท็บ' + labels[unit.kind] + ' › ' + item.name);
            startTab(unit.kind);
          }
        } catch (err) {
          if (!this.shouldStop) child.log('จะตรวจรายการนี้อีกครั้ง ' + err.message, 'warn');
        }
        counts.set(kind, counts.get(kind) + 1);
        report();
        // Once a tab drains its queue, refresh Course and retry its own
        // unfinished work while another tab is still processing.
        const idle = counts.get(kind) >= items.length;
        if (!child.shouldStop && (idle || Date.now() >= nextCheck)) {
          nextCheck = Date.now() + 20000;
          checkingCourse.add(kind);
          report();
          try {
            const read = ++courseRead;
            const snapshot = await watch(refreshOutline);
            if (snapshot && outline.items.every(item => snapshot.items.some(row => itemKey(row) === itemKey(item)))) {
              if (idle && counts.get(kind) >= items.length) {
                parked.add(kind);
                const siblingWorking = jobs.some(([other, queue]) =>
                  other !== kind && counts.get(other) < queue.length);
                if (siblingWorking && !recheckedTabs.has(kind) && !child.shouldStop) {
                  recheckedTabs.add(kind);
                  const unchecked = new Set(snapshot.items.filter(row => row.done !== true).map(itemKey));
                  const remaining = items.slice(roundStarts.get(kind)).filter(candidate =>
                    unchecked.has(itemKey(candidate)) && owners.get(kind).has(itemKey(candidate)));
                  if (remaining.length) {
                    child.log('ตรวจ Course ใหม่ พบงานของแท็บตัวเองค้าง จะลองทำซ้ำ ' + remaining.length + ' รายการ');
                    items.push(...remaining.map(candidate => ({ ...candidate, localRecheck: true })));
                    parked.delete(kind);
                  }
                }
              }
              reportCourse(snapshot, read);
            }
          } catch (err) {
            if (err === stalled && !this.shouldStop) {
              this.log('[' + label + '] หน้า Course ไม่ตอบสนอง เปิดแท็บใหม่เพื่อตรวจอีกครั้ง', 'warn');
              await replacePage();
              await watch(refreshOutline).then(snapshot => {
                if (idle && snapshot) parked.add(kind);
              }).catch(() => {});
            } else if (!child.shouldStop) child.log('ตรวจความคืบหน้าไม่ได้ ' + err.message, 'warn');
          } finally {
            checkingCourse.delete(kind);
            report();
          }
        }
      }
    };

    let noProgress = 0;
    let previousDone = confirmed.size;
    let started = false;
    try {
      for (let i = 1; i < jobs.length && !this.shouldStop; i++) {
        pages.push(await this.browserContext.newPage());
      }
      if (this.shouldStop) return;
      started = true;
      this.log('Parallel เปิด ' + jobs.length + ' แท็บในโปรไฟล์เดียว ' + jobs.map(([kind]) => labels[kind]).join(' / '));
      for (const [index, [kind, items]] of jobs.entries()) {
        if (items.length) continue;
        await pages[index].goto(outlineUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).then(() => parked.add(kind)).catch(() => {});
      }
      for (pass = 1; !this.shouldStop; pass++) {
        recheckedTabs.clear();
        for (const [kind] of jobs) roundStarts.set(kind, counts.get(kind));
        report();
        for (const [kind] of jobs) startTab(kind);
        while (active.size) {
          await Promise.allSettled([...active.values()]);
          // Include handoffs that arrived while a drained tab was settling.
          for (const [kind] of jobs) startTab(kind);
        }
        if (this.isPaused) await this.sleep(1);
        if (this.shouldStop) return;
        this.log('Parallel รีเฟรชหน้า Course เพื่อตรวจรายการค้างหลังรอบที่ ' + pass);
        if (this.page.isClosed()) this.page = pages[0] = await this.browserContext.newPage();
        let snapshot = null;
        for (let attempt = 0; attempt < 2 && !snapshot && !this.shouldStop; attempt++) {
          try {
            await this.page.goto(outlineUrl, { timeout: 30000, waitUntil: 'domcontentloaded' });
            const fresh = await this.openCourseOutline();
            if (fresh && outline.items.every(item => fresh.items.some(row => itemKey(row) === itemKey(item)))) {
              snapshot = fresh;
            }
          } catch (err) {
            if (!this.shouldStop) this.log('อ่านหน้า Course ไม่สำเร็จ ' + err.message, 'warn');
          }
        }
        if (this.shouldStop) return;
        if (!snapshot) {
          this.log('⚠️ อ่านรายการใน Course ได้ไม่ครบ จะโหลดใหม่อีกครั้งใน 15 วินาที', 'warn');
          this.setStatus('running', 'Parallel retrying');
          await this.sleep(15000);
          continue;
        }
        outline = snapshot;
        verifiedPass = true;
        reportCourse(outline);
        parked.add(jobs[0][0]);
        report();
        const open = outline.items.filter(item => !item.done);
        const checked = outline.items.filter(item => item.done);
        this.onOutline({ pass, total: outline.items.length, checked, open });
        if (!open.length) break;
        const selectedWorkRemains = open.some(item => {
          const kinds = scannedTopics.get(itemKey(item));
          return !kinds || [...kinds].some(kind => queues.has(kind));
        });
        if (this.modes.size < 3 && !selectedWorkRemains) break;

        noProgress = checked.length > previousDone ? 0 : noProgress + 1;
        previousDone = checked.length;
        const delay = Math.min(60000, 3000 * 2 ** Math.min(noProgress, 5));
        this.log('Parallel ยังไม่ขึ้นติ๊ก ' + open.length + ' รายการ จะตรวจใหม่ใน ' + delay / 1000 + ' วินาที', 'warn');
        for (const item of open) this.log('   • ยังไม่ขึ้นติ๊ก ' + item.section + ' › ' + item.name, 'warn');
        if (this.leftovers.size) this.logQuizLeftovers();
        this.setStatus('running', 'Parallel retrying');
        await this.sleep(delay);
        if (!this.shouldStop && !schedule(outline)) break;
      }
      const open = outline.items.filter(item => !item.done);
      for (const item of open) this.log('   • ยังไม่ขึ้นติ๊ก ' + item.section + ' › ' + item.name, 'warn');
      return { readable: true, open, pages, outlineUrl };
    } catch (err) {
      if (started) throw err;
      if (!this.shouldStop) this.log('เปิดแท็บเพิ่มไม่ได้ จะทำต่อในแท็บเดิม ' + err.message, 'warn');
    } finally {
      if (this.shouldStop || !started) {
        await Promise.allSettled(pages.slice(1).map(page => page.close()));
      }
    }
  }

  // Primary flow: the Course tab outline decides what to work on; Progress is opened only at the very
  // end to confirm 100% and print the summary. Returns false when the outline cannot be read, so the
  // caller falls back to the Progress-driven run.
  async outlineFirst() {
    this.outlineFirstDone = true;
    let sweep;
    if (this.speedMode === 'parallel' && this.modes.size > 1) {
      sweep = await this.runParallelTabs();
      if (this.shouldStop) return true;
    }
    if (!sweep) sweep = await this.courseOutlineSweep(null);
    if (!sweep.readable) {
      this.outlineUnreadable = true;
      this.log(`↩️ อ่านแท็บ Course ไม่ได้ — ใช้วิธีเดิม (หน้า Progress + เรียนตามลำดับบทเรียน)`, 'warn');
      return false;
    }
    if (this.shouldStop) return true;
    if (sweep.pages && sweep.open.length) {
      this.logQuizLeftovers();
      this.log('⚠️ ยังยืนยันงานไม่ครบ คงแท็บไว้ที่หน้า Course', 'warn');
      this.setStatus('pending', 'Parallel pending');
      return true;
    }
    this.log(`📊 ตรวจแท็บ Course ครบแล้ว เปิดหน้า Progress เพื่อตรวจยืนยัน 100%...`);
    this.setStatus('running', 'Confirming Progress');
    const readProgress = async () => {
      const result = await this.openProgressPage();
      if (sweep.pages && !/\/progress(?:[/?#]|$)/.test(this.page.url())) return null;
      return result;
    };
    let data = await readProgress();
    let verified = false;
    if (sweep.pages) {
      for (let retry = 0; !this.shouldStop && data?.completion !== 100; retry++) {
        const delay = Math.min(60000, 3000 * 2 ** Math.min(retry, 5));
        this.log('Course ติ๊กครบแล้ว กำลังรอ Progress ยืนยัน 100% จะตรวจใหม่ใน ' + delay / 1000 + ' วินาที');
        this.setStatus('running', 'Parallel progress');
        await this.sleep(delay);
        if (this.shouldStop) return true;
        await this.page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        data = await readProgress();
      }
      if (this.shouldStop) return true;
      if (data?.completion === 100) {
        this.leftovers.clear();
        await Promise.allSettled(sweep.pages.slice(1).map(page => page.close()));
        await this.page.bringToFront().catch(() => {});
        verified = true;
        if (sweep.pages.slice(1).some(page => !page.isClosed())) this.log('⚠️ ปิดแท็บที่เสร็จแล้วไม่ได้บางแท็บ', 'warn');
      } else {
        if (sweep.outlineUrl) await this.page.goto(sweep.outlineUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      }
    }
    if (!data) {
      this.logQuizLeftovers();
      this.log(`🏁 สรุป: อ่านหน้า Progress ไม่ได้ | Course tab ยังไม่ติ๊ก ${sweep.open.length} รายการ | ${sweep.open.length ? 'ยังไม่ครบ' : 'Course tab ติ๊กครบแล้ว (ยืนยัน % จาก Progress ไม่ได้)'}`, 'warn');
      if (sweep.pages) this.setStatus('pending', 'Parallel progress');
      return true;
    }
    const s = this.summarizeProgress(data, ' - ตรวจยืนยันตอนจบ');
    if (!sweep.open.length && (data.completion === null || data.completion < 100)) {
      this.log(`ℹ️ Course tab ติ๊กครบทุกรายการแล้ว แต่ Progress ยังแสดง ${data.completion === null ? '?' : data.completion + '%'} (อาจมีเนื้อหาที่ยังไม่เปิดให้เรียน หรือ Progress ยังไม่อัปเดต)`, 'warn');
    }
    this.logFinalSummary(data, s, sweep.open.length);
    if (sweep.pages) {
      if (verified) this.setStatus('completed', 'Parallel closed');
      else this.setStatus('pending', 'Parallel progress');
    }
    return true;
  }

  // Used only when the Course tab outline cannot be read: revisit units left without a check, and
  // walk the whole course once if the run started mid-course.
  async legacyCatchUp(data) {
    const incompleteUnits = [...this.leftIncomplete];
    this.leftIncomplete.clear();
    for (const url of incompleteUnits) {
      if (this.shouldStop) return;
      this.log(`🔁 กลับไปทำหน่วยที่ยังไม่ขึ้นติ๊กถูก: ${url}`);
      await this.page.goto(url, { timeout: 60000 }).catch(() => {});
      await this.sleep(1500);
      await this.processCurrentUnit();
    }
    const contentSelected = this.modes.has('video') || this.modes.has('doc');
    if (data && data.completion !== null && data.completion < 100 && contentSelected && this.mainPassAtCourseStart === false && !this.shouldStop) {
      this.log(`🔁 รอบแรกเริ่มกลางรายวิชา (Resume) — เดินทุกหน่วยตั้งแต่หน่วยแรกอีก 1 รอบ (หน่วยที่ทำแล้วจะข้ามทันที)`);
      await this.walkFromFirstUnit();
    }
  }

  // Opens the Course tab (course home), expands every section ("Expand all" + any collapsed card),
  // scrolls to the bottom so every subsection renders, and returns parseCourseOutline() or null.
  async openCourseOutline() {
    this.adoptCourseCodeFromUrl();
    const courseId = this.courseId || this.courseIdFromUrl(this.page.url()) || this.courseIdFromUrl(this.targetUrl);
    if (!courseId) return null;
    this.courseId = courseId;
    const isHome = u => /\/course\/[^/]+\/home(?:[/?#]|$)/.test(String(u));
    if (!isHome(this.page.url())) {
      let clicked = false;
      for (const sel of ['nav a[href$="/home"]', '.course-tabs-navigation a:has-text("Course")', 'nav a:has-text("Course")',
        'nav a:has-text("หน้าหลัก")', 'nav a:has-text("รายวิชา")', 'a[role="tab"]:has-text("Course")']) {
        const tab = await this.page.$(sel).catch(() => null);
        if (tab && await tab.isVisible().catch(() => false)) {
          await tab.click().catch(() => {});
          clicked = await this.page.waitForURL(isHome, { timeout: 8000 }).then(() => true).catch(() => false);
          if (clicked) break;
        }
      }
      if (!clicked) {
        let origin = 'https://apps.course.tsu.ac.th';
        try { origin = new URL(/^https?:/.test(this.page.url()) ? this.page.url() : this.targetUrl).origin; } catch (e) {}
        await this.page.goto(`${origin}/learning/course/${courseId}/home`, { timeout: 60000 }).catch(e => this.log(`Nav warning: ${e.message}`, 'warn'));
      }
    }
    let data = null;
    for (let i = 0; i < 15 && !this.shouldStop; i++) {
      await this.sleep(1000);
      data = await this.page.evaluate(parseCourseOutline).catch(() => null);
      if (data && data.items.length) break;
      // Outline root is up but empty: sections start collapsed (TSUGE000111). Expand, then re-read.
      if (data && data.rendered && !data.waiting) {
        await this.expandCourseOutline();
        data = await this.page.evaluate(parseCourseOutline).catch(() => data);
        if (data && data.items.length) break;
        if (i >= 2) break;
      }
      // Course tab loaded with no outline: stop waiting so the Progress-driven fallback can start.
      if (i >= 2 && data && !data.rendered && !data.waiting) break;
    }
    if (!data || (!data.items.length && !data.rendered)) return null;

    await this.expandCourseOutline();
    await this.page.evaluate(async () => {
      const el = document.scrollingElement || document.documentElement;
      for (let y = 0; y < el.scrollHeight; y += Math.max(300, innerHeight * 0.8)) {
        window.scrollTo(0, y);
        await new Promise(r => setTimeout(r, 120));
      }
      window.scrollTo(0, el.scrollHeight);
    }).catch(() => {});
    await this.sleep(800);
    data = await this.page.evaluate(parseCourseOutline).catch(() => data);
    return data && data.items && data.items.length ? data : null;
  }

  // "Expand all" / LMS "Expand All Sections" / Thai ขยายทั้งหมด|ขยายทุกส่วน, then click every
  // remaining collapsed section (aria-expanded or a closed card without that attribute).
  async expandCourseOutline() {
    const expandSels = [
      'button:has-text("Expand all")', 'button:has-text("Expand All")',
      'button:has-text("Expand all sections")', 'button:has-text("Expand All Sections")',
      'button:has-text("ขยายทั้งหมด")', 'button:has-text("แสดงทั้งหมด")', 'button:has-text("ขยายทุกส่วน")',
      'a:has-text("Expand all")', 'a:has-text("Expand All")', 'a:has-text("Expand All Sections")',
      'a:has-text("ขยายทั้งหมด")', 'a:has-text("แสดงทั้งหมด")', 'a:has-text("ขยายทุกส่วน")',
      '#expand-collapse-outline-all-button', 'button.expand-collapse-outline-all-button',
      '[data-testid="expand-collapse-all"]'
    ];
    for (const sel of expandSels) {
      const b = await this.page.$(sel).catch(() => null);
      if (b && await b.isVisible().catch(() => false)) {
        const label = ((await b.innerText().catch(() => '')) || '').toLowerCase();
        if (/collapse all|ยุบทั้งหมด|ย่อทั้งหมด/.test(label)) break;
        await b.click().catch(() => {});
        await this.sleep(1000);
        break;
      }
    }
    for (let round = 0; round < 6 && !this.shouldStop; round++) {
      const n = await this.page.evaluate(() => {
        const roots = Array.from(document.querySelectorAll(
          '#courseHome-outline, #course-outline-block-tree, #course-outline, .course-outline, ol.outline-sections, ol.block-tree, [id*="course-outline"], [class*="course-outline"]'
        )).filter(r => !r.closest('aside, .course-outline-sidebar, .sequence-navigation'));
        const SEL = '[aria-expanded="false"], .collapsible-trigger, .accordion-trigger, .section-toggle, button.section-name, .section-name.accordion-trigger';
        const candidates = roots.flatMap(r => Array.from(r.querySelectorAll(SEL)));
        const closed = candidates.filter(el => {
          if (el.getAttribute('aria-expanded') === 'true') return false;
          const card = el.closest('.pgn_collapsible, .collapsible-card-lg, .outline-item, li');
          if (card && (card.classList.contains('is-open') || card.classList.contains('is-opened'))) return false;
          if (el.getAttribute('aria-expanded') === 'false') return true;
          if (card && card.querySelector(':scope > .collapsible-body a[href], :scope > ol a[href], :scope > ul a[href]')) return false;
          if (card && card.querySelector('a[href*="type@"], a[href*="jump_to"], a[href*="courseware"], a[href*="block-v1:"]')) {
            // Nested closed subsection: expand if this trigger does not already contain the links.
            return !el.contains(card.querySelector('a[href]'));
          }
          return !!card;
        });
        const outer = closed.filter(el => !closed.some(o => o !== el && o.contains(el)));
        outer.forEach(el => el.click());
        return outer.length;
      }).catch(() => 0);
      if (!n) break;
      await this.sleep(800);
    }
  }

  // Mode an outline item belongs to, when its type is clear before opening it: graded subsections on
  // the Progress page, plus TSU naming ("Quiz :" / "Sheet :" on Language; แบบฝึก / แบบทดสอบ /
  // Pre Test / วิดีโอ / เอกสาร / part N / แนะนำรายวิชา on identity and other GE courses). '' = unknown.
  outlineItemKind(item, progressData) {
    const seqId = h => this.seqIdFromHref(h);
    const rows = (progressData && progressData.rows) || [];
    if (rows.some(r => (seqId(r.href) && seqId(r.href) === seqId(item.href))
      || (r.name && r.name === item.name && r.section && item.section && r.section === item.section))) return 'quiz';
    const name = String(item.name || '');
    const section = String(item.section || '');
    if (/(?:quiz|exercise|practice|exam|pre[\s-]?test|post[\s-]?test|แบบทดสอบ|แบบฝึก(?:หัด)?|ข้อสอบ|วัดผล|ก่อนเรียน|หลังเรียน)/i.test(name)
      || /^(?:pre[\s-]?test|post[\s-]?test|แบบทดสอบ|ข้อสอบ)$/i.test(section.trim())) return 'quiz';
    if (/(?:video|lecture|วิดีโอ|วีดีโอ|คลิป|บรรยาย)/i.test(name)
      || /^(?:part|ตอนที่|ส่วนที่)\s*\d+\b/i.test(name)
      || /^แนะนำรายวิชา$/i.test(name.trim())) return 'video';
    if (/(?:sheet|document|html|pdf|slide|เอกสาร|ชีท|ใบงาน|สไลด์)/i.test(name)) return 'doc';
    if (item && (item.iconKind === 'quiz' || item.iconKind === 'video' || item.iconKind === 'doc')) return item.iconKind;
    return '';
  }

  // Course tab sweep: open every outline item that does not show the filled check, work it with the
  // normal unit logic (quiz: only unsubmitted problems; video; sheet/doc), go back to the Course tab
  // and re-check, up to outlineMaxPasses passes. Items that cannot be finished are logged with why.
  // Returns { readable, open } (open = items still unchecked at the end).
  async courseOutlineSweep(progressData) {
    const NAMES = { quiz: 'แบบฝึก', video: 'วิดีโอ', doc: 'เอกสาร' };
    const label = i => `${i.section ? i.section + ' › ' : ''}${i.name}`;
    const keyOf = i => [i.section || '', i.name || '', this.seqIdFromHref(i.href) || i.href.split('#')[0]].join('|');
    const givenUp = new Map();
    const opens = new Map();
    const quizTries = new Map();
    const notes = new Map();
    const maxPasses = this.outlineMaxPasses;
    let outline = null;
    let open = [];
    this.setStatus('running', 'Checking Course outline');
    this.log(`📚 เปิดแท็บ Course เพื่อตรวจทุกรายการในโครงสร้างรายวิชา (ติ๊กทึบ = เสร็จ, วงกลมเทาโปร่ง = ยังไม่เสร็จ)...`);

    for (let pass = 1; !this.shouldStop; pass++) {
      outline = await this.openCourseOutline();
      if (!outline) {
        this.log(`⚠️ อ่านโครงสร้างรายวิชาในแท็บ Course ไม่ได้ (ไม่พบรายการบทเรียน) — ใช้วิธีเดิมแทน`, 'warn');
        return { readable: false, open: [] };
      }
      // Filled check (done === true) = already complete → never open, skip immediately.
      const checked = outline.items.filter(i => i.done === true);
      open = outline.items.filter(i => i.done !== true);
      const unknown = open.filter(i => i.done === null);
      this.log(`📚 [Course tab ตรวจครั้งที่ ${pass}] ทั้งหมด ${outline.items.length} รายการ | ติ๊กแล้ว ${checked.length} | ยังไม่ติ๊ก ${open.length}${unknown.length ? ` (อ่านไอคอนไม่ได้ ${unknown.length})` : ''}`);
      if (checked.length) {
        this.log(`⏭️ [ข้ามทันที] ${checked.length} รายการขึ้นติ๊กถูกแล้ว — ไม่เปิดทำ: ${checked.map(label).join(', ')}`);
      }
      if (outline.items.length) {
        const pctPass = Math.round((checked.length * 100) / outline.items.length);
        this.setStatus('running', `Progress ${pctPass}% (${checked.length}/${outline.items.length})`);
      }
      this.onOutline({
        pass, total: outline.items.length,
        checked: checked.map(i => ({ section: i.section, name: i.name, href: i.href })),
        open: open.map(i => ({ section: i.section, name: i.name, href: i.href, state: i.done === null ? 'unknown' : 'incomplete' }))
      });
      if (!open.length) {
        this.log(`✅ ทุกรายการในแท็บ Course ขึ้นติ๊กครบแล้ว`);
        return { readable: true, open };
      }
      const todo = open.filter(i => !givenUp.has(keyOf(i)));
      if (!todo.length || pass > maxPasses) break;
      todo.forEach(i => this.log(`   ○ ${label(i)}${i.done === null ? ' (อ่านไอคอนไม่ได้ — เปิดตรวจ)' : ''}`));

      let pendingDirectOpen = false;
      for (const [index, item] of todo.entries()) {
        if (this.shouldStop) break;
        const key = keyOf(item);
        // Re-read this row's icon on the Course tab — if it filled since the last item, skip.
        const liveOutline = await this.page.evaluate(parseCourseOutline).catch(() => null);
        const liveHit = liveOutline && (liveOutline.items || []).find(i =>
          (item.hrefAttr && i.hrefAttr === item.hrefAttr)
          || i.href === item.href
          || (item.section && i.section === item.section && i.name === item.name
            && this.seqIdFromHref(i.href) === this.seqIdFromHref(item.href)));
        const live = liveHit ? liveHit.done : null;
        if (live === true) {
          this.log(`⏭️ [ข้ามทันที] ${label(item)} — ขึ้นติ๊กถูกแล้ว (ไม่เปิดทำ)`);
          continue;
        }
        const kind = this.outlineItemKind(item, progressData);
        const quizOnly = this.modes.has('quiz') && !this.modes.has('video') && !this.modes.has('doc');
        if (kind && !this.modes.has(kind)) {
          givenUp.set(key, `ไม่ได้เลือกให้ทำ${NAMES[kind]}`);
          this.log(`⏭️ [ข้ามตามที่เลือก] ${label(item)} — เป็น${NAMES[kind]} แต่ไม่ได้เลือกให้ทำ${NAMES[kind]}`);
          continue;
        }
        if (quizOnly && kind !== 'quiz') {
          givenUp.set(key, 'ไม่ได้เลือกให้ทำวิดีโอ/เอกสาร');
          this.log(`⏭️ [ข้ามตามที่เลือก] ${label(item)} — ไม่ใช่แบบฝึก (เลือกทำเฉพาะแบบฝึก จึงไม่เปิดเข้าหน้านี้)`);
          continue;
        }
        opens.set(key, (opens.get(key) || 0) + 1);
        this.log(`🎯 [Course tab] เปิดทำ: ${label(item)} (ครั้งที่ ${opens.get(key)})`);
        if (pendingDirectOpen) this.log(`⏭️ อ่านเอกสารครบแล้ว — เปิดรายการถัดไปจากโครงสร้างวิชา: ${label(item)}`);
        const res = await this.workOutlineItem(item, { expectQuiz: kind === 'quiz', direct: pendingDirectOpen });
        pendingDirectOpen = res.endedOnDocument && index < todo.length - 1;
        if (this.shouldStop) break;
        const didQuiz = (res.outcomes || []).includes('quiz');
        if (didQuiz) quizTries.set(key, (quizTries.get(key) || 0) + 1);
        const worked = (res.outcomes || []).filter(o => o && !o.startsWith('skip:') && o !== 'complete' && o !== 'need-quiz');
        const skipped = [...new Set((res.outcomes || []).filter(o => o && o.startsWith('skip:')).map(o => NAMES[o.slice(5)]))];
        const stuckQs = [...this.leftovers.values()].filter(l => (res.urls || new Set()).has(String(l.url).split('#')[0]));
        if (stuckQs.length) {
          givenUp.set(key, `แบบฝึกมี ${stuckQs.length} ข้อที่ไม่มีเฉลยที่ใช้ได้ (ไม่สุ่มตอบ/ไม่ส่ง)`);
        } else if (kind === 'quiz' && didQuiz && this.lastQuizAllDone && quizTries.get(key) >= 2) {
          givenUp.set(key, `ตรวจแบบทดสอบแล้ว ${opens.get(key)} ครั้ง แต่ Course tab ยังไม่ขึ้นติ๊ก`);
        } else if (kind === 'quiz' && !didQuiz) {
          notes.set(key, 'เปิดแล้วยังไม่พบช่องตอบแบบทดสอบ (ชีท/วิดีโอนำ) — จะเปิดใหม่');
          if ((opens.get(key) || 0) >= maxPasses) {
            givenUp.set(key, `เปิดแล้ว ${opens.get(key)} ครั้งยังไม่พบช่องตอบแบบทดสอบ`);
          }
        } else if (!didQuiz && !worked.length && skipped.length) {
          givenUp.set(key, `ไม่ได้เลือกให้ทำ${skipped.join('/')}`);
        } else if (!didQuiz && !worked.length && (res.outcomes || []).length && kind !== 'quiz') {
          givenUp.set(key, `ทุกหน่วยในนี้ขึ้นติ๊กแล้ว แต่ Course tab ยังไม่ติ๊ก (อาจมีหน่วยที่ยังไม่เปิดให้เรียน/ซ่อนอยู่)`);
        } else if ((res.outcomes || []).includes('video-incomplete')) {
          notes.set(key, 'ยังยืนยันการเล่นช่วงท้ายไม่ได้ — จะเปิดตรวจอีกครั้ง');
        } else if (!(res.outcomes || []).length) {
          notes.set(key, 'เปิดแล้วไม่พบหน่วยเรียน');
        } else {
          notes.set(key, `ทำแล้ว (${[...new Set(worked)].map(o => NAMES[o] || o).join('/')}) แต่ยังไม่ขึ้นติ๊ก`);
        }
        // After a terminal document, use the next outline link directly. Refresh checkmarks
        // at the next pass, or as usual after any item that does not end on a document.
        if (!this.shouldStop && !pendingDirectOpen) {
          const afterOutline = await this.openCourseOutline();
          if (afterOutline && afterOutline.items && afterOutline.items.length) {
            const doneNow = afterOutline.items.filter(i => i.done === true).length;
            const totalNow = afterOutline.items.length;
            const pctNow = Math.round((doneNow * 100) / totalNow);
            this.setStatus('running', `Progress ${pctNow}% (${doneNow}/${totalNow})`);
          }
        }
      }
    }

    if (open.length) {
      this.log(`⚠️ Course tab ยังมี ${open.length} รายการที่ไม่ขึ้นติ๊ก:`, 'warn');
      open.forEach(i => {
        const key = keyOf(i);
        const qt = quizTries.get(key) || 0;
        const op = opens.get(key) || 0;
        let why = givenUp.get(key);
        if (!why && qt) {
          why = `ทำแบบทดสอบแล้ว ${qt} ครั้ง${qt >= maxPasses ? ` (ครบจำนวนรอบสูงสุด ${maxPasses} รอบ)` : ' แต่ยังไม่ขึ้นติ๊ก'}`;
        } else if (!why && op) {
          why = `${notes.get(key) || 'ยังไม่ขึ้นติ๊ก'} — เปิดทำแล้ว ${op} ครั้ง`;
          if (op >= maxPasses) why += ` (ครบจำนวนรอบสูงสุด ${maxPasses} รอบ)`;
        } else if (!why) {
          why = 'ยังไม่ได้เปิดทำ';
        }
        this.log(`   • ${label(i)} — ${why}${i.done === null ? ` [อ่านสถานะไอคอนไม่ได้: ${i.how}]` : ''}`, 'warn');
      });
    }
    return { readable: true, open };
  }

  // Opens one outline subsection (its link on the Course tab; direct URL as fallback) and works it.
  async workOutlineItem(item, opts = {}) {
    const link = !opts.direct && item.hrefAttr ? await this.page.$(`a[href="${item.hrefAttr.replace(/["\\]/g, '\\$&')}"]`).catch(() => null) : null;
    if (link && await link.isVisible().catch(() => false)) {
      await link.scrollIntoViewIfNeeded().catch(() => {});
      await link.click().catch(() => {});
      await this.page.waitForURL(u => !/\/home(?:[/?#]|$)/.test(String(u)), { timeout: 15000 }).catch(() => {});
    } else {
      const navigation = opts.parallel ? { timeout: 20000, waitUntil: 'domcontentloaded' } : { timeout: 60000 };
      await this.page.goto(item.href, navigation).catch(e => {
        if (opts.parallel) throw e;
        this.log(`Nav warning: ${e.message}`, 'warn');
      });
    }
    await this.page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
    await this.waitForTargetSequence(item.href, item.section);
    const res = opts.parallel
      ? await this.workParallelSequence(item, opts.retry, opts.onKinds)
      : await this.workSequence({ expectQuiz: !!opts.expectQuiz, href: item.href });
    // Let completion events (video 95%, viewed HTML) reach the server before re-reading the outline.
    if (!res.endedOnDocument) await this.sleep(1500);
    return res;
  }

  async walkFromFirstUnit() {
    const home = `${new URL(this.page.url()).origin}/learning/course/${this.courseId}/home`;
    await this.page.goto(home, { timeout: 60000 }).catch(() => {});
    await this.sleep(2500);
    await this.expandCourseOutline();
    const first = await this.page.$('ol.outline-sections a[href*="block-v1:"], .course-outline a[href*="block-v1:"], #courseHome-outline a[href*="block-v1:"], #course-outline-block-tree a[href], main a[href*="type@sequential"], main a[href*="jump_to"], main a[href*="/courseware/"]').catch(() => null);
    if (first) {
      await first.click().catch(() => {});
      await this.page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
      await this.sleep(2000);
    } else {
      await this.enterCourseFromOutline();
    }
    for (let n = 0; n < 500 && !this.shouldStop; n++) {
      const pos = await this.getSequencePosition();
      if (pos.known && pos.activeIndex >= 0 && pos.tabs[pos.activeIndex] && pos.tabs[pos.activeIndex].done) {
        const after = pos.tabs.slice(pos.activeIndex + 1);
        const nextTodo = after.find(t => !t.done);
        if (nextTodo) {
          const skipped = after.filter(t => t.index < nextTodo.index).map(t => t.index + 1);
          this.log(`⏭️ [ข้ามหน่วยสีเขียว] ข้ามหน่วยที่ ${[pos.activeIndex + 1, ...skipped].join(', ')} → ไปหน่วยที่ ${nextTodo.index + 1}/${pos.total}`);
          if (await this.clickSequenceTab(nextTodo.index)) continue;
        } else if (pos.activeIndex < pos.total - 1) {
          this.log(`⏭️ [ข้ามหน่วยสีเขียว] หน่วยที่เหลือในบทนี้ขึ้นติ๊กสีเขียวครบแล้ว → ข้ามไปท้ายบทเพื่อกด Next`);
          await this.clickSequenceTab(pos.total - 1);
          if (this.shouldStop || !(await this.advanceNextUnit())) return;
          continue;
        }
      }
      await this.processCurrentUnit();
      if (this.shouldStop || this.lastUnitOutcome === 'video-incomplete') return;
      const afterPos = await this.getSequencePosition();
      if (afterPos.known && afterPos.activeIndex >= 0 && !afterPos.isLast) {
        const after = afterPos.tabs.slice(afterPos.activeIndex + 1);
        const nextTodo = after.find(t => !t.done);
        if (nextTodo && nextTodo.index > afterPos.activeIndex + 1) {
          const skipped = after.filter(t => t.index < nextTodo.index).map(t => t.index + 1);
          if (await this.clickSequenceTab(nextTodo.index, `⏭️ [ข้ามหน่วยสีเขียว] ข้ามหน่วยที่ ${skipped.join(', ')} → ไปหน่วยที่ ${nextTodo.index + 1}/${afterPos.total}`)) continue;
        } else if (!nextTodo && after.length) {
          this.log(`⏭️ [ข้ามหน่วยสีเขียว] หน่วยที่เหลือ (${after.map(t => t.index + 1).join(', ')}) ขึ้นติ๊กสีเขียวครบแล้ว → ข้ามไปท้ายบทเพื่อกด Next`);
          await this.clickSequenceTab(afterPos.total - 1);
        }
      }
      if (!(await this.advanceNextUnit())) return;
    }
  }

  // Remembers a unit of a selected type that still has no green check after the bot worked on it.
  async noteIfLeftIncomplete() {
    for (let i = 0; i < 6 && !this.shouldStop; i++) {
      const r = await this.page.evaluate(`(${unitCompletionProbe})(${problemDoneReason})`).catch(() => null);
      if (!r || r.navDone || !r.hasNav) return;
      await new Promise(res => setTimeout(res, 500));
    }
    if (this.lastHandledType === 'video' || this.lastHandledType === 'doc') this.leftIncomplete.add(this.page.url());
  }

  pause() {
    this.isPaused = true;
    this.setStatus('paused', 'Paused by user');
    this.log(`⏸️ [คำสั่งผู้ใช้] บอทหยุดทำงานชั่วคราวแล้ว (Paused)`);
  }

  resume() {
    this.isPaused = false;
    this.setStatus('running', 'Resumed by user');
    this.log(`▶️ [คำสั่งผู้ใช้] บอทกลับมาทำงานต่อแล้ว (Resumed)`);
  }

  async stop() {
    this.shouldStop = true;
    this.setStatus('stopped', 'Stopped by user');
    this.log(`⏹️ [คำสั่งผู้ใช้] ยกเลิกการทำงาน กำลังปิดเบราว์เซอร์...`);
    if (this.browserContext) {
      await this.browserContext.close().catch(() => {});
    }
    process.exit(0);
  }
}

module.exports = AutomationWorker;
module.exports.parseCourseOutline = parseCourseOutline;
module.exports.parseProgressPage = parseProgressPage;
module.exports.unitCompletionProbe = unitCompletionProbe;
module.exports.problemDoneReason = problemDoneReason;
module.exports.sequencePosition = sequencePosition;
