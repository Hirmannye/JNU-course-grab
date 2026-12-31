// 按 114 的 v1 格式重建预览，省略档案标识、成绩原文和其他无关字段。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PlannerPreview = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SUPPORTED_KINDS = ['credit-audit', 'ideal-study-plan'];

  const LIMITS = {
    maxNumber: 1e7,
    maxIdLength: 100,
    maxNameLength: 120,
    maxTermLength: 80,
    maxTextLength: 300,
    maxRequirements: 200,
    maxSubRequirements: 50,
    maxTermTotals: 60,
    maxTerms: 60,
    maxCoursesPerTerm: 300,
    maxUnclassified: 1000,
    maxWarnings: 200,
    maxFulfills: 50,
  };

  function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function fail(message) {
    throw new Error(message);
  }

  function has(value) {
    return value !== undefined && value !== null;
  }

  // 只写有值的键：缺失的可选字段不落 0、不落空串。
  function put(target, key, value) {
    if (value !== undefined) target[key] = value;
    return target;
  }

  function text(value, path, maxLength, required) {
    if (!has(value)) {
      if (required) fail(path + ' 不能为空');
      return undefined;
    }
    if (typeof value !== 'string') fail(path + ' 必须是字符串');
    const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (required && !cleaned) fail(path + ' 不能为空');
    const limit = maxLength || LIMITS.maxTextLength;
    if (cleaned.length > limit) fail(path + ' 超过 ' + limit + ' 个字符');
    return cleaned;
  }

  function number(value, path, required) {
    if (!has(value)) {
      if (required) fail(path + ' 不能为空');
      return undefined;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) fail(path + ' 必须是有限数字');
    if (value < 0) fail(path + ' 不能是负数');
    if (value > LIMITS.maxNumber) fail(path + ' 超过允许上限 ' + LIMITS.maxNumber);
    return value;
  }

  function integer(value, path) {
    const num = number(value, path, false);
    if (num === undefined) return undefined;
    if (!Number.isInteger(num)) fail(path + ' 必须是整数');
    return num;
  }

  function boolean(value, path) {
    if (!has(value)) return undefined;
    if (typeof value !== 'boolean') fail(path + ' 必须是布尔值');
    return value;
  }

  function list(value, path, max) {
    if (!has(value)) return [];
    if (!Array.isArray(value)) fail(path + ' 必须是数组');
    if (value.length > max) fail(path + ' 条目过多（超过 ' + max + ' 条）');
    return value;
  }

  function parseTotals(raw) {
    if (!isPlainObject(raw)) fail('credit-audit.totals 必须是对象');
    const out = {};
    put(out, 'planCredits', number(raw.planCredits, 'credit-audit.totals.planCredits', true));
    put(out, 'selectedCredits', number(raw.selectedCredits, 'credit-audit.totals.selectedCredits', true));
    put(out, 'earnedCredits', number(raw.earnedCredits, 'credit-audit.totals.earnedCredits', true));
    put(out, 'remainingCredits', number(raw.remainingCredits, 'credit-audit.totals.remainingCredits', true));
    put(out, 'sufficient', boolean(raw.sufficient, 'credit-audit.totals.sufficient'));
    return out;
  }

  function parseRequirement(raw, path, withSub) {
    if (!isPlainObject(raw)) fail(path + ' 必须是对象');
    const out = {};
    put(out, 'requirementId', text(raw.requirementId, path + '.requirementId', LIMITS.maxIdLength, true));
    put(out, 'name', text(raw.name, path + '.name', LIMITS.maxNameLength, true));
    put(out, 'dimension', text(raw.dimension, path + '.dimension', 40));
    put(out, 'required', number(raw.required, path + '.required', true));
    // selected 在 architecture.md 的 CreditAudit 里不是必有字段，缺失时不补 0。
    put(out, 'selected', number(raw.selected, path + '.selected'));
    put(out, 'earned', number(raw.earned, path + '.earned', true));
    put(out, 'remaining', number(raw.remaining, path + '.remaining', true));
    put(out, 'sufficient', boolean(raw.sufficient, path + '.sufficient'));
    if (withSub) {
      const subs = list(raw.subRequirements, path + '.subRequirements', LIMITS.maxSubRequirements);
      if (subs.length) {
        out.subRequirements = subs.map((sub, index) => {
          const subPath = path + '.subRequirements[' + index + ']';
          const node = parseRequirement(sub, subPath, false);
          // 知识群标记：kind='knowledge-group' + mandatory 是辨别「知识群不等于第六类」的关键。
          put(node, 'kind', text(sub.kind, subPath + '.kind', 40));
          put(node, 'mandatory', boolean(sub.mandatory, subPath + '.mandatory'));
          return node;
        });
      }
    }
    return out;
  }

  function parseTermTotal(raw, index) {
    const path = 'credit-audit.termTotals[' + index + ']';
    if (!isPlainObject(raw)) fail(path + ' 必须是对象');
    const out = {};
    put(out, 'term', text(raw.term, path + '.term', LIMITS.maxTermLength, true));
    put(out, 'selectedCredits', number(raw.selectedCredits, path + '.selectedCredits'));
    put(out, 'earnedCredits', number(raw.earnedCredits, path + '.earnedCredits'));
    put(out, 'selectedCourses', integer(raw.selectedCourses, path + '.selectedCourses'));
    put(out, 'earnedCourses', integer(raw.earnedCourses, path + '.earnedCourses'));
    return out;
  }

  // 引擎里 unclassified 就是「未匹配上的已通过课程名」字符串数组，不是对象。
  function parseUnclassified(raw) {
    return list(raw, 'credit-audit.unclassified', LIMITS.maxUnclassified)
      .map((entry, index) => text(entry, 'credit-audit.unclassified[' + index + ']', LIMITS.maxNameLength, true));
  }

  function parseWarnings(raw, path) {
    return list(raw, path, LIMITS.maxWarnings).map((entry, index) => {
      if (typeof entry === 'string') return text(entry, path + '[' + index + ']', LIMITS.maxTextLength);
      if (isPlainObject(entry)) {
        const message = has(entry.message) ? entry.message : entry.text;
        return text(message, path + '[' + index + '].message', LIMITS.maxTextLength, true);
      }
      return fail(path + '[' + index + '] 必须是字符串或带 message 的对象');
    });
  }

  function parseAudit(data) {
    const out = { schemaVersion: 1, kind: 'credit-audit' };
    put(out, 'programId', text(data.programId, 'credit-audit.programId', LIMITS.maxIdLength, true));
    put(out, 'generatedAt', text(data.generatedAt, 'credit-audit.generatedAt', 40));
    out.totals = parseTotals(data.totals);
    out.requirements = list(data.requirements, 'credit-audit.requirements', LIMITS.maxRequirements)
      .map((item, index) => parseRequirement(item, 'credit-audit.requirements[' + index + ']', true));
    out.termTotals = list(data.termTotals, 'credit-audit.termTotals', LIMITS.maxTermTotals)
      .map((item, index) => parseTermTotal(item, index));
    out.unclassified = parseUnclassified(data.unclassified);
    out.warnings = parseWarnings(data.warnings, 'credit-audit.warnings');
    return out;
  }

  function parseCourse(raw, path) {
    if (!isPlainObject(raw)) fail(path + ' 必须是对象');
    const out = {};
    put(out, 'courseName', text(raw.courseName, path + '.courseName', LIMITS.maxNameLength, true));
    put(out, 'credits', number(raw.credits, path + '.credits', true));
    put(out, 'category', text(raw.category, path + '.category', LIMITS.maxNameLength));
    // 知识群归属，必须保留。
    put(out, 'group', text(raw.group, path + '.group', LIMITS.maxNameLength));
    if (has(raw.fulfills)) {
      out.fulfills = list(raw.fulfills, path + '.fulfills', LIMITS.maxFulfills)
        .map((item, index) => text(item, path + '.fulfills[' + index + ']', LIMITS.maxIdLength, true));
    }
    // 占位课程标记：规划里的待补位课程，页面按布尔渲染，缺失时不补 false。
    put(out, 'placeholder', boolean(raw.placeholder, path + '.placeholder'));
    return out;
  }

  function parsePlan(data) {
    const assumptions = isPlainObject(data.assumptions) ? data.assumptions : {};
    const summary = data.summary;
    if (!isPlainObject(summary)) fail('ideal-study-plan.summary 必须是对象');
    const out = { schemaVersion: 1, kind: 'ideal-study-plan' };
    put(out, 'planId', text(data.planId, 'ideal-study-plan.planId', LIMITS.maxIdLength, true));
    put(out, 'programId', text(data.programId, 'ideal-study-plan.programId', LIMITS.maxIdLength, true));
    put(out, 'generatedAt', text(data.generatedAt, 'ideal-study-plan.generatedAt', 40));
    put(out, 'algorithmVersion', text(data.algorithmVersion, 'ideal-study-plan.algorithmVersion', 60));
    put(out, 'status', text(data.status, 'ideal-study-plan.status', 40));
    put(out, 'note', text(data.note, 'ideal-study-plan.note', LIMITS.maxTextLength));
    const assumptionOut = {};
    if (has(assumptions.termCredits)) {
      assumptionOut.termCredits = list(assumptions.termCredits, 'ideal-study-plan.assumptions.termCredits', LIMITS.maxTerms)
        .map((item, index) => number(item, 'ideal-study-plan.assumptions.termCredits[' + index + ']', true));
    }
    put(assumptionOut, 'source', text(assumptions.source, 'ideal-study-plan.assumptions.source', LIMITS.maxTextLength));
    out.assumptions = assumptionOut;
    const summaryOut = {};
    // architecture.md 的文件4 样例里 summary 没有 planCredits，因此它可缺。
    put(summaryOut, 'planCredits', number(summary.planCredits, 'ideal-study-plan.summary.planCredits'));
    put(summaryOut, 'earnedCredits', number(summary.earnedCredits, 'ideal-study-plan.summary.earnedCredits', true));
    put(summaryOut, 'remainingCredits', number(summary.remainingCredits, 'ideal-study-plan.summary.remainingCredits', true));
    put(summaryOut, 'plannedCredits', number(summary.plannedCredits, 'ideal-study-plan.summary.plannedCredits', true));
    out.summary = summaryOut;
    out.terms = list(data.terms, 'ideal-study-plan.terms', LIMITS.maxTerms).map((term, index) => {
      const path = 'ideal-study-plan.terms[' + index + ']';
      if (!isPlainObject(term)) fail(path + ' 必须是对象');
      const node = {};
      put(node, 'term', text(term.term, path + '.term', LIMITS.maxTermLength, true));
      // 学分占位：该学期目标学分。
      put(node, 'targetCredits', number(term.targetCredits, path + '.targetCredits', true));
      node.courses = list(term.courses, path + '.courses', LIMITS.maxCoursesPerTerm)
        .map((course, courseIndex) => parseCourse(course, path + '.courses[' + courseIndex + ']'));
      put(node, 'notes', text(term.notes, path + '.notes', LIMITS.maxTextLength));
      return node;
    });
    out.unmetRequirements = list(data.unmetRequirements, 'ideal-study-plan.unmetRequirements', LIMITS.maxRequirements)
      .map((item, index) => {
        const path = 'ideal-study-plan.unmetRequirements[' + index + ']';
        if (!isPlainObject(item)) fail(path + ' 必须是对象');
        const node = {};
        put(node, 'requirementId', text(item.requirementId, path + '.requirementId', LIMITS.maxIdLength, true));
        put(node, 'remainingCredits', number(item.remainingCredits, path + '.remainingCredits', true));
        return node;
      });
    out.warnings = parseWarnings(data.warnings, 'ideal-study-plan.warnings');
    return out;
  }

  function parsePreview(data) {
    if (!isPlainObject(data)) return fail('预览数据必须是一个 JSON 对象');
    if (data.schemaVersion !== 1) return fail('仅支持 schemaVersion: 1 的预览数据');
    if (data.kind === 'credit-audit') return parseAudit(data);
    if (data.kind === 'ideal-study-plan') return parsePlan(data);
    return fail('不支持的数据类型，只接受 credit-audit 或 ideal-study-plan');
  }

  return {
    parsePreview: parsePreview,
    SUPPORTED_KINDS: SUPPORTED_KINDS.slice(),
    LIMITS: LIMITS,
  };
});
