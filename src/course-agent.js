const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { chromium } = require('playwright-core');
const CourseRules = require('../public/lib/course-rules');
const { validCredits } = require('./store');
const { traceGrab } = require('./grab-trace');
const CatalogReader = require('./catalog-reader');
const { readAcademicProgress, readGrades, academicPages, academicHome, academicTargets, isAcademicLogin } = require('./academic-progress');
const EnrollApi = require('./enroll-api');
const TaskGroups = require('./task-groups');

const { TERMINAL_TASK_STATUSES } = CourseRules;
// 备选和已选互斥检查兼容学期代码与中文名称。
const termMatches = (left, right) => left === right || CourseRules.sameTerm(left, right);
const selectionKey = row => [row.batchCode, row.teachingClassId, row.testTeachingClassId].join('|');
function resultSource(course) {
  const type = course.resultEndpoint || course.teachingClassType || course.submitType || '';
  return String(type).toUpperCase() === 'XGXK' ? 'publicCourseResult' : 'courseResult';
}
const DEFAULT_MAX_ATTEMPTS = 8;
const SUBMIT_TYPE_ROTATION = ['QXKC', 'XGXK', 'FANKC', 'TJKC'];

const LOGIN_URL = 'https://icas.jnu.edu.cn/cas/login';
const PORTALS = Object.freeze({
  standard: {
    id: 'standard',
    label: '本科生选课系统',
    hostname: 'jwxk.jnu.edu.cn',
    startUrl: 'https://jwxk.jnu.edu.cn/',
  },
});
const SNIP_ACTION_GAP_MS = 1_500;
const DEFAULT_TIMEOUT = 15_000;
const GRAB_READINESS_REFRESH_MS = 20_000;
const GRAB_WARMUP_LEAD_MS = 30_000;
const LOGIN_ENTRY_NAME = /^(?:登\s*录|统一认证|统一认证登录|登录选课系统|进入系统|进入选课系统)$/;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForSubmit(evaluator, timeoutMs, message) {
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve({ stage: 'submit', code: 'TIMEOUT', pagePending: true, message }), timeoutMs);
  });
  try {
    return await Promise.race([evaluator, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const safeUrl = value => {
  try {
    const url = new URL(String(value || ''));
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch (_) {
    return String(value || '').replace(/[?#].*$/, '');
  }
};

function scrubDiagnosticText(value, limit) {
  return String(value || '')
    .replace(/[\w.+-]+@[\w.-]+/g, '[redacted]')
    .replace(/\b\d{5,}\b/g, '[redacted]')
    .replace(/\b(?:token|ticket|code|authorization|cookie|set-cookie|password|passwd|session(?:id)?)\s*[:=]\s*\S+/ig, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

const SENSITIVE_LOG_KEY = /password|passwd|cookie|authorization|credential|secret|student(?:id|number|code|info)?|account(?:id)?|user(?:id|number)?|token|ticket|captcha|verifycode/i;

function scrubLogData(value, depth = 0) {
  if (depth > 4) return '[truncated]';
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return scrubDiagnosticText(value, 800);
  if (Array.isArray(value)) return value.slice(0, 50).map(item => scrubLogData(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    let count = 0;
    for (const [key, item] of Object.entries(value)) {
      if (count++ >= 80) break;
      out[key] = SENSITIVE_LOG_KEY.test(key) ? '[redacted]' : scrubLogData(item, depth + 1);
    }
    return out;
  }
  return '';
}

function browserCasSucceeded() {
  if (!['https://icas.jnu.edu.cn', 'https://auth4.jnu.edu.cn'].includes(location.origin)) return false;
  if ([...document.querySelectorAll('input[type=password]')].some(field => field.getClientRects().length)) return false;
  return /成功登录|登录成功|已登录|成功登入|退出登录|log in successful/i.test(document.body?.innerText || '') ||
    !!document.querySelector('a[href*="/cas/logout"]');
}

function nowIso() {
  return new Date().toISOString();
}

function parseCapacity(text, isFull) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  const ratio = normalized.match(/(\d+)\s*[/／]\s*(\d+)/);
  if (ratio) {
    const selected = Number(ratio[1]);
    const capacity = Number(ratio[2]);
    return { selected, capacity, remaining: Math.max(0, capacity - selected) };
  }
  const number = normalized.match(/(\d+)/);
  if (isFull && number) {
    return { selected: null, capacity: Number(number[1]), remaining: 0 };
  }
  return { selected: null, capacity: number ? Number(number[1]) : null, remaining: null };
}

function assessCourseResult(result) {
  const capacity = parseCapacity(result.capacityText, result.isFull);
  const hasRatio = /\d+\s*[/／]\s*\d+/.test(result.capacityText || '');
  const hasAvailabilitySignal = ['0', '1'].includes(result.fullFlag) ||
    hasRatio || /可选|不可选|已满/.test(result.capacityText || '');
  const consistent = !(capacity.remaining === 0 && result.fullFlag === '0') &&
    !(capacity.remaining > 0 && result.isFull);
  const reliable = Boolean(result.alreadySelected || (result.courseName && hasAvailabilitySignal && consistent));
  return {
    ...result,
    ...capacity,
    reliable,
    available: reliable && !result.alreadySelected && !result.isFull && result.choiceVisible &&
      !result.disabled && !result.isConflict && capacity.remaining !== 0,
  };
}

function taskModeOf(course) {
  return CourseRules.storedTaskMode(course && course.mode) || 'snip';
}

function needsFinalGrabPreheat(course, warmup, now, page, generation) {
  if (taskModeOf(course) !== 'grab' || !course.startAt) return false;
  const untilStart = new Date(course.startAt).getTime() - now;
  if (untilStart <= 0 || untilStart > GRAB_WARMUP_LEAD_MS) return false;
  return !warmup || warmup.page !== page || warmup.generation !== generation || warmup.phase !== 'final';
}

function retryDelayMs(reply) {
  const seconds = String(reply?.message || '').match(/(\d+(?:\.\d+)?)\s*秒/);
  return Math.max(Number(reply?.retryAfterMs) || 0, seconds ? Number(seconds[1]) * 1000 : 0);
}

function taskOrderValue(course) {
  const n = Number(course?.order);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

function isCourseDueAt(course, nowMs = Date.now(), ignoreBatchOpenTime = false) {
  if (!course) return false;
  if (TERMINAL_TASK_STATUSES.has(course.status)) return false;
  const skipStart = ignoreBatchOpenTime && taskModeOf(course) === 'grab';
  if (skipStart && !course.pendingVerification && !course.verifyBeforeRetry &&
      (['scheduled', 'preheated'].includes(course.status) ||
       (course.status === 'queued' && course.nextCheckAt === CourseRules.parseBeijingTime(course.beginTime)))) return true;
  if (!skipStart && course.startAt && course.status !== 'dry-run-ok') {
    const startMs = new Date(course.startAt).getTime();
    if (Number.isFinite(startMs) && startMs > nowMs) return false; // 未到达执行时间
  }
  return course.nextCheckAt == null || course.nextCheckAt === 0 || course.nextCheckAt <= nowMs;
}

// 先判断目标是否到达执行时间，再按用户指定 order 处理符合条件的目标（#125）。
// 未带 order 的旧任务保持原 grab 优先与稳定数组顺序。
// 抢课与蹲课统一顺位：先组内 rank（共用 0 起），再用户组序（order），最后模式与原始位置。
// 未到执行时间的任务在过滤阶段就被剔除，因此不会挡住其他组；无分组任务沿用原 order 规则。
function sortDueCourses(courses, nowMs = Date.now(), ignoreBatchOpenTime = false, options = {}) {
  const { groups, byId } = options?.groupIndex || TaskGroups.buildGroups(courses);
  return (Array.isArray(courses) ? courses : [])
    .map((course, index) => ({ course, index }))
    .filter(({ course }) => isCourseDueAt(course, nowMs, ignoreBatchOpenTime))
    .map(({ course, index }) => ({
      course,
      index,
      key: {
        ...TaskGroups.scheduleKeyOf(course,
          TaskGroups.rankOf(course) === 0 ? taskOrderValue(course) : groups.get(TaskGroups.groupIdOf(course))?.order ?? taskOrderValue(course),
          byId.get(course.fallbackFor)),
        index,
      },
    }))
    .sort((a, b) => TaskGroups.compareSchedule(a.key, b.key))
    .map(({ course }) => course);
}

function isCreditLimitMessage(message) {
  const text = String(message || '').replace(/\s+/g, ' ');
  return /学分.{0,16}(?:达到|已达|超过|超出|上限|限制|选满)|(?:达到|已达|超过|超出).{0,12}学分.{0,12}(?:上限|限制)|可选学分.{0,12}(?:不足|为\s*0|上限)/.test(text);
}


function isLoginGuideUrl(url) {
  return /^https:\/\/netc\.jnu\.edu\.cn\/2020\/1124\/c10374a565499\/page\.htm(?:[?#]|$)/i.test(String(url || ''));
}

function isAccessDeniedMessage(message) {
  return /未获得.{0,12}(?:本系统|系统).{0,12}访问授权|(?:无权|没有权限|未授权).{0,12}(?:访问|进入).{0,12}(?:选课|本系统|系统)/.test(
    String(message || '').replace(/\s+/g, ' '),
  );
}

function executableFromOpenCommand(command) {
  const text = String(command || '').trim();
  const quoted = text.match(/^"([^"]+\.exe)"/i);
  const plain = text.match(/^(.+?\.exe)(?:\s|$)/i);
  const executable = quoted?.[1] || plain?.[1] || '';
  return executable.replace(/%([^%]+)%/g, (_match, name) => process.env[name] || process.env[name.toUpperCase()] || `%${name}%`);
}

function isChromiumExecutable(executablePath) {
  return /(?:^|[\\/])(msedge|chrome|chromium|brave|vivaldi|opera)\.exe$/i.test(String(executablePath || ''));
}

function browserLabel(executablePath) {
  const executable = path.basename(String(executablePath || ''), '.exe').toLowerCase();
  return ({ msedge: 'Microsoft Edge', chrome: 'Google Chrome', chromium: 'Chromium', brave: 'Brave', vivaldi: 'Vivaldi', opera: 'Opera' })[executable] || executable || 'Chromium';
}

function findDefaultChromiumBrowser() {
  if (process.platform !== 'win32') return null;
  try {
    const choice = execFileSync('reg.exe', [
      'query',
      'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice',
      '/v',
      'ProgId',
    ], { encoding: 'utf8', windowsHide: true, timeout: 3_000 });
    const progId = choice.match(/ProgId\s+REG_\w+\s+([^\r\n]+)/i)?.[1]?.trim();
    if (!progId) return null;
    const openCommand = execFileSync('reg.exe', [
      'query',
      `HKCR\\${progId}\\shell\\open\\command`,
      '/ve',
    ], { encoding: 'utf8', windowsHide: true, timeout: 3_000 });
    const command = openCommand.match(/REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i)?.[1]?.trim();
    const executablePath = executableFromOpenCommand(command);
    if (!isChromiumExecutable(executablePath) || !fs.existsSync(executablePath)) return null;
    return { executablePath, label: browserLabel(executablePath), source: '系统默认浏览器' };
  } catch (_) {
    return null;
  }
}

function isCourseSearchResponse(response, expectedHostname = PORTALS.standard.hostname) {
  try {
    const request = response.request();
    const url = new URL(response.url());
    return ['xhr', 'fetch'].includes(request.resourceType()) &&
      request.method() === 'POST' &&
      url.hostname === expectedHostname &&
      /\/sys\/xsxkapp\/elective\/queryCourse\.do$/i.test(url.pathname);
  } catch (_) {
    return false;
  }
}

function responseSignals(payload, output = [], depth = 0) {
  if (!payload || depth > 4 || output.length >= 20) return output;
  if (Array.isArray(payload)) {
    for (const item of payload) responseSignals(item, output, depth + 1);
    return output;
  }
  if (typeof payload !== 'object') return output;
  if (Object.hasOwn(payload, 'code') || Object.hasOwn(payload, 'msg') || Object.hasOwn(payload, 'message')) {
    output.push({
      code: payload.code == null ? '' : String(payload.code),
      message: String(payload.msg ?? payload.message ?? '').replace(/\s+/g, ' ').trim().slice(0, 500),
    });
  }
  for (const value of Object.values(payload)) responseSignals(value, output, depth + 1);
  return output;
}

const DIAGNOSTIC_CATALOG = {
  term_credits: ['warn', '学分设置', '本学期抢课学分限制', '请核对任务学期、学分和设置中的已选学分。'],
  fallback_review: ['warn', '抢课备选', '备选排课信息需要核对', '请核对首选、备选与已选课程的时间及班号。'],
  browser_missing: ['error', '浏览器', '未找到可用浏览器', '请安装 Edge、Chrome 或 Playwright Chromium 后重试。'],
  clock_skew: ['warn', '预约时间', '本机与学校时间偏差较大', '请核对电脑时间并检查预约时间。'],
  batch_changed: ['warn', '选课批次', '批次信息需要确认', '请重新读取目录，核对批次、校区与选课时间后重新创建任务。'],
  idle: ['info', '本机程序', '等待登录', '点击顶栏“登录”，在浏览器中完成学校统一认证。'],
  starting: ['info', '本机程序', '正在启动', '正在打开可见的受控浏览器。'],
  ready: ['ok', '运行正常', '选课系统已就绪', '可读取课程目录，或在活动任务栏启动抢课、蹲课。'],
  grab_preheated: ['ok', '抢课预热', '教学班已预热', '到达设定时间后将跳过搜索，直接调用学校页面的选课逻辑。'],
  auth_recovering: ['warn', '登录状态', '正在恢复登录', '程序正在自动点击登录入口或“开始选课”。'],
  auth_manual: ['warn', '人工认证', '需要你完成认证', '请在受控浏览器中完成账号、验证码或短信验证，完成后程序自动继续。'],
  access_denied: ['error', '学校系统', '当前账号未获得选课系统访问授权', '请用同一账号手动打开暨大选课官网；若仍显示该提示，请确认选课批次或联系教务部门开通权限。'],
  site_network: ['error', '学校网站/网络', '学校网站暂时无法访问', '检查网络、VPN 和学校网站；程序会降低频率后重试。'],
  page_changed: ['error', '页面适配', '无法识别选课页面', '学校页面结构可能更新，请停止任务并提交脱敏诊断信息。'],
  course_not_found: ['warn', '课程数据', '没有找到匹配课程', '核对课程号和教学班号；也可能是本轮课程尚未开放。'],
  course_full: ['ok', '学校返回', '课程存在但当前不可选', '这是正常课程状态，程序会继续下一轮。'],
  course_blocked: ['warn', '学校返回', '课程存在但被限制选择', '查看教学班冲突、禁用状态或学校返回说明。'],
  response_unreliable: ['error', '页面数据', '返回结果无法可靠识别', '为避免误选，本轮不会点击；请查看原始容量和按钮状态。'],
  submitting: ['info', '学校页面', '发现余量，正在提交', '程序正在点击学校页面的选择与确认按钮。'],
  site_rejected: ['warn', '学校返回', '学校拒绝了选课', '查看学校弹窗原文，通常与冲突、限制、已满或选课规则有关。'],
  credit_limit_stopped: ['error', '学校返回', '已达到学分上限，任务已停止', '请查看受控浏览器中的学校原始提示；调整选课计划后再手动启动任务。'],
  result_unconfirmed: ['error', '结果确认', '点击后无法确认是否成功', '请立即查看受控浏览器当前页面，避免重复操作。'],
  already_selected: ['ok', '学校返回', '课程已经选上', '该课程已自动移出活动任务表。'],
  selected: ['ok', '学校返回', '选课成功', '该课程已移出活动任务表。'],
  stopped_by_browser: ['info', '本机程序', '任务已停止', '检测到你关闭了受控浏览器，程序不会自动重新打开。'],
  program_error: ['error', '本机程序', '程序执行异常', '程序会重试；若连续出现，请复制诊断信息反馈。'],
  dry_run_ok: ['ok', '演练模式', '演练预检通过（未提交选课）', '当前为默认演练模式，不会点击学校页面的选择/确认或调用直选提交；确认无误后可在本人确认下关闭演练。'],
  pending_verification: ['warn', '结果待核验', '提交结果尚未精确核验', '已受理或超时/断线的请求不会盲目重发；程序只定期查询学校选课结果，或请你到官网核对后再决定是否清除待核验。'],
  identity_mismatch: ['warn', '身份核对', '登录学号与档案学号不一致', '仅提示，不拦截；程序会继续按当前登录账号执行。'],
  permanent_rejected: ['warn', '学校拒绝', '选课被永久拒绝（停止自动重试）', '学校明确返回不可选/限制类原因，继续重试无效；请核对选课条件或在本地调整计划。'],
  max_attempts: ['warn', '尝试上限', '已达到设置的最大尝试次数', '达到尝试上限后自动停止该目标重试，请在任务表中核对最后未受理原因。'],
  deadline_reached: ['warn', '批次截止', '已超过批次截止时间', '批次窗口已结束，程序停止对该目标的提交。'],
  rate_limited: ['warn', '频率限制', '学校提示请求过于频繁，正在退避', '已按服务端等待时间与退避间隔延迟下次请求，并受尝试上限与批次截止约束。'],
  same_course_mutex: ['warn', '同课互斥', '同一课程存在多个目标班号，已互斥拦截', '请核对其他任务组的同课目标和待核验结果。'],
  same_course_selected_lock: ['warn', '同课已选', '同课已选不能同时持有，换班请先退原课', '已保留原课并停止轮询。'],
  secured_watch: ['info', '顺序任务组', '保留已选班，按顺位观察余量', '只读查询期间保留已选班。'],
  snip_credit_insufficient: ['warn', '蹲课学分', '学分不足，该门蹲课已暂停', '请核对剩余学分、在途预留和任务学期；其他蹲课仍会继续。'],
  snip_credit_unknown: ['warn', '蹲课学分', '学分信息未知，该门蹲课已暂停', '请先核对学期、学分上限、已选学分和本门学分，不能当作学分足够。'],
  snip_peer_conflict: ['warn', '蹲课冲突', '多个无替换蹲课目标互相冲突', '按任务顺序只保留先者；请调整顺序或改用替换型蹲课。'],
  snip_needs_replacement: ['warn', '蹲课冲突', '与已选课程冲突，建议改用替换型蹲课', '程序只暂停冲突课程，不会自动退选；请设置替换型蹲课的原课与候选。'],
  snip_replacement_other_conflict: ['warn', '替换型蹲课', '目标班与其它已选课程冲突，退原课也无法解决', '请核对已选课程和目标班；不要仅靠退原课处理此冲突。'],
  snip_original_withdrawn: ['warn', '替换型蹲课', '原课已退选，正在核对目标班', '若目标班未选上会转人工核对；不允许重复退选或回复原课。'],
  snip_preflight_blocked: ['warn', '蹲课预检', '执行前检查未通过，该门已暂停', '请查看冲突课程、上课时间和班号后调整任务。'],
  snip_replacement_scope: ['warn', '替换型蹲课', '替换范围或学期批次不一致', '请重新同步原课，按同一学期和批次重新设置替换关系。'],
  snip_replacement_ismajor: ['warn', '替换型蹲课', '目标班与原课主辅修标记不一致', '请核对批次和替换关系，勿自动退选。'],
  snip_replacement_time_unknown: ['warn', '替换型蹲课', '时间信息不完整，无法安全判断', '请核对目标班和原课的上课时间后再执行。'],
  snip_target_selected: ['warn', '替换型蹲课', '目标班已在已选结果中', '请核对后解除或调整替换关系，避免重复操作。'],
  snip_original_missing: ['warn', '替换型蹲课', '原课不在已选结果中', '请重新同步已选课程并核对原课，再设置替换关系。'],
  snip_replacement_no_credit: ['warn', '替换型蹲课', '退原课后学分仍不足', '请核对学分上限与已选学分，不能自动退原课。'],
};

function makeDiagnostic(code, detail = '', technical = '') {
  const [level, source, title, action] = DIAGNOSTIC_CATALOG[code] || DIAGNOSTIC_CATALOG.program_error;
  return { code, level, source, title, detail, action, technical, at: nowIso() };
}

function classifyError(error) {
  const message = String(error?.message || error || '未知错误');
  if (error?.code === 'browser_missing') return makeDiagnostic('browser_missing', message);
  if (isAccessDeniedMessage(message)) return makeDiagnostic('access_denied', message);
  if (/ERR_|net::|网络|超时|timeout|timed out|502|503|504|连接|socket/i.test(message)) {
    return makeDiagnostic('site_network', message);
  }
  if (/无法进入全校课程页面|locator|selector|找不到.*页面|页面结构/i.test(message)) {
    return makeDiagnostic('page_changed', message);
  }
  if (/验证码|短信|人工登录|账号|认证/i.test(message)) return makeDiagnostic('auth_manual', message);
  if (/冲突|不可选|已满|超过|失败|拒绝|学分|上限|重复|限制|不能|无法选择/i.test(message)) {
    return makeDiagnostic('site_rejected', message);
  }
  if (/未在.*确认成功|无法确认/i.test(message)) return makeDiagnostic('result_unconfirmed', message);
  return makeDiagnostic('program_error', message, error?.stack || '');
}

const SELECTION_CONTROLS = '#cvSplitSchoolCourse, #cvSchoolCourse, #cvRecommendCourse, #aSplitSchoolCourse';
const CATALOG_PATH = '/xsxkapp/sys/xsxkapp';

function timetableButtonInPage() {
  const visible = element => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden';
  const buttons = [...document.querySelectorAll(
    '[title*="课表"], [aria-label*="课表"], [data-original-title*="课表"], [alt*="课表"], ' +
    '[href*="curriculum.do"], [onclick*="curriculum.do"], [id="curriculum" i], [class~="curriculum" i]'
  )].filter(element => visible(element) && !element.matches('iframe,form') &&
    element.getBoundingClientRect().width < 200 && !/下载|打印|导出/.test([element.title, element.ariaLabel, element.innerText].join('')));
  const targets = new Set(buttons.map(element => element.closest('a,button,li,[role="button"]') || element));
  if (targets.size === 1) return [...targets][0];

  // 无文字的右栏以“已选课程”和连续四个等宽图标识别，悬停颜色随鼠标变化。
  const matches = new Set();
  for (const rail of document.querySelectorAll('aside,nav,div,ul')) {
    const rect = rail.getBoundingClientRect();
    if (!rect.width || rect.width > 100 || rect.right < innerWidth - 40 || !/已选\s*课程/.test(rail.innerText)) continue;
    for (const container of [rail, ...rail.querySelectorAll('div,ul,nav')]) {
      const group = [...container.children].filter(visible).slice(0, 4);
      if (group.length !== 4) continue;
      const boxes = group.map(item => item.getBoundingClientRect());
      const top = boxes[0];
      if (top.height < 18 || top.height > 80 || top.width < 18) continue;
      if (boxes.every((box, i) => Math.abs(box.left - top.left) < 3 && Math.abs(box.width - top.width) < 3 &&
          Math.abs(box.height - top.height) < 4 && Math.abs(box.top - top.top - i * top.height) < 10)) {
        matches.add(group[1]);
      }
    }
  }
  return matches.size === 1 ? [...matches][0] : null;
}

function isSelectionTimetable(target) {
  if (!URL.canParse(target.url())) return false;
  const url = new URL(target.url());
  return url.origin === 'https://jwxk.jnu.edu.cn' && url.pathname === CATALOG_PATH + '/*default/curriculum.do';
}

async function openSelectionTimetable(frame, view) {
  const page = frame.page();
  const button = await frame.waitForFunction(timetableButtonInPage, null, { timeout: 3000, polling: 200 }).catch(() => null);
  if (!button) return { error: '未找到选课页右侧的课表图标，请进入选课页面后重试' };
  // 学校可能复用同名窗口，只接受本次点击后的导航。
  const previous = page.context().pages().filter(item => item !== page && academicPages.has(item) && isSelectionTimetable(item));
  view.sourcePage = page;
  view.beforeFrames = new Set(page.frames());
  const context = page.context();
  const inFlightReqs = new Map();
  const doneReqs = new Map();
  const failedReqs = new Map();
  const httpStatusByReq = new Map();
  const onRequest = request => {
    if (!['xhr', 'fetch', 'document'].includes(request.resourceType())) return;
    inFlightReqs.set(request, Date.now());
    doneReqs.delete(request);
  };
  const onResponse = response => {
    try {
      const request = response.request();
      if (request) httpStatusByReq.set(request, response.status());
    } catch (_) {}
  };
  const onRequestFinished = request => {
    if (!inFlightReqs.has(request)) return;
    inFlightReqs.delete(request);
    const status = httpStatusByReq.get(request) ?? 200;
    httpStatusByReq.delete(request);
    doneReqs.set(request, Date.now());
    const url = request.url();
    if (status >= 400) { failedReqs.set(request, url); return; }
    for (const [failedRequest, failedUrl] of failedReqs) if (failedUrl === url) failedReqs.delete(failedRequest);
  };
  const onRequestFailed = request => {
    if (!inFlightReqs.has(request)) return;
    inFlightReqs.delete(request);
    httpStatusByReq.delete(request);
    failedReqs.set(request, request.url());
  };
  let target;
  const onPopup = child => {
    if (target || view.popup) return;
    if (child.url() !== 'about:blank' && !isSelectionTimetable(child)) return;
    view.popup = child;
    academicPages.add(child);
  };
  const onNavigation = child => { if (!target && !view.popup && isSelectionTimetable(child)) target = child; };
  page.on('popup', onPopup);
  for (const item of [page, ...previous]) item.on('framenavigated', onNavigation);
  context.on('request', onRequest);
  context.on('requestfinished', onRequestFinished);
  context.on('requestfailed', onRequestFailed);
  context.on('response', onResponse);
  try {
    await button.asElement().click({ timeout: 5000 });
    const deadline = Date.now() + 10000;
    while (!target && !page.isClosed() && Date.now() < deadline) {
      if (view.popup && !view.popup.isClosed()) target = view.popup.frames().find(isSelectionTimetable);
      if (!target) await sleep(100);
    }
    if (!target) return { error: '点击课表图标后未打开本期课表，请检查选课页面' };
    view.page = target.page();
    view.targetFrame = target;
    view.previous = previous;
    await view.page.bringToFront();
    await target.waitForLoadState('domcontentloaded', { timeout: 10000 });
    if (await target.evaluate(() => performance.getEntriesByType('navigation')[0]?.responseStatus >= 400)) {
      return { error: '学校课表页面加载失败，请确认选课系统登录状态后重试' };
    }
    const isTargetRequest = request => {
      try {
        const f = request.frame();
        if (f) return f === target;
        return Boolean(request.isNavigationRequest() && request.url().split('?')[0] === target.url().split('?')[0]);
      } catch (_) { return false; }
    };
    // 空表也带“未安排时间课程”标题；学校可能分批填表，请求结束且连续解析一致稳定后才采信。
    const deadlineForRows = Date.now() + 5000;
    let last = null;
    let lastKey = '';
    let stableSince = 0;
    while (isSelectionTimetable(target)) {
      const data = await target.evaluate(CatalogReader.readSelectionTimetableInPage);
      const readyState = await target.evaluate(() => document.readyState).catch(() => '');
      if (data?.json) return data;
      const now = Date.now();
      let inFlight = 0;
      let failedCount = 0;
      let lastNetAt = 0;
      for (const [request, startedAt] of inFlightReqs) {
        if (!isTargetRequest(request)) continue;
        if (startedAt > lastNetAt) lastNetAt = startedAt;
        inFlight += 1;
      }
      for (const request of failedReqs.keys()) if (isTargetRequest(request)) failedCount += 1;
      for (const [request, doneAt] of doneReqs) {
        if (now - doneAt > 15000) { doneReqs.delete(request); continue; }
        if (isTargetRequest(request) && doneAt > lastNetAt) lastNetAt = doneAt;
      }
      const netReady = inFlight === 0 && failedCount === 0 && (lastNetAt === 0 || now - lastNetAt >= 600);
      if (data?.rows?.length) {
        const key = JSON.stringify(data.rows);
        if (key !== lastKey) { lastKey = key; stableSince = Date.now(); }
        else if (readyState === 'complete' && netReady && Date.now() - stableSince >= 1200) return data;
      } else { lastKey = ''; stableSince = 0; }
      last = data;
      if (Date.now() >= deadlineForRows) {
        if (failedCount > 0) return { error: '课表数据请求失败，未能确认完整，已保留本地课表' };
        if (lastKey) return { error: '学校课表内容仍在变化或数据请求未完成，未能确认完整，已保留本地课表' };
        return last?.error ? last : { error: '课表为空或页面字段未识别，已保留本地课表' };
      }
      await sleep(200);
    }
    return { error: '课表页面已跳转，请重新登录' };
  } finally {
    context.off('request', onRequest);
    context.off('requestfinished', onRequestFinished);
    context.off('requestfailed', onRequestFailed);
    context.off('response', onResponse);
    inFlightReqs.clear();
    doneReqs.clear();
    failedReqs.clear();
    httpStatusByReq.clear();
    page.off('popup', onPopup);
    for (const item of [page, ...previous]) item.off('framenavigated', onNavigation);
    await button.dispose().catch(() => {});
  }
}

async function removeTimetableIframe(targetFrame, allowRedirected = false) {
  if (!targetFrame || targetFrame.isDetached() || (!allowRedirected && !isSelectionTimetable(targetFrame))) return;
  try {
    const owner = targetFrame.page();
    if (!owner || targetFrame === owner.mainFrame()) return;
    const element = await targetFrame.frameElement();
    if (!element) return;
    try { await element.evaluate(node => node.remove()); } finally { await element.dispose().catch(() => {}); }
  } catch (_) {}
}

// 仅在用户读取目录时操作轮次弹窗。登录检查、对时和后台刷新均只读。
async function selectCatalogRound({ batchCode, batchName }) {
  const visible = node => node.isConnected && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
  const label = node => (node.innerText || node.value || '').trim();
  const dialogs = [...document.querySelectorAll('#cvDialog, dialog, [role="dialog"], .bh-dialog, .modal, .layui-layer, .ui-dialog, .window, .dialog')]
    .filter(node => visible(node) && node.innerText.includes('理论课选课轮次'));
  if (!dialogs.length && !document.body.innerText.includes('理论课选课轮次')) return { ok: true };
  const manual = { ok: false, error: '请在选课页手动选择并确认理论课选课轮次，再刷新批次' };
  const inner = dialogs.filter(node => !dialogs.some(other => other !== node && node.contains(other)));
  if (inner.length !== 1) return manual;
  const dialog = inner[0];
  const buttons = [...dialog.querySelectorAll('button, a, [role="button"], input[type="button"], .cv-sure, [type="sure"]')]
    .filter(node => visible(node) && /^(确认|确定)$/.test(label(node)));
  if (buttons.length !== 1) return manual;
  const disabled = node => node.closest(':disabled, [aria-disabled="true"], .disabled');
  const checked = input => input.matches(':checked, [aria-checked="true"]');
  const choices = [...dialog.querySelectorAll('input[type="radio"], [role="radio"]')]
    .filter(input => visible(input.closest('tr, [role="row"], label') || input));
  const rows = choices.map(input => {
    const row = input.closest('tr, [role="row"], label') || input;
    const code = input.dataset.batchCode || row.dataset.batchCode || input.getAttribute('value');
    const cells = [...row.querySelectorAll('td, [role="cell"]')].filter(visible).map(label);
    return { input, row, code, cells };
  });
  let matches = rows.filter(({ code, cells }) => batchCode && (code === batchCode || cells.includes(batchCode)));
  if (!matches.length && batchName) {
    matches = rows.filter(({ row, code, cells }) => !code && (cells.includes(batchName) || label(row) === batchName));
  }
  if (!batchCode && !batchName) matches = rows.filter(({ input }) => checked(input));
  if (matches.length !== 1) return manual;
  const { input, row } = matches[0];
  if (disabled(input) || row.innerText.includes('不在选课轮次范围内')) return manual;
  if (!checked(input)) input.click();
  const confirm = buttons[0];
  if (!input.isConnected || !checked(input) || choices.filter(checked).length !== 1 || !visible(confirm) || disabled(confirm)) return manual;
  confirm.click();
  for (let i = 0; i < 20 && visible(dialog); i++) await new Promise(resolve => setTimeout(resolve, 50));
  return visible(dialog) ? manual : { ok: true };
}

class CourseAgent {
  constructor({ store, profileDir, emit, sleepFn, nowFn }) {
    this.store = store;
    this.profileDir = profileDir;
    this.emit = emit || (() => {});
    this.sleep = sleepFn || sleep;
    this.now = nowFn || (() => Date.now());
    this.runSeq = 0;
    this.replacementConfirms = new Map();
    this.lateResults = [];
    this.identityWarning = null;
    // 学号不符的结构化记录：前端据此弹「取消并返回 / 关闭学号核验后继续」。一致或开关开启时清空。
    this.identityMismatch = null;
    // 仅供「是否允许把结果写成本档案课表」使用；与弹窗状态分开，运行中的检查也会更新它。
    this.selectionIdentityConflict = false;
    this.awaitingFirstIdentity = false;
    this.knownSelectedRows = [];
    this.selectionSessions = new WeakMap();
    this.selectionReadSeq = 0;
    this.nextSessionCheckAt = 0;
    this.verifyTimeoutMs = 8_000;
    this.verifyPollMs = 300;
    this.noResponseGraceMs = 8_000;
    this.noResponseGracePollMs = 1_000;
    this.noResponseRetryIntervalMs = 2_000;
    this.grabPausedUntil = 0;
    this.pendingRecheckMs = 30_000;
    this.context = null;
    this.page = null;
    this.running = false;
    this.keepBrowserOpen = false;
    this.resumeLoop = null;
    this.loopPromise = null;
    this.lastActionAt = 0;
    this.lastGrabReadinessRefreshAt = 0;
    this.grabWarmups = new Map();
    this.fallbackQueue = new Set();
    this.runTaskIds = null;
    this.autoSnipIds = null;
    this.runningModes = new Set();
    this.modeGenerations = new Map([['snip', 0], ['grab', 0]]);
    this.entryWarmupAttempts = new Map();
    this.selectionGeneration = 0;
    this.selectionReady = false;
    this.runtime = {
      running: false,
      ...this.runningModesPatch([]),
      browser: 'closed',
      browserName: '',
      browserTabs: 0,
      login: 'unknown',
      page: 'unknown',
      currentCourseId: null,
      lastCheckAt: null,
      message: '尚未启动',
      diagnostic: makeDiagnostic('idle'),
    };
  }

  // 单班核验补充课表，不能让执行前检查把它当成已完整同步的批次。
  selectionSession() {
    const state = this.store.state;
    if (!this.selectionSessions.has(state)) {
      this.selectionSessions.set(state, { synced: new Set(), sourceOrders: new Map(), verified: new Map() });
    }
    return this.selectionSessions.get(state);
  }

  publicState() {
    const snapshot = this.store.snapshot();
    const courses = Array.isArray(snapshot.courses) ? snapshot.courses : [];
    const pendingVerifications = courses
      .filter(course => course.pendingVerification || course.status === 'pending-verification')
      .map(course => ({
        taskId: course.id,
        profileId: this.store.state.profile?.profileId || this.store.activeProfileId || null,
        courseNumber: course.courseNumber || '',
        courseName: course.courseName || '',
        teachingClassId: course.teachingClassId || '',
        testTeachingClassId: course.testTeachingClassId || '',
        term: course.term || '',
        batchCode: course.batchCode || '',
        attempts: Number(course.attempts) || 0,
        reason: course.pendingVerification?.reason || course.lastResult?.message || '结果待核验',
        message: course.pendingVerification?.message || course.lastResult?.message || '',
        updatedAt: course.pendingVerification?.updatedAt || course.lastResult?.checkedAt || '',
      }));
    const lateResults = this.lateResults.filter(item => item.profileId === (this.store.activeProfileId || null));
    const knownSelectedRows = Array.isArray(this.knownSelectedRows) ? [...this.knownSelectedRows] : [];
    const { synced, verified } = this.selectionSession();
    // 已选只用当前会话结果：重启后的课表快照仅用于课表显示，不参与实时核验/预检。
    const selectedCourses = knownSelectedRows.filter(row => !verified.has(selectionKey(row)));
    for (const { row } of verified.values()) selectedCourses.push({ ...row });
    const timetable = new Map(this.timetableRows(snapshot).map(row => [selectionKey(row), row]));
    // timetableAccountId 下面会被删掉（不发给前端），课表批次要在这之前判定是否属于当前学号。
    const timetableBatches = this.timetableSyncedBatches(snapshot);
    if (snapshot.timetableAccountId !== this.activeProfileInfo()?.accountId) delete snapshot.timetableCompleteTerm;
    delete snapshot.timetableAccountId;
    if (!snapshot.timetableCompleteTerm) {
      for (const row of selectedCourses) timetable.set(selectionKey(row), row);
    }
    const activeModes = this.runningModesList();
    const running = activeModes.length > 0 || this.running || this.runtime.running;
    const runningState = this.runningModesPatch(activeModes.length || !running ? activeModes : ['snip', 'grab']);
    const pending = [...this.replacementConfirms.values()].find(entry => !entry.accepted && this.currentReplacement(entry));
    return {
      ...snapshot,
      // 学号不符时给前端弹窗用；一致或开关开启时为 null。
      identityMismatch: this.identityMismatch,
      pendingReplacementConfirm: pending?.prompt || null,
      timetableSelectedCourses: [...timetable.values()],
      timetableSyncedBatches: timetableBatches,
      runtime: { ...this.runtime, running, loginOnly: this.keepBrowserOpen && !running, ...runningState },
      runningModes: runningState.runningModes,
      snipRunning: runningState.snipRunning,
      grabRunning: runningState.grabRunning,
      selectedCourses, knownSelectedRows, syncedSelectionBatches: [...synced], pendingVerifications, lateResults: lateResults.slice(-20),
    };
  }

  portalConfig() {
    return PORTALS.standard;
  }

  portalAdapter() {
    return {
      id: 'standard',
      verified: true,
      capabilities: { detectSelectionPage: true, enterSelection: true, searchCourse: true, snip: true, grab: true, fastEnrollment: true },
      detectSelectionPage: page => this.adoptStandardSelectionPage(page),
      enterSelectionIfNeeded: () => this.enterStandardSelectionIfNeeded(),
      searchCourse: course => this.searchStandardCourse(course),
      attemptEnrollment: (course, result) => this.attemptStandardEnrollment(course, result),
      preheatGrab: (course, phase) => this.preheatStandardGrabCourse(course, phase),
      attemptFastEnrollment: (course, warmup) => this.attemptStandardFastEnrollment(course, warmup),
    };
  }

  activeProfileDir() {
    return this.store.activeProfileId
      ? path.join(this.store.profilesDir, this.store.activeProfileId, 'browser-profile')
      : this.profileDir;
  }

  updateRuntime(patch) {
    if (patch.login === 'ok' || patch.browser === 'closed') this.loginTarget = null;
    Object.assign(this.runtime, patch);
    this.emit('state', this.publicState());
  }

  setDiagnostic(code, detail = '', technical = '') {
    this.updateRuntime({ diagnostic: makeDiagnostic(code, detail, technical) });
  }

  log(level, message, data = {}) {
    this.emit('log', {
      at: nowIso(), level,
      message: scrubDiagnosticText(message, 800),
      data: scrubLogData(data),
    });
  }

  recoverInterruptedChecks(taskIds = null, modes = null) {
    const courses = Array.isArray(this.store.state.courses) ? this.store.state.courses : [];
    const modeSet = modes instanceof Set || Array.isArray(modes)
      ? new Set([...modes].map(mode => CourseRules.storedTaskMode(mode)).filter(Boolean))
      : null;
    if (!modeSet || modeSet.has('grab')) this.fallbackQueue.clear();
    let changed = false;
    for (const course of courses) {
      if (taskIds && !taskIds.has(course.id)) continue;
      if (modeSet && !modeSet.has(this.modeOf(course))) continue;
      if (course.status === 'paused') continue; // 尊重用户显式暂停；其 pendingVerification 在恢复或手动核验时处理
      const ambiguousInFlight = course.submissionInFlight === true || course.pendingVerification || course.status === 'pending-verification';
      const unknownCheckState = course.status === 'checking' || course.status === 'verifying';
      if (!ambiguousInFlight && !unknownCheckState) continue;
      if (unknownCheckState && !course.submissionInFlight) {
        // 纯只读搜索阶段的 checking 可直接安全恢复为 queued，不虚构选课提交记录。
        course.status = 'queued';
        course.nextCheckAt = 0;
        changed = true;
        continue;
      }
      if (!course.pendingVerification) {
        course.pendingVerification = {
          reason: '上次停止或重启时存在未确认提交',
          message: '重启恢复待核验：先查询学校选课结果，未确认前禁止重发',
          updatedAt: nowIso(),
          teachingClassId: course.teachingClassId || '',
          testTeachingClassId: course.testTeachingClassId || '',
        };
      }
      course.submissionInFlight = false;
      course.status = 'pending-verification';
      course.nextCheckAt = this.now();
      changed = true;
    }
    if (changed && this.store.state.courses?.length) {
      try { this.store.save(); } catch (error) { this.log('warn', `保存重启恢复状态失败：${error.message}`); }
    }
  }

  _normalizeRunMode(mode) {
    if (mode === undefined || mode === null || mode === '') return null;
    const canonical = CourseRules.storedTaskMode(mode);
    if (!canonical) {
      throw Object.assign(new Error('mode 必须是 snip 或 grab'), { statusCode: 400 });
    }
    return canonical;
  }

  modeOf(course) {
    return taskModeOf(course);
  }

  modeRunning(mode) {
    const canonical = CourseRules.storedTaskMode(mode) || mode;
    return this.runningModes instanceof Set && this.runningModes.has(canonical);
  }

  modeGeneration(mode) {
    return this.modeGenerations.get(mode) || 0;
  }

  modeToken(mode) {
    const canonical = this._normalizeRunMode(mode);
    return {
      mode: canonical,
      generation: this.modeGeneration(canonical),
      runSeq: this.runSeq,
      scheduled: this.runningModes.size > 0,
    };
  }

  modeTokenValid(token) {
    if (!token || token.runSeq !== this.runSeq || this.modeGeneration(token.mode) !== token.generation) return false;
    return !token.scheduled || this.modeRunning(token.mode);
  }

  abortStoppedModeCheck(course, modeToken) {
    if (this.modeTokenValid(modeToken)) return false;
    const stored = this.findStoredTask(course);
    if (stored && !stored.pendingVerification && stored.status === 'checking' && stored.submissionInFlight !== true) {
      stored.status = 'queued';
      stored.nextCheckAt = 0;
      this.persistAndEmit();
    }
    return true;
  }

  runningModesList() {
    return ['snip', 'grab'].filter(mode => this.modeRunning(mode));
  }

  runningModesPatch(active = this.runningModesList()) {
    const snipRunning = active.includes('snip');
    const grabRunning = active.includes('grab');
    return {
      runningModes: active,
      snipRunning,
      grabRunning,
      modes: {
        snip: { running: snipRunning },
        grab: { running: grabRunning },
      },
    };
  }

  inRunScope(course) {
    if (this.runTaskIds && !this.runTaskIds.has(course.id)) return false;
    const mode = this.modeOf(course);
    return this.modeRunning(mode) && (mode !== 'snip' || !this.autoSnipIds || this.autoSnipIds.has(course.id));
  }

  runCourses() {
    return (this.store.state.courses || []).filter(course => this.inRunScope(course));
  }

  fallbackReady(course) {
    // 只读观察的任务永远不进发包准备，即便它在 activeCourses() 里参与余量轮询。
    if (course.securedWatch) return false;
    if (!course.fallbackFor || course.pendingVerification) return this.fallbackEligible(course);
    return this.activeCourses().includes(course);
  }

  activeCourses() {
    return this.withGroupPass(() => this.activeCoursesPass());
  }

  activeCoursesPass() {
    const active = this.runCourses().filter(item => !TERMINAL_TASK_STATUSES.has(item.status) &&
      (item.securedWatch || this.fallbackEligible(item)) && !this.replacementBlocked(item));
    const candidates = active.filter(item => item.fallbackFor && !item.securedWatch && !item.pendingVerification && !this.isDryRun(item));
    // 恢复运行时保留退避中的备选，只有实际入队的任务才占用时段。
    const current = candidates.filter(item => this.fallbackQueue.has(item));
    const retries = candidates.filter(item => item.status === 'retry-wait' || item.status === 'full');
    const due = sortDueCourses(candidates, this.now(), this.store.state.settings.ignoreBatchOpenTime,
      { groupIndex: this.groupIndexOf() });
    const queue = [];
    const waiting = new Set();
    for (const item of new Set([...current, ...retries, ...due])) {
      const blocked = queue.some(other => termMatches(item.term, other.term) &&
        (item.courseNumber === other.courseNumber || CourseRules.scheduleRelation(item, other) === 'conflict'));
      if (blocked) waiting.add(item);
      else queue.push(item);
    }
    this.fallbackQueue = new Set(queue);
    return active.filter(item => !waiting.has(item));
  }

  // 组内顺位：替换型蹲课用 replacement.rank（1..n），抢课组用首选 0、备选 fallbackRank 1..n。
  orderedGroupOf(course) {
    // 抢课与蹲课共用统一组模型：组长取 groupIdOf，顺位统一 0 起（蹲课旧 1 起自动换算）。
    const group = TaskGroups.groupIdOf(course);
    let rank = TaskGroups.rankOf(course);
    if (rank == null && course.fallbackFor) rank = TaskGroups.rankOf(course, this.groupIndexOf().byId.get(group));
    if (!group || rank === null) return null;
    return { group: String(group), rank, kind: TaskGroups.modeOf(course) === 'grab' ? 'fallback' : 'replacement' };
  }

  // 组索引按「一次调度轮」构建：activeCourses 期间只建一次，避免每个成员各建一遍。
  groupIndexOf() {
    if (this._groupPass) return this._groupPass;
    const index = TaskGroups.buildGroups(this.store.state.courses);
    // 只有调度轮内才缓存：轮外重建，避免切档/删任务后仍持有旧对象。
    if (this._passActive) this._groupPass = index;
    return index;
  }

  // 一轮调度只建一次组索引；轮内所有资格/顺位判定共用同一份。
  withGroupPass(run) {
    if (this._passActive) return run();
    const previousPass = this._groupPass;
    this._passActive = true;
    this._groupPass = null;
    try {
      return run();
    } finally {
      this._passActive = false;
      this._groupPass = previousPass;
    }
  }

  // 组内队首：跳过明确满员/确认冲突/锁定/退役，保留在途与待核验成员作为队首等待。
  groupHead(groupId) {
    const index = this.groupIndexOf();
    const group = index.groups.get(String(groupId));
    if (!group) return null;
    return TaskGroups.headOf(group, index.byId, {
      // 只有明确容量拒绝才算满员；status=full 单独不足以放行下一顺位。
      isFull: course => Boolean(course.capacityRejected),
      isConflict: course => Boolean(course.fallbackConflict),
      // 锁定（同课已选）不跳过：它要挡住本组后续顺位，不能顺手放行备选。
      isLocked: () => false,
      // 只有整组已收束的成员算出局；普通 manual/paused 成员要挡住组内后续顺位，而不是被跳过。
      isRetired: course => Boolean(course.groupCompleted),
    });
  }

  holdSecuredWatch(course, selectedRank, courseNumber = '') {
    course.securedWatch = true;
    course.securedRank = Number(selectedRank) || 0;
    course.status = 'queued';
    course.nextCheckAt = 0;
    const target = courseNumber ? ' ' + courseNumber : '';
    const message = '组内已选中第 ' + (Number(selectedRank) || 0) + ' 顺位' + target + '，本目标顺位更高，仅只读观察，不自动提交';
    course.lastResult = {
      checkedAt: nowIso(),
      message,
      diagnostic: makeDiagnostic('secured_watch', '组内高顺位保留只读观察', courseNumber),
    };
    return course;
  }

  // 同一组只放行第一个未满员且未与已选课冲突的目标。
  fallbackEligible(course) {
    if (course.pendingVerification) return true;
    if (course.locked) return false;
    if (course.securedWatch) return false;
    if (course.capacityRejected || course.fallbackConflict || course.groupCompleted) return false;
    const tasks = this.store.state.courses;
    if (course.fallbackIds?.length) {
      return !tasks.some(item => item.fallbackFor === course.id &&
        (item.pendingVerification || item.submissionInFlight || item.verifyBeforeRetry));
    }
    if (!course.fallbackFor) return true;
    const primary = tasks.find(item => item.id === course.fallbackFor);
    if (!primary?.capacityRejected || primary.status === 'paused' || primary.pendingVerification || !termMatches(primary.term, course.term) ||
        !primary.fallbackIds?.includes(course.id) || (this.runTaskIds && !this.runTaskIds.has(primary.id))) return false;
    // 组内严格有序由统一组模型判定：只有队首可放行，前序未满员/未冲突的成员会自然抢占队首。
    const head = this.groupHead(primary.id);
    if (!head || head !== course) return false;
    return !tasks.some(other => {
      if (this.modeOf(other) !== 'grab' || other.capacityRejected || other.groupCompleted || !termMatches(other.term, course.term)) return false;
      if (other === course) return false;
      const pending = other.pendingVerification || other.verifyBeforeRetry || other.submissionInFlight;
      if (pending && other.fallbackFor === primary.id) return true;
      if (!pending && (other.fallbackFor || (this.runTaskIds && !this.runTaskIds.has(other.id)))) return false;
      return other.courseNumber === course.courseNumber || CourseRules.scheduleRelation(course, other) === 'conflict';
    });
  }

  checkFallbackSchedule(course) {
    if (!course.fallbackFor || course.verifyBeforeRetry || this.isDryRun(course)) return true;
    const selected = this.knownSelectedRows.filter(row => row.term ? termMatches(row.term, course.term) : row.batchCode === course.batchCode);
    if (this.findExactResultRow(course, selected.filter(row => row.batchCode === course.batchCode))) return true;
    const completed = this.store.state.completed.filter(row => termMatches(row.term, course.term));
    const others = [...selected, ...completed];
    const conflict = others.find(row => row.courseNumber === course.courseNumber || CourseRules.scheduleRelation(course, row) === 'conflict');
    if (conflict) {
      course.fallbackConflict = true;
      this.traceGrab(course, 'skip', { kind: 'fallback_conflict' });
      this.requireTaskReview(course, 'fallback_review', '与已选 ' + conflict.courseNumber + ' 冲突，跳过此备选');
      return false;
    }
    const primaries = this.runCourses().filter(item => this.modeOf(item) === 'grab' && !item.fallbackFor && !item.capacityRejected &&
      !item.groupCompleted && termMatches(item.term, course.term));
    const schedule = CourseRules.meetingsOfTarget(course);
    if (!schedule.ok || schedule.partial ||
        [...others, ...primaries].some(item => CourseRules.scheduleRelation(course, item) === 'unknown')) {
      this.requireTaskReview(course, 'fallback_review', '备选、首选或已选时间不完整，请核对后恢复');
      return false;
    }
    return true;
  }

  resolveFallbacks(selected) {
    const group = selected.fallbackFor || selected.id;
    const primary = selected.fallbackFor ? this.store.state.courses.find(item => item.id === group) : selected;
    const selectedRank = TaskGroups.rankOf(selected, primary) ?? 0;
    const retained = new Set();
    this.fallbackQueue.delete(selected);
    for (const item of this.store.state.courses) {
      if (item.id === group || item.fallbackFor === group) {
        // 组内高顺位候选是用户更想上的目标：保留只读观察顺序，不静默退、不自动提交。
        const rank = TaskGroups.rankOf(item, primary);
        if (item.pendingVerification || item.submissionInFlight || item.verifyBeforeRetry) {
          retained.add(item.id);
          continue;
        }
        this.fallbackQueue.delete(item);
        this.grabWarmups.delete(item.id);
        this.entryWarmupAttempts.delete(item.id);
        if (rank != null && rank < selectedRank && item.capacityRejected && item.status !== 'paused' && !item.fallbackConflict) {
          retained.add(item.id);
          this.holdSecuredWatch(item, selectedRank, selected.courseNumber);
          continue;
        }
        item.status = 'paused';
        item.groupCompleted = true;
        item.lastResult = { checkedAt: nowIso(), message: '组内已选中 ' + selected.courseNumber + '，其余目标暂停' };
        delete item.fallbackIds;
        delete item.fallbackFor;
        delete item.fallbackRank;
        delete item.capacityRejected;
        delete item.fallbackConflict;
        delete item.securedWatch;
        delete item.securedRank;
        delete item.securedPlan;
      } else if (item.fallbackFor && termMatches(item.term, selected.term) && !item.pendingVerification && !item.verifyBeforeRetry && !item.submissionInFlight &&
                 (!this.runTaskIds || this.runTaskIds.has(item.id))) {
        const relation = CourseRules.scheduleRelation(item, selected);
        if (item.courseNumber === selected.courseNumber || relation === 'conflict') {
          if (!item.fallbackConflict) this.traceGrab(item, 'skip', { kind: 'fallback_conflict' });
          item.fallbackConflict = true;
          item.status = 'manual';
          item.lastResult = { checkedAt: nowIso(), message: '与已选 ' + selected.courseNumber + ' 冲突，跳过此备选' };
        }
      }
    }
    if (primary && retained.has(group)) {
      primary.fallbackIds = (primary.fallbackIds || []).filter(id => retained.has(id));
      const row = this.selectionSession().verified.get(selectionKey(selected))?.row;
      if (primary.securedWatch && row && !this.isDryRun(selected)) {
        primary.securedPlan = {
          group, accountId: this.activeProfileInfo()?.accountId,
          original: { ...row, credit: Number(row.credit), isMajor: selected.isMajor },
          securedRank: selectedRank,
        };
      }
    }
  }

  stopGrabAtLimit() {
    const { creditTerm, termCredits, termCreditLimit } = this.store.state.settings;
    if (!creditTerm || termCredits < termCreditLimit || !this.modeRunning('grab') || this.isDryRun()) return;
    // 达限后保留已选组的观察机会，其他抢课照常停止。
    const active = this.runCourses();
    for (const primary of active.filter(item => item.securedWatch && item.securedPlan)) {
      const chain = [primary, ...active.filter(item => item.fallbackFor === primary.id)];
      if (this.moveSecuredGroup(chain)) this.store.save();
    }
    this.modeGenerations.set('grab', this.modeGeneration('grab') + 1);
    this.runningModes.delete('grab');
    this.grabWarmups.clear();
    this.entryWarmupAttempts.clear();
    if (!this.runningModes.size) this.finishTasks();
    const message = creditTerm + ' 已选 ' + termCredits + ' 学分，已达到上限，抢课停止';
    this.log('info', message);
    this.updateRuntime({ ...this.runningModesPatch(), currentCourseId: null, message, diagnostic: makeDiagnostic('term_credits', message) });
  }

  checkCreditBudget(course) {
    const { settings, courses } = this.store.state;
    if (!settings.creditTerm || this.isDryRun(course)) return true;
    if (!CourseRules.sameTerm(course.term, settings.creditTerm) || !validCredits(course.credit) || !course.credit) {
      this.requireTaskReview(course, 'term_credits', '任务学期不符或学分缺失，请核对后再抢课');
      return false;
    }
    const remaining = Math.round(settings.termCreditLimit * 100) - Math.round(settings.termCredits * 100);
    const needed = Math.round(course.credit * 100);
    if (remaining <= 0) {
      this.stopGrabAtLimit();
      return false;
    }
    if (needed > remaining) {
      this.requireTaskReview(course, 'term_credits', '此课程超过剩余学分，请核对后再抢课');
      return false;
    }
    let available = remaining;
    for (const other of courses) {
      if (other === course || (other.term && !CourseRules.sameTerm(other.term, settings.creditTerm))) continue;
      if (!other.pendingVerification && !other.verifyBeforeRetry && !other.submissionInFlight) continue;
      available -= validCredits(other.credit) && other.credit ? Math.round(other.credit * 100) : remaining;
    }
    if (needed <= available) return true;
    course.nextCheckAt = this.now() + 1000;
    course.lastResult = { checkedAt: nowIso(), message: '已为待核验课程预留学分，等待核验结果' };
    return false;
  }

  // 蹲课专用学分检查：只暂停当前这一门，绝不调用 stopGrabAtLimit 影响抢课/其他蹲课。
  snipCreditState(course) {
    const { settings, courses } = this.store.state;
    if (!settings.creditTerm) return { ok: true, unrestricted: true };
    if (!CourseRules.sameTerm(course.term, settings.creditTerm) ||
        !validCredits(settings.termCreditLimit) || !validCredits(settings.termCredits) ||
        !validCredits(course.credit) || !(Number(course.credit) > 0)) {
      return { ok: false, code: 'snip_credit_unknown', message: '学期、学分上限、已选学分或本门学分未知，不能当作学分足够，请先核对学分' };
    }
    const remaining = Math.round(settings.termCreditLimit * 100) - Math.round(settings.termCredits * 100);
    const needed = Math.round(course.credit * 100);
    let reserved = 0;
    for (const other of courses) {
      if (other === course || other.id === course.id) continue;
      if (other.term && !CourseRules.sameTerm(other.term, settings.creditTerm)) continue;
      if (!(other.creditPending || other.pendingVerification || other.verifyBeforeRetry || other.submissionInFlight)) continue;
      reserved += validCredits(other.credit) && other.credit ? Math.round(other.credit * 100) : remaining;
    }
    const available = remaining - reserved;
    if (needed > available) {
      return { ok: false, code: 'snip_credit_insufficient', needed, available,
        message: '学分不足：本门需 ' + (needed / 100) + '，当前剩余可用 ' + (available / 100) + '（已扣除在途/待核验预留）' };
    }
    return { ok: true, remaining, available, needed };
  }

  applySnipCreditGate(course) {
    const check = this.snipCreditState(course);
    if (check.ok) return true;
    const diagnostic = makeDiagnostic(check.code, check.message);
    course.status = 'paused';
    course.nextCheckAt = this.now() + 5 * 60_000;
    course.lastError = check.message;
    course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message: check.message, diagnostic };
    this.persistAndEmit();
    this.updateRuntime({ diagnostic });
    this.log('warn', course.courseNumber + '：' + check.message + '；该门已暂停，其他蹲课继续');
    return false;
  }

  snipPeerConflict(course) {
    const peers = this.runCourses().filter(other => other !== course && this.modeOf(other) === 'snip' && !other.replacement &&
      !TERMINAL_TASK_STATUSES.has(other.status) && termMatches(other.term, course.term) &&
      (other.courseNumber === course.courseNumber || CourseRules.scheduleRelation(course, other) === 'conflict'));
    if (!peers.length) return null;
    // 冲突对象取顺位最靠前的一门，而不是数组里第一个命中的。
    const rank = item => (Number.isFinite(Number(item.order)) ? Number(item.order) : Number.MAX_SAFE_INTEGER);
    return peers.reduce((best, item) => (rank(item) < rank(best) ? item : best), peers[0]);
  }

  // 有替换时分别计算“保留原课再选目标”和“先退原课再选目标”的学分空间。
  replacementCreditRoom(course, dropOriginal) {
    const { settings, courses } = this.store.state;
    const original = course.replacement?.original;
    if (!settings.creditTerm) return { ok: true, unrestricted: true };
    if (!CourseRules.sameTerm(course.term, settings.creditTerm) ||
        !validCredits(settings.termCreditLimit) || !validCredits(settings.termCredits) ||
        !validCredits(course.credit) || !(Number(course.credit) > 0)) {
      return { ok: false, code: 'snip_credit_unknown', message: '学期、学分上限、已选学分或目标班学分未知，不能自动退原课' };
    }
    let base = Math.round(settings.termCredits * 100);
    if (dropOriginal) {
      if (!original || !validCredits(original.credit) || !(Number(original.credit) > 0)) {
        return { ok: false, code: 'snip_original_credit_unknown', message: '原课学分未知，无法重算退原课后的学分' };
      }
      base -= Math.round(original.credit * 100);
    }
    const remaining = Math.round(settings.termCreditLimit * 100) - base;
    const needed = Math.round(course.credit * 100);
    let reserved = 0;
    for (const other of courses) {
      if (other === course || other.id === course.id || other === original) continue;
      if (other.term && !CourseRules.sameTerm(other.term, settings.creditTerm)) continue;
      if (!(other.creditPending || other.pendingVerification || other.verifyBeforeRetry || other.submissionInFlight)) continue;
      reserved += validCredits(other.credit) && other.credit ? Math.round(other.credit * 100) : remaining;
    }
    const available = remaining - reserved;
    return needed <= available
      ? { ok: true, needed, available }
      : { ok: false, code: 'snip_credit_insufficient', needed, available,
          message: '学分不足：本门需 ' + (needed / 100) + '，' + (dropOriginal ? '退原课后' : '保留原课时') + '剩余可用 ' + (available / 100) };
  }

  otherSelectedConflicts(course, exclude = []) {
    const skip = exclude.filter(Boolean);
    return this.knownSelectedRows.filter(row => row.batchCode === course.batchCode &&
      !skip.some(item => item === row || CourseRules.isExactResultMatch(row, item)) &&
      (row.courseNumber === course.courseNumber || CourseRules.scheduleRelation(course, row) !== 'clear'));
  }

  // 有替换两分支：H1 保留原课先选目标（退后才退原课）；H2 先退原课再选目标。
  replacementBranch(course, selections) {
    const plan = course.replacement;
    const original = plan?.original;
    if (!plan) return { branch: 'select-target' };
    if (selections?.target) return { branch: 'hold', code: 'snip_target_selected', message: '目标班已在已选结果中，请核对后解除替换' };
    if (!original && (plan.selectFirstOnly || plan.securedRank != null)) {
      return { branch: 'hold', message: '原课信息不完整，已停止替换' };
    }
    if (!original) return { branch: 'select-target' };
    if (!selections?.original) return { branch: 'hold', code: 'snip_original_missing', message: '原课不在已选结果中，请重新同步后再处理替换' };
    if (!termMatches(course.term, original.term) || String(course.batchCode) !== String(original.batchCode)) {
      return { branch: 'review', code: 'snip_replacement_scope', message: '目标班与原课不在同一学期/批次，请重新设置替换关系' };
    }
    if (original.isMajor && course.isMajor && String(original.isMajor) !== String(course.isMajor)) {
      return { branch: 'review', code: 'snip_replacement_ismajor', message: '目标班与原课主辅修标记不一致，请核对批次与替换关系' };
    }
    if (!String(course.courseNumber || '').trim() || !String(original.courseNumber || '').trim()) {
      return { branch: 'review', message: '课程号缺失，已保留原课，请核对课程信息' };
    }
    const parallel = String(course.courseNumber).trim() === String(original.courseNumber).trim();
    const abRelation = CourseRules.scheduleRelation(course, original);
    if (plan.securedRank != null || plan.selectFirstOnly || parallel) {
      const { creditTerm, termCredits } = this.store.state.settings;
      const name = String(course.courseName || '').trim();
      const originalName = String(original.courseName || '').trim();
      const live = selections.original;
      if (!name || !originalName || parallel !== (name === originalName) ||
          !course.term || !original.term || !course.batchCode || !original.teachingClassId ||
          course.teachingClassId === original.teachingClassId ||
          !creditTerm || !validCredits(original.credit) || !original.credit || termCredits < original.credit ||
          original.testTeachingClassId || !['0', '1'].includes(String(original.isMajor || course.isMajor)) ||
          (live.credit != null && Number(live.credit) !== original.credit) ||
          (live.isMajor && live.isMajor !== (original.isMajor || course.isMajor)) ||
          (live.teachingPlace && CourseRules.scheduleRelation(course, live) !== abRelation)) {
        return { branch: 'hold', message: (parallel ? '同课程号换班，' : '') + '请核对两门课程、学分及原课退选条件，已保留原课' };
      }
    }
    const targetSchedule = CourseRules.meetingsOfTarget(course);
    const originalSchedule = CourseRules.meetingsOfTarget(original);
    if (!targetSchedule.ok || targetSchedule.partial || !originalSchedule.ok || originalSchedule.partial) {
      return { branch: 'review', code: 'snip_replacement_time_unknown', message: '目标班或原课的上课时间不完整，无法证明可并存或退课后不冲突' };
    }
    const otherConflicts = this.otherSelectedConflicts(course, [original]);
    if (otherConflicts.length) {
      return { branch: 'review', code: 'snip_replacement_other_conflict',
        message: '目标班与除原课外的已选课程冲突（' + otherConflicts.map(row => row.courseNumber || row.teachingClassId).join('、') + '），退原课也无法解决' };
    }
    const creditWithOriginal = this.replacementCreditRoom(course, false);
    if (!parallel && abRelation === 'clear' && creditWithOriginal.ok) {
      return { branch: 'select-then-withdraw', credit: creditWithOriginal };
    }
    if (plan.selectFirstOnly) return { branch: 'hold', message: '两门课无法同时选中，已保留原课' };
    const creditAfterDrop = this.replacementCreditRoom(course, true);
    if (creditAfterDrop.ok) {
      return { branch: 'withdraw-then-select', credit: creditAfterDrop,
        reason: parallel ? 'same_course_parallel' : abRelation !== 'clear' ? 'ab_conflict' : 'credit_insufficient' };
    }
    return { branch: 'review', code: creditAfterDrop.code || 'snip_replacement_no_credit',
      message: creditAfterDrop.message || '退原课后学分仍不足，不能自动退课' };
  }

  adjustTermCreditsForOriginal(original) {
    const settings = this.store.state.settings;
    if (termMatches(original?.term, settings.creditTerm) && validCredits(original?.credit) && Number(original.credit) > 0) {
      settings.termCredits = Math.max(0, Number((Number(settings.termCredits) - Number(original.credit)).toFixed(2)));
    }
  }

  // 确认只属于本次运行，任务文件中的字段不能授权退课。
  currentReplacement(entry) {
    const { course, plan, token, prompt } = entry;
    return this.running && this.modeRunning('snip') && this.modeTokenValid(token) &&
      this.store.activeProfileId === prompt.profileId && this.findStoredTask(course) === course &&
      course.replacement === plan && plan.group === prompt.groupKey && !plan.review &&
      plan.accountId === this.activeProfileInfo()?.accountId && course.term === prompt.term &&
      plan.original && selectionKey(plan.original) === entry.originalKey && selectionKey(course) === entry.targetKey &&
      !TERMINAL_TASK_STATUSES.has(course.status) && !this.isDryRun(course) && this.store.state.settings.autoConfirm;
  }

  requestReplacementConfirm(course, token, reason) {
    const plan = course.replacement;
    const prompt = {
      confirmId: randomUUID(), profileId: this.store.activeProfileId, epoch: token.runSeq,
      groupKey: plan.group, term: course.term, targetId: course.id, reason,
      original: (plan.original.courseName || plan.original.courseNumber) + ' ' + plan.original.teachingClassId,
      target: (course.courseName || course.courseNumber) + ' ' + course.teachingClassId,
    };
    const entry = { course, plan, token, prompt, originalKey: selectionKey(plan.original), targetKey: selectionKey(course) };
    if (!prompt.profileId || !this.currentReplacement(entry)) {
      return this.holdReplacement(course, '无法确认本次替换，已保留原课。先退后选时两门都可能丢失');
    }
    this.replacementConfirms.set(plan.group, entry);
    course.status = 'queued';
    course.lastResult.message = '等待确认先退后选，退课后名额可能被别人抢走，两门都可能丢失';
    this.persistAndEmit();
  }

  confirmReplacement({ groupKey, confirmId, profileId, epoch, accept }) {
    const entry = this.replacementConfirms.get(groupKey);
    if (!entry || entry.accepted || typeof accept !== 'boolean' || !this.currentReplacement(entry) ||
        entry.prompt.confirmId !== confirmId || entry.prompt.profileId !== profileId || entry.prompt.epoch !== epoch) return false;
    if (accept) {
      entry.accepted = true;
      entry.course.nextCheckAt = 0;
      this.persistAndEmit();
    } else {
      this.replacementConfirms.delete(groupKey);
      this.holdReplacement(entry.course, '已取消先退后选，保留原课');
    }
    return true;
  }

  // 真实退选：GET deleteVolunteer.do；收到成功回执后仍用完整已选结果核验原课确实消失。
  async deleteOriginalByApi(course, token, { requireTarget = false, approval, expiresAt } = {}) {
    const original = course.replacement?.original;
    if (!original) return { ok: false, code: 'NO_ORIGINAL', message: '没有可退的原课' };
    const courseBatch = String(course.batchCode || '').trim();
    const originalBatch = String(original.batchCode || '').trim();
    if (!courseBatch || !originalBatch || courseBatch !== originalBatch) {
      return { ok: false, code: 'REPLACEMENT_SCOPE', manual: true, message: '原课批次与当前目标批次不一致或缺失，停止退选，请重新同步原课' };
    }
    if (course.term && original.term && !termMatches(course.term, original.term)) {
      return { ok: false, code: 'REPLACEMENT_SCOPE', manual: true, message: '原课学期与目标学期不一致，停止退选，请重新同步原课' };
    }
    const originalIsMajor = String(original.isMajor ?? '').trim();
    const courseIsMajor = String(course.isMajor ?? '').trim();
    if (originalIsMajor && courseIsMajor && originalIsMajor !== courseIsMajor) {
      return { ok: false, code: 'REPLACEMENT_ISMAJOR_MISMATCH', manual: true, message: '原课与目标班主辅修标记不一致，停止退选，请核对批次' };
    }
    const isMajor = originalIsMajor || courseIsMajor;
    if (!isMajor) {
      return { ok: false, code: 'ISMAJOR_MISSING', manual: true, message: '原课主辅修标记缺失，样本不外推默认值，停止退选' };
    }
    if (String(original.testTeachingClassId || '').trim()) {
      return { ok: false, code: 'TEST_CLASS_UNSUPPORTED', manual: true, message: '原课含实验班，样本未覆盖实验班退课，停止退选请人工核对' };
    }
    if (!await this.replacementReady(course, token)) return { ok: false, code: 'NOT_READY', message: '登录身份、自动确认或替换计划已变化，未发送退选' };
    if (!requireTarget && (!approval?.accepted || !this.currentReplacement(approval) || approval.course !== course || !(this.now() <= expiresAt))) {
      return { ok: false, code: 'CONFIRM_EXPIRED', message: '替换确认或余量已过期，已保留原课' };
    }
    if (!this.page || typeof this.page.evaluate !== 'function') return { ok: false, code: 'NO_PAGE', uncertain: true, message: '受控页面不可用，未发送退选' };
    const args = {
      pathPrefix: '/xsxkapp/sys/xsxkapp',
      batchCode: originalBatch,
      teachingClassId: String(original.teachingClassId || ''),
      isMajor,
      timeoutMs: 1800,
    };
    const evaluator = this.page.evaluate(EnrollApi.deleteVolunteerInPage, args)
      .catch(error => ({ stage: 'withdraw', ok: false, code: 'NETWORK', uncertain: true, message: (error && error.message) || '退选请求异常' }));
    const reply = await waitForSubmit(evaluator, 3500, '退选请求超时无响应');
    if (!reply) return { ok: false, code: 'NO_REPLY', uncertain: true, message: '退选请求无回应，禁止重复退选' };
    if (reply.pagePending) return { ok: false, code: 'TIMEOUT', uncertain: true, message: '退选请求仍在途，结果未知，禁止重复退选' };
    if (reply.auth) {
      this.markSelectionUnavailable('退选时登录失效');
      this.updateRuntime({ login: 'unknown' });
      return { ok: false, code: '302', auth: true, uncertain: true, message: '退选时登录失效，结果未知，禁止重复退选' };
    }
    if (String(reply.code) !== '1') {
      return { ok: false, code: String(reply.code || 'UNKNOWN'), uncertain: true, message: reply.message || '退选回执未成功，结果需只读核验' };
    }
    const after = await this.replacementSelections(course, token);
    if (!after) return { ok: false, code: 'VERIFY_UNAVAILABLE', uncertain: true, message: '退选回执成功，但已选结果无法完整核验，禁止重复退选' };
    if (after.original) return { ok: false, code: 'STILL_SELECTED', uncertain: true, message: '退选回执成功，但原课仍在已选结果中，禁止重复退选' };
    if (requireTarget && !after.target) {
      return { ok: false, code: 'TARGET_MISSING', uncertain: true, message: '退选回执成功，但目标班不在已选结果中，不能确认先选后退完成' };
    }
    return { ok: true, code: '1', message: reply.message || '原课已退选', after };
  }

  get browserActive() {
    return this.keepBrowserOpen || this.running;
  }

  get schedulerBusy() {
    return this.running || Boolean(this.loopPromise && !this.keepBrowserOpen);
  }

  async login(target) {
    if (this.browserActive) {
      if (target && !this.running && !this.loginTarget && this.runtime.login !== 'ok') this.loginTarget = target;
      return;
    }
    this.requireIdleLoop();
    this.loginTarget = target;
    const retry = this.runtime.login === 'denied';
    this.keepBrowserOpen = true;
    this.updateRuntime({ login: 'unknown', message: '正在打开登录页面', diagnostic: makeDiagnostic('starting') });
    this.startLoop(retry);
  }

  requireIdleLoop() {
    if (this.schedulerBusy) throw Object.assign(new Error('上次任务正在停止，请稍后重试'), { statusCode: 409 });
  }

  async start({ taskIds, mode } = {}) {
    const startMode = this._normalizeRunMode(mode);
    if (this.running) {
      const added = [];
      const requested = startMode ? [startMode] : ['snip', 'grab'];
      if (requested.includes('snip')) this.autoSnipIds = null;
      for (const item of requested) {
        if (!this.runningModes.has(item)) {
          this.runningModes.add(item);
          this.modeGenerations.set(item, this.modeGeneration(item) + 1);
          added.push(item);
        }
      }
      if (added.length) {
        this.recoverInterruptedChecks(this.runTaskIds, new Set(added));
        const label = this.runningModesList().map(item => item === 'snip' ? '蹲课' : '抢课').join('+');
        this.updateRuntime({ running: true, ...this.runningModesPatch(), message: `已启动${label}模式（复用同一受控浏览器与调度器）` });
      }
      return;
    }
    this.requireIdleLoop();
    if (taskIds !== undefined) {
      const currentIds = new Set((this.store.state.courses || []).map(course => course.id));
      if (!Array.isArray(taskIds) || !taskIds.length || taskIds.some(id => typeof id !== 'string') || new Set(taskIds).size !== taskIds.length || taskIds.some(id => !currentIds.has(id))) {
        throw new Error('启动任务范围无效或目标已变化');
      }
      this.runTaskIds = new Set(taskIds);
    } else {
      this.runTaskIds = null;
    }
    this.autoSnipIds = null;
    this.runningModes = new Set(startMode ? [startMode] : ['snip', 'grab']);
    if (this.runTaskIds && !startMode) {
      this.runningModes = new Set(this.runCourses().map(course => this.modeOf(course)));
    }
    for (const item of this.runningModes) this.modeGenerations.set(item, this.modeGeneration(item) + 1);
    this.recoverInterruptedChecks(this.runTaskIds, startMode ? new Set([startMode]) : null);
    this.awaitingFirstIdentity = true;
    this.running = true;
    if (this.keepBrowserOpen) {
      this.updateRuntime({ running: true, ...this.runningModesPatch(), message: '已启动所选任务' });
      this.resumeLoop?.();
      return;
    }
    const dryRun = this.isDryRun();
    this.updateRuntime({ running: true, ...this.runningModesPatch(), message: dryRun ? '正在启动浏览器（默认演练模式，0 提交）' : '正在启动浏览器（非演练模式）', diagnostic: makeDiagnostic('starting') });
    this.startLoop();
  }

  startLoop(reopen = false) {
    this.runSeq += 1;
    this.loopPromise = this.runLoop(reopen).catch(error => {
      if (!this.browserActive) return;
      this.log('error', `主循环异常退出: ${error.message}`);
      this.running = false;
      this.keepBrowserOpen = false;
      this.runningModes.clear();
      this.updateRuntime({ running: false, ...this.runningModesPatch(), message: '异常停止', diagnostic: classifyError(error) });
    }).finally(() => { this.loopPromise = null; this.runTaskIds = null; });
  }

  finishTasks() {
    this.replacementConfirms.clear();
    this.running = false;
    this.runningModes.clear();
    this.runTaskIds = null;
    this.grabWarmups.clear();
    this.entryWarmupAttempts.clear();
    const message = this.keepBrowserOpen ? '任务已停止，保持登录' : '已停止';
    this.updateRuntime({ running: false, ...this.runningModesPatch(), currentCourseId: null, message });
  }

  async stop({ mode, logout = false } = {}) {
    const stopMode = this._normalizeRunMode(mode);
    if (!stopMode || stopMode === 'snip') this.replacementConfirms.clear();
    if (stopMode) {
      const wasRunning = this.modeRunning(stopMode);
      this.modeGenerations.set(stopMode, this.modeGeneration(stopMode) + 1);
      if (!wasRunning) return;
      this.runningModes.delete(stopMode);
      for (const course of (this.store.state.courses || [])) {
        if (this.modeOf(course) === stopMode) {
          this.grabWarmups.delete(course.id);
          this.entryWarmupAttempts.delete(course.id);
        }
      }
      if (this.runningModes.size > 0) {
        const label = stopMode === 'snip' ? '蹲课' : '抢课';
        const remaining = this.runningModesList().map(item => item === 'snip' ? '蹲课' : '抢课').join('+');
        this.updateRuntime({ running: true, ...this.runningModesPatch(), currentCourseId: null, message: `已停止${label}模式；${remaining}模式继续运行` });
        return;
      }
      // 停止模式只暂停任务，不关闭登录窗口；退出浏览器由顶栏“登出停止”负责。
      this.keepBrowserOpen = true;
      this.finishTasks();
      return;
    }
    if (!stopMode) {
      for (const item of ['snip', 'grab']) this.modeGenerations.set(item, this.modeGeneration(item) + 1);
    }
    this.runningModes.clear();
    this.running = false;
    this.keepBrowserOpen = false;
    this.resumeLoop?.();
    this.runSeq += 1; // 使停止前发出的在途请求回包失效，不触发重排或误写新工作区
    this.grabWarmups.clear();
    this.entryWarmupAttempts.clear();
    this.selectionReady = false;
    this.updateRuntime({ running: false, ...this.runningModesPatch(), currentCourseId: null, message: '正在停止' });
    this.stoppingBrowser = true;
    await this.launchingBrowser?.catch(() => {});
    let logoutError;
    if (logout && this.context) {
      try { await this.context.clearCookies(); } catch (error) { logoutError = error; }
    }
    await this.context?.close().catch(() => {});
    this.lastTimetableIframe = null;
    this.stoppingBrowser = false;
    this.clearBrowserSessionRestore();
    this.context = null;
    this.page = null;
    if (this.loopPromise) await Promise.race([this.loopPromise, sleep(2_000)]).catch(() => {});
    this.updateRuntime({ running: false, ...this.runningModesPatch(), browser: 'closed', browserTabs: 0, login: 'unknown', page: 'unknown', message: '已停止', diagnostic: makeDiagnostic('idle') });
    if (logoutError) throw new Error('已停止，未能清除受控浏览器的登录状态');
  }

  isDryRun(course) {
    return this.store.state.settings?.dryRun !== false || course?.dryRun === true || course?.confirmed === false;
  }

  maxAttemptsFor(course) {
    const s = this.store.state.settings || {};
    const explicit = CourseRules.explicitMaxAttempts(course, s, DEFAULT_MAX_ATTEMPTS);
    if (explicit !== null) return explicit;
    return Math.max(1, Math.floor(Number(s.maxAttempts) || DEFAULT_MAX_ATTEMPTS));
  }

  shouldRetryBusinessInWindow(course, kind, attempt = {}) {
    const s = this.store.state.settings || {};
    if (CourseRules.explicitMaxAttempts(course, s, DEFAULT_MAX_ATTEMPTS) !== null) return false;
    const deadline = this.batchDeadlineMs(course);
    if (!Number.isFinite(deadline) || this.now() >= deadline) return false;
    if (kind === 'full' || kind === 'not_open') return true;
    if (kind === 'processing' && !attempt.accepted && CourseRules.isQueueBusyMessage(attempt.message)) return true;
    if (kind !== 'temporary' || attempt.uncertain) return false;
    const code = String(attempt.code === undefined || attempt.code === null ? '' : attempt.code);
    if (code !== '0' && code !== '-1') return false;
    return !/超时|未响应|网络中断|连接中断/.test(String(attempt.message || ''));
  }

  batchDeadlineMs(course) {
    const configured = course?.batchEndAt || course?.batchDeadlineAt || this.store.state.settings?.batchDeadlineAt;
    const parsed = CourseRules.parseBeijingTime(configured);
    const deadline = Number.isFinite(parsed) ? parsed : Date.parse(configured);
    const catalogEnd = CourseRules.parseBeijingTime(course?.endTime);
    if (!Number.isFinite(catalogEnd)) return deadline;
    return Number.isFinite(deadline) ? Math.min(deadline, catalogEnd) : catalogEnd;
  }

  findStoredTask(course) {
    const list = Array.isArray(this.store.state.courses) ? this.store.state.courses : [];
    return list.find(item => item.id === course.id);
  }

  persistAndEmit() {
    try { this.store.save(); } catch (error) { this.log('error', `保存状态失败：${error.message}`); }
    this.emit('state', this.publicState());
  }

  activeProfileInfo() {
    return this.store.profile || this.store.state.profile || this.store.activeProfile || null;
  }

  async getSessionStudentCode(frame = this.page) {
    if (!frame || typeof frame.evaluate !== 'function') return '';
    const value = await frame.evaluate(() => {
      try {
        const info = JSON.parse(sessionStorage.getItem('studentInfo') || 'null');
        return info && info.code != null ? String(info.code) : '';
      } catch (_) { return ''; }
    }).catch(() => '');
    return typeof value === 'string' ? value : '';
  }

  async sessionIdentityMatchesProfile(stage, frame) {
    // 这些阶段会真正改动数据，不一致时必须先让用户确认；其余阶段只提示。
    const GATE_STAGES = new Set(['start', 'sync', 'sync-after-query', 'timetable', 'timetable-after']);
    // 先判开关：开启即完全不核验（不读登录学号、不弹窗、直接放行）。
    if (this.store.state.settings?.disableIdentityWarning === true) {
      this.identityWarning = null;
      this.identityMismatch = null;
      this.selectionIdentityConflict = false;
      return true;
    }
    const state = this.store.state;
    const run = this.runSeq;
    const code = await this.getSessionStudentCode(frame);
    if (state !== this.store.state || run !== this.runSeq) return false;
    const profile = this.activeProfileInfo();
    const profileId = profile?.profileId || this.store.activeProfileId;
    const expected = String(profile?.accountId ?? '').trim();
    if (expected && code === expected) {
      this.identityWarning = null;
      this.identityMismatch = null;
      this.selectionIdentityConflict = false;
      if (stage === 'before') this.awaitingFirstIdentity = false;
      return true;
    }
    // 只对连续相同的身份组合去重，切回之前的账号也要重新提示。
    const last = this.identityWarning;
    if (!last || last.profileId !== profileId || last.expected !== expected || last.code !== code) {
      this.identityWarning = { profileId, expected, code, stages: new Set() };
    }
    // 课表快照按档案保存，无法确认登录学号时终止读取，其他阶段仍只提示。
    if (!expected || !code) {
      this.identityMismatch = null;
      this.selectionIdentityConflict = false;
      if (!code && (stage === 'timetable' || stage === 'timetable-after')) {
        this.log('warn', '无法从选课页面确认登录学号，已取消本期课表读取并保留原快照');
        return false;
      }
      if (!stage || this.identityWarning.stages.has(stage)) return true;
      this.identityWarning.stages.add(stage);
      this.log('warn', (!expected ? (profileId ? '当前档案未填写学号' : '当前为默认工作区，未绑定个人档案学号') : '无法从选课页面确认登录学号') + '，仅提示不拦截', { identityWarning: true });
      return true;
    }
    this.selectionIdentityConflict = true;
    // 首次提交前明确异号时暂停当前任务，后续运行中检查只记日志。
    const advisory = Boolean(stage) && !GATE_STAGES.has(stage);
    if (advisory) {
      this.identityMismatch = null;
      if (stage === 'before' && this.awaitingFirstIdentity) return false;
      if (this.identityWarning.stages.has(stage)) return true;
      this.identityWarning.stages.add(stage);
      this.log('warn', '当前登录学号与所选档案学号不一致，仅提示，不拦截', { identityWarning: true });
      return true;
    }
    this.identityMismatch = { profileId, expected, actual: code, forced: false, stage: stage || '', at: nowIso() };
    if (!stage || this.identityWarning.stages.has(stage)) return false;
    this.identityWarning.stages.add(stage);
    this.log('warn', '当前登录学号与所选档案学号不一致，需确认是否关闭学号核验后继续', { identityWarning: true, needConfirm: true });
    return false;
  }

  // 启动/同步/读取前的统一身份闸：开关开启直接放行，否则不一致返回可弹窗的错误码。
  async identityGate(stage = 'start', frame) {
    const run = this.runSeq;
    const state = this.store.state;
    if (await this.sessionIdentityMatchesProfile(stage, frame)) return { ok: true };
    if (run !== this.runSeq || state !== this.store.state) {
      return { ok: false, error: '档案或登录身份已变化，请重新操作' };
    }
    if (!this.identityMismatch) {
      return { ok: false, error: '无法从选课页面确认登录学号，已保留原课表快照，请确认登录状态后重试' };
    }
    return {
      ok: false,
      code: 'IDENTITY_MISMATCH',
      identity: this.identityMismatch,
      error: '当前登录学号与档案学号不一致，请选择取消并返回或关闭学号核验后继续',
    };
  }

  async checkIdentityBeforeAction(course) {
    const run = this.runSeq;
    if (await this.sessionIdentityMatchesProfile('before')) return true;
    if (run !== this.runSeq || !course || this.findStoredTask(course) !== course || course.status === 'paused') return false;
    const message = '当前登录学号与档案学号不一致，已暂停该任务。请核对登录账号后恢复任务。';
    course.status = 'paused';
    course.lastError = message;
    course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message };
    this.persistAndEmit();
    this.log('warn', message);
    return false;
  }

  hasSameCourseConflict(course) {
    const cn = String(course.courseNumber || '').trim();
    if (!cn) return null;
    const bc = String(course.batchCode || '');
    const created = Date.parse(course.createdAt) || 0;
    return this.store.state.courses.find(other => {
      if (other.id === course.id || String(other.courseNumber || '').trim() !== cn || String(other.batchCode || '') !== bc) return false;
      if (other.submissionInFlight || other.pendingVerification || other.verifyBeforeRetry || other.status === 'pending-verification') return true;
      if (course.replacement?.group && course.replacement.group === other.replacement?.group) return false;
      if (other.fallbackFor && !this.fallbackQueue.has(other)) return false;
      if (TERMINAL_TASK_STATUSES.has(other.status)) return false;
      const otherCreated = Date.parse(other.createdAt) || 0;
      return otherCreated < created || (otherCreated === created && String(other.id) < String(course.id));
    });
  }

  findExactResultRow(course, rows) {
    const target = {
      teachingClassId: String(course.teachingClassId || ''),
      testTeachingClassId: String(course.testTeachingClassId || ''),
      batchCode: String(course.batchCode || ''),
    };
    return (rows || []).find(row => CourseRules.isExactResultMatch(row, target)) || null;
  }

  async queryCourseResults(course) {
    if (typeof this.courseResultProvider === 'function') return this.courseResultProvider(course);
    if (!this.page || typeof this.page.evaluate !== 'function') {
      return { ok: false, rows: [], transient: true, code: 'NO_PAGE', message: '未连接选课页面，无法核验结果' };
    }
    const prefix = '/xsxkapp/sys/xsxkapp';
    // 样本证明通识选修（XGXK）的已选结果在 publicCourseResult.do，专业课在 courseResult.do。
    const endpoint = '/elective/' + resultSource(course) + '.do';
    try {
      const result = await this.page.evaluate(async ({ pathPrefix, batchCode, endpoint }) => {
        const s = v => v === null || v === undefined ? '' : String(v);
        const creditValue = v => {
          if (v === null || v === undefined || typeof v === 'boolean') return null;
          if (typeof v !== 'number' && typeof v !== 'string') return null;
          if (typeof v === 'string' && !v.trim()) return null;
          const n = typeof v === 'string' ? Number(v.trim()) : v;
          return Number.isFinite(n) && n >= 0 && Number.isSafeInteger(Math.round(n * 100)) && Number(n.toFixed(2)) === n ? n : null;
        };
        // 结果端点：专业课 courseResult.do；通识选修 publicCourseResult.do。
        let info = null;
        try { info = JSON.parse(sessionStorage.getItem('studentInfo') || 'null'); } catch (_) { info = null; }
        const studentCode = info && info.code ? String(info.code) : '';
        const token = sessionStorage.getItem('token') || '';
        const language = sessionStorage.getItem('language') || 'zh_cn';
        if (!studentCode || !token) return { ok: false, rows: [], auth: true, code: '302', message: '登录状态失效' };
        const PAGE = 50, MAX_PAGES = 100, REQ_TIMEOUT = 6000;
        const origin = typeof location !== 'undefined' && location && location.origin ? location.origin : '';
        const rows = [], seen = new Set(), incompleteReasons = [];
        let fetchedCount = 0, total = null, pages = 0;
        const firstFailure = (fields) => Object.assign({ ok: false, rows: [], complete: false }, fields);
        for (let page = 0; page < MAX_PAGES; page++) {
          const qs = new URLSearchParams({
            studentCode, electiveBatchCode: s(batchCode),
            pageSize: String(PAGE), pageNumber: String(page), timestamp: String(Date.now()),
          });
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), REQ_TIMEOUT);
          let res = null;
          try {
            res = await fetch(`${origin}${pathPrefix}${endpoint}?${qs.toString()}`, {
              method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'manual',
              headers: { token, language, 'X-Requested-With': 'XMLHttpRequest' },
              signal: ctrl.signal,
            });
            if (res.type === 'opaqueredirect' || res.status === 0 || res.status === 302 || res.status === 401) {
              if (page === 0) return firstFailure({ auth: true, code: '302', message: '登录状态失效' });
              return { ok: false, rows, complete: false, auth: true, code: '302', pages, incompleteReasons: ['第 ' + (page + 1) + ' 页查询登录失效'] };
            }
            if (res.status === 429) {
              const delay = res.headers?.get('Retry-After');
              const retryAfterMs = Number(delay) * 1000 || Date.parse(delay) - Date.now();
              return { ok: false, rows, complete: false, pages, code: '429', message: '结果查询限流',
                retryAfterMs: retryAfterMs > 0 ? retryAfterMs : 0 };
            }
            if (!res.ok) {
              const message = '结果查询 HTTP ' + res.status;
              if (page === 0) return firstFailure({ transient: true, code: 'HTTP_' + res.status, message });
              incompleteReasons.push('第 ' + (page + 1) + ' 页查询失败：' + message);
              break;
            }
            const text = await res.text();
            let json;
            try { json = JSON.parse(text); } catch (_) {
              const message = '结果查询返回非 JSON（HTTP ' + res.status + '）';
              if (page === 0) return firstFailure({ transient: true, code: 'BAD_JSON', message });
              incompleteReasons.push('第 ' + (page + 1) + ' 页返回非 JSON');
              break;
            }
            if (json && (s(json.code) === '302' || json.loginURL)) {
              if (page === 0) return firstFailure({ auth: true, code: '302', message: '登录状态失效' });
              return { ok: false, rows, complete: false, auth: true, code: '302', pages, incompleteReasons: ['第 ' + (page + 1) + ' 页查询登录失效'] };
            }
            if (!json || s(json.code) !== '1') {
              const message = (json && s(json.msg)) || ('结果查询返回 code=' + s(json && json.code));
              if (page === 0) return firstFailure({ transient: true, code: s(json && json.code) || 'ERR', message });
              incompleteReasons.push('第 ' + (page + 1) + ' 页查询失败：' + message);
              break;
            }
            const root = (json.data && !Array.isArray(json.data) && (Array.isArray(json.data.dataList) || json.data.totalCount !== undefined)) ? json.data : json;
            const dataList = Array.isArray(root.dataList) ? root.dataList : (Array.isArray(root.data) ? root.data : null);
            if (!dataList) {
              const message = '结果查询返回的 dataList 不是数组';
              if (page === 0) return firstFailure({ transient: true, code: 'BAD_SHAPE', message });
              incompleteReasons.push('第 ' + (page + 1) + ' 页返回格式异常');
              break;
            }
            pages += 1;
            fetchedCount += dataList.length;
            let added = 0;
            for (const r of dataList) {
              if (!r || typeof r !== 'object') continue;
              const row = {
                teachingClassId: s(r.teachingClassID !== undefined ? r.teachingClassID : (r.teachingClassId !== undefined ? r.teachingClassId : r.id)),
                testTeachingClassId: s(r.testTeachingClassID !== undefined ? r.testTeachingClassID : r.testTeachingClassId),
                courseNumber: s(r.courseNumber),
                courseName: s(r.courseName),
                teacher: s(r.teacher !== undefined ? r.teacher : (r.teacherName !== undefined ? r.teacherName : '')),
                credit: creditValue(r.credit),
                batchCode: s(r.batchCode || r.electiveBatchCode || batchCode),
                // 结果页原行保留主辅修、校区、课型和志愿值；目录 null 不得映射成提交空值。
                isMajor: s(r.isMajor),
                campus: s(r.campus),
                teachingClassType: s(r.teachingClassType),
                chooseVolunteer: r.chooseVolunteer === null || r.chooseVolunteer === undefined ? null : s(r.chooseVolunteer),
                hasTest: s(r.hasTest),
              };
              row.teachingPlace = s(r.teachingPlace !== undefined ? r.teachingPlace
                : (r.place !== undefined ? r.place : (r.time !== undefined ? r.time : '')));
              const resultTerm = s(r.term !== undefined ? r.term
                : (r.termName !== undefined ? r.termName : (r.yearTerm !== undefined ? r.yearTerm : '')));
              if (resultTerm) row.term = resultTerm;
              if (!row.teachingClassId) continue;
              const key = row.batchCode + '|' + row.teachingClassId + '|' + row.testTeachingClassId;
              if (seen.has(key)) continue;
              seen.add(key); rows.push(row); added += 1;
            }
            const metaTotal = Number(root.totalCount !== undefined ? root.totalCount : (root.total !== undefined ? root.total : (root.totalRows !== undefined ? root.totalRows : NaN)));
            if (Number.isFinite(metaTotal) && metaTotal >= 0) total = page === 0 ? metaTotal : Math.max(total === null ? 0 : total, metaTotal);
            const metaPageSize = Number(root.pageSize !== undefined ? root.pageSize : (root.size !== undefined ? root.size : NaN));
            const effectivePageSize = Number.isFinite(metaPageSize) && metaPageSize > 0 ? metaPageSize : PAGE;
            if (dataList.length === 0) break;
            if (added < dataList.length) {
              incompleteReasons.push('第 ' + (page + 1) + ' 页含重复或无法识别的教学班');
              if (added === 0) break;
            }
            if (total !== null ? fetchedCount >= total : dataList.length < effectivePageSize) break;
          } catch (e) {
            const timeout = e && e.name === 'AbortError';
            const message = timeout ? '结果查询超时' : '结果查询网络错误：' + ((e && e.message) || s(e));
            if (page === 0) return firstFailure({ transient: true, code: timeout ? 'TIMEOUT' : 'NETWORK', message });
            incompleteReasons.push('第 ' + (page + 1) + ' 页查询失败：' + message);
            break;
          } finally {
            clearTimeout(timer);
          }
        }
        if (total !== null && fetchedCount < total) incompleteReasons.push('结果分页未读全：已读取 ' + fetchedCount + '/' + total + ' 条');
        if (pages >= MAX_PAGES && (total === null || fetchedCount < total)) {
          if (!incompleteReasons.some(item => item.includes('上限'))) incompleteReasons.push('结果分页达到上限 ' + MAX_PAGES + ' 页，可能仍有未读结果');
        }
        const complete = incompleteReasons.length === 0;
        return {
          ok: complete, rows, complete, pages,
          ...(complete ? {} : { incompleteReasons }),
        };
      }, { pathPrefix: prefix, batchCode: course.batchCode || '', endpoint });
      if (result?.code === '429') {
        const waitMs = retryDelayMs(result) || this.pendingRecheckMs;
        this.grabPausedUntil = Math.max(this.grabPausedUntil, this.now() + waitMs);
      }
      return result;
    } catch (e) {
      return { ok: false, rows: [], transient: true, code: 'EVAL_ERROR', message: (e && e.message) || '结果查询失败' };
    }
  }

  async enterSelectionForRead() {
    if (this.enteringSelection) return this.enteringSelection;
    if (this.runtime.page !== 'cas' || this.runtime.login !== 'ok' || this.running) return true;
    this.enteringSelection = this.recoverLogin(true);
    try { return await this.enteringSelection; }
    finally { this.enteringSelection = null; }
  }

  async catalogFrame() {
    if (!this.browserActive) {
      // 有页面但浏览器已不在：任务已停止；从没打开过浏览器：提示直接点击读取并完成统一认证。
      if (this.page) return { stage: 'task', error: '任务已停止，请点击顶栏「登录」或直接点击读取按钮重新进入' };
      return { stage: 'task', error: '尚未登录，可直接点击「从选课系统读取并保存」完成统一认证' };
    }
    if (!await this.enterSelectionForRead()) return { stage: 'page', error: '选课系统暂未就绪，请确认开放时间后重试' };
    const page = this.page;
    if (!page || page.isClosed?.()) return { stage: 'page', error: '受控浏览器未启动或页面已关闭，请重新登录' };
    if (!page.frames) return { frame: page };
    let fallback;
    for (const frame of page.frames()) {
      if (frame.isDetached?.() || !URL.canParse(frame.url())) continue;
      const url = new URL(frame.url());
      if (url.origin !== 'https://jwxk.jnu.edu.cn') continue;
      const appPath = /^\/xsxkapp\/sys\/xsxkapp(?:\/|$)/.test(url.pathname);
      if (!appPath && url.pathname !== '/') continue;
      if (frame.locator && await frame.locator(SELECTION_CONTROLS).count().catch(() => 0)) return { frame };
      if (appPath && (!fallback || url.pathname.endsWith('/index.html'))) fallback = frame;
    }
    if (fallback) return { frame: fallback };
    return { stage: 'frame', code: 'NO_CATALOG_FRAME', error: '未找到本科选课页面，请确认受控浏览器已进入选课系统' };
  }

  async readCatalogContext() {
    const { frame, ...failure } = await this.catalogFrame();
    if (!frame) return { ok: false, ...failure };
    const started = this.now();
    const result = await frame.evaluate(CatalogReader.readContextInPage, { pathPrefix: CATALOG_PATH }).catch(() => null);
    if (!result) return { ok: false, stage: 'frame', error: '选课页面已变化，请刷新批次' };
    if (!result.ok) return { ...result, stage: 'context', error: result.error || '读取选课系统上下文失败' };
    const schoolTime = CourseRules.parseBeijingTime(result.context?.serverTime);
    if (Number.isFinite(schoolTime)) {
      result.context.clockOffsetMs = Math.round(schoolTime - (started + this.now()) / 2);
    }
    return result;
  }

  // identity: 'enforce'（默认，学分/余量等共用路径必须本人）或 'policy'（课表路径，开关关闭须读到登录学号，异号按开关与弹窗授权）。
  async readForCurrentProfile(read, { identity = 'enforce' } = {}) {
    const context = this.context;
    const run = this.runSeq;
    const state = this.store.state;
    const current = () => this.browserActive && this.runSeq === run && this.context === context && this.store.state === state;
    const { frame, error } = await this.catalogFrame();
    if (!frame || !context) return { ok: false, error: error || '请先登录选课系统' };
    const expected = String(this.activeProfileInfo()?.accountId || '').trim();
    if (identity === 'policy') {
      const gate = await this.identityGate('timetable', frame);
      if (!gate.ok) return gate;
      if (!current()) return { ok: false, error: '档案或登录身份已变化，请重新查询' };
    } else if (!expected || await this.getSessionStudentCode(frame) !== expected || !current()) {
      return { ok: false, error: '请先使用当前档案对应的账号登录选课系统' };
    }
    const result = await read(frame, context, expected);
    if (!current()) return { ok: false, error: '档案或登录身份已变化，请重新查询' };
    if (identity === 'policy') {
      const after = await this.identityGate('timetable-after', frame);
      if (!after.ok) return after;
    } else if (!current() || await this.getSessionStudentCode(frame) !== expected || !current()) {
      return { ok: false, error: '档案或登录身份已变化，请重新查询' };
    }
    return result;
  }

  // 课表读取走「按开关与弹窗授权」的身份策略，其余共用读取仍严格要求本人。
  readTimetableForCurrentProfile(read) {
    return this.readForCurrentProfile(read, { identity: 'policy' });
  }

  async closeAcademicLogin() {
    const pages = this.context?.pages().filter(page => academicPages.has(page)) || [];
    const iframe = this.lastTimetableIframe;
    this.lastTimetableIframe = null;
    await Promise.all([removeTimetableIframe(iframe), ...pages.map(page => page.close().catch(() => {}))]);
  }

  async readAcademicRecord(read) {
    const context = this.context;
    const accountId = this.store.profile?.accountId;
    if (!context || !accountId) return { ok: false, error: '请先点击「登录」并在浏览器中完成学校统一认证' };
    const result = await read(context, accountId);
    if (context !== this.context || accountId !== this.store.profile?.accountId) {
      return { ok: false, error: '教务窗口或档案已变化，请重新查询' };
    }
    return result;
  }


  async readAcademicProgress(includeDetails = false, options = {}) {
    const read = () => this.readAcademicRecord((context, accountId) => readAcademicProgress(context, accountId, includeDetails));
    const result = await read();
    // 只有用户主动点击（allowLogin）才自动拉起统一认证并续读一次；存档读取、自动刷新一律不碰浏览器。
    return this.retryAfterLogin(read, result, options);
  }

  // 读取结果需要统一认证时：仅在用户主动点击（allowLogin）时自动拉起登录并续读一次。
  async retryAfterLogin(read, result, options = {}) {
    if (!result || result.ok || result.code !== 'NEED_LOGIN' || options.allowLogin !== true) return result;
    // 首次登录由工作台发起，停止后到达的旧查询不能重新启动浏览器。
    if (!this.browserActive) return result;
    const profile = this.store.profile;
    const accountId = profile?.accountId;
    const authPage = this.context?.pages().reverse().find(page =>
      academicPages.has(page) && !page.isClosed() && isAcademicLogin(page.url()));
    const run = this.runSeq;
    const current = () => this.browserActive && this.runSeq === run && this.runtime.login !== 'denied' &&
      this.store.profile === profile && profile?.accountId === accountId && !authPage?.isClosed();
    try { await this.login(); } catch { return result; }
    await authPage?.bringToFront?.().catch(() => {});
    const ready = await this.waitForLogin(options.loginTimeoutMs || 60_000, current, authPage);
    if (!current()) return { ok: false, error: '登录已停止或档案已变化，请重新查询' };
    if (!ready) return { ...result, error: '请在浏览器里完成统一认证后重试' };
    return read();
  }

  async waitForLogin(timeoutMs, current, authPage) {
    const deadline = this.now() + timeoutMs;
    while (current() && this.now() < deadline) {
      if (!authPage) {
        if (this.runtime.login === 'ok') return true;
      } else if ((authPage.url().startsWith(academicHome) && !isAcademicLogin(authPage.url())) ||
          await authPage.evaluate?.(browserCasSucceeded).catch(() => false)) return true;
      await this.sleep(500);
    }
    return false;
  }

  async readGradeHistory(options = {}) {
    if (this.readingGrades) return { ok: false, error: '历次成绩正在读取，请稍候' };
    this.readingGrades = true;
    try {
      const expected = String(this.activeProfileInfo()?.accountId || '').trim();
      const profile = this.store.profile;
      const read = async () => {
        const run = this.runSeq;
        const current = () => this.runSeq === run && this.store.profile === profile && profile?.accountId === expected;
        if (!expected || !current()) return { ok: false, error: '请核对当前档案与学号' };
        if (!this.context) {
          return { ok: false, code: 'NEED_LOGIN', retryable: true, error: '请先完成统一认证' };
        }
        const result = await this.readAcademicRecord(readGrades);
        return current() ? result : { ok: false, error: '档案或登录身份已变化，请重新查询' };
      };
      return await this.retryAfterLogin(read, await read(), options);
    } finally {
      this.readingGrades = false;
    }
  }

  readTermCredits() {
    return this.readForCurrentProfile(async frame => {
      const header = await frame.evaluate(() => {
        const text = document.body.innerText.slice(0, 20000);
        const terms = [...text.matchAll(/\d{4}-\d{4}\s*学年\s*第?\s*[0-9一二]\s*学期/g)];
        if (!terms.length) return null;
        const section = text.slice(terms[0].index, Math.min(terms[0].index + 500, terms[1]?.index ?? text.length));
        // 全校课程的主修额度与方案内课程的无前缀额度分别读取，避免跨组补值。
        const major = { limits: [], selected: [] };
        const plain = { limits: [], selected: [] };
        const labels = /本学期\s*(主修\s*)?(最高选课|已选课?)\s*学分\s*[:：]?\s*(\d+(?:\.\d{1,2})?)(?![\d.])/g;
        for (const match of section.matchAll(labels)) {
          const bucket = match[1] ? major : plain;
          const values = match[2] === '最高选课' ? bucket.limits : bucket.selected;
          values.push(Number(match[3]));
        }
        const credits = major.limits.length || major.selected.length ? major : plain;
        return { creditTerm: terms[0][0].replace(/\s+/g, ' '), ...credits };
      }).catch(() => null);
      const limits = [...new Set(header?.limits.filter(validCredits))];
      const selected = [...new Set(header?.selected.filter(validCredits))];
      if (!limits.length && !selected.length) return { ok: false, error: '未读到本学期学分，请确认选课页顶部已显示学期和学分' };
      // 学校可能把两个值都标成最高选课学分，不能按位置推断已选数。
      const positive = limits.filter(value => value > 0);
      return {
        ok: true, creditTerm: header.creditTerm, limits,
        termCreditLimit: positive.length === 1 ? positive[0] : null,
        termCredits: selected.length === 1 ? selected[0] : null,
      };
    });
  }

  // 课表专用的「完整同步过的批次」：与实时核验的 syncedSelectionBatches 分开。
  // 只有当前档案学号与快照记录一致时才有效；切学号后自然返回空，旧目录不会复活。
  timetableSyncedBatches(state) {
    if (state.timetableAccountId !== this.activeProfileInfo()?.accountId) return [];
    const list = Array.isArray(state.timetableSyncedBatches) ? state.timetableSyncedBatches : [];
    return list.filter(code => typeof code === 'string' && code);
  }

  timetableRows(state) {
    return state.timetableAccountId === this.activeProfileInfo()?.accountId && Array.isArray(state.timetableSelectedCourses)
      ? state.timetableSelectedCourses : [];
  }

  async readSelectionTimetable(options = {}) {
    if (this.readingTimetable) return { ok: false, error: '正在读取本期课表，请稍候' };
    const state = this.store.state;
    const profileId = this.store.activeProfileId;
    const accountId = this.activeProfileInfo()?.accountId;
    const previous = state.timetableSelectedCourses;
    const view = {};
    this.readingTimetable = true;
    try {
      const result = await this.readTimetableForCurrentProfile(async frame => {
        const data = await openSelectionTimetable(frame, view);
        if (data?.error) return { ok: false, error: data.error };
        const raw = data?.rows || CatalogReader.findTimetableRows(data?.json);
        const rows = CatalogReader.buildSelectionTimetableRows(raw, CourseRules.normalizeTerm(state.settings.creditTerm));
        if (!rows.length || rows.length !== raw.length || rows.length > CatalogReader.MAX_ROWS) {
          return { ok: false, error: '课表为空或页面字段未识别，已保留本地课表' };
        }
        const keys = new Set();
        for (const [index, row] of rows.entries()) {
          row.term = CourseRules.normalizeTerm(row.term);
          if (data.rows && row.teachingPlace) {
            const parsed = CourseRules.parseTeachingPlace(row.teachingPlace);
            if (!parsed.ok || parsed.partial) return { ok: false, error: '课程时段未识别，已保留本地课表' };
          }
          if (!row.teachingClassId) {
            row.teachingClassId = 'local-' + (index + 1);
            row.localClassId = true;
          }
          const key = selectionKey(row);
          if (keys.has(key) || row.term !== rows[0].term) return { ok: false, error: '课表班号重复或学期不一致，已保留本地课表' };
          keys.add(key);
        }
        return { ok: true, rows };
      });
      if (!result.ok) return result;
      if (!accountId || this.activeProfileInfo()?.accountId !== accountId || profileId !== this.store.activeProfileId ||
          state !== this.store.state || state.timetableSelectedCourses !== previous) {
        return { ok: false, error: '档案或本地课表已变化，请重新读取' };
      }
      const { rows } = result;
      const batches = new Set(rows.map(row => row.batchCode || ''));
      const completeTerm = batches.size === 1 && batches.has('') ? rows[0].term : '';
      const replacedOld = completeTerm
        ? this.timetableRows(state).filter(row => !row.term || CourseRules.sameTerm(row.term, completeTerm))
        : this.timetableRows(state).filter(row => batches.has(row.batchCode || ''));
      const newNames = new Set(rows.map(row => row.courseName).filter(Boolean));
      const missingCourses = [...new Set(replacedOld.map(row => row.courseName).filter(name => name && !newNames.has(name)))].sort();
      const snapshotKey = JSON.stringify(this.timetableRows(state).map(row => [row.courseName || '', row.term || '', row.courseNumber || '', row.teachingClassId || '', row.teachingPlace || '']));
      const confirms = this.timetableShrinkConfirms || (this.timetableShrinkConfirms = new Map());
      const now = Date.now();
      for (const [key, entry] of confirms) if (now - entry.at > 120000) confirms.delete(key);
      const token = typeof options.shrinkToken === 'string' ? options.shrinkToken : '';
      let confirmedOk = false;
      if (token) {
        const entry = confirms.get(token);
        confirms.delete(token);
        const confirmedSet = new Set(entry?.missingCourses || []);
        confirmedOk = Boolean(entry && entry.profileId === profileId && entry.accountId === accountId &&
          now - entry.at <= 120000 && entry.snapshotKey === snapshotKey &&
          missingCourses.every(name => confirmedSet.has(name)));
      }
      if (missingCourses.length && !confirmedOk) {
        while (confirms.size >= 32) confirms.delete(confirms.keys().next().value);
        const nextToken = randomUUID();
        confirms.set(nextToken, { profileId, accountId, snapshotKey, missingCourses, at: Date.now() });
        return {
          ok: false,
          needsConfirmShrink: true,
          code: 'TIMETABLE_SHRINK_UNCONFIRMED',
          shrinkToken: nextToken,
          missingCourses: missingCourses.slice(0, 20),
          missingCount: missingCourses.length,
          error: '本次读取比本地课表少 ' + missingCourses.length + ' 门课程（' + missingCourses.slice(0, 3).join('、') + '），可能是页面未加载完整或已退课，请确认后再覆盖',
        };
      }
      const retained = this.timetableRows(state).filter(row => !batches.has(row.batchCode || '') &&
        !(completeTerm && (!row.term || CourseRules.sameTerm(row.term, completeTerm))));
      const updates = {
        timetableSelectedCourses: retained.concat(rows), timetableAccountId: accountId, timetableCompleteTerm: completeTerm,
        timetableSyncedBatches: [...new Set([...this.timetableSyncedBatches(state), ...batches])].filter(Boolean),
      };
      const before = Object.fromEntries(Object.keys(updates).map(key => [key, state[key]]));
      Object.assign(state, updates);
      try { this.store.save(); } catch {
        Object.assign(state, before);
        return { ok: false, error: '本期课表保存失败，已保留原记录' };
      }
      view.saved = true;
      return { ok: true, count: rows.length };
    } catch {
      return { ok: false, error: '本期课表读取失败，请核对选课系统页面后重试' };
    } finally {
      const sourcePage = view.sourcePage;
      const newIframes = sourcePage
        ? sourcePage.frames().filter(item => item !== sourcePage.mainFrame() && !view.beforeFrames.has(item) &&
          (isSelectionTimetable(item) || item === view.targetFrame))
        : [];
      const keepIframe = view.saved ? view.targetFrame : null;
      if (view.saved) {
        if (this.lastTimetableIframe) newIframes.push(this.lastTimetableIframe);
        this.lastTimetableIframe = newIframes.includes(keepIframe) ? keepIframe : null;
      }
      for (const item of newIframes) {
        if (item !== keepIframe) await removeTimetableIframe(item, item === view.targetFrame);
      }
      const obsolete = view.saved ? (view.previous || []) : [view.popup];
      for (const item of obsolete) {
        if (!item || item.isClosed() || (view.saved && item === view.page)) continue;
        if (!view.saved || isSelectionTimetable(item) || item.url() === 'about:blank') await item.close().catch(() => {});
      }
      this.readingTimetable = false;
    }
  }

  async syncSelectedCourses(batchCode, teachingClassType = '') {
    const state = this.store.state;
    const run = this.runSeq;
    const profile = this.activeProfileInfo();
    const accountId = profile?.accountId;
    if (this.browserActive && !await this.enterSelectionForRead()) return { ok: false, error: '选课系统暂未就绪，请稍后重试' };
    const isCurrent = () => this.browserActive && run === this.runSeq && this.store.state === state &&
      this.activeProfileInfo() === profile && profile?.accountId === accountId;
    if (!isCurrent()) return { ok: false, error: '请点击“登录”并使用当前档案对应的账号' };
    const identity = await this.identityGate('sync');
    if (!isCurrent()) return { ok: false, error: '请点击“登录”并使用当前档案对应的账号' };
    if (!identity.ok) return identity;
    const order = ++this.selectionReadSeq;
    // 手动查询和跨来源替换覆盖整个批次，同来源替换只核对指定来源。
    const sources = [];
    const batch = new Map();
    for (const type of teachingClassType ? [teachingClassType] : ['', 'XGXK']) {
      const query = { batchCode, teachingClassType: type };
      const source = resultSource(query);
      const result = await this.queryCourseResults(query);
      if (!isCurrent()) return { ok: false, error: '档案或登录身份已变化，请重新同步' };
      const ok = result?.ok === true && result.complete === true && Array.isArray(result.rows);
      const rows = ok ? result.rows.filter(row => row.batchCode === batchCode) : [];
      sources.push({ source, ok, count: rows.length });
      for (const row of rows) {
        const key = selectionKey(row);
        if (!batch.has(key)) batch.set(key, { ...row, source });
      }
      if (result?.auth || result?.code === '429') break;
    }
    const identityAfter = await this.identityGate('sync-after-query');
    if (!isCurrent()) return { ok: false, error: '档案或登录身份已变化，请重新同步' };
    if (!identityAfter.ok) return identityAfter;
    const replacedSources = new Set(sources.filter(item => item.ok).map(item => item.source));
    if (!replacedSources.size) return { ok: false, error: '已选结果读取不完整，请稍后重试' };
    const { synced, sourceOrders, verified } = this.selectionSession();
    const sourceKeys = [...replacedSources].map(source => batchCode + '|' + source);
    if (sourceKeys.some(key => sourceOrders.get(key) > order)) {
      return { ok: false, error: '该批次已有更新的同步结果' };
    }
    const completeAll = replacedSources.size === 2;
    const rows = [...batch.values()];
    const previous = state.timetableSelectedCourses;
    const previousAccount = state.timetableAccountId;
    const previousBatches = Array.isArray(state.timetableSyncedBatches) ? [...state.timetableSyncedBatches] : [];
    // 归属当前学号的批次（切学号后这里就是空），必须在下面改写 timetableAccountId 之前取。
    const currentBatches = this.timetableSyncedBatches(state);
    const newer = [...verified.values()].filter(entry => entry.row.batchCode === batchCode && entry.order > order);
    for (const { row } of newer) batch.set(selectionKey(row), row);
    // 按来源替换：两端都成功时整批替换；只有一端成功时只替换该来源的行，另一端（含旧数据）保留。
    const keepOld = row => {
      if ((row.batchCode || '') !== batchCode) return true;
      return !completeAll && !replacedSources.has(row.source) && !batch.has(selectionKey(row));
    };
    state.timetableSelectedCourses = this.timetableRows(state).filter(keepOld).concat([...batch.values()]);
    const previousTerm = state.timetableCompleteTerm;
    if (previousAccount !== profile.accountId) state.timetableCompleteTerm = '';
    state.timetableAccountId = profile.accountId;
    // 两端都读全才记录完整同步，重开后据此排除旧目录的已选标记。
    state.timetableSyncedBatches = completeAll ? [...new Set([...currentBatches, batchCode])].filter(Boolean) : currentBatches;
    try { this.store.save(); } catch (error) {
      state.timetableSelectedCourses = previous;
      state.timetableAccountId = previousAccount;
      state.timetableCompleteTerm = previousTerm;
      state.timetableSyncedBatches = previousBatches;
      throw error;
    }
    for (const key of sourceKeys) sourceOrders.set(key, order);
    if (completeAll) synced.add(batchCode);
    for (const [key, entry] of verified) {
      if (entry.order < order && !keepOld(entry.row)) verified.delete(key);
    }
    this.knownSelectedRows = this.knownSelectedRows.filter(keepOld).concat(rows);
    const current = this.publicState();
    this.emit('state', current);
    const credits = new Map();
    for (const row of current.selectedCourses) {
      if (row.batchCode !== batchCode) continue;
      const key = row.courseNumber || row.teachingClassId;
      const value = Number(row.credit);
      if (!credits.has(key)) credits.set(key, null);
      if (String(row.credit ?? '').trim() && Number.isFinite(value) && value >= 0) credits.set(key, value);
    }
    const values = [...credits.values()];
    const total = values.reduce((sum, credit) => sum + (credit ?? 0), 0);
    const failed = sources.find(item => !item.ok);
    const failedLabel = failed?.source === 'publicCourseResult' ? '通选课' : '专业课';
    return { ok: true, count: credits.size, credits: Number(total.toFixed(2)), unknown: values.filter(value => value === null).length,
      complete: completeAll, sources, partialNote: failed ? failedLabel + '读取不完整，已保留该来源旧记录，请稍后重试' : '' };
  }

  async checkIdleSession() {
    if (this.store.state.settings.keepAlive !== true || this.now() < this.nextSessionCheckAt) return;
    const run = this.runSeq;
    this.nextSessionCheckAt = this.now() + 60_000;
    if (!this.browserActive || this.runtime.page === 'cas') return;
    const result = await this.readCatalogContext();
    if (!this.browserActive || run !== this.runSeq) return;
    if (result.auth) {
      this.markSelectionUnavailable('等待期间登录失效');
      this.updateRuntime({ login: 'manual', diagnostic: makeDiagnostic('auth_manual') });
      this.resumeLoop?.();
    } else if (Math.abs(result.context?.clockOffsetMs) >= 5000) {
      this.setDiagnostic('clock_skew', '学校时间与本机相差约 ' + Math.round(Math.abs(result.context.clockOffsetMs) / 1000) + ' 秒');
    }
  }

  async readCatalog({ batchCode = '', batchName = '', teachingClassType = '', campus = '', term = '' } = {}) {
    const run = this.runSeq;
    const { frame, ...failure } = await this.catalogFrame();
    if (!frame) return { ok: false, ...failure };
    const stale = () => !this.browserActive || run !== this.runSeq || frame.isDetached?.();
    const changed = { ok: false, stage: 'frame', error: '任务或选课页面已变化，请刷新批次' };
    if (stale()) return changed;
    const round = await frame.evaluate(selectCatalogRound, { batchCode, batchName }).catch(() => null);
    if (!round || stale()) return changed;
    if (!round.ok) return { ...round, stage: 'round' };
    // 分页参数统一取自 catalog-reader 的模块常量，页内不再有第二份硬编码。
    const options = { pathPrefix: CATALOG_PATH, batchCode, teachingClassType, campus, term,
      pageSize: CatalogReader.PAGE_SIZE, maxPages: CatalogReader.MAX_PAGES, concurrency: CatalogReader.CONCURRENCY };
    const raw = await frame.evaluate(CatalogReader.fetchCatalogPagesInPage, options).catch(() => null);
    if (!raw || stale()) return changed;
    if (!raw.ok) return { ...raw, stage: raw.stage || 'query', error: raw.error || '读取选课系统课程列表失败' };
    return CatalogReader.buildCatalogFromPages(raw);
  }

  traceGrab(course, event, details = {}) {
    if (this.modeOf(course) !== 'grab' || this.isDryRun(course)) return;
    const result = traceGrab(this.store.runtimeDir, course, event, details);
    if (result.receipt && !result.receipt.written && !this.receiptWarning) {
      this.receiptWarning = true;
      this.log('warn', '12 月 29 日抢课回执写入失败，请检查运行目录权限和日志大小');
    }
    if (['size-limit', 'io-error'].includes(result.reason) && !this.traceWarning) {
      this.traceWarning = true;
      this.log('warn', '12 月 29 日抢课时间线写入失败，请检查运行目录权限和日志大小');
    }
  }

  async queryExactSelection(course) {
    // 以查询发起顺序比较，避免慢查询覆盖后发的完整同步（包括退课后的空结果）。
    const selectionOrder = ++this.selectionReadSeq;
    const res = await this.queryCourseResults(course);
    const rows = Array.isArray(res) ? res : res?.rows;
    const match = this.findExactResultRow(course, Array.isArray(rows) ? rows : []);
    const complete = Array.isArray(res) || (res?.ok === true && res.complete !== false && Array.isArray(rows));
    return { res, complete, row: match ? { ...match, selectionOrder } : null };
  }

  async verifyCourseResult(course, { timeoutMs = this.verifyTimeoutMs, pollMs = this.verifyPollMs, runToken, stateRef, modeToken, requireFinalRead = false } = {}) {
    const deadline = this.now() + Math.max(0, timeoutMs);
    const stopped = () => (runToken !== undefined && runToken !== this.runSeq)
      || (stateRef && this.store.state !== stateRef)
      || (modeToken && !this.modeTokenValid(modeToken))
      || !this.findStoredTask(course);
    while (true) {
      if (stopped()) return { verified: false, stopped: true };
      if (this.grabPausedUntil > this.now()) return { verified: false, lastQueryComplete: false };
      const queryStart = this.now();
      const { res, row, complete: lastQueryComplete } = await this.queryExactSelection(course);
      if (stopped()) return { verified: false, stopped: true };
      this.traceGrab(course, 'verify', { complete: lastQueryComplete, matched: !!row, elapsedMs: this.now() - queryStart });
      if (row) return { verified: true, row };
      if (res?.auth) return { verified: false, auth: true };
      if (res?.code === '429') return { verified: false, lastQueryComplete: false };
      const remainingMs = deadline - this.now();
      if (remainingMs <= 0) {
        // 慢查询可能返回宽限期开始时的快照，补发前再查一次。
        if (requireFinalRead && queryStart < deadline && lastQueryComplete) continue;
        return { verified: false, stopped: false, lastQueryComplete };
      }
      await this.sleep(Math.min(Math.max(10, pollMs), remainingMs));
    }
  }

  recordPendingVerification(course, reason, message, stateRef, { queueFinished = false } = {}) {
    const payload = {
      queueFinished,
      reason: String(reason || '提交结果待核验'),
      message: String(message || reason || '结果待核验'),
      updatedAt: nowIso(),
      teachingClassId: course.teachingClassId || '',
      testTeachingClassId: course.testTeachingClassId || '',
      term: course.term || '',
      batchCode: course.batchCode || '',
      attempts: Number(course.attempts) || 0,
    };
    if (stateRef && this.store.state !== stateRef) {
      this.lateResults.push({ profileId: stateRef.profileId || null, courseId: course.id, ...payload });
      if (this.lateResults.length > 100) this.lateResults.shift();
      return false;
    }
    const stored = this.findStoredTask(course);
    if (stored !== course) return false;
    this.traceGrab(course, 'pending');
    delete stored.verifyBeforeRetry;
    stored.submissionInFlight = false;
    if (stored.status !== 'paused') stored.status = 'pending-verification';
    stored.pendingVerification = payload;
    stored.nextCheckAt = Math.max(this.now() + this.pendingRecheckMs, this.grabPausedUntil);
    stored.lastResult = { ...(stored.lastResult || {}), checkedAt: nowIso(), message: stored.pendingVerification.message, verificationOnly: true };
    const diagnostic = makeDiagnostic('pending_verification', stored.pendingVerification.message);
    stored.lastResult.diagnostic = diagnostic;
    this.persistAndEmit();
    this.updateRuntime({ diagnostic });
    this.log('warn', `${stored.courseNumber}：${stored.pendingVerification.message}`);
    return true;
  }

  async verifyTaskNow(taskId) {
    const stored = (this.store.state.courses || []).find(item => item.id === taskId);
    if (!stored || (stored.submissionInFlight && !stored.pendingVerification)) return false;
    if (stored.verifyBeforeRetry && !this.schedulerBusy) {
      this.recordPendingVerification(stored, '上次提交未确认', '已转入只读核验', this.store.state);
    }
    if (!stored.pendingVerification && stored.status !== 'pending-verification') return false;
    await this.recheckPendingCourse(stored, this.store.state);
    return true;
  }

  clearPendingVerification(taskId) {
    const stored = (this.store.state.courses || []).find(item => item.id === taskId);
    if (!stored) return false;
    delete stored.pendingVerification;
    delete stored.verifyBeforeRetry;
    delete stored.needsVerification;
    delete stored.needsVerificationReason;
    delete stored.creditPending;
    delete stored.pausedFromStatus;
    stored.submissionInFlight = false;
    if (stored.status === 'pending-verification' || stored.status === 'paused') {
      stored.status = 'queued';
      stored.nextCheckAt = this.now();
    }
    this.persistAndEmit();
    return true;
  }

  async recheckPendingCourse(course, stateRef, modeToken = null) {
    const stored = this.findStoredTask(course);
    if (!stored) return;
    if (modeToken && !this.modeTokenValid(modeToken)) return;
    stored.status = 'pending-verification';
    const runToken = this.runSeq;
    await this.sessionIdentityMatchesProfile('after-submit');
    const check = await this.verifyCourseResult(stored, { timeoutMs: 0, runToken, stateRef, modeToken });
    if (runToken !== this.runSeq) return;
    if (check.stopped || stateRef !== this.store.state || !this.findStoredTask(stored) || (modeToken && !this.modeTokenValid(modeToken))) return;
    if (check.verified) {
      const replaced = !!stored.replacement?.original && stored.replacement.originalWithdrawn === true;
      this.completeCourse(stored, {
        credit: check.row.credit,
        courseName: check.row.courseName || stored.courseName || '',
        teachingClassId: stored.teachingClassId,
        teacher: check.row.teacher || stored.teacher || '',
        testTeachingClassId: stored.testTeachingClassId || '',
      }, !replaced, check.row, replaced);
      return;
    }
    const target = this.findStoredTask(stored);
    if (!target) return;
    target.nextCheckAt = Math.max(this.now() + this.pendingRecheckMs, this.grabPausedUntil);
    target.lastResult = {
      ...(target.lastResult || {}),
      checkedAt: nowIso(),
      message: target.pendingVerification?.message || '待核验：暂未查到精确选课结果，未重发',
      diagnostic: makeDiagnostic('pending_verification', target.pendingVerification?.reason || ''),
    };
    this.persistAndEmit();
  }

  scheduleBoundedRetry(course, { status = 'retry-wait', reasonText = '暂时未受理', retryAfterMs = 0, baseOverrideMs, businessWindowRetry = false, verifiedMiss = false, verifyBeforeRetry = false } = {}) {
    // 重试耗尽或截止时，迟到的选课结果仍需核验并预留其学分。
    if (verifiedMiss || verifyBeforeRetry) course.verifyBeforeRetry = true;
    const s = this.store.state.settings || {};
    const maxAttempts = this.maxAttemptsFor(course);
    const deadline = this.batchDeadlineMs(course);
    if (Number.isFinite(deadline) && this.now() >= deadline) {
      course.status = 'deadline';
      course.nextCheckAt = this.now() + 86_400_000;
      course.businessWindowRetry = false;
      course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message: '已超过批次截止时间，停止提交', diagnostic: makeDiagnostic('deadline_reached', reasonText) };
      this.persistAndEmit();
      return 'deadline';
    }
    if (!businessWindowRetry && (Number(course.attempts) || 0) >= maxAttempts) {
      course.status = 'max-attempts';
      course.nextCheckAt = this.now() + 86_400_000;
      course.businessWindowRetry = false;
      course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message: `已达尝试上限 ${maxAttempts} 次，停止重试（最后结果：${reasonText}）`, diagnostic: makeDiagnostic('max_attempts', reasonText) };
      this.persistAndEmit();
      return 'max-attempts';
    }
    let baseBackoffMs = baseOverrideMs || s.baseBackoffMs || 1000;
    let maxBackoffMs = s.maxBackoffMs || 15_000;
    if (businessWindowRetry) {
      const opening = CourseRules.parseBeijingTime(course.beginTime) || Date.parse(course.startAt);
      const earlyGrab = this.modeOf(course) === 'grab' && this.now() < opening + 3 * 60_000;
      baseBackoffMs = Math.max(500, baseBackoffMs);
      maxBackoffMs = Math.min(maxBackoffMs, earlyGrab ? 3_000 : 10_000);
    }
    const waitMs = CourseRules.computeBackoffMs(Number(course.attempts) || 1, {
      baseBackoffMs, maxBackoffMs, retryAfterMs,
    });
    this.traceGrab(course, 'retry-wait', { waitMs, kind: verifiedMiss ? 'verified_miss' : status });
    course.status = status;
    course.businessWindowRetry = Boolean(businessWindowRetry);
    course.nextCheckAt = this.now() + Math.round(waitMs);
    const code = verifiedMiss ? 'site_network' : (verifyBeforeRetry ? 'site_rejected' : (status === 'retry-wait' ? 'rate_limited' : 'course_full'));
    course.lastResult = {
      ...(course.lastResult || {}),
      checkedAt: nowIso(),
      message: `${reasonText}（${Math.round(waitMs)}ms 退避后第 ${(Number(course.attempts) || 0) + 1} 次尝试）`,
      diagnostic: makeDiagnostic(status === 'retry-wait' && /频繁|限流/.test(reasonText) ? 'rate_limited' : code, reasonText),
    };
    this.persistAndEmit();
    return status;
  }

  findBrowser() {
    const preferred = findDefaultChromiumBrowser();
    if (preferred) return preferred;
    const candidates = [
      [process.env.PLAYWRIGHT_BROWSER, '自定义浏览器', '环境变量'],
      ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'Microsoft Edge', '自动回退'],
      ['C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'Microsoft Edge', '自动回退'],
      ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'Google Chrome', '自动回退'],
      [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'), 'Google Chrome', '自动回退'],
      [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), 'Brave', '自动回退'],
    ];
    candidates.push([chromium.executablePath(), 'Chromium', 'Playwright']);
    const found = candidates.find(([candidate]) => candidate && fs.existsSync(candidate));
    return found ? { executablePath: found[0], label: found[1], source: found[2] } : null;
  }

  async accessDeniedText() {
    const pages = this.context?.pages() || (this.page ? [this.page] : []);
    for (const candidate of pages) {
      if (candidate.isClosed() || academicPages.has(candidate)) continue;
      if (isLoginGuideUrl(candidate.url())) continue;
      for (const frame of candidate.frames()) {
        const text = await frame.locator('body').innerText({ timeout: 600 }).catch(() => '');
        if (!isAccessDeniedMessage(text)) continue;
        const normalized = text.replace(/\s+/g, ' ').trim();
        const marker = normalized.search(/未获得|无权|没有权限|未授权/);
        return normalized.slice(Math.max(0, marker - 40), marker + 180);
      }
    }
    return '';
  }

  haltForAccessDenied(detail) {
    this.running = false;
    this.keepBrowserOpen = false;
    this.runningModes.clear();
    this.markSelectionUnavailable('学校拒绝当前账号访问');
    const diagnostic = makeDiagnostic('access_denied', detail);
    this.updateRuntime({
      running: false,
      ...this.runningModesPatch(),
      login: 'denied',
      page: 'access-denied',
      currentCourseId: null,
      message: diagnostic.title,
      diagnostic,
    });
    this.log('error', diagnostic.title, { detail });
    this.beep(5);
    this.notify('选课系统未授权', '学校系统拒绝当前账号访问，请核对选课批次或联系教务部门。');
  }

  clearBrowserSessionRestore(profileDir = this.activeProfileDir()) {
    const roots = [profileDir, path.join(profileDir, 'Default')];
    const legacyNames = ['Current Session', 'Current Tabs', 'Last Session', 'Last Tabs'];
    let removed = 0;
    for (const root of roots) {
      for (const name of legacyNames) {
        try {
          fs.unlinkSync(path.join(root, name));
          removed++;
        } catch (error) {
          if (error.code !== 'ENOENT' && error.code !== 'EPERM' && error.code !== 'EBUSY') {
            this.log('warn', `无法清理 Edge 标签恢复文件: ${error.message}`);
          }
        }
      }
      const sessionsDir = path.join(root, 'Sessions');
      let entries = [];
      try { entries = fs.readdirSync(sessionsDir); } catch (error) {
        if (error.code !== 'ENOENT') this.log('warn', `无法读取 Edge 标签恢复目录: ${error.message}`);
      }
      for (const name of entries.filter(value => /^(Session|Tabs)_/i.test(value))) {
        try {
          fs.unlinkSync(path.join(sessionsDir, name));
          removed++;
        } catch (error) {
          if (error.code !== 'ENOENT' && error.code !== 'EPERM' && error.code !== 'EBUSY') {
            this.log('warn', `无法清理 Edge 标签恢复文件: ${error.message}`);
          }
        }
      }
    }
    return removed;
  }

  async keepOnlyPage(preferred, reason = '') {
    if (!this.context || !preferred || preferred.isClosed()) return false;
    if (this.page && this.page !== preferred) this.markSelectionUnavailable('选课页面已切换');
    const pages = this.context.pages();
    const extras = pages.filter(candidate => candidate !== preferred && !candidate.isClosed() && !academicPages.has(candidate));
    for (const candidate of extras) {
      await candidate.close({ runBeforeUnload: false }).catch(() => {});
    }
    if (preferred.isClosed()) return false;
    this.page = preferred;
    this.page.setDefaultTimeout(DEFAULT_TIMEOUT);
    this.updateRuntime({ browserTabs: this.context.pages().filter(candidate => !candidate.isClosed()).length });
    if (extras.length) this.log('info', `已清理 ${extras.length} 个旧页面，只保留当前选课页面`, { reason });
    return true;
  }

  async ensureBrowser() {
    if (this.context && this.page && !this.page.isClosed()) return;
    await this.ensureContext();
    if (!this.context || !this.browserActive) return;
    if (!this.page || this.page.isClosed()) this.page = await this.context.newPage();
    if (this.running || this.loginTarget) return;
    await this.page.goto(LOGIN_URL, { waitUntil: 'commit', timeout: 30_000 }).catch(error => {
      this.log('warn', '首次打开入口失败，稍后重试');
      this.setDiagnostic('site_network', error.message);
    });
  }

  async ensureContext() {
    if (this.launchingBrowser) return this.launchingBrowser;
    if (this.context) return;
    this.launchingBrowser = this.launchBrowser();
    try { await this.launchingBrowser; }
    finally { this.launchingBrowser = null; }
  }

  async launchBrowser() {
    const profile = this.store.profile;
    const browser = this.findBrowser();
    if (!browser) throw Object.assign(new Error('未找到 Edge、Chrome 或 Playwright Chromium'), { code: 'browser_missing' });
    const { executablePath } = browser;
    const portal = this.portalConfig();
    const activeProfileDir = this.activeProfileDir();
    fs.mkdirSync(activeProfileDir, { recursive: true });
    this.clearBrowserSessionRestore();
    const launchedContext = await chromium.launchPersistentContext(activeProfileDir, {
      executablePath,
      headless: false,
      chromiumSandbox: true,
      viewport: null,
      args: [
        '--start-maximized',
        '--proxy-bypass-list=<-loopback>;*.jnu.edu.cn;jnu.edu.cn',
      ],
    });
    if (this.store.profile !== profile || !this.browserActive || this.stoppingBrowser) {
      await launchedContext.close();
      return;
    }
    this.context = launchedContext;
    this.nextSessionCheckAt = 0;
    const watchdog = setInterval(() => {
      if (this.context !== launchedContext || this.running) return;
      if (!this.browserActive || this.runtime.login === 'ok') this.checkIdleSession().catch(() => {});
    }, 60_000);
    watchdog.unref();
    launchedContext.once('close', () => {
      clearInterval(watchdog);
      if (this.context !== launchedContext) return;
      this.context = null;
      this.page = null;
      this.grabWarmups.clear();
      this.entryWarmupAttempts.clear();
      this.selectionReady = false;
      this.clearBrowserSessionRestore(activeProfileDir);
      setTimeout(() => this.clearBrowserSessionRestore(activeProfileDir), 750);
      if (!this.browserActive) {
        this.updateRuntime({ browser: 'closed', browserTabs: 0, login: 'unknown', message: '受控浏览器已关闭' });
        return;
      }
      this.running = false;
      this.keepBrowserOpen = false;
      this.resumeLoop?.();
      this.runningModes.clear();
      this.log('info', '检测到受控浏览器已关闭，任务自动停止');
      this.updateRuntime({
        running: false,
        ...this.runningModesPatch(),
        browser: 'closed',
        browserTabs: 0,
        login: 'unknown',
        page: 'unknown',
        currentCourseId: null,
        message: '受控浏览器已关闭，任务已停止',
        diagnostic: makeDiagnostic('stopped_by_browser'),
      });
    });
    // 持久 Profile 可能恢复上次关闭时的标签。始终新建一个干净页面并关闭全部恢复页。
    const freshPage = await this.context.newPage();
    await this.keepOnlyPage(freshPage, '浏览器启动清理');
    this.context.on('page', candidate => {
      candidate.setDefaultTimeout(DEFAULT_TIMEOUT);
      candidate.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => null).then(async () => {
        if (this.context !== launchedContext || candidate.isClosed() || academicPages.has(candidate)) return;
        const url = candidate.url();
        if (url.startsWith(academicHome) || academicPages.has(await candidate.opener())) {
          academicPages.add(candidate);
          return;
        }
        if (!this.browserActive) return;
        if (isLoginGuideUrl(url)) {
          this.log('info', '统一认证打开了登录指南页，已关闭指南并保留身份验证页');
          await candidate.close({ runBeforeUnload: false }).catch(() => {});
          this.updateRuntime({ browserTabs: this.context?.pages().filter(page => !page.isClosed()).length || 0 });
          return;
        }
        // 统一认证也可能在新标签打开。只有适配器确认是已支持的选课页面后才替换主页面，
        // 避免按“最新标签”误关真正的身份验证页面。
        const selectionPage = await this.portalAdapter().detectSelectionPage(candidate);
        if (!this.browserActive || this.context !== launchedContext || candidate.isClosed() || academicPages.has(candidate)) return;
        if (selectionPage) {
          await this.keepOnlyPage(candidate, '网站打开选课页面');
          return;
        }
        try {
          const hostname = new URL(candidate.url()).hostname;
          if (hostname === 'jnu.edu.cn' || hostname.endsWith('.jnu.edu.cn')) {
            await this.keepOnlyPage(candidate, '进入统一认证');
            return;
          }
        } catch (_) {}
        this.updateRuntime({ browserTabs: this.context.pages().filter(page => !page.isClosed()).length });
      }).catch(() => {});
    });
    // 教务目标（成绩/学业）各有自己的入口；选课目标仍走门户。
    const academicStart = academicTargets[this.loginTarget];
    const startUrl = this.running || this.loginTarget === 'selection' ? portal.startUrl : academicStart || LOGIN_URL;
    this.log('info', `使用${browser.source}：${browser.label}`, { executablePath, startUrl });
    this.updateRuntime({ browser: 'open', browserName: browser.label, portal: portal.id, portalLabel: portal.label, browserTabs: 1, message: `${browser.label} 已打开` });
  }

  async adoptStandardSelectionPage(preferredPage = null) {
    const pages = preferredPage ? [preferredPage] : (this.context ? this.context.pages().slice().reverse() : []);
    for (const candidate of pages) {
      if (candidate.isClosed() || academicPages.has(candidate)) continue;
      let hasApp = false;
      for (const frame of candidate.frames()) {
        hasApp = (await frame.locator(SELECTION_CONTROLS).count().catch(() => 0)) > 0;
        if (hasApp) break;
      }
      if (hasApp) {
        await this.keepOnlyPage(candidate, '进入选课系统');
        return true;
      }
    }
    return false;
  }

  async clickFirstVisible(builders, timeout = 800) {
    for (const frame of this.page.frames()) {
      for (const build of builders) {
        const target = build(frame).first();
        if (await target.isVisible({ timeout }).catch(() => false)) {
          await target.click({ timeout: DEFAULT_TIMEOUT });
          return true;
        }
      }
    }
    return false;
  }

  async isSelectionApp() {
    return this.portalAdapter().detectSelectionPage();
  }

  markSelectionUnavailable(reason = '') {
    const hadState = this.selectionReady || this.grabWarmups.size > 0;
    this.selectionReady = false;
    this.grabWarmups.clear();
    this.entryWarmupAttempts.clear();
    if (hadState && reason) this.log('info', `选课会话需要重新建立: ${reason}`);
  }

  markSelectionReady(reason = '') {
    if (this.selectionReady) return false;
    this.selectionReady = true;
    this.selectionGeneration += 1;
    this.grabWarmups.clear();
    this.entryWarmupAttempts.clear();
    this.log('success', `已进入选课系统，会话代次 ${this.selectionGeneration}`, { reason });
    return true;
  }

  async waitForCas() {
    const run = this.runSeq;
    const current = () => this.browserActive && this.runSeq === run && this.page && !this.page.isClosed();
    if (!current()) return false;
    if (!isAcademicLogin(this.page.url())) {
      await this.page.goto(LOGIN_URL, { waitUntil: 'commit', timeout: 15000 }).catch(() => {});
    }
    this.updateRuntime({ login: 'manual', page: 'cas', message: '请在浏览器中完成统一认证', diagnostic: makeDiagnostic('auth_manual') });
    while (current() && !this.running && !this.loginTarget) {
      const ready = await this.page.evaluate(browserCasSucceeded).catch(() => false);
      if (ready && current()) {
        this.updateRuntime({ login: 'ok', page: 'cas', message: '统一认证成功', diagnostic: makeDiagnostic('ready') });
        return true;
      }
      await this.sleep(500);
    }
    return false;
  }

  async waitForAcademicLogin(target) {
    // 教务页可能被学校开在新标签：页面引用保持可变，切页后仍能正确判断是否还在等待。
    let page = this.page;
    const run = this.runSeq;
    const current = () => this.browserActive && this.runSeq === run && this.page === page && !page.isClosed() && !this.running;
    const loginDeadline = Date.now() + (this.academicLoginTimeoutMs || 120_000);
    academicPages.add(page);
    this.updateRuntime({ login: 'manual', page: 'cas', message: '请在浏览器中完成统一认证，完成后自动读取' });
    await page.goto(target, { waitUntil: 'commit', timeout: 30000 }).catch(() => {});
    const entry = target.split('#')[0];
    let redirected = false;
    while (current() && Date.now() < loginDeadline) {
      // 部分统一认证流程登录后停在成功页或教务首页，补跳一次原业务入口。
      const url = page.url();
      if (!redirected && (isAcademicLogin(url) || (url.startsWith(academicHome) && !url.startsWith(entry)))) {
        const signedIn = isAcademicLogin(url) ? await page.evaluate(browserCasSucceeded).catch(() => false) : true;
        if (signedIn && current()) {
          redirected = true;
          await page.goto(target, { waitUntil: 'commit', timeout: 30000 }).catch(() => {});
          continue;
        }
      }
      const ready = await page.evaluate(expected => {
        if (location.origin + location.pathname !== expected) return false;
        if ([...document.querySelectorAll('input[type=password]')].some(field => field.getClientRects().length)) return false;
        return Boolean(window.CURRENT_PYFACX_USERID || window.pageMeta?.params?.USERID || window.pageMeta?.params?.XH ||
          document.querySelector('table, .bh-tab, #emap-container, [id^="emap"]') || /更改学期|我的课表/.test(document.body?.innerText));
      }, entry).catch(() => false);
      if (ready && current()) {
        this.updateRuntime({ login: 'ok', page: 'cas', message: '已进入教务系统', diagnostic: makeDiagnostic('ready') });
        return true;
      }
      await this.sleep(500);
    }
    return false;
  }

  async recoverLogin(forRead = false) {
    if (!forRead && this.enteringSelection) return this.enteringSelection;
    const portal = this.portalConfig();
    const initialDenied = await this.accessDeniedText();
    if (initialDenied) {
      this.haltForAccessDenied(initialDenied);
      return false;
    }
    if (await this.isSelectionApp()) {
      this.markSelectionReady('检测到有效选课页面');
      this.updateRuntime({ login: 'ok', page: 'selection', diagnostic: makeDiagnostic('ready') });
      return true;
    }

    if (!forRead && !this.running && this.runtime.login !== 'ok') {
      if (!this.loginTarget && await this.waitForCas()) return true;
      if (!this.browserActive) return false;
      const target = academicTargets[this.loginTarget];
      if (!this.running && target && await this.waitForAcademicLogin(target)) return true;
    }
    if (!forRead && !this.running && this.loginTarget !== 'selection') return this.runtime.login === 'ok';
    if (academicPages.has(this.page)) this.page = await this.context.newPage();
    const run = this.runSeq;
    this.markSelectionUnavailable('未检测到有效选课页面');
    if (!forRead) this.updateRuntime({ login: 'recovering', message: '正在进入选课系统', diagnostic: makeDiagnostic('auth_recovering') });
    // 页面外壳可能仍停留在选课域名，但后台 Session 已失效；必须重新打开入口，
    // 不能只根据 URL 前缀判断仍处于有效系统。
    const current = () => this.browserActive && run === this.runSeq;
    const openPortal = async () => {
      await this.page.goto(portal.startUrl, { waitUntil: 'domcontentloaded', timeout: forRead ? 10000 : 30000 }).catch(() => {});
      if (!current() || !this.page.url().startsWith(portal.startUrl)) return;
      await this.clickFirstVisible([
        frame => frame.getByRole('button', { name: LOGIN_ENTRY_NAME }),
        frame => frame.getByRole('link', { name: LOGIN_ENTRY_NAME }),
        frame => frame.getByText(LOGIN_ENTRY_NAME),
      ]).catch(() => false);
    };
    await openPortal();

    const deadline = Date.now() + (forRead ? 10000 : 30 * 60_000);
    let announcedManual = false;
    let redirected = false;
    while (current() && Date.now() < deadline) {
      const denied = await this.accessDeniedText();
      if (denied) {
        if (forRead) return false;
        this.haltForAccessDenied(denied);
        return false;
      }
      if (!redirected && isAcademicLogin(this.page.url()) && await this.page.evaluate(browserCasSucceeded).catch(() => false)) {
        if (!current()) return false;
        redirected = true;
        await openPortal();
        continue;
      }
      if (await this.enterSelectionIfNeeded()) {
        this.markSelectionReady('登录或开始选课后进入');
        this.updateRuntime({ login: 'ok', page: 'selection', message: '已进入选课系统', diagnostic: makeDiagnostic('ready') });
        this.log('success', '登录状态已恢复');
        return true;
      }
      if (!forRead && !announcedManual) {
        announcedManual = true;
        this.updateRuntime({ login: 'manual', message: '请在浏览器中完成人工登录', diagnostic: makeDiagnostic('auth_manual') });
        this.log('warn', '需要人工登录、验证码或统一认证；完成后将自动继续');
        this.beep(8);
        this.notify('需要人工认证', '请在受控浏览器窗口完成登录、验证码或短信验证。');
      }
      await sleep(2_000);
    }
    return false;
  }

  async maintainGrabReadiness(courses) {
    const now = Date.now();
    const futureGrab = courses.filter(course =>
      this.modeOf(course) === 'grab' && !course.securedWatch && course.startAt && new Date(course.startAt).getTime() > now,
    );
    const waitingGrab = futureGrab.length > 0;
    if (!waitingGrab || Date.now() - this.lastGrabReadinessRefreshAt < GRAB_READINESS_REFRESH_MS) return;
    const finalWindowStarted = futureGrab.some(course =>
      new Date(course.startAt).getTime() - now <= GRAB_WARMUP_LEAD_MS,
    );
    if (finalWindowStarted) {
      if (!await this.isSelectionApp()) {
        this.markSelectionUnavailable('抢课待机时页面失效');
        this.updateRuntime({ login: 'unknown' });
        await this.recoverLogin();
      }
      return;
    }
    this.lastGrabReadinessRefreshAt = Date.now();
    this.updateRuntime({ message: '抢课待机：正在验证登录状态' });

    if (!await this.isSelectionApp()) {
      this.markSelectionUnavailable('抢课待机检查时页面失效');
      this.updateRuntime({ login: 'unknown' });
      await this.recoverLogin();
      return;
    }

    await this.page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    await sleep(700);
    if (!await this.isSelectionApp()) {
      this.log('warn', '抢课待机检测到 Session 失效，正在自动恢复');
      this.markSelectionUnavailable('刷新后 Session 失效');
      this.updateRuntime({ login: 'unknown' });
      await this.recoverLogin();
      return;
    }
    this.updateRuntime({ login: 'ok', page: 'selection', message: '抢课待机：登录状态正常', diagnostic: makeDiagnostic('ready', '抢课待机检查通过。') });
  }

  async enterSelectionIfNeeded() {
    return this.portalAdapter().enterSelectionIfNeeded();
  }

  async enterStandardSelectionIfNeeded() {
    if (await this.adoptStandardSelectionPage()) return true;
    const clicked = await this.clickFirstVisible([
      frame => frame.locator('#changeCampus'),
      frame => frame.getByRole('button', { name: /^(开始选课|进入选课|进入选课系统|开始选择)$/ }),
      frame => frame.getByRole('link', { name: /^(开始选课|进入选课|进入选课系统|开始选择)$/ }),
      frame => frame.getByText(/^(开始选课|进入选课|进入选课系统|开始选择)$/),
    ]).catch(() => false);
    if (!clicked) return false;
    this.log('info', '已点击开始选课，等待选课页面');
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (await this.adoptStandardSelectionPage()) return true;
      await sleep(500);
    }
    return false;
  }

  async gotoAllCourses() {
    if (await this.page.locator('#cvSplitSchoolCourse:visible').count().catch(() => 0)) {
      this.updateRuntime({ page: 'all-courses' });
      return 'split';
    }
    if (await this.page.locator('#cvSchoolCourse:visible').count().catch(() => 0)) {
      this.updateRuntime({ page: 'all-courses' });
      return 'school';
    }
    await this.clickFirstVisible([
      frame => frame.locator('#aSplitSchoolCourse'),
      frame => frame.getByRole('link', { name: /^全校课程$/ }),
      frame => frame.getByText(/^全校课程$/),
    ], 1_000);
    await sleep(1_500);
    if (await this.page.locator('#cvSplitSchoolCourse:visible').count().catch(() => 0)) {
      this.updateRuntime({ page: 'all-courses' });
      return 'split';
    }

    await this.clickFirstVisible([
      frame => frame.locator('#aSchoolCourse'),
      frame => frame.getByRole('link', { name: /^全校课程$/ }),
    ], 700);
    await sleep(1_500);
    if (await this.page.locator('#cvSchoolCourse:visible').count().catch(() => 0)) {
      this.updateRuntime({ page: 'all-courses' });
      return 'school';
    }
    throw new Error('无法进入全校课程页面');
  }

  async throttle(mode) {
    const configuredGap = mode === 'grab'
      ? (this.store.state.settings.grabActionGapMs ?? CourseRules.DEFAULT_GRAB_ACTION_GAP_MS)
      : SNIP_ACTION_GAP_MS;
    const elapsed = this.now() - this.lastActionAt;
    if (elapsed < configuredGap) await this.sleep(configuredGap - elapsed);
    this.lastActionAt = this.now();
  }

  async searchCourse(course) {
    return this.portalAdapter().searchCourse(course);
  }

  async searchStandardCourse(course) {
    const searchStartedAt = Date.now();
    const pageKind = await this.gotoAllCourses();
    const split = pageKind === 'split';
    const input = this.page.locator(split ? '#splitSchoolSearch' : '#schoolSearch').first();
    const button = this.page.locator('#splitSearchBtn').first();
    await this.throttle(course.mode);
    await input.click();
    await input.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A').catch(() => {});
    await input.press('Backspace').catch(() => {});
    await input.fill('');
    if (await input.inputValue() !== '') throw new Error('课程搜索框无法清空，已停止本轮搜索');
    await input.fill(course.courseNumber);
    const enteredCourseNumber = (await input.inputValue()).trim();
    if (enteredCourseNumber !== course.courseNumber) {
      throw new Error(`课程搜索框内容异常：期望 ${course.courseNumber}，实际 ${enteredCourseNumber || '空'}`);
    }
    const bodySelector = split ? '#splitSchoolBody' : '#schoolBody';
    const body = this.page.locator(bodySelector);
    const before = await body.evaluateHandle(el => ({ first: el.querySelector('.cv-row'), html: el.innerHTML }));
    const changed = ({ selector, previous }) => {
      const list = document.querySelector(selector);
      return Boolean(list && (list.querySelector('.cv-row') !== previous.first || list.innerHTML !== previous.html));
    };
    const queryResponse = this.page.waitForResponse(
      response => isCourseSearchResponse(response, this.portalConfig().hostname),
      { timeout: 8_000 },
    )
      .then(async response => {
        const payload = await response.json().catch(() => null);
        return { type: 'response', ok: response.ok(), status: response.status(), signals: responseSignals(payload) };
      })
      .catch(() => null);
    let refreshSignal, domChanged;
    try {
      if (split && await button.isVisible().catch(() => false)) await button.click();
      else await input.press('Enter');
      domChanged = this.page.waitForFunction(changed, { selector: bodySelector, previous: before }, { timeout: 8_000 })
        .then(() => ({ type: 'dom' })).catch(() => null);
      refreshSignal = await Promise.race([queryResponse, domChanged]);
    } finally {
      await before.dispose().catch(() => {});
    }
    if (!refreshSignal) {
      const denied = await this.accessDeniedText();
      if (denied) {
        this.haltForAccessDenied(denied);
        throw new Error(denied);
      }
      if (!await this.isSelectionApp()) throw new Error('登录状态失效：课程搜索后已离开选课系统');
      throw new Error('课程搜索请求未返回，未复用旧的搜索结果');
    }
    if (refreshSignal.type === 'response') {
      const denied = refreshSignal.signals.find(signal => isAccessDeniedMessage(signal.message));
      if (denied) {
        this.haltForAccessDenied(denied.message);
        throw new Error(denied.message);
      }
      const expired = refreshSignal.signals.find(signal =>
        signal.code === '302' || /(?:登录|session|会话).{0,12}(?:失效|过期|超时)|请重新登录|未登录/i.test(signal.message),
      );
      if (expired) throw new Error(`登录状态失效：${expired.message || `学校返回错误码 ${expired.code}`}`);
      if (!refreshSignal.ok) {
        if ([302, 401].includes(refreshSignal.status)) throw new Error(`登录状态失效：学校网站返回 HTTP ${refreshSignal.status}`);
        throw new Error(`课程搜索请求失败，学校网站返回 HTTP ${refreshSignal.status}`);
      }
      if (!await domChanged) throw new Error('课程搜索结果无法确认刷新，请核对选课页面');
    }
    const paged = await this.collectStandardCoursePages(course, bodySelector);
    return { ...paged, durationMs: Date.now() - searchStartedAt };
  }

  async readStandardCoursePage(course, bodySelector) {
    await this.page.locator(`${bodySelector} .cv-row`).first().waitFor({ state: 'attached', timeout: 4_000 }).catch(() => {});
    await sleep(120);
    const rows = this.page.locator(`${bodySelector} .cv-row`);
    const results = [];
    const items = await rows.evaluateAll(elements => elements.slice(0, 100).map(el => {
      const text = selector => (el.querySelector(selector)?.innerText || '').replace(/\s+/g, ' ').trim();
      const setting = el.querySelector('.cv-setting-col');
      const choice = el.querySelector('.cv-choice');
      const fullFlag = choice?.getAttribute('isFull') ?? null;
      const settingText = (setting?.innerText || '').replace(/\s+/g, ' ').trim();
      const choiceVisible = Boolean(choice && getComputedStyle(choice).display !== 'none' &&
        getComputedStyle(choice).visibility !== 'hidden' && choice.getClientRects().length);
      const alreadySelected = Boolean(
        setting?.classList.contains('cv-selected') ||
        /已选|已获得|已中选|选课成功/.test(settingText),
      );
      return {
        courseNumber: text('.cv-school-number-col'),
        courseName: text('.cv-school-title-col'),
        teachingClassId: text('.cv-school-jxbid-col, .cv-school-index-col'),
        teacher: text('.cv-school-teacher-col'),
        capacityText: text('.cv-school-capcity-col'),
        settingText,
        settingClass: setting?.className || '',
        choiceExists: Boolean(choice),
        choiceVisible,
        choiceText: (choice?.innerText || '').trim(),
        fullFlag,
        isFull: fullFlag === '1' || /已满|人数已满|不可选/.test(text('.cv-school-capcity-col')),
        alreadySelected,
        disabled: !choice || !choiceVisible || choice.classList.contains('cv-disabled') || choice.hasAttribute('disabled') || choice.getAttribute('aria-disabled') === 'true',
        hasTest: choice?.getAttribute('hasTest') === '1',
        isConflict: choice?.getAttribute('isConflict') === '1',
      };
    }));
    for (const [i, result] of items.entries()) {
      if (result.courseNumber === course.courseNumber || result.courseNumber.startsWith(`${course.courseNumber}[`)) {
        if (!course.teachingClassId || result.teachingClassId === course.teachingClassId) {
          const row = rows.nth(i);
          results.push({ row, choice: row.locator('.cv-choice').first(), ...result });
        }
      }
    }
    const signature = await this.page.locator(bodySelector).innerHTML().catch(() => '');
    return { matches: results, totalRows: items.length, signature: signature.slice(0, 50_000) };
  }

  async advanceStandardCoursePage(bodySelector, previousSignature) {
    const candidates = this.page.locator([
      '[aria-label="下一页"]',
      '[title="下一页"]',
      'a[rel="next"]',
      '.bh-pagination .next',
      '.pagination .next',
      '.pager-next',
      '[class*="pagination"] [class*="next"]',
      '[class*="pager"] [class*="next"]',
      '[class*="page-next"]',
      'a:has-text("下一页")',
      'button:has-text("下一页")',
    ].join(', '));
    const count = Math.min(await candidates.count().catch(() => 0), 20);
    for (let index = 0; index < count; index++) {
      let candidate = candidates.nth(index);
      if (!await candidate.isVisible({ timeout: 200 }).catch(() => false)) continue;
      const disabled = await candidate.evaluate(element =>
        element.matches(':disabled, [disabled], [aria-disabled="true"], .disabled, .is-disabled') ||
        Boolean(element.closest('.disabled, .is-disabled, [aria-disabled="true"]')),
      ).catch(() => true);
      if (disabled) continue;
      const nested = candidate.locator('a, button').first();
      if (await nested.count().catch(() => 0)) candidate = nested;
      await candidate.click({ timeout: DEFAULT_TIMEOUT });
      const changed = await this.page.waitForFunction(
        ({ selector, previous }) => (document.querySelector(selector)?.innerHTML || '').slice(0, 50_000) !== previous,
        { selector: bodySelector, previous: previousSignature },
        { timeout: 5_000 },
      ).then(() => true).catch(() => false);
      if (changed) return true;
    }
    return false;
  }

  async collectStandardCoursePages(course, bodySelector) {
    const matches = [];
    const signatures = new Set();
    let totalRows = 0;
    let pagesScanned = 0;
    for (let pageNumber = 1; pageNumber <= 50; pageNumber++) {
      const pageResult = await this.readStandardCoursePage(course, bodySelector);
      pagesScanned += 1;
      totalRows += pageResult.totalRows;
      if (signatures.has(pageResult.signature)) break;
      signatures.add(pageResult.signature);

      const actionable = pageResult.matches.some(result => {
        const assessed = assessCourseResult(result);
        return assessed.alreadySelected || assessed.available;
      });
      matches.push(...pageResult.matches);
      if ((course.teachingClassId && pageResult.matches.length) || (!course.teachingClassId && actionable)) break;

      // 下一页加载后，旧页 Locator 不再可靠；这些记录只用于最终“无可选项”诊断。
      for (const result of matches) {
        if (!pageResult.matches.includes(result)) {
          result.row = null;
          result.choice = null;
        }
      }
      if (!await this.advanceStandardCoursePage(bodySelector, pageResult.signature)) break;
    }
    return { matches, totalRows, pagesScanned };
  }

  async confirmDialogs(course, result, modeToken) {
    const dialog = this.page.locator('#cvDialog:visible').last();
    if (!await dialog.isVisible({ timeout: 2_000 }).catch(() => false)) return;
    const dialogText = (await dialog.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    if (!this.modeTokenValid(modeToken)) return;
    const notOpen = CourseRules.classifyFailure('', dialogText) === 'not_open';
    if (notOpen || (/失败|不可选|冲突|已满|超过|上限|学分|重复|限制|不能|不符合|禁止/.test(dialogText) && !/确认选择/.test(dialogText))) {
      await dialog.locator('.cv-sure, [type="sure"]').first().click().catch(() => {});
      throw new Error(dialogText.slice(0, 240));
    }
    if (!this.store.state.settings.autoConfirm) {
      this.log('warn', `${course.courseNumber} 等待人工确认`, { teachingClassId: result.teachingClassId });
      throw new Error('自动确认已关闭，等待人工处理');
    }
    await dialog.locator('.cv-sure, [type="sure"]').first().click();
    this.log('info', `${course.courseNumber} 已点击确认`, { teachingClassId: result.teachingClassId });
  }

  async handleExperimentDialog(course, modeToken) {
    const table = this.page.locator('.syk-table:visible, #testCourse_choice_btn:visible').first();
    if (!await table.isVisible({ timeout: 2_000 }).catch(() => false)) return;
    if (!course.testTeachingClassId) {
      this.log('warn', `${course.courseNumber} 含实验班但未指定 testTeachingClassId，已停止不自动选首个`);
      throw new Error('需要本人在工作台确认具体实验班（testTeachingClassId）后才能提交');
    }
    const radios = this.page.locator('.syk-table input[type="radio"]:not([disabled])');
    const index = await radios.evaluateAll((nodes, targetId) => {
      const matches = nodes.filter(node => {
        const ids = [node.getAttribute('value'), node.getAttribute('data-id'), node.id].filter(Boolean);
        if (ids.length) return ids.includes(targetId);
        const row = node.closest('tr, label, div');
        const cells = row?.cells ? Array.from(row.cells) : [row];
        return cells.some(cell => cell?.innerText.trim() === targetId);
      });
      return matches.length === 1 ? nodes.indexOf(matches[0]) : -1;
    }, String(course.testTeachingClassId)).catch(() => -1);
    if (index < 0) throw new Error(`页面无法唯一匹配实验班 ${course.testTeachingClassId}，请本人确认`);
    if (!this.modeTokenValid(modeToken)) return;
    await radios.nth(index).check();
    if (!this.modeTokenValid(modeToken)) return;
    await this.page.locator('#testCourse_choice_btn').click();
    await this.confirmDialogs(course, { teachingClassId: `${course.teachingClassId} 实验班 ${course.testTeachingClassId}` }, modeToken);
  }

  async attemptEnrollment(course, result) {
    return this.portalAdapter().attemptEnrollment(course, result);
  }

  async attemptStandardEnrollment(course, result) {
    const modeToken = this.modeToken(this.modeOf(course));
    if (this.isDryRun(course)) {
      return { success: false, dryRun: true, kind: 'dry-run', message: '演练模式：未点击选择或确认按钮（0 提交）', durationMs: 0 };
    }
    if ((course.hasTest || result.hasTest) && !course.testTeachingClassId) {
      return { success: false, manual: true, kind: 'manual', message: '该课程包含实验班，请在工作台明确选定 testTeachingClassId 后再执行' };
    }
    const networkEvidence = [];
    const onResponse = async response => {
      try {
        const request = response.request();
        if (!['xhr', 'fetch'].includes(request.resourceType())) return;
        if (new URL(response.url()).hostname !== this.portalConfig().hostname) return;
        const payload = await response.json();
        for (const signal of responseSignals(payload)) {
          networkEvidence.push({
            ...signal,
            status: response.status(),
            url: safeUrl(response.url()),
          });
        }
      } catch (_) {}
    };
    this.page.on('response', onResponse);
    try {
      const choice = await result.choice.elementHandle({ timeout: 1500 }).catch(() => null);
      const matchesTarget = choice && await choice.evaluate((button, target) => {
        const row = button.closest('.cv-row');
        if (!row || row.querySelectorAll('.cv-choice').length !== 1) return false;
        const text = selector => row.querySelector(selector)?.innerText.trim();
        return text('.cv-school-number-col') === target.courseNumber &&
          text('.cv-school-jxbid-col, .cv-school-index-col') === target.teachingClassId &&
          !button.matches('[disabled], [aria-disabled="true"], .cv-disabled, [isFull="1"], [isConflict="1"]');
      }, { courseNumber: result.courseNumber, teachingClassId: course.teachingClassId }).catch(() => false);
      if (!matchesTarget) {
        return { success: false, manual: true, kind: 'manual', message: '选择按钮或教学班已变化，请重新核对页面' };
      }
      if (!this.modeTokenValid(modeToken)) return;
      await choice.click({ timeout: 1500 });
      await this.confirmDialogs(course, result, modeToken);
      if (!this.modeTokenValid(modeToken)) return;
      await this.handleExperimentDialog(course, modeToken);

      if (!this.modeTokenValid(modeToken)) return;
      const deadline = Date.now() + 15_000;
      while (this.modeTokenValid(modeToken) && Date.now() < deadline) {
        const rowText = (await result.row.innerText().catch(() => '')).replace(/\s+/g, ' ');
        const selected = await result.row.locator('.cv-setting-col.cv-selected, .cv-selected').count().catch(() => 0);
        if (selected || /已选/.test(rowText) && !/已选人数/.test(rowText)) {
          return { success: false, kind: 'dom-selected', message: '页面显示已选，等待核验', evidence: networkEvidence };
        }

        const failure = [...networkEvidence].reverse().find(item =>
          item.code === '-1' || item.code === '302' ||
          (item.url.endsWith('/elective/volunteer.do') && item.code === '0' && CourseRules.classifyFailure(item.code, item.message) === 'not_open') ||
          (item.message && (/失败|不可选|冲突|已满|超过|超出|上限|学分|重复|限制|不能|不符合|禁止|已选/.test(item.message) || CourseRules.isQueueBusyMessage(item.message))),
        );
        if (failure) {
          const cls = CourseRules.classifyFailure(failure.code, failure.message);
          const rejectedByTime = cls === 'not_open' && ['0', '-1'].includes(failure.code) && failure.url.endsWith('/elective/volunteer.do');
          return {
            success: false,
            code: failure.code,
            kind: cls === 'temporary' || (cls === 'not_open' && !rejectedByTime) ? 'ambiguous' : cls,
            message: failure.message || (failure.code === '302' ? '学校返回登录状态失效' : `学校返回错误码 ${failure.code}`),
            evidence: networkEvidence,
          };
        }

        const visibleTip = this.page.locator('.bh-tip:visible').last();
        if (await visibleTip.count().catch(() => 0)) {
          const text = (await visibleTip.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
          if (CourseRules.classifyFailure('', text) === 'not_open') {
            return { success: false, uncertain: true, kind: 'ambiguous', message: text.slice(0, 240), evidence: networkEvidence };
          }
          if (/成功/.test(text)) return { success: true, toastOnly: true, kind: 'toast-only', message: text.slice(0, 240), evidence: networkEvidence };
          if (/失败|不可选|冲突|已满|超过|上限|学分|重复|限制|不能|不符合|禁止|已选/.test(text)) {
            return { success: false, kind: 'server-rejected', message: text.slice(0, 240), evidence: networkEvidence };
          }
        }

        const visibleDialog = this.page.locator('#cvDialog:visible');
        if (await visibleDialog.count().catch(() => 0)) {
          const text = (await visibleDialog.last().innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
          if (CourseRules.classifyFailure('', text) === 'not_open') {
            return { success: false, uncertain: true, kind: 'ambiguous', message: text.slice(0, 240), evidence: networkEvidence };
          }
          if (/成功/.test(text)) {
            await visibleDialog.last().locator('.cv-sure, [type="sure"]').first().click().catch(() => {});
            return { success: true, toastOnly: true, kind: 'toast-only', message: text.slice(0, 200), evidence: networkEvidence };
          }
          if (/失败|不可选|冲突|已满|超过|上限|学分|重复|限制|不能|不符合|禁止|已选/.test(text)) {
            await visibleDialog.last().locator('.cv-sure, [type="sure"]').first().click().catch(() => {});
            return { success: false, kind: 'server-rejected', message: text.slice(0, 240), evidence: networkEvidence };
          }
        }
        await sleep(200);
      }
      return { success: false, uncertain: true, submitted: true, kind: 'ambiguous', message: '已点击选课，但未在 15 秒内确认成功结果（结果不明，先核验不重发）', evidence: networkEvidence };
    } catch (error) {
      return { success: false, manual: /人工|实验班/.test(error.message), uncertain: true, kind: 'ambiguous', message: error.message, evidence: networkEvidence };
    } finally {
      this.page.off('response', onResponse);
    }
  }

  scheduleNext(course, failed = false, opts = {}) {
    const settings = this.store.state.settings || {};
    if (this.modeOf(course) === 'grab' && !course.securedWatch) {
      const startAt = course.startAt ? new Date(course.startAt).getTime() : 0;
      if (!settings.ignoreBatchOpenTime && startAt > this.now()) {
        course.status = 'scheduled';
        course.nextCheckAt = startAt;
        return;
      }
      const waitMs = CourseRules.computeBackoffMs(Number(course.attempts) || 1, {
        baseBackoffMs: settings.baseBackoffMs || 1000,
        maxBackoffMs: settings.maxBackoffMs || 15_000,
        retryAfterMs: opts.retryAfterMs || 0,
      });
      course.status = failed ? 'retry-wait' : (course.status || 'queued');
      course.nextCheckAt = this.now() + Math.round(waitMs);
      return;
    }
    if (failed) {
      const waitMs = CourseRules.computeBackoffMs(Number(course.attempts) || 1, {
        baseBackoffMs: settings.baseBackoffMs || 2000,
        maxBackoffMs: settings.maxBackoffMs || 30_000,
        retryAfterMs: opts.retryAfterMs || 0,
      });
      course.nextCheckAt = this.now() + Math.round(waitMs);
      return;
    }
    const minS = Number(settings.snipMinSeconds) || 20;
    const maxS = Math.max(minS, Number(settings.snipMaxSeconds) || 30);
    const seconds = minS + Math.random() * (maxS - minS);
    course.nextCheckAt = this.now() + Math.round(seconds * 1_000);
  }

  rememberSelection(course, result) {
    // 已核验行也会合入前端课表，身份冲突时需同时保护内存和存档。
    if (this.store.state.settings?.disableIdentityWarning !== true && this.selectionIdentityConflict) return;
    const { sourceOrders, verified } = this.selectionSession();
    const batchCode = result.batchCode || course.batchCode || '';
    const source = resultSource(course);
    const order = result.selectionOrder ?? ++this.selectionReadSeq;
    const key = selectionKey({ ...course, batchCode });
    if (sourceOrders.get(batchCode + '|' + source) > order || verified.get(key)?.order > order) return;
    const previous = verified.get(key)?.row || this.knownSelectedRows.find(row => selectionKey(row) === key);
    const row = {
      batchCode, source, teachingClassId: course.teachingClassId, testTeachingClassId: course.testTeachingClassId || '',
      term: result.term || previous?.term || course.term,
      courseNumber: result.courseNumber || previous?.courseNumber || course.courseNumber,
      courseName: result.courseName || previous?.courseName || course.courseName,
      teacher: result.teacher || previous?.teacher || course.teacher,
      credit: result.credit ?? previous?.credit ?? course.credit,
      teachingPlace: result.teachingPlace || previous?.teachingPlace || course.teachingPlace || course.place,
    };
    verified.set(key, { order, row });
    const state = this.store.state;
    state.timetableSelectedCourses = this.timetableRows(state).filter(item => selectionKey(item) !== key).concat(row);
    // 学号变了：旧批次不属于当前档案，先清空再记新行，避免旧目录里的 selected 复活。
    if (state.timetableAccountId !== this.activeProfileInfo()?.accountId) {
      state.timetableSyncedBatches = [];
      state.timetableCompleteTerm = '';
    }
    state.timetableAccountId = this.activeProfileInfo()?.accountId;
  }

  replacementBlocked(course) {
    if (!course.replacement || course.pendingVerification) return false;
    const entry = this.replacementConfirms.get(course.replacement.group);
    if (entry && !this.currentReplacement(entry)) this.replacementConfirms.delete(course.replacement.group);
    else if (entry && (!entry.accepted || entry.course !== course)) return true;
    return course.replacement.review || this.store.state.courses.some(other =>
      other !== course && other.replacement?.group === course.replacement.group &&
      (other.pendingVerification || other.submissionInFlight || other.verifyBeforeRetry ||
       (course.securedWatch && other.replacement.securedRank != null && !other.securedWatch)));
  }

  holdReplacement(course, message) {
    for (const item of this.store.state.courses) {
      if (item.replacement?.group !== course.replacement.group) continue;
      item.replacement.review = true;
      item.submissionInFlight = false;
      item.status = 'manual';
      item.lastResult = { checkedAt: nowIso(), message };
    }
    this.store.save();
    this.emit('state', this.publicState());
  }

  async replacementReady(course, token) {
    const plan = course.replacement;
    const current = () => this.running && this.modeRunning('snip') && this.modeTokenValid(token) &&
      this.findStoredTask(course) === course && course.replacement === plan && course.mode === 'snip' &&
      !this.isDryRun(course) && !TERMINAL_TASK_STATUSES.has(course.status) && this.store.state.settings.autoConfirm &&
      plan?.accountId && plan.accountId === this.activeProfileInfo()?.accountId;
    return current() && await this.sessionIdentityMatchesProfile() && current();
  }

  async replacementSelections(course, token) {
    if (!await this.replacementReady(course, token)) return null;
    const original = course.replacement.original;
    const endpoint = resultSource(course);
    const needBoth = original && original.source !== endpoint;
    const type = endpoint === 'publicCourseResult' ? 'XGXK' : 'TJKC';
    const result = await this.syncSelectedCourses(course.batchCode, needBoth ? '' : type);
    if (!result.ok || (needBoth && !result.complete) || !await this.replacementReady(course, token)) return null;
    const rows = this.knownSelectedRows.filter(row => row.batchCode === course.batchCode && (needBoth || row.source === endpoint));
    const matches = target => rows.find(row => row.courseNumber === target.courseNumber &&
      (!row.term || termMatches(row.term, course.term)) && CourseRules.isExactResultMatch(row, target));
    const target = matches(course);
    const source = original && matches(original);
    if (rows.some(row => !row.teachingClassId ||
      (row.teachingClassId === original?.teachingClassId && row !== source) ||
      (row.teachingClassId === course.teachingClassId && row !== target))) return null;
    return { original: source, target };
  }

  async withdrawOriginal(course, token) {
    // 退选走学校真实接口 deleteVolunteer.do，不再模拟页面点击与确认弹窗。
    const result = await this.deleteOriginalByApi(course, token, { requireTarget: true });
    return result.ok;
  }

  async finishReplacement(course, token) {
    const state = this.store.state;
    const original = course.replacement.original;
    let verified = false;
    try {
      const before = await this.replacementSelections(course, token);
      if (before?.target && before.original) {
        // 中断后只能人工核对，不能重复点击退课。
        course.replacement.review = true;
        this.store.save();
        verified = await this.withdrawOriginal(course, token);
      }
    } catch { /* 无法确认退选结果时保留两门课的核对信息 */ }
    if (state !== this.store.state || this.findStoredTask(course) !== course) return false;
    if (!verified) {
      this.holdReplacement(course, '新课 ' + course.teachingClassId + ' 已选，原课 ' + original.teachingClassId + ' 退选未确认，请在学校核对后解除替换');
      return false;
    }
    delete course.replacement.review;
    this.adjustTermCreditsForOriginal(original);
    return true;
  }

  completeCourse(course, result, alreadySelected = false, verifiedRow = result, replaced = false) {
    this.grabWarmups.delete(course.id);
    this.entryWarmupAttempts.delete(course.id);
    // 先捕获组顺位：后面 replacement 会被删除，但同组高顺位判定仍需要它。
    const selectedOrder = this.orderedGroupOf(course);
    const index = this.store.state.courses.findIndex(item => item.id === course.id);
    if (index < 0) return false;
    if (this.store.state.courses[index] !== course) return false;
    if (!this.isDryRun(course)) this.rememberSelection(course, verifiedRow);
    if (course.replacement) {
      const { original, group, rank } = course.replacement;
      if (original && !replaced) {
        delete course.pendingVerification;
        this.holdReplacement(course, '已查到目标班，请核对原课与新课，解除替换后再继续');
        return false;
      }
      for (const item of this.store.state.courses) {
        if (item === course || item.replacement?.group !== group) continue;
        if (item.replacement.rank < rank) {
          const row = this.selectionSession().verified.get(selectionKey(course))?.row || {
            ...verifiedRow, courseNumber: course.courseNumber, term: course.term, batchCode: course.batchCode,
          };
          item.replacement.original = { ...row, isMajor: course.isMajor ?? row.isMajor };
          if (item.replacement.securedRank != null) {
            item.replacement.original.credit = Number(row.credit);
            item.replacement.securedRank = rank - 1;
            this.holdSecuredWatch(item, rank - 1, course.courseNumber);
          }
        } else {
          delete item.replacement;
          delete item.securedWatch;
          delete item.securedRank;
          item.status = 'manual';
          item.lastResult = { checkedAt: nowIso(), message: '已选中更高顺位的 ' + course.courseNumber + '，停止此候选' };
        }
      }
      delete course.replacement;
    }
    this.traceGrab(course, 'done', { kind: alreadySelected ? 'already_selected' : 'selected', matched: true });
    const { settings, completed } = this.store.state;
    const newlySelected = !alreadySelected || course.creditPending;
    if (CourseRules.sameTerm(course.term, settings.creditTerm) && newlySelected &&
        (replaced || !completed.some(row => CourseRules.sameTerm(row.term, course.term) && row.courseNumber === course.courseNumber))) {
      const credit = Number(result.credit) > 0 ? Number(result.credit) : course.credit;
      if (validCredits(credit) && credit > 0) {
        settings.termCredits = Number((settings.termCredits + credit).toFixed(2));
      } else {
        for (const target of this.store.state.courses) {
          if (this.modeOf(target) === 'grab' && !target.pendingVerification && !TERMINAL_TASK_STATUSES.has(target.status)) {
            target.status = 'manual';
            target.lastResult = { checkedAt: nowIso(), message: '新增已选课程学分未知，请校正学分后恢复' };
          }
        }
      }
    }
    delete course.creditPending;
    course.submissionInFlight = false;
    delete course.pendingVerification;
    delete course.verifyBeforeRetry;
    this.store.state.courses.splice(index, 1);
    this.resolveFallbacks(course);
    // 成功任务移出活动表后，跨组同课程号仍需互斥；同一任务组中顺位更高的候选
    // 保留只读观察，不能因为同课不同班被误锁。
    for (const other of this.runCourses()) {
      if (!course.courseNumber || other.courseNumber !== course.courseNumber || (other.batchCode || '') !== (course.batchCode || '')) continue;
      if (TERMINAL_TASK_STATUSES.has(other.status) || other.pendingVerification || other.submissionInFlight || other.verifyBeforeRetry) continue;
      const otherOrder = this.orderedGroupOf(other);
      const sameGroupHigher = Boolean(selectedOrder && otherOrder && otherOrder.kind === selectedOrder.kind &&
        otherOrder.group === selectedOrder.group && otherOrder.rank < selectedOrder.rank);
      if (sameGroupHigher) {
        if (!other.securedWatch) this.holdSecuredWatch(other, selectedOrder.rank, course.courseNumber);
        if (other.replacement?.original && other.replacement.securedRank == null) {
          other.replacement.securedRank = other.securedRank;
          other.replacement.original.credit = Number(other.replacement.original.credit);
        }
        continue;
      }
      other.status = 'manual';
      other.lastResult = { checkedAt: nowIso(), message: '同一批次已选该课程，请核对目标班号', diagnostic: makeDiagnostic('same_course_mutex', course.courseNumber) };
    }
    this.store.state.completed.unshift({
      ...course,
      status: 'selected',
      selectedAt: nowIso(),
      result: {
        courseName: result.courseName,
        teachingClassId: result.teachingClassId,
        teacher: result.teacher,
        alreadySelected,
      },
    });
    this.store.state.completed = this.store.state.completed.slice(0, 100);
    this.store.save();
    const diagnostic = makeDiagnostic(
      alreadySelected ? 'already_selected' : 'selected',
      `${course.courseNumber} ${result.courseName} ${result.teachingClassId || ''}`.trim(),
    );
    this.log('success', alreadySelected
      ? `${course.courseNumber} 已在学校已选记录中，已移出任务表`
      : `${course.courseNumber} 选课成功，已移出任务表`, result);
    this.updateRuntime({ diagnostic });
    this.stopGrabAtLimit();
    if (!alreadySelected) {
      this.beep(10);
      this.notify('选课成功', `${course.courseNumber} ${result.courseName} ${result.teacher}`);
    }
    return true;
  }

  async verifyDisplayedSelection(course, modeToken) {
    // 搜索页的已选标记只属于主班，无法证明批次和实验班也匹配。
    if (this.findStoredTask(course) !== course || TERMINAL_TASK_STATUSES.has(course.status)) return;
    if (this.isDryRun(course)) {
      course.status = 'dry-run-ok';
      course.lastResult = { checkedAt: nowIso(), message: '演练发现页面显示已选，未提交' };
      this.scheduleNext(course);
      this.persistAndEmit();
      return;
    }
    const stateRef = this.store.state;
    await this.sessionIdentityMatchesProfile('after-submit');
    const check = await this.verifyCourseResult(course, { timeoutMs: 0, stateRef, modeToken });
    if (stateRef !== this.store.state || this.findStoredTask(course) !== course || this.abortStoppedModeCheck(course, modeToken) ||
        TERMINAL_TASK_STATUSES.has(course.status)) return;
    if (check.verified) {
      this.completeCourse(course, check.row, true);
      return;
    }
    this.recordPendingVerification(course, '页面显示已选', '尚未确认目标批次、教学班和实验班，仅复查结果', stateRef);
  }

  async preheatGrabCourse(course, phase = 'final') {
    if (TERMINAL_TASK_STATUSES.has(course.status) || !this.fallbackReady(course)) return false;
    return this.portalAdapter().preheatGrab(course, phase);
  }

  async preheatStandardGrabCourse(course, phase = 'final') {
    const runModeToken = this.modeToken(this.modeOf(course));
    if (!this.modeTokenValid(runModeToken)) return false;
    course.lastWarmupAttemptAt = Date.now();
    this.updateRuntime({ currentCourseId: course.id, message: `正在预热 ${course.courseNumber} / ${course.teachingClassId}` });
    const search = await this.searchCourse(course);
    if (!this.store.state.courses.some(item => item.id === course.id) || !this.modeTokenValid(runModeToken)) {
      this.grabWarmups.delete(course.id);
      return false;
    }
    const summaries = search.matches.map(assessCourseResult);
    const match = summaries.find(result => result.teachingClassId === course.teachingClassId);
    if (!match) {
      this.grabWarmups.delete(course.id);
      const diagnostic = makeDiagnostic(
        'course_not_found',
        `预热返回 ${search.totalRows} 行，但没有教学班 ${course.teachingClassId}。`,
      );
      course.status = 'not-found';
      course.lastResult = { checkedAt: nowIso(), message: '预热未找到教学班', diagnostic, timing: { preheatSearchMs: search.durationMs, pagesScanned: search.pagesScanned } };
      this.store.save();
      this.updateRuntime({ diagnostic });
      return false;
    }
    if (this.needsLabChoice(course, match)) return false;
    if (match.alreadySelected) {
      await this.verifyDisplayedSelection(course, runModeToken);
      return false;
    }
    const directSubmitType = String(course.submitType || course.queryType || course.teachingClassType || '').trim();
    if (!directSubmitType) {
      const pageFunctionsReady = await this.page.evaluate(() =>
        typeof window.buildAddVolunteerParam === 'function' &&
        typeof window.addVolunteer === 'function' &&
        typeof window.initProcessInterval === 'function',
      ).catch(() => false);
      if (!pageFunctionsReady || !this.modeTokenValid(runModeToken)) {
        this.grabWarmups.delete(course.id);
        if (!pageFunctionsReady) throw new Error('学校页面的直选函数尚未加载，预热失败');
        return false;
      }
    }
    const publicMatch = (({ row, choice, ...value }) => value)(match);
    this.grabWarmups.set(course.id, {
      page: this.page,
      warmedAt: Date.now(),
      generation: this.selectionGeneration,
      phase,
      result: publicMatch,
    });
    course.status = 'preheated';
    course.lastResult = {
      checkedAt: nowIso(),
      matches: [publicMatch],
      message: '预热完成，等待开抢',
      diagnostic: makeDiagnostic('grab_preheated', `${course.courseNumber} / ${course.teachingClassId}`),
      timing: { preheatSearchMs: search.durationMs, pagesScanned: search.pagesScanned },
    };
    this.store.save();
    this.updateRuntime({ diagnostic: course.lastResult.diagnostic, message: `${course.courseNumber} 预热完成` });
    this.log('success', `${course.courseNumber} / ${course.teachingClassId} 抢课预热完成`, { phase, generation: this.selectionGeneration, searchMs: search.durationMs, pagesScanned: search.pagesScanned });
    return true;
  }

  async preheatGrabAfterEntry(courses) {
    const grabCourses = courses.filter(course =>
      this.modeOf(course) === 'grab' && this.entryWarmupAttempts.get(course.id) !== this.selectionGeneration &&
      !String(course.submitType || course.queryType || course.teachingClassType || '').trim(),
    );
    if (!grabCourses.length) return;
    this.log('info', `本次进入选课系统后预热 ${grabCourses.length} 个抢课任务`);
    for (const course of grabCourses) {
      if (!this.store.state.courses.some(item => item.id === course.id)) continue;
      this.entryWarmupAttempts.set(course.id, this.selectionGeneration);
      try {
        const untilStart = course.startAt ? new Date(course.startAt).getTime() - Date.now() : 0;
        const phase = untilStart <= GRAB_WARMUP_LEAD_MS ? 'final' : 'entry';
        await this.preheatGrabCourse(course, phase);
      } catch (error) {
        this.grabWarmups.delete(course.id);
        course.status = 'error';
        course.lastError = error.message;
        course.lastResult = { checkedAt: nowIso(), message: '进入后预热失败', diagnostic: classifyError(error) };
        this.store.save();
        this.log('error', `${course.courseNumber} 进入后预热失败，不影响其他任务: ${error.message}`);
      }
    }
  }

  async preheatGrabCourses(courses) {
    const now = Date.now();
    for (const course of courses) {
      if (!this.store.state.courses.some(item => item.id === course.id)) continue;
      if (String(course.submitType || course.queryType || course.teachingClassType || '').trim()) continue;
      const warmup = this.grabWarmups.get(course.id);
      if (!needsFinalGrabPreheat(course, warmup, now, this.page, this.selectionGeneration)) continue;
      if (course.lastWarmupAttemptAt && now - course.lastWarmupAttemptAt < 2_000) continue;
      try {
        await this.preheatGrabCourse(course, 'final');
      } catch (error) {
        this.grabWarmups.delete(course.id);
        course.status = 'error';
        course.lastError = error.message;
        course.lastResult = { checkedAt: nowIso(), message: '预热失败', diagnostic: classifyError(error) };
        this.store.save();
        this.log('error', `${course.courseNumber} 预热失败: ${error.message}`);
      }
    }
  }

  async attemptPreheatedEnrollment(course, warmup) {
    return this.portalAdapter().attemptFastEnrollment(course, warmup);
  }

  planSubmitTypeRotation(course, message) {
    const text = String(message || '');
    if (!(text.includes('类型') && text.includes('不匹配'))) return { action: 'none', type: '' };
    if (/实验班|实验课|实验教学|testTeachingClass/i.test(text)) {
      return { action: 'manual', type: '', reason: '消息涉及实验班类型不匹配，不自动轮换，请本人核对具体实验班与课型' };
    }
    const current = String(course.submitType || course.queryType || course.teachingClassType || '').toUpperCase();
    const tried = new Set((Array.isArray(course.triedTypes) ? course.triedTypes : []).map(t => String(t || '').toUpperCase()).filter(Boolean));
    if (current) tried.add(current);
    const next = SUBMIT_TYPE_ROTATION.find(type => !tried.has(type)) || '';
    course.triedTypes = [...tried];
    if (!next) {
      return { action: 'manual', type: '', reason: '常用课型均已尝试仍类型不匹配，课型无法确认，请人工选班或核对课型' };
    }
    tried.add(next);
    course.triedTypes = [...tried];
    course.teachingClassType = next;
    course.queryType = next;
    course.submitType = next;
    return { action: 'rotate', type: next };
  }

  rotateSubmitTypeOnMismatch(course, message) {
    return this.planSubmitTypeRotation(course, message).type;
  }

  async attemptStandardFastEnrollment(course, warmup) {
    const modeToken = this.modeToken(this.modeOf(course));
    const startedAt = Date.now();
    const pathPrefix = '/xsxkapp/sys/xsxkapp';
    if (this.isDryRun(course)) {
      return { success: false, dryRun: true, kind: 'dry-run', message: '演练模式：未发送选课提交（0 提交）', durationMs: 0 };
    }
    if (!this.store.state.settings.autoConfirm) {
      return { success: false, manual: true, kind: 'manual', message: '自动确认已关闭，抢课直选未提交', durationMs: 0 };
    }
    const hasTest = !!(warmup && warmup.result && warmup.result.hasTest) || !!course.hasTest;
    if (hasTest && !course.testTeachingClassId) {
      return { success: false, manual: true, kind: 'manual', message: '该课程包含实验教学班：请在任务中明确 testTeachingClassId 后再执行，不自动猜测实验班', durationMs: 0 };
    }
    if (!this.page || typeof this.page.evaluate !== 'function') {
      return { success: false, code: 'NETWORK', stage: 'prepare', uncertain: true, kind: 'ambiguous', message: '受控页面不可用，未提交', durationMs: 0 };
    }
    const submitType = String(course.submitType || course.queryType || course.teachingClassType || '').trim();
    const attemptNumber = course.attempts;
    const accountId = this.activeProfileInfo()?.accountId;
    const dispatchedAt = this.now();
    this.lastActionAt = dispatchedAt;
    this.traceGrab(course, 'submit', { kind: submitType ? 'direct' : 'page' });
    const recordResponse = (event, reply) => {
      if (!reply) return reply;
      // 原文仅送本机回执，调度判断和任务存档继续使用原来的短消息。
      const { receiptMessage, ...summary } = reply;
      const message = String(reply.message ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
      const code = String(reply.code ?? '');
      let kind = CourseRules.classifyFailure(code, message, { event });
      if (reply.stage === 'prepare') kind = 'prepare';
      else if (code === '1' && kind === 'temporary') kind = event === 'status' || reply.stage === 'confirm' ? 'finished' : 'accepted';
      this.traceGrab(course, event, {
        attempt: attemptNumber, code, kind, elapsedMs: reply.elapsedMs ?? this.now() - dispatchedAt,
        stage: event === 'status' ? 'status' : reply.stage || 'submit', accountId,
        msg: receiptMessage === undefined ? reply.message : receiptMessage,
        schoolMessage: typeof receiptMessage === 'string',
      });
      return { ...summary, message };
    };
    const recordReplies = (event, reply) => {
      if (!reply?.initialReply) return recordResponse(event, reply);
      const { initialReply, ...confirmation } = reply;
      recordResponse(event, initialReply);
      return recordResponse(event, confirmation);
    };
    const waitForResponse = async (evaluator, timeoutMs, message) => {
      const reply = await waitForSubmit(evaluator, timeoutMs, message);
      if (reply?.pagePending) evaluator.then(late => recordReplies('late', late));
      return recordReplies('response', reply);
    };
    let submit;
    if (submitType) {
      const args = {
        pathPrefix,
        batchCode: String(course.batchCode || ''),
        teachingClassId: String(course.teachingClassId || ''),
        teachingClassType: submitType,
        testTeachingClassId: String(course.testTeachingClassId || ''),
        isMajor: course.isMajor === undefined || course.isMajor === null ? '1' : String(course.isMajor),
        needBook: course.needBook === undefined || course.needBook === null ? '' : String(course.needBook),
        campus: course.campus === undefined || course.campus === null ? '' : String(course.campus),
        chooseVolunteer: submitType === 'XGXK'
          ? (String(course.chooseVolunteer ?? '').trim() || '1')
          : String(course.chooseVolunteer ?? '').trim(),
        timeoutMs: 1800,
      };
      const evaluator = this.page.evaluate(EnrollApi.submitVolunteerInPage, args)
        .catch(error => ({ stage: 'submit', code: 'NETWORK', message: (error && error.message) || '直选请求异常' }));
      submit = await waitForResponse(evaluator, 3500, '直选请求超时无响应');
    } else {
      const evaluator = this.page.evaluate(async teachingClassId => {
        const pageStart = Date.now();
        const readReply = value => ({ code: String(value?.code ?? ''), message: String(value?.msg ?? value?.message ?? '') });
        if (typeof window.buildAddVolunteerParam !== 'function' || typeof window.addVolunteer !== 'function') {
          return { stage: 'prepare', code: 'FUNCTION_MISSING', message: '学校页面直选函数不可用，且任务缺少课程类别上下文' };
        }
        const first = await new Promise(resolve => {
          try {
            window.addVolunteer(window.buildAddVolunteerParam(teachingClassId))
              .done(value => resolve({ stage: 'submit', ...readReply(value) }))
              .fail((_xhr, status, error) => resolve({ stage: 'submit', code: 'NETWORK', message: error || status || '提交请求失败' }));
          } catch (error) {
            resolve({ stage: 'submit', code: 'SCRIPT_ERROR', message: error.message });
          }
        });
        if (first.code !== '1') return first;
        const initialReply = { ...first, elapsedMs: Date.now() - pageStart };
        if (typeof window.initProcessInterval !== 'function') {
          return { stage: 'confirm', code: 'FUNCTION_MISSING', message: '学校结果确认函数不可用', initialReply };
        }
        return new Promise(resolve => {
          let settled = false;
          const finish = value => {
            if (settled) return;
            settled = true;
            resolve({ stage: 'confirm', ...readReply(value), initialReply });
          };
          window.initProcessInterval(finish);
          setTimeout(() => finish({ code: 'TIMEOUT', msg: '学校未在 15 秒内返回最终结果' }), 15_000);
        });
      }, course.teachingClassId).catch(error => ({ stage: 'submit', code: 'NETWORK', message: (error && error.message) || '页面直选异常' }));
      submit = await waitForResponse(evaluator, 18_000, '学校页面直选无响应');
      if (submit && submit.stage === 'confirm' && submit.code === '1') {
        return { success: true, accepted: true, exactSelected: false, code: '1', stage: 'confirm', kind: 'accepted-confirmed', message: submit.message || '学校页面直选已确认成功', evidence: [submit], durationMs: Date.now() - startedAt };
      }
      if (submit?.stage === 'confirm' && submit.code !== '-1') {
        return { success: false, accepted: true, kind: 'accepted', stage: 'confirm', code: submit.code, message: submit.message || '已受理，等待核验', evidence: [submit], durationMs: Date.now() - startedAt };
      }
      if (submit && (submit.stage === 'prepare' || submit.code === 'FUNCTION_MISSING')) {
        return { success: false, manual: true, kind: 'manual', code: submit.code, stage: submit.stage, message: submit.message || '学校直选函数不可用，且任务缺少课程类别上下文', evidence: [submit], durationMs: Date.now() - startedAt };
      }
    }
    if (!this.modeTokenValid(modeToken)) return;
    if (submit?.pagePending) {
      return { success: false, uncertain: true, code: 'TIMEOUT', kind: 'ambiguous', message: submit.message, evidence: [submit] };
    }
    const submitCode = String(submit && submit.code !== undefined && submit.code !== null ? submit.code : '');
    const submitMessage = (submit && submit.message) || '';
    const submitKind = CourseRules.classifyFailure(submitCode, submitMessage);
    if (submitCode === '1') {
      const evidence = [submit];
      const deadline = this.now() + this.verifyTimeoutMs;
      // studentstatus 只标识账号，未确认的旧请求也可能产生本次读到的状态。
      const uncertainQueue = this.store.state.courses.some(other =>
        other.verifyBeforeRetry || (other.pendingVerification && !other.pendingVerification.queueFinished));
      do {
        await this.sessionIdentityMatchesProfile('after-submit');
        if (!this.modeTokenValid(modeToken)) return;
        if (submitKind === 'already_selected' || submitKind === 'processing') {
          return { success: false, accepted: true, code: '1', kind: submitKind,
            message: submitMessage, evidence, durationMs: Date.now() - startedAt };
        }
        if (uncertainQueue) break;
        let status = null;
        try {
          status = await this.page.evaluate(EnrollApi.readStudentStatusInPage, { pathPrefix, timeoutMs: 2000 });
        } catch (_) { status = null; }
        status = recordResponse('status', status);
        if (!this.modeTokenValid(modeToken)) return;
        const statusCode = status && status.code !== undefined && status.code !== null ? String(status.code) : '';
        if (status) evidence[1] = status;
        if (statusCode === '302' || status?.auth) break;
        if (statusCode === '429') {
          const waitMs = retryDelayMs(status) || this.pendingRecheckMs;
          this.grabPausedUntil = Math.max(this.grabPausedUntil, this.now() + waitMs);
          return { accepted: true, kind: 'processing', code: statusCode, message: '队列查询限流，已受理，等待核验',
            evidence, durationMs: Date.now() - startedAt };
        }
        if (status && statusCode === '-1') {
          const rotation = this.planSubmitTypeRotation(course, status.message || '');
          if (rotation.action === 'manual') {
            return { success: false, accepted: false, manual: true, code: '-1', stage: 'confirm', kind: 'manual', message: (status.message || '选课队列处理失败') + '；' + rotation.reason, evidence, durationMs: Date.now() - startedAt };
          }
          const nextType = rotation.type;
          const cls = CourseRules.classifyFailure('-1', status.message || '');
          return { success: false, accepted: false, code: '-1', stage: 'confirm', retryAfterMs: retryDelayMs(status),
            kind: nextType ? 'temporary' : (cls === 'ambiguous' ? 'temporary' : cls),
            message: (status.message || '选课队列处理失败') + (nextType ? '；已换课型 ' + nextType + ' 重试' : ''),
            evidence, durationMs: Date.now() - startedAt };
        }
        const { res, row: verifiedRow, complete } = await this.queryExactSelection(course);
        this.traceGrab(course, 'verify', { matched: !!verifiedRow, complete });
        if (verifiedRow) {
          return { success: true, accepted: true, exactSelected: true, verifiedRow, code: '1', stage: 'confirm', kind: 'accepted-confirmed', message: '选课结果精确匹配成功', evidence, durationMs: Date.now() - startedAt };
        }
        if (res?.code === '429') {
          return { accepted: true, kind: 'processing', code: '429', message: '结果查询限流，已受理，等待核验',
            evidence, durationMs: Date.now() - startedAt };
        }
        if (statusCode === '1') {
          return { success: false, accepted: true, code: '1', stage: 'confirm', kind: 'accepted', queueFinished: true,
            message: '队列已处理，等待精确选课结果', evidence, durationMs: Date.now() - startedAt };
        }
        if (this.now() >= deadline) break;
        await this.sleep(200);
      } while (this.now() < deadline);
      return { success: false, accepted: true, code: '1', stage: 'confirm', kind: 'accepted', message: '学校已受理，尚未查到精确结果', verifyRemainingMs: Math.max(0, deadline - this.now()), evidence, durationMs: Date.now() - startedAt };
    }
    if (submitCode === '302' || (submit && submit.auth)) {
      return { success: false, code: '302', stage: (submit && submit.stage) || 'submit', kind: 'auth', message: submitMessage || '登录状态失效', evidence: [submit], durationMs: Date.now() - startedAt };
    }
    if (['REDIRECT', 'TIMEOUT', 'NETWORK', 'BAD_JSON', 'SCRIPT_ERROR', ''].includes(submitCode)) {
      // 响应丢失时学校仍可能在处理，只有宽限结束后的完整查询才能判定未命中。
      const batchDeadline = this.batchDeadlineMs(course);
      const grace = await this.verifyCourseResult(course, {
        timeoutMs: Number.isFinite(batchDeadline) ? Math.min(this.noResponseGraceMs, batchDeadline - this.now()) : this.noResponseGraceMs,
        pollMs: this.noResponseGracePollMs,
        requireFinalRead: true,
        stateRef: this.store.state,
        modeToken,
      });
      if (grace.stopped) return;
      if (grace.auth && ['REDIRECT', 'BAD_JSON'].includes(submitCode)) {
        return { success: false, code: '302', stage: 'confirm', kind: 'auth', message: '只读核验提示登录失效，请重新登录后核对结果' };
      }
      if (grace.verified) {
        return { success: true, accepted: true, exactSelected: true, verifiedRow: grace.row, code: submitCode || 'UNKNOWN', stage: 'confirm', kind: 'accepted-confirmed', message: '提交响应不明，宽限期只读核验已精确查到选课结果（未重发）', evidence: [submit].filter(Boolean), durationMs: Date.now() - startedAt };
      }
      if (!grace.lastQueryComplete) {
        return {
          success: false, accepted: false, uncertain: true, verifyRemainingMs: 0,
          code: submitCode || 'UNKNOWN', stage: (submit && submit.stage) || 'submit', kind: 'ambiguous',
          message: (submitMessage || '提交无响应或响应不明') + '；宽限内核验查询失败或结果分页不完整，未当作未命中，转只读待核验不重发',
          evidence: [submit].filter(Boolean), durationMs: Date.now() - startedAt,
        };
      }
      return {
        success: false, accepted: false, uncertain: false, submitted: submitCode !== '' || !!(submit && submit.stage === 'submit'),
        code: submitCode || 'UNKNOWN', stage: (submit && submit.stage) || 'submit', kind: 'temporary',
        retryAfterMs: this.noResponseRetryIntervalMs,
        verifiedMiss: true,
        message: (submitMessage || '提交无响应或响应不明') + '；完整查询未命中，仅在抢课窗口内按间隔继续重试',
        evidence: [submit].filter(Boolean), durationMs: Date.now() - startedAt,
      };
    }
    const rotation = this.planSubmitTypeRotation(course, submitMessage);
    if (rotation.action === 'manual') {
      return {
        success: false, accepted: false, manual: true, code: submitCode, stage: (submit && submit.stage) || 'submit', kind: 'manual',
        message: (submitMessage || ('学校返回 ' + submitCode)) + '；' + rotation.reason,
        evidence: [submit].filter(Boolean), durationMs: Date.now() - startedAt,
      };
    }
    const nextType = rotation.type;
    return {
      success: false, accepted: false, code: submitCode, stage: (submit && submit.stage) || 'submit',
      kind: nextType ? 'temporary' : submitKind, retryAfterMs: retryDelayMs(submit),
      message: (submitMessage || ('学校返回 ' + submitCode)) + (nextType ? '；已换课型 ' + nextType + ' 重试' : ''),
      evidence: [submit].filter(Boolean), durationMs: Date.now() - startedAt,
    };
  }

  deriveAttemptKind(attempt) {
    if (!attempt) return 'ambiguous';
    if (attempt.dryRun || attempt.kind === 'dry-run') return 'dry-run';
    if (attempt.manual) return 'manual';
    if (attempt.uncertain) return 'ambiguous';
    if (attempt.kind) return attempt.kind;
    if (attempt.success) return attempt.exactSelected ? 'dom-selected' : 'accepted-confirmed';
    const code = attempt.code || attempt.evidence?.find(e => e?.code)?.code || '';
    return CourseRules.classifyFailure(code, attempt.message);
  }

  async handlePostSubmitAttempt(course, attempt, fallbackMatch, stateRef, token, modeToken = this.modeToken(this.modeOf(course))) {
    if (!this.findStoredTask(course)) return;
    if ((token !== undefined && token !== this.runSeq) || (stateRef && this.store.state !== stateRef) || !this.modeTokenValid(modeToken)) {
      this.recordPendingVerification(course, '模式已停止时在途提交未确认', '已停止该模式，迟到回包只保留待核验记录，未继续处理或重发', stateRef);
      return;
    }
    const kind = this.deriveAttemptKind(attempt);
    const msg = attempt.message || '';
    course.lastResult = {
      ...(course.lastResult || {}),
      checkedAt: nowIso(),
      timing: { ...(course.lastResult?.timing || {}), submitMs: attempt.durationMs },
      attemptEvidence: (attempt.evidence || []).filter(Boolean).slice(0, 10).map(e => ({ code: e.code || '', message: String(e.message || '').slice(0, 200) })),
      message: msg || '已提交',
    };
    this.log(kind === 'manual' ? 'warn' : 'info', `${course.courseNumber} 提交返回（${kind}）：${msg || '-'}`);

    if (kind === 'dry-run') {
      course.submissionInFlight = false;
      course.status = 'dry-run-ok';
      course.nextCheckAt = this.now() + (Number(this.store.state.settings?.snipMinSeconds) || 20) * 1000;
      course.lastResult.message = '演练通过：未发送任何选课提交（0 提交）';
      this.persistAndEmit();
      return;
    }

    if (attempt.accepted && attempt.code === '429') {
      this.recordPendingVerification(course, msg, '查询限流，等待只读核验', stateRef);
      return;
    }
    if (attempt.accepted && kind === 'manual') {
      this.recordPendingVerification(course, msg, '已受理，恢复原账号后请核验结果', stateRef);
      return;
    }
    if (attempt.queueFinished) {
      this.recordPendingVerification(course, msg, '队列已处理，等待精确选课结果，只读复查中', stateRef, { queueFinished: true });
      return;
    }
    if (kind === 'processing' && !attempt.accepted && CourseRules.isQueueBusyMessage(msg)) {
      // 学校仍在处理上次提交：本次未受理，不计成功、不换备选；退避后先只读核验再决定是否重试。
      const businessWindowRetry = this.shouldRetryBusinessInWindow(course, kind, attempt);
      this.scheduleBoundedRetry(course, {
        status: 'retry-wait',
        reasonText: msg || '学校队列仍在处理上次提交，请稍后',
        retryAfterMs: attempt.retryAfterMs,
        businessWindowRetry,
        verifyBeforeRetry: true,
      });
      this.updateRuntime({ diagnostic: course.lastResult.diagnostic });
      return;
    }
    const alreadySelected = kind === 'already_selected';
    // 首次就提示已选的课程属于基数，完整查询未命中后重试才提示已选的需要计入。
    if (alreadySelected && !course.verifyBeforeRetry) delete course.creditPending;
    delete course.verifyBeforeRetry;
    if (alreadySelected || kind === 'processing' || kind === 'accepted' || kind === 'accepted-confirmed' || kind === 'ambiguous' || kind === 'dom-selected' || kind === 'toast-only') {
      const isUncertain = kind === 'ambiguous' || kind === 'toast-only';
      course.status = 'verifying';
      course.lastResult.message = isUncertain ? '提交超时或结果不明，正在查询选课结果核验（不盲目重发）…' : '正在核验已选结果中的批次、教学班和实验班…';
      this.persistAndEmit();
      this.updateRuntime({ diagnostic: makeDiagnostic('pending_verification', course.lastResult.message) });
      const check = CourseRules.isExactResultMatch(attempt.verifiedRow, course)
        ? { verified: true, row: attempt.verifiedRow }
        : await this.verifyCourseResult(course, { runToken: token, stateRef, timeoutMs: attempt.verifyRemainingMs, modeToken });
      if (this.runSeq !== token || this.store.state !== stateRef || !this.modeTokenValid(modeToken) || course.status === 'paused') {
        this.recordPendingVerification(course, '停止或切换档案时核验中断', '请重新核验选课结果', stateRef);
        return;
      }
      if (check.verified) {
        const replace = !!course.replacement?.original && !course.replacement.originalWithdrawn && !alreadySelected;
        if (replace && !await this.finishReplacement(course, modeToken)) return;
        const replaced = replace || (!!course.replacement?.original && course.replacement?.originalWithdrawn === true);
        this.completeCourse(course, {
          ...fallbackMatch,
          credit: check.row.credit,
          courseName: check.row.courseName || fallbackMatch?.courseName || course.courseName || '',
          teachingClassId: course.teachingClassId,
          testTeachingClassId: course.testTeachingClassId || '',
          teacher: fallbackMatch?.teacher || course.teacher || '',
        }, alreadySelected, check.row, replaced);
        return;
      }
      if (alreadySelected || kind === 'processing' || kind === 'dom-selected') {
        this.recordPendingVerification(course, msg, '学校提示已选或处理中，尚未确认目标教学班和实验班，仅复查结果', stateRef);
        return;
      }
      this.recordPendingVerification(
        course,
        kind === 'ambiguous' ? '提交超时或网络结果不明，核验窗口内未见精确结果' : '已受理但未在核验窗口内确认精确结果',
        kind === 'ambiguous'
          ? '提交超时/断线且未查到精确选课结果：已保留待核验记录，未自动重发'
          : `已受理（${msg || '学校返回处理中'}）但未确认精确结果：已留待核验，未盲目重发`,
        stateRef,
      );
      return;
    }

    course.submissionInFlight = false;
    if (!attempt.verifiedMiss) delete course.creditPending;
    if (kind === 'manual') {
      course.status = 'manual';
      course.lastError = msg;
      course.nextCheckAt = this.now() + 5 * 60_000;
      this.persistAndEmit();
      return;
    }
    if (kind === 'auth' || attempt.code === '302' || attempt.evidence?.some(e => e?.code === '302')) {
      this.markSelectionUnavailable('学校返回 Session 失效或登录失效');
      this.updateRuntime({ login: 'unknown' });
      this.scheduleNext(course, true);
      course.lastResult.message = `登录状态失效，重新登录后再试（${msg}）`;
      this.persistAndEmit();
      return;
    }
    if (kind === 'credit_limit' || isCreditLimitMessage(msg)) {
      this.haltForCreditLimit(course, msg, attempt.evidence);
      return;
    }
    if (kind === 'full') {
      if (course.replacement?.securedRank != null && !course.replacement.originalWithdrawn &&
          !attempt.accepted && !attempt.success && CourseRules.isCapacityRejection(msg)) {
        this.holdSecuredWatch(course, course.replacement.securedRank, course.replacement.original.courseNumber);
        this.scheduleNext(course);
        this.persistAndEmit();
        return;
      }
      const alternatives = this.store.state.courses.filter(item => item.fallbackFor && termMatches(item.term, course.term) &&
        (!this.runTaskIds || this.runTaskIds.has(item.id)));
      const affectsGroup = course.fallbackFor || course.fallbackIds?.length || alternatives.some(item =>
        item.courseNumber === course.courseNumber || CourseRules.scheduleRelation(course, item) === 'conflict');
      const capacityCode = String(attempt.code ?? attempt.evidence?.at(-1)?.code);
      if (this.modeOf(course) === 'grab' && affectsGroup && !attempt.accepted && !attempt.success &&
          ['-1', '0', '2'].includes(capacityCode) && CourseRules.isCapacityRejection(msg)) {
        course.capacityRejected = true;
        this.traceGrab(course, 'capacity-rejected', { kind, code: capacityCode });
        course.status = 'manual';
        course.lastResult.message = msg + '，停止该目标并按顺位评估备选';
        this.grabWarmups.delete(course.id);
        // 同一轮下一个首选也可能满员，先让这次解锁的备选入队。
        this.activeCourses();
        this.persistAndEmit();
        return;
      }
      const businessWindowRetry = this.shouldRetryBusinessInWindow(course, kind, attempt);
      this.scheduleBoundedRetry(course, { status: 'full', reasonText: msg || '教学班已满', retryAfterMs: attempt.retryAfterMs, businessWindowRetry });
      this.updateRuntime({ diagnostic: course.lastResult.diagnostic });
      return;
    }
    if (kind === 'permanent') {
      course.status = 'permanent-failed';
      course.nextCheckAt = this.now() + 86_400_000;
      course.lastError = msg;
      course.lastResult.message = `永久拒绝（已停止自动重试）：${msg}`;
      course.lastResult.diagnostic = makeDiagnostic('permanent_rejected', msg);
      this.persistAndEmit();
      this.updateRuntime({ diagnostic: course.lastResult.diagnostic });
      return;
    }
    const businessWindowRetry = kind !== 'rate_limit' && this.shouldRetryBusinessInWindow(course, kind, attempt);
    const reasonPrefix = kind === 'rate_limit' ? `限流退避（${msg}）` : (msg || '明确未受理的临时失败');
    this.scheduleBoundedRetry(course, { status: 'retry-wait', reasonText: reasonPrefix, retryAfterMs: attempt.retryAfterMs, businessWindowRetry, verifiedMiss: attempt.verifiedMiss });
    if (kind === 'rate_limit' && this.modeOf(course) === 'grab') {
      const until = course.status === 'retry-wait' ? course.nextCheckAt : this.now() + (attempt.retryAfterMs || 1000);
      this.grabPausedUntil = Math.max(this.grabPausedUntil, until);
    }
    this.updateRuntime({ diagnostic: course.lastResult.diagnostic });
  }

  checkChoiceLock(course, matches) {
    if (matches.some(row => !row.alreadySelected && row.choiceExists === false)) {
      this.requireTaskReview(course, 'page_changed', '教学班缺少选择按钮，请核对页面');
      return true;
    }
    if (!course.courseNumber || !course.teachingClassId || !matches.some(row => !row.alreadySelected &&
        row.teachingClassId === course.teachingClassId && (row.choiceExists || row.choiceVisible) &&
        (row.disabled || row.isConflict))) return false;
    const { verified } = this.selectionSession();
    const selected = [...this.knownSelectedRows, ...Array.from(verified.values(), entry => entry.row)];
    if (!selected.some(row => row.batchCode === course.batchCode && row.courseNumber === course.courseNumber &&
        row.teachingClassId && row.teachingClassId !== course.teachingClassId && (!row.term || termMatches(course.term, row.term)))) return false;
    delete course.capacityRejected;
    course.nextCheckAt = null;
    this.requireTaskReview(course, 'same_course_selected_lock', '同课已选不能同时持有，换班请先退原课');
    return true;
  }

  requireTaskReview(course, code, message) {
    const diagnostic = makeDiagnostic(code, message);
    course.status = code === 'same_course_selected_lock' ? 'locked' : 'manual';
    course.lastResult = { checkedAt: nowIso(), message, diagnostic };
    this.persistAndEmit();
    this.updateRuntime({ diagnostic });
  }

  async checkBatchSnapshot(course) {
    if (!course.batchCode || !(course.campus || course.isMajor || course.beginTime || course.endTime)) return '';
    const { ok, context } = await this.readCatalogContext();
    if (!ok || !Array.isArray(context?.batches)) return '未能核对当前批次，请重新读取目录';
    const batch = context.batches.find(item => item.code === course.batchCode);
    if (!batch) return '原批次已不在可用批次列表中';
    if (course.campus && course.campus !== (batch.campus || context.campus)) return '批次校区已变化或缺失';
    const isMajor = batch.isMajor || context.isMajor;
    if (course.isMajor && isMajor && course.isMajor !== isMajor) return '批次主辅修标记已变化';
    for (const field of ['beginTime', 'endTime']) {
      if (course[field] && CourseRules.parseBeijingTime(course[field]) !== CourseRules.parseBeijingTime(batch[field])) {
        return '批次起止时间已变化或缺失';
      }
    }
    if (CourseRules.parseBeijingTime(batch.endTime) <= this.now()) return '当前批次已截止';
    return '';
  }

  async preflightCourseExecution(course, modeToken = null) {
    const stateRef = this.store.state;
    if (!this.findStoredTask(course)) return { ok: false };
    if (modeToken && !this.modeTokenValid(modeToken)) return { ok: false };
    if (course.pendingVerification || course.status === 'pending-verification') return { ok: false, handled: this.recheckPendingCourse(course, stateRef, modeToken) };
    if (TERMINAL_TASK_STATUSES.has(course.status)) return { ok: false };

    if (!this.isDryRun(course)) {
      const deadline = this.batchDeadlineMs(course);
      const review = deadline <= this.now() ? '' : await this.checkBatchSnapshot(course);
      if (stateRef !== this.store.state || this.findStoredTask(course) !== course || (modeToken && !this.modeTokenValid(modeToken))) return { ok: false };
      if (TERMINAL_TASK_STATUSES.has(course.status)) return { ok: false };
      if (review) {
        this.requireTaskReview(course, 'batch_changed', review);
        return { ok: false };
      }
      if (!await this.checkIdentityBeforeAction(course)) return { ok: false };
      if (stateRef !== this.store.state || this.findStoredTask(course) !== course || (modeToken && !this.modeTokenValid(modeToken))) return { ok: false };
      if (TERMINAL_TASK_STATUSES.has(course.status) || (modeToken && this.modeOf(course) !== modeToken.mode)) return { ok: false };
    }

    const other = this.hasSameCourseConflict(course);
    if (other) {
      course.status = 'manual';
      course.nextCheckAt = this.now() + 5 * 60_000;
      course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message: `同课互斥：课程号 ${course.courseNumber} 已有目标班号 ${other.teachingClassId} 执行任务，本任务已互斥暂停（请只保留一个确认班号）`, diagnostic: makeDiagnostic('same_course_mutex', course.courseNumber) };
      this.persistAndEmit();
      return { ok: false };
    }

    const replacementOriginal = course.replacement?.original;
    const selected = this.knownSelectedRows.filter(row => row.batchCode === course.batchCode &&
      !(replacementOriginal && CourseRules.isExactResultMatch(row, replacementOriginal)));
    if (course.teachingPlace || course.place || selected.length) {
      const target = { ...course, teachingPlace: course.teachingPlace || course.place };
      const pf = CourseRules.preflightPlanTargets([target], { selectedCourses: selected });
      const blocking = pf.blockers;
      const already = this.findExactResultRow(course, selected);
      if (already && !this.isDryRun(course)) {
        const check = await this.verifyCourseResult(course, { timeoutMs: 0, stateRef, runToken: this.runSeq, modeToken });
        if (check.stopped || TERMINAL_TASK_STATUSES.has(course.status)) return { ok: false };
        if (check.verified) this.completeCourse(course, check.row, true);
        else this.requireTaskReview(course, 'course_blocked', '已选缓存与当前结果无法核对，请重新同步已选课程');
        return { ok: false };
      }
      if (blocking.length && !this.isDryRun(course)) {
        if (this.modeOf(course) !== 'snip') {
          course.status = 'permanent-failed';
          course.nextCheckAt = this.now() + 86_400_000;
          course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message: '执行前检查拦截：' + blocking[0].message, diagnostic: makeDiagnostic('course_blocked', blocking[0].message) };
          this.persistAndEmit();
          return { ok: false };
        }
        const conflict = blocking.some(item => ['time_conflict', 'course_already_selected', 'already_selected', 'same_course_mutex'].includes(item.code));
        const code = course.replacement ? 'snip_replacement_other_conflict'
          : (conflict ? 'snip_needs_replacement' : 'snip_preflight_blocked');
        const message = course.replacement
          ? '目标班与已选课程仍有冲突，退原课也无法解决：' + blocking[0].message
          : (conflict
            ? '与已选课程冲突，请改用替换型蹲课并设置原课与候选：' + blocking[0].message
            : '执行前检查未通过：' + blocking[0].message);
        course.status = 'paused';
        course.nextCheckAt = this.now() + 5 * 60_000;
        course.snipReplacementSuggested = !!conflict && !course.replacement;
        course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message, blocking, diagnostic: makeDiagnostic(code, message, JSON.stringify(blocking)) };
        this.persistAndEmit();
        return { ok: false };
      }
    }

    if (!this.isDryRun(course)) {
      const deadline = this.batchDeadlineMs(course);
      if (Number.isFinite(deadline) && this.now() >= deadline) {
        course.status = 'deadline';
        course.nextCheckAt = this.now() + 86_400_000;
        course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message: '批次已截止，不再提交', diagnostic: makeDiagnostic('deadline_reached') };
        this.persistAndEmit();
        return { ok: false };
      }
      const explicitAttemptLimit = CourseRules.explicitMaxAttempts(course, this.store.state.settings || {}, DEFAULT_MAX_ATTEMPTS);
      const allowBusinessWindowRetry = explicitAttemptLimit === null && Number.isFinite(deadline) && course.businessWindowRetry === true;
      if (!allowBusinessWindowRetry && (Number(course.attempts) || 0) >= this.maxAttemptsFor(course)) {
        course.status = 'max-attempts';
        course.nextCheckAt = this.now() + 86_400_000;
        course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message: `已达尝试上限 ${this.maxAttemptsFor(course)} 次，不再提交`, diagnostic: makeDiagnostic('max_attempts') };
        this.persistAndEmit();
        return { ok: false };
      }
    }
    return { ok: true, stateRef };
  }

  needsLabChoice(course, match) {
    if (course.testTeachingClassId || !(course.hasTest || match?.hasTest)) return false;
    course.status = 'manual';
    course.nextCheckAt = this.now() + 5 * 60_000;
    course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message: '该课程含实验班，请在工作台明确选定实验班号后再执行' };
    this.persistAndEmit();
    return true;
  }

  async checkGrabCourse(course, pages) {
    if (!course || !this.findStoredTask(course)) return;
    const runModeToken = this.modeToken(this.modeOf(course));
    if (!this.modeTokenValid(runModeToken)) return;
    if (this.grabPausedUntil > this.now()) {
      course.nextCheckAt = Math.max(course.nextCheckAt || 0, this.grabPausedUntil);
      this.traceGrab(course, 'retry-wait', { kind: 'rate_limit', waitMs: this.grabPausedUntil - this.now() });
      this.persistAndEmit();
      return;
    }
    if (course.pendingVerification || course.status === 'pending-verification') {
      return this.recheckPendingCourse(course, this.store.state, runModeToken);
    }
    if (course.securedWatch) return this.checkSecuredWatch(course, runModeToken, pages);
    if (!this.fallbackReady(course) || !this.checkFallbackSchedule(course)) return;
    if (!course.verifyBeforeRetry && !this.checkCreditBudget(course)) return;
    // 同一开关也覆盖「任务开抢时间」等待：开启后立即进入提交（默认关闭，保持原行为）。
    if (!this.store.state.settings.ignoreBatchOpenTime && this.modeOf(course) === 'grab' && course.startAt && new Date(course.startAt).getTime() > this.now()) {
      this.scheduleNext(course, false);
      this.persistAndEmit();
      return;
    }
    const opening = CourseRules.parseBeijingTime(course.beginTime);
    // settings.ignoreBatchOpenTime 打开时不等待批次开放时间（默认关闭，保持原行为）。
    if (opening > this.now() && !this.isDryRun(course) && !course.verifyBeforeRetry && !this.store.state.settings.ignoreBatchOpenTime) {
      const deadline = this.batchDeadlineMs(course);
      const wakeAt = deadline < opening ? deadline : opening;
      if (wakeAt > this.now()) {
        course.nextCheckAt = wakeAt;
        course.status = 'queued';
        course.lastResult = { checkedAt: nowIso(), message: '等待学校批次开放' };
        this.persistAndEmit();
        return;
      }
    }

    if (this.needsLabChoice(course)) return;
    let warmup = this.grabWarmups.get(course.id);
    const directSubmitType = String(course.submitType || course.queryType || course.teachingClassType || '').trim();
    const warmupStale = !warmup || warmup.page !== this.page || warmup.generation !== this.selectionGeneration || this.page.isClosed();
    if (warmupStale && !directSubmitType) {
      await this.preheatGrabCourse(course, 'final');
      if (this.findStoredTask(course) !== course || course.pendingVerification || TERMINAL_TASK_STATUSES.has(course.status) ||
          course.status === 'dry-run-ok' || !this.modeTokenValid(runModeToken)) {
        this.grabWarmups.delete(course.id);
        return;
      }
      warmup = this.grabWarmups.get(course.id);
    } else if (warmupStale) {
      warmup = null;
    }

    if (warmup && this.needsLabChoice(course, warmup.result)) return;
    if (this.isDryRun(course)) {
      if (warmup || directSubmitType) {
        course.status = 'dry-run-ok';
        course.nextCheckAt = this.now() + (Number(this.store.state.settings?.snipMinSeconds) || 20) * 1000;
        const message = warmup ? '演练预检通过：目标教学班已匹配，演练模式 0 次提交' : '演练已识别目录课型，未向学校提交或确认选课结果';
        course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message, diagnostic: makeDiagnostic('dry_run_ok', `${course.courseNumber} / ${course.teachingClassId}`) };
        this.persistAndEmit();
        this.updateRuntime({ diagnostic: course.lastResult.diagnostic });
        this.log('info', `${course.courseNumber} 演练预检通过（0 次选课提交）`);
      } else {
        course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message: '演练：暂未找到目标教学班', diagnostic: makeDiagnostic('course_not_found') };
        this.scheduleNext(course, true);
        this.persistAndEmit();
      }
      return;
    }

    // 等待期间任务可能暂停、切换模式或到期，预检通过后再计入提交次数。
    await this.throttle('grab');
    if (!this.modeTokenValid(runModeToken) || this.findStoredTask(course) !== course || this.modeOf(course) !== 'grab') return;
    const pf = await this.preflightCourseExecution(course, runModeToken);
    if (pf.handled) await pf.handled;
    if (!pf.ok || this.findStoredTask(course) !== course || !this.modeTokenValid(runModeToken)) return;
    if (course.verifyBeforeRetry) {
      // A1 可能在退避或其他课程处理期间才落库，A2 发送前再读一次。
      const check = await this.verifyCourseResult(course, { timeoutMs: 0, stateRef: pf.stateRef, modeToken: runModeToken });
      if (check.stopped || this.findStoredTask(course) !== course || TERMINAL_TASK_STATUSES.has(course.status)) return;
      if (!await this.checkIdentityBeforeAction(course)) return;
      if (!this.modeTokenValid(runModeToken) || this.store.state !== pf.stateRef || this.findStoredTask(course) !== course
          || TERMINAL_TASK_STATUSES.has(course.status) || this.modeOf(course) !== 'grab' || this.isDryRun(course)) return;
      if (check.verified) return this.completeCourse(course, check.row, true);
      if (!check.lastQueryComplete) {
        this.recordPendingVerification(course, '重试前核验不完整', '上次提交未确认，仅复查结果', pf.stateRef);
        return;
      }
      if (this.batchDeadlineMs(course) <= this.now()) {
        this.scheduleBoundedRetry(course, { reasonText: '重试前核验期间已截止' });
        return;
      }
    }
    if (!warmup) {
      if (!directSubmitType) {
        // 未预热成功（例如暂未找到班）不提交，按有界间隔重查目录
        this.scheduleNext(course, true);
        this.persistAndEmit();
        return;
      }
      warmup = { page: this.page, warmedAt: Date.now(), generation: this.selectionGeneration, phase: 'direct', result: { courseName: course.courseName || '', teachingClassId: course.teachingClassId, hasTest: !!course.hasTest, available: true } };
    }

    if (this.isDryRun(course) || !this.fallbackReady(course) || !this.checkFallbackSchedule(course) || !this.checkCreditBudget(course)) return;
    this.updateRuntime({ currentCourseId: course.id, lastCheckAt: nowIso(), message: `正在直选 ${course.courseNumber} / ${course.teachingClassId}` });
    course.status = 'checking';
    course.submissionInFlight = true; // 持久化标记：若在提交途中崩溃/重启，下次启动先核验而不重发
    if (this.store.state.settings.creditTerm) course.creditPending = true;
    course.attempts = (Number(course.attempts) || 0) + 1;
    this.persistAndEmit();

    const token = this.runSeq;
    const stateRef = this.store.state;
    let attempt;
    try {
      attempt = await this.attemptPreheatedEnrollment(course, warmup);
    } catch (error) {
      attempt = { success: false, code: 'NETWORK', uncertain: true, kind: 'ambiguous', message: error.message || '网络异常' };
    }
    if (token !== this.runSeq || this.store.state !== stateRef || !this.modeTokenValid(runModeToken) || course.status === 'paused') {
      this.recordPendingVerification(course, '停止/切档时在途提交未确认', '停止或切换档案时存在在途提交：已保留待核验记录防盲重发，未触发重排', stateRef);
      return;
    }
    if (this.findStoredTask(course) !== course) return;
    await this.handlePostSubmitAttempt(course, attempt, warmup.result, stateRef, token, runModeToken);
  }

  async checkCourse(course, snipPages) {
    if (!course || TERMINAL_TASK_STATUSES.has(course.status)) return;
    if (this.modeOf(course) === 'grab') return this.checkGrabCourse(course, snipPages);
    return this.checkSnipCourse(course, snipPages);
  }

  async refreshSnipCourseData() {
    if (!await this.isSelectionApp()) {
      this.markSelectionUnavailable('蹲课刷新前页面已失效');
      this.updateRuntime({ login: 'unknown' });
      if (!await this.recoverLogin()) throw new Error('登录状态失效：无法恢复选课页面');
    }

    this.updateRuntime({ message: '蹲课：正在刷新最新课程数据' });
    this.markSelectionUnavailable('蹲课恢复选课页面');
    const reloadError = await this.page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 })
      .then(() => null)
      .catch(error => error);
    await this.sleep(700);

    if (!await this.isSelectionApp()) {
      this.updateRuntime({ login: 'unknown' });
      if (!await this.recoverLogin()) throw new Error('登录状态失效：刷新后无法恢复选课页面');
    } else {
      this.markSelectionReady('蹲课页面刷新完成');
      this.updateRuntime({ login: 'ok', page: 'selection' });
      if (reloadError) this.log('warn', `页面刷新等待超时，但选课页面已恢复，继续搜索: ${reloadError.message}`);
    }
  }

  async checkSnipFull(course, pages, token) {
    // 强制不核验档案学号时不走 enforce 快速查询，直接交回既有 searchCourse 回退。
    if (this.store.state.settings?.disableIdentityWarning === true) return null;
    const { term, batchCode, campus, teachingClassType, isMajor } = course;
    if (!this.selectionReady || !this.context || !this.activeProfileInfo()?.accountId ||
        !term || !batchCode || !campus || !course.courseNumber || !course.teachingClassId ||
        course.hasTest || course.testTeachingClassId || !['0', '1'].includes(isMajor) ||
        !CatalogReader.KNOWN_TYPES.includes(teachingClassType)) return null;

    const started = this.now();
    // 推荐班通常一页可覆盖整批，其他类别按课程号缩小查询范围。
    const courseNumber = teachingClassType === 'TJKC' ? '' : course.courseNumber;
    const key = JSON.stringify([term, batchCode, campus, teachingClassType, isMajor, courseNumber, this.selectionGeneration, token.generation]);
    const current = () => this.modeTokenValid(token) && this.findStoredTask(course) === course && course.status === 'checking';
    let sourceFrame;
    const result = await this.readForCurrentProfile(async frame => {
      const cached = pages.get(key);
      if (cached && cached.frame === frame && this.now() - cached.at < SNIP_ACTION_GAP_MS) return cached.data;
      await this.throttle('snip');
      if (!current()) return null;
      sourceFrame = frame;
      return frame.evaluate(CatalogReader.fetchCatalogPagesInPage, {
        pathPrefix: CATALOG_PATH, term, batchCode, campus, teachingClassType,
        pageSize: CatalogReader.PAGE_SIZE, maxPages: 1, concurrency: 1, snipQuery: { courseNumber, isMajor },
      });
    });
    if (!current()) return null;
    if (!result?.ok) {
      if (isAccessDeniedMessage(result?.error)) this.haltForAccessDenied(result.error);
      throw new Error(result?.auth ? '登录状态失效，请重新登录' : result?.error || '余量查询失败');
    }
    const matches = CatalogReader.snipFullMatches(result, course);
    if (matches && sourceFrame) pages.set(key, { data: result, frame: sourceFrame, at: this.now() });
    return matches && { matches, totalRows: result.rows.length, pagesScanned: 1, durationMs: this.now() - started };
  }

  moveSecuredGroup(chain) {
    const primary = chain[0];
    const plan = primary.securedPlan;
    if (!plan?.original || !plan.accountId || plan.accountId !== this.activeProfileInfo()?.accountId ||
        primary.id !== plan.group || !Array.isArray(primary.fallbackIds) || chain.length !== primary.fallbackIds.length + 1 ||
        !chain.every(item => item.securedWatch && !item.pendingVerification && !item.submissionInFlight &&
          !item.verifyBeforeRetry && !TERMINAL_TASK_STATUSES.has(item.status) && !this.isDryRun(item))) return false;
    const ranks = chain.map(item => TaskGroups.rankOf(item, primary));
    if (ranks.includes(null) || new Set(ranks).size !== chain.length) return false;
    // 单独启动抢课时，自动转入蹲课的范围仅限本次转换的组。
    if (!this.modeRunning('snip')) {
      this.autoSnipIds = new Set();
      this.runningModes.add('snip');
      this.modeGenerations.set('snip', this.modeGeneration('snip') + 1);
    }
    for (const [index, item] of chain.entries()) {
      this.autoSnipIds?.add(item.id);
      item.replacement = { ...plan, rank: ranks[index] + 1 };
      item.mode = 'snip';
      item.startAt = null;
      delete item.securedPlan;
      delete item.fallbackIds;
      delete item.fallbackFor;
      delete item.fallbackRank;
      delete item.capacityRejected;
    }
    return true;
  }

  queueSecuredReplacement(chain, target) {
    const primary = chain[0];
    const plan = primary.securedPlan || primary.replacement;
    if (!plan?.original || plan.securedRank == null || !plan.accountId || plan.accountId !== this.activeProfileInfo()?.accountId ||
        this.isDryRun(target) || !this.store.state.settings.autoConfirm || !this.running) return;
    const { branch } = this.replacementBranch({ ...target, replacement: plan }, { original: plan.original });
    if (branch !== 'select-then-withdraw' && branch !== 'withdraw-then-select') return;
    if (primary.securedPlan && !this.moveSecuredGroup(chain)) return;
    delete target.securedWatch;
    delete target.securedRank;
    target.status = 'queued';
    target.nextCheckAt = 0;
    const message = branch === 'withdraw-then-select' ? '已转替换蹲课，核对余量后等待本人确认先退后选' : '已转替换蹲课，核验新课选中后再退原课';
    target.lastResult = { checkedAt: nowIso(), message };
  }

  // 同一轮从组内最高顺位开始，只有明确满员才继续查下一班。
  async checkSecuredWatch(course, token, pages = new Map()) {
    const order = this.orderedGroupOf(course);
    const chain = this.runCourses().filter(item => {
      if (!item.securedWatch || TERMINAL_TASK_STATUSES.has(item.status)) return false;
      const peer = this.orderedGroupOf(item);
      return peer.kind === order.kind && peer.group === order.group;
    }).sort((a, b) => this.orderedGroupOf(a).rank - this.orderedGroupOf(b).rank);
    if (chain[0] !== course) {
      if (chain[0]) course.nextCheckAt = chain[0].nextCheckAt;
      return;
    }
    const current = item => this.modeTokenValid(token) && this.findStoredTask(item) === item &&
      item.securedWatch && !TERMINAL_TASK_STATUSES.has(item.status) && !item.pendingVerification &&
      !item.submissionInFlight && !item.verifyBeforeRetry && !this.replacementBlocked(item);
    if (!chain.every(current)) return;
    this.scheduleNext(course);
    for (const item of chain) {
      item.status = 'queued';
      item.nextCheckAt = course.nextCheckAt;
      item.lastResult = { checkedAt: nowIso(), message: '保留只读观察，等待更高顺位明确满员', diagnostic: makeDiagnostic('secured_watch') };
    }
    for (const item of chain) {
      if (!current(item)) return;
      item.status = 'checking';
      item.lastError = null;
      let search;
      try {
        search = await this.checkSnipFull(item, pages, token);
        if (!current(item)) return;
        if (!search) search = await this.searchCourse(item);
      } catch (error) {
        if (!current(item)) return;
        item.status = 'queued';
        item.lastResult = { checkedAt: nowIso(), message: '只读观察暂不可用', diagnostic: classifyError(error) };
        break;
      }
      if (!current(item)) return;
      const matches = (search.matches || []).filter(row => row.teachingClassId === item.teachingClassId).map(assessCourseResult);
      if (this.checkChoiceLock(item, matches)) return;
      const full = matches.length > 0 && matches.every(result => result.reliable && result.isFull && !result.alreadySelected);
      const available = matches.some(result => result.available);
      const locked = matches.some(result => result.reliable && !result.alreadySelected && result.remaining > 0 &&
        (result.disabled || result.isConflict || result.choiceVisible === false));
      let result = '余量待核对';
      item.status = 'not-found';
      if (available) {
        result = '当前有余量';
        item.status = 'available';
      } else if (full) {
        result = '已满员';
        item.status = 'full';
      } else if (locked) {
        result = '有余量，当前不可选';
        item.status = 'queued';
      }
      const message = '组内已选中第 ' + item.securedRank + ' 顺位，本目标顺位更高，班号 ' + item.teachingClassId + ' ' + result + '，仅只读观察';
      item.lastResult = {
        checkedAt: nowIso(), message, diagnostic: makeDiagnostic('secured_watch', message),
        matches: matches.map(({ row, choice, ...summary }) => summary),
        timing: { searchMs: search.durationMs, pagesScanned: search.pagesScanned },
      };
      if (available && matches.length === 1 && matches[0].choiceExists !== false && chain.every(current)) {
        this.queueSecuredReplacement(chain, item);
      }
      if (!full) break;
    }
    this.persistAndEmit();
  }

  async checkSnipCourse(course, snipPages = new Map()) {
    if (!course || !this.findStoredTask(course) || this.replacementBlocked(course)) return;
    const runModeToken = this.modeToken(this.modeOf(course));
    if (!this.modeTokenValid(runModeToken)) return;
    if (course.pendingVerification || course.status === 'pending-verification') {
      return this.recheckPendingCourse(course, this.store.state, runModeToken);
    }
    if (course.replacement?.securedRank != null && !course.replacement.original) {
      return this.holdReplacement(course, '原课信息不完整，已停止替换');
    }
    if (course.securedWatch) return this.checkSecuredWatch(course, runModeToken, snipPages);
    // 单次确认在重查前消费，查询失败、重新满员或退选回执不明均不能复用。
    const approval = this.replacementConfirms.get(course.replacement?.group);
    if (approval) this.replacementConfirms.delete(approval.prompt.groupKey);
    if (this.needsLabChoice(course)) return;
    this.updateRuntime({ currentCourseId: course.id, lastCheckAt: nowIso(), message: this.isDryRun(course) ? `演练只读检查 ${course.courseNumber}` : `正在检查 ${course.courseNumber}` });
    course.status = 'checking';
    course.lastError = null;
    this.store.save();
    let search = approval ? null : await this.checkSnipFull(course, snipPages, runModeToken);
    if (!this.modeTokenValid(runModeToken)) return this.abortStoppedModeCheck(course, runModeToken);
    if (this.findStoredTask(course) !== course || course.status !== 'checking') return;
    if (!search) {
      snipPages.clear();
      if (!this.selectionReady || !await this.isSelectionApp()) await this.refreshSnipCourseData();
      if (!this.modeTokenValid(runModeToken)) return this.abortStoppedModeCheck(course, runModeToken);
      if (this.findStoredTask(course) !== course || course.status !== 'checking') return;
      search = await this.searchCourse(course);
    }
    if (!this.modeTokenValid(runModeToken)) return this.abortStoppedModeCheck(course, runModeToken);
    if (this.findStoredTask(course) !== course || course.status !== 'checking') return;
    const observedAt = this.now();
    const matches = search.matches;
    if (!matches.length) {
      course.status = 'not-found';
      const diagnostic = makeDiagnostic(
        'course_not_found',
        `课程列表返回 ${search.totalRows} 行，但没有匹配 ${course.courseNumber}${course.teachingClassId ? ` / ${course.teachingClassId}` : ''}。`,
      );
      course.lastResult = { checkedAt: nowIso(), message: diagnostic.title, diagnostic, timing: { searchMs: search.durationMs, pagesScanned: search.pagesScanned } };
      this.scheduleNext(course, false);
      this.store.save();
      this.updateRuntime({ diagnostic });
      this.log('warn', `${course.courseNumber} 未找到匹配结果`);
      return;
    }

    if (this.checkChoiceLock(course, matches)) return;
    const summaries = matches.map(assessCourseResult);
    const publicMatches = summaries.map(({ row, choice, ...result }) => result);

    const alreadySelected = summaries.find(result => result.alreadySelected);
    if (alreadySelected) {
      if (this.needsLabChoice(course, alreadySelected)) return;
      return this.verifyDisplayedSelection(course, runModeToken);
    }

    if (summaries.some(result => !result.reliable)) {
      const diagnostic = makeDiagnostic(
        'response_unreliable',
        '课程存在，但容量、可选标记或页面字段互相矛盾。本轮已安全停止点击。',
        JSON.stringify(publicMatches),
      );
      course.status = 'error';
      course.lastResult = { checkedAt: nowIso(), matches: publicMatches, message: diagnostic.title, diagnostic, timing: { searchMs: search.durationMs, pagesScanned: search.pagesScanned } };
      this.scheduleNext(course, true);
      this.store.save();
      this.updateRuntime({ diagnostic });
      this.log('error', `${course.courseNumber} 返回结果无法可靠识别，未执行选课`, { matches: publicMatches });
      return;
    }

    // 无替换蹲课每轮先逐门核对学分：不够只暂停该门，其他蹲课继续。
    if (!course.replacement && !this.applySnipCreditGate(course)) return;
    if (!course.replacement) {
      const peer = this.snipPeerConflict(course);
      if (peer && (Number(peer.order) || 0) < (Number(course.order) || 0)) {
        const message = '与其他无替换蹲课目标冲突（' + (peer.courseNumber || peer.teachingClassId) + '），请调整顺序或改用替换型蹲课';
        const diagnostic = makeDiagnostic('snip_peer_conflict', message);
        course.status = 'paused';
        course.nextCheckAt = this.now() + 5 * 60_000;
        course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message, diagnostic };
        this.persistAndEmit();
        this.updateRuntime({ diagnostic });
        return;
      }
    }

    const available = summaries.find(result => result.available);
    const blocked = !available && summaries.some(result => result.isConflict || (!result.isFull && result.disabled));
    const diagnostic = makeDiagnostic(
      available ? 'submitting' : blocked ? 'course_blocked' : 'course_full',
      available
        ? `教学班 ${available.teachingClassId || '未知'} 可选。`
        : publicMatches.map(result => `${result.teachingClassId || '未标班号'}：${result.capacityText || '无容量文字'}${result.isConflict ? '，存在冲突' : ''}`).join('；'),
    );
    course.status = available ? 'available' : blocked ? 'manual' : 'full';
    course.lastResult = {
      checkedAt: nowIso(),
      matches: publicMatches,
      message: diagnostic.title,
      diagnostic,
      timing: { searchMs: search.durationMs, pagesScanned: search.pagesScanned },
    };
    if (!available && course.replacement?.securedRank != null && summaries.every(result => result.isFull)) {
      this.holdSecuredWatch(course, course.replacement.securedRank, course.replacement.original.courseNumber);
    }
    if (!available) this.scheduleNext(course, false);
    this.store.save();
    this.updateRuntime({ diagnostic });

    if (!available) {
      this.log('info', `${course.courseNumber} 当前无余量`, { matches: course.lastResult.matches });
      return;
    }

    if (this.needsLabChoice(course, available)) return;
    if (this.isDryRun(course)) {
      course.status = 'dry-run-ok';
      course.lastResult.message = `演练发现可选教学班 ${available.teachingClassId}（演练模式未点击选择/确认，0 提交）`;
      course.lastResult.diagnostic = makeDiagnostic('dry_run_ok', course.lastResult.message);
      this.scheduleNext(course, false);
      this.store.save();
      this.updateRuntime({ diagnostic: course.lastResult.diagnostic });
      this.log('info', course.lastResult.message);
      return;
    }

    if (!course.teachingClassId) {
      course.status = 'manual';
      course.nextCheckAt = this.now() + 5 * 60_000;
      course.lastResult.message = '未指定具体教学班号：为避免自动选择首个班，请在工作台确认教学班号后再执行';
      this.persistAndEmit();
      return;
    }

    const pf = await this.preflightCourseExecution(course, runModeToken);
    if (pf.handled) await pf.handled;
    if (!pf.ok || !this.findStoredTask(course) || !this.modeTokenValid(runModeToken)) return this.abortStoppedModeCheck(course, runModeToken);

    if (course.replacement) {
      const before = await this.replacementSelections(course, runModeToken);
      if (!this.modeTokenValid(runModeToken) || this.findStoredTask(course) !== course) return;
      if (!before || before.target || (course.replacement.original && !before.original)) {
        this.holdReplacement(course, '请核对登录学号、自动确认及原课和目标班的已选状态，再解除替换重新设置');
        return;
      }
      const branch = this.replacementBranch(course, before);
      if (branch.branch === 'hold' || branch.branch === 'review') {
        this.holdReplacement(course, branch.message || '替换计划无法安全执行，请核对后解除替换');
        return;
      }
      if (branch.branch === 'select-target' && !this.applySnipCreditGate(course)) return;
      if (branch.branch === 'withdraw-then-select') {
        // 高风险分支：原课与目标冲突或保留原课时学分不够，必须先退原课再抢目标。
        // 退选回执成功仍要完整核验原课消失；退选不明立即停组只读核对，绝不重复退选。
        const expiresAt = observedAt + 2000 * (Number(this.store.state.settings.snipMinSeconds) || 20);
        if (this.now() > expiresAt || (approval && (!approval.accepted || !this.currentReplacement(approval))) ||
            matches.length !== 1 || available.teachingClassId !== course.teachingClassId || !(available.remaining > 0)) {
          return this.holdReplacement(course, '确认或余量证据失效，已保留原课，请重新观察');
        }
        if (!approval) return this.requestReplacementConfirm(course, runModeToken, branch.reason);
        const withdrawStateRef = this.store.state;
        const withdrawProfileId = this.store.activeProfileId;
        course.submissionInFlight = true;
        course.replacement.withdrawalInFlight = {
          startedAt: nowIso(),
          teachingClassId: String(course.replacement.original?.teachingClassId || ''),
          batchCode: String(course.replacement.original?.batchCode || ''),
        };
        try {
          this.store.save();
        } catch (error) {
          course.submissionInFlight = false;
          delete course.replacement.withdrawalInFlight;
          course.replacement.review = true;
          course.status = 'manual';
          course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message: '退选状态保存失败，未发送退选，已保留原课' };
          this.persistAndEmit();
          return;
        }
        this.emit('state', this.publicState());
        let withdrawal;
        try {
          withdrawal = await this.deleteOriginalByApi(course, runModeToken, { approval, expiresAt });
        } catch (error) {
          withdrawal = { ok: false, uncertain: true, message: (error && error.message) || '退选请求异常，结果未知' };
        }
        // 退选后的复查也可能被停止或切档打断，直到复查结束才清除在途标记。
        let afterDrop;
        if (withdrawal.ok && this.store.state === withdrawStateRef && this.modeTokenValid(runModeToken) &&
            this.findStoredTask(course) === course) {
          afterDrop = await this.replacementSelections(course, runModeToken).catch(() => null);
        }
        if (this.store.state !== withdrawStateRef) {
          course.submissionInFlight = false;
          if (course.replacement) delete course.replacement.withdrawalInFlight;
          this.lateResults.push({
            profileId: withdrawProfileId, courseId: course.id,
            reason: '切档时在途退选未确认',
            message: withdrawal?.ok ? '原课退选已完成，切档后未继续选目标班' : ('退选结果未知：' + (withdrawal?.message || '禁止重复退选，请在学校核对')),
            updatedAt: nowIso(), teachingClassId: course.teachingClassId || '', testTeachingClassId: course.testTeachingClassId || '',
            term: course.term || '', batchCode: course.batchCode || '', attempts: Number(course.attempts) || 0,
          });
          if (this.lateResults.length > 100) this.lateResults.shift();
          return;
        }
        const stored = this.findStoredTask(course);
        if (!stored?.replacement || stored.replacement.group !== approval.plan.group) return;
        const stopped = !this.modeTokenValid(runModeToken) || stored !== course;
        delete stored.replacement.withdrawalInFlight;
        stored.submissionInFlight = false;
        if (!withdrawal.ok) {
          const reason = stopped ? '任务已停止，' : '';
          return this.holdReplacement(stored, reason + (withdrawal.message || '原课退选未确认') + '；替换组已停止，请只读核对，禁止重复退选');
        }
        stored.replacement.originalWithdrawn = true;
        this.adjustTermCreditsForOriginal(stored.replacement.original);
        if (stopped) return this.holdReplacement(stored, '原课已退选，任务已停止，未继续提交目标班，请人工核对目标班');
        if (!afterDrop || afterDrop.target || afterDrop.original) {
          this.holdReplacement(course, '原课已退选，但目标班/已选结果复核不一致，请只读核对，禁止重复退选');
          return;
        }
        course.lastResult = {
          ...(course.lastResult || {}), checkedAt: nowIso(),
          message: '原课已退选，立即选目标班 ' + course.teachingClassId,
          diagnostic: makeDiagnostic('snip_original_withdrawn', '已核验原课退选，立即选目标班'),
        };
        this.persistAndEmit();
      }
    } else if (!this.applySnipCreditGate(course)) {
      return;
    }
    const { row: _row, choice: _choice, ...availableData } = available;
    this.log('success', `${course.courseNumber} 发现本人确认的教学班可选`, availableData);
    const attemptStartedAt = this.now();
    course.attempts = (Number(course.attempts) || 0) + 1;
    course.submissionInFlight = true;
    if (this.store.state.settings.creditTerm) course.creditPending = true;
    this.persistAndEmit();
    const token = this.runSeq;
    const stateRef = this.store.state;
    let attempt;
    try {
      attempt = await this.attemptEnrollment(course, available);
    } catch (error) {
      attempt = { success: false, uncertain: true, kind: 'ambiguous', message: error.message || '点击提交异常' };
    }
    if (token !== this.runSeq || this.store.state !== stateRef || !this.modeTokenValid(runModeToken)) {
      this.recordPendingVerification(course, '停止/切档时在途点击未确认', '停止或切换档案时存在在途选课操作：已保留待核验记录防重发', stateRef);
      return;
    }
    course.lastResult.timing.attemptMs = this.now() - attemptStartedAt;
    await this.handlePostSubmitAttempt(course, attempt, available, stateRef, token, runModeToken);
    if (course.replacement?.originalWithdrawn && this.findStoredTask(course) === course &&
        !course.pendingVerification && course.status !== 'verifying' && !TERMINAL_TASK_STATUSES.has(course.status) &&
        !this.knownSelectedRows.some(row => CourseRules.isExactResultMatch(row, course))) {
      this.holdReplacement(course, '原课已退选，但目标班未确认选上（' + (course.lastResult?.message || '未返回成功') + '）：请人工核对，不能恢复原课');
    }
  }

  haltForCreditLimit(course, message, evidence = []) {
    const detail = String(message || '学校返回已达到学分上限').slice(0, 500);
    const diagnostic = makeDiagnostic('credit_limit_stopped', detail, JSON.stringify(evidence || []));
    course.status = 'manual';
    course.lastError = detail;
    course.lastResult = {
      ...(course.lastResult || {}),
      checkedAt: nowIso(),
      message: diagnostic.title,
      attemptEvidence: evidence || [],
      diagnostic,
    };
    this.store.save();
    this.running = false;
    this.runningModes.clear();
    this.log('error', `学校返回学分上限，已停止全部任务: ${detail}`);
    this.updateRuntime({
      running: false,
      ...this.runningModesPatch(),
      currentCourseId: course.id,
      message: '已达到学分上限，任务已停止',
      diagnostic,
    });
    this.beep(10);
    this.notify('任务已停止：达到学分上限', detail);
  }

  async processDueCourses(due) {
    const run = this.runSeq;
    const snipPages = new Map();
    const blockedGroups = new Set();
    const batch = [...new Set(due)];
    const candidates = sortDueCourses(batch, this.now(), this.store.state.settings.ignoreBatchOpenTime,
      { groupIndex: this.groupIndexOf() });
    // 已满首选可能在本轮备选成功后转为只读观察，到队尾再核对其新状态。
    const waiting = batch.filter(item => item.capacityRejected && item.status === 'manual');
    for (const course of [...candidates, ...waiting]) {
      if (course.fallbackFor && !course.pendingVerification && blockedGroups.has(course.fallbackFor)) continue;
      if (!this.running || run !== this.runSeq) break;
      if (this.findStoredTask(course) !== course || TERMINAL_TASK_STATUSES.has(course.status) ||
          course.groupCompleted || !this.inRunScope(course)) continue;
      if (!isCourseDueAt(course, this.now(), this.store.state.settings.ignoreBatchOpenTime)) continue;
      try {
        await this.checkCourse(course, snipPages);
        // 首选满员时若备选未能入队，等下一轮再按其他组的结果评估。
        if (course.capacityRejected && course.fallbackIds?.length &&
            ![...this.fallbackQueue].some(item => item.fallbackFor === course.id)) {
          blockedGroups.add(course.id);
        }
      } catch (error) {
        if (!this.running || this.findStoredTask(course) !== course) continue;
        if (course.submissionInFlight) {
          this.recordPendingVerification(course, '提交期间发生异常', '请核验选课结果');
          continue;
        }
        const diagnostic = classifyError(error);
        course.status = 'error';
        course.lastError = error.message;
        course.lastResult = { ...(course.lastResult || {}), checkedAt: nowIso(), message: diagnostic.title, diagnostic };
        this.updateRuntime({ diagnostic });
        this.scheduleNext(course, true);
        this.log('error', course.courseNumber + ' 检查失败: ' + error.message, { url: safeUrl(this.page?.url()) });
        if (/登录|session|页面|Execution context|Target closed/i.test(error.message)) {
          this.markSelectionUnavailable(error.message);
          this.updateRuntime({ login: 'unknown' });
          course.status = 'queued';
          course.nextCheckAt = 0;
        }
        this.store.save();
      }
      this.emit('state', this.publicState());
    }
  }

  async runLoop(reopen = false) {
    if (reopen && !this.running && !this.loginTarget && this.page && !this.page.isClosed()) {
      await this.page.goto(LOGIN_URL, { waitUntil: 'commit', timeout: 30_000 });
      if (!this.browserActive) return;
    }
    await this.ensureBrowser();
    while (this.browserActive) {
      try {
        if (!this.running && this.runtime.login === 'ok') {
          // 仅登录时等待显式启动、预约到点或关闭浏览器，不轮询课程。
          await new Promise(resolve => { this.resumeLoop = resolve; });
          this.resumeLoop = null;
          continue;
        }
        await this.ensureBrowser();
        if (!this.browserActive) break;
        if (!await this.recoverLogin()) {
          if (!this.browserActive) break;
          await this.sleep(5_000);
          continue;
        }
        if (!this.running) continue;
        this.stopGrabAtLimit();
        if (!this.running) continue;
        let active = this.activeCourses();
        if (!active.length) {
          if (this.runTaskIds && !this.replacementConfirms.size) {
            this.finishTasks();
            continue;
          }
          this.updateRuntime({ currentCourseId: null, message: '等待添加课程（或所有目标已暂停/到达终态）' });
          await this.sleep(1_000);
          continue;
        }
        await this.preheatGrabAfterEntry(active.filter(course => !course.pendingVerification && !course.securedWatch && !this.isDryRun(course)));
        if (!this.running) continue;
        active = this.activeCourses();
        if (!active.length) {
          if (this.runTaskIds && !this.replacementConfirms.size) {
            this.finishTasks();
            continue;
          }
          this.updateRuntime({ currentCourseId: null, message: '等待添加课程' });
          await this.sleep(250);
          continue;
        }
        await this.maintainGrabReadiness(active);
        if (!this.running) continue;
        await this.preheatGrabCourses(active.filter(course => !course.pendingVerification && !course.securedWatch));
        if (!this.running) continue;
        active = this.activeCourses();
        const now = this.now();
        for (const course of active) {
          if (course.pendingVerification || course.status === 'pending-verification') continue; // 待核验只查结果，由 nextCheckAt 控制频率
          // ignoreBatchOpenTime 打开时也不按 startAt 压回 scheduled（默认关闭，保持原行为）。
          if (!this.store.state.settings.ignoreBatchOpenTime && this.modeOf(course) === 'grab' && course.startAt && new Date(course.startAt).getTime() > now && course.status !== 'dry-run-ok') {
            course.status = this.grabWarmups.has(course.id) ? 'preheated' : 'scheduled';
            course.nextCheckAt = new Date(course.startAt).getTime();
          }
          // 退避中的 grab 保留 course.nextCheckAt，不再强制清零立即重发
        }
        const due = active.filter(course => isCourseDueAt(course, now, this.store.state.settings.ignoreBatchOpenTime));
        if (!due.length) {
          if (active.every(course => course.nextCheckAt - this.now() > 15_000)) await this.checkIdleSession();
          const waitMs = Math.max(250, Math.min(...active.map(course => course.nextCheckAt - this.now()), 1_000));
          await this.sleep(waitMs);
          continue;
        }
        await this.processDueCourses(due);
        // 同一批仍全部到期时让出事件循环，避免跳过任务后连续空转。
        if (this.running && due.every(course => isCourseDueAt(course, now, this.store.state.settings.ignoreBatchOpenTime))) await this.sleep(10);
      } catch (error) {
        if (!this.browserActive) break;
        this.updateRuntime({ diagnostic: classifyError(error) });
        this.log('error', `循环恢复中: ${error.message}`);
        await this.sleep(10_000);
      }
    }
    if (this.runtime.running) {
      this.runningModes.clear();
      this.updateRuntime({ running: false, ...this.runningModesPatch(), currentCourseId: null, message: '已停止' });
    }
  }

  beep(times = 3) {
    let count = 0;
    const timer = setInterval(() => {
      process.stdout.write('\x07');
      if (++count >= times) clearInterval(timer);
    }, 220);
  }

  notify(title, message) {
    if (process.platform !== 'win32') return;
    const safeTitle = title.replace(/'/g, "''");
    const safeMessage = message.replace(/'/g, "''");
    const script = `[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null; ` +
      `$x=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent(0); ` +
      `$t=$x.GetElementsByTagName('text'); $t.Item(0).AppendChild($x.CreateTextNode('${safeTitle}')) > $null; ` +
      `$t.Item(1).AppendChild($x.CreateTextNode('${safeMessage}')) > $null; ` +
      `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('JNU Course Keeper').Show([Windows.UI.Notifications.ToastNotification]::new($x))`;
    try {
      const child = spawn('powershell.exe', ['-NoProfile', '-Command', script], { detached: true, stdio: 'ignore' });
      child.unref();
    } catch (_) {}
  }
}

module.exports = {
  CourseAgent,
  sortDueCourses,
  isCourseDueAt,
  parseCapacity,
  assessCourseResult,
  responseSignals,
  classifyError,
  makeDiagnostic,
  needsFinalGrabPreheat,
  isCreditLimitMessage,
  isLoginGuideUrl,
  isCourseSearchResponse,
  isAccessDeniedMessage,
  executableFromOpenCommand,
  isChromiumExecutable,
  PORTALS,
  safeUrl,
};
