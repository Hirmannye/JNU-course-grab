'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const Reader = require('../src/catalog-reader');
const { validateCatalog, catalogFileName } = require('../src/catalog-schema');

const saved = { fetch: global.fetch, sessionStorage: global.sessionStorage, location: global.location, document: global.document };
after(() => {
  global.fetch = saved.fetch;
  if (saved.sessionStorage === undefined) delete global.sessionStorage; else global.sessionStorage = saved.sessionStorage;
  if (saved.location === undefined) delete global.location; else global.location = saved.location;
  if (saved.document === undefined) delete global.document; else global.document = saved.document;
});

function installPage(handler, overrides = {}) {
  const store = {
    studentInfo: JSON.stringify({ code: '20260001', name: '示例学生', campus: '2' }),
    token: 'fake-token-for-test-only',
    language: 'zh_cn',
    currentCampus: JSON.stringify({ code: '2', name: '虚设校区' }),
    sysParam: JSON.stringify({ canSelectALLKC: '0', needBook: '' }),
    ...overrides,
  };
  global.sessionStorage = { getItem: (key) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null) };
  global.location = { origin: 'https://jwxk.example.test', pathname: '/xsxkapp/sys/xsxkapp/index.html' };
  global.document = { body: { innerText: '2026-2027学年 第2学期 1-17周 番禺校区' } };
  global.fetch = async (url, init = {}) => handler(String(url), init);
  return store;
}

function jsonResponse(payload, status = 200) {
  return { type: 'basic', status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(payload) };
}

function studentPayload() {
  return {
    code: '1',
    data: {
      code: '20260001', name: '示例学生',
      electiveBatch: { code: 'B1', typeCode: '01', currentTime: '2026-12-24 19:00:00' },
      electiveBatchList: [
        { code: 'B1', name: '虚设第一轮预选', typeCode: '01', beginTime: '2026-12-29 10:00:00', currentTime: '2026-12-24 19:00:00', canSelect: '1' },
        { code: 'B2', name: '虚设正选', typeCode: '02', beginTime: '2026-12-30 12:00:00' },
      ],
    },
  };
}

const sampleRow = (id, extra = {}) => ({
  courseNumber: '01009075', courseName: '日语I', teacherName: '示例教师', credit: '2',
  teachingClassID: id, testTeachingClassID: '', classCapacity: '60', numberOfFirstVolunteer: '0',
  teachingPlace: '虚设地点 1-17周', canSelect: '1', isFull: false, selected: false, isChoose: false,
  ...extra,
});

test('readContextInPage reads batches/campus/term without returning student identity or token', async () => {
  installPage(async (url) => {
    assert.match(url, /\/student\/20260001\.do\?timestamp=/);
    return jsonResponse(studentPayload());
  });
  const res = await Reader.readContextInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp' });
  assert.equal(res.ok, true);
  assert.equal(res.context.batches.length, 2);
  assert.deepEqual(res.context.batches.map(b => b.code), ['B1', 'B2']);
  assert.equal(res.context.currentBatchCode, 'B1');
  assert.equal(res.context.campus, '2');
  assert.equal(res.context.campusName, '虚设校区');
  assert.equal(res.context.termHint, '2026-2027学年 第2学期');
  installPage(async () => jsonResponse(studentPayload()), { teachingClassType: 'FLQXKC' });
  const hinted = await Reader.readContextInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp' });
  assert.equal(hinted.context.hintType, 'QXKC');
  installPage(async () => jsonResponse(studentPayload()));
  assert.equal(res.context.studentCode, undefined);
  assert.equal(res.context.studentName, undefined);
  assert.equal(res.context.token, undefined);
  assert.ok(!JSON.stringify(res).includes('fake-token-for-test-only'));
});

test('catalog refuses an unknown campus instead of manufacturing a campus code', async () => {
  let queries = 0;
  installPage(async url => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    queries++;
    return jsonResponse({ code: '1', dataList: [] });
  }, { currentCampus: '{}', studentInfo: JSON.stringify({ code: '20260001' }) });
  const { context } = await Reader.readContextInPage({});
  assert.equal(context.campus, '');
  const catalog = await Reader.readCatalogInPage({ batchCode: 'B1', teachingClassType: 'XGXK' });
  assert.equal(catalog.ok, false);
  assert.match(catalog.error, /校区/);
  const stale = await Reader.readCatalogInPage({ batchCode: 'B0', campus: '2', teachingClassType: 'XGXK' });
  assert.equal(stale.stage, 'batch');
  assert.match(stale.error, /刷新批次/);
  assert.equal(queries, 0);
});

test('switching batches uses the selected campus without inheriting a different campus name', async () => {
  const payload = studentPayload();
  const batch = payload.data.electiveBatchList[1];
  batch.campus = '3';
  installPage(async url => jsonResponse(url.includes('/student/') ? payload : { code: '1', totalCount: 1, dataList: [sampleRow('000111')] }));
  for (const name of ['第二校区', '']) {
    batch.campusName = name;
    const raw = await Reader.readCatalogInPage({ batchCode: 'B2', teachingClassType: 'XGXK' });
    assert.equal(raw.campus, '3');
    assert.equal(raw.campusName, name);
    assert.equal(raw.context.batches[1].campusName, name);
  }
});

test('catalog rejects a different batch on a course or nested class before deduplication', () => {
  const row = sampleRow('000112', { batchCode: 'B2' });
  for (const stale of [
    { ...row, electiveBatchCode: 'B1' },
    { batchCode: 'B1', tcList: [row] },
    { batchCode: 'B2', tcList: [{ ...row, electiveBatchCode: 'B1' }] },
  ]) {
    const result = Reader.buildCatalogFromPages({ ok: true, batchCode: 'B2', pages: [[row], [stale]] });
    assert.equal(result.ok, false);
    assert.equal(result.stage, 'batch');
    assert.match(result.error, /刷新批次/);
  }
});

test('readContextInPage reports missing login and auth redirects cleanly', async () => {
  installPage(async () => jsonResponse(studentPayload()), { token: '' });
  let res = await Reader.readContextInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp' });
  assert.equal(res.ok, false);
  assert.equal(res.auth, true);
  installPage(async () => ({ type: 'opaqueredirect', status: 0, text: async () => '' }));
  res = await Reader.readContextInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp' });
  assert.equal(res.ok, false);
  assert.equal(res.auth, true);
  assert.match(res.error, /登录态已失效/);
  let queries = 0;
  installPage(async url => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    queries++;
    return jsonResponse({ code: '302' });
  });
  const catalog = await Reader.readCatalogInPage({ batchCode: 'B1', teachingClassType: 'TJKC' });
  assert.equal(catalog.auth, true);
  assert.equal(queries, 1);
});

test('readCatalogInPage + buildCatalogFromPages: tcList flatten, parent fields, explicit zero people and complete total', async () => {
  const calls = [];
  installPage(async (url, init) => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    calls.push({ url, body: String(init.body || '') });
    return jsonResponse({ code: '1', totalCount: '3', dataList: [
      { courseNumber: '01009075', courseName: '日语I', teacherName: '父级教师', credit: '2', tcList: [
        { teachingClassID: '000123', testTeachingClassID: '0099', numberOfFirstVolunteer: 0, numberOfSelected: '5', classCapacity: '60', canSelect: '1', teachingPlace: '虚设地点 1-17周' },
        { teachingClassID: '000124', testTeachingClassID: '', classCapacity: '', numberOfFirstVolunteer: '', numberOfSelected: '', canSelect: '' },
      ] },
      sampleRow('000125', { courseNumber: '01009268', courseName: '书法鉴赏', teacherName: '示例教师乙', numberOfFirstVolunteer: '3', isFull: true, isConflict: true, conflictDesc: '示例冲突', selected: true }),
      sampleRow('000126', { courseNumber: '01009320', courseName: '基础法语I', queryType: 'FLQXKC', credit: '1.5' }),
    ] });
  });
  const raw = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: '', teachingClassType: 'XGXK', campus: '', term: '' });
  assert.equal(raw.ok, true, raw.error);
  assert.equal(raw.type, 'XGXK');
  assert.equal(raw.batchCode, 'B1');
  assert.equal(raw.batchName, '虚设第一轮预选');
  assert.equal(raw.hasTotal, true);
  assert.equal(raw.total, 3);
  assert.equal(raw.truncated, false);
  assert.equal(raw.pageErrors.length, 0);
  assert.equal(raw.pages.length, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/xsxkapp\/sys\/xsxkapp\/elective\/publicCourse\.do$/);
  const qs = JSON.parse(new URLSearchParams(calls[0].body).get('querySetting'));
  assert.equal(qs.pageSize, '50');
  assert.equal(qs.pageNumber, '0');
  assert.equal(qs.data.studentCode, '20260001');
  assert.equal(qs.data.campus, '2');
  assert.equal(qs.data.electiveBatchCode, 'B1');
  assert.equal(qs.data.teachingClassType, 'XGXK');
  assert.equal(qs.data.isMajor, '1');
  assert.equal(qs.data.checkConflict, '');
  const built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.ok, true);
  const { catalog } = built;
  assert.deepEqual(built.batches.map(batch => batch.code), ['B1', 'B2']);
  assert.equal(catalog.batches, undefined);
  const checked = validateCatalog(catalog);
  assert.equal(checked.ok, true, checked.errors.join('；'));
  assert.equal(catalog.complete, true);
  assert.equal(catalog.total, 4);
  assert.equal(catalog.rows.length, 4);
  assert.match(catalogFileName(catalog.fetchedAt), /^catalog-\d{8}-\d{6}(-\d+)?\.json$/);
  const byId = Object.fromEntries(catalog.rows.map(r => [r.teachingClassId, r]));
  assert.equal(byId['000123'].courseNumber, '01009075');
  assert.equal(byId['000123'].courseName, '日语I');
  assert.equal(byId['000123'].teacherName, '父级教师');
  assert.equal(byId['000123'].credit, 2);
  assert.equal(byId['000123'].testTeachingClassId, '0099');
  assert.equal(byId['000123'].people, 0);
  assert.equal(byId['000123'].peopleKnown, true);
  assert.equal(byId['000123'].capacity, 60);
  assert.equal(byId['000123'].capacityKnown, true);
  assert.equal(byId['000123'].canSelect, true);
  assert.equal(byId['000124'].people, null);
  assert.equal(byId['000124'].peopleKnown, false);
  assert.equal(byId['000124'].capacityKnown, false);
  assert.equal(byId['000125'].isFull, true);
  assert.equal(byId['000125'].isConflict, true);
  assert.equal(byId['000125'].selected, true);
  assert.equal(byId['000125'].conflictDesc, '示例冲突');
  assert.equal(byId['000126'].queryType, 'FLQXKC');
  assert.equal(byId['000126'].submitType, 'QXKC');
  assert.equal(byId['000126'].credit, 1.5);
  assert.equal(catalog.term, '2026-2027学年 第2学期');
});

test('buildCatalogFromPages counts raw page entries for totalCount when tcList expands to more classes', () => {
  const raw = {
    ok: true, type: 'TJKC', campus: '2', isMajor: '1', batchCode: 'B1', term: '2026-2027学年 第2学期',
    hasTotal: true, total: 2, truncated: false, pageErrors: [],
    pages: [[
      { courseNumber: '01009075', courseName: '日语I', credit: '2', tcList: [
        { teachingClassID: '000123', classCapacity: '60', numberOfFirstVolunteer: '0', canSelect: '1' },
        { teachingClassID: '000124', classCapacity: '50', numberOfFirstVolunteer: '1', canSelect: '1' },
      ] },
      sampleRow('000125', { courseNumber: '01009268', courseName: '书法鉴赏' }),
    ]],
  };
  const built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.ok, true);
  assert.equal(built.catalog.rows.length, 3);
  assert.equal(built.catalog.complete, true);
  assert.equal(built.catalog.total, 3, 'catalog.total 是展开后的教学班行数');
  assert.deepEqual(built.catalog.incompleteReasons, []);
  assert.equal(validateCatalog(built.catalog).ok, true);
});

test('buildCatalogFromPages keeps a catalog incomplete when fewer raw entries than totalCount arrive', () => {
  const raw = {
    ok: true, type: 'TJKC', campus: '2', isMajor: '1', batchCode: 'B1', term: '2026-2027学年 第2学期',
    hasTotal: true, total: 3, truncated: false, pageErrors: [],
    pages: [[
      { courseNumber: '01009075', courseName: '日语I', credit: '2', tcList: [
        { teachingClassID: '000123', canSelect: '1' },
        { teachingClassID: '000124', canSelect: '1' },
      ] },
      sampleRow('000125', { courseNumber: '01009268', courseName: '书法鉴赏' }),
    ]],
  };
  const built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.catalog.complete, false);
  assert.equal(built.catalog.rows.length, 3);
  assert.ok(built.catalog.incompleteReasons.some(item => item.includes('不一致')));
  assert.equal(validateCatalog(built.catalog).ok, true);
});

test('buildCatalogFromPages accepts a short last page when totalCount is smaller than returned class rows', () => {
  const raw = {
    ok: true, type: 'TJKC', campus: '2', isMajor: '1', batchCode: 'B1', term: '2026-2027学年 第2学期',
    hasTotal: true, total: 2, truncated: false, pageErrors: [],
    pages: [[
      sampleRow('000201'),
      sampleRow('000202'),
      sampleRow('000203', { courseNumber: '01009268', courseName: '书法鉴赏' }),
    ]],
  };
  const built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.catalog.complete, true);
  assert.equal(built.catalog.rows.length, 3);
  assert.equal(built.catalog.total, 3);
  assert.deepEqual(built.catalog.incompleteReasons, []);
  assert.equal(validateCatalog(built.catalog).ok, true);
});

test('全校课程按每页 50 条读取 1811 条记录，跨过原来的 20 页上限', async () => {
  const total = 1811;
  const requested = [];
  installPage(async (url, init) => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    const qs = JSON.parse(new URLSearchParams(String(init.body)).get('querySetting'));
    const page = Number(qs.pageNumber);
    requested.push(page);
    const start = page * 50;
    const count = Math.max(0, Math.min(50, total - start));
    const dataList = Array.from({ length: count }, (_, i) => sampleRow('TC_' + String(start + i).padStart(4, '0'), { courseNumber: 'C' + String(start + i).padStart(4, '0'), courseName: '示例课程 ' + (start + i) }));
    return jsonResponse({ code: '1', totalCount: String(total), dataList });
  });
  const raw = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'QXKC', campus: '2' });
  assert.equal(raw.ok, true, raw.error);
  assert.equal(raw.pages.length, 37);
  assert.equal(raw.total, total);
  assert.equal(raw.hasTotal, true);
  assert.deepEqual(requested.sort((a, b) => a - b), Array.from({ length: 37 }, (_, i) => i));
  const built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.catalog.complete, true);
  assert.equal(built.catalog.rows.length, total);
  assert.equal(validateCatalog(built.catalog).ok, true);
  assert.equal(built.catalog.truncated, false);
});

test('missing totalCount or a failed page yields an incomplete catalog that still validates', async () => {
  installPage(async (url) => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    return jsonResponse({ code: '1', dataList: [sampleRow('A1'), sampleRow('A2')] });
  });
  let raw = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'TJKC' });
  assert.equal(raw.hasTotal, false);
  let built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.ok, true);
  assert.equal(built.catalog.complete, false);
  assert.ok(built.catalog.incompleteReasons.some(r => r.includes('totalCount')));
  assert.equal(built.catalog.total, 2);
  assert.equal(validateCatalog(built.catalog).ok, true);
  installPage(async (url, init) => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    const qs = JSON.parse(new URLSearchParams(String(init.body)).get('querySetting'));
    const page = Number(qs.pageNumber);
    if (page === 1) return jsonResponse({ code: '0', msg: '示例限流' });
    return jsonResponse({ code: '1', totalCount: '120', dataList: Array.from({ length: page === 0 ? 50 : 50 }, (_, i) => sampleRow('P' + page + '_' + String(i).padStart(3, '0'))) });
  });
  raw = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'TJKC' });
  assert.deepEqual(raw.pageErrors.map(e => e.page), [2]);
  built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.ok, true);
  assert.equal(built.catalog.complete, false);
  assert.ok(built.catalog.incompleteReasons.some(r => r.includes('第 2 页查询失败：示例限流')));
  assert.ok(built.catalog.incompleteReasons.some(r => r.includes('不一致')));
  assert.equal(validateCatalog(built.catalog).ok, true);
});

test('duplicate rows and truncation are reported as incomplete reasons', async () => {
  installPage(async (url) => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    return jsonResponse({ code: '1', totalCount: '2', dataList: [sampleRow('DUP1'), sampleRow('DUP1')] });
  });
  let raw = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'TJKC' });
  let built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.catalog.complete, false);
  assert.ok(built.catalog.incompleteReasons.some(r => r.includes('重复')));
  assert.equal(built.catalog.rows.length, 1);
  assert.equal(validateCatalog(built.catalog).ok, true);
  const pagesSeen = [];
  installPage(async (url, init) => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    const qs = JSON.parse(new URLSearchParams(String(init.body)).get('querySetting'));
    pagesSeen.push(Number(qs.pageNumber));
    return jsonResponse({ code: '1', totalCount: String(Reader.MAX_ROWS + 1), dataList: [] });
  });
  raw = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'TJKC' });
  assert.equal(raw.truncated, true);
  assert.equal(raw.pages.length, Reader.MAX_PAGES);
  assert.deepEqual(pagesSeen.sort((x, y) => x - y), Array.from({ length: Reader.MAX_PAGES }, (_, i) => i));
  built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.catalog.complete, false);
  assert.ok(built.catalog.incompleteReasons.some(r => r.includes('截断')));
  assert.equal(validateCatalog(built.catalog).ok, true);
});

test('6000 条上限与分页参数单一来源：5941 读全、超限明确截断、页内无第二份硬编码', async () => {
  assert.equal(Reader.PAGE_SIZE, 50);
  assert.equal(Reader.MAX_PAGES, 120);
  assert.equal(Reader.MAX_ROWS, 6000);
  assert.equal(Reader.CONCURRENCY, 6);
  // page.evaluate 会序列化函数体执行：页内实现既不能引用模块常量，也不能自带兜底数字
  const fnSource = Reader.fetchCatalogPagesInPage.toString();
  for (const name of ['MAX_ROWS', 'MAX_PAGES', 'CONCURRENCY', 'PAGE_SIZE']) {
    assert.equal(fnSource.includes(name), false, '页内函数不得引用模块常量：' + name);
  }
  for (const fallback of ['|| 50', '|| 120', '|| 6', '? 50', '? 120', '? 6']) {
    assert.equal(fnSource.includes(fallback), false, '页内函数不得自带兜底值：' + fallback);
  }
  // 页内实现缺参数直接报错，绝不悄悄退回某个默认值
  const missing = await Reader.fetchCatalogPagesInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'XGXK' });
  assert.equal(missing.ok, false);
  assert.match(missing.error || '', /分页参数缺失或非法/);
  // 旧 Node 调用（不传分页参数）由外层入口用模块常量补齐
  assert.equal(typeof Reader.readCatalogInPage, 'function');
  assert.notEqual(Reader.readCatalogInPage, Reader.fetchCatalogPagesInPage, '外层入口与页内实现必须是两个函数');

  // 实测专业课选课轮次 XGXK total=5941：必须 119 页读全
  const total = 5941;
  const requested = [];
  installPage(async (url, init) => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    const qs = JSON.parse(new URLSearchParams(String(init.body)).get('querySetting'));
    const page = Number(qs.pageNumber);
    requested.push(page);
    const start = page * 50;
    const count = Math.max(0, Math.min(50, total - start));
    const dataList = Array.from({ length: count }, (_, i) => sampleRow('R' + String(start + i).padStart(5, '0'), { courseNumber: 'G' + String(start + i).padStart(5, '0') }));
    return jsonResponse({ code: '1', totalCount: String(total), dataList });
  });
  const raw = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'XGXK', campus: '2' });
  assert.equal(raw.ok, true, raw.error);
  assert.equal(raw.pageCount, 119);
  assert.equal(raw.pages.length, 119);
  assert.equal(Math.max.apply(null, requested), 118);
  assert.equal(raw.truncated, false);
  assert.equal(raw.maxRows, 6000);
  const built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.catalog.rows.length, 5941);
  assert.equal(built.catalog.complete, true);
  assert.equal(built.catalog.truncated, false);
  assert.deepEqual(built.catalog.incompleteReasons, []);
  assert.equal(validateCatalog(built.catalog).ok, true);

  // 显式传入更小分页参数时，页数与截断提示都跟着参数走（单一来源、可传参）
  const asked = [];
  installPage(async (url, init) => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    const qs = JSON.parse(new URLSearchParams(String(init.body)).get('querySetting'));
    asked.push(Number(qs.pageNumber));
    return jsonResponse({ code: '1', totalCount: '100', dataList: [] });
  });
  const small = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'TJKC', pageSize: 10, maxPages: 3, concurrency: 2 });
  assert.equal(small.pageCount, 3);
  assert.deepEqual(asked.sort((a, b) => a - b), [0, 1, 2]);
  assert.equal(small.truncated, true);
  assert.equal(small.maxRows, 30);
  const smallBuilt = Reader.buildCatalogFromPages(small);
  assert.ok(smallBuilt.catalog.incompleteReasons.some(r => r.includes('30') && r.includes('截断')), JSON.stringify(smallBuilt.catalog.incompleteReasons));
});

test('type routing matches v8 endpoints and isMajor rules; auth/JSON failures are reported', async () => {
  const requests = [];
  installPage(async (url, init) => {
    if (url.includes('/student/')) return jsonResponse(studentPayload(), 200);
    requests.push({ url, body: String(init.body || '') });
    return jsonResponse({ code: '1', totalCount: '0', dataList: [] });
  }, { sysParam: JSON.stringify({ canSelectALLKC: '1', needBook: '' }) });
  for (const type of ['TJKC', 'QXKC', 'FXKC']) {
    await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: type });
  }
  assert.equal(requests.length, 6);
  assert.match(requests[0].url, /\/elective\/recommendedCourse\.do$/);
  assert.match(requests[1].url, /\/elective\/queryCourse\.do$/);
  assert.match(requests[2].url, /\/elective\/publicCourse\.do$/);
  assert.match(requests[3].url, /\/elective\/queryCourse\.do$/);
  assert.match(requests[4].url, /\/elective\/programCourse\.do$/);
  assert.match(requests[5].url, /\/elective\/queryCourse\.do$/);
  const qs0 = JSON.parse(new URLSearchParams(requests[0].body).get('querySetting'));
  const qs1 = JSON.parse(new URLSearchParams(requests[2].body).get('querySetting'));
  const qs2 = JSON.parse(new URLSearchParams(requests[4].body).get('querySetting'));
  assert.equal(qs0.data.isMajor, '1');
  assert.equal(qs1.data.isMajor, '1');
  assert.equal(qs1.data.queryContent, '');
  assert.equal(Object.prototype.hasOwnProperty.call(qs1.data, 'checkConflict'), false);
  assert.equal(qs2.data.isMajor, '0');
  installPage(async (url) => (url.includes('/student/') ? jsonResponse(studentPayload()) : jsonResponse({ code: '1', totalCount: '0', dataList: [] })), { sysParam: JSON.stringify({ canSelectALLKC: '0' }) });
  const requests2 = [];
  global.fetch = async (url, init = {}) => {
    if (String(url).includes('/student/')) return jsonResponse(studentPayload());
    requests2.push(String(url));
    return jsonResponse({ code: '1', totalCount: '0', dataList: [] });
  };
  await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'QXKC' });
  assert.match(requests2[0], /\/elective\/queryCourse\.do$/);
  installPage(async () => jsonResponse(studentPayload()), { token: '' });
  let res = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'TJKC' });
  assert.equal(res.ok, false);
  assert.equal(res.auth, true);
  installPage(async (url) => (url.includes('/student/') ? { type: 'basic', status: 200, text: async () => '<html>login</html>' } : jsonResponse({})));
  res = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'TJKC' });
  assert.equal(res.ok, false);
  assert.equal(res.auth, true);
  assert.match(res.error, /非 JSON/);
});

test('FANKC same-course multiple teaching classes stay separate rows and use programCourse.do first', async () => {
  const seen = [];
  installPage(async (url) => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    seen.push(String(url));
    if (url.includes('/elective/programCourse.do')) {
      return jsonResponse({ code: '1', totalCount: '2', dataList: [
        { courseNumber: '01009389', courseName: '创业基础：原理与训练', credit: '2', tcList: [
          { teachingClassID: '2627208592', teacherName: '示例教师甲', teachingPlace: '3-14周 星期五 第6节-第8节 虚设A411', classCapacity: '85', numberOfFirstVolunteer: '12', canSelect: '1' },
          { teachingClassID: '2627208593', teacherName: '示例教师乙', teachingPlace: '3-14周 星期四 第6节-第8节 虚设A227', classCapacity: '100', numberOfFirstVolunteer: '0', canSelect: '1' },
        ] },
        { courseNumber: '01009432', courseName: '和平与冲突', teacherName: '示例教师丙', teachingClassID: '2627208673', credit: '2', teachingPlace: '1-16周 星期二 第6节-第7节 虚设A229', classCapacity: '100', numberOfFirstVolunteer: '20', canSelect: '1' },
      ] });
    }
    return jsonResponse({ code: '0', msg: '不应走到这里' });
  });
  const raw = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'FANKC', campus: '2' });
  assert.equal(raw.ok, true, raw.error);
  assert.equal(raw.type, 'FANKC');
  assert.equal(raw.pageErrors.length, 0);
  assert.equal(seen.length, 1);
  assert.match(seen[0], /\/elective\/programCourse\.do$/);
  const built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.catalog.complete, true);
  assert.equal(built.catalog.teachingClassType, 'FANKC');
  assert.equal(built.catalog.typeName, '方案内课程');
  assert.equal(built.catalog.rows.length, 3);
  const biz = built.catalog.rows.filter(r => r.courseNumber === '01009389');
  assert.equal(biz.length, 2);
  assert.deepEqual(biz.map(r => r.teachingClassId), ['2627208592', '2627208593']);
  assert.equal(biz[0].teacherName, '示例教师甲');
  assert.equal(biz[1].teacherName, '示例教师乙');
  assert.notEqual(biz[0].teachingPlace, biz[1].teachingPlace);
  assert.equal(biz[0].credit, 2);
  assert.equal(biz[0].capacity, 85);
  assert.equal(biz[1].people, 0);
  assert.equal(biz[1].peopleKnown, true);
  assert.equal(biz.every(r => r.teachingClassType === 'FANKC' && r.queryType === 'FANKC' && r.submitType === 'FANKC'), true);
  assert.equal(biz.every(r => r.hasTest === false), true);
  const checked = validateCatalog(built.catalog);
  assert.equal(checked.ok, true, checked.errors.join('；'));
});

test('FANKC falls back to queryCourse.do when programCourse.do returns a server failure', async () => {
  const urls = [];
  installPage(async (url) => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    urls.push(String(url));
    if (url.includes('/elective/programCourse.do')) return jsonResponse({ code: '0', msg: '示例端点不可用' });
    return jsonResponse({ code: '1', totalCount: '2', dataList: [
      sampleRow('FB001', { courseNumber: '01009389', courseName: '创业基础' }),
      sampleRow('FB002', { courseNumber: '01009389', courseName: '创业基础', teacherName: '示例教师乙' }),
    ] });
  });
  const raw = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'FANKC' });
  assert.equal(raw.ok, true, raw.error);
  assert.equal(urls.filter(u => u.includes('/elective/programCourse.do')).length, 1);
  assert.equal(urls.filter(u => u.includes('/elective/queryCourse.do')).length, 1);
  const built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.catalog.complete, true);
  assert.equal(built.catalog.rows.length, 2);
  assert.equal(built.catalog.rows.every(r => r.teachingClassType === 'FANKC' && r.submitType === 'FANKC'), true);
  assert.equal(validateCatalog(built.catalog).ok, true);
});

test('XGXK multi-class same course: missing test id keeps hasTest true, explicit test id and testClasses are kept', async () => {
  installPage(async (url) => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    assert.match(url, /\/elective\/publicCourse\.do$/);
    return jsonResponse({ code: '1', totalCount: '3', dataList: [
      { courseNumber: '01009075', courseName: '日语I', credit: '2', tcList: [
        { teachingClassID: '2627208614', testTeachingClassID: '', teacherName: '示例教师A', teachingPlace: '1-17周 星期三 第6节-第7节 虚设211', classCapacity: '60', numberOfFirstVolunteer: '0', hasTest: '1', canSelect: '1' },
        { teachingClassID: '2627208639', testTeachingClassID: '', teacherName: '示例教师B', teachingPlace: '1-17周 星期一 第10节-第11节 虚设430', classCapacity: '50', numberOfFirstVolunteer: '2', hasTest: '0', canSelect: '1' },
      ] },
      { courseNumber: '01009075', courseName: '日语I', teachingClassID: '2627208640', testTeachingClassID: '0099', teacherName: '示例教师C', teachingPlace: '1-17周 星期五 第1节-第2节 虚设101', credit: '2', classCapacity: '40', numberOfFirstVolunteer: '1', hasTest: '1', testClasses: [{ testTeachingClassId: '0099', name: '示例实验班' }], canSelect: '1' },
      { courseNumber: '01009075', courseName: '日语I', teachingClassID: '2627208641', teacherName: '示例教师D', teachingPlace: '1-17周 星期二 第3节-第4节 虚设102', credit: '2', classCapacity: '40', numberOfFirstVolunteer: '0', canSelect: '1' },
    ] });
  });
  const raw = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'XGXK' });
  assert.equal(raw.ok, true, raw.error);
  const built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.catalog.complete, true);
  assert.equal(built.catalog.rows.length, 4);
  const rows = Object.fromEntries(built.catalog.rows.map(r => [r.teachingClassId, r]));
  assert.equal(rows['2627208614'].testTeachingClassId, '');
  assert.equal(rows['2627208614'].hasTest, true);
  assert.equal(rows['2627208614'].teacherName, '示例教师A');
  assert.equal(rows['2627208614'].teachingPlace.includes('虚设211'), true);
  assert.equal(rows['2627208639'].hasTest, false);
  assert.equal(rows['2627208640'].testTeachingClassId, '0099');
  assert.equal(rows['2627208640'].hasTest, true);
  assert.deepEqual(rows['2627208640'].testClasses, [{ testTeachingClassId: '0099', name: '示例实验班' }]);
  assert.equal(rows['2627208641'].hasTest, false);
  assert.equal(built.catalog.rows.filter(r => r.courseNumber === '01009075').length, 4);
  const checked = validateCatalog(built.catalog);
  assert.equal(checked.ok, true, checked.errors.join('；'));
  assert.equal(checked.catalog.rows.find(r => r.teachingClassId === '2627208614').hasTest, true);
  assert.equal(checked.catalog.rows.find(r => r.teachingClassId === '2627208640').hasTest, true);
});

test('non-array dataList on any page is reported as incomplete instead of being silently ignored', async () => {
  installPage(async (url, init) => {
    if (url.includes('/student/')) return jsonResponse(studentPayload());
    const qs = JSON.parse(new URLSearchParams(String(init.body)).get('querySetting'));
    const page = Number(qs.pageNumber);
    if (page === 0) return jsonResponse({ code: '1', totalCount: '120', dataList: {} });
    if (page === 1) return jsonResponse({ code: '1', totalCount: '120', dataList: 'not-array' });
    return jsonResponse({ code: '1', totalCount: '120', dataList: Array.from({ length: 50 }, (_, i) => sampleRow('N' + page + '_' + i)) });
  });
  const raw = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'TJKC' });
  assert.equal(raw.ok, true, raw.error);
  assert.deepEqual(raw.pageErrors.map(e => e.page).sort((x, y) => x - y), [1, 2]);
  assert.equal(raw.pageErrors.every(e => e.message.includes('dataList 不是数组')), true);
  const built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.ok, true);
  assert.equal(built.catalog.complete, false);
  assert.ok(built.catalog.incompleteReasons.some(r => r.includes('第 1 页查询失败：返回的 dataList 不是数组')));
  assert.ok(built.catalog.incompleteReasons.some(r => r.includes('第 2 页查询失败：返回的 dataList 不是数组')));
  assert.ok(built.catalog.incompleteReasons.some(r => r.includes('不一致')));
  assert.equal(validateCatalog(built.catalog).ok, true);
});

test('catalog fields campus/isMajor/beginTime/endTime/serverTime accept ISO with zone or Beijing strings and tolerate missing', async () => {
  installPage(async (url, init) => {
    if (url.includes('/student/')) {
      return jsonResponse({
        code: '1',
        data: {
          code: '20260001',
          electiveBatch: { code: 'B1', currentTime: '2026-12-24T19:00:00+08:00' },
          electiveBatchList: [
            { code: 'B1', name: '虚设第一轮', typeCode: '01', beginTime: '2026-12-29 10:00:00', endTime: '2026-12-29T12:00:00+08:00', currentTime: '2026-12-24 19:00:00', campus: '2', campusName: '虚设校区' },
            { code: 'B2', name: '虚设第二轮', typeCode: '02', beginTime: '2026-12-30T04:00:00Z', currentTime: '2026-12-24T19:00:00+08:00' },
          ],
        },
      });
    }
    return jsonResponse({ code: '1', totalCount: '1', dataList: [sampleRow('000301')] });
  });
  const ctx = await Reader.readContextInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp' });
  assert.equal(ctx.ok, true);
  assert.equal(ctx.context.serverTime, '2026-12-24 19:00:00');
  assert.equal(ctx.context.isMajor, '1');
  assert.equal(ctx.context.batches[0].campus, '2');
  assert.equal(ctx.context.batches[0].isMajor, '1');
  assert.equal(ctx.context.batches[0].beginTime, '2026-12-29 10:00:00');
  assert.equal(ctx.context.batches[0].endTime, '2026-12-29T12:00:00+08:00');
  assert.equal(ctx.context.batches[1].beginTime, '2026-12-30T04:00:00Z');
  assert.equal(ctx.context.batches[1].campus, '2');
  assert.equal(ctx.context.studentCode, undefined);
  assert.equal(ctx.context.token, undefined);

  installPage(async (url, init) => {
    if (url.includes('/student/')) {
      return jsonResponse({ code: '1', data: { code: '20260001', electiveBatchList: [{ code: 'B1', beginTime: 'not-a-time', endTime: '', currentTime: '2026-12-24 19:00:00' }] } });
    }
    return jsonResponse({ code: '1', totalCount: '1', dataList: [sampleRow('000302')] });
  }, { teachingClassType: 'FXKC' });
  const fx = await Reader.readContextInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp' });
  assert.equal(fx.context.isMajor, '0');
  assert.equal(fx.context.batches[0].beginTime, '');
  assert.equal(fx.context.batches[0].endTime, '');
  assert.equal(fx.context.hintType, 'FXKC');

  installPage(async (url) => (
    url.includes('/student/') ? jsonResponse(studentPayload()) : jsonResponse({ code: '1', totalCount: '1', dataList: [sampleRow('000303')] })
  ));
  const raw = await Reader.readCatalogInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassType: 'FXKC', campus: '' });
  assert.equal(raw.ok, true, raw.error);
  assert.equal(raw.campus, '2');
  assert.equal(raw.isMajor, '0');
  assert.equal(raw.beginTime, '2026-12-29 10:00:00');
  assert.equal(raw.endTime, '');
  assert.equal(raw.serverTime, '2026-12-24 19:00:00');
  const built = Reader.buildCatalogFromPages(raw);
  assert.equal(built.ok, true);
  assert.equal(built.catalog.isMajor, '0');
  assert.equal(built.catalog.beginTime, '2026-12-29 10:00:00');
  assert.equal(built.catalog.rows[0].campus, '2');
  assert.equal(built.catalog.rows[0].isMajor, '0');
  assert.equal(validateCatalog(built.catalog).ok, true);
});

test('buildCatalogFromPages carries both time formats and missing legacy fields without failing validation', () => {
  const base = {
    ok: true, type: 'TJKC', batchCode: 'B1', batchName: '虚设批次', campus: '2', campusName: '虚设校区',
    hasTotal: true, total: 1, truncated: false, pageCount: 1, pages: [[sampleRow('000401')]], pageErrors: [],
    term: '2026-2027-2', fetchedAt: new Date().toISOString(),
    beginTime: '2026-12-29 10:00:00', endTime: '2026-12-29T12:00:00+08:00', serverTime: '2026-12-24T19:00:00Z',
  };
  const built = Reader.buildCatalogFromPages(base);
  assert.equal(built.ok, true);
  assert.equal(built.catalog.campus, '2');
  assert.equal(built.catalog.isMajor, '1');
  assert.equal(built.catalog.beginTime, '2026-12-29 10:00:00');
  assert.equal(built.catalog.endTime, '2026-12-29T12:00:00+08:00');
  assert.equal(built.catalog.serverTime, '2026-12-24T19:00:00Z');
  assert.equal(built.catalog.rows[0].campus, '2');
  assert.equal(built.catalog.rows[0].isMajor, '1');
  assert.equal(validateCatalog(built.catalog).ok, true);

  const missing = Reader.buildCatalogFromPages({ ...base, type: 'TJKC', campus: '', campusName: '', beginTime: undefined, endTime: '', serverTime: 'bad-time' });
  assert.equal(missing.ok, true);
  assert.equal(missing.catalog.isMajor, '1');
  assert.equal(missing.catalog.beginTime, '');
  assert.equal(missing.catalog.endTime, '');
  assert.equal(missing.catalog.serverTime, '');
  assert.equal(missing.catalog.rows[0].isMajor, '1');
  assert.equal(validateCatalog(missing.catalog).ok, true);
});
