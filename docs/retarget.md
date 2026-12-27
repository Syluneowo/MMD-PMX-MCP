# 把 Pilot 的动作转给 Scout

重定向需要三份文件。源模型 `Pilot.pmx` 提供原动作的骨架和静止姿态，`Pilot.vmd` 提供动作，目标模型 `Scout.pmx` 决定输出轨道的名称和骨架比例。只有 VMD 时无法还原源骨架。若已确认两套骨架只差轨道名，可用 [`pmx_remap_motion`](../README.md#按指定映射改名)。

在仓库目录运行 `npm.cmd run test:retarget`。进入本次生成的 `local/retarget-*/` 目录，打开 `Compare.html` 就能看骨架对照，也可以在 MMD 里用 `Scout.pmx` 播放已生成的 `Scout.vmd`。

还可以打开 `Compact.html`，对照 23 根骨骼的 Pilot 和 21 根骨骼的 Rover。Rover 只有日文骨名，省去了根骨和中心骨，脊椎接在骨盆下。点选「合并」查看 Center 的动作转到了哪个关节。用 `Rover.pmx` 加载 `Rover.vmd`，在第 30 帧查看第一根骨骼「下半身」的 X 位移，应为 0.93。

下面用同一目录里的三份输入文件手动重做一遍。将 JSON 中的 `C:/Models/` 换成该目录的绝对路径，报告和动作都用新文件名。

## 1. 核对骨骼配对

调用 `pmx_match_skeleton`。两套模型的骨骼索引都从 0 开始。

```json
{
  "sourcePath": "C:/Models/Pilot.pmx",
  "path": "C:/Models/Scout.pmx",
  "section": "pairs",
  "useGeometry": true,
  "limit": 50,
  "offset": 0
}
```

样例的 `matched` 为 23，`estimatedScale` 约为 1.5。查看 `items` 里的源、目标名称和索引，先核对左右手脚、膝盖和躯干。把返回的 `nextOffset` 传给 `offset` 可翻页，值为 `null` 时已到末页。

| `section` | 核对内容 |
|---|---|
| `pairs` | 已配对的骨骼。`method` 为 `geometry` 时请重点核对骨段位置和用途，也可设 `useGeometry: false` 再比较 |
| `ambiguous` / `unmatched` | 源骨骼存在配对歧义，或未找到对应目标 |
| `excluded` / `unusedTargets` | 主动排除的源骨骼，或未使用的目标骨骼 |

样例会自动把 Pilot 的 `LeftArm` 配到 Scout 的 `左腕`。手工指定这对骨骼可加 `"overrides": [{"source": 8, "target": 8}]`。换模型后请重新查索引。手工配对须一一对应，左右侧和 IK 类型须相符。用 `exclude` 列出要忽略的源骨骼索引。核对后，把 `overrides`、`exclude` 和 `useGeometry` 原样带到下一步。

## 2. 预演并比较姿势

调用 `pmx_retarget_motion`。首次调用省略 `apply`、`planId` 和 `outputPath`。可选的 `reportPath` 会在预演时新建本地 HTML 报告。

默认开启扭转分配、IK 限位与自动锁脚。目标骨架有多段捩骨或左右膝限位不同，或动作转换后有滑步时，先用 `pmx_inspect_rig` 查询骨骼索引，再按[进阶示例](advanced-motion.md)检查和调整参数。

```json
{
  "sourcePath": "C:/Models/Pilot.pmx",
  "path": "C:/Models/Scout.pmx",
  "motionPath": "C:/Models/Pilot.vmd",
  "useGeometry": true,
  "start": 0,
  "end": 60,
  "rotationMode": "pose",
  "ikMode": "bake",
  "morphMode": "matched",
  "strict": false,
  "reportPath": "C:/Models/Scout-review-01.html"
}
```

确认 `applied` 为 `false`，保存本次返回的 `planId`。样例从第 0 帧到第 60 帧，共 61 帧。工具找到 23 对骨骼，预计导出 19 条骨骼轨道（`boneTracks`），平移比例 `scale` 为 1.5。

打开 `Scout-review-01.html`，搜索 `LeftArm`，点选该行让两侧骨架同步高亮。Scout 的手臂在静止时向下倾斜。用默认设置预演，第 0 帧两人应同时平举双臂。再用 0.5 倍速播放，切到侧面检查挥手和屈膝。长动作的报告可能只显示部分采样帧。

| 参数 | 什么时候调整 |
|---|---|
| `rotationMode` | 默认 `pose` 根据两套骨架的静止方向差异，让目标主骨段对齐源姿势。两套骨架的静止姿态和局部轴相近时，可试 `local` 直接迁移局部旋转 |
| `scale` | 默认按骨架估算平移比例。样例第 30 帧的中心骨骼 X 位移从 0.62 放大到约 0.93。若步幅过大或过小，可手动指定比例 |
| `ikMode` | 默认 `bake` 将源 IK 解算后的姿势写入骨骼，在区间内关闭目标 IK。两边的 IK 控制器和关节链对应时，可试 `transfer` 迁移控制器和开关 |
| `morphMode` | 默认 `matched` 迁移能唯一匹配且类型相同的表情。若同名表情含义不同，可用 `drop` 跳过表情 |
| `visibilityMode` | 默认 `preserve` 保留模型显隐。确认允许舍弃源显隐时，设为 `drop` 并重新预演。该参数不会关闭 IK 开关迁移 |
| `simplify` | 默认精简可由插值还原的关键帧，因此导出键数 `boneKeys` 可能少于采样键数 `sampledKeys`。需要逐帧保留骨骼键时设为 `false` |
| `strict` | 默认 `false`，请检查 `warnings`、`droppedBones`、`droppedMorphs` 和 `droppedSwitches`。设为 `true` 后，遇到所选模式下无法迁移的动作轨道时，工具会中止 |

在 `pose` 模式，如果一段连续的根骨、中心或 Groove 控制骨缺少配对，且只有一个对应的可移动中心、Groove 或骨盆关节可接收，工具会将这段控制骨的运动合并到该关节。`combinedControlCount` 为合并的轨道数，`combinedControls` 列出前 32 对源与目标索引。Rover 的结果中第 1 号源骨骼 Center 合入第 0 号目标骨骼「下半身」。有歧义、被排除、不可移动或局部旋转模式下的控制轨道不会自动合并。

对于较长的动作，用 `start` 和 `end` 先试一小段。每次最多 1800 帧，含首尾，骨骼键沿用原帧号。每次最多采样 50 万个骨骼键。报告只展示骨架，模型的蒙皮和物理效果请在 MMD 复查。

### 模型显隐与 IK 开关

相机、灯光和自阴影区块保持原样。显隐记录覆盖整份源动作，包括截取区间之外的帧。同帧显隐以最后一条为准。

- **目标有 IK**。每个模型帧记录目标全部控制器当时的状态。区间末尾可能多出用于恢复 IK 的开关键。
- **目标无 IK，源始终可见**。省略仅为切换源 IK 而存在的模型帧。骨骼和表情仍正常写入。
- **目标无 IK，源存在隐藏帧**。MMD 读取零项 IK 的模型帧时可能退出，预演会指出首个隐藏帧。若能接受目标始终可见，可用 `"visibilityMode": "drop"` 重新预演并检查 `droppedVisibility` 和警告。该数字统计被舍弃的隐藏关键帧，不代表隐藏持续时间。确认导出时须保留相同设置。需要原显隐效果时，请保留源动作，在 MMD 中为目标手工设置显隐。

`mmd_load` 在投递 VMD 0002 前检查显隐与 IK 区块。没有任何模型帧是正常的。若某条显隐记录内的 IK 项数为零，工具会报告帧号并停止投递，不会改写原文件。只重命名轨道或沿用原动作烘焙布料会保留这个区块，可先按目标骨架重新导出动作。

## 3. 导出并回放

1. 确认预演后，再次调用 `pmx_retarget_motion`。保留上一步的输入和计算参数，去掉已生成的 `reportPath`，加入 `"apply": true`、本次预演的 `planId` 和 `"outputPath": "C:/Models/Scout-take-01.vmd"`。若模型、动作、映射顺序或计算参数有变化，请重新预演。
2. 确认 `applied` 为 `true`。调用 `pmx_inspect_motion`，将 `path` 设为 `Scout.pmx` 的绝对路径，`motionPath` 设为返回的 `outputPath`。传入 `"section": "bones"` 和 `"unmatchedOnly": true` 检查异常轨道。本例的 `total` 应为 0。
3. 在 MMD 空场景载入 `Scout.pmx`，选中该模型，定位到第 0 帧，再载入 `Scout-take-01.vmd`。先检查第 0、30、60 帧，再播放整段，观察手腕扭转、膝盖弯曲和落脚时是否滑动。骨段方向只能约束部分旋转，轴向扭转、肢体比例和 IK 限位差异仍可能需要手调。

**使用 PMXEditor 中的目标模型**　先用 `bridge_status` 确认编辑器 PID，再用 `pmx_summary` 读取最新 `revision`。配对、预演和导出时都省略 `path`，改传同一组 `pid` 和 `revision`。源 PMX 与 VMD 仍从文件读取。若有未保存的改动，回放时请使用与预演一致的目标模型副本。

若十周年版 MMD 无法读取 UTF-8 编码的 PMX 2.0，可通过 `pmx_export_copy` 配合 `mmdCompatible: true` 另存 UTF-16LE 副本。使用带贴图的模型时，请保留相对路径，或用 `pmx_export_bundle` 一并打包。
