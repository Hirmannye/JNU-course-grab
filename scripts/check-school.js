'use strict';

const { PORTALS } = require('../src/course-agent');

async function request(label, url, options) {
  const start = Date.now();
  try {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
    console.log(label, 'HTTP', response.status, Date.now() - start, 'ms');
    return response;
  } catch {
    throw new Error(label + '连接失败或超时');
  }
}

async function workbench(label, path, profileId) {
  const port = Number(process.env.PORT || 3210);
  const options = { redirect: 'error' };
  if (profileId) {
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify({ profileId });
  }
  const response = await request(label, 'http://127.0.0.1:' + port + '/api/' + path, options);
  if (response.status === 404) throw new Error('本机缺少' + label + '接口，请用新版源码重启网页后台');
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || (profileId && data.ok !== true)) {
    throw new Error(label + '读取失败，请核对登录和当前选课页');
  }
  return data;
}

async function checkSchool() {
  const portal = await request('学校入口', PORTALS.standard.startUrl, { redirect: 'manual' });
  await portal.body?.cancel();
  if (!portal.ok && ![301, 302, 303, 307, 308].includes(portal.status)) throw new Error('学校入口响应异常');

  const { activeProfileId, runtime } = await workbench('工作台状态', 'state');
  if (!activeProfileId || runtime?.login !== 'ok' || !runtime.loginOnly || runtime.running) {
    throw new Error('请在空闲工作台选择档案，通过登录窗口进入本科选课页后再检查');
  }
  const { context } = await workbench('工作台查询学校批次', 'catalogs/context', activeProfileId);
  if (!Array.isArray(context?.batches) || !context.batches.length || !context.batches.every(b => b?.code)) {
    throw new Error('未取得有效的选课批次');
  }
  console.log('批次数', context.batches.length, '校区', !!context.campus, '学期', !!context.termHint, '服务器时间', !!context.serverTime);
  if (!context.campus || !context.termHint || !context.serverTime) throw new Error('批次信息缺少字段');

  const header = await workbench('工作台页顶学分', 'term-credits', activeProfileId);
  const selected = Number.isFinite(header.termCredits);
  const limit = Number.isFinite(header.termCreditLimit);
  console.log('学期', !!header.creditTerm, '已选学分', selected, '学分上限', limit);
  if (!header.creditTerm || !selected || !limit) throw new Error('页顶学分信息不完整，请对照学校页面核实');
}

if (require.main === module) {
  checkSchool().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = checkSchool;
