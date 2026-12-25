'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const sha256 = buffer => crypto.createHash('sha256').update(buffer).digest('hex');

test('app icons use build/icon.png as canonical source across window, web and installer config', async () => {
  const buildIcon = fs.readFileSync(path.join(root, 'build', 'icon.png'));
  const publicIcon = fs.readFileSync(path.join(root, 'public', 'icon.png'));
  assert.ok(buildIcon.length > 0, 'build/icon.png 必须存在且非空');
  assert.equal(sha256(publicIcon), sha256(buildIcon), 'public/icon.png 必须与 build/icon.png 保持一致');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.build.win.icon, 'build/icon.png', '安装版/便携版 exe 与快捷方式应使用 build/icon.png');
  const main = fs.readFileSync(path.join(root, 'electron-main.js'), 'utf8');
  assert.match(main, /setAppUserModelId\('io\.github\.hirmannye\.jnu-course-grab'\)/, 'Windows 应用标识应与 appId 一致');
  assert.match(main, /icon:\s*path\.join\(__dirname,\s*'build',\s*'icon\.png'\)/, '应用窗口应使用 build/icon.png');
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  assert.match(html, /<link rel="icon"[^>]+href="\/icon\.png"/);
  assert.match(html, /<img class="brand-mark"[^>]+src="\/icon\.png"/);

  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-icon-test-'));
  process.env.JNU_RUNTIME_DIR = runtimeDir;
  const { startServer } = require('../src/server');
  const service = await startServer(0);
  try {
    const res = await fetch(`http://127.0.0.1:${service.port}/icon.png`);
    assert.equal(res.status, 200);
    const served = Buffer.from(await res.arrayBuffer());
    assert.equal(sha256(served), sha256(buildIcon), 'GET /icon.png 应直接返回 build/icon.png');
  } finally {
    await service.shutdown();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
