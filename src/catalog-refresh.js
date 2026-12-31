'use strict';

// 用最新目录快照按「教学班号 + 实验班号」回填课程号与课程名。
// 背景：学校会改课程主数据（实测 02015→02010015、审计实务→审计实务与案例），
// 预设/任务里存的是旧值。这里只回填这两个字段，绝不改教学班号、教师、时间、学分。
const fs = require('node:fs');
const path = require('node:path');

const KEY_SEP = '\u0001';

function classKey(row) {
  return String(row.teachingClassId || '') + KEY_SEP + String(row.testTeachingClassId || '');
}

// 读取一个档案目录下所有目录快照，返回 { 批次号 -> Map(班号键 -> {courseNumber, courseName, fetchedAt}) }。
function latestCourseFieldsByBatch(catalogDir) {
  const byBatch = new Map();
  let names = [];
  try {
    names = fs.readdirSync(catalogDir).filter((name) => name.endsWith('.json'));
  } catch (_) {
    return byBatch;
  }
  const snapshots = [];
  for (const name of names) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(catalogDir, name), 'utf8'));
      if (!raw || raw.kind !== 'course-catalog' || !Array.isArray(raw.rows)) continue;
      snapshots.push(raw);
    } catch (_) {
      // 目录文件损坏或未写完时跳过，不影响任务操作。
    }
  }
  snapshots.sort((a, b) => (Date.parse(b.fetchedAt || '') || 0) - (Date.parse(a.fetchedAt || '') || 0));
  for (const snap of snapshots) {
    const batch = String(snap.batchCode || '');
    if (!batch) continue;
    if (!byBatch.has(batch)) byBatch.set(batch, new Map());
    const map = byBatch.get(batch);
    for (const row of snap.rows) {
      if (!row || typeof row !== 'object') continue;
      const key = classKey(row);
      if (map.has(key)) continue; // 新快照优先，旧快照只补缺
      const courseNumber = String(row.courseNumber || '');
      const courseName = String(row.courseName || '');
      if (!courseNumber && !courseName) continue;
      map.set(key, { courseNumber, courseName, fetchedAt: String(snap.fetchedAt || '') });
    }
  }
  return byBatch;
}

// 就地回填 tasks 的 courseNumber / courseName，返回被改动的明细（便于日志与测试）。
// 只处理带 batchCode 的任务；找不到同批同班记录时不猜、不改。
function refreshTasksFromCatalog(tasks, catalogDir) {
  const changes = [];
  if (!Array.isArray(tasks) || !tasks.length || !catalogDir) return changes;
  let byBatch = null;
  for (const task of tasks) {
    if (!task || typeof task !== 'object') continue;
    const batch = String(task.batchCode || '');
    if (!batch) continue;
    if (!byBatch) byBatch = latestCourseFieldsByBatch(catalogDir);
    const map = byBatch.get(batch);
    if (!map) continue;
    const hit = map.get(classKey(task));
    if (!hit) continue;
    if (hit.courseNumber && hit.courseNumber !== String(task.courseNumber || '')) {
      changes.push({ id: task.id || '', field: 'courseNumber', from: String(task.courseNumber || ''), to: hit.courseNumber });
      task.courseNumber = hit.courseNumber;
    }
    if (hit.courseName && hit.courseName !== String(task.courseName || '')) {
      changes.push({ id: task.id || '', field: 'courseName', from: String(task.courseName || ''), to: hit.courseName });
      task.courseName = hit.courseName;
    }
  }
  return changes;
}

// 只读检查：列出任务与最新目录在课程号/课程名上的差异（不改任务）。
// 用途：学校改号后，提交前的搜索/点击会按 courseNumber 匹配班级，旧号会直接搜不到，需提前提示。
function inspectTasksFromCatalog(tasks, catalogDir) {
  const out = [];
  if (!Array.isArray(tasks) || !tasks.length || !catalogDir) return out;
  const byBatch = latestCourseFieldsByBatch(catalogDir);
  for (const task of tasks) {
    if (!task || typeof task !== "object") continue;
    const batch = String(task.batchCode || "");
    const map = batch ? byBatch.get(batch) : null;
    const hit = map ? map.get(classKey(task)) : null;
    if (!hit) {
      out.push({ id: task.id || "", courseNumber: String(task.courseNumber || ""), courseName: String(task.courseName || ""), teachingClassId: String(task.teachingClassId || ""), missingInCatalog: true, mismatches: [] });
      continue;
    }
    const mismatches = [];
    if (hit.courseNumber && hit.courseNumber !== String(task.courseNumber || "")) mismatches.push({ field: "courseNumber", task: String(task.courseNumber || ""), catalog: hit.courseNumber });
    if (hit.courseName && hit.courseName !== String(task.courseName || "")) mismatches.push({ field: "courseName", task: String(task.courseName || ""), catalog: hit.courseName });
    if (mismatches.length) out.push({ id: task.id || "", courseNumber: String(task.courseNumber || ""), courseName: String(task.courseName || ""), teachingClassId: String(task.teachingClassId || ""), missingInCatalog: false, mismatches });
  }
  return out;
}

module.exports = { latestCourseFieldsByBatch, refreshTasksFromCatalog, inspectTasksFromCatalog };
