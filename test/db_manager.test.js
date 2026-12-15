const { test } = require('node:test');
const assert = require('node:assert');
const db = require('../db_manager');

test('normalization: NBSP, zero-width, entities, curly quotes, decomposed SARA AM', () => {
  assert.strictEqual(db.looseKey('สีประจำ\u200bมหาวิทยาลัย&nbsp;ทักษิณ'), db.looseKey('สีประจำมหาวิทยาลัยทักษิณ'));
  assert.strictEqual(db.looseKey('ประจ\u0e4d\u0e32'), db.looseKey('ประจำ'));
  assert.strictEqual(db.normalizeText('I don’t  know…'), "i don't know...");
});

test('matchChoice never matches an empty label (root cause of "always first choice")', () => {
  assert.strictEqual(db.matchChoice(['', 'star', 'sequel'], 'sequel').index, 2);
  assert.strictEqual(db.matchChoice(['', ''], 'sequel'), null);
  assert.strictEqual(db.matchChoice(['animated', 'star'], 'sequel'), null);
});

test('matchChoice prefers exact over substring and skips known wrong answers', () => {
  assert.strictEqual(db.matchChoice(["can't", 'can', 'could'], 'can').index, 1);
  assert.strictEqual(db.matchChoice(['ฟ้า-ขาว', 'เทา–ฟ้า'], 'เทา-ฟ้า').index, 1);
  assert.strictEqual(db.matchChoice(['การรู้เท่าทันสื่อและสารสนเทศ', 'ถูกทุกข้อ'], 'การรู้เท่าทันสื่อและข้อมูลสารสนเทศ').index, 0);
});

test('courseUrl returns the stored TSUGE000111 learning MFE URL', () => {
  const url = db.courseUrl('TSUGE000111');
  assert.ok(url.includes('TSUGE000111'), url);
  assert.ok(url.includes('Life_skills_and_Personal_development'), url);
  assert.strictEqual(db.courseUrl('NO-SUCH-COURSE'), '');
});

test('resolveSection understands Thai and English section names', () => {
  assert.strictEqual(db.resolveSection('TSUGE000271', 'แบบทดสอบ บทที่ 2 | Course'), 'แบบทดสอบ : บทที่ 2');
  assert.strictEqual(db.resolveSection('TSUGE00152', 'Unit 3: Chapter 1.1 Food'), 'Unit 3 Chapter 1.1');
  assert.strictEqual(db.resolveSection('TSUGE00152', 'Unit 5 Chapter 1 #2'), 'Unit 5 Chapter 1 #2');
  assert.strictEqual(db.resolveSection('TSUGE000111', 'แบบทดสอบหลังเรียน'), 'แบบทดสอบหลังเรียน (Post-Test)');
  assert.ok(db.courseUrl('TSUGE000111').includes('Life_skills_and_Personal_development+TSUGE000111+2024_T2'));
});

test('near-identical Thai stems resolve to their own entry', () => {
  const d = db.decideResponse({
    courseCode: 'TSUGE000271',
    texts: ['ข้อใดถือเป็นการใช้ประโยชน์จากโอกาสที่เกิดขึ้นของผู้ประกอบการ'],
    choices: ['ถูกทุกข้อ', 'การนำเสนอสินค้าและบริการใหม่', 'การหาตลาดใหม่'],
    section: 'แบบทดสอบ : บทที่ 2'
  });
  assert.strictEqual(d.action, 'choice');
  assert.strictEqual(d.choiceText, 'การนำเสนอสินค้าและบริการใหม่');
});

test('unconfirmed chapter item never borrows a known-wrong answer from the Post-Test copy', () => {
  const d = db.decideResponse({
    courseCode: 'TSUGE000271',
    texts: ['เจนกำลังสร้าง Persona หรือตัวอย่างของคนที่อาจจะเป็นลูกค้ามีทั้งอายุ เพศ และอาชีพ เจนกำลังอยู่ในขั้นตอนใดของ Design Thinking'],
    choices: ['Empathize เพราะเจนกำลังทำความเข้าใจลูกค้า', 'Define เพราะเจนกำลังหาว่าลูกค้ามีปัญหาอะไร', 'Ideate เพราะเจนกำลังระดมความคิด'],
    section: 'แบบทดสอบ : บทที่ 5'
  });
  assert.notStrictEqual(d.choiceText, 'Empathize เพราะเจนกำลังทำความเข้าใจลูกค้า');
});

test('no match is reported instead of defaulting to a choice', () => {
  const d = db.decideResponse({ courseCode: 'TSUGE000111', texts: ['คำถามที่ไม่มีในฐาน'], choices: ['ก', 'ข'] });
  assert.strictEqual(d.action, 'skip');
});

test('TSUGE000111 chapter 1,2,4,5,6 have confirmed answers; Post-Test reuses those stems', () => {
  const pick = (section, question, choices, want) => {
    const d = db.decideResponse({ courseCode: 'TSUGE000111', section, texts: [question], choices });
    assert.strictEqual(d.action, 'choice', `${section}: ${question} → ${d.reason || d.action}`);
    assert.strictEqual(d.choiceText, want, `${section}: ${question}`);
    assert.strictEqual(d.match && d.match.status, 'confirmed', `${section}: ${question} status`);
  };
  pick('บทที่ 1 อัตลักษณ์มหาวิทยาลัยทักษิณ', 'เดิมมหาวิทยาลัยทักษิณมีชื่อว่าอะไร',
    ['วิทยาลัยวิชาการศึกษาสงขลา', 'มหาวิทยาลัยศรีนครินทรวิโรฒ วิทยาเขตภาคใต้', 'ถูกทุกข้อ'], 'ถูกทุกข้อ');
  pick('บทที่ 2 ความเป็นพลเมือง', 'ข้อใดคือความเคารพและดูแลรักษาสาธารณสมบัติ',
    ['ไม่ทำความเสียหายต่อสถานที่ราชการ โบราณสถาน', 'อื่น ๆ'], 'ไม่ทำความเสียหายต่อสถานที่ราชการ โบราณสถาน');
  pick('บทที่ 4 ทักษะการสื่อสาร', 'กระบวนการสื่อสารที่มีประสิทธิภาพ ใช้โมเดลฯ ในข้อใด',
    ['SMCR', 'SMCR+F'], 'SMCR+F');
  pick('บทที่ 5 บุคลิกภาพและความเป็นผู้นำ', 'ข้อใดกล่าวถูกต้องเกี่ยวกับผู้นำแบบมุ่งคน (Consideration Leadership)',
    ['มีลักษณะของการดูแลเอาใจใส่ดูแลทุกข์สุขและสร้างความสัมพันธ์อันดีกับผู้ปฏิบัติงาน', 'อื่น ๆ'],
    'มีลักษณะของการดูแลเอาใจใส่ดูแลทุกข์สุขและสร้างความสัมพันธ์อันดีกับผู้ปฏิบัติงาน');
  pick('บทที่ 6 Design Thinking และ Appreciative Inquiry', 'ข้อใดคือ Design Thinking สำหรับการสร้างอัตลักษณ์ให้กับองค์กร',
    ['ถูกทุกข้อ', 'อื่น ๆ'], 'ถูกทุกข้อ');
  const course = db.courses.find(c => c.course_code === 'TSUGE000111');
  const counts = Object.fromEntries(course.sections.map(s => [s.section, (s.questions || []).length]));
  assert.strictEqual(counts['บทที่ 1 อัตลักษณ์มหาวิทยาลัยทักษิณ'], 10);
  assert.strictEqual(counts['บทที่ 2 ความเป็นพลเมือง'], 10);
  assert.strictEqual(counts['บทที่ 3 ทักษะในศตวรรษที่ 21'], 10);
  assert.strictEqual(counts['บทที่ 4 ทักษะการสื่อสาร'], 10);
  assert.strictEqual(counts['บทที่ 5 บุคลิกภาพและความเป็นผู้นำ'], 10);
  assert.strictEqual(counts['บทที่ 6 Design Thinking และ Appreciative Inquiry'], 10);
  assert.strictEqual(counts['แบบทดสอบหลังเรียน (Post-Test)'], 0);
  const post = db.decideResponse({
    courseCode: 'TSUGE000111',
    section: db.resolveSection('TSUGE000111', 'Post Test | แบบทดสอบความรู้หลังเรียน (Post-Test)'),
    texts: ['สีประจำมหาวิทยาลัยทักษิณคือสีอะไร'],
    choices: ['ฟ้า-ขาว', 'แดง-เหลือง', 'เทา–ฟ้า']
  });
  assert.strictEqual(post.action, 'choice');
  assert.strictEqual(post.choiceText, 'เทา–ฟ้า');
});

test('inferred entries are answered and flagged; a known-wrong option is never picked', () => {
  const tsu = 'TSUGE00152';
  const meat = db.decideResponse({ courseCode: tsu, section: 'Unit 3 Chapter 1.1', choices: ['tuna', 'crab', 'oysters', 'beef'],
    texts: ['Ann rarely eats red meat these days; just some _____ from time to time.'] });
  assert.strictEqual(meat.choiceText, 'beef');
  assert.strictEqual(meat.inferred, true);
  const visit = db.decideResponse({ courseCode: tsu, section: 'Unit 2 Chapter 3', choices: ['can', "don't have to", 'should', 'must'], texts: ['You ______ visit them.'] });
  assert.strictEqual(visit.choiceText, 'should');
});

test('user-supplied and newly confirmed answers are picked from the live options', () => {
  const tsu = 'TSUGE00152';
  const produce = db.decideResponse({ courseCode: tsu, section: 'Unit 4 Chapter 2', choices: ['producter', 'producement', 'produceion', 'refused'],
    texts: ['6. Which noun formed from the verb produce, can be used to fill in the blank? “As a result, the cotton ____ went up.”'] });
  assert.strictEqual(produce.choiceText, 'refused');
  const p = db.decideProblem({ courseCode: tsu, section: 'Unit 4 Chapter 2', slots: [{ kind: 'choice', choices: ['producter', 'producement', 'produceion', 'refused'] }],
    texts: ['6. Which noun formed from the verb produce, can be used to fill in the blank? “As a result, the cotton ____ went up.”'] });
  assert.deepStrictEqual([p.action, p.userSupplied, p.inferred, p.match.status], ['fill', true, false, 'user_supplied']);
  for (const section of ['Unit 3 Chapter 3', '']) {
    const rather = db.decideResponse({ courseCode: tsu, section, choices: ['staying', 'to stay', 'stay'], texts: ["I'd rather _______ here if you don't mind."] });
    assert.strictEqual(rather.choiceText, 'to stay', section);
  }
  const r = db.decideProblem({ courseCode: tsu, section: 'Unit 3 Chapter 3', slots: [{ kind: 'choice', choices: ['staying', 'to stay', 'stay'] }], texts: ["9. I'd rather _______ here if you don't mind."] });
  assert.strictEqual(r.match.status, 'confirmed');
});

test('block titles and short generic text never fuzzy-match a bank entry', () => {
  for (const t of ['problem', 'Dropdown', 'Multiple Choice', 'Directions: 1. Complete this shopping list with a/an.']) {
    const d = db.decideProblem({ courseCode: 'TSUGE00152', section: 'Unit 5 Chapter 3', texts: [t], slots: [{ kind: 'text' }], problemIndex: 0, problemCount: 7 });
    assert.strictEqual(d.action, 'skip', t);
  }
  // Same texts with the page's block count equal to the bank section: block N is bank question N.
  const d = db.decideProblem({ courseCode: 'TSUGE00152', section: 'Unit 5 Chapter 3', texts: ['problem'], slots: [{ kind: 'text' }], problemIndex: 9, problemCount: 20 });
  assert.deepStrictEqual([d.action, d.answer, d.match.method], ['fill', 'an', 'block-position']);
});

test('multi-blank answers map to slots in order; dropdown options match across apostrophe styles', () => {
  const d = db.decideProblem({ courseCode: 'TSUGE00152', section: 'Unit 4 Chapter 4',
    texts: ['1. They __(1)__ (not/go) back home if you __(2)__ (pay) them.'],
    slots: [{ kind: 'select', choices: ['won’t go', 'wouldn’t go'] }, { kind: 'select', choices: ['pay', 'paid'] }] });
  assert.deepStrictEqual(d.fills.map(f => f.choiceText), ['wouldn’t go', 'paid']);
  const t = db.decideProblem({ courseCode: 'TSUGE00152', section: 'Unit 4 Chapter 4',
    texts: ['14. If the weather ________ better, we ________ to the park.'], slots: [{ kind: 'text' }, { kind: 'text' }] });
  assert.deepStrictEqual(t.fills.map(f => f.value), ['were', 'would go']);
  const one = db.decideProblem({ courseCode: 'TSUGE00152', section: 'Unit 4 Chapter 4',
    texts: ['1. They __(1)__ (not/go) back home if you __(2)__ (pay) them.'], slots: [{ kind: 'select', choices: ['wouldn’t go', 'paid'] }] });
  assert.strictEqual(one.action, 'skip', 'a two-part answer is never forced into one slot');
});

test('TSUGE00156 (ภาวะผู้นำยุคดิจิทัล): all 8 chapters (80 Qs) and Post-Test (87 Qs) resolve accurately', () => {
  const course = db.courses.find(c => c.course_code === 'TSUGE00156');
  assert.ok(course, 'TSUGE00156 must exist in tsu_answers.json');
  assert.strictEqual(course.course_name, 'ภาวะผู้นำยุคดิจิทัล');
  const counts = Object.fromEntries(course.sections.map(s => [s.section, (s.questions || []).length]));
  for (let b = 1; b <= 8; b++) {
    assert.strictEqual(counts[`บทที่ ${b}`], 10, `บทที่ ${b} must have 10 questions`);
    assert.strictEqual(db.resolveSection('TSUGE00156', `บทที่ ${b} จิตวิทยาและผู้นำ | แบบทดสอบหลังบทเรียน`), `บทที่ ${b}`);
  }
  assert.strictEqual(counts['แบบทดสอบหลังเรียน (Post-Test)'], 87);
  assert.strictEqual(db.resolveSection('TSUGE00156', 'Post-test | แบบทดสอบหลังเรียน'), 'แบบทดสอบหลังเรียน (Post-Test)');

  // Verify every question in every section matches its own answer when presented with distractors
  for (const sec of course.sections) {
    for (const q of sec.questions) {
      const choices = ['ตัวเลือกหลอก 1', q.correct_answer, 'ตัวเลือกหลอก 2'];
      const d = db.decideResponse({ courseCode: 'TSUGE00156', section: sec.section, texts: [q.question], choices });
      assert.strictEqual(d.action, 'choice', `${sec.section}: ${q.question}`);
      assert.strictEqual(d.choiceText, q.correct_answer, `${sec.section}: ${q.question}`);
    }
  }

  // Numbered stems on live Post-Test (10., 20., ..., 80.) match exact entry
  const q10 = db.decideResponse({
    courseCode: 'TSUGE00156',
    section: 'แบบทดสอบหลังเรียน (Post-Test)',
    texts: ['10. การพัฒนาคนในยุคดิจิทัลควรเน้นที่อะไร?'],
    choices: ['การลดต้นทุน', 'การสร้างวัฒนธรรมการเรียนรู้', 'การเพิ่มเวลาทำงาน']
  });
  assert.strictEqual(q10.choiceText, 'การสร้างวัฒนธรรมการเรียนรู้');

  const q81 = db.decideResponse({
    courseCode: 'TSUGE00156',
    section: 'แบบทดสอบหลังเรียน (Post-Test)',
    texts: ['80. การคิดเชิงสร้างสรรค์สามารถช่วยแก้ปัญหาใดในสังคมไทย?'],
    choices: ['การสร้างโอกาสให้กับผู้ที่ขาดโอกาสในสังคม', 'การผูกขาดตลาด']
  });
  assert.strictEqual(q81.choiceText, 'การสร้างโอกาสให้กับผู้ที่ขาดโอกาสในสังคม');

  // Q31 unconfirmed/inferred: never picks the 3 known wrong options, picks the untried one
  const q31 = db.decideResponse({
    courseCode: 'TSUGE00156',
    section: 'แบบทดสอบหลังเรียน (Post-Test)',
    texts: ['ข้อใดต่อไปนี้เป็นคุณลักษณะที่สำคัญของพลเมืองดิจิทัล?'],
    choices: [
      'การใช้เทคโนโลยีอย่างมีความรับผิดชอบ',
      'การใช้เทคโนโลยีดิจิทัลอย่างไม่ระมัดระวัง',
      'การเผยแพร่ข้อมูลส่วนบุคคลอย่างเปิดเผย',
      'การละเมิดสิทธิของผู้อื่นในโลกออนไลน์'
    ]
  });
  assert.strictEqual(q31.action, 'choice');
  assert.strictEqual(q31.choiceText, 'การละเมิดสิทธิของผู้อื่นในโลกออนไลน์');
  assert.strictEqual(q31.inferred, true);
});

test('TSUPT00014 (ฟาร์มสุขปลูกเอง): all 5 chapters (50 Qs), Post-Test (30 Qs), URL, and Ch4 vs Post-Test seed packet item resolve accurately', () => {
  const course = db.courses.find(c => c.course_code === 'TSUPT00014');
  assert.ok(course, 'TSUPT00014 must exist in tsu_answers.json');
  assert.strictEqual(course.course_name, 'ฟาร์มสุขปลูกเอง');
  assert.ok(db.courseUrl('TSUPT00014').includes('Life_skills_and_Personal_development+TSUPT00014+2024_T2'));

  const counts = Object.fromEntries(course.sections.map(s => [s.section, (s.questions || []).length]));
  for (let b = 1; b <= 5; b++) {
    assert.strictEqual(counts[`บทที่ ${b}`], 10, `บทที่ ${b} must have 10 questions`);
    assert.strictEqual(db.resolveSection('TSUPT00014', `บทที่ ${b} | แบบทดสอบ`), `บทที่ ${b}`);
    assert.strictEqual(db.resolveSection('TSUPT00014', `Chapter ${b} | Quiz`), `บทที่ ${b}`);
    assert.strictEqual(db.resolveSection('TSUPT00014', `Unit ${b} | Quiz`), `บทที่ ${b}`);
  }
  assert.strictEqual(counts['แบบทดสอบหลังเรียน (Post-Test)'], 30);
  assert.strictEqual(db.resolveSection('TSUPT00014', 'Post-test'), 'แบบทดสอบหลังเรียน (Post-Test)');

  // Verify every question in every section matches its own answer
  for (const sec of course.sections) {
    for (const q of sec.questions) {
      const choices = ['ตัวเลือกหลอก 1', q.correct_answer, 'ตัวเลือกหลอก 2'];
      const d = db.decideResponse({ courseCode: 'TSUPT00014', section: sec.section, texts: [q.question], choices });
      assert.strictEqual(d.action, 'choice', `${sec.section}: ${q.question}`);
      assert.strictEqual(d.choiceText, q.correct_answer, `${sec.section}: ${q.question}`);
    }
  }

  // Ch1 Q7: "จ. ถูกทุกข้อ" also matches plain "ถูกทุกข้อ"
  const ch1q7 = db.decideResponse({
    courseCode: 'TSUPT00014',
    section: 'บทที่ 1',
    texts: ['ข้อใดคือประโยชน์ของต้นอ่อนงอก'],
    choices: ['ก. มีวิตามินสูง', 'ถูกทุกข้อ']
  });
  assert.strictEqual(ch1q7.choiceText, 'ถูกทุกข้อ');

  // Ch4 Q7 vs Post-test Q17: same stem, different graded answer per section
  const seedStem = 'ในซองเมล็ดพันธุ์สิ่งที่ควรระบุให้กับผู้บริโภคได้รู้ตามพระราชบัญญัติคุ้มครองพันธุ์พืช พ.ศ. 2542 คือข้อใด';
  const seedChoices = [
    'ชื่อพืช และ เลขทะเบียนขออนุญาตจำหน่ายพืชควบคุม พพ.xxx/xxxx',
    'เปอร์เซ็นต์ความงอก และความบริสุทธิ์ของเมล็ดพันธุ์',
    'ราคาและสถานที่ผลิต'
  ];
  const ch4Seed = db.decideResponse({
    courseCode: 'TSUPT00014',
    section: db.resolveSection('TSUPT00014', 'Chapter 4'),
    texts: [seedStem],
    choices: seedChoices
  });
  assert.strictEqual(ch4Seed.choiceText, 'ชื่อพืช และ เลขทะเบียนขออนุญาตจำหน่ายพืชควบคุม พพ.xxx/xxxx');

  const postSeed = db.decideResponse({
    courseCode: 'TSUPT00014',
    section: db.resolveSection('TSUPT00014', 'Post-test'),
    texts: [seedStem],
    choices: seedChoices
  });
  assert.strictEqual(postSeed.choiceText, 'เปอร์เซ็นต์ความงอก และความบริสุทธิ์ของเมล็ดพันธุ์');
});

test('punctuation-only article options match exactly without selecting an empty label', () => {
  assert.strictEqual(db.matchChoice(['', 'the', '-'], '–').index, 2);
  assert.strictEqual(db.matchChoice(['the / a', '- / -', ''], '- / -').index, 1);
  assert.strictEqual(db.matchChoice(['', 'the'], '-'), null);
  assert.strictEqual(db.matchChoice(['-', 'the'], '-', ['-']), null);
  const postTest = db.decideProblem({
    courseCode: 'TSUGE00152', section: 'แบบทดสอบหลังเรียน (Post-Test)', index: 23,
    texts: ['She goes to ________ school every day by ________ bus.'],
    slots: [{ kind: 'choice', choices: ['the / the', 'the / a', 'the / bus', '- / -', 'a / a'] }]
  });
  assert.strictEqual(postTest.action, 'fill');
  assert.strictEqual(postTest.fills[0].index, 3);
});

test('TSUGE000112 (สงขลาศึกษา): all 6 chapters (77 Qs), Post-Test (40 Qs), merged choices, duplicate Ch6 stems, and Post-Test overrides', () => {
  const course = db.courses.find(c => c.course_code === 'TSUGE000112');
  assert.ok(course, 'TSUGE000112 must exist in tsu_answers.json');
  assert.strictEqual(course.course_name, 'สงขลาศึกษา');
  assert.ok(db.courseUrl('TSUGE000112').includes('Society_and_Politics+TSUGE000112+2024_T2'));

  const expectedCounts = [15, 13, 13, 12, 12, 12];
  for (let b = 1; b <= 6; b++) {
    const secName = db.resolveSection('TSUGE000112', `บทที่ ${b} | แบบทดสอบ`);
    assert.ok(secName.startsWith(`บทที่ ${b}`), `resolved ${secName}`);
    const sec = course.sections.find(s => s.section === secName);
    assert.strictEqual(sec.questions.length, expectedCounts[b - 1], `${secName} count`);
    assert.strictEqual(db.resolveSection('TSUGE000112', `Chapter ${b} | Quiz`), secName);
  }
  const postSec = db.resolveSection('TSUGE000112', 'Post-test');
  assert.strictEqual(postSec, 'แบบทดสอบหลังเรียน (Post-Test)');
  assert.strictEqual(course.sections.find(s => s.section === postSec).questions.length, 40);

  // Ch6 #5 vs #6 duplicate stem with different choice pools
  const ch6Sec = db.resolveSection('TSUGE000112', 'บทที่ 6');
  const natPick = db.decideResponse({
    courseCode: 'TSUGE000112',
    section: ch6Sec,
    texts: ['5. ลักลอบเข้าเมือง ส่วนมากเป็นกลุ่มใด'],
    choices: ['ชาวกัมพูชา', 'ชาวเมียนมา', 'ชาวลาว']
  });
  assert.strictEqual(natPick.choiceText, 'ชาวเมียนมา');
  const routePick = db.decideResponse({
    courseCode: 'TSUGE000112',
    section: ch6Sec,
    texts: ['6. ลักลอบเข้าเมือง ส่วนมากเป็นกลุ่มใด'],
    choices: ['ด่านศุลกากร', 'เส้นทางธรรมชาติ', 'ทางเรือ']
  });
  assert.strictEqual(routePick.choiceText, 'เส้นทางธรรมชาติ');

  // Post-Test merged "( )" options (#20, #21, #32)
  const pt20 = db.decideResponse({
    courseCode: 'TSUGE000112',
    section: postSec,
    texts: ['ยำหัวโหนด เป็นอาหารพื้นเมืองชุมชนใด'],
    choices: ['ชุมชนสทิงหม้อ', 'ชุมชนทะเลสาบสงขลา ( ) ชุมชนบ่อยาง', 'ชุมชนเกาะยอ']
  });
  assert.strictEqual(pt20.choiceText, 'ชุมชนทะเลสาบสงขลา ( ) ชุมชนบ่อยาง');

  const pt32 = db.decideResponse({
    courseCode: 'TSUGE000112',
    section: postSec,
    texts: ['ทะเลสาบสงขลาเป็นทรัพยากรน้ำแบบใด'],
    choices: ['น้ำจืด', 'น้ำเค็ม', 'น้ำกร่อย ( ) น้ำเสีย', 'น้ำบาดาล']
  });
  assert.strictEqual(pt32.choiceText, 'น้ำกร่อย ( ) น้ำเสีย');

  // The remaining Post-Test item uses an inferred answer specific to this section.
  const wildlifeQuestion = ['สถานที่ท่องเที่ยวใด ที่มีการประกาศให้เป็นเขตห้ามล่าสัตว์ ในจังหวัดสงขลา'];
  const wildlifeOptions = ['หาดแก้ว', 'หาดชลาทัศน์', 'ทะเลสาบสงขลา (x) นกน้ำคูขุด', 'อุทยานเขาน้ำค้าง'];
  const pt35 = db.decideResponse({
    courseCode: 'TSUGE000112',
    section: postSec,
    texts: wildlifeQuestion,
    choices: [...wildlifeOptions].reverse()
  });
  assert.strictEqual(pt35.action, 'choice');
  assert.strictEqual(pt35.choiceText, 'อุทยานเขาน้ำค้าง');
  assert.strictEqual(pt35.inferred, true);
  assert.strictEqual(db.decideResponse({
    courseCode: 'TSUGE000112',
    section: postSec,
    texts: wildlifeQuestion,
    choices: [...wildlifeOptions.slice(0, 3), 'นกน้ำคูขุด']
  }).action, 'skip');
  assert.strictEqual(db.decideResponse({
    courseCode: 'TSUGE000112',
    section: db.resolveSection('TSUGE000112', 'บทที่ 5'),
    texts: wildlifeQuestion,
    choices: ['นกน้ำคูขุด', 'อุทยานเขาน้ำค้าง']
  }).choiceText, 'นกน้ำคูขุด');

  // Ch6 #12 vs Post-Test #40: different graded answer for same stem
  const ch6Multi = db.decideResponse({
    courseCode: 'TSUGE000112',
    section: ch6Sec,
    texts: ['ชุมชนพหุวัฒนธรรมชัดเจนที่สุด'],
    choices: ['ชุมชนบ้านสวนตูน', 'ชุมชนบ่อยาง', 'ชุมชนเกาะยอ']
  });
  assert.strictEqual(ch6Multi.choiceText, 'ชุมชนบ้านสวนตูน');

  const pt40Multi = db.decideResponse({
    courseCode: 'TSUGE000112',
    section: postSec,
    texts: ['ชุมชนพหุวัฒนธรรมชัดเจนที่สุด'],
    choices: ['ชุมชนบ้านสวนตูน', 'ชุมชนบ่อยาง', 'ชุมชนเกาะยอ']
  });
  assert.strictEqual(pt40Multi.choiceText, 'ชุมชนบ่อยาง');
});

test('TSUGE000271 does not fall back to question position in a shuffled chapter', () => {
  const outcome = db.decideProblem({
    courseCode: 'TSUGE000271', section: 'แบบทดสอบ : บทที่ 2', texts: [],
    problemIndex: 0, problemCount: 10, slots: [{ kind: 'choice', choices: ['ชอบเสี่ยง', 'มองการเปลี่ยนแปลงคือโอกาส'] }]
  });
  assert.strictEqual(outcome.action, 'skip');
});

test('TSUGE000261 uses section keywords and a matching choice for an expanded question', () => {
  const info = {
    courseCode: 'TSUGE000261',
    section: 'แบบทดสอบ : บทที่ 6',
    texts: ['ในกระบวนการพัฒนานวัตกรรม การวิเคราะห์กลุ่มเป้าหมายทางตลาดเพื่อดูความเป็นไปได้และศักยภาพในการขยายผลของโครงการ ควรทำในขั้นตอนใด']
  };
  const answer = 'ขั้นตอนการบ่มเพาะโครงการ';
  const result = db.decideProblem({ ...info, slots: [{ kind: 'choice', choices: ['การนำร่อง', answer, 'การประเมินผล'] }] });
  assert.equal(result.action, 'fill');
  assert.equal(result.match.method, 'question-keywords');
  assert.equal(result.fills[0].choiceText, answer);
  const noChoice = db.decideProblem({ ...info, slots: [{ kind: 'choice', choices: ['การนำร่อง', 'การประเมินผล'] }] });
  assert.equal(noChoice.action, 'skip');
});

test('TSUGE03131 keeps section-specific answers and resolves identical labels using the choice value', () => {
  const course = db.courses.find(c => c.course_code === 'TSUGE03131');
  assert.deepEqual(course.sections.map(s => s.questions.length), [10, 7, 8, 27, 10, 61]);
  const chapter4 = db.resolveSection(course.course_code, 'บทที่ 4 แบบทดสอบ');
  const post = db.resolveSection(course.course_code, 'Post-Test');
  const q = course.sections[3].questions[11];
  const info = {
    courseCode: course.course_code, section: chapter4, texts: [q.question],
    choices: [q.correct_answer, 'ตัวเลือกอื่น', q.correct_answer],
    choiceValues: ['choice_4', 'choice_1', 'choice_3']
  };
  const identical = db.decideResponse(info);
  assert.equal(identical.index, 2);
  assert.equal(db.decideResponse({ ...info, choiceValues: ['choice_4', 'choice_1', 'choice_2'] }).action, 'skip');
  const distance = {
    courseCode: course.course_code, texts: ['ระยะทางที่เหมาะสมในการฝึกเดิน-วิ่งเท้าเปล่าที่เหมาะสมคือ'],
    choices: ['500 เมตร', '5 กิโลเมตร']
  };
  assert.equal(db.decideResponse({ ...distance, section: chapter4 }).choiceText, '500 เมตร');
  assert.equal(db.decideResponse({ ...distance, section: post }).choiceText, '5 กิโลเมตร');
});

test('TSUGE03131 matches the photographed truncated option for the barefoot training question', () => {
  const courseCode = 'TSUGE03131';
  const texts = ['ข้อใดกล่าวได้ถูกต้องเกี่ยวกับวิธีการฝึกเดิน - วิ่ง เท้าเปล่าที่ถูกวิธี'];
  const brokenChoice = 'การออกตัวควรทิ้งน้ำหนักตัวไ8/div>';
  const choices = [
    'การก้าวเท้าควรยกเท้าสูง ลำตัวตรงทิ้งน้ำหนักไปด้านหลัง',
    'ถูกทุกข้อ',
    'การฝึกแกว่งแขนควรแกว่งให้พอดีและช้าก้าวขาตาม',
    'การฝึกการยกเท้าต้องยกเท้าพร้อมกันและวางส้นเท้าลงก่อน',
    brokenChoice
  ];
  for (const heading of ['บทที่ 4 แบบทดสอบ', 'Post-Test']) {
    const section = db.resolveSection(courseCode, heading);
    assert.equal(db.decideResponse({ courseCode, section, texts, choices }).choiceText, brokenChoice);
    assert.equal(db.decideResponse({ courseCode, section, texts, choices: choices.slice(0, 4) }).action, 'skip');
  }
});

test('TSUGE03211 resolves individual decimal quiz topics and Final Exam', () => {
  const course = db.courses.find(c => c.course_code === 'TSUGE03211');
  const post = 'แบบทดสอบหลังเรียน (Post-Test)';
  assert.equal(course.sections.length, 22);
  assert.equal(course.sections.flatMap(s => s.questions).length, 148);
  assert.equal(db.resolveSection(course.course_code, 'บทที่ 2 | แบบทดสอบท้ายเรื่อง 2.4 กฎหมายดิจิทัล'), 'แบบทดสอบท้ายเรื่อง 2.4');
  assert.equal(db.resolveSection(course.course_code, 'Quiz 5.1 | ADDIE Model'), 'แบบทดสอบท้ายเรื่อง 5.1');
  assert.equal(db.resolveSection(course.course_code, 'Final Exam : วัดผลประมวลความรู้'), post);
  assert.equal(db.resolveSection(course.course_code, 'แบบทดสอบก่อนเรียน (Pre-Test)'), '');
});

test('TSUPT00014 matches the exact truncated seed-size option from the run log', () => {
  const courseCode = 'TSUPT00014';
  const texts = ['ข้อใดเปรียบเทียบขนาดของเมล็ดโดยเรียงลำดับจากเมล็ดเล็กไปหาเมล็ดใหญ่ถูกต้อง'];
  const expectedChoice = 'เมล็ดยาสูบ เมล็ดคะน้า เมล็ดผักชี เ8/div>';
  const distractor = 'เมล็ดยาสูบ เมล็ดคะน้า เมล็ดมะเขือ เมล็ดผักชี เมล็ดฟักทอง';
  for (const heading of ['บทที่ 4 แบบทดสอบ', 'Post-Test']) {
    const section = db.resolveSection(courseCode, heading);
    assert.equal(db.decideResponse({ courseCode, section, texts, choices: [distractor, expectedChoice] }).choiceText, expectedChoice);
    assert.equal(db.decideResponse({ courseCode, section, texts, choices: [distractor] }).action, 'skip');
  }
});
