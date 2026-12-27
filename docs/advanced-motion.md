# 重定向实战：跨骨架步行和多段手臂扭转

在仓库目录运行 `npm.cmd run test:advanced`，从命令输出找到本次生成的目录。打开 `Compare.html`，切到「防滑诊断」，选择左足第 18 至 38 帧，点「定位峰值」。第 22 帧的校正前偏移约为 0.245，校正后整段的最大水平偏移应小于 0.001。

这一步里，Pilot 的左脚一直踩在同一点上。Pilot 的大腿和小腿等长，Atlas 的大腿和小腿分别长 3.45 和 5.55。即使按总腿长放大步幅，直接沿用屈膝角度也会滑步。

用 `Pilot.pmx` 播放源动作 `Step.vmd`。用 `Atlas.pmx` 分别播放 `Uncorrected.vmd` 和 `Atlas.vmd`，对比校正前后的脚步。`results.json` 保存了样例运行结果。

在浏览器地址末尾加 `#contact=3` 可直达上述接触段。选择「脚部特写」后，点偏移曲线或在曲线上按左右方向键逐帧看脚踝。按 Esc 退出特写。也可以用 `#frame=22` 定位绝对帧。报告和原始动作都在本地。第二组[袖筒样例](#5-检查跨过-180-的扭转和截取片段)可单独使用。

下面用新文件名重做一遍。将 `C:/Models/` 换成本次目录的绝对路径。换用自己的模型时，先按[基础教程](retarget.md)核对骨骼配对。

## 1. 查清目标骨骼索引

调用 `pmx_inspect_rig`。骨骼索引从 0 开始，换模型后需要重新查询。

```json
{
  "path": "C:/Models/Atlas.pmx",
  "section": "ik",
  "limit": 50,
  "offset": 0
}
```

更换 `section` 查看各分区。明细在 `items` 中，把 `nextOffset` 交给下一次的 `offset` 可翻页，值为 `null` 时已到末页。

| 分区 | Atlas 的核对结果 |
|---|---|
| `summary` | 33 根骨骼、4 条扭转链、2 个 IK 控制器、2 个有限位的链节、2 条腿 |
| `ik` | 左足控制骨 `controller` 为 31，目标脚踝 `target` 为 13。左膝的 `link` 为 12，`linkIndex` 为 0，仅表示它排在链内第一位 |
| `twist` | 左上臂的父子顺序是 8「左腕」→ 23「左腕捩」→ 9「左ひじ」。27「左腕捩1」通过追加旋转跟随 23，比例为 0.5 |
| `legs` | 左腿从大腿到脚趾依次为 11、12、13、14，右腿依次为 19、20、21、22 |

## 2. 自动预演，定位滑步

调用 `pmx_retarget_motion`。`twistMode`、`ikLimits` 和 `footLock` 默认均为 `auto`。

```json
{
  "sourcePath": "C:/Models/Pilot.pmx",
  "path": "C:/Models/Atlas.pmx",
  "motionPath": "C:/Models/Step.vmd",
  "start": 0,
  "end": 120,
  "rotationMode": "pose",
  "ikMode": "bake",
  "twistMode": "auto",
  "ikLimits": "auto",
  "footLock": "auto",
  "reportPath": "C:/Models/Atlas-review-01.html"
}
```

确认 `applied` 为 `false`，记录 `planId`。样例共 121 帧，配对 23 根骨骼，位移比例 `scale` 约为 1.5。先看 `warnings` 和 `droppedBones`，再检查 `feet`。

样例的 `feet.contactCount` 为 9。在 `feet.contacts` 中找到左脚那一步（`side` 为 `left`，`ankle` 为 13，起止帧为 18 和 38）。工具在锁脚前测量目标动作，记为 `before`，再回放生成的 VMD，记为 `after`。距离均使用目标模型单位。

| 指标 | 怎么读 |
|---|---|
| `peakDrift`、`peakFrame` | 脚踝相对接触首帧的最大水平偏移及所在帧。报告中的「定位峰值」按校正前的峰值帧跳转 |
| `travel`、`peakStep` | 脚踝水平移动的累计距离和相邻两帧之间的最大距离。累计距离大而偏移小时，留意脚踝来回抖动 |
| `heightRange` | 脚踝最高点与最低点的高度差。水平位置稳定时也要检查上下起伏 |
| `toeDrift` | 脚趾相对接触首帧的最大水平偏移。值为 `null` 表示缺少可用的脚趾数据 |

对照整段动作时，看 `feet.peakBefore` 和 `feet.peakAfter`，两者取各着地区间中最大的脚踝水平偏移。`feet.maxError` 则是回放时脚踝与预期位置之间的最大三维距离，包含过渡帧。若偏移很小而误差很大，脚可能停稳了却没踩到预期位置。

## 3. 按症状调整

下面是可合并到预演请求中的参数片段。每次只改一组，替换同名字段，给 `reportPath` 换个新文件名，或省略它。

### 脚在摆动时被拉住

自动锁脚需要 `rotationMode` 为 `pose`，且两套模型同侧的髋、膝、踝都已配对。工具以源模型静止时的脚踝高度为参考，结合脚踝和脚趾的移动速度判断接触。脚趾数据缺失时只看脚踝。若用 `local` 迁移局部旋转，或动作中有楼梯、踮脚和刻意滑步，可手工指定区间。

自动选点时，工具把接触首帧的源脚踝相对静止位置的位移乘以 `scale`，加到目标脚踝的静止位置上。若算出的点距目标动作该帧的脚踝超过目标腿长的 8%，就沿用目标动作自己的落脚点。

把 `footLock` 改为 `manual`，只列出应锁定的区间。下例只锁左脚这一步，以 Atlas 在第 18 帧校正前的脚踝位置为落脚点。区间须在预演范围内，沿用源 VMD 的绝对帧号，包含首尾。同侧区间不能重叠，左右脚可以同时着地。

```json
{
  "footLock": "manual",
  "footContacts": [{"side": "left", "start": 18, "end": 38}],
  "footBlend": 3,
  "footStrength": 1
}
```

整段步行有 9 个着地区间。左脚为 0–6、18–38、50–70、82–102、114–120，右脚为 0–22、34–54、66–86、98–120。切回 `auto` 或用 `off` 关闭锁脚时，删去 `footContacts`。

| 参数 | 调整方法 |
|---|---|
| `footHeight`、`footSpeed` | 自动检测时，脚踝高度容差默认为 0.04（源腿长的 4%），每帧移动阈值默认为 0.015（源腿长的 1.5%）。慢抬脚被误判时可调低 |
| `footMinFrames` | 自动检测默认要求连续接触至少 3 帧，可设 2 至 1800 的整数。短暂停顿被误判时可调高 |
| `footBlend` | 接触前后默认各过渡 3 帧，可设 0 至 30 的整数。设为 0 可检查切换边界 |
| `footStrength` | 校正强度为 0 至 1，默认 1。需要保留部分滑动时可调低 |
| `maxRootShift` | 每帧允许的重心位移补偿上限，使用目标模型单位。默认取锁定侧目标腿长的 5%，双脚都参与时按较短的腿算。设为 0 可禁止补偿 |

### 脚够不到落脚点

腿够不到落脚点，或膝盖弯不到所需角度时，工具会尝试移动重心，再调整膝盖和大腿，尽量保留脚踝朝向。单轴膝盖的屈伸上下限会同时影响腿能伸到的最远距离与能收回的最近距离。若膝盖固定在一个弯曲角，重心补偿也会考虑该角度。双脚同时着地时，两条腿共用一次补偿。

补偿用的骨骼须已配对、可移动，且为参与锁脚的腿共同的上级骨骼。选择顺序为中心、Groove、骨盆、根骨。没有合适的骨骼时，`feet.rootBone` 为 `null`，无法补偿。若仍有偏差，查看 `feet.maxError` 和警告。放宽 `maxRootShift` 可能改善脚部位置，也会改变上半身运动。

本例选中 1 号「センター」，`feet.shiftLimit` 约为 0.45。`feet.maxRootShift` 是实际最大的单帧补偿量，`feet.shiftedFrames` 是发生补偿的帧数。只锁左脚的手工示例中，最大补偿约为 0.105。把 `maxRootShift` 改为 0 重新预演，`feet.maxError` 会升到约 0.105。

### 袖口扭转集中在一个关节

查看 `twists.chains` 中的目标扭转链和 `twists.folded` 中已合并的源扭转链。默认的 `pose` 和 `auto` 组合让主骨与串联辅助骨平分轴向扭转。下例将 23 号骨的份额从 50% 调到 65%，其余留在 8 号骨。

```json
{
  "twistMode": "auto",
  "twistStrength": 1,
  "twistChains": [
    {"start": 8, "end": 9, "helpers": [{"bone": 23, "weight": 0.65}]}
  ]
}
```

`helpers` 按直系父子顺序列出起点与终点之间的全部辅助骨。辅助骨应位于骨段上，固定轴须与骨段平行。每个权重大于 0，同一条链合计不超过 1，辅助骨不能重复使用。27 号骨已从 23 号骨继承旋转，无需填进 `helpers`。

`twistStrength` 为 0 至 1，默认 1。要比较关闭分配的效果，删去 `twistChains`，将 `twistMode` 设为 `off`。

### 膝盖弯曲方向异常

先在 `ik` 分区查 `minDegrees`、`maxDegrees` 和 `hingeAxis`。若只有一条轴可动，另外两轴都锁在 0°，`hingeAxis` 标出可动轴。若锁定角中有非零值，改看 `variableAxis`。下例把 Atlas 左膝限制在绕模型 X 轴旋转 −45° 至 0° 的范围内，锁定 Y、Z 轴。填写 `controller` 和 `link` 两个 PMX 骨骼索引，勿用链内序号 `linkIndex`。

```json
{
  "ikLimits": "auto",
  "ikOverrides": [
    {
      "model": "target",
      "controller": 31,
      "link": 12,
      "min": [-45, 0, 0],
      "max": [0, 0, 0],
      "space": "model"
    }
  ]
}
```

`model` 可选 `source` 或 `target`，请查询对应模型。上下限按 X、Y、Z 顺序填写度数，每项在 −360 至 360 之间。相同的上下限会锁定该轴。下限大于上限时沿跨过 ±180° 的方向取区间，例如 170° 至 −170° 覆盖 20°。默认 `space` 为 `model`，仅当该关节的 `localAxesValid` 为 `true` 时才用 `local`。

`ikOverrides` 只适用于 `ikMode` 为 `bake` 且 `ikLimits` 为 `auto` 的组合。源模型的覆盖项用于解算已开启的源 IK，目标模型的覆盖项约束写入的关节姿势。覆盖项只影响本次计算，VMD 无法改写 PMX 限位。改用 `legacy` 对照旧算法或 `off` 关闭限位时，请删去 `ikOverrides`。

默认的 `bake` 将姿势写入骨骼关键帧，在输出区间内关闭目标 IK。样例的 `ik.limitedLinks` 为 2。若左膝原本就在允许范围内，`ik.projectedKeys` 可以为 0，表示烘焙时无需额外调整关节角度。

`Limited.vmd` 同时使用上面的 65% 扭转分配和 45° 左膝限制。它有 20 个键受限位校正。打开 `Limited.html`，在「扭转与 IK」中点击左膝限位记录，或用 `#limit=1` 查看变化最大的一帧。第 44 帧左膝从约 56.84° 收到 45°，右膝仍按模型原限位运动。`ik.projected` 中的 `peakDegrees` 表示校正前后的角度差，约为 11.84°。

若两套模型都有对应的 IK 控制骨，可用 `transfer` 迁移控制骨和开关。锁脚时，工具移动已识别且开启的足部 IK 控制骨，控制器关闭时改调腿部骨骼。未配对的目标 IK 在区间内关闭。Pilot 没有足部 IK，所以改用 `transfer` 后，Atlas 的两条足部 IK 仍会关闭。

`feet.correctedFrames` 统计执行锁脚校正的帧数，其中通过移动 IK 控制骨校正的帧数记在 `feet.controllerFrames`。用 `transfer` 时，实际播放仍由目标 PMX 的 IK 限位约束，建议在 MMD 复查。

## 4. 导出并回放

1. 选定预演结果后，再次调用 `pmx_retarget_motion`。保留相同的输入、计算参数、手工规则及数组顺序，去掉已生成的 `reportPath`，加上 `"apply": true`、该次预演的 `planId` 和 `"outputPath": "C:/Models/Atlas-take-01.vmd"`。改动模型、动作或规则后重新预演。
2. 确认 `applied` 为 `true`。用 `pmx_inspect_motion` 读取 `Atlas.pmx` 和新 VMD，传入 `"section": "bones"` 和 `"unmatchedOnly": true`。样例的 `total` 应为 0。
3. 在 MMD 空场景中载入 `Atlas.pmx`，选中模型，在第 0 帧载入新 VMD。第 60 和 120 帧的「全ての親」Z 位移应分别约为 −13.5 和 −27。第 121 帧用于恢复 IK 开关，回放步行时停在第 120 帧。
4. 用固定侧视镜头慢放第 15 至 41 帧，检查落脚、膝盖方向和离地过渡。再看第 20 和 36 帧的左右袖口。骨架报告无法显示蒙皮和物理效果，脚踝的水平偏移很小也不能保证鞋底贴地。

## 5. 检查跨过 180° 的扭转和截取片段

用 `Pilot.pmx` 播放 `Roll.vmd`。目标 `Relay.pmx` 有 41 根骨骼，左右上臂与前臂共 4 条扭转链，每条链有 2 根串联辅助骨和 2 根追加旋转跟随骨。对照以下 3 个输出时，从空时间线的第 0 帧加载，每次只载入一份动作，避免旧键残留。

| 动作 | 核对方法 |
|---|---|
| `Rigid.vmd` | 关闭分配。看每节袖筒上的金色标记，观察扭转集中在主骨时的效果 |
| `Relay.vmd` | 自动分配。在 `Roll.html#twist=1&frame=54` 查看左上臂。此时左上臂转过 240°，前臂反向转过 210°。上臂的主骨和两根辅助骨各承担 80°，前臂每根承担 −70°。8 根追加旋转跟随骨继续由 PMX 驱动 |
| `Excerpt.vmd` | 只输出第 48 至 68 帧，保留原帧号。在第 54 帧与完整动作对照，袖筒的方向应一致 |

切到「扭转与 IK」，展开「扭转链」，下拉选择第一组和第二组。曲线显示求解时沿骨段分配的连续转角，轴从起点指向终点。点击曲线可逐帧核对主骨和每根辅助骨的分配角，勾选高亮可在两侧骨架定位当前骨段。`twists.chains` 中的 `peakDegrees` 是绝对值最大时的有符号转角，`peakFrame` 为首次到达该角度的绝对帧号。`#twist=2` 和 `#limit=1` 使用报告中从 1 起算的列表序号，与 PMX 骨骼索引分开。

同一个手腕朝向可能来自正转 240° 或反转 120°。分段分配时两者会得到不同的袖筒姿势。工具在截取前先读取已有的转动历史，`twists.warmupFrames` 记录实际参考的帧数。本例为 48，先前的动作不会写进输出骨骼轨道。

历史采样最多再读 1800 帧，与导出区间共用 1200 万次骨骼采样预算。历史跨度很大时会优先取已有的骨骼与 IK 开关键帧，若仍超出预算则只参考最近的一段并给出警告。若相邻采样之间已转过半圈以上，仅靠两个姿势无法确定圈数与方向。制作源动作时请保留中间关键帧。

## 6. 检查脚踩地期间的 IK 开关

源模型改为 `Relay.pmx`，源动作换成 `Switch.vmd`，目标仍用 `Atlas.pmx`。在这段测试动作中，左脚从第 18 帧踩到第 38 帧。程序故意给根骨添加 0.27 个模型单位的滑移，以便比较锁脚前后。预演请求如下。

```json
{
  "sourcePath": "C:/Models/Relay.pmx",
  "path": "C:/Models/Atlas.pmx",
  "motionPath": "C:/Models/Switch.vmd",
  "ikMode": "transfer",
  "footLock": "manual",
  "footContacts": [{"side": "left", "start": 18, "end": 38}],
  "footBlend": 0,
  "reportPath": "C:/Models/Handoff-review-01.html"
}
```

打开 `Handoff.html#contact=1`。在「防滑诊断」中找到「目标足部控制」，依次选择 IK 第 18–24 帧、FK 第 25–31 帧、IK 第 32–38 帧。开关状态取自写出再读回的 VMD。重点看第 24 到 25 帧和第 31 到 32 帧的交接。

- `Slide.vmd` 保留开关，关闭锁脚。第 28 帧的滑移最明显。
- `Handoff.vmd` 保留开关，手工锁定这一段。IK 开启时同步移动足部目标，并把目标大腿和膝盖的起始姿势对齐到解算结果，减少播放器重新求解时的偏差。IK 关闭时直接调整腿部关键帧。
- `Baked.vmd` 使用相同落脚点，将 `ikMode` 改为 `bake`。整个输出区间内双腿 IK 都关闭，动作写入骨骼。
- `Return.vmd` 把 `Switch.vmd` 烘焙回 23 根骨骼的 `Pilot.pmx`，位移倍率约为 2/3。请切换模型后再载入。Pilot 没有 IK 控制器，模型帧总数为零。左脚在第 18 至 38 帧仍保持落地。

`feet.controllerFrames` 表示通过已开启的足部控制器校正的帧数，`feet.alignedFrames` 表示调整了髋或膝初始姿势的帧数。即使控制器本来就在落脚点，腿部姿势也可能需要对齐。`footStrength` 为 0 或关闭锁脚时，两项都不会执行。
