'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pickExportButton } = require('../src/grade-history');

test('双导出按钮时优先 data-action=导出2（全部成绩）', () => {
  const buttons = [
    { action: '导出1', text: '导出', selector: '[data-dsh-export="0"]' },
    { action: '导出2', text: '导出', selector: '[data-dsh-export="1"]' },
  ];
  const picked = pickExportButton(buttons);
  assert.equal(picked.selector, '[data-dsh-export="1"]');
  assert.equal(picked.scope, 'all');
});

test('只有「最近成绩」导出时不选它；真站点 action=导出1 + 文字「导出」必须选中', () => {
  assert.equal(pickExportButton([{ action: '', text: '导出最近成绩', selector: '#a' }]), null);
  const real = pickExportButton([{ action: '导出1', text: '导出', selector: '#a' }]);
  assert.equal(real.selector, '#a');
  assert.equal(real.scope, 'unknown');
});

test('文字写明「全部成绩」时按全部处理；单个普通导出保留为 unknown', () => {
  const all = pickExportButton([{ action: '', text: '导出全部成绩', selector: '#all' }]);
  assert.equal(all.scope, 'all');
  const plain = pickExportButton([{ action: '', text: '导出', selector: '#one' }]);
  assert.equal(plain.scope, 'unknown');
  assert.equal(pickExportButton([]), null);
});
test('同时有「导出最近成绩」和普通「导出」时选普通那个', () => {
  const picked = pickExportButton([
    { action: '导出最近成绩', text: '导出最近成绩', selector: '#recent' },
    { action: '导出1', text: '导出', selector: '#all' },
  ]);
  assert.equal(picked.selector, '#all');
  assert.equal(picked.scope, 'unknown');
});

test('action=导出2 但文字是「最近」时仍按最近排除', () => {
  const picked = pickExportButton([
    { action: '导出2', text: '导出最近成绩', selector: '#a' },
    { action: '导出1', text: '导出', selector: '#b' },
  ]);
  assert.equal(picked.selector, '#b');
});

test('没有导出按钮时返回 null，不误选「最好成绩/历次成绩」', () => {
  assert.equal(pickExportButton([
    { action: '', text: '最好成绩', selector: '#best' },
    { action: '', text: '历次成绩', selector: '#all' },
  ]), null);
});
