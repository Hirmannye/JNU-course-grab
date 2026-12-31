const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-theme-btn-test-'));
process.env.JNU_RUNTIME_DIR = runtimeDir;
const { startServer } = require('../src/server');

function findEdgeExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || null;
}

test('浅灰外框白色圆角主工作区、按钮主实次描边收敛与导入导出 Icon Label Button（980×680、1280×860 与 1920×1080）', { timeout: 120_000 }, async t => {
  const exe = findEdgeExecutable();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，跳过浏览器用例'); return; }
  const service = await startServer(0);
  t.after(async () => {
    await service.shutdown().catch(() => {});
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${service.port}`;
  const browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
  t.after(async () => { await browser.close().catch(() => {}); });
  const errors = [];
  try {
    for (const viewport of [{ width: 1280, height: 860 }, { width: 980, height: 680 }, { width: 1920, height: 1080 }]) {
      const page = await browser.newPage({ viewport });
      page.setDefaultTimeout(15000);
      page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
      page.on('console', msg => {
        if (msg.type() === 'error' || /Content Security Policy|Refused to apply inline/i.test(msg.text())) errors.push(`console: ${msg.text()}`);
      });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state);

      const shell = await page.evaluate(() => {
        const cs = sel => getComputedStyle(document.querySelector(sel));
        return {
          bodyBg: cs('body').backgroundColor,
          shellBg: cs('.app-shell').backgroundColor,
          sidebarBg: cs('.sidebar').backgroundColor,
          sidebarBorderRight: parseFloat(cs('.sidebar').borderRightWidth),
          brandBorderBottom: parseFloat(cs('.sidebar-brand').borderBottomWidth),
          topbarBg: cs('.topbar').backgroundColor,
          topbarBorderBottom: parseFloat(cs('.topbar').borderBottomWidth),
          paneBg: cs('#pane1').backgroundColor,
          paneRadius: parseFloat(cs('#pane1').borderRadius),
          navCurrentBg: cs('#workspaceNav button[aria-current]').backgroundColor,
          navCurrentWeight: cs('#workspaceNav button[aria-current]').fontWeight,
          docOverflow: document.documentElement.scrollHeight - innerHeight,
        };
      });
      assert.equal(shell.bodyBg, 'rgb(249, 250, 251)', '外圈为 DSH 同款浅灰 #f9fafb');
      assert.equal(shell.shellBg, 'rgb(249, 250, 251)');
      assert.equal(shell.sidebarBg, 'rgba(0, 0, 0, 0)', '侧栏融入外圈浅灰而非独立深灰块');
      assert.equal(shell.sidebarBorderRight, 0, '侧栏无右侧分割线');
      assert.equal(shell.brandBorderBottom, 0, '品牌区无分割线');
      assert.equal(shell.topbarBg, 'rgba(0, 0, 0, 0)', '顶栏坐于浅灰外框上');
      assert.equal(shell.topbarBorderBottom, 0, '顶栏无底部横分割长线');
      assert.equal(shell.paneBg, 'rgb(255, 255, 255)', '主工作区为纯白圆角面板');
      assert.ok(shell.paneRadius >= 10, '主工作区圆角');
      assert.equal(shell.navCurrentBg, 'rgba(0, 0, 0, 0)', '侧栏当前页不用白色高亮块');
      assert.equal(shell.navCurrentWeight, '700', '侧栏当前页用深色加粗字标识');
      const otherNavSel = '#workspaceNav button[aria-controls="creditsPage"]';
      await page.hover(otherNavSel);
      await page.waitForFunction(s => getComputedStyle(document.querySelector(s)).backgroundColor === 'rgb(239, 240, 241)', otherNavSel, { timeout: 3000 });
      await page.mouse.move(700, 420);
      assert.ok(shell.docOverflow <= 1, '无整页纵向溢出');

      // 用户 #1476 原截图页（学业情况）：两颗查询主按钮都无填充；顶栏登录改为绿色实心（#1710）
      await page.click('#workspaceNav button[aria-controls="creditsPage"]');
      await page.mouse.move(700, 420);
      const creditsFill = await page.evaluate(() => ({
        queryA: getComputedStyle(document.getElementById('academicProgressButton')).backgroundColor,
        queryB: getComputedStyle(document.getElementById('gradeHistoryButton')).backgroundColor,
        fills: [...document.querySelectorAll('.btn-fill')].filter(b => b.offsetParent !== null).map(b => ({ id: b.id, bg: getComputedStyle(b).backgroundColor })),
        loginBg: getComputedStyle(document.getElementById('startButton')).backgroundColor,
        login: (b => ({ w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height }))(document.getElementById('startButton')),
        stop: (b => ({ w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height }))(document.getElementById('stopButton')),
        actionsFirst: document.querySelector('.topbar').firstElementChild.className,
        chipsLast: [...document.querySelector('.topbar').children].at(-1).className,
        labelStyle: (() => { const span = document.querySelector('.topbar .profile-group > span'); const css = getComputedStyle(span); return { color: css.color, weight: css.fontWeight }; })(),
      }));
      assert.equal(creditsFill.queryA, 'rgb(255, 255, 255)', '学业完成查询按钮无填充');
      assert.equal(creditsFill.queryB, 'rgb(255, 255, 255)', '历次成绩查询按钮无填充');
      assert.deepEqual(creditsFill.fills, [], '学业情况页无浅蓝实心按钮');
      assert.equal(creditsFill.loginBg, 'rgb(22, 115, 68)', '顶栏登录为绿色实心 #167344');
      assert.equal(creditsFill.actionsFirst, 'top-actions', '三个动作按钮在顶栏最左');
      assert.equal(creditsFill.chipsLast, 'status-chips', '状态胶囊在顶栏最右');
      assert.equal(creditsFill.labelStyle.color, 'rgb(17, 24, 39)', '当前档案四字为黑色');
      assert.ok(Number(creditsFill.labelStyle.weight) >= 700, '当前档案四字加粗 ' + creditsFill.labelStyle.weight);
      assert.ok(creditsFill.login.h >= 32 && creditsFill.stop.h >= 32, '登录与登出停止按钮放大 ' + creditsFill.login.h + '/' + creditsFill.stop.h);
      assert.ok(creditsFill.login.w >= 40, '登录按钮宽度 ' + creditsFill.login.w);

      // 顶栏登录与页面主操作均为绿色实心。
      await page.click('#workspaceNav button[aria-controls="snipTasksPage"]');
      await page.mouse.move(700, 420);
      const snipStartBg = await page.evaluate(() => {
        const s = document.getElementById('startSnipButton');
        return { bg: getComputedStyle(s).backgroundColor, enabled: !s.disabled };
      });
      assert.ok(snipStartBg.enabled && snipStartBg.bg === 'rgb(22, 115, 68)', '开始蹲课为绿色实心');
      await page.click('#workspaceNav button[aria-controls="catalogPage"]');
      await page.waitForSelector('#readLiveCatalogButton');
      await page.mouse.move(700, 420);
      const liveBtnBg = await page.evaluate(() => getComputedStyle(document.getElementById('readLiveCatalogButton')).backgroundColor);
      assert.equal(liveBtnBg, 'rgb(22, 115, 68)', '从选课系统读取并保存为绿色实心');
      await page.click('#workspaceNav button[aria-controls="creditsPage"]');
      await page.click('#workspaceNav button[aria-controls="profilesPage"]');
      await page.mouse.move(700, 420);
      const palette = await page.evaluate(() => {
        const styleOf = id => {
          const s = getComputedStyle(document.getElementById(id));
          return { bg: s.backgroundColor, color: s.color, border: s.borderTopColor };
        };
        const anchor = document.getElementById('importProfileButton');
        const mk = cls => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = cls; b.textContent = '导入档案';
          anchor.parentElement.appendChild(b);
          return b;
        };
        const plain = mk('btn');
        const icon = mk('btn btn-icon-import');
        const rOf = b => {
          const cs = getComputedStyle(b);
          const r = b.getBoundingClientRect();
          return { bg: cs.backgroundColor, color: cs.color, border: cs.borderTopColor, radius: cs.borderTopLeftRadius, h: r.height, pl: cs.paddingLeft, pr: cs.paddingRight };
        };
        const plainMetrics = rOf(plain);
        const iconMetrics = rOf(icon);
        plain.remove(); icon.remove();
        const block = document.querySelector('#profilesPage .workspace-block');
        return {
          primary: styleOf('newProfileButton'),
          softSecondary: styleOf('importProfileButton'),
          plainMetrics, iconMetrics,
          startFillBg: getComputedStyle(document.getElementById('startButton')).backgroundColor,
          startFillColor: getComputedStyle(document.getElementById('startButton')).color,
          visibleFillCount: [...document.querySelectorAll('.btn-fill')].filter(b => b.offsetParent !== null).length,
          blockBg: getComputedStyle(block).backgroundColor,
          blockBorder: parseFloat(getComputedStyle(block).borderTopWidth),
        };
      });
      assert.equal(palette.primary.bg, 'rgb(255, 255, 255)', '页内原 primary 按钮改为无填充白底，避免穿插实心');
      assert.equal(palette.primary.color, 'rgb(31, 41, 55)');
      assert.equal(palette.softSecondary.bg, 'rgb(255, 255, 255)', 'primary-soft 收敛为白底描边次按钮');
      assert.deepEqual(palette.iconMetrics, palette.plainMetrics, '图标按钮高度、圆角、内边距、颜色与纯文字次按钮完全一致');
      assert.equal(palette.blockBg, 'rgb(248, 249, 251)', '内层分区用浅灰底色块区分');
      assert.equal(palette.blockBorder, 0, '内层分区不靠外圈描边分割线');
      assert.equal(palette.startFillBg, 'rgb(22, 115, 68)', '顶栏登录为绿色实心 #167344');
      assert.equal(palette.startFillColor, 'rgb(255, 255, 255)');
      assert.equal(palette.visibleFillCount, 0, '页面视图不再有浅蓝实心按钮');

      const profileIconGeometry = await page.evaluate(() => {
        const btn = document.getElementById('importProfileButton');
        const bef = getComputedStyle(btn, '::before');
        const cs = getComputedStyle(btn);
        const hadImport = btn.classList.contains('btn-icon-import');
        btn.classList.remove('btn-icon-import');
        const plainH = btn.getBoundingClientRect().height;
        const plainPL = parseFloat(getComputedStyle(btn).paddingLeft);
        const plainPR = parseFloat(getComputedStyle(btn).paddingRight);
        btn.classList.add('btn-icon-import');
        const rect = btn.getBoundingClientRect();
        return {
          iconW: parseFloat(bef.width), iconH: parseFloat(bef.height),
          gap: parseFloat(cs.gap), alignItems: cs.alignItems,
          h: rect.height, plainH,
          padLeftEq: Math.abs(parseFloat(cs.paddingLeft) - plainPL) < 0.05,
          padRightEq: Math.abs(parseFloat(cs.paddingRight) - plainPR) < 0.05,
          iconColor: bef.backgroundColor, textColor: cs.color,
          importMask: bef.maskImage,
          exportMask: getComputedStyle(document.getElementById('exportProfileButton'), '::before').maskImage,
          exportIconColor: getComputedStyle(document.getElementById('exportProfileButton'), '::before').backgroundColor,
          exportTextColor: getComputedStyle(document.getElementById('exportProfileButton')).color,
          childElements: btn.children.length,
          ariaLabel: btn.getAttribute('aria-label'),
        };
      });
      assert.equal(profileIconGeometry.iconW, 16);
      assert.equal(profileIconGeometry.iconH, 16);
      assert.ok(profileIconGeometry.gap >= 6 && profileIconGeometry.gap <= 8, `间距 ${profileIconGeometry.gap}`);
      assert.equal(profileIconGeometry.alignItems, 'center', '图标与文字垂直居中');
      assert.ok(Math.abs(profileIconGeometry.h - profileIconGeometry.plainH) < 0.5, '加图标不加高按钮');
      assert.ok(profileIconGeometry.padLeftEq && profileIconGeometry.padRightEq, '左右内边距与纯文字按钮一致');
      assert.equal(profileIconGeometry.iconColor, profileIconGeometry.textColor, '图标 currentColor 与文字同色');
      assert.notEqual(profileIconGeometry.importMask, profileIconGeometry.exportMask, '导入用向上箭头、导出用向下箭头，图标不同');
      assert.equal(profileIconGeometry.exportIconColor, profileIconGeometry.exportTextColor);
      assert.equal(profileIconGeometry.childElements, 0, '图标用伪元素，不往按钮里塞多余子元素或装饰');
      assert.equal(profileIconGeometry.ariaLabel, null, '图标按钮可访问名称直接来自文字');

      assert.equal(await page.getByRole('button', { name: '导入档案', exact: true }).count(), 1, '可访问名称精确等于文字');
      await page.hover('#importProfileButton');
      await page.waitForTimeout(60);
      const hoverMatch = await page.evaluate(() => {
        const b = document.getElementById('importProfileButton');
        return { icon: getComputedStyle(b, '::before').backgroundColor, text: getComputedStyle(b).color };
      });
      assert.equal(hoverMatch.icon, hoverMatch.text, '悬停时图标随文字一起变色');
      await page.mouse.move(700, 420);

      // 任务台已完成历史 tiny 导出按钮：图标 16px、不加高、内边距与纯文字 tiny 一致
      await page.click('#workspaceNav button[aria-controls="grabTasksPage"]');
      const tinyMetrics = await page.evaluate(() => {
        const real = document.getElementById('grabExportCompletedButton');
        const mk = cls => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = cls; b.textContent = '导出';
          real.parentElement.appendChild(b);
          return b;
        };
        const plain = mk('btn tiny');
        const icon = mk('btn tiny btn-icon-export');
        const m = b => {
          const r = b.getBoundingClientRect();
          const cs = getComputedStyle(b);
          return { h: r.height, pl: cs.paddingLeft, pr: cs.paddingRight, bg: cs.backgroundColor, color: cs.color, border: cs.borderTopColor };
        };
        const p = m(plain); const i = m(icon);
        plain.remove(); icon.remove();
        return {
          same: p.h > 10 && JSON.stringify(p) === JSON.stringify(i),
          realHasClass: real.classList.contains('btn-icon-export'),
          iconW: parseFloat(getComputedStyle(real, '::before').width),
          iconH: parseFloat(getComputedStyle(real, '::before').height),
          gap: parseFloat(getComputedStyle(real).gap),
        };
      });
      assert.ok(tinyMetrics.same && tinyMetrics.realHasClass, 'tiny 导出按钮加图标后尺寸与内边距与纯文字一致');
      assert.equal(tinyMetrics.iconW, 16);
      assert.equal(tinyMetrics.iconH, 16);
      assert.ok(tinyMetrics.gap >= 6 && tinyMetrics.gap <= 8);

      // 目录动态导入快照 / 导出快照按钮 + 预设动态导入/导出按钮图标检查
      await page.evaluate(() => {
        const wb = window.jnuWorkbench;
        wb.getCatalogSummaries = () => [{
          id: 'srv-cat-1', catalogId: 'srv-cat-1', _local: false, fileName: '虚构批次.json',
          term: '2026-2027-2', campus: '番禺', batchCode: 'B1', batchName: '虚构批次',
          typeName: '通识选修课', rowCount: 1, complete: true,
        }];
        wb.selectedCatalogIds = ['srv-cat-1'];
        wb.renderCatalogSourceList?.();
      });
      await page.click('#workspaceNav button[aria-controls="catalogPage"]');
      await page.waitForSelector('#catKeywordInput');
      const catalogIcons = await page.evaluate(() => {
        const importBtn = [...document.querySelectorAll('.catalog-sources button')].find(b => b.textContent === '导入快照');
        return {
          importHasIcon: Boolean(importBtn && importBtn.classList.contains('btn-icon-import')),
          exportCount: document.querySelectorAll('.catalog-sources .btn-icon-export').length,
        };
      });
      assert.equal(catalogIcons.importHasIcon, true, '动态导入快照按钮带向上箭头');
      assert.ok(catalogIcons.exportCount >= 1, '动态目录导出按钮带向下箭头');

      // 双页焦点采用标题文字深浅区分（新页头带彩色图标块、无底线下划线），悬停才出灰色高亮，面板无整圈 outline
      await page.evaluate(() => window.jnuWorkbench.workspace.openPair('catalogPage', 'presetsPage'));
      await page.waitForTimeout(80);
      const splitFocus = await page.evaluate(() => {
        const active = document.querySelector('.workspace-pane.is-active');
        const others = [...document.querySelectorAll('.workspace-pane')].filter(p => p !== active && getComputedStyle(p).display !== 'none');
        const acs = getComputedStyle(active);
        const activeTitleBg = getComputedStyle(active.querySelector('.pane-title')).backgroundColor;
        return {
          outlineStyle: acs.outlineStyle,
          outlineWidth: parseFloat(acs.outlineWidth),
          activeTitleBg,
          activeTitleShadow: getComputedStyle(active.querySelector('.pane-title')).boxShadow,
          otherTitleBgs: others.map(p => getComputedStyle(p.querySelector('.pane-title')).backgroundColor),
          otherTitleShadows: others.map(p => getComputedStyle(p.querySelector('.pane-title')).boxShadow),
          otherPaneBg: others.map(p => getComputedStyle(p).backgroundColor),
          docOverflow: document.documentElement.scrollHeight - innerHeight,
        };
      });
      assert.ok(splitFocus.outlineStyle === 'none' || splitFocus.outlineWidth === 0, '双页激活面板无整圈焦点描边');
      assert.equal(splitFocus.activeTitleBg, 'rgba(0, 0, 0, 0)', '激活标题按钮本体保持透明（高亮只在图标色块）');
      assert.equal(splitFocus.activeTitleShadow, 'none', '激活标题已去除圆角矩形下半深色轮廓线');
      assert.ok(splitFocus.otherTitleShadows.every(s => s === 'none'), '非激活标题同样无底线条');
      assert.ok(splitFocus.otherTitleBgs.length >= 1 && splitFocus.otherTitleBgs.every(c => c === 'rgba(0, 0, 0, 0)'), '非焦点页签保持透明标题按钮');
      assert.ok(splitFocus.otherPaneBg.every(c => c === 'rgb(255, 255, 255)'), '双页主区均为白色圆角面板');
      assert.ok(splitFocus.docOverflow <= 1, '双页模式无整页溢出');

      // #1459：任务页、目录页内部面板与表格与主窗外边缘预留足够间隙，弹窗内边距充足
      await page.click('#closeSplitButton');
      for (const pageId of ['grabTasksPage', 'snipTasksPage']) {
        await page.click(`#workspaceNav button[aria-controls="${pageId}"]`);
        await page.waitForTimeout(50);
        const gaps = await page.evaluate(id => {
          const root = document.getElementById(id);
          const pr = root.getBoundingClientRect();
          const panel = root.querySelector('.task-panel').getBoundingClientRect();
          const hist = root.querySelector('.history-panel').getBoundingClientRect();
          const runFirst = root.querySelector('.mode-run-bar button').getBoundingClientRect();
          const pnl = root.querySelector('.task-panel').getBoundingClientRect();
          return {
            left: panel.left - pr.left, right: pr.right - panel.right, bottom: pr.bottom - hist.bottom,
            runInset: runFirst.left - pnl.left,
          };
        }, pageId);
        assert.ok(gaps.left >= 10 && gaps.right >= 10 && gaps.bottom >= 10, `${pageId} 面板四周留白充足: ${JSON.stringify(gaps)}`);
        assert.ok(gaps.runInset >= 10, `${pageId} 运行栏按钮不贴面板左缘: ${gaps.runInset}`);
      }
      await page.click('#workspaceNav button[aria-controls="catalogPage"]');
      await page.waitForTimeout(50);
      const catGap = await page.evaluate(() => {
        const pr = document.getElementById('catalogPage').getBoundingClientRect();
        const wrap = document.querySelector('#catalogPage .catalog-table-wrap').getBoundingClientRect();
        return { left: wrap.left - pr.left, bottom: pr.bottom - wrap.bottom };
      });
      assert.ok(catGap.left >= 10 && catGap.bottom >= 10, `目录表格不贴主窗左/下边缘: ${JSON.stringify(catGap)}`);
      await page.click('#workspaceNav button[aria-controls="grabTasksPage"]');
      const runBarInfo = await page.evaluate(() => {
        const all = [...document.querySelectorAll('#grabTasksPage .mode-run-bar .btn:not(:disabled)')];
        const others = all.filter(b => b.id !== 'startGrabButton');
        const start = document.getElementById('startGrabButton');
        const css = getComputedStyle(start);
        return {
          othersUnfilled: others.every(b => getComputedStyle(b).backgroundColor === 'rgb(255, 255, 255)'),
          startBg: css.backgroundColor, startColor: css.color,
          startBorder: css.borderTopColor,
          brandFontSize: parseFloat(getComputedStyle(document.querySelector('.sidebar-brand .brand-text strong')).fontSize),
          brandClient: document.querySelector('.sidebar-brand .brand-text strong').clientWidth,
          brandScroll: document.querySelector('.sidebar-brand .brand-text strong').scrollWidth,
          sidebarW: document.querySelector('.sidebar').getBoundingClientRect().width,
          brandNoOverflow: (el => el.scrollWidth <= el.clientWidth + 1)(document.querySelector('.sidebar-brand .brand-text strong')),
          paneTitleFontSize: parseFloat(getComputedStyle(document.getElementById('pane1Title')).fontSize),
          loginBlue: getComputedStyle(document.getElementById('startButton')).backgroundColor,
        };
      });
      assert.ok(runBarInfo.othersUnfilled, '运行栏除指定的开始抢课外其余按钮全部无填充白底');
      assert.equal(runBarInfo.startBg, 'rgb(22, 115, 68)', '开始抢课为绿色实心 #167344');
      assert.equal(runBarInfo.startColor, 'rgb(255, 255, 255)');
      assert.ok(runBarInfo.brandFontSize >= 16 && runBarInfo.brandNoOverflow, `左上角品牌标题放大且不溢出 (${runBarInfo.brandFontSize}px, client=${runBarInfo.brandClient}, scroll=${runBarInfo.brandScroll}, sbW=${runBarInfo.sidebarW}, vp=${viewport.width})`);
      assert.ok(runBarInfo.paneTitleFontSize >= 14, `页签标题适度放大 (${runBarInfo.paneTitleFontSize}px)`);
      assert.equal(runBarInfo.loginBlue, 'rgb(22, 115, 68)', '顶栏登录为绿色实心，不计入页内填充名额');
      await page.click('#grabSettingsButton');
      await page.waitForSelector('#modalBackdrop:not(.hidden)');
      const modalPads = await page.evaluate(() => ({
        bodyLeft: parseFloat(getComputedStyle(document.querySelector('.modal-body')).paddingLeft),
        footBottom: parseFloat(getComputedStyle(document.querySelector('.modal-foot')).paddingBottom),
        headLeft: parseFloat(getComputedStyle(document.querySelector('.modal-head')).paddingLeft),
      }));
      assert.ok(modalPads.bodyLeft >= 16 && modalPads.headLeft >= 16 && modalPads.footBottom >= 12, `弹窗内边距充足: ${JSON.stringify(modalPads)}`);
      const modalFills = await page.evaluate(() => {
        const footBtns = [...document.querySelectorAll('.modal-foot button')];
        const fills = footBtns.filter(b => b.classList.contains('btn-fill'));
        return { fillCount: fills.length, bg: fills[0] ? getComputedStyle(fills[0]).backgroundColor : null, anySolidSuccess: footBtns.some(b => getComputedStyle(b).backgroundColor === 'rgb(22, 115, 68)') };
      });
      assert.ok(modalFills.fillCount <= 1, '弹窗页脚实心填充按钮至多 1 个');
      assert.equal(modalFills.bg, 'rgb(47, 111, 237)', '弹窗主确认按钮用浅蓝 #2f6fed 强调');
      assert.equal(modalFills.anySolidSuccess, false, 'success 按钮改为无填充，不再出现绿色实心穿插');
      await page.click('#modalCloseButton');

      // 侧栏收起后仍保持浅灰外圈 + 白色圆角主区且无整页溢出
      await page.click('#toggleSidebarButton');
      await page.waitForTimeout(80);
      const collapsed = await page.evaluate(() => ({
        sidebarBg: getComputedStyle(document.querySelector('.sidebar')).backgroundColor,
        sidebarBorderRight: parseFloat(getComputedStyle(document.querySelector('.sidebar')).borderRightWidth),
        paneBg: getComputedStyle(document.getElementById('pane1')).backgroundColor,
        docOverflow: document.documentElement.scrollHeight - innerHeight,
      }));
      assert.equal(collapsed.sidebarBg, 'rgba(0, 0, 0, 0)');
      assert.equal(collapsed.sidebarBorderRight, 0);
      assert.equal(collapsed.paneBg, 'rgb(255, 255, 255)');
      assert.ok(collapsed.docOverflow <= 1);

      await page.close();
    }
    const criticalErrors = errors.filter(e => !/Failed to load resource/.test(e));
    assert.deepEqual(criticalErrors, [], `零 pageerror / 零 CSP 错误，实际：${JSON.stringify(errors)}`);
  } finally {
  }
});
