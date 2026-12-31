'use strict';

const { readGradeHistory } = require('./grade-history');
const academicPages = new WeakSet();
const academicHome = 'https://jw.jnu.edu.cn/';
const academicEntry = 'https://jw.jnu.edu.cn/jwapp/sys/xywccx/*default/index.do';
const gradesEntry = 'https://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do';
const academicTargets = {
  grades: gradesEntry + '#/cjcx',
  academic: academicEntry + '#/xywccx',
};

function isAcademicLogin(url) {
  if (!URL.canParse(url)) return false;
  const { hostname, pathname } = new URL(url);
  return hostname === 'auth4.jnu.edu.cn' || hostname === 'icas.jnu.edu.cn' || /casLogin/i.test(pathname);
}

function needLogin() {
  return Object.assign(new Error('需要完成统一认证后继续读取'), { code: 'NEED_LOGIN' });
}

async function waitForAcademicApp(page, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isAcademicLogin(page.url())) throw needLogin();
    const ready = await page.evaluate(() => {
      const nodes = document.querySelectorAll('.bh-tab, [class*="bh-tab"], .emap-tab, #emap-container, [id^="emap"], table');
      return nodes.length > 0;
    }).catch(() => false);
    if (ready) return true;
    await page.waitForTimeout(400);
  }
  return false;
}

async function openAcademicPage(context, entry, hash, reloadExisting = false) {
  const existing = context.pages().reverse().find(page => {
    if (page.isClosed() || !URL.canParse(page.url())) return false;
    const url = new URL(page.url());
    return url.origin + url.pathname === entry;
  });
  if (existing) {
    academicPages.add(existing);
    if (reloadExisting) {
      await existing.reload({ waitUntil: 'commit', timeout: 20000 });
      await waitForAcademicApp(existing);
    }
    return existing;
  }
  const page = await context.newPage();
  academicPages.add(page);
  try {
    await page.goto(entry + hash, { waitUntil: 'commit', timeout: 20000 });
  } catch (error) {
    const reason = String((error && error.message) || '').split('?')[0].slice(0, 120);
    const failure = new Error('教务页面打开失败：' + (reason || '导航超时'));
    failure.cause = error;
    throw failure;
  }
  await waitForAcademicApp(page);
  return page;
}

// 成绩页可能没有学号。用同一浏览器中新打开的学业页核对当前身份，避免沿用旧标签的数据。
async function verifyAcademicAccount(context, studentCode) {
  const page = await context.newPage();
  academicPages.add(page);
  try {
    await page.goto(academicTargets.academic, { waitUntil: 'domcontentloaded', timeout: 20000 });
    if (isAcademicLogin(page.url())) throw needLogin();
    const id = await page.waitForFunction(entry => {
      if (location.origin + location.pathname !== entry) return false;
      return String(window.CURRENT_PYFACX_USERID || window.pageMeta?.params?.USERID || window.pageMeta?.params?.XH || '').trim();
    }, academicEntry, { timeout: 8000 });
    return await id.jsonValue() === studentCode;
  } finally {
    if (!isAcademicLogin(page.url())) await page.close().catch(() => {});
  }
}

async function readGrades(context, studentCode) {
  try {
    const mismatch = { ok: false, error: '无法确认教务登录账号与档案一致，请核对登录账号' };
    if (!await verifyAcademicAccount(context, studentCode)) return mismatch;
    const page = await openAcademicPage(context, gradesEntry, '#/cjcx', true);
    const result = await readGradeHistory(page, studentCode);
    if (result.ok && !await verifyAcademicAccount(context, studentCode)) return mismatch;
    return result;
  } catch (error) {
    if (error && error.code === 'NEED_LOGIN') {
      return { ok: false, code: 'NEED_LOGIN', retryable: true, error: '需要完成统一认证后继续读取成绩' };
    }
    const reason = String((error && error.message) || '').split('?')[0].slice(0, 120);
    return { ok: false, error: '成绩查询页未就绪' + (reason ? '：' + reason : '，请在教务系统登录后重试') };
  }
}

// 入口卡片与详情共用地址。旧版可直接读取，多个培养方案由本人选择。
function academicPageState({ entry, studentCode, openDetails, waitUntil }) {
  if (location.origin + location.pathname !== entry) return false;
  const viewer = String(window.CURRENT_PYFACX_USERID || window.pageMeta?.params?.USERID || window.pageMeta?.params?.XH || '').trim();
  if (viewer && viewer !== studentCode) return 'mismatch';
  const buttons = [...document.querySelectorAll('button, a, [role="button"], .bh-btn, input[type="button"]')]
    .filter(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible'
      && (node.innerText || node.value || '').trim() === '查看详情');
  if (buttons.length) {
    if (!openDetails) return false;
    if (buttons.length > 1 || buttons[0].closest(':disabled, [aria-disabled="true"], .disabled')) return 'manual';
    return buttons[0];
  }
  if (!viewer || typeof window.WIS_EMAP_SERV?.getAbsPath !== 'function'
      || !window.CURRENT_XYWCCX_DQXNXQ || !window.CURRENT_XYWCCX_XKXNXQ) return false;
  if (openDetails && location.hash === '#/xywccx' && !window.CURRENT_PYFACX_PYFADM) {
    // 学期信息可能早于入口卡片。旧版页面没有按钮，给卡片留出渲染时间再回退。
    if (!waitUntil) return 'waitForCard';
    if (Date.now() < waitUntil) return false;
  }
  return 'ready';
}

// 与 full-v10 的 preselect_wccx.js 同源读取：汇总与一级分类始终返回；
// 明细另按选课学期读取课程池，已选学分按在读学期读取。
async function queryProgress({ studentCode, entry, includeDetails }) {
  if (location.origin + location.pathname !== entry) return { ok: false, error: '请重新进入学业完成查询' };
  const viewer = () => String(window.CURRENT_PYFACX_USERID || window.pageMeta?.params?.USERID || window.pageMeta?.params?.XH || '').trim();
  const mismatch = { ok: false, error: '学业查询账号与当前档案不一致，请核对登录账号' };
  if (!studentCode || viewer() !== studentCode) return mismatch;
  const term = window.CURRENT_XYWCCX_DQXNXQ;
  const selectionTerm = window.CURRENT_XYWCCX_XKXNXQ;
  let stage = '培养方案';
  async function fetchRows(action, params) {
    const path = window.WIS_EMAP_SERV.getAbsPath('/modules/xywccx/' + action + '.do');
    const endpoint = new URL(path, location.href);
    if (endpoint.origin !== location.origin || viewer() !== studentCode) throw new Error('学业页面变化');
    const response = await fetch(endpoint, {
      method: 'POST', body: new URLSearchParams(params), redirect: 'error', mode: 'same-origin',
      signal: AbortSignal.timeout(9000),
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    if (!response.ok) throw new Error('学业查询失败');
    const payload = await response.json();
    const node = payload?.datas?.[action];
    const result = node?.rows;
    if (!Array.isArray(result) || result.some(row => !row || (row.XH && String(row.XH) !== studentCode))) {
      throw new Error('学业查询结果异常');
    }
    // 分页总数沿用仓库既有别名（totalCount/total/totalRows）与 EMAP 的 extParams.totalSize；取不到为 null。
    let total = null;
    for (const value of [node?.totalCount, node?.total, node?.totalRows, node?.extParams?.totalSize]) {
      const number = count(value);
      if (number !== null) total = Math.max(total ?? 0, number);
    }
    return { rows: result, total };
  }
  async function rows(action, params) {
    const page = await fetchRows(action, params);
    if (page.total > page.rows.length) throw new Error('学业查询结果分页不完整');
    return page.rows;
  }
  const credit = value => {
    if (!['number', 'string'].includes(typeof value) || String(value).trim() === '') return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
  };
  // 与 buildAcademicPlan 的明确状态对齐，学校的数字代码原样保留。
  const ranks = new Map([['已通过', 3], ['已选', 2], ['不及格', 1], ['需重修', 1], ['待重修', 1]]);
  const fieldText = value => typeof value === 'string' || Number.isFinite(value) ? String(value).trim() : '';
  const count = value => {
    const number = credit(value);
    return Number.isSafeInteger(number) ? number : null;
  };
  try {
    const base = { XH: studentCode, PYFADM: window.CURRENT_PYFACX_PYFADM,
      BYNJDM: window.CURRENT_PYFACX_BYNJDM || '-', SCLBDM: window.CURRENT_PYFACX_SCLBDM || '04' };
    if (!base.PYFADM) {
      const filters = { XH: studentCode, SCLBDM: base.SCLBDM };
      let plans = await rows('cxxsscfa', filters);
      if (!plans.length) plans = await rows('cxxsscfa', { ...filters, '*order': '-CZSJ' });
      if (plans.length > 1) return { ok: false, error: '有多个培养方案，请手动打开对应的「查看详情」后重试' };
      const [plan] = plans;
      if (!plan?.PYFADM) return { ok: false, error: '未获取到当前培养方案' };
      base.PYFADM = plan.PYFADM;
      base.BYNJDM = plan.BYNJDM || base.BYNJDM;
      base.SCLBDM = plan.SCLBDM || base.SCLBDM;
    }
    stage = '学分汇总';
    const [summary] = await rows('cxscfa', base);
    if (!summary) return { ok: false, error: '未查询到培养方案学分汇总' };
    const requiredCredits = credit(summary.YQXF);
    const earnedCredits = credit(summary.WCXF);
    if (requiredCredits === null && earnedCredits === null) {
      return { ok: false, error: '无法识别学分汇总，请核对学业详情页的培养方案' };
    }
    stage = '培养方案分类';
    const nodes = await rows('cxscfakz', { ...base, XNXQDM: selectionTerm });
    // 按学号+节点作用域记忆，分类与节点明细共用一次查询，失败也缓存避免重复请求。
    const creditCache = new Map();
    function currentCredits(scope = {}) {
      const key = String(scope.KZH ?? '') + '|' + String(scope.KZLXDM ?? '');
      if (!creditCache.has(key)) {
        creditCache.set(key, rows('cxfakzyxxfgj', { ...base, XNXQDM: term, ...scope }).then(list => credit(list[0]?.XKXF)));
      }
      return creditCache.get(key);
    }
    stage = '本学期已选学分';
    const progress = {
      requiredCredits, earnedCredits,
      currentCredits: await currentCredits(),
      // 学校原始学期代码：DQ 为成绩学期、XK 为选课学期，缺一不可就留 null，不臆造成当前学期。
      currentTerm: String(term ?? '').trim() || null,
      selectionTerm: String(selectionTerm ?? '').trim() || null,
      categories: [],
    };
    if (typeof summary.CZSJ === 'string' && /^[0-9 :T./-]{8,30}$/.test(summary.CZSJ)) progress.calculatedAt = summary.CZSJ;
    if (!progress.calculatedAt) {
      const bodyText = (document.body && (document.body.innerText || document.body.textContent)) || '';
      const tm = /本数据上次计算时间\s*[:：]\s*(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})[日号]?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(bodyText);
      if (tm) progress.calculatedAt = tm[1] + '-' + String(tm[2]).padStart(2, '0') + '-' + String(tm[3]).padStart(2, '0') + ' ' + String(tm[4]).padStart(2, '0') + ':' + tm[5] + ':' + (tm[6] || '00');
    }
    const categories = nodes.filter(node => String(node.FKZH) === '-1' && node.KZM);
    async function readCategory(node) {
      const scope = { KZH: node.KZH, KZLXDM: node.KZLXDM ?? '' };
      return {
        name: String(node.KZM), requiredCredits: credit(node.YQXF), earnedCredits: credit(node.WCXF),
        currentCredits: node.KZH == null ? null : await currentCredits(scope).catch(() => null),
      };
    }
    // 与 v10 一样，每次最多并行查询四个分类，保持培养方案顺序。
    for (let i = 0; i < categories.length; i += 4) {
      progress.categories.push(...await Promise.all(categories.slice(i, i + 4).map(readCategory)));
    }
    if (includeDetails === true) {
      stage = '培养方案节点明细';
      const flatten = nodes.filter(node => node && node.KZH != null && String(node.KZH).trim() !== '');
      async function readNode(node) {
        const id = String(node.KZH).trim();
        const parentText = node.FKZH == null ? '' : String(node.FKZH).trim();
        const scope = { KZH: id, KZLXDM: node.KZLXDM ?? '' };
        // 节点已选按 DQ（成绩学期）读；失败只影响本节点。
        const current = await currentCredits(scope).catch(() => null);
        let courses = null;
        let coursesComplete = null;
        try {
          const page = await fetchRows('cxsxkqk', { ...base, XNXQDM: selectionTerm, KZH: id });
          // 同一课程号可能出现多次（先不及格后重修通过等），按状态优先级合并，不丢后出现的好结果。
          const byCourse = new Map();
          for (const row of page.rows) {
            const courseNumber = fieldText(row.KCH);
            if (!courseNumber) continue;
            const courseName = fieldText(row.KCM);
            const result = fieldText(row.SFTG_DISPLAY) || fieldText(row.SFTG);
            const status = result === '通过' || result === '是' ? '已通过' : result;
            const candidate = { courseNumber, courseName: courseName || null, credits: credit(row.XF), status: status || null };
            const key = JSON.stringify([courseNumber, courseName.normalize('NFKC').toLowerCase().replace(/\s+/g, '')]);
            const previous = byCourse.get(key);
            if (!previous) {
              byCourse.set(key, candidate);
              continue;
            }
            previous.courseName ??= candidate.courseName;
            previous.credits ??= candidate.credits;
            if ((ranks.get(status) || 0) > (ranks.get(previous.status) || 0)) previous.status = status;
          }
          courses = [...byCourse.values()];
          // 服务端分页总数大于本页行数时明细不完整，明确标 false，消费方不得据此断言必修刚好补齐。
          coursesComplete = page.total === null ? null : page.rows.length >= page.total;
        } catch {
          courses = null;
        }
        const name = String(node.KZM ?? '').trim();
        // full-v10 的培养方案节点使用 KCXZ，仅采用能直接识别的文字。
        const displayKind = typeof node.KCXZDM_DISPLAY === 'string' ? node.KCXZDM_DISPLAY.trim() : '';
        const planKind = typeof node.KCXZ === 'string' ? node.KCXZ.trim() : '';
        return {
          id, parentId: parentText || null, name: name || null,
          kind: displayKind || (['必修', '选修'].includes(planKind) ? planKind : null),
          requiredCredits: credit(node.YQXF), earnedCredits: credit(node.WCXF), currentCredits: current,
          availableCount: count(node.KXKCS),
          courses, coursesComplete,
        };
      }
      progress.nodes = [];
      for (let i = 0; i < flatten.length; i += 4) {
        progress.nodes.push(...await Promise.all(flatten.slice(i, i + 4).map(readNode)));
      }
    }
    return viewer() === studentCode ? { ok: true, progress } : mismatch;
  } catch {
    return { ok: false, error: stage + '查询失败，请核对学业完成查询页并重试' };
  }
}

async function readAcademicProgress(context, studentCode, includeDetails = false) {
  try {
    let page = await openAcademicPage(context, academicEntry, '#/xywccx');
    const params = { entry: academicEntry, studentCode, includeDetails: includeDetails === true };
    const waitForEntry = waitUntil => page.waitForFunction(academicPageState,
      { ...params, openDetails: true, waitUntil }, { timeout: 18000 });
    let state = await waitForEntry();
    if (!state.asElement() && await state.jsonValue() === 'waitForCard') {
      state = await waitForEntry(Date.now() + 3000);
    }
    const button = state.asElement();
    if (button) {
      const controller = new AbortController();
      const options = { timeout: 18000, signal: controller.signal };
      const popup = page.waitForEvent('popup', options);
      const inPlace = button.click({ timeout: 3000 })
        .then(() => page.waitForFunction(academicPageState, params, options))
        .then(() => page);
      const details = await Promise.any([popup, inPlace]).finally(() => controller.abort());
      if (details !== page) {
        page = details;
        academicPages.add(page);
        await page.waitForFunction(academicPageState, params, { timeout: 18000 });
      }
    } else if (await state.jsonValue() === 'manual') {
      return { ok: false, error: '请手动选择培养方案并点「查看详情」，然后重新查询' };
    }
    return await page.evaluate(queryProgress, params);
  } catch (error) {
    if (error && error.code === 'NEED_LOGIN') {
      return { ok: false, code: 'NEED_LOGIN', retryable: true, error: '需要完成统一认证后继续读取学业完成情况' };
    }
    return { ok: false, error: '学业完成查询页未就绪，请在受控浏览器登录并点「查看详情」后重试' };
  }
}


// 学业进度存档保护：只有「本人档案 + 学号一致 + 计算时间更新」的结果才允许覆盖上一次成功存档。
// 读取失败、切档或写入异常都不污染旧存档；原实现随 past-term-courses.js 一起物理删除，这里保留同等行为。
function progressText(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function progressIsObj(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function progressStudentId(obj) {
  if (!progressIsObj(obj)) return '';
  return progressText(obj.accountId || obj.studentCode || obj.XH);
}

function shouldReplaceSavedProgress({ saved = null, incoming = null, profileId = '', accountId = '' } = {}) {
  if (!progressIsObj(incoming)) return false;
  const expectedProfile = progressText(profileId);
  const expectedAccount = progressText(accountId);
  if (expectedProfile && progressText(incoming.profileId) && progressText(incoming.profileId) !== expectedProfile) return false;
  const inAccount = progressStudentId(incoming.progress) || progressText(incoming.accountId);
  if (expectedAccount && inAccount && inAccount !== expectedAccount) return false;
  if (saved && progressIsObj(saved)) {
    if (expectedProfile && progressText(saved.profileId) && progressText(saved.profileId) !== expectedProfile) return false;
    const savedAccount = progressText(saved.accountId) || progressStudentId(saved.progress);
    if (expectedAccount && savedAccount && savedAccount !== expectedAccount) return false;
  }
  if (!saved || !progressIsObj(saved.progress)) return true;
  const inTime = progressIsObj(incoming.progress) ? progressText(incoming.progress.calculatedAt) : '';
  const savedTime = progressText(saved.progress.calculatedAt);
  if (!savedTime) return true;
  const timestamp = value => Date.parse(value.replace(/[./]/g, '-').replace('T', ' '));
  const next = timestamp(inTime);
  const previous = timestamp(savedTime);
  if (!Number.isFinite(next)) return false;      // 新时间不可解析：保留旧存档
  if (!Number.isFinite(previous)) return true;   // 旧时间不可解析：有效的新时间可以替换
  return next > previous;
}

module.exports = { readAcademicProgress, readGrades, academicPages, academicHome, academicTargets, isAcademicLogin, verifyAcademicAccount, shouldReplaceSavedProgress };
