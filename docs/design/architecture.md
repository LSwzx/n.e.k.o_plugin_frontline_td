# frontline_td 架构基线

> 本文记录项目的阶段与路线图、约束、诉求、架构与设计原则。
>
> - 现行玩法机制与架构决策以 `docs/adr/` 与各功能 `README.md` 为准；[`game_design.md`](./game_design.md) 已冻结为早期概念讨论归档（无直接约束力，见 [ADR 0064](../adr/0064-downgrade-game-design-doc-to-historical-draft.md)）。
> - 第 1 节「阶段与路线图」随项目推进更新：里程碑表是历史记录，§1.3、§1.4 反映当前状态。
> - 第 2 节起是长期内容，其中的决策已拆分为 `docs/adr/` 下的 ADR，细节以 ADR 为准。

---

## 1. 阶段与路线图

### 1.1 目标
交付 **可玩的原型 + 扎实的开发框架底座**，供开源小团队（NEKO 插件开发者）评审后再提意见。工期充足，质量优先于速度。

原型范围：一张固定地图。MVP（M1–M4）参照团队《设计决策清单 v2》A6（2026-11-15，非正式需求；条目转写见 [ADR 0033](../adr/0033-design-checklist-referenced-items.md)）：网格地图 + 矿机 + 一种生产建筑 + 建造需物资送达；单层物流网（ADR 0025）；小队驻守 / 推进两种状态；一个敌方集结点 + 一次反攻 + 路线箭头；单摄像机 3D 观战 / 正交指挥切换；无界面对拍工具 + 4 个策略机器人 + 状态哈希测试；另加一种基础炮塔。M5 补齐底座玩法（攻占据点、敌方基地、迷雾、局外占位）。灰盒美术。

### 1.2 里程碑
每个里程碑完成后停下评审，通过后再开始下一个。

| 里程碑 | 内容 | 验收 |
|---|---|---|
| **M0 工具链与治理** | 前端脚手架；TS strict / ESLint / Prettier / Vitest / dependency-cruiser / knip；纯度 lint；i18n；棘轮、gen-index、文档检查脚本（生成器随数据源出现逐步加入，M0 只有 ADR 索引）；CI（新增 `frontend.yml`，插件市场托管的 verify / release 模板不改）；AGENTS.md；初始 ADR；Python 薄壳声明 static 面板 | 空白游戏页面能在 NEKO 插件面板中打开；CI 全绿 |
| **M1 模拟核心** | `core`、`kernel`、`runtime`（Worker、时钟、变速、暂停）、协议骨架、确定性测试框架、场景构造器、最简调试面板；阵营表与 `Faction` 组件、命令发出者校验、按观察者阵营生成快照、控制者接口、`modes/` 依赖规则与玩法 ID lint、最小注册表测试（ADR 0019）；整数数量运算与秒 → tick 换算、按需扩容的组件存储（ADR 0020）；调度队列、`InWorld` 标记（ADR 0021）；MatchSetup（ADR 0022）；网格图层机制、命令 schema 与运行时校验、RNG 用途登记、包体积检查与禁止运行时下载代码的 lint（ADR 0023）；按系统计时与探针钩子（ADR 0024） | 三类确定性测试可运行；变速与暂停行为正确；不注册任何玩法时模拟核心可运行 |
| **M2 第一个参考实现** | 地形（地图格式 + 一张网格地图）、地面分区流场、单位移动；**单摄像机 3D 观战 / 正交指挥切换**（灰盒）；UI 外壳与 i18n；`eval/` 骨架与第一个性能场景（大量单位移动），建立性能基线 | 大量单位按流场移动；两种视角可切换；作为"新功能怎么写"的示范代码 |
| **M3 跨模块参考实现**（已完成） | 战斗（意图 → 结算）、一种基础炮塔；建造（材料经物流网送达）与拆除；矿机、发电厂、弹药厂；物流网（车站 / 补给站、自动连接与路由、线路配额、能量与弹药、单位电池、一档道路升级、物流视图、走廊拦截，ADR 0025） | 契约组件、单一写者、意图 → 结算模式得到验证；作为跨模块协作的示范代码 |
| **M4 MVP 收尾**（已完成） | 小队驻守 / 推进 / 集结三种指令与错开结算的小队 AI（[ADR 0034](../adr/0034-squads.md)）；导演（一个敌方集结点 + 逐波反攻 + 路线箭头）；攻占模式装配与胜负条件（`modes/assault/`，[ADR 0035](../adr/0035-assault-mode-director-victory.md)）；控制者存档（[ADR 0036](../adr/0036-controller-state-save-load.md)）；无界面对拍工具 + 4 个策略机器人（`eval/`）+ 状态哈希测试（[ADR 0037](../adr/0037-eval-bots-balance-runner.md)） | A6 全部条目可演示；机器人可无头对局；胜负可判定、可重开 |
| **M5 补齐底座玩法**（已完成） | 攻占据点与废墟拉锯、禁建区（[ADR 0038](../adr/0038-outposts-ruins-capture-exclusion.md)）；视野与战争迷雾（[ADR 0039](../adr/0039-vision-fog-of-war.md)）；实体 id 复用修正（[ADR 0040](../adr/0040-entity-id-reuse-component-reads.md)）。局外科技占位未做（用户决定，移入 §13 待讨论） | 能完整玩一局：守、推、占，最终攻破敌方基地 |

M2、M3 是团队后续开发时 AI 和人都会模仿的参考实现，逐行把关，不允许为赶进度降低质量。

### 1.3 原型阶段最先验证的问题（来自 `game_design.md` 9.2，按 A6 补充）
| 问题 | 现状 |
|---|---|
| 1. 大量单位自由寻路的性能（流场） | 有基线：`eval/baselines/perf-movement.json`（P5 后更新），开发机上 2000 单位平均约 1.3 ms/tick、5000 单位约 3.4 ms/tick；更大地图与大量阻挡变化未测 |
| 2. 小队 AI 执行指令的可靠性 | 场景测试与 4 个对拍机器人覆盖驻守 / 推进 / 集结（ADR 0034、0037）；未经真人试玩 |
| 3. 物流网的状态（瓶颈、缺货原因）是否一眼能看懂 | 物流覆盖层（ADR 0025）与检查器（ADR 0031）已有；是否看得懂未经试玩验证 |
| 4. 核心循环在 10 分钟内是否已经有乐趣 | 未验证，需要负责人试玩判断；这是决定 Rogue 等后续系统的前提 |
| 5. 3D 观战与正交指挥之间的切换是否顺畅、信息是否一致 | 已实现（ADR 0028）；主观体验未经试玩验证 |

### 1.4 下一步候选
没有固定顺序，由负责人排优先级。开工前先确认，不要自行挑一项开始做。

- **人工验证**（e2e 覆盖不到；负责人确认后在条目后注明结论与日期）：
  - "再来一局"能完整重置（结算画面消失、新局正常），多局重开后 WebGL 显存不持续上涨。负责人确认通过（2026-11-22）；
  - 迷雾的视觉观感。负责人确认通过（2026-11-22）；
  - 镜头拉远看全图、聚焦角落、自由旋转与低俯角时，建筑、屋顶图标、单位、选中圈、血条不消失、不闪烁、不被道路遮盖（ADR 0051、0060）。负责人确认通过（2026-11-22）；
  - 寻路与集群运动手感：开阔地斜线直行、大群过障碍整团同侧绕行、点建筑或岩壁时目标吸附到己方一侧、混编小队同步出发（ADR 0055–0059）。负责人试玩确认寻路明显改善（2026-11-22），混编小队待有第二种单位后再验；
  - NEKO 宿主内 `F1`–`F3`、`Tab` 能否被游戏拦截（ADR 0048）。负责人确认通过（2026-11-22）；
  - 电量耗尽改为硬停止（`emptySpeedBp = -10000`，[ADR 0068](../adr/0068-energy-blackout-hard-stop-and-stranded-squad-isolation.md)）后，覆盖区外断电的单位无法自行移动回补（需新建覆盖充电；多人小队会自动隔离停机成员）。待负责人试玩确认这一后果可接受；
  - 系统暂停菜单、`Esc` 逐层返回、画质工作台与三槽位改键/冲突交换手感，待负责人实机试玩体验（[ADR 0070](../adr/0070-system-pause-menu-overlay-stack-and-preferences.md)）；
  - 层间词条（[ADR 0071](../adr/0071-traits-and-difficulty-reward.md)）的实机手感：报价弹出时机是否打断节奏、每次三条是否够选、难度增量在后续几波里是否可感知、奖励量级是否让"取用"值得冒险。待负责人试玩确认。
- **试玩验证核心循环**（§1.3 第 4 条），据此决定 Rogue 奖励与局外成长（早期讨论见 `game_design.md` §4.3）。
- **玩法设计讨论**：以 `game_design.md` §8、§9.1 作为待决选题池（该文已归档无直接约束力，见 [ADR 0064](../adr/0064-downgrade-game-design-doc-to-historical-draft.md)），由负责人重新拍板后立 ADR 推进。
- **内容扩充**：更多据点类型（目标一局 6–10 次攻占）、更多防御建筑与兵种、中立据点、对拍机器人学会占点（见 §13）。
- **ADR 缺口**：[ADR 索引](../generated/adr-index.md)「实现」列中标为"部分"或"未实现"的条目。
- **建造模式 `1–9` 绑定建造分类**（[ADR 0048](../adr/0048-interaction-modes-and-inspector-contract.md) 已预留）。
- **低优先级工程项**：命令日志随对局只增不减且参与存档与哈希；性能评估缺"大量建造与阻挡变化"场景，其他性能推断等有数据再决定；NEKO 宿主隐藏面板时是否触发 `visibilitychange`（§3.1）。

---

## 2. 背景

- 项目是 NEKO 插件。现阶段 **NEKO 插件系统只是启动器**：游戏本体是打包好的网页游戏，跑在插件面板的 iframe 中。参考项目 `neko_survivors`（React + TS + PixiJS，规则跑在 Web Worker，Python 只做薄壳）。
- 团队是开源小团队，成员默认都是 NEKO 插件开发者，普遍使用 AI 辅助编程（vibe coding）。
- 早期玩法概念讨论归档于 `game_design.md`，全文（含原标【已定】条目）已无直接约束力（[ADR 0064](../adr/0064-downgrade-game-design-doc-to-historical-draft.md)）：现行有效规则以 `docs/adr/` 为准，归档中的未落地设想须经负责人重新拍板并立 ADR 后才可实现。
- 本文的核心关切：**中大型项目在 vibe coding 环境下如何长期开发、协作、维护**。加功能很廉价，架构、规范、可维护性才是重点。

---

## 3. 约束

### 3.1 运行环境
- 产物是纯静态网页，以 `mode = "static"` 面板加载 `static/index.html`。宿主为 NEKO（Electron / Chromium），WebGL2 可用。
- 开发时也可用 `npm run dev` 在浏览器中单独运行（热更新），但不是硬性要求。
- 插件包只包含构建产物；运行时没有 npm。Python 只是薄壳，不参与游戏逻辑。
- 插件面板有 normal / focus / fullscreen 三种模式，渲染与 UI 必须适配尺寸变化；模式切换经宿主 SDK 由用户触发（[ADR 0032](../adr/0032-host-display-autopause.md)，启动时不主动请求）。
- 窗口隐藏时 rAF 停止、Worker 计时器被节流，因此 `visibilitychange` 隐藏时自动暂停（不自动恢复，ADR 0032）。NEKO 宿主隐藏插件面板时是否会触发 `visibilitychange` 尚未实测。

### 3.2 平台与规模
- 只做 PC 键鼠单机。不写联机代码；确定性 + 命令协议为将来的 lockstep（例如 PVP）留出余地。不做触屏。
- 当前版本只有攻占模式；PVP、对称 AI、感染模式等是可能的方向，随时可能加入或删掉（`game_design.md` §4.9）。
- 规模按大地图、大量单位设计（具体数值随地图设计变化，按上限考虑）。
- 性能基准硬件：RTX 5060。先实现，再根据实测优化。

### 3.3 模拟
- 固定步长，每 tick 推进 **50ms 模拟时间**，1x = 20Hz。
- 必须支持变速与暂停。倍速档位初始为 `[0, 1, 2, 3]`，以配置数组定义。
- 必须确定性（见第 9 节）。
- 模拟层禁止直接使用超越函数，统一使用自有确定性实现（原因：CI 的 Node 与 NEKO 的 Electron V8 版本不同，且会随升级变化）。

### 3.4 地形
- 不是平面：有空中层、城墙、高地，将来可能有海域、悬崖等。高度进入规则（视线、射程修正），不只是视觉（尚未实现，见 ADR 0010、0011）。

### 3.5 内容与地图
- 原型自带 1 张固定地图；将来一关一张地图，地图来源多样（手工、生成、外部工具导入等）。
- 弹道类型多样（例如光束、延迟但必定命中、范围炮击），不能写死为枚举。
- 建造有进度、消耗资源。

### 3.6 多语言
- 必须支持，禁止硬编码用户可见文本。先做 zh-CN 与 en。
- 插件元数据的 i18n（`plugin.toml` 的 `[plugin.i18n]`）在有需要时再加。

### 3.7 存档与版本
- 原型不做存档（原型只有一局、一张地图，没有关卡之上的进度）。但模拟状态必须始终可完整序列化，保证以后加存档只涉及 UI 与存储层。
- 地图、内容、回放格式从第一天起带 `formatVersion`。回放只保证同一构建内有效；存档跨版本需迁移或声明不兼容。

### 3.8 许可证
- 首选 MIT；必要时可接受 GPL。
- 已核实：NEKO 主仓库为 Apache-2.0；three、@react-three/fiber、@react-three/postprocessing@3.2.2、zustand、react、i18next / react-i18next、dependency-cruiser 为 MIT；postprocessing@6.39.6 为 Zlib；n8ao@2.0.2 为 ISC；bitecs 为 MPL-2.0（文件级弱 copyleft，作为未修改的依赖使用不影响 MIT）。

### 3.9 协作与环境
- 跨平台开发（Windows / macOS / Linux）：`.gitattributes` 统一 LF；`engines` + `.nvmrc` 固定 Node 版本；包管理器 npm。
- 文档正文用中文；代码标识符、代码注释、提交信息用英文。
- 插件目录是嵌套 git 仓库（`plugin/plugins/frontline_td/`），GitHub 仓库名 `n.e.k.o_plugin_frontline_td`。
- 下一步候选事项维护在 §1.4；具体任务的共享计划走 GitHub issue + 开发群通知，不进仓库。

---

## 4. 诉求

1. **模块化，改动可控**：改一个子系统、加一个功能时，其他系统的改动可预测、局部化。
2. **数据结构与分层严格**，由工具强制，不靠自觉。
3. **长期可维护**：防止项目被"许愿式 vibe coding"逐渐腐化到不可控。
4. **文档分层**：长期文档给人和 agent 读、动手前必读；施工计划做完即扔，不进主分支。
5. **可复现、可测试**：bug 可用种子 + 命令序列复现；玩法机制有可执行的验收标准。
6. **为将来留接口但不提前实现**：平衡调试工具、存档、多地图、3D 观战、NEKO 解说。
7. **玩法可增删**：以后加入或删掉某种玩法（PVP、对称 AI、感染模式等）时，既有架构不能成为阻碍；删除一种玩法不应牵动通用模块。

---

## 5. 已定决策总览

| 维度 | 决定 |
|---|---|
| 插件 ID | `frontline_td`（显示名以后再定） |
| 插件形态 | static 面板 + Python 薄壳；`static/` 构建产物**入库**（插件市场托管的 release 只用官方 builder 从 tag 源码打包，没有前端构建钩子），`frontend.yml` 校验 `static/` 与源码构建结果一致 |
| 技术栈 | TS + React + Vite + three.js + React Three Fiber（`@react-three/postprocessing` + `postprocessing` + `n8ao`）+ zustand + bitecs（部分 ECS） |
| TypeScript 版本 | 锁定 `6.0.3`（6.0.x）：typescript-eslint 要求 `typescript <6.1`，TS 7（Go 重写版）只提供 unstable API |
| CI | 新增 `frontend.yml` 承载前端检查；托管的 `verify.yml` / `release.yml` 保持模板原样，便于 CLI 升级 |
| 模拟层位置 | Web Worker，从第一天起；测试直接调用 sim，不经 Worker，只有一套运行实现 |
| tick | 20Hz（50ms/tick），变速只改每秒 tick 数，不改每 tick 时长 |
| 确定性 | 要；Chromium 内核内保证；禁用超越函数 |
| ECS | bitecs，封装在 kernel 内；渲染与 UI 只读快照 |
| 平台 | PC 键鼠单机 |
| 目录布局 | 功能优先：`features/<x>/{sim,rules,render,ui}` |
| 地形模型 | 格子属性 + 边属性 + 移动类别；迎风 Eikonal 流场与连通分量（ADR 0055） |
| 建造 | 休眠/激活蓝图（`Shift` 链式排队、遇单位暂挡转等待）、暂停草稿（`usePausePlanStore`）、工地与战毁重建残影（ADR 0029、0069） |
| 数值与时间 | 时间用整数 tick；几何量用 Float64（单位：格）；数量用千分单位整数，百分比用万分比整数；组件存储按需扩容，不设实体上限或性能保险丝（ADR 0020） |
| 延迟效果与关系 | kernel 调度队列（只存数据、可序列化）；冷却用 `readyAtTick`；`InWorld` 标记（ADR 0021） |
| 网格图层、编组、命令 schema | 统一网格图层（每层单一写者）；编组当前单层（嵌套以后再加，见 §13）；命令 schema 唯一来源 + 运行时校验；RNG 流集中登记；包体积 ≤ 32MiB、禁止运行时下载代码（ADR 0023） |
| 评估框架 | `frontend/eval/`：性能基线与数值平衡，与代码测试分离，不作 CI 门槛；与测试共用 `runScenario`（ADR 0024） |
| 物流 | 运输车（计数）为运力单位；车站 / 补给站 / 主基地是同一 `LogisticsNode` 组件的不同参数（连接距离 + 服务距离）；所有货物瞬时传输、按线路配额每秒结算；按地面路径自动连接、自动路由；消耗品统一用 `CargoStore`（ADR 0025） |
| 内容 ID 与内容包 | `包ID:名字`；本体是包 `frontline_td`，与 mod 同一管线；ID 发布后不改；所有注册表键同一规则；MatchSetup 列出启用的包（ADR 0022） |
| 阵营与玩法 | 多阵营数据结构（按 `FactionId` 存储、命令带发出者、按观察者生成快照）；玩法专属代码放在 `modes/<mode>/`，通用模块不感知玩法；当前只有攻占模式，不搭通用玩法框架（§6.15） |
| 模拟内核约定 | bitecs 只用实体索引、成员掩码与查询；查询按实体 ID 升序；结构变更延迟到 tick 末；单一写者运行时强制；事件声明 reads / emits；快照是完整观察者视图，差量只在传输层；命令 schema 自写于 core（ADR 0026） |
| 分层检查 | dependency-cruiser |
| 死代码检查 | knip |
| 重复代码检查 | 暂不引入（jscpd 以后按需） |
| i18n | `i18next`（27.0.1，MIT）+ `react-i18next`（17.1.13，MIT）；键类型由 zh-CN 推导；eslint-plugin-i18next 禁止 JSX 字面量；中英键完整性由测试保证 |
| 局外进度 / 存档 | 以后再定 |
| 许可证 | MIT |

实际锁定版本（按 M0 / 7 天规则选定，见 `frontend/package.json`）：Node 本机 24.19.0；bitecs 0.4.0；@react-three/fiber 9.8.2（peer：react `>=19 <19.4`）；@react-three/postprocessing 3.2.2；postprocessing 6.39.6；n8ao 2.0.2；three 0.187.0；react 19.3.1；zustand 5.1.0；i18next 27.0.1；react-i18next 17.1.13；vite 8.3.6；typescript 6.0.3（不采用 7.0.2）；vitest 5.1.0。

---

## 6. 架构

### 6.1 模拟层的含义
模拟层是 **无头游戏核心**：游戏规则本身，不依赖画面、DOM、React、three、zustand。对外只有两个口：**命令进，快照 / 事件出**。渲染与 UI 是它的观察者和输入设备。它借用了客户端 / 服务端分离的思想，但所有代码都在本地运行，没有网络。

```text
玩家操作 ──命令──▶ 模拟层（Worker，固定 tick） ──快照 / 事件──▶ 渲染层（R3F / three）
                                                              UI 层（React DOM + zustand）
```

### 6.2 插件根目录
```text
frontline_td/
├── plugin.toml / __init__.py      Python 薄壳：声明 static 面板
├── config.example.toml            插件默认配置示例
├── pyproject.toml / ruff.toml     Python 工具链与 lint 配置
├── tests/                         Python 薄壳测试
├── frontend/                      Vite 工程（游戏本体）；tooling/ 仓库检查脚本，eval/ 评估框架
├── static/                        构建产物（入库，CI 校验与源码一致）
├── docs/{design,adr,generated}/
├── AGENTS.md                      CLAUDE.md 等只有一行，指向 AGENTS.md
├── README.md / CONTRIBUTING.md / LICENSE
├── .gitattributes / .gitignore    gitignore 含 node_modules/、.plans/
└── .github/                       frontend.yml（前端检查）、托管的 verify.yml / release.yml（不改）、PR 模板
```

### 6.3 前端目录（功能优先）
```text
frontend/src/
├── core/        branded 类型、实体句柄（ID + 代数）、确定性数学与定点曲线、RNG 流、
│                统计量注册（StatDef 含展示元数据）与三段式修饰求值/汇总
├── kernel/      模拟基础设施：世界、组件注册、阶段调度、意图/事件队列、修饰与解锁单写者域、
│                SubjectTags 驻留、onAfterStructural/bindStat 钩子、句柄校验
├── features/<x>/  capture, combat, construction, logistics, movement, pathing,
│   ├── sim/        规则（进 Worker）       production, selection, squads, terrain, units, vision
│   ├── rules/      纯规则，sim 与客户端共用
│   ├── render/     画面
│   ├── ui/         面板
│   ├── content.ts  本功能负责的内容 schema 片段
│   ├── protocol.ts 本功能的命令、事件、快照通道
│   ├── README.md   固定章节：职责 / 公开接口 / 拥有的组件 / 不变量 / 对应设计
│   └── *.test.ts   场景测试
├── modes/<mode>/  玩法装配：参与阵营、控制者、开局状态、胜负条件（当前只有 assault）
├── content/     内容数据（建筑、怪物、地图）+ 拼装 schema + 校验
├── protocol/    拼装各功能通道 + 编解码
├── runtime/     Worker 入口、时钟与变速、快照缓冲与图层/epoch 通道差量投递
├── client/      快照读取/插值/差量重组/事件驱动订阅（use-snapshot.ts）、地形高程采样（world.ts）、拾取数学（picking.ts）、画布输入状态（canvas-input.ts）、贡献点注册表协议（contributions.ts）、截图模式（capture-mode.ts）、小地图底图与几何（minimap-model.ts）、客户端交互/选择/检视/镜头状态与集中会话重置
├── render/      渲染公共设施：画布（GameCanvas）、轨道镜头与 Dolly-Zoom 过渡（camera/、camera-transition.ts）、主题与后处理（theme/、PostEffects）、阴影/雾与覆盖层 uniforms（cover-uniforms.ts、shaders.ts）、线缓冲（line-buffer.ts）、实例写入与 GPU 性能探针
├── ui/          8 槽位战术 HUD 外壳（HudShell）、右侧工具栏（RightRail）、快捷键引导栏（KeyGuideRail）、战略小地图（Minimap）、战情检视器（inspector/，经 StatDef 元数据与 core/stats 保持功能无关）与离线原语组件库（kit/）
├── input/       键鼠 → 意图 → 命令
├── i18n/        zh-CN / en 文案与类型化取词
├── host/        NEKO 桥接（显示模式；以后接解说）
├── dev/         调试面板
├── testing/     共享测试辅助（仅测试代码可引用，ADR 0043）
└── app/         装配入口：main/App（主线程）、sim-registry + sim-worker（Worker 端）、scene-layers.ts / hud-panels.tsx / inspector-subjects.ts / minimap-contributions.ts / canvas-intents.ts / modes.ts / selection-pruning.ts（客户端贡献点装配，ADR 0062）、dispatch（意图路由）、resolve-setup、assault 场景测试
```

### 6.4 依赖规则（dependency-cruiser 强制）
- `core` 不依赖任何内部模块；`kernel` 只依赖 `core`（npm 仅允许 `bitecs`）。
- `features/*/sim`（`sim-deps`）可依赖 `core`、`kernel`、`content`、`testing/`、本功能 `sim/` / `rules/` / `content.ts` / `protocol.ts`，以及**其他功能 `sim/index.ts`、`rules/index.ts`、`protocol.ts`、`content.ts`**。
- `features/*/rules`（`rules-deps`）只依赖 `core`、`content`（不含根 `protocol/`）、本功能 `rules/`，以及各功能的 `rules/index.ts`、`protocol.ts`、`content.ts`。这是"客户端不得依赖模拟层"的**有意例外**：用于消除 UI 与 sim 重复实现同一规则（例如可否建造、是否买得起）。
- 客户端层（`client-not-to-sim`：`features/*/render`、`features/*/ui`、`modes/*/ui`、`client/`、`input/`、`render/`、`ui/`、`host/`、`i18n/`，以及 `dev/`）**禁止依赖任何 `features/*/sim/`、`kernel/`、`runtime/`**。
- 跨功能引用（`cross-feature-public-only`）只能经由公共文件（`sim/index.ts`、`rules/index.ts`、`render/index.ts(x)`、`ui/index.ts(x)`、`protocol.ts`、`content.ts`）；禁止循环依赖；只有 `app/` 可以装配全部模块；客户端壳层（`shell-not-to-features`：`render/`、`ui/`、`client/`、`input/`、`dev/`、`host/`、`i18n/`）禁止依赖 `features/*`（含类型导入与测试，ADR 0062、0063）。
- 渲染与 UI 分离（`ui-not-to-render`、`no-cross-feature-render`、`three-only-in-render`、`no-three-reachable-outside-render`）：`ui/`、`features/*/ui/`、`modes/` 禁止依赖 `render/` 与 `features/*/render/`；跨功能 `render/` 间互禁；只有 `render/`、`features/*/render/` 与 `app/` 可直接或传递依赖 `three` / `@react-three`。
- 玩法隔离（`not-to-modes`、`modes-public-only`）：`modes/*` 仅可通过公共文件消费 `features/*`；除 `app/` 与 `modes/` 自身外，任何模块禁止依赖 `modes/`（§6.15）。
- `frontend/eval/`（`eval-src-public-only`）仅可引用 `core`/`kernel`/`content`/`protocol` 的 `index.ts`、各功能 `sim/index.ts` / `rules/index.ts` / `protocol.ts` / `content.ts`、`app/resolve-setup.ts` 与 `modes/*/index.ts`；`src/` 禁止引用 `eval/` 与 `tooling/`。

### 6.5 模拟运行时
- 每 tick 50ms 模拟时间；倍速 s 时每秒 20·s 个 tick。
- 每个真实时间片最多补跑 N 个 tick，超出部分丢弃（游戏变慢，避免死亡螺旋）；调试面板显示实际 tick 速率。
- 命令带 tick 编号，在下一个 tick 边界生效。**暂停与变速是运行时状态，不进命令日志**，因为它们不影响游戏结果。
- 主线程保留最近两份快照，按经过时间插值显示。
- 阶段初稿：命令 → 导演 → 指令与 AI → 移动 → 战斗意图 → 结算管线 → 伤亡清理 → 物流 → 建造进度 → 占领与迷雾 → 应用结构变更 → 输出快照与事件。模块把系统登记到阶段，阶段内顺序显式声明。部分系统按 tick 取模降频（例如物流运输每 20 tick 结算一次）。

### 6.6 协议
- 命令、事件、快照通道由各功能在 `protocol.ts` 中定义，`protocol/` 只负责拼装。新增功能 = 新增通道，不修改共用的大类型。
- 快照分三类：
  1. 每 tick 稠密快照（单位位置 / 类型 / 血量 / 状态位）：TypedArray，transfer 零拷贝。
  2. 事件流（开火、死亡、建成、占领、集结预警、命令被拒绝等）：用于特效、通知，将来可供 NEKO 解说。每份快照携带自上次投递以来所有 tick 的事件；客户端维护带序号的事件日志，各消费者用自己的游标读取（ADR 0045）。
  3. 低频或变更时发送：资源与物流摘要、网格层（迷雾、物流覆盖、道路、流场调试）。
- 快照只包含玩家可见的内容（区分真实状态与玩家已知状态）。
- 单位通道从一开始用 TypedArray；其余通道先用结构化克隆，有实测瓶颈再优化。按估算 1 万单位 × 约 32 字节 × 20Hz ≈ 6.4MB/s，暂不需要按视野裁剪。

### 6.7 模拟层内部：部分 ECS
- **ECS（bitecs）**：单位、建筑、弹道等数量多、按组件批处理的实体。组件存储由我们分配 TypedArray；位置用 Float64，送渲染时转 Float32。bitecs 只用实体索引、成员掩码与查询（ADR 0026）。
- **独立模块（非 ECS）**：地形网格、流场服务、空间哈希、物流网（图）、导演（规则集）、小队（指令是数据，单位以小队 ID 关联）。
- 字符串、数组、对象引用类数据放在模块内部结构（以实体句柄为键的表、图结构），不塞进组件。

### 6.8 地形模型
- **格子**：高度层级（整数）、地表类型（陆地、浅水、深水……）、地表修正（减速等）。城墙不是地形，是占格建筑。
- **边**：相邻格是否可通行。悬崖 = 不同高度层级之间的边不可通行（坡道例外）。
- **移动类别与净空分档**：地面、两栖、海上（以后）、空中……每类一张代价表。寻路按「移动类别 × 净空分档」（`1×1` 标准档 / `2×2` 重型档）生成代价场与连续流向梯度（[ADR 0052](../adr/0052-terrain-clearance-tiers-and-smooth-flow-gradients.md)）。特殊怪物（如翻墙）通过代价表或"攻击障碍"逻辑表达。
- 视线、射程修正、空地目标可攻击性读取同一张高度网格。
- 只有地形模块知道原始地形编码；其他模块通过其公开的格子 / 边属性与代价场读取。新增地表类型（如海域）≈ 新增类型 + 代价表数据，不改寻路算法。
- 流场按「移动类别 × 净空分档」懒惰烘焙缓存，提供 O(1) 连通分量可达性与按需展开的连续距离/方向查询；阻挡变化触发失效后按需恢复重算（[ADR 0010](../adr/0010-terrain-model-sector-flowfields.md)、[ADR 0052](../adr/0052-terrain-clearance-tiers-and-smooth-flow-gradients.md)、[ADR 0055](../adr/0055-resumable-upwind-eikonal-and-component-reachability.md)）。
- 流场之上运行位移结算、分离避让、走廊链与惯性平滑、小队巡航控速；遍历顺序确定、热路径零分配，细节见 [ADR 0053](../adr/0053-damped-asymmetric-avoidance-arrival-hysteresis-and-wall-margins.md)、[ADR 0054](../adr/0054-squad-leader-anchor-role-formations-and-cruise-sync.md)、[ADR 0056](../adr/0056-watershed-proof-corridor-chains-command-snap-and-rear-yielding.md)、[ADR 0057](../adr/0057-geodesic-distance-cruise-pacing-and-immediate-squad-orders.md)、[ADR 0058](../adr/0058-real-map-locomotion-hardening-and-squad-cleanup.md)、[ADR 0059](../adr/0059-damped-aperture-locomotion-mixed-cohesion-and-surround-arcs.md)。

### 6.9 弹道与效果：组合模型
武器 = 正交维度的数据组合，不是"弹道类型"枚举：
- 投送方式：即时 / 光束、追踪且必中（有飞行时间）、抛物线打地面……
- 目标选择：单位、地面点、区域。
- 效果包：伤害类型、范围形状、持续伤害 / 状态效果。

新武器 = 新数据组合；只有新投送方式才需要在战斗模块新增系统。

### 6.10 建造
- 完整生命周期分三层（[ADR 0029](../adr/0029-construction-implementation.md)、[ADR 0067](../adr/0067-global-stat-curves-modifier-and-unlock-domains.md)、[ADR 0069](../adr/0069-construction-lifecycle-pause-plan-rebuild-and-capture.md)）：暂停态下客户端在 `usePausePlanStore` 维护可撤销规划草稿，解除暂停时确定性刷入；模拟内蓝图（`STATE_BLUEPRINT` 休眠 / `STATE_WAITING` 等待开工）不占格、不可攻击且支持双向切换；激活校验通过后（或直接建造无暂挡时）生成占格工地（`STATE_SITE`，以毫工累加进度），所需材料作为工地 `CargoStore` 由物流网按"建造"类别送达。
- 引入三层视野门控（黑雾全禁、灰雾可放蓝图、开工须实时视野）并禁止绕过迷雾读取全局占地；普通直接放置遇单位暂挡时自动落为 `STATE_WAITING`；可建造非核心非占领建筑战毁后留存休眠重建蓝图；正常运转的系统通过查询排除建造/拆除中实体（`OPERATIONAL_EXCLUDE`）。`BuildCost` 统一基点缩放、`StructuresChannel.paidCostBp` 同步实付拆解上限，另有拆除残骸与道路工程分段施工。
- 修复、升级复用同一机制，物流优先级（生命线固定最高，修复、建造、生产可调）自然成立（修复与升级尚未实现，可调优先级只有建造、生产两档）。

### 6.11 修正值管线
Rogue 奖励、前哨加成、相邻加成、补给不足减益、驻防加成、开局携带修饰与科技词条等统一走「三段式全局数值管线（`add -> curve(rate_bp) -> BigInt mult_bp`）」，核心求值与展示汇总在 `core/stats.ts`、域与缓存管理归 kernel，叠加顺序与定量行为确定（[ADR 0067](../adr/0067-global-stat-curves-modifier-and-unlock-domains.md)）。各功能不得各自实现一套。

实现（M3 起见 [ADR 0031](../adr/0031-combat-modifiers-inspect.md)，全局管线与域扩展见 [ADR 0067](../adr/0067-global-stat-curves-modifier-and-unlock-domains.md)）：
- 统计量由所属功能的 `protocol.ts` 通过 `defineStat(id, spec?)` 声明（规范等价定义幂等），显式定义与 SoA `i32`/`u32` 存储位宽及物理上限对齐的 `min`/`max` 上下界（如 `MoveSpeed` 统一为整数 milli-cells/s 并受地形单步上限 `max: 20_000` 约束），并自带展示元数据（`lowerIsBetter`、`displayUnit`）；`core/stats.ts` 提供 `BigInt` 顺序无关汇总、单项格式化与三段式净效应汇总辅助，使 `ui/` 壳层无需感知具体功能或玩法统计量即可渲染检视器归因。
- 实体级修饰通过 `defineModifier(id, stat, op)` 注册为 `{value: i32}` 组件由所属模块 `claimWriter` 后增删写（kernel 通过 `activeEntityModCounts` 为无实体修饰的统计量走快速路径，配合 `ctx.hasEntityModifier` 与组件 `syncedEpoch` 实现无状态上限同步）；阵营级定向修饰与局内解锁通过 `claimModifierDomain` / `claimUnlockDomain` 单写者域按开放 `ContentId` 能力标签（`SubjectTags` 契约组件与 `BigInt` 累加的 `(faction, tagSet, stat)` 桶缓存，空写入不推进 epoch）注入，并通过内置通道 `FactionModifiersChannel` / `FactionUnlocksChannel` 经 `per-observer` epoch 门控差量同步（各观察者仅在己方可见条目变化时递增通道 epoch，隔离战争迷雾下他方隐蔽修饰/解锁变动）给客户端与控制者实现同构求值。
- 派生上限与结构后置模块通过 `builder.onAfterStructural` 在结构变更后立即对齐缓存上限（如 `Health.max` 与 `CargoStore.cap`，区分出生一次性 `SLOT_SPAWN_FILLED` 填满与运行期货物守恒）并即时完成 `SiteStore` → 运营 `CargoStore` 转换；系统用 `ctx.stat(stat, id, base)` 汇总阵营域与实体组件并执行三段式求值与夹紧量化；`ctx.modifiersOf(id)` 与 `Simulation.inspect` 结合 `builder.bindStat` 的组件相关性门控返回合并后的实体级与阵营级来源清单。

### 6.12 内容与地图格式
- 内容用 TS 数据 + `satisfies` 做类型约束，构建时校验。
- 所有内容属于内容包，本体是包 `frontline_td`，与将来的 mod 走同一条加载管线。内容 ID 为 `包ID:名字`，发布后不改；模拟内部用加载时分配的数字索引，以存档只存字符串 ID 为长期目标（ADR 0022）。修改其他包的内容须写显式补丁（ADR 0022）。
- 对局启动参数 MatchSetup 是回放、存档、无头测试、将来 PVP 的统一开局描述，支持通过 `factions[].carryIn` 注入开局 `unlocks` 与 `modifiers`（[ADR 0022](../adr/0022-match-setup-content-ids-packs.md)、[ADR 0067](../adr/0067-global-stat-curves-modifier-and-unlock-domains.md)）。
- 地图格式是契约：地形各层、进攻轴线与出怪点、前哨、初始物流节点，带 `formatVersion`。原型的固定地图按此格式手写；将来的编辑器、生成器、外部工具导入都只是"产出此格式"的来源。
- 原型支持开放 `ContentId` 能力标签（加载期自动派生并支持显式 `tags`）与 `requiresUnlock`，由解锁域（含 `carryIn.unlocks`）写入、建造/生产/UI 消费（[ADR 0014](../adr/0014-data-driven-boundaries.md)、[ADR 0067](../adr/0067-global-stat-curves-modifier-and-unlock-domains.md)；存档当前保存 u16 内容索引，包补丁与别名尚未实现）。

### 6.13 客户端
- 渲染层在 `useFrame` 中直接读快照缓冲、更新 InstancedMesh 与缓冲区，**不经过 React state 或 zustand**。R3F 组件只表达结构稳定的东西：地形、建筑分组、灯光、镜头、信息层。`render/` 与 `features/*/render/` 的命令式 Three.js 资源（`BufferGeometry`、`Material`、`CanvasTexture`、`DataTexture`、`LineBuffer`）遵守统一的 `.dispose()` 生命周期，在卸载或容量重建前显式释放（[ADR 0050](../adr/0050-tactical-sandbox-rendering-and-gpu-lifecycle.md)）；全图动态 `<instancedMesh>` / `<lineSegments>` 批次统一显式声明 `frustumCulled={false}` 并由 ESLint `renderCullingBlock` 守门（[ADR 0051](../adr/0051-scene-culling-depth-precision-and-decal-stack.md)）。
- 客户端状态遵循三态分离（[ADR 0048](../adr/0048-interaction-modes-and-inspector-contract.md)）：交互状态管理一级模式（`F1`/`F2`/`F3`）与互斥二级工具；选择状态仅持己方可控实体句柄；检视状态管理悬停与固定目标（地形格仅可悬停，严守迷雾零泄密），深查走强类型 `*Inspection` 契约。UI 面板统一经事件驱动的 `useSnapshotValue`（基于 `SimClient.subscribe` 合并，暂停零回调）订阅快照，功能贡献点（场景层、HUD 面板、检视器主体、小地图贡献、画布意图）由各功能声明、在 `app/` 统一装配（[ADR 0062](../adr/0062-client-contribution-registry.md)），跨局重置收口于 `client/session.ts`。
- 战术 HUD 与系统菜单体系（[ADR 0049](../adr/0049-hud-design-system-and-layout.md)、[ADR 0060](../adr/0060-orbital-3d-camera-ray-anchored-controls-and-volume-picking.md)、[ADR 0063](../adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)、[ADR 0070](../adr/0070-system-pause-menu-overlay-stack-and-preferences.md)）：`HudShell` 采用 8 槽位 Field HUD 布局——`topLeft` 承接模式切换 `ModeTabs`、`Minimap`、`ToastsPanel` 与 `DebugPanel`，`topCenter` 承接最左含 `≡` 系统入口的 `GaugePill` 与工具/幽灵横幅，`middleLeft` 为默认收起的 `KeyGuideRail`，`middleRight` 为垂直工具栏 `RightRail`（视角锁定、2D/3D、物流覆盖、指北针等），其余槽位承接建造台、资源与检视面板；原语与主题收口于 `src/ui/kit/` 与 `src/ui/styles/`，零外部字体/图标依赖。顶层模态 `ui/system-menu/`（暂停枢纽 ↔ 常规与显示 / 画面与性能 / 键位与操控工作台）由 `useOverlayStore` 与 `installOverlayPauseBridge` 统一托管叠加层栈、`Esc` 逐层返回、`hasInputBlocker()` 战场屏蔽与暂停归属恢复。
- 输入与偏好体系（[ADR 0048](../adr/0048-interaction-modes-and-inspector-contract.md)、[ADR 0070](../adr/0070-system-pause-menu-overlay-stack-and-preferences.md)）：按键 / 鼠标 → 意图 → 命令，由单一真源 `input/keymap.ts`（含 `WASD`/方向键/`Q`/`E` 镜头键）与 `keymap-conflicts.ts` 按全局层与当前模式分层解析，支持每动作最多 3 槽位改键、冲突一键 Swap 及全 HUD `<Kbd>` 实时同步（`useKeybindingStore`）；跨局用户偏好（语言、画质、改键）统一经 `host/storage.ts` + `client/preferences.ts` 持久化并在 `?capture=` 模式下隔离。
- 建造预览由客户端依据快照网格层与 `rules/` 先行判断合法性并显示轮廓、连接/服务圈与阻塞原因，最终由模拟层裁决（拒绝时经事件提示）。
- 镜头与三维拾取：由 `CameraRig` 协同共享 `PerspectiveCamera` 与 `OrthographicCamera`，在 3D 观战与 2D 正交战术视角间以 Dolly-Zoom 平滑交接并保持地面视跨与航向 `yaw` 一致，焦距与悬停/移动射线高程对齐 `CameraElevationField`；R2 起为全向 3D 轨道阻尼镜头（旋转、抓地平移、射线锚定缩放、三维包围体拾取、一键归北），`Tab` 手动切换、`F2`/`F3` 自动 2D（[ADR 0028](../adr/0028-rendering-camera-picking.md)、[ADR 0048](../adr/0048-interaction-modes-and-inspector-contract.md)、[ADR 0051](../adr/0051-scene-culling-depth-precision-and-decal-stack.md)、[ADR 0060](../adr/0060-orbital-3d-camera-ray-anchored-controls-and-volume-picking.md)、[ADR 0063](../adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)）。
- 电子沙盘与 Field PBR 视觉管线（[ADR 0050](../adr/0050-tactical-sandbox-rendering-and-gpu-lifecycle.md)、[ADR 0051](../adr/0051-scene-culling-depth-precision-and-decal-stack.md)、[ADR 0060](../adr/0060-orbital-3d-camera-ray-anchored-controls-and-volume-picking.md)、[ADR 0063](../adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)）：地形与散射物采用 PBR `MeshStandardMaterial`，配合 `PostEffects`（N8AO + Bloom + SMAA，软件光栅化自动跳过 AO/Bloom）与 `buildOutskirtsGeometry` 外围裙边地貌；`FogOfWar` 与 `LogisticsOverlay` 各自通过单纹理共享 uniform 折叠进地表/道路着色器混合，不再叠加全屏膜片；建筑用程序化轮廓与正立屋顶图标区分状态；单位显示电量指示；高亮与贴花遵循统一 Y-lift 栈；信息层同时以颜色与形状/图案区分。

### 6.14 Python 薄壳
只声明 static 面板与插件元数据（含 i18n）。将来如接入 NEKO 解说 / 语音，参照 `neko_survivors` 的 `game_event → /chat → speak` 模式，经事件流驱动。

### 6.15 阵营与玩法可插拔
详见 ADR 0019。玩法会变：当前只有攻占模式，其他方向随时可能加入或删掉。目标不是预先支持它们，而是加删玩法时不改通用模块。

**多阵营数据结构（M1 起）**
- 阵营是对局中的一个参与方，中立也是阵营。`core` 提供 `FactionId`；kernel 维护阵营表和关系表（敌对 / 同盟 / 中立），索敌、视野等一律查关系表。
- 属于某一方的状态（资源、解锁、迷雾、物流网、实体归属）一律按 `FactionId` 存储，不存在全局"玩家状态"。
- 实体归属是契约组件 `Faction`，创建时写入、之后不改写；占领通过新建实体表达（ADR 0038）。
- 命令带发出者 `FactionId`，应用前校验权限；快照按观察者阵营生成。
- 按阵营迭代时按 `FactionId` 升序。
- AI 只能通过命令做决策（导演决定集结、进攻方向）；某一方规则自带的机制（巢穴产兵）是模拟层的系统。

**可删除性**
- 玩法专属代码放在 `modes/<mode>/`：参与阵营、控制者、开局状态、胜负条件。通用模块对外提供能力（例如"服务挂了物流组件的实体"），不感知玩法；胜负条件由玩法在装配时提供。
- 只有 `app/` 引用 `modes/`（dependency-cruiser 强制）；模拟代码禁止判断玩法 ID 字面量（lint 强制）。
- 最小注册表测试：不注册任何玩法时，模拟核心仍能运行并通过确定性测试。
- 删除玩法 = 删除 `modes/<mode>/` + `app/` 注册表中的对应行；只被它使用的功能由 knip 发现后一并删除。

**控制者接口在 M1 定下**（MVP 已有本地玩家、导演、策略机器人）：只读本阵营已知信息、输出命令，在命令阶段运行，用专属 RNG 流。

**可开关的机制**是独立的组件 + 系统，由玩法决定注册；**通用规则对各阵营对称**，用镜像地图 + 对调阵营的场景测试检查。

**暂不做**：规则原型、模式各只有一种实现，不搭通用玩法框架，等第二种玩法出现时再提炼（§7.3 第 4 条）。不写联机代码；确定性设计已是锁步联机的前提。物流网按阵营分别存在，模型见 ADR 0025。

---

## 7. 设计原则

### 7.1 总体
1. **依赖单向流动**，由工具强制。模拟层不知道画面存在，画面不能改模拟状态。
2. **唯一契约与传输层差量**：模拟层与外界只经由协议（命令、快照、事件）交互。内核始终产出语义完整的观察者快照；差量传输严格收口在 `runtime/worker-handler` 与 `client/sim-client` 边界，涵盖脏网格图层差量以及 `FactionModifiersChannel` / `FactionUnlocksChannel` 的 `per-observer` epoch 门控通道差量（仅观察者可见载荷变化才递增通道 epoch，未变时省略发送、客户端复用上帧引用）。
3. **配置驱动**：加内容尽量只加数据。
4. **索引由代码生成，人只写"为什么"**。
5. **目标不是"一次设计正确"，而是"错的地方影响小、改起来便宜，腐化一出现就被发现"**。

### 7.2 模块协作
1. **契约组件**：放在 kernel，数量少、稳定。组件默认归属某个模块，**两个以上模块确实需要**时才升级为契约组件。例：`Faction`、`InWorld`、`UnderConstruction`、`SubjectTags`（`claimWriter` 禁止功能模块改写 `Faction` / `InWorld` / `SubjectTags`）。`CargoStore` 归 logistics 所有，但任何实体挂上它就会被物流网补充，物流模块不知道塔、小队、工厂是什么——跨模块共享不必进 kernel。
2. **单一写者**：每个组件与修饰/解锁域只有所属模块能写；组件存储不导出，外部只拿 `readonly` 视图（类型层面强制）。
3. **意图 → 结算**：争用状态（血量、资源、格子占用、物流分配）由各系统提交意图，所属模块在固定阶段统一结算。伤害结算是固定顺序管线：基础值 → 修正值 → 抗性 → 护盾 → 血量；新机制以声明方式插入阶段。
4. **结构后置同步与相关性归因生命周期**：派生上限同步（如 `Health.max`、`CargoStore.cap`）通过 `builder.onAfterStructural` 在结构变更落盘后运行，钩子内禁止再次触发结构、域或事件变更；统计量通过 `builder.bindStat` 声明实体组件相关性以过滤检视器归因，通过 `StatDef` 自带 `lowerIsBetter` / `displayUnit` 元数据供 `core/stats` 与壳层 UI 消费（保持壳层零功能/模式知识）。
5. **事件只通知"已经发生"**：需要答案时调用对方公开查询函数。事件在阶段边界统一处理，处理中产生的新事件进入下一阶段；不递归、不在同一阶段内连锁。
6. **窄查询接口**：跨模块读取经由公开函数，不读对方内部数据。
7. **跨 tick 只保存句柄**（ID + 代数），使用前经 kernel 校验有效性；禁止跨 tick 保存原始实体 ID。

### 7.3 代码
1. **系统按组件查询，禁止判断内容 ID 或"种类"字符串**（lint 强制）。需要特殊行为时新增组件或具名行为，由数据引用。
2. **数据只放参数和组合，行为写在代码里**。配置需要条件逻辑时，在代码中写具名行为并由数据以 ID 引用，不在数据中发明脚本语言。
3. **热路径直接在 TypedArray 上写循环**；kernel 提供类型化视图而不是对象包装（小队巡航控速走移动组件的标量速度上限而非修正值管线，见 [ADR 0054](../adr/0054-squad-leader-anchor-role-formations-and-cruise-sync.md)）。
4. **至少两处真实用法才抽象成共享实现**；不做通用插件注册、依赖注入容器、动态加载。模块注册是显式数组。
5. **底座只做纵向切片真正用到的部分**，每项抽象都要有当前的实际使用者。
6. kernel 改动视同架构级改动，需 ADR（团队成形后加 CODEOWNERS）。
7. 原型期间各功能的公开 API 标记为不稳定；原型评审后冻结边界并写入 ADR。契约组件初始字段最少，接受原型期频繁调整。
8. 替换实现时删除旧实现，不保留并存副本；不留死代码、注释掉的代码、未使用的导入。

### 7.4 典型改动的预期影响范围
写入 AGENTS.md，作为评审时判断"改动是否越界"的基准。

| 改动 | 预期改动位置 |
|---|---|
| 新塔，机制都已有 | 只加 `content/` 数据 |
| 改物流分配算法 | 只改 `features/logistics/sim/` 内部；公开接口不变时其他模块零改动 |
| 新机制（例：切断物流的突袭怪） | 新增 / 扩展一个功能目录（sim / render / ui / protocol）+ 内容数据 + 注册列表一行；物流模块不改（突袭怪挂物流模块公开的拦截组件） |
| 换寻路算法 | 只改 `features/pathing/` 内部 |
| 新地表类型（如海域） | 地形类型 + 代价表数据；寻路算法不改 |
| 新武器组合 | 只加数据；新投送方式才在 combat 新增系统 |
| 新玩法，机制都已有 | 新增 `modes/<mode>/` + `app/` 注册表一行；通用模块不改 |
| 新玩法，需要新机制（例：感染扩散） | 新增功能目录承载新机制 + `modes/<mode>/`；需要第二种控制者或规则原型时先写 ADR 提炼抽象 |
| 删除玩法 | 删除 `modes/<mode>/` + 注册表对应行；knip 报告的孤立功能一并删除；通用模块不改 |

---

## 8. 跨层功能与执行顺序（已知的固有耦合）
- 一个新机制天然同时涉及规则、画面、界面，这是功能本身决定的。架构保证的是"改动落在可预测位置、每处都是局部修改"，不保证"只改一个文件"。
- 系统执行顺序是全局耦合：顺序表生成进索引；确定性哈希测试捕获无意的顺序变化；调整顺序视为架构级改动。
- 事件让调用链隐式：生成"哪个模块发出 / 消费哪些事件"的索引。

---

## 9. 确定性规范
- 保证范围：同一构建 + 同一种子 + 同一带 tick 编号的命令序列 → 同一状态（Chromium / V8 内）。
- 纯度区（`core`、`kernel`、`content`、`protocol`、`features/*/sim`、`features/*/rules`、`features/*/content.ts`、`features/*/protocol.ts`，以及 `modes/*/` 中除 `ui/` 以外的部分）禁止：`Math.random`、`Date`、`performance`、DOM 全局对象、超越函数（sin / cos / atan2 / exp / pow 等）。lint 强制。
- 随机数统一使用带种子的 RNG，**按用途分流**（战斗、导演、地图生成等各自独立），避免无关改动改变其他系统的随机序列。
- 模拟逻辑不依赖帧时间差。
- 时间用整数 tick；数量类（资源、货物、血量、伤害）用千分单位整数，统一向下取整；只有几何量用浮点（ADR 0020）。
- 遍历顺序稳定：实体查询顺序、系统顺序固定；排序比较函数不得存在并列不定。
- 渲染层的插值、特效、随机抖动不受限制，不影响模拟。
- 存档用状态序列化，不用回放；回放只用于复现与测试。

---

## 10. 测试策略
- **黄金状态哈希**：地图 + 种子 + 命令脚本跑固定 tick 数，比对状态哈希。
- **同场景跑两遍一致**。
- **中途存档恢复一致**：跑到一半序列化 / 恢复，与一口气跑完一致（同时保证状态可完整序列化）。
- **场景测试是行为规范**：场景构造器（一小块地图 + 实体 + 命令 → 跑 N tick → 断言）。每个玩法机制必须附带场景测试。
- **代码测试只管正确性**：确定性与状态哈希、场景行为、内容 schema 与引用完整性、运行时不变量（无 NaN、无悬空句柄）、阵营对称性。性能与平衡不写成代码测试，由评估框架负责（ADR 0024）。
- **无头运行器** `runScenario(地图, 种子, 命令序列, tick 数, 探针) → 统计` 由测试与评估框架共用，不为评估另写模拟逻辑。
- 测试直接调用 sim，不经 Worker。
- 浏览器端到端检查由 Playwright 覆盖（[ADR 0041](../adr/0041-governance-and-indexes-v2.md)），包含基础冒烟、HUD/交互模式/小地图/多分辨率防重叠以及 3D↔2D 镜头过渡检查（`e2e/camera-transition.spec.ts` 等）；视觉回归通过 `npm run shots -- <label>` + `npm run shots:diff -- <label> base` 在本地核对逐像素差异，多局重开显存与主观美感仍列为人工验证项。

---

## 11. 工程与防腐化

### 11.1 工具链
TS strict、ESLint、Prettier、Vitest、dependency-cruiser、knip、Playwright（浏览器冒烟与交互，仅 Chromium）、样式检查脚本（`check:styles`）、截图对比脚本（`shots` / `shots:diff`）、棘轮脚本（自写）、gen-index 脚本（自写）、文档检查脚本（自写）。引入新依赖前说明理由；版本优先选择发布满 7 天的版本，不用浮动范围。

### 11.2 CI
`frontend.yml` 三个并行 job（[ADR 0042](../adr/0042-verification-segmentation-parallel-ci.md)），各自 checkout → setup-node（npm 缓存）→ `npm ci` 后只调 npm 脚本，与本地门禁同一份：**static** = `verify:static`（类型检查、lint（含纯度、i18n 字面量）、格式、依赖规则、knip、索引新鲜度、文档检查、`check:styles` 样式检查、棘轮）；**test** = `test`（vitest `unit` + `scenario` 两个 project，全对局/慢测试命名 `*.scenario.test.ts`）；**build** = `verify:build`（构建并校验 `static/` 无差异、包体积 ≤ 32MiB / 4MiB 预警）→ 生成物一致性检查 → Playwright 浏览器端到端检查（`npm run e2e`，含冒烟、HUD/模式/小地图/防重叠及 `camera-transition.spec.ts` 镜头过渡测试，服务真实 `static/` 产物）→ 失败时上传报告。本地 `npm run verify` 通过 `run-parallel.ts` 三路并发执行 `verify:static`、`test`、`verify:build`；lint/format/typecheck 有本地缓存（CI 冷跑）。评估运行器（`eval:perf`/`eval:balance`/`eval:locomotion`）与截图对比（`shots` / `shots:diff`）不进 CI 门槛；`eval/` 下的 `*.scenario.test.ts` 是普通测试，随 `npm run test` 进 CI。插件市场托管的 `verify.yml`（含 `neko-plugin check`）/ `release.yml` 保持模板原样。

### 11.3 防腐化机制
腐化的根源是 AI 追求完成眼前任务，单次合理的改动不断累积。防线设在"累积"这一层：
1. **参考实现**：M2、M3 写成示范代码（movement、pathing、logistics、construction 等）；仓库已有代码是最强的提示词。
2. **棘轮指标**（基线文件 `frontend/ratchet.json` 入库，只许变好）：`asAny`、`tsIgnore`、`tsExpectError`、`eslintDisable` 计数（所有逃生口必须附理由）与 `longFiles` 超长文件数（>800 行计入，(600, 800] 仅警告；测试与 `test-world.ts`、`kernel/testing/` 豁免）。变差即 CI 失败，放宽基线必须在 diff 中显式出现。knip（未使用的导出 / 文件 / 依赖）是另一道独立门禁。
3. **公共接口清单**：`docs/generated/exports.md`（各公共桶的导出名、种类、注释首句）与 `docs/generated/contracts.md`（`Simulation.describe()` 清单：系统、组件写者、消息、通道）自动生成入库；PR 改动接口、kernel、protocol、依赖规则时在 diff 中显形，单独评审（以后配 CODEOWNERS，见 [ADR 0041](../adr/0041-governance-and-indexes-v2.md)）。
4. **场景测试**作为客观验收标准。
5. **先查索引再动手**：AGENTS.md 第一条；PR 模板含"复用了哪些已有抽象，为什么没有复用"。
6. **人工评审聚焦边界**：工具拦得住越界，拦不住"抽象本身错了"。目标是让需要人判断的改动变少且显眼。每个里程碑回顾 ADR，预留重构时间。

---

## 12. 文档体系

| 类别 | 位置 | 读者 | 生命周期 | 保鲜手段 |
|---|---|---|---|---|
| 入口守则 | `AGENTS.md`（其他工具的守则文件只有一行指向它） | 人与 agent，动手前必读 | 长期 | 长度上限（约 150 行），超出拆分为链接 |
| 功能说明 | `features/<x>/README.md` | 改该功能的人与 agent | 长期 | 固定章节检查（check-docs） |
| 设计与总览 | `docs/design/` | 所有人 | `architecture.md` 长期随架构演进；`game_design.md` 冻结为早期讨论归档（无直接约束力，ADR 0064） | 架构与路线图变更更新 `architecture.md`；新玩法拍板进 ADR |
| 架构决策 | `docs/adr/NNNN-*.md`（扁平编号，不按轮次分目录） | 想知道"为什么"的人 | 写好后不改正文；被推翻则新写一篇取代 | 头部元数据：状态、日期、决策者（GitHub ID）、批次、领域；ADR 索引自动生成，按领域分组列出当前有效的 ADR，已取代 / 已废弃单列，附批次时间线；只允许改头部元数据（状态、部分取代、实现，ADR 0044） |
| 生成索引 | `docs/generated/` | agent 查询、评审 | 随代码生成 | 文件头"自动生成，勿手改"；CI diff 为空 |
| 施工计划 | 不进主分支：个人 / agent 草稿放 `.plans/`（gitignore）；共享计划走 GitHub issue | 当次执行者 | 做完即扔 | Markdown 白名单 |

- **Markdown 白名单**：只允许根目录的 `AGENTS.md`、`CLAUDE.md`、`README.md`、`CONTRIBUTING.md`，以及 `docs/{design,adr,generated}/`、`frontend/src/features/*/README.md`、`.github/**/*.md`。其他位置的 `.md`（如 agent 顺手生成的 `PLAN.md`、`NOTES.md`）由 CI 拦截。
- **删除计划前先提炼**：架构与玩法机制决策 → ADR；总览与路线图变化 → `architecture.md`。PR 模板含勾选项。
- **agent 阅读顺序**：`AGENTS.md` → 要改的功能的 `README.md` → `docs/generated/` 相关索引 → 按 ADR 索引查对应 ADR。给 agent 的文档要短、用祈使句、多放链接。
- NEKO 宿主的通用插件文档只放链接，不复制。

### 12.1 初始 ADR 清单
0001 ADR 流程与文档体系 · 0002 插件形态（static 面板 + Python 薄壳，构建产物入库并由 CI 校验） · 0003 技术栈 · 0004 无头模拟核心 + Worker + 命令 / 快照 / 事件协议 · 0005 固定步长 20Hz、变速与暂停 · 0006 确定性 · 0007 功能优先目录与依赖规则（含 `rules/` 例外） · 0008 模块协作（契约组件、单一写者、意图 → 结算、事件规则） · 0009 部分 ECS 的边界 · 0010 地形模型与分区流场 · 0011 弹道与效果组合模型 · 0012 建造即实体 + 建造状态 · 0013 修正值管线 · 0014 数据驱动的边界 · 0015 地图格式契约与版本号 · 0016 多语言策略 · 0017 防腐化机制 · 0018 许可证与依赖许可证

---

## 13. 待定与暂缓
只列尚未决定或暂缓的事项；讨论后已定的事项移入对应 ADR，从本表删除。

| 事项 | 状态 |
|---|---|
| 局外进度与存档位置 | 以后再定。已核实（2026-11-15）：面板 iframe 用相对路径 `/plugin/<id>/ui/` 加载并带 `allow-same-origin`，与插件管理页及所有插件共用插件服务器的源；端口默认 48916，冲突时启动器会换端口（`launcher_core/runtime.py` 的 `_pick_fallback_port`），源随之改变。因此 localStorage / IndexedDB 既与其他插件混用，又可能整体丢失，不能存档。倾向经 Python 薄壳写入插件数据目录（SDK 提供 `data_path` 与 `PluginStore`） |
| 关闭 / 切换面板时 iframe 是否销毁 | 原型不处理；以后做存档时一并解决 |
| 具体规模数值（地图格数、预期单位数） | 随地图设计确定；全局单位按千级以上考虑（设计清单 D16，见 [ADR 0033](../adr/0033-design-checklist-referenced-items.md)），不设上限 |
| 重复代码检测（jscpd）、许可证白名单检查、CODEOWNERS | 出现实际需要时引入 |
| React 组件测试 | 已收口：采用纯 Node `renderToStaticMarkup` + 独立 `.ts` 辅助单测（`*.test.tsx`）与 Playwright E2E 共同保障，禁用 `jsdom` 与 `vi.mock('react')`（[ADR 0065](../adr/0065-third-review-remediation-and-agent-guardrails.md)） |
| 平衡调试工具 | `eval:perf` / `eval:balance` 运行器与 `runScenario` 已就位；交互式调试工具未做 |
| 物流后续：铁路（第二档道路）、线路剪枝与手动关闭、手动指派车辆、突袭怪破坏道路或车辆、多仓库与产地直供、道路同时加速单位移动 | 以后 |
| 物流拓扑的节点集合增量重建：阻挡变化已按敏感集跳过（ADR 0030），节点增减仍整阵营重建 | 以后 |
| 建筑废墟与节点修复：被毁建筑与节点目前不留废墟（据点废墟属占领机制，ADR 0038）；修理类别未实现（可调类别只有建造/生产） | 以后 |
| 车辆生产：每节点车数目前固定写在内容里 | 以后 |
| 道路预览的排队量字段：快照暂无逐链排队量，预览暂以实载量代替 | 以后 |
| PVP 联机（锁步、透视作弊风险）、对称 AI、感染模式 | 可能的方向；做的时候另写 ADR |
| 事件可见性不过滤 | 已知限制（[ADR 0039](../adr/0039-vision-fog-of-war.md)）：事件以 `all` 下发，客户端表现层隐藏；如需按观察者过滤事件再定 |
| 视野重算成本 | 以后；proto_01 实测约占系统时间 9.8%（ADR 0039），更大规模需重测 |
| Rogue 奖励改变规则而不只是数值（奖励 = 给实体加组件或具名行为） | M4 未涉及，顺延；定时需与 ADR 0014 对齐 |
| 通知与事件聚合：事件 → 聚合 → 通知，NEKO 解说读同一份 | 暂缓：当前 `ui/shell-panels.tsx` 的 `ToastsPanel` 已承接命令拒绝（`COMMAND_REJECTED`）与 Worker 致命报错展示，另有集结警告横幅与结束画面，尚无跨源聚合管线需求；引入 NEKO 解说等新消费者时再定 |
| 剧本、教程、地图触发事件：具名代码行为还是受限触发器数据 | 做教程或剧本时定，需与 ADR 0014 对齐 |
| 复现包：构建 ID + 对局启动参数 + 命令日志 + 周期性状态哈希，Worker 崩溃时自动导出；与 PVP 不同步检测共用 | 以后 |
| 热循环禁止分配对象（约定或 lint） | 依据评估框架的性能数据决定 |
| 许可证：维持 MIT 还是改用 copyleft（设计清单 A7 未定，见 [ADR 0033](../adr/0033-design-checklist-referenced-items.md)） | 先维持 MIT（MIT 代码可并入将来的 GPL 版本，反向则需全体贡献者同意）；接受外部贡献前定下 |
| 中立据点（开局无归属、可被双方夺取；玩家可建据点） | 以后；当前版本据点全部开局归敌方（ADR 0038） |
| 机器人攻占据点 | 以后；对拍机器人尚不占点，平衡数据主要量机器人短板（ADR 0038） |
| 局外科技占位 | `MatchSetup.factions[].carryIn.unlocks`/`modifiers` 注入与前后端消费已就位（[ADR 0067](../adr/0067-global-stat-curves-modifier-and-unlock-domains.md)）；局外持久化与前端科技界面待定 |
| 嵌套编组（小队套小队） | 以后；M4 小队是单层（ADR 0034） |
| 延迟效果队列（ADR 0021） | 已实现但尚无生产使用方；首个使用方出现前保留 |
| 平衡：开局 rush 过快（24 机器人约 1 分钟破 hive，eval 数据见 ADR 0037） | M4 用户决定不调数值；M5 数据（ADR 0038）显示据点驻军已让该缺口消失，整体数值仍有意未调 |
| 模组与非程序员编辑数据：JSON / 表格导入 + schema 校验 | 以后 |
| 多地图的资源与代码分包、加载界面 | 以后；包体积上限已有 `check-size`（32 MiB 硬限 / 4 MiB 预警） |
| 团队流程：插件版本号与 changelog、发布节奏、契约改动评审（CODEOWNERS）、翻译贡献 | 以后 |
| NEKO 解说 / 语音 | 事件流已预留，以后接入 |
| 音频管线、3D 美术资源格式（glTF）与插件包体积 | 以后再说（可改键与系统设置在 [ADR 0070](../adr/0070-system-pause-menu-overlay-stack-and-preferences.md) 落地） |

---

## 14. 已知风险
1. **抽象或模块边界划错**：用功能优先布局、单一写者、意图 → 结算缩小影响范围；原型评审后再冻结边界。
2. **kernel 变成大杂烩**：契约组件准入门槛 + kernel 改动视同架构级改动。
3. **确定性被悄悄破坏**：lint 拦全局调用；三类确定性测试拦遍历顺序、浮点累加顺序等隐蔽问题。
4. **性能**：大量单位的流场寻路与局部避让是热点；迎风 Eikonal 流场、SoA、Worker、实例化渲染从第一天就位，其余按实测优化。
5. **Worker 调试成本**：调试面板直接查看 Worker 内实体与各系统耗时。
6. **bitecs 更新慢**：封装在 kernel 内，组件存储本就自行分配，替换范围仅限 kernel。

---

## 附：环境备注
- 插件由 `uv run neko-plugin init frontline_td --type plugin` 创建。
- 在 N.E.K.O 源码仓库的 `plugin/plugins/` 下运行 `neko-plugin check` 时，会误报"插件源码目录没有自己的 git 仓库"：CLI 将内置插件根目录下的插件视为 CI 挂载源码并跳过 git 诊断（`plugin/neko_plugin_cli/commands/release_cmd.py` 的 `_is_builtin_source_plugin_dir`）。插件目录本身是正常的独立仓库。
- 外层 N.E.K.O 仓库的 `.gitignore` 未忽略 `plugin/plugins/frontline_td/`，外层 `git status` 会显示为未跟踪目录。
