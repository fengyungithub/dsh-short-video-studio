/**
 * 冒烟：画布「⚙ 配置」面板（真浏览器）
 * 覆盖：顶栏按钮 → 面板渲染全部字段 → 改画幅 → POST /canvas/state（含 expectedRev）
 *       → 保存后面板关闭、画布刷新、顶栏摘要更新；配置卡显示「编辑配置」按钮。
 * 用法：node scripts/preview-config-panel.mjs
 * 产物：e2e-out/ui/config-panel.png
 */
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, normalize } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const STUDIO = join(ROOT, 'studio')
const OUT = join(ROOT, 'e2e-out', 'ui')
const ROUTE_ROOT = '/dsh-short-video-studio'

let pass = 0
let fail = 0
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}

const PROJECT = {
  schemaVersion: 1,
  sessionId: 's-preview',
  settings: {
    aspectRatio: '16:9', duration: '90 秒', audioMode: 'dialogue-led',
    mode: 'balanced', imageTier: 'balanced', delivery: 'native',
    characterCardVariant: 'single', voicePlan: 'existing', subtitles: 'none',
    language: 'zh', style: 'cinematic-live-action', bgmMode: 'none',
    reviewMode: 'batch', shotGate: 'verdict', spaceGate: false, geographyGate: false, storyboardMode: 'text', flow: 'story',
    rev: 4, breakingRev: 4, configured: true,
    meta: { updatedBy: 'agent', sources: { flow: 'agent', aspectRatio: 'agent' } },
    groupOrder: ['项目配置', 'story planning'],
  },
  nodes: [
    {
      id: 'cfg-s-preview', kind: 'text', title: '项目配置（STEP 0）', group: '项目配置',
      status: 'ready', order: -1, content: '## 项目配置（STEP 0）\n\n| 项 | 值 |\n| --- | --- |\n| 画幅 | 16:9 |',
      params: { configCard: true, configRev: 4, config: { rev: 4 } },
    },
    { id: 'n-brief', kind: 'text', title: '项目简报', group: 'story planning', status: 'ready', order: 1, content: '# 项目简报' },
  ],
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' }
const jsonRes = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }

let savedPatch = null
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const rel = url.pathname.startsWith(ROUTE_ROOT + '/') ? url.pathname.slice(ROUTE_ROOT.length + 1) : ''
  if (rel === 'api/canvas') { jsonRes(res, 200, PROJECT); return }
  if (rel === 'api/canvas/state' && req.method === 'GET') {
    jsonRes(res, 200, {
      settings: PROJECT.settings,
      rev: PROJECT.settings.rev || 0,
      configured: true,
      cardNodeId: 'cfg-s-preview',
      gates: {
        // v1.21：flow 已删除，门基线是常量（契约门开 / 流程门关）
        source: 'baseline', confirmed: false, needsConfirm: false, autoConfirmed: false,
        reason: '', params: {},
        resolved: { h3: true, capacity: true, shotTable: true, plan: true, shot: false, config: false, approval: false, production: false, geography: false, space: false, imageReview: false, videoReview: false },
        sources: [], manual: {},
        // 门的人读清单由后端下发（前端只渲染）——这里模拟后端 GATE_CATALOG
        catalog: [
          { id: 'h3', zh: 'H3 提示词契约', kind: 'contract', note: '校验视频提示词的分段结构', default: true },
          { id: 'capacity', zh: '容量（帧数上下限）', kind: 'contract', note: '帧数必须在训练区间内且落在网格上', default: true },
          { id: 'shotTable', zh: '镜头表一致性', kind: 'flow', note: '按镜头表逐条对账台词 / 时长 / 声线', default: false },
          { id: 'plan', zh: '镜头表一致性（旧名 plan）', kind: 'flow', note: 'shotTable 的别名，两者等价', default: false },
          { id: 'shot', zh: '逐镜自检', kind: 'flow', note: '每镜渲完必须抽帧核对才能渲下一镜', default: false },
          { id: 'config', zh: '项目配置', kind: 'flow', note: '要求先建项目配置卡', default: false },
          { id: 'approval', zh: '创作批准', kind: 'flow', note: '资产卡 / 镜头表 / 分镜 / 片段需人工批准', default: false },
          { id: 'production', zh: '系列制片', kind: 'flow', note: '系列模式校验制片阶段与包版本', default: false },
          { id: 'geography', zh: '空间地理', kind: 'flow', note: '校验镜头表的墙位字段与地标可见性', default: false },
          { id: 'space', zh: '空间对账', kind: 'flow', note: '同场景续接 / 硬切镜要做跨镜空间对账', default: false },
          { id: 'imageReview', zh: '图片人工审查', kind: 'flow', note: '每张图生成后要人看过确认才允许下一步', default: false },
          { id: 'videoReview', zh: '视频人工审查', kind: 'flow', note: '每段视频生成后：先 AI 抽帧自检，再要人确认', default: false },
        ],
      },
    })
    return
  }
  if (rel === 'api/canvas/state' && req.method === 'POST') {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      try { savedPatch = JSON.parse(raw) } catch { savedPatch = {} }
      const patch = savedPatch.patch || {}
      Object.assign(PROJECT.settings, patch, { rev: (PROJECT.settings.rev || 0) + 1 })
      PROJECT.nodes[0].content = '## 项目配置（STEP 0）\n\n| 项 | 值 |\n| --- | --- |\n| 画幅 | ' + PROJECT.settings.aspectRatio + ' |'
      PROJECT.nodes[0].params.configRev = PROJECT.settings.rev
      jsonRes(res, 200, { ok: true, rev: PROJECT.settings.rev, changed: Object.keys(patch) })
    })
    return
  }
  if (rel === 'media') { res.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.alloc(0)); return }
  const file = rel === '' ? 'index.html' : normalize(rel)
  const full = join(STUDIO, file)
  if (!full.startsWith(STUDIO) || !existsSync(full)) { res.writeHead(404).end('not found'); return }
  let body = readFileSync(full)
  if (file === 'index.html') body = Buffer.from(body.toString('utf8').replace('__DSH_SVS_TOKEN_VALUE__', 'preview-token'), 'utf8')
  const ext = file.slice(file.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' }).end(body)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const ORIGIN = `http://127.0.0.1:${server.address().port}`

let puppeteer = null
try { puppeteer = (await import('puppeteer-core')).default } catch { puppeteer = null }
const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
]
const exe = CHROME_CANDIDATES.find((p) => existsSync(p))
if (!puppeteer || !exe) {
  // 配置面板预览同样需要真实浏览器；缺工具时显式 SKIP，不静默当通过。
  // puppeteer-core 不是项目依赖（已随 PDF 导出一起移除），需要时本地自行安装。
  console.error(!puppeteer
    ? 'SKIP（未做任何断言）：未解析到 puppeteer-core（可选本地工具，不在项目依赖里）'
    : 'SKIP（未做任何断言）：未找到 Chrome / Chromium')
  server.close()
  process.exit(0)
}

mkdirSync(OUT, { recursive: true })
const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1100, height: 900 })
  await page.goto(`${ORIGIN}${ROUTE_ROOT}/?sessionId=s-preview&workspaceId=w-preview&theme=dark`, { waitUntil: 'networkidle0' })

  ok('顶栏有「⚙ 配置」按钮', await page.$('#config') !== null)
  // 画布改成卡片墙后，卡片上不带动作按钮；配置卡的「⚙ 编辑配置」在详情里。
  ok('配置卡在画布上以卡片形式出现', await page.evaluate(() => Boolean(document.querySelector('.node-thumb[data-node-id="cfg-s-preview"]'))))
  await page.evaluate(() => {
    const c = document.querySelector('.node-thumb[data-node-id="cfg-s-preview"]')
    if (c) c.click()
  })
  await page.waitForSelector('.detail-dialog .node', { timeout: 5000 })
  ok('配置卡详情里有「编辑配置」按钮', await page.evaluate(() => {
    const n = document.querySelector('.detail-dialog .node')
    return [...n.querySelectorAll('button')].some((b) => b.textContent.includes('编辑配置'))
  }))
  ok('配置卡没有裸文本「编辑」按钮', await page.evaluate(() => {
    const n = document.querySelector('.detail-dialog .node')
    return ![...n.querySelectorAll('button')].some((b) => b.textContent.trim() === '编辑')
  }))
  // 收起详情，后面的步骤要操作顶栏
  await page.evaluate(() => {
    const x = document.querySelector('.detail-dialog .dialog-x')
    if (x) x.click()
  })
  // v1.21：片型 flow 已删除，顶栏不再显示「片型」
  ok('顶栏摘要显示 rev（且不再有片型）', await page.evaluate(() => document.getElementById('meta').textContent.includes('rev 4') && !document.getElementById('meta').textContent.includes('片型')))

  await page.click('#config')
  await page.waitForSelector('.dialog')
  ok('面板标题正确', await page.evaluate(() => document.querySelector('.dialog-title').textContent.includes('项目配置')))
  const rows = await page.$$eval('.config-row', (els) => els.length)
  // v1.21：删掉「片型 flow」一行 → 17 → 16（另有一行是「BGM」等，按实现实数校）
  // v1.22：项目配置只剩「怎么交付」8 项；门开关移到独立区块（见下方 .config-gate-row 断言）
  ok('面板字段数 = 8（只管交付）', rows === 8, `实际 ${rows}`)
  ok('不再有「总时长」（信息在 skill JSON）', await page.evaluate(() => ![...document.querySelectorAll('.config-row')].some((r) => r.querySelector('.config-label')?.textContent === '总时长')))
  ok('不再有「视觉风格」（信息在 art/cast 的 image.tags）', await page.evaluate(() => ![...document.querySelectorAll('.config-row')].some((r) => r.querySelector('.config-label')?.textContent === '视觉风格')))
  ok('有「图片画布」（后端有效配置，之前 UI 缺失）', await page.evaluate(() => [...document.querySelectorAll('.config-row')].some((r) => r.querySelector('.config-label')?.textContent === '图片画布')))
  ok('门开关在独立区块里（不混进配置行）', await page.evaluate(() => {
    const gateRows = [...document.querySelectorAll('.config-gate-row')].map((r) => r.textContent).join('|')
    return gateRows.includes('空间对账') && gateRows.includes('空间地理')
  }))
  ok('面板有分镜模式', await page.evaluate(() => [...document.querySelectorAll('.config-row')].some((r) => r.querySelector('.config-label')?.textContent === '分镜模式')))
  // 门开关区块：服务端解析结果投影到面板上，每道门一行
  const gateRows = await page.$$eval('.config-gate-row', (els) => els.length)
  // v1.21：门清单从后端下发（10 道，含 capacity / shotTable），前端不再硬编码
  ok('面板门开关行数 = 后端下发的门数（12）', gateRows === 12, String(gateRows))
  ok('契约门与流程门分得开', await page.evaluate(() => {
    const txt = [...document.querySelectorAll('.config-gate-row')].map((r) => r.textContent).join('|')
    return txt.includes('[契约门]') && txt.includes('[流程门]')
  }))
  ok('缺省开的门被标出来', await page.evaluate(() => {
    const row = [...document.querySelectorAll('.config-gate-row')].find((r) => r.textContent.includes('容量'))
    return Boolean(row && row.textContent.includes('缺省开'))
  }))
  ok('门开关显示当前解析结果（shotTable 为开）', await page.evaluate(() => {
    const row = [...document.querySelectorAll('.config-gate-row')].find((r) => r.textContent.includes('镜头表一致性'))
    return Boolean(row && row.querySelector('input')?.checked)
  }))
  // 勾掉一道门 → 保存请求里应带 gateOverrides
  await page.evaluate(() => {
    // v1.21：正式名是 shotTable（plan 是别名）。这里勾掉 shotTable 这一行。
    const row = [...document.querySelectorAll('.config-gate-row')].find((r) => r.textContent.includes('镜头表一致性') && !r.textContent.includes('旧名'))
    const cb = row.querySelector('input')
    cb.checked = false
    cb.dispatchEvent(new Event('change', { bubbles: true }))
  })
  ok('画幅输入框初值 16:9', await page.evaluate(() => {
    const row = [...document.querySelectorAll('.config-row')].find((r) => r.querySelector('.config-label')?.textContent === '画幅')
    return row?.querySelector('input')?.value === '16:9'
  }))

  // 改画幅 → 保存
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('.config-row')].find((r) => r.querySelector('.config-label')?.textContent === '画幅')
    const input = row.querySelector('input')
    input.value = '9:16'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  // 门开关区块的可视确认（保存前抓一张，保存后面板会关掉）
  await page.evaluate(() => document.querySelector('.config-gates')?.scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: join(OUT, 'config-panel-gates.png'), fullPage: false })
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.dialog-actions button')].find((b) => b.textContent.includes('保存配置'))
    btn.click()
  })
  // 有产物时会先弹确认框
  await page.waitForSelector('.svs-modal', { timeout: 3000 }).catch(() => {})
  if (await page.$('.svs-modal')) {
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('.svs-modal button')].find((b) => b.textContent.includes('仍然保存'))
      btn.click()
    })
  }
  await page.waitForFunction(() => !document.querySelector('.dialog'), { timeout: 5000 })
  ok('保存后提交 patch', savedPatch && savedPatch.patch && savedPatch.patch.aspectRatio === '9:16')
  ok('保存时带上 gateOverrides（面板上的门开关真的写回服务端）',
    Boolean(savedPatch && savedPatch.patch && savedPatch.patch.gateOverrides
      && savedPatch.patch.gateOverrides.shotTable === false),
    JSON.stringify(savedPatch && savedPatch.patch && savedPatch.patch.gateOverrides))
  ok('保存带 expectedRev=4', savedPatch && savedPatch.expectedRev === 4)
  await page.waitForFunction(() => document.getElementById('meta').textContent.includes('9:16'), { timeout: 5000 })
  ok('刷新后顶栏画幅更新为 9:16', true)

  await page.screenshot({ path: join(OUT, 'config-panel.png'), fullPage: true })
  console.log(`\n通过 ${pass} 项，失败 ${fail} 项（截图 e2e-out/ui/config-panel.png）`)
} finally {
  await browser.close()
  server.close()
}
process.exit(fail ? 1 : 0)
