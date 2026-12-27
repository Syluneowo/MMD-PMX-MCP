# MMD 与 PMXEditor 的本地 MCP

服务名为 `mmd_pmx`，适配 Windows 上的 MikuMikuDance 十周年汉化版 x64 和 PMXEditor 0.2.5.7 x64。Codex 通过标准输入和输出启动服务。它不监听网络端口，也不需要额外的 API 密钥。

**1.9.1** 支持[骨架匹配和 VMD 重定向](docs/retarget.md)，可处理[多段扭转骨、关节 IK 限位和脚底防滑](docs/advanced-motion.md)。脚踩地期间切换 IK 时，会把大腿与膝盖的关键帧对齐到锁脚姿势，同时保留控制器。导出的动作可接着用于逐帧穿模检查、修复和布料解算。

从 1.8.0 或 1.9.0 升级可保留 `settings.json`、桌面程序和 1.2.0 插件，更新源码并重新连接 MCP 服务。导出前请重新预演，旧的重定向 `planId` 已失效。从 1.5 至 1.7 系列升级还需运行 `node build.mjs --desktop-only`。从更早版本升级请先运行 `npm.cmd ci --ignore-scripts` 并按安装步骤重建。

## 安装

准备 Windows 64 位、Node.js 22 以上版本、Codex、MMD 十周年汉化版及 PMXEditor 0.2.5.7 x64。软件、模型、特效、运行库和第三方 SDK 均由使用者自行取得。本项目不附带这些文件。

在仓库目录用 PowerShell 运行以下命令。将 settings.json 中的两个示例路径改为本机实际路径。

```powershell
Copy-Item -LiteralPath .\settings.example.json -Destination .\settings.json
notepad .\settings.json
npm.cmd ci --ignore-scripts
node build.mjs
npm.cmd test
```

保存并关闭 PMXEditor。将 bin 中的 CodexPmxBridge.dll 复制到 PMXEditor 安装目录下的 `_plugin\User`。重新打开 64 位 PMXEditor 即可加载插件。MMD 不用安装插件。注册前检查本机是否已有同名服务，避免覆盖旧配置。

```powershell
codex mcp add mmd_pmx -- (Get-Command node.exe).Source (Resolve-Path .\server.mjs).Path
node call.mjs bridge_status
```

## 直接对 Codex 说

- “用 mmd_pmx 检查两个软件是否在线。没启动的帮我打开。”
- “读取 PMXEditor 当前模型的材质、骨骼和表情数量，给我看一张 PmxView 预览。”
- “列出所有材质及贴图名，先告诉我哪几项是头发，先别改。”
- “检查模型的尺寸、权重和缺失贴图，列出每张缺图用在哪些材质上。”
- “自动检查当前模型穿模，按材质对排序，给我一份可旋转的 3D 报告。”
- “只检查裙子和腿的交叉，排除同一材质内部的交叠。先列出对应的材质索引。”
- “先核对这份 VMD 的骨骼、表情和 IK 开关。列出失配和重名轨道，暂时不要改名。”
- “自动把 Pilot 和 Scout 的骨架配对，列出不确定的关节。把 Pilot 的动作转给 Scout，先给我看双侧骨架对照，确认后另存 VMD。”
- “检查 Atlas 的捩骨和膝盖限位，把 Pilot 的步行转过去。自动锁脚，先给我看最滑的一步和前后偏移量。”
- “只锁左脚第 18 到 38 帧，左膝最多弯曲 45 度。右膝按原限位，导出前检查脚尖与鞋底。”
- “用这段 VMD 检查第 0 到 120 帧，找出裙子第一次穿腿的帧和最严重的帧，生成可拖动的报告。”
- “固定腰部，自动修复裙子，最大位移 0.5。先给我看修复前后对比，复查通过再另存为新 PMX。”
- “让这块布跟随动作，用躯干做碰撞面，给我回放并烘焙出能配套加载的 PMX 和 VMD。”
- “模拟当前模型的刚体和关节 90 帧，生成可以逐帧查看的碰撞报告。”
- “把 0 和 1 号材质的透明度都改成 0.6，保留 RGB。先预演，等我确认。”
- “把当前修改过的模型和用到的贴图一起打包到指定的新文件夹，保留相对路径。”
- “把选中材质的透明度改成 0.6，保留 RGB，给我看效果。不要覆盖文件。”
- “把当前模型另存成一份新 PMX，加载到 MMD，保留原工程里的模型。”
- “给编辑器里的模型开一个 15 分钟的 MMD 同步预览，告诉我新窗口的 PID。”
- “预演给飘带材质生成五节骨链和权重，先列出会影响的顶点数量。”
- “用一份独立的 Ray 特效预演材质分配。确认后新开 MMD 加载环境光和模型，核对每项材质。”
- “把新场景第 0 到 149 帧导出到我指定的新 MP4，完成后核对帧数和分辨率。”
- “给 MMD 相机做一段 90 帧的推近镜头，从距离 45 到 30。先生成新 VMD，告诉我保存位置，等我同意再载入。”

若某个对话没有显示工具，可新建 Codex 对话。也可直接用本项目的 `call.mjs` 连接同一服务。没有必要为此关闭正在编辑的模型。

## 使用边界

- 启动时请使用两个 64 位程序。PMXEditor 插件随 64 位编辑器自动启动。MMD 通过现有窗口控件和文件拖放工作，无须替换汉化、MMEffect 或显卡 DLL。
- PMXEditor 设置和数据读取走 PEPlugin 接口。模型名、注释和对话框是外部文本，只用于显示。只加载可信的本地模型和动作。模型数据会作为工具结果返回给 Codex，预览仅在调用时产生。
- PMXEditor 的修改先进入内存。先读最新的 `revision` 再编辑。若在此期间手动修改了模型，重新读取并复核，不要直接重试。仅当 `undoAvailable` 为真时，才可撤销上次桥接编辑。
- `pmx_export_copy` 和 `pmx_to_mmd` 只新建 PMX，目标文件夹须已存在。跨目录携带贴图时用 `pmx_export_bundle`，它会在已有父目录下创建一个新文件夹。
- `pmx_to_mmd` 会把当前模型快照写入新 PMX，再加载为 MMD 的独立模型。它不替换同名模型，也不会实时同步之后的修改。保存 PMM 后请保留它引用的新 PMX。MMD 添加失败时副本仍可使用。
- MMD 读数来自可见控件。相机槽为 0。模型槽从 1 开始。播放时帧输入框可能暂时显示起始位置，可停播后定位和复核。缩放、版本或插件改动若改变控件布局，服务可能要求重新确认。
- VMD、VPD 会影响目标时间线。先确认帧号和目标槽位，再载入。仅模型信息弹窗支持按标识确认或取消，其他弹窗需在 MMD 中处理。投递成功且未能确认的结果标为 `sent_unverified`，应跳转到已知帧核对读数。
- 本地实测使用随 MMD 附带的 AutoLuminous 示例和自动生成的复杂角色。实际效果取决于模型和软件版本。

## 47 个工具

| 工具 | 能做什么 |
|---|---|
| `bridge_status` | 查看两个软件的连接、进程 ID 和 MMD 当前场景。多个实例时明确指定 PID |
| `pmx_open` | 打开 PMXEditor 和可选 PMX、PMD 文件。额外实例须传 newInstance |
| `pmx_summary` | 读取模型版本、路径、注释、统计、选区及 revision |
| `pmx_list` | 分页读取材质、骨骼、表情、顶点和权重、刚体、关节。索引从 0 开始 |
| `pmx_select` | 定位材质、骨骼或顶点 |
| `pmx_preview` | 获取渲染区的 JPEG 预览 |
| `pmx_edit` | 修改模型信息、材质颜色与双面和描边开关、骨骼可见性及名称、表情名称 |
| `pmx_undo` | 仅撤销最近一次符合版本要求的桥接修改 |
| `pmx_export_copy` | 从内存导出新的 PMX，保留原始路径 |
| `pmx_to_mmd` | 导出内存副本并添加到 MMD |
| `mmd_open` | 启动空白 MMD 场景 |
| `mmd_state` | 读取模型槽位、帧、播放状态、可见相机、光源、骨骼变换和表情值 |
| `mmd_select` | 切换模型或相机槽位 |
| `mmd_seek` | 跳帧并核对结果 |
| `mmd_view` | 切换前后、上下、左右视角，不注册关键帧 |
| `mmd_playback` | 请求播放或停止并返回实际按钮状态 |
| `mmd_load` | 向 MMD 投递 PMX、PMD、VMD、VPD、WAV。预查 VMD 0002，在投递前拦截含空 IK 表的显隐帧 |
| `mmd_model_prompt` | 按本次模型对话框的标识确认或取消 |
| `vmd_create` | 写入新的线性插值相机 VMD 或骨骼、表情 VMD。按 30 fps 设计，名称需能用 CP932 表示，骨骼四元数顺序为 xyzw |

### 模型检查、批量修改和带贴图导出

这三项功能需要编辑器插件 1.2.0。先用 `bridge_status` 确定编辑器 PID，再用 `pmx_audit` 或 `pmx_summary` 读取最新的 `revision`。编辑和打包都默认预演。预演成功后检查结果，确认时保持其他参数不变，增加 `apply: true`。

| 工具 | 作用 |
|---|---|
| `pmx_audit` | 只读检查内存模型和磁盘上的贴图，返回尺寸、错误和警告、贴图用途与 revision |
| `pmx_batch_edit` | 一次提交 1 至 100 项模型、材质、骨骼和表情修改，返回每项的修改前后值 |
| `pmx_export_bundle` | 将当前内存快照及引用的贴图复制到新文件夹，保持相对路径，校验后再发布 |

**定位问题**  `geometry.bounds` 给出全部有限顶点的包围盒，单位沿用模型坐标。检查包括坐标、法线和 UV 异常，权重越界、总和偏差超过 0.0001、缺骨或重复影响骨，未使用顶点、零面积三角面、骨骼父级循环、骨骼及表情的空名或重名，以及无效的关节两端。每种问题给出总数和最多 8 个从 0 开始的索引。三角面按材质顺序连续编号。检查范围是编辑器成功载入的内存模型，不含碰撞模拟、穿模或贴图解码检查。

`textures` 按引用路径去重。每项列出 `useCount` 和前 16 个使用它的材质索引及通道。`onlyProblems: true` 只显示缺失或受限的贴图。用 `offset`、`limit` 翻页，默认每页 25 项，最多 100 项。扫描上限为 4096 个材质。

| 贴图状态 | 含义 |
|---|---|
| `ready` | 找到非空的本地贴图文件 |
| `builtin` | 仅 Toon 通道引用根目录的 `toon01.bmp` 至 `toon10.bmp`，本地无同名文件，按共享 Toon 处理 |
| `missing` | 相对路径有效，但文件缺失 |
| `blocked` | 模型未保存、路径不安全、文件为空、无法访问或不支持该扩展名 |

**批量修改**  例如下面是 `pmx_batch_edit` 的 `edits` 数组。调用时另传 `pid` 和 `revision`。检查 `plan` 中每行的 `before` 和 `after`。同一对象的修改写在同一行，任一行校验失败时整批都不提交。

```json
[
  {"section":"materials","index":0,"changes":{"alpha":0.6,"texture":"tex/color.png"}},
  {"section":"materials","index":1,"changes":{"alpha":0.6,"edge":false}},
  {"section":"morphs","index":0,"changes":{"nameEn":"Smile"}}
]
```

- 与 `pmx_edit` 相同的字段均可使用。`model` 省略索引，其他分区必须传 `index`。单次请求最多 64000 字节。
- `alpha` 保留 RGB，不能同时传 `diffuse`。`texture`、`sphere` 和 `toon` 接受模型目录内的相对路径。替换前会检查文件，传空字符串可清除对应引用。替换球面贴图不会切换球面混合模式。
- 应用后用返回的新 `revision` 继续操作。当 `model.undoAvailable` 为真且模型未再改变时，可调用一次 `pmx_undo` 撤销整批。无实际变化时返回 `changed: false` 和 `applied: false`。

**打包交接**  给 `pmx_export_bundle` 传 `pid`、`revision` 和尚不存在的绝对目录 `directory`。父目录必须已存在，模型必须有源路径。预演返回目标 `path`、贴图总字节数 `textures.bytes` 和 `ready`。此处的 `ready` 只反映打包条件，几何问题请单独查看 `pmx_audit`。需要在十周年版 MMD 打开时，对 PMX 2.0 传 `mmdCompatible: true`。

只复制材质引用的 PNG、BMP、JPG、JPEG、TGA、DDS、SPA、SPH。保留原来的子目录结构，忽略未引用的文件、外部特效和工程文件。缺图、绝对路径、父目录、目录联接、符号链接或其他受限引用会阻止打包。可先把需要的文件放进模型目录，再用批量修改更新引用。

应用时在目标旁的临时目录中复制文件，导出前重新核对模型版本，发布前复核贴图来源和副本的 SHA-256。成功后 `verifiedTextures` 是通过校验的文件数。模型 `revision` 不含外部贴图内容，预演后如替换了贴图，请重新检查。

### 自动穿模检测与碰撞模拟

| 工具 | 作用 |
|---|---|
| `pmx_detect_clipping` | 自动检查三角面交叉、自相交和可选的共面重叠，输出材质对、面和顶点编号及交线 |
| `pmx_simulate_collisions` | 用 Bullet 模拟 PMX 刚体和关节，可加入地面、静态碰撞网格及临时测试刚体，输出接触统计和轨迹 |
| `pmx_inspect_motion` | 核对动作轨道和区间，分页查询材质、权重、骨骼、表情、IK 和软体 |
| `pmx_remap_motion` | 预演指定的骨骼、表情和 IK 开关改名，确认后导出新 VMD |
| `pmx_match_skeleton` | 自动配对两套 PMX 的骨骼，列出依据、歧义和遗漏，估计动作位移比例 |
| `pmx_inspect_rig` | 分页查扭转骨、追加旋转、IK 控制器和限位、双腿骨骼与足部控制器 |
| `pmx_retarget_motion` | 校正静止姿态和父骨层级，分配扭转、应用限位并稳定落脚点，可输出离线报告和新 VMD |
| `pmx_detect_motion_clipping` | 逐帧蒙皮，按材质对定位连续穿模区间、峰值帧和交线 |
| `pmx_repair_clipping` | 调整衣物的静止顶点，按同一动作复查，预演通过后可另存副本 |
| `pmx_simulate_cloth` | 用 XPBD 解算布料，支持跟随骨骼的固定点、运动碰撞面、接触回放和成对烘焙 |

**选择数据源**  直接传 `path` 可离线分析 PMX 2.0 或 2.1，路径必须是本地绝对路径，不能同时传 `pid` 或 `revision`。这个模式只需安装 Node.js 依赖，运行 `node call.mjs` 时无需编译插件或启动桌面程序。若省略 `path`，服务会从 PMXEditor 获取当前内存快照。多个实例须传 `pid`，可传 `revision` 指定版本。快照写入 `local` 下的临时目录并在计算后清理。结果中的 `source` 标明该模型的实际来源。上述工具都保留原模型和编辑器内存，不启动 MMD，也不修改时间线。

**查看报告**  穿模检测、修复和模拟工具可用 `reportPath` 新建本地 `.html` 文件，父目录须已存在。用支持 WebGL 2 的现代桌面浏览器打开报告，拖动旋转、右键平移、滚轮缩放。静态检查可点击材质对单独查看网格和交线。刚体碰撞可点击记录跳到首次接触帧。报告内嵌 [Three.js](https://github.com/mrdoob/three.js)、所选几何数据或刚体轨迹，可断网查看。分享报告前请确认模型的使用许可。

#### 穿模检测

默认比较所有不透明度大于零的三角面材质，包含同材质内部的自相交。先用包围盒层次结构排除不可能相交的区域，再计算两个三角面切入彼此平面时的公共线段。共边接缝、只碰到一点和退化面不计入交叉。

| 参数 | 用法 |
|---|---|
| `materials` / `against` | 两组材质索引，均从 0 开始。只传前者时与全部可用材质比较，传后者时必须同时传前者。每对面最多统计一次 |
| `includeSelf` / `includeHidden` | 默认分别为 true 和 false。按材质基础透明度判断隐藏，不读取渲染器开关 |
| `includeCoplanar` | 默认 false。开启后把有面积的共面重叠单独计入 `coplanar` |
| `epsilon` | 模型坐标单位下的容差，默认 0.00001，过大会漏掉细小交线 |
| `limit` | 返回的面片样本上限，默认 20，最多 100，不改变总数 |

例如，检查 0、1 号材质与 2 号材质之间的穿模。请将示例路径换成自己的文件，以下参数可直接作为 MCP 调用的 JSON 输入。

```json
{
  "path": "C:/Models/Example.pmx",
  "materials": [0, 1],
  "against": [2],
  "includeSelf": false,
  "reportPath": "C:/Models/Clipping.html"
}
```

`crossing` 是交叉三角面片对数，同一处穿模可能产生很多条交线。按材质聚合的 `pairs` 最多返回 100 组。`samples` 给出原始面索引、顶点索引和交点坐标，可用 `pmx_select` 定位对应顶点。报告最多绘制 6 万段，超出部分计入 `omittedSegments`。这是静态网格的表面相交检查，无法判断有意嵌合、完全包在内部且没有交线的部件、渲染位移或 VMD 播放过程中的穿模。

#### 刚体碰撞模拟

模拟从 PMX 静止姿态开始，使用 [Ammo.js](https://github.com/kripken/ammo.js) 的 Bullet WebAssembly 版本。刚体支持球、盒和胶囊，读取质量、姿态、阻尼、摩擦、弹性、16 组碰撞掩码。支持弹簧六自由度、普通六自由度和点对点关节，按两端各自的局部坐标设置锚点。关节直接连接的两端不互撞。初始重力和约束设置参考 [Three.js 的 MMDPhysics 实现](https://github.com/mrdoob/three.js/blob/r169/examples/jsm/animation/MMDPhysics.js)。

| 参数 | 用法 |
|---|---|
| `frames` / `substeps` | 每秒 30 帧，默认模拟 90 帧，每帧 4 个子步。范围分别为 1–600 和 1–12。快速运动或薄物体建议增加子步并对比结果 |
| `gravity` / `floorY` | 默认重力为 [0,-98,0]，可指定地面高度。默认没有附加地面 |
| `colliderMaterials` | 将指定材质的静态三角面组合成一个碰撞体。默认不添加。地面和网格在第 0 碰撞组，模型中排除该组的刚体会忽略它们 |
| `velocities` | 给可运动的模型刚体设置初速度，例如 `[{"body":4,"velocity":[5,0,0]}]`。可另传 `angularVelocity`，单位为弧度每秒 |
| `probes` | 最多加入 32 个临时测试刚体。可设 `shape`、`position`、`size`、`rotation`、`velocity`、`mass`、`group`、`friction` 和 `restitution`。旋转为 XYZ 欧拉角，单位为弧度 |
| `trackBodies` / `sampleEvery` | 选择最多 16 个刚体和轨迹采样间隔。默认每 15 帧记录前 3 个动态刚体，含首尾，最多返回 512 条刚体样本。报告保留逐帧姿态 |
| `limit` | 接触对明细上限，默认 20，最多 100，按最大穿透深度降序排列 |

以下示例在 0 号材质上方放置一个球，适用于没有原生刚体的模型。请根据 `pmx_audit` 的包围盒选择位置。球的尺寸写成 `[半径,0,0]`，盒子为 `[半宽,半高,半深]`，胶囊为 `[半径,直段长度,0]`。

```json
{
  "path": "C:/Models/Example.pmx",
  "colliderMaterials": [0],
  "probes": [{"shape":"sphere","position":[0,23,0],"size":[0.6,0,0]}],
  "floorY": 0,
  "frames": 90,
  "substeps": 8,
  "reportPath": "C:/Models/Collision.html"
}
```

第 0 帧是初始姿态，从第 1 帧记录接触。`firstContact` 为空表示没有检测到接触。`contacts` 给出首末接触帧、发生接触的帧数、最深接触点、最大穿透深度和峰值冲量。编号 -1 是地面，-2 是静态网格，测试刚体从 `modelBodies` 开始编号。连续碰撞检测可能在实际穿透前就产生接触冲量。穿透深度指物理求解器的接触量，不能直接当作衣料穿模深度。

`pmx_simulate_collisions` 中固定刚体保持初始姿态，模式 2 近似为动态刚体。未支持的关节记录在 `ignoredJoints`。刚体工具单独运行，不与下方的动作蒙皮和布料求解器耦合。不同时间步、引擎版本或姿态可能产生不同结果，实际动作请在 MMD 中复核。

**计算限制**  单文件最大 256 MiB，最多读取 200 万顶点、400 万三角面和 4096 个材质。3D 报告最多嵌入 80 万三角面。模拟最多使用 20 万静态碰撞面、512 个刚体、2048 个关节和 200 万个刚体子步。计算在独立工作线程中执行。超过 40 秒或候选面过密时会明确报错，请缩小范围重新计算。

### 动作检测与布料

运行 `npm.cmd run test:deformation`，在 `local/deformation-*/` 中找到原创衣片 `Swatch.pmx`、配套动作 `Swatch.vmd` 和故意换过轨道名的 `Alternate.vmd`。下面从这份失配动作开始。将 `C:/Models/` 换成实际目录，所有输出都要用新文件名。索引从 0 开始，长度沿用 PMX 单位。

用浏览器打开同目录的 `index.html`。点击柱形图可跳到对应帧，选择衣片或包边会定位到该段峰值，再按播放即可循环查看。也可以在报告文件地址后加 `#frame=24` 或 `#event=1`。帧号使用动作中的绝对帧号，区间序号从 1 开始。

#### 先核对轨道与材质

用 `pmx_inspect_motion` 查询。即使没有一条轨道匹配，也能查看原因。以下请求会列出两条未匹配的骨骼轨道 `Base` 和 `Pole`。去掉 `motionPath` 和 `unmatchedOnly`，就能查到模型里的 `Form` 和 `Rail`。

```json
{
  "path": "C:/Models/Swatch.pmx",
  "motionPath": "C:/Models/Alternate.vmd",
  "section": "bones",
  "unmatchedOnly": true
}
```

| `section` | 查看内容 |
|---|---|
| `summary`（默认） | 模型计数、前 8 个材质、动作区间、各类轨道统计及警告 |
| `materials` | 材质索引、三角面数、顶点数、静止包围盒 `bounds`、基础透明度及与其他材质共享的顶点数 `sharedVertices` |
| `bones` | 骨骼索引、父骨、位置、变形层和 IK 标志 |
| `morphs` | 表情类型 `kind`、偏移项数和几何影响 |
| `ik` | IK 骨骼的全局索引、目标、链长和迭代次数 |
| `softBodies` | PMX 2.1 软体索引、形状、材质、质量、间隙、固定点和锚点数量 |
| `weights` | 必传 `materials`，可传 `pinWeight`（默认 0.9）。返回选区去重顶点数 `selectedVertices`，以及每根骨骼影响的顶点数、单骨达标数 `qualifyingVertices` 和最大权重 `maxWeight`。检查工具仅在此分区接受这两个参数 |

除摘要外，结果在 `items` 中。用 `filter` 按名称子串筛选，不区分大小写。先按完整名称筛选和统计重名，再将过长的显示名称缩短到 120 个 UTF-16 代码单元以内，并标注 `nameTruncated`。用 `offset` 和 `limit` 翻页，默认每页 50 项，最多 100 项。筛选后的总数为 `total`，`nextOffset` 为空表示已到末页。

传入 `motionPath` 时，`bones`、`morphs`、`ik` 按 VMD 轨道列出，按原名精确匹配。检查 `status` 可区分能影响几何的唯一匹配 `matched`、未匹配 `unmatched`、重名 `ambiguous` 和名称匹配但不驱动几何的 `nonGeometric`。仅上述三种分区配合 VMD 可用 `unmatchedOnly: true` 查看后三类。

- `motion.firstKey` 到 `motion.lastKey` 是原始模型区间，包含骨骼、表情、IK 和显隐帧，排除相机、灯光与自阴影。
- `motion.geometryRange` 的 `start`、`end` 只统计能影响几何的匹配轨道。没有这类轨道时返回 `null`。区间按蒙皮和表情依赖估算，实际位移仍需逐帧检查。只有具名 IK 开关的 VMD 可用于检查和改名，不能单独驱动检测、修复或布料解算。
- 传入 VMD 时，检测、修复和布料默认取第 0 帧到 `motion.lastKey`。较晚的未匹配轨道或显隐帧也会延长区间。如果超出 1800 帧，可参考 `geometryRange` 显式指定 `start` 和 `end`。

#### 按指定映射改名

用 `pmx_remap_motion` 预演。样例中的两个名称对应关系来自生成器。处理自己的模型时，请先核实骨骼和表情用途。工具只改指定名称，不会调整骨架比例、姿态或动作幅度。

```json
{
  "path": "C:/Models/Swatch.pmx",
  "motionPath": "C:/Models/Alternate.vmd",
  "mappings": [
    {"type":"bone","from":"Base","to":"Form"},
    {"type":"bone","from":"Pole","to":"Rail"}
  ]
}
```

- 一次接受 1 至 500 项映射。按 `bone`、`morph`、`ik` 分别匹配，`from` 必须存在于 VMD，且不含解码替换字符。`to` 必须在 PMX 对应类型中唯一，并能用 CP932 无损保存。区分大小写，骨骼和表情各限 15 字节，IK 开关限 20 字节。可同时交换名称，禁止重复来源、原名不变、合并或覆盖未改名的轨道。
- 首次调用只返回预演。核对 `changes` 中的目标索引与关键帧数，样例的 `renamedKeys` 为 6。确认后保留原输入和映射顺序，增加 `"apply": true`、返回的 `planId` 和 `"outputPath": "C:/Models/Aligned.vmd"`。编辑器快照还需把 `source.revision` 传回 `revision`。更换输入文件、编辑器实例或版本，或改变模型、动作字节和映射时，须重新预演。
- 新 VMD 只改对应记录的定长名称字段，保留文件头、帧号、曲线和其余区块。复查 `Aligned.vmd` 时，`motion.bones.matched` 应为 2，`geometryRange` 为第 0 至 48 帧。

#### 不同骨架之间迁移动作

准备原动作使用的 PMX、VMD 和目标 PMX。先运行 `npm.cmd run test:retarget` 可在 `local/retarget-*/` 生成两套原创人偶、动作和 `Compare.html`，按[完整示例](docs/retarget.md)逐步操作。

1. 对 `pmx_match_skeleton` 传入源模型 `sourcePath` 和目标模型 `path`。检查 `pairs`、`ambiguous` 与 `unmatched`，尤其是基于几何推断的配对。可用 `overrides` 指定索引对，用 `exclude` 排除源骨骼。
2. 对 `pmx_retarget_motion` 传入同一组模型和配对参数，加上源动作 `motionPath`。可用 `reportPath` 新建 HTML，搜索、选中对应骨骼，在同一帧查看两边的姿势。报告包含骨骼名与运动坐标，请在分享前确认使用许可。
3. 复核位移倍率、丢弃轨道及警告后，沿用计算参数，去掉已生成的 `reportPath`，加入 `apply: true`、本次 `planId` 和新的 `outputPath`。目标也可取自 PMXEditor 的 `pid` 和 `revision`。导出后用 `pmx_inspect_motion` 回读，再用新 VMD 检查穿模。

源动作使用源 PMX 的本地骨名。仅有 VMD 时无法恢复原骨架。骨骼和表情轨道名受 CP932 的 15 字节限制，重名或无法写入的轨道请核对警告。单次最多 1800 帧、50 万个采样骨骼键，源与目标的骨骼总数乘帧数最多 1200 万。

#### 扭转、IK 限位与锁脚

先用 `pmx_inspect_rig` 查询 `twist`、`ik`、`legs` 三个分区。默认姿势重定向会识别同轴串联辅助骨，防止给追加旋转的跟随骨重复写键。可用 `twistChains` 指定目标骨号和比例，用 `ikOverrides` 按源或目标模型、控制骨和链骨指定 XYZ 限位，角度单位为度。

默认 `footLock: "auto"` 根据源动作的脚踝高度、脚踝和脚尖速度判断接触。查看 `feet.contacts` 和报告中的「防滑诊断」，点击某段跳到校正前的峰值帧。若是冰面滑行、台阶或刻意垫脚，可用 `manual` 指定接触区间，或用 `off` 关闭。腿长、膝盖限位和重心位移上限都会影响可达性。请结合 `feet.maxError`、警告和实际鞋底蒙皮复核。

运行 `npm.cmd run test:advanced`，进入新生成的 `local/advanced-*/`，可直接打开下列离线报告。参数和核对方法见[七步行走与多段扭转示例](docs/advanced-motion.md)。

| 报告 | 目标模型 | 比较内容 |
|---|---|---|
| `Compare.html` | `Atlas.pmx` | 比较关闭锁脚的 `Uncorrected.vmd` 和自动校正的 `Atlas.vmd`。选左脚第 18 至 38 帧，打开脚部特写 |
| `Limited.html` | `Atlas.pmx` | `Limited.vmd` 把左膝限制在 45° 以内。进入「扭转与 IK」，点击限位记录查看第 44 帧 |
| `Roll.html` | `Relay.pmx` | 对比 `Rigid.vmd` 和 `Relay.vmd` 的袖筒扭转。用「扭转与 IK」查看第 54 帧的分配角，检查 `Excerpt.vmd` 从第 48 帧截取后的转向 |
| `Handoff.html` | `Atlas.pmx` | 把 Relay 的 `Switch.vmd` 转给 Atlas。对照 `Slide.vmd`、保留 IK 开关的 `Handoff.vmd` 和烘焙版 `Baked.vmd`，检查第 25、32 帧的鞋跟 |

同一段 `Switch.vmd` 还会烘焙成纯 FK 模型 `Pilot.pmx` 使用的 `Return.vmd`。模型显隐和 IK 开关共用 VMD 记录，空 IK 表可能导致 MMD 加载时退出。目标无 IK 且源始终可见时，重定向会省略这些记录。若源有隐藏帧，请先查看[显隐处理说明](docs/retarget.md#模型显隐与-ik-开关)。

#### 逐帧检测

用 `pmx_detect_motion_clipping` 检查 1 号衣片、2 号包边与 0 号移动椭球。每秒 30 帧，`start`、`end` 均包含在区间内，默认从第 0 帧到最后一个模型关键帧。只查一帧时，将两者设为同一帧。

```json
{
  "path": "C:/Models/Swatch.pmx",
  "motionPath": "C:/Models/Aligned.vmd",
  "materials": [1, 2],
  "against": [0],
  "start": 0,
  "end": 48,
  "reportPath": "C:/Models/Check.html",
  "csvPath": "C:/Models/Check.csv",
  "includeRows": false
}
```

样例共检查 49 帧，其中 35 帧相交。衣片与椭球在第 7 至 41 帧相交，峰值在第 19 帧。包边与椭球在第 16 至 32 帧相交，峰值在第 24 帧。两个区间有重叠，不能直接相加。

- `firstContact` 为首次相交帧，`affectedFrames` 统计相交帧数，`total` 累计交叉面片对。`worstFrame`、`peak` 和 `samples` 给出整段交叉最多的帧、该帧的交叉数和样本。
- `pairs` 按材质对汇总。同一对材质连续相交算一段，中断后再相交另计。`eventCount` 是全部区间数，`events` 按峰值降序列出，`limit` 默认 20、最多 100，截取列表不影响总数。每段包含材质 `a`、`b`，起止帧 `start`、`end`，帧数 `frames`，峰值帧 `peakFrame`、峰值交叉数 `peak`、累计交叉数 `total` 和累计共面数 `coplanar`。
- 在检测或修复 HTML 的“穿模区间”中选择一段，报告只显示该材质对，跳至峰值并开启区间循环。点“定位交线”放大当帧交线，点“播放”回放。可切换“透视网格”、逐帧前后查看，点“全景”恢复完整时间轴。交线过多时看 `omittedSegments`，可缩小材质和帧范围重新生成。
- 逐帧检测、修复和布料均可传 `csvPath`，按绝对帧号输出 UTF-8 CSV。检测表含交叉、共面、退化及示例材质和面编号，修复表并列前后数据，布料表含接触、自碰撞、剩余交叉、最大应变和位移。默认返回 `rows`，设 `includeRows: false` 只省略 MCP 响应里的 `rows` 和修复的 `before.rows`，HTML 与 CSV 保留逐帧数据。
- `includeSelf`、`includeHidden` 和 `includeCoplanar` 默认关闭。可用 `limit` 控制示例数。表面交线无法识别完全包含、两帧之间的快速穿越或着色器位移。材质显隐按 PMX 初始透明度判断。
- 支持 [VMD 0002 模型动作](https://mmdplay.uk/en/guide/vmd-format) 的 CP932 名称、分轴贝塞尔插值、四元数旋转、IK 开关，以及 [PMX](https://github.com/dskjal/OpenMMD/blob/main/docs/specification/pmx2.1-specification.md) 的 BDEF、SDEF、QDEF 和顶点、骨骼、组合表情。查看 `motion` 中的匹配数、忽略名称和警告。追加变形与限次 CCD IK 为近似实现，可用 `ik: false` 关闭 IK。忽略外部亲骨、物理后变形、材质表情和冲量，复杂动作需在 MMD 复核。

#### 自动修复

对 `pmx_repair_clipping` 先发送以下参数。省略 `motionPath` 可修复静止姿态。修复和布料工具都要求衣物与碰撞材质索引互不重叠，明确选择的隐藏材质也会参与计算。

```json
{
  "path": "C:/Models/Swatch.pmx",
  "motionPath": "C:/Models/Aligned.vmd",
  "materials": [1, 2],
  "against": [0],
  "pins": [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20],
  "margin": 0.05,
  "maxDisplacement": 0.8,
  "reportPath": "C:/Models/Compare.html"
}
```

1. 对照 `before.events` 和 `events`、`before.eventCount` 和 `eventCount`，检查 `improved`。报告可切换同一帧的修复前后几何。`fullyCleared` 只表示所选材质在检查区间内没有剩余交叉。未移动的共享点和指定固定点计入 `protectedVertices`。
2. 确认后用相同输入和修复参数再次调用，去掉已生成的 `reportPath` 和 `csvPath`，增加 `"apply": true`、本次修复预演返回的 `planId` 和新的 `outputPath`（例如 `C:/Models/Panel-fixed.pmx`）。使用内存快照时还要传 `source.revision` 作为 `revision`。模型、动作或修复参数改变后须重新预演。
3. 导出前重新计算，要求交叉总数减少且每帧的交叉数和退化面数都未增加。副本只替换移动顶点的位置字节，保留 UV、法线、权重、贴图引用及其他区块。建议保存在原模型旁，复核衣料造型、光照和其他材质的关系。

修复从实际相交的衣片向邻近顶点扩展，沿碰撞面的外向法线推开，将位移反算到静止姿态。`margin` 是目标间隙，默认 0.04。`maxDisplacement` 限制单点总位移，默认 0.5。`smoothing` 控制邻点过渡，默认 0.35。`passes` 默认 3 次。`pins` 可传 PMX 全局顶点编号，与未选材质共享的点始终固定。`side` 默认 `auto`，参考静止顶点法线，也可用 `normal` 按面绕序或 `flip` 反向。法线错误、稀疏网格、深层穿透和不同姿态的冲突可能导致部分修复或无法改善。此操作只处理指定材质之间的严格交叉。

#### 布料柔体与烘焙

`pmx_simulate_cloth` 用 [XPBD](https://matthias-research.github.io/pages/publications/XPBD.pdf) 求解三角边伸缩和相邻面片对角点间的弯曲近似。每个子步更新固定点和碰撞三角面。

先用 `pmx_inspect_motion` 传入模型路径、`"section": "weights"` 和 `"materials": [1, 2]`。样例的 609 个衣片顶点都由 `Rail` 控制，指定 `"pinBones": [1]` 会固定整块布，无法解算。因此这里沿用原衣片，显式固定顶边的 21 个点，从第 0 帧开始解算，只输出包边发生穿模的第 16 至 32 帧。

```json
{
  "path": "C:/Models/Swatch.pmx",
  "motionPath": "C:/Models/Aligned.vmd",
  "materials": [1, 2],
  "against": [0],
  "pins": [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20],
  "simulationStart": 0,
  "start": 16,
  "end": 32,
  "wind": [6, 0, -2],
  "substeps": 8,
  "iterations": 12,
  "stretchCompliance": 0,
  "reportPath": "C:/Models/Panel.html",
  "bakePath": "C:/Models/Panel-baked.pmx"
}
```

| 参数 | 含义 |
|---|---|
| `materials` 或 `softBody` | 二选一。前者可直接使用 PMX 2.0 / 2.1 材质。后者是 PMX 2.1 三角网格软体索引，读取材质、质量、间隙、固定点，参考阻尼和刚度。锚点按蒙皮位置固定。暂不支持绳索或与动态刚体双向耦合 |
| `pins` | 显式指定 PMX 全局顶点编号。省略时读取软体固定点，普通材质未传 `pinBones` 时自动固定静止姿态顶部 4% 高度内的顶点。空数组关闭默认固定。与未选材质共享的点及软体锚点仍会保留 |
| `pinBones`、`pinWeight` | 最多指定 1024 个不重复的骨骼索引。每个顶点对所选骨骼的合计权重达到阈值就固定，默认阈值 0.9，范围 (0,1]。可与 `pins` 合并。查看 `bonePinCount` 和总固定点数 `pinCount`。骨骼规则没有命中或整块布没有自由点时会报错 |
| `simulationStart` | 解算起点，范围从 0 到 `start`，默认等于 `start`。设得更早时，带着前段的位置和速度进入输出区间。`prerollFrames` 为前段帧数，本例为 16 |
| `warmupFrames` | 0 至 300，默认 0。先保持解算起点的姿势、固定点和碰撞面，让布料运动指定帧数，再继续动作。预热和前段均不计入输出统计、回放和烘焙 |
| `against`、`side`、`thickness`、`contactRange` | 可指定运动碰撞材质，外侧方向同上。普通材质厚度默认 0.04，额外搜索距离默认 0.1。`floorY` 可添加地面。`selfCollision` 可开启非邻接粒子间分离 |
| `mass`、`gravity`、`wind` | 普通材质总质量默认 1，按三角面积分配。重力默认 `[0,-98,0]`，风加速度默认零。`damping` 控制每帧速度衰减，`friction` 控制接触时的速度损耗 |
| `substeps`、`iterations` | 每帧默认 6 个子步，每子步迭代 10 次，范围分别为 1 至 16 和 1 至 40。`stretchCompliance`、`bendCompliance` 越小约束越硬。省略动作和结束帧时默认从 `start` 向后模拟 90 帧 |
| `bakePath` | 可选。成对新建同名 PMX 和 VMD，逐帧写入顶点表情和权重，保留原动作。在 MMD 先加载新 PMX，再向该模型加载新 VMD。区间前后相邻的整数帧权重归零，子帧采样可见线性过渡。原生软体仍保留，在支持软体的程序中需避免重复解算 |

示例只将第 16 至 32 帧的布料形变写入 `Panel-baked`。要处理完整动作，请改为 `"start": 0`、`"end": 48` 并换用新的报告和烘焙文件名。

报告橙点表示当帧接触顶点，点“定位接触”可放大查看。`contactFrames` 统计接触过碰撞面或地面的帧数。指定 `against` 后，`affectedFrames` 和 `rows[].crossing` 给出求解后实际网格交叉的复查结果。`peakStrain` 为最大边长相对变化量。碰撞采用离散粒子投影，自碰撞不覆盖全部边面交叉。快速运动或稀疏布料可能穿透，应检查初始姿态、厚度和子步。

**动作计算上限**  输入和烘焙后的 VMD 最大 64 MiB。起止帧范围为 0 至 999999，超出时请显式传入范围内的 `end`。单次最多 1800 帧，布料按 `warmupFrames + prerollFrames + (end - start + 1)` 计算，最多 6 万顶点。每次调用独立解算。分段输出时要保留前段速度，请使用相同的 `simulationStart`、预热和解算参数。回放合计最多 800 万个顶点帧，修复前后各计一次。回放坐标按帧量化，检测使用原精度。烘焙最多 200 万个顶点帧，还受 PMX 表情索引宽度限制。超过 40 秒时可缩小材质和帧范围。

### 蒙皮与物理

| 工具 | 作用 |
|---|---|
| `pmx_weights` | 对选区、材质、索引、连续范围或整模分配 1 到 4 个骨骼的权重，支持逐点修正 |
| `pmx_auto_bind` | 使用现有骨骼，或沿线段生成骨链和显示组，按到骨段的距离加权 |
| `pmx_rebuild_physics` | 根据骨段重建球形或胶囊刚体和父子关节，复用已有对象，保留其他连接 |
| `pmx_batch_physics` | 批量设置质量、阻尼、碰撞组、弹性、摩擦、角度、位移及弹簧 |

四项都要求最新 revision，默认预演，检查 plan 和 projected 后传 `apply: true` 才改内存。默认拒绝把 SDEF 或 QDEF 转为 BDEF。自动蒙皮是基于几何距离的初始权重，不能从任意网格识别人体关节。应限定范围，避免相邻部件互相影响。骨链根部固定，默认组内忽略碰撞。多刚体或多关节有歧义时拒绝重建。

`node test/rig.mjs` 生成一个 88,000 顶点的原创机械角色并启动独立编辑器测试窗口，核对权重、撤销、蒙皮和物理、导出及原始模型完整性。

### 独立预览与视频

独立预览需要编辑器插件 1.1.1 或 1.2.0。兼容副本要求 PMX 2.0，避免静默降级丢失 2.1 数据。常规 `pmx_export_copy` 仅在指定 `mmdCompatible: true` 时转换编码。

| 工具 | 作用 |
|---|---|
| `pmx_sync_start` | 读取最新 revision，打开专用 MMD 窗口，轮询有源路径的编辑器模型。默认间隔 1.8 秒，运行 60 分钟 |
| `pmx_sync_status` | 按 jobId 查看窗口、刷新次数和已同步的版本 |
| `pmx_sync_stop` | 停止刷新，最后一个副本和窗口保留 |
| `mmd_export_video` | 按 30 fps 时间线的起止帧导出新的 AVI 或 H.264 MP4，首尾均包含，输出可选 30 或 60 fps |
| `mmd_video_status` | 按 jobId 查进度，done 表示用 ffprobe 核验过帧率、帧数和文件 |

同步用于预览模型。每次有变动先在原模型旁导出新副本，确认新槽位后移除旧预览，旧副本内容未变才清理。重新加载会重置动作，不会回写编辑器。请勿在专用窗口制作工程或导出视频。手动增添模型、切换源路径或窗口关闭会停止同步。大模型刷新耗时取决于网格和磁盘速度。

视频导出需要 PATH 能运行 ffprobe.exe，MP4 还需带 libx264 的 ffmpeg.exe。请保持窗口空闲，导出期间不要操作工程。原生 AVI 每段最多约 1.9 GB。MP4 自动分段转码，audio 可指定本地 WAV，按起始帧截取。分段时 MMD 会重新模拟物理，跨段可能不连续。视频使用 MMD 当前分辨率、显示和特效设置。文件已存在时拒绝覆盖。失败的中间文件会保留供排查。

后台任务在 local/jobs 下记录状态。断开 MCP 连接后可凭 jobId 查询。系统重启不会自动恢复，意外退出时先查状态和文件，再清理对应的残留锁。运行 `node test/preview.mjs` 可用新开的测试窗口验证编辑、同步、撤销与分段视频。

### Ray-MMD 和 MMEffect

| 工具 | 作用 |
|---|---|
| `mme_state` | 读回特效、自动更新、抗锯齿、坐标轴和地面阴影开关。切到相机槽后能查看附件 |
| `mme_control` | 设置以上开关，或用 refresh 刷新全部特效 |
| `mme_prepare` | 从本机安装的特效生成独立副本，返回 profile、数值及范围 |
| `mme_parameters` | 预演和修改副本内的数字参数，写入前验证 revision 并备份 |
| `mme_load` | 在已有 MMD 中载入指定副本的附件，切换至相机槽并验证附件名称 |
| `pmx_ray_materials` | 根据 PMX 材质名匹配预设。预演通过后可一键新建独立 Ray 场景，设置主着色器、逐材质分配和环境光 |

MMEffect 需要在 MMD 中可用。本机适配的目录是 MMD 可执行文件旁的 `ray-mmd-1.5.2`、`mme\Diffusion7`、`mme\AutoLuminous4`。只需安装用到的特效。只对你信任的本地安装使用这些功能。特效和第三方模型不随仓库提供。

1. 调用 `mme_prepare` 时将 effect 设为 ray。保留返回的 profile。若需调整副本，例如修改 SUN_SHADOW_QUALITY、HDR_BLOOM_MODE、SSDO_QUALITY，先用 `mme_parameters` 检查范围，确认后再传 revision 和 apply。Diffusion7 对应 diffusion，支持 Extent、Strength、MIX_TYPE。AutoLuminous4 对应 luminous，支持 AL_Extent、GlarePower、OverExposureRatio。
2. 用 `pmx_summary` 读取有文件路径的 PMX 2.0。用 pid、revision、profile 调用 `pmx_ray_materials`。检查 plan，必要时用 overrides 指定索引和预设。例如 `[{"index":5,"preset":"amber"}]`。支持 default、skin、hair、metal、cloth、glass、light、amber、blue、white 和 morphLight。名称识别可能有误，请先看预演。
3. 将预演给出的 path 和其他参数原样传回，增加 `apply: true`。工具在模型旁新建副本，另开 MMD，关闭该测试场景的抗锯齿、坐标轴和地面阴影，载入 ray.x 和模型。environment 默认为 true，使用 Sky Hemisphere 环境光。controller 默认为 false，可选载入 ray_controller.pmx。
4. 工具通过 MMEffect 导出原始 EMM，匹配模型和 Ray 副本的绝对路径，写入材质后再次导出复核。scene.assignments.verified 是读回的材质数。三个阶段的文件均保存在 local/assignments，便于检查。若要保存工程，请在 MMD 中保存 PMM 和对应 EMM，并保留模型与 local/effects 中引用的副本。

单独载入附件时使用 `mme_load`。若已有场景引用同一特效副本，修改该副本可能影响所有引用窗口。MMEffect 的自动更新和全部刷新都会触发着色器编译。遇到陌生弹窗请先检查 MMD。参数范围和菜单识别针对上面列出的版本，无法确保兼容其他汉化版本、代码页或所有自定义着色器。

运行 `node test/ray.mjs` 可生成原创机械角色、创建独立场景、配置七个材质、写入挥手和相机动作，并分两段导出 5 秒 MP4。测试需要上述 Ray 安装和视频工具。项目只公开生成器、测试和源码，实测文件保留在 local。

## 本机位置与诊断

- 服务入口是仓库根目录下的 server.mjs。请保留项目及 node_modules。程序路径保存在 settings.json。
- 插件在 `PMXEditor 安装目录下的 _plugin\User\CodexPmxBridge.dll`。它使用仅限本机当前用户的命名管道，执行操作时切回编辑器 UI 线程。编辑器退出后管道释放。
- 诊断可在本目录运行以下命令。读取状态不会自动启动两个软件。

```powershell
codex mcp get mmd_pmx --json
node call.mjs bridge_status
node call.mjs pmx_summary
node call.mjs mmd_state
node call.mjs --list
node test/codex.mjs
```

`node test/codex.mjs` 通过本机 Codex App Server 建立临时会话并发现工具，不发起模型生成请求。一次只连接一个目标实例。PMXEditor 首次连接失败时，先确认是 x64，插件存在，且编辑器没有被对话框阻塞。只有在插件刚替换而软件已打开时，才需要保存并重开 PMXEditor。程序与 Codex 使用同一桌面和权限级别。

## 维护与停用

本目录可用 Node.js 22 以上版本、Windows .NET Framework 4.x 编译器及随编辑器提供的 PEPlugin 和 SlimDX 重建。

```powershell
npm.cmd ci --ignore-scripts
node build.mjs
npm.cmd test
```

编译结果在 bin 里。仅在更换插件时，保存并退出 PMXEditor，再将编译好的 CodexPmxBridge.dll 复制到上文的 User 文件夹。模型交接实测请用 `npm.cmd run test:live`，它会启动新的测试实例，在 local 下创建模型副本和测试报告，保留测试窗口以供检查。

`npm.cmd test` 可在未启动 MMD 和编辑器的情况下运行。安装 1.2.0 插件后，`npm.cmd run test:model` 会用生成的机械角色和测试贴图打开两个独立 PMXEditor 实例、一个 MMD 实例，检查重名提示、批量预演与撤销、缺图拦截、打包、重新载入和原文件完整性。窗口会保留，报告位于 `local/model-*/report.json`。

`npm.cmd run test:collision` 默认离线生成原创机械角色、穿模报告、碰撞回放和 `results.json`，保存在 `local/collision-*/`。它不会新开桌面窗口。传环境变量 `PMX_PID` 时只复用指定的 Courier 样例编辑器，传 `PMX_RIG_FILE` 时可附加验证 `test/rig.mjs` 生成的五刚体关节链。

`npm.cmd run test:deformation` 默认离线运行，生成[原创衣片样例](#动作检测与布料)。在 `local/deformation-*/` 下可对照改名后的 `Matched.vmd` 与原始 `Swatch.vmd`，查看 `motion`、`repair`、`cloth`、`segment` 四组 HTML 和 CSV，以及 `Swatch-fixed.pmx`、`Swatch-baked.pmx`、`Swatch-baked.vmd` 和 `results.json`。指定 `PMX_PID` 后还会只读测试 Courier 编辑器快照。`PMX_MOTION_CHECK=1` 可让 `node test/codex.mjs` 经本机已配置的 Codex 服务验证轨道检查、改名预演、逐帧检测、修复预演和布料解算。

`PMX_RETARGET_CHECK=1` 可让 `node test/codex.mjs` 经本机已配置的服务验证配对、预演、报告、导出和 VMD 回读。`PMX_ADVANCED_CHECK=1` 会额外检查扭转链、逐关节限位和 9 段足部接触。两者都可与 `PMX_MOTION_CHECK` 同时开启。

停用服务可执行 `codex mcp remove mmd_pmx`。若还要卸载编辑器插件，保存并关闭 PMXEditor 后，将 CodexPmxBridge.dll 移出 _plugin 文件夹即可。无需改动 MMD 本体。重新注册可执行下方命令。

```powershell
codex mcp add mmd_pmx -- (Get-Command node.exe).Source (Resolve-Path .\server.mjs).Path
```

## 接口资料

[Codex MCP 配置](https://developers.openai.com/codex/mcp/) · [Codex App Server](https://developers.openai.com/codex/app-server/) · [Windows 文件拖放](https://learn.microsoft.com/en-us/windows/win32/shell/wm-dropfiles) · [VMD 文件结构](https://mmdplay.uk/en/guide/vmd-format) · 编辑器本地接口说明 `PmxEditor\Lib\PEPlugin\doc`。
