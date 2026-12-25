import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { analyze, report } from '../tools/retention.mjs'

// 所有测试数据均为虚构。
test('空模板和缺失字段均保留未知，不据播放与曝光倒推点击率', () => {
  const template = JSON.parse(readFileSync(new URL('../templates/metrics.json', import.meta.url), 'utf8'))
  assert.deepEqual(analyze(template), analyze({}))
  assert.match(report({ views: 10, impressions: 100 }), /后台点击率 未知/)
  assert.match(report(template), /后台完播率 未知/)
})

test('平均观看比例独立计算，末点留存不替代后台完播率', () => {
  const input = { durationSec: 20, avgWatchSec: 12, retention: [{ sec: 20, pct: 41 }] }
  assert.equal(analyze(input).avgWatchPct, 60)
  assert.equal(analyze(input).completionPct, null)
  assert.equal(analyze({ ...input, completionPct: 0 }).completionPct, 0)
  assert.equal(analyze({ avgWatchSec: 10 }).avgWatchPct, null)
  assert.equal(analyze({ durationSec: 20, avgWatchSec: 30 }).avgWatchPct, 150)
})

test('零播放或零曝光不报告相应比率', () => {
  const input = { views: 0, completionPct: 0, impressions: 0, ctrPct: 0, avgWatchSec: 0, durationSec: 5 }
  assert.deepEqual(analyze(input), { completionPct: null, avgWatchPct: null, intervals: [] })
  assert.match(report(input), /后台点击率 未知/)
  assert.match(report(input), /零播放/)
})

test('不等间隔按实际秒数计算，保留回升和每个交叠镜头', () => {
  const input = {
    retention: [{ sec: 2, pct: 99 }, { sec: 4, pct: 103 }, { sec: 14, pct: 83 }],
    shots: [{ sec: 3, label: '甲' }, { sec: 4, label: '乙' }, { sec: 8, label: '丙' }, { sec: 14, label: '丁' }],
  }
  assert.deepEqual(analyze(input).intervals, [
    { start: 2, end: 4, changePp: 4, ppPerSec: 2, labels: ['镜头未标注', '甲'] },
    { start: 4, end: 14, changePp: -20, ppPerSec: -2, labels: ['乙', '丙'] },
  ])
  assert.match(report(input), /4–14 秒 .*?-20 个百分点（平均 -2 个百分点\/秒）.*?乙 → 丙/)
})

test('拒绝非法百分数、计数、时间和不完整的采样点', () => {
  const point = { sec: 4, pct: 42 }
  for (const input of [
    null, [], { views: '0' }, { views: 0.5 }, { ageHours: -1 }, { durationSec: 0 },
    { completionPct: 101 }, { ctrPct: -1 }, { retention: [{ sec: 0 }] },
    { retention: [point, point] }, { retention: [point, { sec: 3, pct: 90 }] },
    { durationSec: 3, retention: [point] }, { shots: [{ sec: 0, label: '' }] },
  ]) assert.throws(() => analyze(input))
})
