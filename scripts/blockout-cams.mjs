/**
 * scripts/blockout-cams.mjs — 每镜 CAM 行 → Topview 相机 + 运镜（一键）
 *
 * 把「加相机 → bake 运镜 → 重定向成精确米数 → 写进工程」四步合成一条命令。
 *
 * 为什么需要「重定向」：Topview `bake` 的 `config.distance` 是**相对倍率不是米**
 * （实测约 ×3.9，且相机沿视线移动会把高度一起带走），直接用会把相机推进主体里。
 * 这里保留烘焙出的时间轴与缓动，只把 position 端点改成「水平 push N 米、高度不变」。
 *
 * 用法：
 *   node scripts/blockout-cams.mjs --project .tmp-topview/lr \
 *     --shots "S01:cam-s01:WS·35mm·high·PushIn·mid·slow·settle:0,0,-3.9:180:5166" \
 *     --apply
 *   # 每段：镜头号:相机id:CAM行:主体x,y,z:朝向yaw:时长ms
 *
 *   node scripts/blockout-cams.mjs --selftest
 */

import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { parseCam, toTopview, retargetCameraMotion, AMPLITUDES } from '../lib/cam.js'
import { requireTopviewCli, requireDirectorCli } from '../lib/topview.js'

function parseArgv(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) out[key] = true
    else { out[key] = next; i++ }
  }
  return out
}

/**
 * 解析 --shots。每段用 ':' 分段，但 CAM 行内部也有 '·'（不是 ':'），主体坐标用 ','。
 * 格式：镜头号:相机id:CAM行:主体x,y,z:yaw:时长ms
 */
export function parseShotSpecs(spec) {
  const out = []
  for (const raw of String(spec || '').split(';').map((s) => s.trim()).filter(Boolean)) {
    const parts = raw.split(':')
    if (parts.length < 6) throw new Error(`--shots 段应为「镜头号:相机id:CAM行:x,y,z:yaw:时长ms」，实际 "${raw}"`)
    const [shotId, cameraId, camLine, subjectStr, yawStr, durStr] = parts
    if (!/^S\d{2}[A-Za-z]?$/.test(shotId)) throw new Error(`镜头号非法 "${shotId}"`)
    if (!/^[A-Za-z0-9_-]+$/.test(cameraId)) throw new Error(`相机 id 非法 "${cameraId}"`)
    const subject = subjectStr.split(',').map(Number)
    if (subject.length !== 3 || subject.some((n) => !Number.isFinite(n))) throw new Error(`主体坐标应为 x,y,z，实际 "${subjectStr}"`)
    const yaw = Number(yawStr)
    if (!Number.isFinite(yaw)) throw new Error(`yaw 应为数字，实际 "${yawStr}"`)
    const duration = Number(durStr)
    if (!Number.isFinite(duration) || duration <= 0) throw new Error(`时长应为正毫秒数，实际 "${durStr}"`)
    out.push({ shotId, cameraId, camLine, subject, yaw, duration })
  }
  if (!out.length) throw new Error('--shots 为空')
  return out
}

function runCli(cli, args, label) {
  const r = spawnSync(cli, args, { encoding: 'utf8' })
  if (r.error) throw new Error(`${label}: ${r.error.message}（topview-3d-cli 是否已安装？）`)
  const out = (r.stdout || '').trim()
  let j
  try { j = JSON.parse(out) } catch {
    throw new Error(`${label} 输出不是 JSON：${out.slice(0, 200)}${(r.stderr || '').slice(0, 200)}`)
  }
  if (!j.ok) throw new Error(`${label} 失败：${j.code} ${j.error || ''}`)
  return j
}

// ---------------------------------------------------------------------------
function runSelftest() {
  let passed = 0, failed = 0
  const ok = (c, n, d = '') => { if (c) { passed++; console.log('  ok - ' + n) } else { failed++; console.error(`  ✗ ${n}${d ? ': ' + d : ''}`) } }

  console.log('# 解析 --shots')
  const s1 = parseShotSpecs('S01:cam-s01:WS·35mm·high·PushIn·mid·slow·settle:0,0,-3.9:180:5166')
  ok(s1.length === 1, '单段')
  ok(s1[0].shotId === 'S01' && s1[0].cameraId === 'cam-s01', '镜头号与相机 id')
  ok(s1[0].camLine.startsWith('WS·35mm'), 'CAM 行完整', s1[0].camLine)
  ok(s1[0].subject[2] === -3.9 && s1[0].yaw === 180 && s1[0].duration === 5166, '主体/朝向/时长')
  const s2 = parseShotSpecs('S01:a:WS·35mm·high·PushIn·mid·slow·settle:0,0,0:0:100;S02:b:MCU·50mm·eye·PushIn·small·slow·settle:0,0,-1:180:200')
  ok(s2.length === 2, '多段用 ; 分隔', String(s2.length))
  let threw = false
  try { parseShotSpecs('S01:onlythree:1,2') } catch { threw = true }
  ok(threw, '段数不足 → 抛错')

  console.log('# 重定向')
  const clip = {
    motion: {
      curves: [
        { group: 'position', arrayIndex: 0, keyframes: [{ time: 0, value: 0 }, { time: 3600, value: 0 }] },
        { group: 'position', arrayIndex: 1, keyframes: [{ time: 0, value: 1.6 }, { time: 3600, value: 0.4 }] },
        { group: 'position', arrayIndex: 2, keyframes: [{ time: 0, value: -1.8 }, { time: 3600, value: -4.2 }] },
        { group: 'lookAt', arrayIndex: 2, keyframes: [{ time: 0, value: -3.9 }, { time: 3600, value: -3.9 }] },
      ],
    },
  }
  const r1 = retargetCameraMotion(clip, { subject: [0, 0, -3.9], meters: 0.6 })
  const cz = r1.clip.motion.curves.find((c) => c.group === 'position' && c.arrayIndex === 2)
  const cy = r1.clip.motion.curves.find((c) => c.group === 'position' && c.arrayIndex === 1)
  ok(Math.abs(cz.keyframes[1].value - (-2.4)) < 1e-6, '起点 z=-1.8 推 0.6m → z=-2.4', String(cz.keyframes[1].value))
  ok(cy.keyframes[1].value === 1.6, '高度保持不变（原来会掉到 0.4）', String(cy.keyframes[1].value))
  ok(cz.keyframes[0].value === -1.8, '起点不动')
  ok(cz.keyframes[0].time === 0 && cz.keyframes[1].time === 3600, '时间轴不变')

  // 主体距离 2.1m，要求推 5m → 夹到 1.75m
  const r2 = retargetCameraMotion(JSON.parse(JSON.stringify(clip)), { subject: [0, 0, -3.9], meters: 5 })
  const cz2 = r2.clip.motion.curves.find((c) => c.group === 'position' && c.arrayIndex === 2)
  ok(Math.abs(cz2.keyframes[1].value - (-3.55)) < 0.01, '超幅被夹到「距离−0.35」', String(cz2.keyframes[1].value))
  ok(r2.warnings.some((w) => /夹到/.test(w)), '夹取有 warning')

  // 相机与主体重合
  const r3 = retargetCameraMotion(JSON.parse(JSON.stringify(clip)), { subject: [0, 0, -1.8], meters: 0.5 })
  ok(r3.warnings.some((w) => /重合/.test(w)), '重合时给出 warning 且不改曲线')

  console.log('# CAM 幅度与米数的一致性')
  ok(AMPLITUDES.small === 0.6 && AMPLITUDES.mid === 1.4 && AMPLITUDES.large === 2.8, '幅度表')
  const tw = toTopview(parseCam('MCU·50mm·eye·PushIn·small·slow·settle'), { subject: [0, 0, -3.9], side: 'back', yaw: 180, duration: 5166 })
  ok(Math.abs(tw.derived.distanceToSubject - 2.08) < 0.02, '机位距离 2.08m', String(tw.derived.distanceToSubject))
  ok(AMPLITUDES.small < tw.derived.distanceToSubject - 0.35, 'small 幅度不会撞主体')

  console.log(`\n${passed} checks passed, ${failed} failed`)
  if (failed) process.exit(1)
}

// ---------------------------------------------------------------------------
function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--selftest')) return runSelftest()
  const args = parseArgv(argv)
  if (!args.project || !args.shots) {
    console.error('用法：node scripts/blockout-cams.mjs --project <topview 工程> --shots "S01:cam-s01:<CAM行>:x,y,z:yaw:duration[;…]" [--apply]')
    process.exit(2)
  }
  if (!existsSync(args.project)) { console.error(`找不到工程：${args.project}`); process.exit(2) }
  let specs
  try { specs = parseShotSpecs(args.shots) } catch (e) { console.error(e.message); process.exit(2) }

  const results = []
  for (const spec of specs) {
    let cam
    try { cam = parseCam(spec.camLine) } catch (e) { console.error(`${spec.shotId} CAM 解析失败：${e.message}`); process.exit(2) }
    const tw = toTopview(cam, {
      subject: spec.subject, side: 'back', yaw: spec.yaw, duration: spec.duration, cameraId: spec.cameraId,
    })
    const meters = AMPLITUDES[cam.amplitude] || tw.motion.config.distance
    const row = { shotId: spec.shotId, cameraId: spec.cameraId, camera: tw.camera, warnings: [...tw.warnings], meters }

    if (args.apply) {
      let cli, nodeCli
      try { cli = requireTopviewCli().path; nodeCli = requireDirectorCli().path } catch (e) { console.error(e.message); process.exit(2) }
      // 1) add_camera
      const addFile = `/tmp/blockout-cam-${spec.shotId}-add.json`
      writeFileSync(addFile, JSON.stringify({ changes: [{ action: 'add_camera', ...tw.camera }] }))
      runCli(cli, ['node', 'batch', args.project, addFile], `${spec.shotId} add_camera`)
      // 2) bake
      const doc = runCli(cli, ['document', 'get', args.project], `${spec.shotId} document get`)
      const bakeFile = `/tmp/blockout-cam-${spec.shotId}-bake.json`
      writeFileSync(bakeFile, JSON.stringify({
        document: doc.document, cameraNodeId: spec.cameraId, presetId: tw.motion.presetId,
        frameStart: tw.motion.frameStart, config: tw.motion.config,
      }))
      const br = spawnSync(process.execPath, [nodeCli, 'bake', bakeFile], { encoding: 'utf8' })
      if (br.status !== 0) throw new Error(`${spec.shotId} bake 失败：${(br.stderr || '').slice(0, 300)}`)
      const baked = JSON.parse((br.stdout || '').trim())
      if (!baked.ok) throw new Error(`${spec.shotId} bake 失败：${baked.error || baked.code}`)
      // 3) 重定向成精确米数
      // 收尾映射：settle 在 70% 处收住（不提前结束 clip，否则相机会弹回）；hold 靠 static，不在这里处理
      const settleRatio = cam.ending === 'settle' ? 0.7 : 1
      const rt = retargetCameraMotion(baked.clip, {
        subject: spec.subject, meters, settleRatio, totalMs: spec.duration,
      })
      row.warnings.push(...rt.warnings)
      row.moved = rt.moved
      // 4) apply clip
      const opsFile = `/tmp/blockout-cam-${spec.shotId}-ops.json`
      writeFileSync(opsFile, JSON.stringify({
        expectedSceneSequence: doc.sceneSequence,
        operations: [{ kind: 'director.clip.upsert', entityId: rt.clip.id, payload: { clipKind: 'cameraMotion', clip: rt.clip } }],
      }))
      runCli(cli, ['document', 'apply', args.project, opsFile], `${spec.shotId} document apply`)
      console.log(`${spec.shotId} 相机就位：end ${JSON.stringify(rt.moved?.endPosition)} push ${rt.moved?.meters}m（bake 原位移 ${rt.moved?.originalHorizontalMeters}m）· settle ${rt.moved?.settleRatio} · clip ${rt.moved?.clipFrames?.join('-')}f`)
    } else {
      console.log(`${spec.shotId} 预览：${JSON.stringify(tw.camera.view)} fov ${tw.camera.fov} / ${tw.motion.presetId} push ${meters}m`)
    }
    for (const w of row.warnings) console.log(`  warning: ${w}`)
    results.push(row)
  }
  if (!args.apply) console.log('\n（加 --apply 真建相机与运镜）')
  else console.log(JSON.stringify({ ok: true, shots: results.map((r) => ({ shotId: r.shotId, cameraId: r.cameraId, moved: r.moved })) }, null, 1))
}

if (import.meta.url === `file://${process.argv[1]}`) main()
