# MMD 与 PMXEditor 的本地 MCP

服务名为 `mmd_pmx`，适配 Windows 上的 MikuMikuDance 十周年汉化版 x64 和 PMXEditor 0.2.5.7 x64。Codex 通过标准输入和输出启动服务。它不监听网络端口，也不需要额外的 API 密钥。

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
- 导出只新建文件，目标文件夹须已存在。使用原模型目录能保留相对贴图路径。导出到其他目录时需要一并安排贴图。当前工具不复制贴图。
- `pmx_to_mmd` 会把当前模型快照写入新 PMX，再加载为 MMD 的独立模型。它不替换同名模型，也不会实时同步之后的修改。保存 PMM 后请保留它引用的新 PMX。MMD 添加失败时副本仍可使用。
- MMD 读数来自可见控件。相机槽为 0。模型槽从 1 开始。播放时帧输入框可能暂时显示起始位置，可停播后定位和复核。缩放、版本或插件改动若改变控件布局，服务可能要求重新确认。
- VMD、VPD 会影响目标时间线。先确认帧号和目标槽位，再载入。仅模型信息弹窗支持按标识确认或取消，其他弹窗需在 MMD 中处理。投递成功且未能确认的结果标为 `sent_unverified`，应跳转到已知帧核对读数。
- 本地实测使用随 MMD 附带的 AutoLuminous 示例和自动生成的复杂角色。实际效果取决于模型和软件版本。

## 34 个工具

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
| `mmd_load` | 向 MMD 投递 PMX、PMD、VMD、VPD、WAV |
| `mmd_model_prompt` | 按本次模型对话框的标识确认或取消 |
| `vmd_create` | 写入新的线性插值相机 VMD 或骨骼、表情 VMD。按 30 fps 设计，名称需能用 CP932 表示，骨骼四元数顺序为 xyzw |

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

更新编辑器插件到 1.1.1 后使用。兼容副本要求 PMX 2.0，避免静默降级丢失 2.1 数据。常规 `pmx_export_copy` 仅在指定 `mmdCompatible: true` 时转换编码。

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

停用服务可执行 `codex mcp remove mmd_pmx`。若还要卸载编辑器插件，保存并关闭 PMXEditor 后，将 CodexPmxBridge.dll 移出 _plugin 文件夹即可。无需改动 MMD 本体。重新注册可执行下方命令。

```powershell
codex mcp add mmd_pmx -- (Get-Command node.exe).Source (Resolve-Path .\server.mjs).Path
```

## 接口资料

[Codex MCP 配置](https://developers.openai.com/codex/mcp/) · [Codex App Server](https://developers.openai.com/codex/app-server/) · [Windows 文件拖放](https://learn.microsoft.com/en-us/windows/win32/shell/wm-dropfiles) · [VMD 文件结构](https://mmdplay.uk/en/guide/vmd-format) · 编辑器本地接口说明 `PmxEditor\Lib\PEPlugin\doc`。
