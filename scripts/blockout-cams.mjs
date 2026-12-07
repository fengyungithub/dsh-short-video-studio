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
 *   # CAM 行本身用 '·' 分隔，不参与 ':' 分段，所以 Static 机位可以只写 5 token：
 *   #   S05:cam-s05:WS·35mm·high·Static·hold:0,0,-3.9:180:5166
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
 * CAM 行按 token 数交给 parseCam——Static 的 5 token 形式在这里同样不需要凑满 7 段，
 * 本函数只按 ':' 数段（≥6），不额外要求 CAM 的段数。
 */
export function parseShotSpecs(spec) {
  const out = []
  for (const raw of String(spec || '').split(';').map((s) => s.trim()).filter(Boolean)) {
    const parts = raw.split(':')
    if (parts.length < 6) throw new Error(`--shots 段应为「镜头号:相机id:CAM行:x,y,z:yaw:时长ms」，实际 "${raw}"`)
    const [shotId, cameraId, camLine, subjectStr, yawStr, durStr, aimStr, azStr] = parts
    if (!/^S\d{2}[A-Za-z]?$/.test(shotId)) throw new Error(`镜头号非法 "${shotId}"`)
    if (!/^[A-Za-z0-9_-]+$/.test(cameraId)) throw new Error(`相机 id 非法 "${cameraId}"`)
    const subject = subjectStr.split(',').map(Number)
    if (subject.length !== 3 || subject.some((n) => !Number.isFinite(n))) throw new Error(`主体坐标应为 x,y,z，实际 "${subjectStr}"`)
    const yaw = Number(yawStr)
    if (!Number.isFinite(yaw)) throw new Error(`yaw 应为数字，实际 "${yawStr}"`)
    const duration = Number(durStr)
    if (!Number.isFinite(duration) || duration <= 0) throw new Error(`时长应为正毫秒数，实际 "${durStr}"`)
    const aimOffset = aimStr !== undefined && aimStr !== '' ? Number(aimStr) : undefined
    if (aimOffset !== undefined && (!Number.isFinite(aimOffset) || aimOffset <= 0)) throw new Error(`主体瞄点偏移应为正数（米），实际 "${aimStr}"`)
    const azimuth = azStr !== undefined && azStr !== '' ? Number(azStr) : undefined
    if (azimuth !== undefined && !Number.isFinite(azimuth)) throw new Error(`机位方位角应为数字（度），实际 "${azStr}"`)
    out.push({ shotId, cameraId, camLine, subject, yaw, duration, aimOffset, azimuth })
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

  console.log('# --shots 不额外要求 CAM 7 段')
  const sStatic = parseShotSpecs('S05:cam-s05:WS·35mm·high·Static·hold:0,0,-3.9:180:5166')
  ok(sStatic.length === 1 && sStatic[0].camLine === 'WS·35mm·high·Static·hold', 'Static 5 token 的 CAM 段能整体切出来', sStatic[0]?.camLine)
  const sStaticCam = parseCam(sStatic[0].camLine)
  ok(sStaticCam.motion === 'Static' && sStaticCam.ending === 'hold', '切出的 CAM 行能解析')
  ok(sStatic[0].subject[2] === -3.9 && sStatic[0].duration === 5166, 'Static 段的坐标/时长照常')

  console.log('# CAM token 容错：Static 5 token')
  const st5 = parseCam('WS·35mm·high·Static·hold')
  ok(st5.shotSize === 'WS' && st5.focal === 35 && st5.height === 'high' && st5.motion === 'Static', '5 token 主体字段')
  ok(st5.amplitude === 'small' && st5.speed === 'slow' && st5.ending === 'hold', '缺的幅度/速度补 small/slow')
  ok(Array.isArray(st5.implicit) && st5.implicit.join(',') === 'amplitude,speed', 'implicit 标出被补的档位', JSON.stringify(st5.implicit))
  const st5cont = parseCam('CAM: CU·85mm·eye·Static·settle | why: 停在脸上')
  ok(st5cont.ending === 'settle' && st5cont.why === '停在脸上', '容忍 CAM: 前缀与 why 尾巴')

  console.log('# CAM token 容错：Static 6 token（两种顺序）')
  const st6a = parseCam('MS·50mm·eye·Static·mid·hold')
  ok(st6a.amplitude === 'mid' && st6a.speed === 'slow' && st6a.ending === 'hold', '第 5 个是幅度 → 补 speed', `${st6a.amplitude}/${st6a.speed}`)
  ok(st6a.implicit.join(',') === 'speed', 'implicit=speed', JSON.stringify(st6a.implicit))
  // 注意：AMPLITUDES 与 SPEEDS 在 `mid` 上重叠（不是文档说的完全不相交）。
  // 解析顺序先幅度后速度，所以 `Static·mid·…` 一律按幅度理解——这条断言把该行为钉死。
  ok(st6a.amplitude === 'mid' && st6a.speed === 'slow', '两表重叠 token mid → 按幅度理解（speed 补 slow）', `${st6a.amplitude}/${st6a.speed}`)
  const st6b = parseCam('MS·50mm·eye·Static·fast·settle')
  ok(st6b.speed === 'fast' && st6b.amplitude === 'small' && st6b.ending === 'settle', '第 5 个是速度 → 补 amplitude', `${st6b.amplitude}/${st6b.speed}`)
  ok(st6b.implicit.join(',') === 'amplitude', 'implicit=amplitude', JSON.stringify(st6b.implicit))
  ok(st6b.dutch === null, '无 dutch 时为 null')

  console.log('# 非 Static 的 5/6 token → 抛错（带两条示例）')
  for (const bad of ['MCU·50mm·eye·PushIn·small', 'MCU·50mm·eye·PushIn·small·slow']) {
    let msg = ''
    try { parseCam(bad) } catch (e) { msg = e.message }
    ok(/7 个 token/.test(msg), `"${bad}" 报 7 token 提示`)
    ok(msg.includes('CAM: WS·35mm·eye·PushIn·mid·slow·settle') && msg.includes('CAM: WS·35mm·eye·Static·hold'), `"${bad}" 同时给出 7 token 与 Static 5 token 示例`)
  }

  console.log('# 容错不放松校验')
  let msgStatic = ''
  try { parseCam('WS·35mm·eye·Static·big·hold') } catch (e) { msgStatic = e.message }
  ok(/幅度/.test(msgStatic) && /速度/.test(msgStatic), 'Static 6 token 第 5 个两表都不在 → 抛错', msgStatic)
  let msgEnding = ''
  try { parseCam('WS·35mm·eye·Static·freeze') } catch (e) { msgEnding = e.message }
  ok(/未知收尾/.test(msgEnding), 'Static 5 token 收尾非法 → 抛错', msgEnding)
  let msgShot = ''
  try { parseCam('XXL·35mm·eye·Static·hold') } catch (e) { msgShot = e.message }
  ok(/未知景别/.test(msgShot), 'Static 5 token 景别非法 → 抛错', msgShot)
  const full = parseCam('MCU·50mm·eye·PushIn·small·slow·settle')
  ok(Array.isArray(full.implicit) && full.implicit.length === 0, '7 token 的 implicit 为空')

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
      aimOffset: spec.aimOffset, azimuth: spec.azimuth,
    })
    const meters = AMPLITUDES[cam.amplitude] || tw.motion.config.distance
    const row = { shotId: spec.shotId, cameraId: spec.cameraId, camera: tw.camera, warnings: [...tw.warnings], meters }

    if (args.apply) {
      let cli, nodeCli
      try { cli = requireTopviewCli().path; nodeCli = requireDirectorCli().path } catch (e) { console.error(e.message); process.exit(2) }
      // 1) add_camera
      const addFile = `/tmp/blockout-cam-${spec.shotId}-add.json`
      writeFileSync(addFile, JSON.stringify({ changes: [{ action: 'add_camera', ...tw.camera }] }))
      // add_camera 对已存在的节点会整批拒绝（NODE_ALREADY_EXISTS），所以重跑本脚本时
      // 改用官方 update 动作覆盖位姿/fov（node batch 的 update 不接受 presetId）。
      const doc0 = runCli(cli, ['document', 'get', args.project], `${spec.shotId} document get`)
      const exists = (doc0.document?.content?.nodes || []).some((n) => n.id === spec.cameraId)
      if (exists) {
        const updFile = `/tmp/blockout-cam-${spec.shotId}-upd.json`
        writeFileSync(updFile, JSON.stringify({
          expectedSceneSequence: doc0.sceneSequence,
          changes: [{ action: 'update', nodeId: spec.cameraId, name: tw.camera.name, view: tw.camera.view, fov: tw.camera.fov }],
        }))
        runCli(cli, ['node', 'batch', args.project, updFile], `${spec.shotId} update_camera`)
        console.log(`${spec.shotId} 相机已存在 → update 位姿`)
      } else {
        writeFileSync(addFile, JSON.stringify({ changes: [{ action: 'add_camera', ...tw.camera }] }))
        runCli(cli, ['node', 'batch', args.project, addFile], `${spec.shotId} add_camera`)
      }
      // 2) bake
      const doc = runCli(cli, ['document', 'get', args.project], `${spec.shotId} document get`)
      // 静态机位没有运镜可 bake：CAM 运动为 Static 时 config.durationMs=0，
      // director-cli 会以 invalid-config 拒绝。相机已 add 到位，直接跳过 bake/clip。
      if (tw.motion.presetId === 'static_shot' || !(tw.motion.config?.durationMs > 0)) {
        // 由「有运镜」改回「静态」时，旧 clip 还挂在同一相机上，渲染仍走那段曲线
        // （画面会冻结在旧关键帧）。必须显式清掉，才能让相机按基础位姿出图。
        const docS = runCli(cli, ['document', 'get', args.project], `${spec.shotId} document get(static)`)
        const staleS = (docS.document?.content?.timeline?.animation?.cameraMotionClips || [])
          .filter((c) => c.cameraNodeId === spec.cameraId)
        if (staleS.length) {
          const delS = `/tmp/blockout-cam-${spec.shotId}-delstatic.json`
          writeFileSync(delS, JSON.stringify({
            expectedSceneSequence: docS.sceneSequence,
            operations: staleS.map((c) => ({ kind: 'director.clip.delete', entityId: c.id, payload: {} })),
          }))
          runCli(cli, ['document', 'apply', args.project, delS], `${spec.shotId} clip.delete(static)`)
          console.log(`${spec.shotId} 改为静态：删除旧 clip ${staleS.length} 段`)
        }
        console.log(`${spec.shotId} 相机就位：静态机位 pos ${JSON.stringify(tw.camera.view?.position)} fov ${tw.camera.fov}（无运镜 clip）`)
        results.push(row)
        continue
      }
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
      // 关键：相机可能已被 update 到新位姿（azimuth/aim 变了），而 bake 出来的曲线起点
      // 仍是**上一次**的机位。不校正就会「相机在 A、参考曲线在 B」，渲染出来的画面直接偏离主体。
      // 校正方式：把曲线起点钉到当前相机位姿，并按「起点 → 主体」重新推终点（保持长度与高度）。
      {
        const docNow = runCli(cli, ['document', 'get', args.project], `${spec.shotId} document get(pose)`)
        const camNode = (docNow.document?.content?.nodes || []).find((n) => n.id === spec.cameraId)
        const want = tw.camera.view.position
        if (camNode && want) {
          const have = camNode.transform?.position
          const offset = { x: want.x - have.x, y: want.y - have.y, z: want.z - have.z }
          const d0 = { x: want.x - spec.subject[0], z: want.z - spec.subject[2] }
          const len0 = Math.hypot(d0.x, d0.z) || 1
          for (const cv of baked.clip.motion.curves) {
            const ks = cv.keyframes || []
            if (!ks.length) continue
            if (cv.dataPath === 'camera.position') {
              const shift = [offset.x, offset.y, offset.z][cv.arrayIndex]
              // 起点平移到当前机位；终点沿「相机→主体」方向按原位移比例重新取点
              const base = ks[0].value + shift
              const dxz = cv.arrayIndex === 0 ? d0.x / len0 : cv.arrayIndex === 2 ? d0.z / len0 : 0
              for (let i = 1; i < ks.length; i++) {
                const prev = ks[0].value
                const delta = (ks[i].value - prev)
                const carried = cv.arrayIndex === 1 ? delta : delta * 0 // 水平位移按方向重投，垂直保持
                ks[i].value = Number((base + (cv.arrayIndex === 1 ? delta : carried * (cv.arrayIndex === 0 ? -dxz : -dxz))).toFixed(4))
              }
              ks[0].value = Number(base.toFixed(4))
            }
            if (cv.dataPath === 'camera.lookAt') {
              const v = [tw.camera.view.target.x, tw.camera.view.target.y, tw.camera.view.target.z][cv.arrayIndex]
              for (const k of ks) k.value = Number(v.toFixed(4))
            }
          }
        }
      }
      const rt = retargetCameraMotion(baked.clip, {
        subject: spec.subject, meters, settleRatio, totalMs: spec.duration, cameraNodeId: spec.cameraId,
      })
      if (!rt.clip.cameraNodeId) rt.clip.cameraNodeId = spec.cameraId
      row.warnings.push(...rt.warnings)
      row.moved = rt.moved
      // 3.5) 该相机若已有旧 clip，先删掉——同一相机挂两段 clip 时渲染只认第一段（
      // 旧位姿的那段），改机位后画面会一直停在旧构图。官方纪律：一相机一 clip。
      {
        const docClip = runCli(cli, ['document', 'get', args.project], `${spec.shotId} document get(clips)`)
        const all = docClip.document?.content?.timeline?.animation?.cameraMotionClips || []
        const stale = all.filter((c) => c.cameraNodeId === spec.cameraId || c.id === rt.clip.id)
        if (stale.length) {
          const delFile = `/tmp/blockout-cam-${spec.shotId}-del.json`
          writeFileSync(delFile, JSON.stringify({
            expectedSceneSequence: docClip.sceneSequence,
            operations: stale.map((c) => ({ kind: 'director.clip.delete', entityId: c.id, payload: {} })),
          }))
          runCli(cli, ['document', 'apply', args.project, delFile], `${spec.shotId} clip.delete`)
          console.log(`${spec.shotId} 删除旧 clip ${stale.length} 段`)
        }
      }
      // 4) apply clip
      const opsFile = `/tmp/blockout-cam-${spec.shotId}-ops.json`
      // 删旧 clip 会让 sceneSequence 前移；这里必须在写 upsert 前重新读一次，
      // 否则会稳定撞 SCENE_SEQUENCE_CONFLICT。
      const docPre = runCli(cli, ['document', 'get', args.project], `${spec.shotId} document get(pre-upsert)`)
      writeFileSync(opsFile, JSON.stringify({
        expectedSceneSequence: docPre.sceneSequence,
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
