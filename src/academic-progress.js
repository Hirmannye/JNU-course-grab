'use strict';

const academicEntry = 'https://jw.jnu.edu.cn/jwapp/sys/xywccx/*default/index.do';
const academicPages = new WeakSet();

function isAcademicPage(page) {
  if (page.isClosed() || !URL.canParse(page.url())) return false;
  const url = new URL(page.url());
  return url.origin + url.pathname === academicEntry;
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

// 与 full-v10 的 preselect_wccx.js 同源读取，只把汇总和一级分类带回工作台。
async function queryProgress({ studentCode, entry }) {
  if (location.origin + location.pathname !== entry) return { ok: false, error: '请重新进入学业完成查询' };
  const viewer = () => String(window.CURRENT_PYFACX_USERID || window.pageMeta?.params?.USERID || window.pageMeta?.params?.XH || '').trim();
  const mismatch = { ok: false, error: '学业查询账号与当前档案不一致，请核对登录账号' };
  if (!studentCode || viewer() !== studentCode) return mismatch;
  const term = window.CURRENT_XYWCCX_DQXNXQ;
  const selectionTerm = window.CURRENT_XYWCCX_XKXNXQ;
  let stage = '培养方案';
  async function rows(action, params) {
    const path = window.WIS_EMAP_SERV.getAbsPath('/modules/xywccx/' + action + '.do');
    const endpoint = new URL(path, location.href);
    if (endpoint.origin !== location.origin || viewer() !== studentCode) throw new Error('学业页面变化');
    const response = await fetch(endpoint, {
      method: 'POST', body: new URLSearchParams(params), redirect: 'error', mode: 'same-origin',
      signal: AbortSignal.timeout(9000),
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    if (!response.ok) throw new Error('学业查询失败');
    const result = (await response.json())?.datas?.[action]?.rows;
    if (!Array.isArray(result) || result.some(row => !row || (row.XH && String(row.XH) !== studentCode))) {
      throw new Error('学业查询结果异常');
    }
    return result;
  }
  const credit = value => {
    if (!['number', 'string'].includes(typeof value) || String(value).trim() === '') return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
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
    async function currentCredits(scope = {}) {
      const [row] = await rows('cxfakzyxxfgj', { ...base, XNXQDM: term, ...scope });
      return credit(row?.XKXF);
    }
    stage = '本学期已选学分';
    const progress = {
      requiredCredits, earnedCredits,
      currentCredits: await currentCredits(), categories: [],
    };
    if (typeof summary.CZSJ === 'string' && /^[0-9 :T./-]{8,30}$/.test(summary.CZSJ)) progress.calculatedAt = summary.CZSJ;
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
    return viewer() === studentCode ? { ok: true, progress } : mismatch;
  } catch {
    return { ok: false, error: stage + '查询失败，请核对学业完成查询页并重试' };
  }
}

async function readAcademicProgress(context, studentCode) {
  try {
    let page = context.pages().reverse().find(isAcademicPage);
    if (!page) {
      page = await context.newPage();
      academicPages.add(page);
      await page.goto(academicEntry + '#/xywccx', { waitUntil: 'domcontentloaded', timeout: 15000 });
    } else {
      academicPages.add(page);
    }
    const params = { entry: academicEntry, studentCode };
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
  } catch {
    return { ok: false, error: '学业完成查询页未就绪，请在受控浏览器登录并点「查看详情」后重试' };
  }
}

module.exports = { readAcademicProgress, academicPages };
