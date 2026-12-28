'use strict';
/**
 * 《菟丝子 · 序章》脚本回归测试 · 10 条（与 docs/03-测试报告.md T-01…T-10 对应）
 * 与 tools/validate.js 共用解析与校验规则，零依赖。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const V = require('../tools/validate.js');

const ROOT = path.resolve(__dirname, '..');
const script = V.parseYAML(fs.readFileSync(path.join(ROOT, 'script', 'vine-prologue.yaml'), 'utf8'));
const ids = V.nodesOf(script);
const set = new Set(ids);
const r = V.validateScript(script);

test('T-01 YAML 可解析为对象，含 start / state 与 21 个节点', () => {
  assert.equal(typeof script, 'object');
  assert.ok(script.start);
  assert.ok(script.state && typeof script.state === 'object');
  assert.equal(ids.length, 21);
});

test('T-02 start 指向存在的节点', () => {
  assert.equal(typeof script.start, 'string');
  assert.ok(set.has(script.start));
  assert.equal(script.start, 'main');
});

test('T-03 所有 jump / on_success / on_failure 目标存在（22 条边）', () => {
  const edges = V.edgesOf(script);
  assert.equal(edges.length, 22);
  for (const [from, to] of edges) assert.ok(set.has(to), `${from} → ${to} 目标不存在`);
});

test('T-04 所有节点从 start 可达', () => {
  const seen = new Set();
  const queue = [script.start];
  while (queue.length) {
    const cur = queue.shift();
    if (seen.has(cur)) continue;
    seen.add(cur);
    const n = script[cur] || {};
    const next = [];
    if (n.jump) next.push(n.jump);
    if (Array.isArray(n.choice)) next.push(...n.choice.map(c => c && c.jump).filter(Boolean));
    if (n.roll) next.push(n.roll.on_success, n.roll.on_failure);
    for (const t of next) if (set.has(t) && !seen.has(t)) queue.push(t);
  }
  assert.deepEqual([...ids].filter(id => !seen.has(id)), []);
});

test('T-05 恰好 6 个 ending 节点且名称正确', () => {
  const endings = ids.filter(id => script[id] && script[id].ending !== undefined);
  assert.equal(endings.length, 6);
  assert.deepEqual(endings.slice().sort(), V.ENDINGS.slice().sort());
});

test('T-06 每个结局节点都不带 jump / choice / roll', () => {
  for (const id of V.ENDINGS) {
    const n = script[id];
    assert.equal(n.jump, undefined, id + ' 带 jump');
    assert.equal(n.choice, undefined, id + ' 带 choice');
    assert.equal(n.roll, undefined, id + ' 带 roll');
  }
});

test('T-07 每个 choice 至少两个选项且都带 text 与 jump', () => {
  const choices = ids.filter(id => script[id] && Array.isArray(script[id].choice));
  assert.equal(choices.length, 5);
  for (const id of choices) {
    assert.ok(script[id].choice.length >= 2, id + ' 选项不足');
    for (const c of script[id].choice) {
      assert.ok(c.text, id + ' 选项缺 text');
      assert.ok(c.jump, id + ' 选项缺 jump');
    }
  }
});

test('T-08 roll 必带 success_text / failure_text 且五个占位符齐全', () => {
  const rolls = ids.filter(id => script[id] && script[id].roll);
  assert.equal(rolls.length, 2);
  for (const id of rolls) {
    for (const k of ['success_text', 'failure_text']) {
      assert.ok(script[id].roll[k], `${id} 缺 ${k}`);
      for (const ph of V.PLACEHOLDERS) assert.ok(script[id].roll[k].includes(ph), `${id} ${k} 缺 ${ph}`);
    }
  }
});

test('T-09 dc 算术语可求值，obsession 1–4 对应 12/14/16/18', () => {
  const rolls = ids.filter(id => script[id] && script[id].roll);
  const expr = script[rolls[0]].roll.dc;
  for (const ob of [1, 2, 3, 4]) {
    const dc = V.evalDc(expr, { ...script.state, obsession: ob });
    assert.ok(Number.isFinite(dc));
    assert.equal(dc, 10 + ob * 2);
  }
});

test('T-10 无孤立节点与断头路径', () => {
  assert.deepEqual(r.errors, []);
  const indeg = new Map(ids.map(id => [id, 0]));
  for (const [, to] of V.edgesOf(script)) {
    const target = String(to).split(' · ')[0];
    if (indeg.has(target)) indeg.set(target, indeg.get(target) + 1);
  }
  assert.deepEqual([...ids].filter(id => indeg.get(id) === 0), [script.start]);
});
