'use strict';
/**
 * 《菟丝子 · 序章》脚本结构校验器
 * 零依赖的 YAML 子集解析 + 图结构校验；把问题打印成「源节点 → 目标节点」的人话。
 * 与 tests/script.test.js 共用同一套规则，避免校验器与测试结论分裂。
 */
const fs = require('node:fs');
const path = require('node:path');

const PLACEHOLDERS = ['{d20}', '{will}', '{mod}', '{total}', '{dc}'];
const ENDINGS = ['ending_clean_exit', 'ending_both_absorbed', 'ending_she_lives',
  'ending_goggles_out', 'ending_two_signals', 'ending_broken_gate'];

function stripComment(s) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === '#') return s.slice(0, i);
  }
  return s;
}

function parseScalar(s) {
  s = s.trim();
  if (!s) return '';
  if ((s[0] === '"' && s.endsWith('"')) || (s[0] === "'" && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\"/g, '"');
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s.startsWith('{') && s.endsWith('}')) {
    const out = {};
    for (const part of s.slice(1, -1).split(',')) {
      const i = part.indexOf(':');
      if (i < 0) continue;
      out[part.slice(0, i).trim()] = parseScalar(part.slice(i + 1));
    }
    return out;
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    return s.slice(1, -1).split(',').map(x => parseScalar(x)).filter(x => x !== '');
  }
  return s;
}

function tokenize(text) {
  return text.split('\n').map(raw => {
    const m = raw.match(/^(\s*)(.*)$/);
    return { indent: m[1].length, body: stripComment(m[2]).trimEnd().trim() };
  }).filter(l => l.body !== '');
}

/** 缩进块递归解析：支持 map、list、list 内嵌 map、- text: ... 后同级续字段 */
function parseBlock(lines, start, indent) {
  if (start >= lines.length) return [null, start];
  if (lines[start].body.startsWith('- ')) {
    const arr = [];
    let i = start;
    while (i < lines.length && lines[i].indent === indent && lines[i].body.startsWith('- ')) {
      const rest = lines[i].body.slice(2).trim();
      const ci = rest.indexOf(':');
      if (ci > 0 && /^[^:\s]+:\s*(.*)$/.test(rest)) {
        const obj = {};
        const k = rest.slice(0, ci).trim();
        const v = rest.slice(ci + 1).trim();
        obj[k] = v === '' ? null : parseScalar(v);
        i++;
        while (i < lines.length && lines[i].indent > indent) {
          const line = lines[i].body;
          const p = line.indexOf(':');
          if (p < 0) { i++; continue; }
          const key = line.slice(0, p).trim();
          const val = line.slice(p + 1).trim();
          if (val !== '') obj[key] = parseScalar(val);
          else {
            const nextLine = lines[i + 1];
            if (nextLine && nextLine.indent > lines[i].indent) {
              const [sub, next] = parseBlock(lines, i + 1, nextLine.indent);
              obj[key] = sub;
              i = next;
            } else obj[key] = null;
            continue;
          }
          i++;
        }
        arr.push(obj);
      } else {
        arr.push(parseScalar(rest));
        i++;
      }
    }
    return [arr, i];
  }
  const obj = {};
  let i = start;
  while (i < lines.length && lines[i].indent === indent && !lines[i].body.startsWith('- ')) {
    const line = lines[i].body;
    const p = line.indexOf(':');
    if (p < 0) { i++; continue; }
    const key = line.slice(0, p).trim();
    const val = line.slice(p + 1).trim();
    if (val !== '') obj[key] = parseScalar(val);
    else {
      const nextLine = lines[i + 1];
      if (nextLine && nextLine.indent > indent) {
        const [sub, next] = parseBlock(lines, i + 1, nextLine.indent);
        obj[key] = sub;
        i = next;
      } else obj[key] = null;
      continue;
    }
    i++;
  }
  return [obj, i];
}

function parseYAML(text) {
  const lines = tokenize(text);
  const [obj] = parseBlock(lines, 0, lines[0].indent);
  return obj;
}

function nodesOf(script) {
  return Object.keys(script).filter(k => k !== 'start' && k !== 'state');
}

function edgesOf(script) {
  const edges = [];
  for (const id of nodesOf(script)) {
    const n = script[id];
    if (!n || typeof n !== 'object') continue;
    if (n.jump !== undefined) edges.push([id, n.jump]);
    if (Array.isArray(n.choice)) {
      for (const c of n.choice) if (c && c.jump !== undefined) edges.push([id + ' · choice', c.jump]);
    }
    if (n.roll) {
      if (n.roll.on_success !== undefined) edges.push([id + ' · on_success', n.roll.on_success]);
      if (n.roll.on_failure !== undefined) edges.push([id + ' · on_failure', n.roll.on_failure]);
    }
  }
  return edges;
}

function validateScript(script) {
  const errors = [];
  const ids = nodesOf(script);
  const set = new Set(ids);

  if (!script.start || !set.has(script.start)) errors.push('start 未指向存在的节点: ' + script.start);
  if (!script.state || typeof script.state !== 'object') errors.push('缺少 state 映射');

  const edges = edgesOf(script);
  for (const [from, to] of edges) {
    if (!set.has(to)) errors.push(`断链：${from} → ${to}（目标不存在）`);
  }

  const seen = new Set();
  const queue = script.start && set.has(script.start) ? [script.start] : [];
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
  for (const id of ids) if (!seen.has(id)) errors.push('不可达节点：' + id);

  const endings = ids.filter(id => script[id] && script[id].ending !== undefined);
  if (endings.length !== 6) errors.push('结局数不为 6：' + endings.length);
  for (const e of ENDINGS) if (!endings.includes(e)) errors.push('缺少结局：' + e);
  for (const id of endings) {
    const n = script[id];
    if (n.jump !== undefined || n.choice !== undefined || n.roll !== undefined) {
      errors.push('结局节点仍带后继：' + id);
    }
  }

  const choices = ids.filter(id => script[id] && Array.isArray(script[id].choice));
  if (choices.length !== 5) errors.push('choice 节点数不为 5：' + choices.length);
  for (const id of choices) {
    const cs = script[id].choice;
    if (cs.length < 2) errors.push('选项不足 2 个：' + id);
    for (const c of cs) {
      if (!c || !c.text) errors.push('选项缺 text：' + id);
      if (!c || !c.jump) errors.push('选项缺 jump：' + id);
    }
  }

  const rolls = ids.filter(id => script[id] && script[id].roll);
  if (rolls.length !== 2) errors.push('roll 节点数不为 2：' + rolls.length);
  for (const id of rolls) {
    const r = script[id].roll;
    for (const k of ['success_text', 'failure_text']) {
      if (!r[k]) { errors.push(`${id} 缺 ${k}`); continue; }
      for (const ph of PLACEHOLDERS) {
        if (!r[k].includes(ph)) errors.push(`${id} 的 ${k} 缺占位符 ${ph}`);
      }
    }
  }

  const state = script.state || {};
  for (const ob of [1, 2, 3, 4]) {
    const dc = evalDc(rolls.map(id => script[id].roll.dc)[0], { ...state, obsession: ob });
    if (dc !== 10 + ob * 2) errors.push(`dc 求值异常：obsession=${ob} 时得到 ${dc}`);
  }

  const indeg = new Map(ids.map(id => [id, 0]));
  for (const [from, to] of edges) {
    const target = String(to).split(' · ')[0];
    if (indeg.has(target)) indeg.set(target, indeg.get(target) + 1);
  }
  for (const id of ids) {
    if (indeg.get(id) === 0 && id !== script.start) errors.push('孤立节点：' + id);
    const n = script[id];
    const hasNext = n && (n.jump || (Array.isArray(n.choice) && n.choice.length) || n.roll);
    if (!hasNext && !n.ending) errors.push('断头路径：' + id);
  }

  return { ids, edges, endings, errors };
}

function evalDc(expr, state) {
  if (typeof expr === 'number') return expr;
  if (typeof expr !== 'string') return NaN;
  try {
    return new Function(...Object.keys(state), `return (${expr}); `)(...Object.values(state));
  } catch {
    return NaN;
  }
}

if (require.main === module) {
  const file = process.argv[2] || path.join(__dirname, '..', 'script', 'vine-prologue.yaml');
  const script = parseYAML(fs.readFileSync(file, 'utf8'));
  const r = validateScript(script);
  console.log(`节点 ${r.ids.length} · 转移边 ${r.edges.length} · 结局 ${r.endings.length}`);
  if (r.errors.length) {
    for (const e of r.errors) console.log('✗ ' + e);
    process.exitCode = 1;
  } else {
    console.log('✓ 结构校验通过，无断链、无孤立节点、无断头路径');
  }
}

module.exports = { parseYAML, validateScript, nodesOf, edgesOf, evalDc, PLACEHOLDERS, ENDINGS };
