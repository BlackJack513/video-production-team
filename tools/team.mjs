import { mkdirSync, readdirSync, readFileSync, writeFileSync, copyFileSync, existsSync, lstatSync, openSync, readSync, closeSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../work/', import.meta.url))
const templates = fileURLToPath(new URL('../templates/', import.meta.url))
const read = path => readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
const profiles = ['independent', 'bitroom']

// 按依赖顺序排列。日期均为北京时间，公开日为 D。
export const tasks = [
  ['brief', 'producer', [], -4, '09:00'],
  ['evidence', 'researcher', ['brief'], -4, '18:00', 'src'],
  ['art', 'artist', ['brief'], -4, '18:00', 'art'],
  ['script', 'writer', ['evidence'], -3, '11:00'],
  ['board', 'director', ['script', 'art'], -3, '15:00'],
  ['package', 'packaging', ['script', 'art'], -3, '15:00', 'cover'],
  ['script-review', 'reviewer', ['board', 'package'], -3, '19:00'],
  ['voice', 'voice', ['script-review'], -2, '11:00', 'audio'],
  ['cut', 'director', ['voice'], -2, '17:00', 'render'],
  ['art-check', 'artist', ['cut'], -2, '19:00'],
  ['final-review', 'reviewer', ['cut', 'art-check'], -2, '21:00'],
  ['archive', 'archivist', ['final-review'], null, null],
  ['submission', 'producer', ['final-review'], -1, '12:00'],
  ['live', 'producer', ['submission'], 0, '07:00'],
  ['analysis', 'analyst', ['live'], 1, '07:00'],
  ['followup', 'analyst', ['live'], 3, '07:00']
]

function shift(date, days) {
  const d = new Date(date + 'T00:00:00Z')
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== date)
    throw Error('公开日期请用有效的 YYYY-MM-DD')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function folder(base, id) {
  if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(id ?? '') || /^(con|prn|aux|nul|com\d|lpt\d)$/.test(id))
    throw Error('期号用小写字母、数字、短横线或下划线，首位为字母或数字')
  const dir = join(base, id)
  for (const path of [base, dir]) if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw Error('不能使用链接目录')
  return dir
}

function plans(base) {
  if (!existsSync(base)) return []
  return readdirSync(base, { withFileTypes:true })
    .filter(e => e.isDirectory() && existsSync(join(base, e.name, 'plan.json')))
    .map(e => [e.name, JSON.parse(read(join(base, e.name, 'plan.json')))])
}

export function init(base, id, profile, date) {
  const dir = folder(base, id)
  if (!profiles.includes(profile)) throw Error('请选择 independent 或 bitroom')
  shift(date, 0)
  for (const [other, p] of plans(base)) {
    if (profile === p.profile && date === p.date) throw Error('同账号当天已排 ' + other)
  }
  mkdirSync(base, {recursive:true})
  mkdirSync(dir)
  for (const [key,,,,, sub] of tasks) {
    writeFileSync(join(dir, key + '.md'), '')
    if (sub) mkdirSync(join(dir, sub))
  }
  for (const file of ['metrics.json', 'archive.json']) copyFileSync(join(templates, file), join(dir, file))
  writeFileSync(join(dir, 'plan.json'), JSON.stringify({profile, date}, null, 2) + '\n')
  return dir
}

// 直接读取交付文件，媒体分块处理。相同文字重新交接也会产生新的记录。
function digest(path) {
  const stat = lstatSync(path)
  if (stat.isSymbolicLink()) throw Error('交付中不能用链接 ' + path)
  const h = createHash('sha256')
  if (stat.isDirectory()) {
    for (const file of readdirSync(path).sort())
      h.update(JSON.stringify([file, digest(join(path, file))]))
  } else {
    const fd = openSync(path, 'r')
    try {
      const buf = Buffer.alloc(1024 * 256)
      let n
      while ((n = readSync(fd, buf)) > 0) h.update(buf.subarray(0, n))
    } finally { closeSync(fd) }
  }
  return h.digest('hex')
}

function history(dir) {
  const log = join(dir, 'history.jsonl')
  return existsSync(log) ? read(log).trim().split(/\r?\n/).filter(Boolean).map(s => JSON.parse(s)) : []
}

export function inspect(dir) {
  const plan = JSON.parse(read(join(dir, 'plan.json')))
  if (!profiles.includes(plan.profile)) throw Error('账号配置无效')
  const log = history(dir)
  const rows = new Map()
  for (const [key, role, deps, day, hour, sub] of tasks) {
    const prev = log.findLast(e => e.key === key)
    const files = [key + '.md']
    if (key === 'archive') files.push('archive.json')
    if (key === 'submission') files.push('plan.json')
    if (sub) files.push(sub)
    const data = {inputs: deps.map(d => rows.get(d).prev?.seq), files: files.map(f => existsSync(join(dir, f)) ? digest(join(dir, f)) : null)}
    if (key === 'brief') data.profile = plan.profile
    if (key === 'archive' && prev?.data?.assets) {
      try { data.assets = catalog(dir).assets.map(asset => asset.hash) }
      catch { data.assets = null }
    }
    const waiting = deps.filter(d => !rows.get(d).ok)
    const state = waiting.length ? '等 ' + waiting.join('、') : !prev ? '可接手' : prev.reason ? '退回 ' + prev.reason :
      data.files.includes(null) || JSON.stringify(data) !== JSON.stringify(prev.data) ? '待复验' : '已交接'
    const version = deps.map(d => d + '#' + rows.get(d).prev?.seq).join(' ')
    const when = day === null ? '成片反馈后' : shift(plan.date, day) + ' ' + hour
    rows.set(key, {key, role, when, state, version, ok:state === '已交接', waiting, prev, data, sub})
  }
  return rows
}

export function record(dir, key, who, reason = null) {
  who = who?.trim()
  const rows = inspect(dir)
  const row = rows.get(key)
  if (!row || !who?.trim()) throw Error('请指定环节和真实交付者的线程标识')
  if (reason !== null) {
    if (!reason.trim()) throw Error('请说明退回位置、原因及验收方法')
  } else {
    if (row.waiting.length) throw Error(row.state)
    if (row.ok) throw Error('该版已交接')
    const note = read(join(dir, key + '.md')).trim()
    if (!note) throw Error('缺交付记录 ' + key + '.md')
    if (row.role === 'reviewer' || key === 'art-check') {
      if (!/^结论[：:]\s*通过$/.test(note.split(/\r?\n/)[0])) throw Error('仅可签收明确通过的审片单')
      const [, version, ...body] = note.split(/\r?\n/)
      if (version !== row.version || !body.join('').trim()) throw Error('审片单第二行应写 ' + row.version + '，另附验收依据')
    }
    if (row.role === 'reviewer') {
      if (history(dir).some(e => !e.reason && e.who === who && rows.get(e.key).role !== 'reviewer'))
        throw Error('审片人必须独立于制作人员')
    } else if (history(dir).some(e => !e.reason && e.who === who && rows.get(e.key).role === 'reviewer')) {
      throw Error('审片人不能兼任本期制作')
    }
    if (key === 'archive') row.data.assets = catalog(dir).assets.map(asset => asset.hash)
    if (row.sub) {
      const media = {art:/\.(png|jpe?g|webp|svg)$/i, cover:/\.(png|jpe?g|webp)$/i, audio:/\.(wav|mp3|m4a|flac|aac|ogg)$/i, render:/\.(mp4|mov|webm|mkv)$/i}
      const path = join(dir, row.sub)
      if (!readdirSync(path, {withFileTypes:true}).some(f => f.isFile() && (!media[row.sub] || media[row.sub].test(f.name)) && lstatSync(join(path, f.name)).size))
        throw Error('缺实际交付文件 ' + row.sub + '/')
    }
  }
  const event = {seq: history(dir).length + 1, at:new Date().toISOString(), key, who, reason, data:row.data}
  appendFileSync(join(dir, 'history.jsonl'), JSON.stringify(event) + '\n')
}

function catalog(dir) {
  const entry = JSON.parse(read(join(dir, 'archive.json')))
  const required = text => typeof text === 'string' && text.trim()
  if (!required(entry.feedback)) throw Error('缺老板原话，不得代填')
  for (const k of ['praise','issues','keep','improve']) {
    if (!Array.isArray(entry[k]) || !entry[k].every(required)) throw Error(k + ' 应为文字数组')
  }
  if (!Array.isArray(entry.assets)) throw Error('assets 应为素材数组')
  const assets = entry.assets.map(a => {
    if (!['name','path','version','usage','rights'].every(k => required(a[k]))) throw Error('素材缺名称、路径、版本、用途或权利依据')
    if (!['ready','hold','retired'].includes(a.status)) throw Error('素材状态无效')
    const parts = a.path.split('/')
    if (parts.some(p => !p || p === '..' || p === '.' || /[:\\]/.test(p) || /[. ]$/.test(p))) throw Error('素材路径仅限本期相对路径')
    if (a.status !== 'ready') return {...a, hash:null}
    let file = dir
    for (const p of parts) {
      file = join(file, p)
      if (!existsSync(file) || lstatSync(file).isSymbolicLink()) throw Error('缺素材或发现链接 ' + a.path)
    }
    if (!lstatSync(file).isFile() || !lstatSync(file).size) throw Error('素材需要可用文件 ' + a.path)
    return {...a, hash:digest(file)}
  })
  return {...entry,assets}
}

function library(base, profile, query = '') {
  if (!profiles.includes(profile)) throw Error('请选择 independent 或 bitroom')
  const lines = []
  for (const [id,p] of plans(base).sort((a,b) => b[1].date.localeCompare(a[1].date))) {
    if (p.profile !== profile) continue
    const dir = folder(base,id)
    const row = inspect(dir).get('archive')
    if (!row.ok) {
      if (row.prev) lines.push(id + ' ｜ 归档待复核，暂停推荐')
      continue
    }
    const entry = catalog(dir)
    const items = [
      ...entry.keep.map(x => '保留 ｜ ' + x),
      ...entry.improve.map(x => '改进 ｜ ' + x),
      ...entry.assets.filter(a => a.status === 'ready').map(a => [a.name,a.version,a.usage,a.rights,'work/' + id + '/' + a.path].join(' ｜ '))
    ]
    for (const item of items) if ((id + ' ' + item).toLowerCase().includes(query.toLowerCase())) lines.push(id + ' ｜ ' + item)
  }
  return lines.join('\\n') || '本账号暂无匹配的已归档条目'
}

export function run(args, base = root) {
  const [cmd, id, a, b, ...rest] = args
  if (cmd === 'library') return library(base, id, a)
  if (cmd === 'calendar') {
    const days = Number(a ?? 7)
    if (!Number.isInteger(days) || days < 1 || days > 90) throw Error('预览天数应为 1 到 90')
    const lines = ['账号 ｜ 开题 ｜ 稿审 ｜ 终审 ｜ 前日投稿 ｜ 公开（北京时间）']
    const scheduled = plans(base)
    for (let n = 0; n < days; n++) {
      const date = shift(id, n)
      const slot = scheduled.filter(([,p]) => p.date === date).map(([k,p]) => p.profile + '/' + k).join('、')
      lines.push([slot || '空位', ...[-4,-3,-2].map(i => shift(date, i)), shift(date, -1) + ' 12:00', date + ' 07:00'].join(' ｜ '))
    }
    return lines.join('\n')
  }
  if (!['new', 'status', 'done', 'return'].includes(cmd)) throw Error('用法见 README.md，支持 library、calendar、new、status、done、return')
  const dir = cmd === 'new' ? init(base, id, a, b) : folder(base, id)
  if (cmd === 'done') record(dir, a, b)
  if (cmd === 'return') record(dir, a, b, rest.join(' '))
  return [id + ' ｜ 北京时间 ｜ ' + JSON.parse(read(join(dir,'plan.json'))).profile, ...[...inspect(dir).values()].map(r =>
    [r.when, r.key, r.role, r.state, r.prev && r.prev.who + ' #' + r.prev.seq, (r.role === 'reviewer' || r.key === 'art-check') && !r.waiting.length ? r.version : null].filter(Boolean).join(' ｜ '))].join('\n')
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { console.log(run(process.argv.slice(2))) }
  catch (e) { console.error(e.message); process.exitCode = 1 }
}
