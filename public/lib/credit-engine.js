// 114 学分核算移植版：只做只读计算，浏览器与 CommonJS 同一实现。
// 输入：curriculum-plan v1（培养方案）与 student-academic-record v1（历次成绩）；
// 输出：与 PlannerPreview.parsePreview 兼容的 credit-audit v1，口径沿用 114 引擎。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CreditEngine = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // 上限只用于防止无界输入，不改计算结果。
  const LIMITS = {
    maxNumber: 1e7,
    maxAttempts: 5000,
    maxRequirements: 200,
    maxSubRequirements: 50,
    maxTerms: 60,
    maxIdLength: 100,
    maxNameLength: 120,
    maxTermLength: 80,
    maxCodes: 64,
    maxWarnings: 200,
    maxUnclassified: 1000,
  };

  function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function has(value) {
    return value !== undefined && value !== null;
  }

  function fail(message) {
    throw new Error(message);
  }

  // 文本统一去控制字符、折叠空白并截断到上限；超长直接报错而不是静默截断。
  function text(value, path, maxLength, required) {
    if (!has(value)) {
      if (required) fail(path + ' 不能为空');
      return '';
    }
    if (typeof value !== 'string') fail(path + ' 必须是字符串');
    const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (required && !cleaned) fail(path + ' 不能为空');
    const limit = maxLength || LIMITS.maxNameLength;
    if (cleaned.length > limit) fail(path + ' 超过 ' + limit + ' 个字符');
    return cleaned;
  }

  function number(value, path, required, min, max) {
    if (!has(value)) {
      if (required) fail(path + ' 不能为空');
      return undefined;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) fail(path + ' 必须是有限数字');
    if (min !== undefined && value < min) fail(path + ' 不能小于 ' + min);
    if (max !== undefined && value > max) fail(path + ' 超过允许上限 ' + max);
    return value;
  }

  function array(value, path, max, required) {
    if (!has(value)) {
      if (required) fail(path + ' 不能为空');
      return [];
    }
    if (!Array.isArray(value)) fail(path + ' 必须是数组');
    if (value.length > max) fail(path + ' 条目过多（超过 ' + max + ' 条）');
    return value;
  }

  function codeList(value, path) {
    if (!has(value)) return undefined;
    const list = array(value, path, LIMITS.maxCodes, false).map((item, index) => text(item, path + '[' + index + ']', LIMITS.maxNameLength, true));
    return list.length ? list : undefined;
  }

  function readMatch(raw, path) {
    if (!has(raw)) return {};
    if (!isObject(raw)) fail(path + ' 必须是对象');
    return { category: codeList(raw.category, path + '.category'), group: codeList(raw.group, path + '.group') };
  }

  function readRequirement(raw, path, seenIds, isSubRequirement = false) {
    if (!isObject(raw)) fail(path + ' 必须是对象');
    const id = text(raw.id, path + '.id', LIMITS.maxIdLength, true);
    if (seenIds.has(id)) fail(path + '.id 重复：' + id);
    seenIds.add(id);
    const requirement = {
      id,
      name: text(raw.name, path + '.name', LIMITS.maxNameLength, true),
      dimension: text(raw.dimension, path + '.dimension', 40, false) || 'category',
      minCredits: number(raw.minCredits, path + '.minCredits', true, 0, LIMITS.maxNumber),
      match: readMatch(raw.match, path + '.match'),
    };
    const subs = array(raw.subRequirements, path + '.subRequirements', LIMITS.maxSubRequirements, false);
    if (subs.length) {
      if (isSubRequirement) fail(path + '.subRequirements 仅支持父子两级要求');
      const subIds = new Set();
      requirement.subRequirements = subs.map((sub, index) => {
        const subPath = path + '.subRequirements[' + index + ']';
        const node = readRequirement(sub, subPath, subIds, true);
        node.kind = text(sub.kind, subPath + '.kind', 40, false) || 'knowledge-group';
        node.mandatory = has(sub.mandatory) ? sub.mandatory : true;
        if (typeof node.mandatory !== 'boolean') fail(subPath + '.mandatory 必须是布尔值');
        return node;
      });
    }
    return requirement;
  }

  function readProgram(raw) {
    if (!isObject(raw)) fail('培养方案必须是对象');
    if (raw.schemaVersion !== 1) fail('仅支持 schemaVersion: 1 的培养方案');
    if (raw.kind !== 'curriculum-plan') fail('培养方案 kind 必须是 curriculum-plan');
    const programId = text(raw.programId, '培养方案 programId', LIMITS.maxIdLength, true);
    const items = array(raw.requirements, '培养方案 requirements', LIMITS.maxRequirements, true);
    if (!items.length) fail('培养方案 requirements 不能为空');
    const seenIds = new Set();
    const requirements = items.map((item, index) => readRequirement(item, '培养方案 requirements[' + index + ']', seenIds));
    return {
      programId,
      totalCredits: number(raw.totalCredits, '培养方案 totalCredits', true, 0, LIMITS.maxNumber),
      requirements,
    };
  }

  function readRecord(raw, programId) {
    if (!isObject(raw)) fail('成绩记录必须是对象');
    if (raw.schemaVersion !== 1) fail('仅支持 schemaVersion: 1 的成绩记录');
    if (raw.kind !== 'student-academic-record') fail('成绩记录 kind 必须是 student-academic-record');
    const recordProgramId = text(raw.programId, '成绩记录 programId', LIMITS.maxIdLength, true);
    if (recordProgramId !== programId) fail('培养方案与成绩记录不是同一个专业：' + programId + ' / ' + recordProgramId);
    const attempts = array(raw.attempts, '成绩记录 attempts', LIMITS.maxAttempts, true).map((item, index) => {
      const path = '成绩记录 attempts[' + index + ']';
      if (!isObject(item)) fail(path + ' 必须是对象');
      const attempt = {
        courseName: text(item.courseName, path + '.courseName', LIMITS.maxNameLength, true),
        credits: number(item.credits, path + '.credits', true, 0, LIMITS.maxNumber),
        term: text(item.term, path + '.term', LIMITS.maxTermLength, false) || '未识别学期',
        category: text(item.category, path + '.category', LIMITS.maxNameLength, false),
        group: text(item.group, path + '.group', LIMITS.maxNameLength, false),
        passed: item.passed,
      };
      if (attempt.credits <= 0) fail(path + '.credits 必须大于 0');
      if (typeof attempt.passed !== 'boolean') fail(path + '.passed 必须是布尔值');
      const courseCode = text(item.courseCode, path + '.courseCode', LIMITS.maxCodes, false);
      if (courseCode) attempt.courseCode = courseCode;
      return attempt;
    });
    return { attempts };
  }

  // 与 114 引擎一致：有课程号按课程号归并，没有才退回课程名。
  function courseKey(attempt) {
    return attempt.courseCode ? 'code:' + JSON.stringify([attempt.courseCode, String(attempt.courseName || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '')]) : 'name:' + attempt.courseName;
  }

  function matchesRequirement(attempt, requirement) {
    const categories = requirement.match && requirement.match.category;
    const groups = requirement.match && requirement.match.group;
    if (Array.isArray(categories) && categories.length && categories.indexOf(attempt.category) === -1) return false;
    if (Array.isArray(groups) && groups.length && groups.indexOf(attempt.group) === -1) return false;
    return Boolean((Array.isArray(categories) && categories.length) || (Array.isArray(groups) && groups.length));
  }

  // 同一门课多次修读（补考、重修）只算一次：已选取首条，已通过取首条通过记录。
  function summarize(attempts) {
    const all = new Map();
    const passed = new Map();
    for (const attempt of attempts) {
      const key = courseKey(attempt);
      if (!all.has(key)) all.set(key, attempt);
      if (attempt.passed && !passed.has(key)) passed.set(key, attempt);
    }
    let selectedCredits = 0;
    let earnedCredits = 0;
    for (const attempt of all.values()) selectedCredits += attempt.credits;
    for (const attempt of passed.values()) earnedCredits += attempt.credits;
    if (selectedCredits > LIMITS.maxNumber || earnedCredits > LIMITS.maxNumber) {
      fail('学分合计超过允许上限 ' + LIMITS.maxNumber);
    }
    return { selectedCredits, earnedCredits, selectedCourses: all.size, earnedCourses: passed.size };
  }

  function summarizeRequirement(requirement, attempts) {
    const matched = attempts.filter(attempt => matchesRequirement(attempt, requirement));
    const sums = summarize(matched);
    const node = {
      requirementId: requirement.id,
      name: requirement.name,
      dimension: requirement.dimension,
      required: requirement.minCredits,
      selected: sums.selectedCredits,
      earned: sums.earnedCredits,
      remaining: Math.max(0, requirement.minCredits - sums.earnedCredits),
      sufficient: sums.earnedCredits >= requirement.minCredits,
    };
    if (requirement.subRequirements) {
      node.subRequirements = requirement.subRequirements.map(sub => {
        const subNode = summarizeRequirement(sub, attempts);
        subNode.kind = sub.kind || 'knowledge-group';
        subNode.mandatory = sub.mandatory !== false;
        return subNode;
      });
    }
    return node;
  }

  function termRank(term) {
    const match = /^(\d{4})-(\d{4})学年\s*第(\d)学期$/.exec(String(term || '').trim());
    if (!match) return 100000;
    return Number(match[1]) * 10 + Number(match[3]);
  }

  function termTotals(attempts) {
    const byTerm = new Map();
    for (const attempt of attempts) {
      if (!byTerm.has(attempt.term)) byTerm.set(attempt.term, []);
      if (byTerm.size > LIMITS.maxTerms) fail('学期数量超过允许上限 ' + LIMITS.maxTerms);
      byTerm.get(attempt.term).push(attempt);
    }
    const rows = [];
    for (const [term, list] of byTerm.entries()) {
      const sums = summarize(list);
      rows.push({ term, selectedCredits: sums.selectedCredits, earnedCredits: sums.earnedCredits, selectedCourses: sums.selectedCourses, earnedCourses: sums.earnedCourses });
    }
    rows.sort((a, b) => termRank(a.term) - termRank(b.term));
    return rows;
  }

  function evaluateCreditAudit(programRaw, recordRaw) {
    const program = readProgram(programRaw);
    const record = readRecord(recordRaw, program.programId);
    const attempts = record.attempts;
    const totalsSums = summarize(attempts);
    const terms = termTotals(attempts);
    const requirements = program.requirements
      .filter(requirement => requirement.dimension !== 'free')
      .map(requirement => summarizeRequirement(requirement, attempts));

    // 未归类：已通过但没命中任何非 free 要求的课程，按课程号/课程名归并后列出课程名。
    const matched = new Set();
    for (const requirement of program.requirements) {
      if (requirement.dimension === 'free') continue;
      for (const attempt of attempts) {
        if (attempt.passed && matchesRequirement(attempt, requirement)) matched.add(courseKey(attempt));
      }
    }
    const unclassified = [];
    const seen = new Set();
    for (const attempt of attempts) {
      if (!attempt.passed) continue;
      const key = courseKey(attempt);
      if (seen.has(key) || matched.has(key)) continue;
      seen.add(key);
      unclassified.push(attempt.courseName);
      if (unclassified.length > LIMITS.maxUnclassified) fail('未归类课程超过允许上限 ' + LIMITS.maxUnclassified);
    }

    const warnings = [];
    const noGroup = !requirements.some(item => Array.isArray(item.subRequirements) && item.subRequirements.length);
    if (noGroup) warnings.push('本专业没有知识群 subRequirements');
    const missingCode = attempts.filter(attempt => !attempt.courseCode).length;
    if (missingCode) warnings.push('有 ' + missingCode + ' 条成绩记录缺少课程号，已按课程名归并，同名课程可能被合并');
    const unknownTerm = attempts.filter(attempt => attempt.term === '未识别学期').length;
    if (unknownTerm) warnings.push('有 ' + unknownTerm + ' 条成绩记录缺少学期，已归入「未识别学期」');

    return {
      schemaVersion: 1,
      kind: 'credit-audit',
      programId: program.programId,
      totals: {
        planCredits: program.totalCredits,
        selectedCredits: totalsSums.selectedCredits,
        earnedCredits: totalsSums.earnedCredits,
        remainingCredits: Math.max(0, program.totalCredits - totalsSums.earnedCredits),
        sufficient: totalsSums.earnedCredits >= program.totalCredits,
      },
      requirements,
      termTotals: terms,
      unclassified,
      warnings: warnings.slice(0, LIMITS.maxWarnings),
    };
  }

  return { evaluateCreditAudit, LIMITS };
});
