'use strict';

// 三方核算：培养方案（要求） × 学业完成情况（学校口径） × 历次成绩（逐门明细）。
// 纯函数，无网络、无 DOM，可离线回归；数据结构见 three-way-reconciliation.md。
const DEFAULTS = Object.freeze({
  englishExclusive: ['大学英语（高级）', '大学英语（中级）', '大学英语高级', '大学英语中级'],
  recognition: { minGradeYear: 2026, categories: ['通识教育必修课', '通识教育选修课', '通识教育'] },
});

function text(value) { return String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim(); }
function num(value) { const n = Number(value); return Number.isFinite(n) ? n : 0; }
function round2(value) { return Math.round(value * 100) / 100; }

function courseKey(attempt) {
  const code = text(attempt.courseCode);
  return code ? 'code:' + JSON.stringify([code, String(attempt.courseName || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '')]) : 'name:' + text(attempt.courseName);
}

function matches(attempt, requirement) {
  const match = requirement.match || {};
  const categories = Array.isArray(match.category) ? match.category.map(text) : [];
  const groups = Array.isArray(match.group) ? match.group.map(text) : [];
  if (!categories.length && !groups.length) return false;
  if (categories.length && categories.indexOf(text(attempt.category)) === -1) return false;
  if (groups.length && groups.indexOf(text(attempt.group)) === -1) return false;
  return true;
}

function dedupePassed(attempts) {
  const all = new Map();
  const passed = new Map();
  for (const attempt of attempts) {
    const key = courseKey(attempt);
    if (!all.has(key)) all.set(key, []);
    all.get(key).push(attempt);
    if (attempt.passed && !passed.has(key)) passed.set(key, attempt);
  }
  return { all, passed };
}

// 课程/模块名称宽松匹配：真站点的方案名与学校学业完成名可能差「课程/课/教育」等后缀或括号写法。

// 学期宽松比较：2024-2025-1 / 2024-2025学年第一学期 / 2024-2025学年第1学期 视为同一学期。
function termKey(value) {
  const raw = text(value).replace(/\s+/g, '');
  const code = /^(\d{4})-(\d{4})-(\d)$/.exec(raw);
  if (code) return code[1] + '-' + code[2] + '-' + code[3];
  const cn = /^(\d{4})-(\d{4})学年(?:第)?([一二三1-3])学期/.exec(raw);
  if (cn) {
    const map = { 一: '1', 二: '2', 三: '3' };
    return cn[1] + '-' + cn[2] + '-' + (map[cn[3]] || cn[3]);
  }
  return '';
}

function normalizeCategoryName(value) {
  return text(value).replace(/[（）()【】\[\]\s]/g, '').replace(/课程$|课$/g, '');
}

function findCategory(map, name) {
  const exact = map.get(text(name));
  if (exact) return exact;
  const target = normalizeCategoryName(name);
  if (!target) return null;
  for (const [key, value] of map.entries()) {
    const normalized = normalizeCategoryName(key);
    if (normalized && (normalized === target || normalized.includes(target) || target.includes(normalized))) return value;
  }
  return null;
}

// 大学英语高级/中级：兼容「大学英语（高级）」「大学英语高级Ⅰ」「大学英语(中级)」等写法。
function isEnglishPairName(name, aliases) {
  const clean = normalizeCategoryName(name);
  if (aliases.some(alias => clean === normalizeCategoryName(alias))) return true;
  return /^大学英语/.test(clean) && /高级|中级/.test(clean);
}

function englishPairOf(attempts, names) {
  const found = new Map();
  for (const attempt of attempts) {
    if (!attempt.passed) continue;
    const name = text(attempt.courseName);
    if (!isEnglishPairName(name, names)) continue;
    const key = courseKey(attempt);
    if (!found.has(key)) found.set(key, attempt);
  }
  return found;
}

function isRecognitionCourse(attempt, gradeYear, rule) {
  if (!rule || !Number.isFinite(Number(gradeYear))) return false;
  if (Number(gradeYear) < Number(rule.minGradeYear)) return false;
  const category = text(attempt.category);
  return (rule.categories || []).some(item => category.includes(text(item)));
}


// 按 requirement（含子要求）汇总：子要求各自统计，父级按“去重后的课程并集”统计，避免同一门课在父子两处重复计分。
function summarizeRequirementNode(requirement, counted, options) {
  const recordKnown = !options || options.recordKnown !== false;
  const creditsOf = (list) => round2(list.reduce((sum, attempt) => sum + attempt.credits, 0));
  const subs = Array.isArray(requirement.subRequirements) ? requirement.subRequirements : [];
  if (!subs.length) {
    const matched = [...counted.values()].filter(attempt => matches(attempt, requirement));
    return { matched, children: [] };
  }
  const seen = new Set();
  const matched = [];
  const children = subs.map(sub => {
    const selfMatched = [...counted.values()].filter(attempt => matches(attempt, sub));
    const childMatched = [];
    const childSeen = new Set();
    for (const attempt of selfMatched) {
      const key = courseKey(attempt);
      if (!childSeen.has(key)) { childSeen.add(key); childMatched.push(attempt); }
      if (!seen.has(key)) { seen.add(key); matched.push(attempt); }
    }
    const required = num(sub.minCredits);
    const earned = creditsOf(childMatched);
    return {
      requirementId: text(sub.id),
      name: text(sub.name),
      kind: text(sub.kind) || 'knowledge-group',
      mandatory: sub.mandatory !== false,
      required,
      earned,
      remaining: round2(Math.max(0, required - earned)),
      sufficient: earned >= required,
      earnedKnown: recordKnown,
      courses: childMatched.length,
    };
  });
  const parentOnly = [...counted.values()].filter(attempt => matches(attempt, requirement) && !seen.has(courseKey(attempt)));
  for (const attempt of parentOnly) matched.push(attempt);
  return { matched, children };
}

function reconcileThreeWay(input = {}, options = {}) {
  const settings = { ...DEFAULTS, ...options };
  const program = input.program || {};
  const record = input.record || {};
  const progress = input.progress || {};
  const gradeYear = Number(input.gradeYear ?? program.gradeYear ?? record.gradeYear ?? NaN);
  const attempts = (Array.isArray(record.attempts) ? record.attempts : []).map(attempt => ({
    courseName: text(attempt.courseName),
    courseCode: text(attempt.courseCode),
    credits: num(attempt.credits),
    term: text(attempt.term),
    category: text(attempt.category),
    group: text(attempt.group),
    passed: attempt.passed === true,
  })).filter(attempt => attempt.courseName);

  const { all, passed } = dedupePassed(attempts);
  // 成绩读取失败与「确实没有成绩」必须区分：前者只能报缺失，不能据此判缺学分。
  const recordKnown = record.ok !== false;
  const items = [];
  if (!recordKnown) {
    items.push({ code: 'grade_record_missing', level: 'warn', name: '成绩记录',
      message: '成绩未读到（' + (text(record.error) || '读取失败') + '），未做学分抵扣与缺学分判断', credits: 0 });
  }

  // 规则一：大学英语高级/中级二选一，同时通过只计一次。
  const english = englishPairOf(attempts, settings.englishExclusive);
  let englishDuplicateCredits = 0;
  if (english.size > 1) {
    const entries = [...english.values()];
    englishDuplicateCredits = entries.slice(1).reduce((sum, attempt) => sum + attempt.credits, 0);
    items.push({
      code: 'english_exclusive_pair',
      level: 'warn',
      name: entries.map(attempt => attempt.courseName).join(' / '),
      message: '大学英语高级与中级为二选一关系，已按一门计入，重复学分 ' + round2(englishDuplicateCredits) + ' 未计入',
      credits: round2(englishDuplicateCredits),
    });
  }
  // 英语二选一落定后的“计入集合”：重复的那门既不进总学分，也不进任何模块。
  const counted = new Map(passed);
  if (english.size > 1) {
    for (const extra of [...english.values()].slice(1)) counted.delete(courseKey(extra));
  }
  const earnedFromRecord = round2([...counted.values()].reduce((sum, attempt) => sum + attempt.credits, 0));

  // 模块对账：培养方案要求 vs 成绩明细 vs 学业完成情况。
  const progressCategories = new Map((Array.isArray(progress.categories) ? progress.categories : []).map(category => [text(category.name), category]));
  const modules = (Array.isArray(program.requirements) ? program.requirements : []).map(requirement => {
    const summary = summarizeRequirementNode(requirement, counted, { recordKnown });
    const earned = round2(summary.matched.reduce((sum, attempt) => sum + attempt.credits, 0));
    const school = findCategory(progressCategories, requirement.name);
    const required = num(requirement.minCredits);
    const schoolEarned = school ? num(school.earnedCredits) : null;
    const node = {
      requirementId: text(requirement.id),
      name: text(requirement.name),
      dimension: text(requirement.dimension) || 'category',
      required,
      earned,
      remaining: round2(Math.max(0, required - earned)),
      sufficient: earned >= required,
      // 成绩未读到时，学分与欠修都是「未知」，不能当成 0 学分欠修。
      earnedKnown: recordKnown,
      schoolEarned,
      difference: schoolEarned === null ? null : round2(schoolEarned - earned),
    };
    if (summary.children.length) {
      node.subRequirements = summary.children;
      for (const child of summary.children) {
        if (recordKnown && child.mandatory && !child.sufficient) {
          items.push({ code: 'missing_required', level: 'warn', name: node.name + ' · ' + child.name,
            message: '子要求「' + child.name + '」还缺 ' + child.remaining + ' 学分（要求 ' + child.required + '）', credits: child.remaining });
        }
      }
    }
    if (node.difference !== null && Math.abs(node.difference) >= 0.005) {
      items.push({
        code: 'school_vs_record_diff',
        level: 'info',
        name: node.name,
        message: '学校学业完成的已修学分（' + schoolEarned + '）与成绩明细核算（' + earned + '）不一致',
        credits: node.difference,
      });
    }
    if (recordKnown && !node.sufficient) {
      items.push({
        code: 'missing_required',
        level: 'warn',
        name: node.name,
        message: '培养方案要求 ' + required + ' 学分，成绩明细只核算到 ' + earned + ' 学分，缺 ' + node.remaining + ' 学分',
        credits: node.remaining,
      });
    }
    return node;
  });

  // 方案未覆盖的已通过课程。
  const requirements = Array.isArray(program.requirements) ? program.requirements : [];
  for (const attempt of counted.values()) {
    if (requirements.some(requirement => matches(attempt, requirement))) continue;
    items.push({
      code: 'unclassified_course',
      level: 'info',
      name: attempt.courseName,
      message: '成绩里有该课程，但培养方案没有任何模块能匹配它（课程性质/课程组为空或不在方案里）',
      credits: attempt.credits,
    });
  }

  // 学期一致性：培养方案声明的学期与本档案当前学期不一致时，先提醒再谈差额。
  const planTerm = termKey(program.term || program.creditTerm || '');
  const liveTerm = termKey(progress.currentTerm || progress.selectionTerm || progress.term || '');
  if (planTerm && liveTerm && planTerm !== liveTerm) {
    items.push({ code: 'plan_term_mismatch', level: 'warn', name: planTerm + ' / ' + liveTerm,
      message: '培养方案学期（' + planTerm + '）与本档案当前学期（' + liveTerm + '）不一致，差额可能没有可比性', credits: 0 });
  }

  // 重修、课程性质变化与学期覆盖。
  items.push(...attemptAnomalies(all, gradeYear, settings));
  const termInfo = termTotalsOf(attempts);
  items.push(...termInfo.items);

  const schoolEarned = progress.earnedCredits === null || progress.earnedCredits === undefined ? null : num(progress.earnedCredits);
  return {
    totals: {
      planCredits: num(program.totalCredits),
      recordEarned: earnedFromRecord,
      schoolRequired: progress.requiredCredits === null || progress.requiredCredits === undefined ? null : num(progress.requiredCredits),
      schoolEarned,
      remainingToGraduate: round2(Math.max(0, num(program.totalCredits) - earnedFromRecord)),
      difference: schoolEarned === null ? null : round2(schoolEarned - earnedFromRecord),
    },
    modules,
    termTotals: termInfo.termTotals,
    items,
    recordKnown,
    level: items.some(item => item.level === 'warn') ? 'warn' : 'ok',
  };
}

// 把 114 planner 的 credit-audit 当“方案侧 + 引擎侧”的第四个口径接进来：
// audit 自带 required/earned 但没有 match 规则，所以模块层只做 audit ↔ 学校 的口径比对，
// 逐门明细仍按 record 重算，用于总量与规则（英语二选一、重修认定）。
function fromCreditAudit(audit = {}) {
  const totals = audit.totals || {};
  const requirements = Array.isArray(audit.requirements) ? audit.requirements : [];
  const mapNode = (item, withSub) => {
    const node = {
      id: text(item.requirementId) || text(item.id),
      name: text(item.name),
      required: num(item.required !== undefined ? item.required : item.minCredits),
      plannerEarned: item.earned === null || item.earned === undefined ? null : num(item.earned),
      plannerRemaining: item.remaining === null || item.remaining === undefined ? null : num(item.remaining),
    };
    if (withSub && Array.isArray(item.subRequirements) && item.subRequirements.length) {
      node.subRequirements = item.subRequirements.map(sub => ({
        ...mapNode(sub, false),
        kind: text(sub.kind) || 'knowledge-group',
        mandatory: sub.mandatory !== false,
      }));
    }
    return node;
  };
  return {
    programId: text(audit.programId),
    planCredits: num(totals.planCredits),
    plannerEarned: totals.earnedCredits === null || totals.earnedCredits === undefined ? null : num(totals.earnedCredits),
    requirements: requirements.map(item => mapNode(item, true)),
    unclassified: Array.isArray(audit.unclassified) ? audit.unclassified.map(text).filter(Boolean) : [],
    warnings: Array.isArray(audit.warnings) ? audit.warnings.map(entry => text(entry && entry.message ? entry.message : entry)).filter(Boolean) : [],
  };
}

function reconcileWithAudit(input = {}, options = {}) {
  const settings = { ...DEFAULTS, ...options };
  const audit = fromCreditAudit(input.audit || {});
  const progress = input.progress || {};
  const record = input.record || {};
  const gradeYear = Number(input.gradeYear ?? NaN);
  const attempts = (Array.isArray(record.attempts) ? record.attempts : []).map(item => ({
    courseName: text(item.courseName), courseCode: text(item.courseCode), credits: num(item.credits),
    term: text(item.term), category: text(item.category), group: text(item.group), passed: item.passed === true,
  })).filter(item => item.courseName);
  const { all, passed } = dedupePassed(attempts);
  const recordKnown = record.ok !== false;
  const english = englishPairOf(attempts, settings.englishExclusive);
  const counted = new Map(passed);
  if (english.size > 1) for (const extra of [...english.values()].slice(1)) counted.delete(courseKey(extra));
  const recordEarned = round2([...counted.values()].reduce((sum, item) => sum + item.credits, 0));

  const items = [];
  if (!recordKnown) {
    items.push({ code: 'grade_record_missing', level: 'warn', name: '成绩记录',
      message: '成绩未读到（' + (text(record.error) || '读取失败') + '），未做学分抵扣与缺学分判断', credits: 0 });
  }
  if (english.size > 1) {
    const entries = [...english.values()];
    const duplicates = round2(entries.slice(1).reduce((sum, item) => sum + item.credits, 0));
    items.push({ code: 'english_exclusive_pair', level: 'warn', name: entries.map(item => item.courseName).join(' / '),
      message: '大学英语高级与中级为二选一关系，已按一门计入，重复学分 ' + duplicates + ' 未计入', credits: duplicates });
  }
  const schoolCategories = new Map((Array.isArray(progress.categories) ? progress.categories : []).map(item => [text(item.name), item]));
  const modules = audit.requirements.map(requirement => {
    const school = findCategory(schoolCategories, requirement.name);
    const schoolEarned = school ? num(school.earnedCredits) : null;
    const node = {
      requirementId: requirement.id,
      name: requirement.name,
      required: requirement.required,
      plannerEarned: requirement.plannerEarned,
      plannerRemaining: requirement.plannerRemaining,
      schoolEarned,
      difference: schoolEarned === null || requirement.plannerEarned === null ? null : round2(schoolEarned - requirement.plannerEarned),
      currentCredits: school && school.currentCredits !== null && school.currentCredits !== undefined ? num(school.currentCredits) : null,
    };
    if (Array.isArray(requirement.subRequirements) && requirement.subRequirements.length) {
      node.subRequirements = requirement.subRequirements.map(sub => {
        const remaining = sub.plannerRemaining !== null ? sub.plannerRemaining
          : (sub.plannerEarned !== null ? round2(Math.max(0, sub.required - sub.plannerEarned)) : null);
        return {
          requirementId: sub.id,
          name: sub.name,
          kind: sub.kind,
          mandatory: sub.mandatory !== false,
          required: sub.required,
          plannerEarned: sub.plannerEarned,
          plannerRemaining: remaining,
          remaining,
          sufficient: remaining === null ? null : remaining <= 0,
        };
      });
      for (const child of node.subRequirements) {
        if (child.mandatory && child.remaining !== null && child.remaining > 0) {
          items.push({ code: 'missing_required', level: 'warn', name: node.name + ' · ' + child.name,
            message: '子要求「' + child.name + '」还缺 ' + child.remaining + ' 学分（要求 ' + child.required + '）', credits: child.remaining });
        }
      }
    }
    if (node.difference !== null && Math.abs(node.difference) >= 0.005) {
      items.push({ code: 'school_vs_planner_diff', level: 'info', name: node.name,
        message: '学校学业完成（' + schoolEarned + '）与培养方案核算（' + requirement.plannerEarned + '）不一致', credits: node.difference });
    }
    if (node.plannerRemaining !== null && node.plannerRemaining > 0) {
      items.push({ code: 'missing_required', level: 'warn', name: node.name,
        message: '方案还缺 ' + node.plannerRemaining + ' 学分（要求 ' + requirement.required + '，方案引擎已算 ' + requirement.plannerEarned + '）', credits: node.plannerRemaining });
    }
    return node;
  });

  for (const name of audit.unclassified) {
    items.push({ code: 'unclassified_course', level: 'info', name, message: '该已通过课程未匹配培养方案中的模块', credits: 0 });
  }
  for (const warning of audit.warnings) items.push({ code: 'planner_warning', level: 'info', name: '', message: warning, credits: 0 });
  items.push(...attemptAnomalies(all, gradeYear, settings));
  const termInfo = termTotalsOf(attempts);
  items.push(...termInfo.items);

  const schoolEarnedTotal = progress.earnedCredits === null || progress.earnedCredits === undefined ? null : num(progress.earnedCredits);
  return {
    programId: audit.programId,
    totals: {
      planCredits: audit.planCredits,
      plannerEarned: audit.plannerEarned,
      recordEarned: recordKnown ? recordEarned : null,
      schoolRequired: progress.requiredCredits === null || progress.requiredCredits === undefined ? null : num(progress.requiredCredits),
      schoolEarned: schoolEarnedTotal,
      schoolCurrent: progress.currentCredits === null || progress.currentCredits === undefined ? null : num(progress.currentCredits),
      plannerVsRecord: recordKnown && audit.plannerEarned !== null ? round2(audit.plannerEarned - recordEarned) : null,
      schoolVsRecord: recordKnown && schoolEarnedTotal !== null ? round2(schoolEarnedTotal - recordEarned) : null,
    },
    modules,
    termTotals: termInfo.termTotals,
    items,
    recordKnown,
    level: items.some(item => item.level === 'warn') ? 'warn' : 'ok',
  };
}

// 多培养方案：同一份成绩对不同方案分别核算，并排出最匹配方案（缺学分 + 差额最小）。
function reconcilePrograms(list, options = {}) {
  const results = (Array.isArray(list) ? list : []).map(entry => {
    const base = entry.audit ? reconcileWithAudit(entry, options) : reconcileThreeWay(entry, options);
    return { programId: entry.programId || base.programId || '', result: base };
  });
  const score = result => {
    const missing = (result.modules || []).reduce((sum, node) => sum + (node.remaining || 0), 0);
    const diff = result.totals.difference === null || result.totals.difference === undefined ? 0 : Math.abs(result.totals.difference);
    const extra = (result.totals.plannerVsRecord === null || result.totals.plannerVsRecord === undefined) ? 0 : Math.abs(result.totals.plannerVsRecord);
    return round2(missing + diff + extra);
  };
  const ranked = [...results].sort((left, right) => score(left.result) - score(right.result));
  return { results, best: ranked[0] || null, ranked };
}


// 同一门课多次修读时的异常：课程性质变化、重修认定、重复修读。
function attemptAnomalies(all, gradeYear, settings) {
  const items = [];
  for (const [key, list] of all.entries()) {
    const latest = list[list.length - 1];
    const label = latest.courseName + (latest.courseCode ? '（' + latest.courseCode + '）' : '');
    const categories = new Set(list.map(item => text(item.category)).filter(Boolean));
    if (categories.size > 1) {
      items.push({ code: 'attribute_mismatch', level: 'warn', name: label,
        message: '同一门课在不同学期课程性质不一致（' + [...categories].join(' / ') + '），请核对是否属于方案变更或课程认定', credits: 0 });
    }
    if (list.length < 2) continue;
    if (isRecognitionCourse(latest, gradeYear, settings.recognition)) {
      items.push({ code: 'needs_recognition', level: 'warn', name: label,
        message: '重修的通识课程按学校公告需在教务「课程认定」提交并导出申请表，认定前不计入已完成', credits: latest.credits });
    } else {
      items.push({ code: 'duplicate_attempt', level: 'info', name: label,
        message: '同一课程修读 ' + list.length + ' 次（' + key + '），学分只计一次', credits: 0 });
    }
  }
  return items;
}

// 学期覆盖：每个学期的选修/通过学分；整学期全未通过时给出提示，避免“毕业差学分”其实卡在某一学期。
function termTotalsOf(attempts) {
  const byTerm = new Map();
  for (const attempt of attempts) {
    const term = text(attempt.term) || '未识别学期';
    if (!byTerm.has(term)) byTerm.set(term, { term, selected: 0, earned: 0, courses: 0, failed: 0 });
    const node = byTerm.get(term);
    node.courses += 1;
    node.selected = round2(node.selected + attempt.credits);
    if (attempt.passed) node.earned = round2(node.earned + attempt.credits);
    else node.failed += 1;
  }
  const list = [...byTerm.values()].sort((left, right) => left.term.localeCompare(right.term));
  const items = list.filter(node => node.courses > 0 && node.earned === 0)
    .map(node => ({ code: 'term_all_failed', level: 'warn', name: node.term,
      message: '该学期有 ' + node.courses + ' 门成绩但无一通过，学分计入为 0', credits: 0 }));
  return { termTotals: list, items };
}


// 前端一站式入口：三种来源都能拿到时优先用 114 审计口径，否则用培养方案结构重算。
// 入参直接来自现有读取结果：attempts←/api/grade-history，progress←/api/academic-progress，audit←规划/planner 导入。
function reconcileFromSources(sources = {}, options = {}) {
  const attempts = Array.isArray(sources.attempts) ? sources.attempts
    : (sources.record && Array.isArray(sources.record.attempts) ? sources.record.attempts : []);
  const input = {
    audit: sources.audit || null,
    program: sources.program || null,
    record: { attempts, ok: sources.record ? sources.record.ok : undefined, error: sources.record ? sources.record.error : undefined },
    progress: sources.progress || null,
    gradeYear: sources.gradeYear,
  };
  if (input.audit) return { ...reconcileWithAudit({ audit: input.audit, record: input.record, progress: input.progress || undefined, gradeYear: input.gradeYear }, options), source: 'credit-audit' };
  if (input.program) return { ...reconcileThreeWay(input, options), source: 'program' };
  const settings = { ...DEFAULTS, ...options };
  const mapped = attempts.map(item => ({
    courseName: text(item.courseName), courseCode: text(item.courseCode), credits: num(item.credits),
    term: text(item.term), category: text(item.category), group: text(item.group), passed: item.passed === true,
  })).filter(item => item.courseName);
  const { all, passed } = dedupePassed(mapped);
  const recordKnown = input.record.ok !== false;
  const english = englishPairOf(mapped, settings.englishExclusive);
  const counted = new Map(passed);
  const items = [];
  if (!recordKnown) {
    items.push({ code: 'grade_record_missing', level: 'warn', name: '成绩记录',
      message: '成绩未读到（' + (text(input.record.error) || '读取失败') + '），未做学分抵扣与缺学分判断', credits: 0 });
  }
  if (english.size > 1) {
    const entries = [...english.values()];
    for (const extra of entries.slice(1)) counted.delete(courseKey(extra));
    items.push({ code: 'english_exclusive_pair', level: 'warn', name: entries.map(item => item.courseName).join(' / '),
      message: '大学英语高级与中级为二选一关系，已按一门计入', credits: 0 });
  }
  items.push(...attemptAnomalies(all, Number(input.gradeYear ?? NaN), settings));
  const termInfo = termTotalsOf(mapped);
  items.push(...termInfo.items);
  const recordEarned = round2([...counted.values()].reduce((sum, item) => sum + item.credits, 0));
  return { totals: {
      planCredits: 0,
      recordEarned: recordKnown ? recordEarned : null,
      schoolRequired: input.progress && input.progress.requiredCredits !== null && input.progress.requiredCredits !== undefined ? num(input.progress.requiredCredits) : null,
      schoolEarned: input.progress && input.progress.earnedCredits !== null && input.progress.earnedCredits !== undefined ? num(input.progress.earnedCredits) : null,
      difference: null,
    },
    modules: [], termTotals: termInfo.termTotals, items,
    recordKnown,
    level: items.some(item => item.level === 'warn') ? 'warn' : 'ok', source: 'record-only' };
}
const api = { termKey, normalizeCategoryName, findCategory, isEnglishPairName, reconcileThreeWay, reconcileWithAudit, reconcilePrograms, reconcileFromSources, fromCreditAudit, attemptAnomalies, termTotalsOf, DEFAULTS, courseKey };
if (typeof module === 'object' && module.exports) module.exports = api;
if (typeof window === 'object') window.ThreeWayReconcile = api;
