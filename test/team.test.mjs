import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { init, inspect, record, run, tasks } from '../tools/team.mjs'

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'video-team-'))
  t.after(() => rmSync(base, { recursive:true, force:true }))
  const dir = init(base, 'ep01', 'independent', '2027-01-01')
  const write = (file, value) => writeFileSync(join(dir,file), value)
  function deliver(key) {
    const {role, version, sub} = inspect(dir).get(key)
    write(key + '.md', (role === 'reviewer' || key === 'art-check' ? '结论：通过\n' + version + '\n' : '') + '虚构测试记录 ' + key)
    if (sub) write(sub + '/' + ({art:'frame.png',cover:'c.png', audio:'a.wav', render:'v.mp4', src:'test.txt'})[sub], 'fake fixture')
    if (key === 'archive') write('archive.json',JSON.stringify({feedback:'虚构评价',praise:[],issues:[],keep:[],improve:[],assets:[]}))
    record(dir, key, role + '-thread')
  }
  return {base, dir, write, deliver}
}

test('每日开档，跨年倒排，禁止同号同日重复或越界路径', t => {
  const {base,dir} = fixture(t)
  assert.match(run(['calendar','2027-01-01','2'],base), /2026-12-31 12:00 ｜ 2027-01-01 07:00/)
  assert.match(run(['status','ep01'],base), /2026-12-28 09:00/)
  assert.ok(existsSync(join(dir,'src')))
  assert.throws(() => init(base,'ep02','independent','2027-01-01'), /已排/)
  assert.throws(() => init(base,'..','independent','2027-01-02'))
  assert.throws(() => init(base,'ep03','independent','2027-02-29'))
  init(base,'ep02','bitroom','2027-01-01')
})

test('不能跳过实验、冒充独立审片、用空文件交付或用台本代替声音', t => {
  const {dir,write,deliver} = fixture(t)
  assert.throws(() => record(dir,'brief','p'), /缺交付/)
  assert.throws(() => record(dir,'script','writer'), /等 evidence/)
  for (const k of ['brief','evidence','art','script','board','package']) deliver(k)
  write('script-review.md','结论：通过')
  assert.throws(() => record(dir,'script-review','reviewer'), /验收依据/)
  write('script-review.md','结论：通过\nboard#5 package#6\n虚构验收依据')
  assert.throws(() => record(dir,'script-review',' writer-thread '), /独立/)
  deliver('script-review')
  write('voice.md','虚构台本')
  assert.throws(() => record(dir,'voice','voice-thread'), /缺实际/)
})

test('退回一个环节会拦住下游，改稿后旧审片单不能重签', t => {
  const {dir,write,deliver} = fixture(t)
  for (const [k] of tasks) deliver(k)
  assert.ok([...inspect(dir).values()].every(r => r.ok))
  record(dir,'board','reviewer-thread','镜头二提前泄底')
  assert.ok(inspect(dir).get('package').ok)
  assert.equal(inspect(dir).get('cut').ok, false)
  deliver('board')
  assert.throws(() => record(dir,'script-review','reviewer-thread'), /第二行/)
  deliver('script-review')
  write('script.md','虚构新版')
  assert.equal(inspect(dir).get('voice').ok, false)
  assert.equal(inspect(dir).get('script').state, '待复验')
  assert.equal(inspect(dir).get('live').ok, false)
})

test('更换成片、改时间和换账号分别触发复验', t => {
  const {dir,write,deliver} = fixture(t)
  for (const [k] of tasks) deliver(k)
  write('render/v.mp4','fake v2')
  assert.equal(inspect(dir).get('cut').state,'待复验')
  assert.equal(inspect(dir).get('final-review').ok,false)
  record(dir,'cut','director-thread')
  assert.throws(() => record(dir,'art-check','artist-thread'), /第二行/)
  deliver('art-check')
  deliver('final-review')
  deliver('submission')
  write('plan.json',JSON.stringify({profile:'independent',date:'2027-01-02'}))
  assert.ok(inspect(dir).get('final-review').ok)
  assert.equal(inspect(dir).get('submission').ok,false)
  write('plan.json',JSON.stringify({profile:'bitroom',date:'2027-01-02'}))
  assert.equal(inspect(dir).get('brief').ok,false)
})

test('九个项目岗位与工作流逐项匹配', () => {
  const roles = new Set(tasks.map(t => t[1]))
  assert.equal(roles.size, 10) // 九个岗位加总负责人
  for (const role of roles) {
    if (role === 'producer') continue
    const conf = readFileSync(new URL('../.codex/agents/' + role + '.toml',import.meta.url),'utf8')
    assert.ok(conf.includes('name = "' + role + '"') && conf.includes('developer_instructions = """'))
  }
})

test('老板未评价不代签，归档不阻塞投稿，素材按账号、状态和版本检索', t => {
  const {dir,write,deliver,base} = fixture(t)
  for (const [k] of tasks) if (k !== 'archive') deliver(k)
  write('archive.md','虚构记录')
  assert.throws(() => record(dir,'archive','archive-thread'),/原话/)
  const asset = {name:'虚构样例',path:'../missing',version:'v1',usage:'对照',rights:'测试自制',status:'ready'}
  const save = () => write('archive.json',JSON.stringify({feedback:'虚构原话',praise:[],issues:[],keep:['先猜'],improve:['停顿'],assets:[asset,{...asset,status:'hold',name:'待查条目'}]}))
  save()
  assert.throws(() => record(dir,'archive','archive-thread'), /相对路径/)
  asset.path = 'fixture.txt'
  write(asset.path,'v1')
  save()
  record(dir,'archive','archive-thread')
  const list = run(['library','independent'],base)
  assert.match(list,/先猜/)
  assert.match(list,/虚构样例/)
  assert.doesNotMatch(list,/待查条目/)
  assert.doesNotMatch(run(['library','bitroom'],base),/先猜/)
  assert.doesNotMatch(run(['library','independent','停顿'],base),/先猜/)
  write(asset.path,'v2')
  assert.match(run(['library','independent'],base),/待复核/)
  assert.ok(inspect(dir).get('submission').ok)
})

test('美术与研究并行，缺少样张不能交接，风格变更后分镜与封面都须复验', t => {
  const {dir,write,deliver} = fixture(t)
  deliver('brief')
  assert.equal(inspect(dir).get('art').state,'可接手')
  deliver('evidence')
  deliver('script')
  for (const k of ['board','package']) assert.throws(() => record(dir,k,'worker'), /等 art/)
  write('art.md','虚构视觉规范')
  write('art/readme.txt','没有视觉样张')
  assert.throws(() => record(dir,'art','artist-thread'), /缺实际/)
  for (const k of ['art','board','package','script-review','voice','cut']) deliver(k)
  assert.throws(() => record(dir,'final-review','reviewer-thread'), /等 art-check/)
  write('art-check.md','结论：退回')
  assert.throws(() => record(dir,'art-check','artist-thread'), /明确通过/)
  deliver('art-check')
  assert.throws(() => record(dir,'final-review','artist-thread'), /缺交付/)
  write('final-review.md','结论：通过\n' + inspect(dir).get('final-review').version + '\n虚构依据')
  assert.throws(() => record(dir,'final-review','artist-thread'), /独立/)
  deliver('final-review')
  write('art/frame.png','fake revised')
  const rows = inspect(dir)
  for (const k of ['art','board','package','final-review']) assert.equal(rows.get(k).ok,false)
  assert.ok(rows.get('script').ok)
})
