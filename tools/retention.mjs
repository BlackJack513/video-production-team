import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

function check(value, key, max = Infinity) {
  if (!Number.isFinite(value) || value < 0 || value > max) {
    throw new Error(key + ' 需要非负数字' + (max < Infinity ? '，上限为 ' + max : ''))
  }
}

function validate(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('快照需要 JSON 对象')
  for (const key of ['ageHours', 'durationSec', 'avgWatchSec', 'views', 'impressions', 'ctrPct', 'completionPct']) {
    if (data[key] == null) continue
    check(data[key], key, key.endsWith('Pct') ? 100 : Infinity)
    if (['views', 'impressions'].includes(key) && !Number.isSafeInteger(data[key])) {
      throw new Error(key + ' 需要整数')
    }
  }
  if (data.durationSec === 0) throw new Error('durationSec 必须大于零')
  for (const key of ['source', 'notes']) {
    if (data[key] != null && typeof data[key] !== 'string') throw new Error(key + ' 需要文本')
  }
  for (const key of ['retention', 'shots']) {
    const rows = data[key] ?? []
    if (!Array.isArray(rows)) throw new Error(key + ' 需要数组')
    let last = -1
    for (const row of rows) {
      check(row?.sec, key + '.sec', data.durationSec ?? Infinity)
      if (row.sec <= last) throw new Error(key + ' 时间应严格递增')
      last = row.sec
      if (key === 'retention') check(row.pct, 'retention.pct')
      else if (typeof row.label !== 'string' || !row.label.trim()) throw new Error('shots.label 需要镜头说明')
    }
  }
}

export function analyze(data) {
  validate(data)
  const { views, durationSec, avgWatchSec, completionPct, shots = [], retention = [] } = data
  const result = { completionPct: null, avgWatchPct: null, intervals: [] }
  if (views === 0) return result
  result.completionPct = completionPct ?? null
  if (durationSec && avgWatchSec != null) result.avgWatchPct = avgWatchSec / durationSec * 100

  // 镜头按 [起点, 下一镜起点) 取交集，避免把结束时刚出现的镜头算进来。
  const points = retention ?? []
  const timeline = shots ?? []
  for (let i = 1; i < points.length; i++) {
    const { sec: start, pct } = points[i - 1]
    const { sec: end, pct: next } = points[i]
    const labels = timeline.filter((shot, j) =>
      shot.sec < end && (timeline[j + 1]?.sec ?? Infinity) > start
    ).map(shot => shot.label)
    if (!timeline.length || timeline[0].sec > start) labels.unshift('镜头未标注')
    const changePp = next - pct
    result.intervals.push({ start, end, changePp, ppPerSec: changePp / (end - start), labels })
  }
  return result
}

const display = (n, unit) => n == null ? '未知' : Number(n.toFixed(2)) + unit
const signed = n => (n > 0 ? '+' : '') + display(n, '')

export function report(data) {
  const { completionPct, avgWatchPct, intervals } = analyze(data)
  const lines = [
    '公开后 ' + display(data.ageHours, ' 小时') + ' ｜ 片长 ' + display(data.durationSec, ' 秒'),
    '流量来源 ' + (data.source || '未知') + ' ｜ 备注 ' + (data.notes || '无'),
    '曝光 ' + display(data.impressions, '') + ' ｜ 后台点击率 ' + display(data.impressions === 0 ? null : data.ctrPct, '%') + ' ｜ 播放 ' + display(data.views, ''),
    '后台完播率 ' + display(completionPct, '%') + ' ｜ 平均观看 ' + display(data.views === 0 ? null : data.avgWatchSec, ' 秒') + ' ｜ 平均观看比例 ' + display(avgWatchPct, '%'),
  ]
  if (data.views === 0) return [...lines, '零播放，暂不解读观看指标。'].join('\n')
  if (!intervals.length) lines.push('至少需要两个留存采样点才能定位区间。')
  for (const { start, end, changePp, ppPerSec, labels } of intervals) {
    lines.push(`${start}–${end} 秒 ｜ ${signed(changePp)} 个百分点（平均 ${signed(ppPerSec)} 个百分点/秒）｜ ${labels.join(' → ')}`)
  }
  if (intervals.length) lines.push('只比较采样点间的净变化。长短区间分开看，跳看和回看都可能影响曲线。')
  lines.push('播放量与留存样本量可能不同。样本少或来源不明时只记线索。同账号、同观察窗口、相近片长和来源再对照。')
  return lines.join('\n')
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 3) throw new Error('用法 node tools/retention.mjs <快照.json>')
    const json = readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, '')
    console.log(report(JSON.parse(json)))
  } catch (error) {
    console.error('无法分析快照。' + error.message)
    process.exitCode = 1
  }
}
