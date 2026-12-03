# 0069. 建造生命周期收束、三层视野放置校验、暂停规划缓冲与战毁重建

- 状态：已采纳
- 实现：已实现
- 日期：2026-11-30
- 决策者：wislap
- 批次：玩法深化
- 领域：建造
- 部分取代：0012（建造蓝图支持激活与休眠双向切换；普通直接放置遇单位暂挡时自动落为等待蓝图；战毁普通建筑保留休眠重建残影）
- 部分取代：0029（放置引入三层视野门控、遇单位暂挡自动转为等待蓝图、支持激活与休眠双向切换，以及战毁普通建筑保留休眠重建残影）
- 部分取代：0039（修正客户端绕过迷雾读取全局占地的泄露；`supply_depot` 视野半径由 8 提升至 10 对齐服务半径）
- 部分取代：0038（占领系统补齐开局中立废墟、可配置重建起始血量 `rebuildStartHpBp` 与可选重建成本比例 `rebuildCostBp`）
- 部分取代：0048（暂停态下建造/激活/取消指令进入客户端可撤销编辑的 `usePausePlanStore`，解除暂停时原子确定性刷出）

## 背景

1. **三套割裂机制互相打架**：此前暂停建造依赖只存 32 条、不可编辑撤销、且命令已在 Worker 队列不可撤回的 `pending-placements`；蓝图只有 `BLUEPRINT -> WAITING` 单行道；建筑死亡后普通建筑直接消失丢失防线布局，据点则按固定 10% 血量（80/800 HP）生成重建工地，在占领完成瞬间极易被流弹击碎。
2. **建造合法性与迷雾边界未统一**：此前建造预览与校验读取未按迷雾过滤的全局 `TERRAIN_BLOCKED_LAYER_ID`，导致玩家在全黑未探索迷雾（`vision === 0`）拖动建筑幽灵即可探测矿脉、坡地与敌方建筑占位；同时把"不在矿点"（永久不可能）与"暂被己方小兵挡住 / 暂缺补给或视野"（可排队自愈）混在同一级拦截里，直接点击遇小兵路过即红字拒单。

## 决策

1. **三个正交原语收束整条链路**：
   - **草稿层（仅客户端，仅暂停期间）`usePausePlanStore`（`PausePlanStore`）**：暂停期间玩家发出的放置、激活、休眠、取消/拆除操作不立刻送入 Worker `localQueue`，而是在本地进入支持撤销（`Ctrl+Z`）、拆除工具左键移除、同格取消+替换的规划草稿；无论是快捷键、HUD 还是调速恢复，解除暂停瞬间均按确定性顺序（`Cancel -> Place -> Activate -> Deactivate`，按协议上限 256 句柄分片）原子刷出到 `tick + 2` 并在执行后裁剪。
   - **蓝图层（Sim 内，阵营私有、不阻挡）`Blueprint`**：统一承担手动规划、链式排队与战毁重建残影三项职责。支持 `STATE_BLUEPRINT`（休眠）与 `STATE_WAITING`（已激活等待开工）通过 `ActivateCommand` / `DeactivateCommand` 双向切换，`Blueprint.origin` 区分 `manual (0)` 与 `rebuild (1)`，`Blueprint.waitingReason` 缓存最新阻塞原因。
   - **实体层（Sim 内，占地形）`Structure`**：完整生命周期为 `STATE_SITE -> STATE_OPERATIONAL -> STATE_DEMOLISHING / STATE_RUIN`。
2. **三层放置与视野规则**：
   - **硬禁止（黑雾/硬地形/矿点）**：`unexplored`（存在 `vision === 0` 格）优先级仅次于 `out_of_bounds`，排在 `terrain` / `occupied` / `needs_deposit` 之前，直接与蓝图均禁止，彻底封堵黑雾扫图探矿探敌；不在矿点、斜坡、高度不平、永久占地继续硬禁止。
   - **已探索灰雾（`vision === 1`）与实时视野（`vision === 2`）**：已探索灰雾允许放置与激活蓝图，但直接建造及 `STATE_WAITING` 转工地要求占地至少 1 格处于实时视野（`no_vision`）；`supply_depot` 视野由 8 调至 10 以对齐服务半径；客户端 `makePlacementView` 与 Sim 蓝图放置校验在灰雾格上均只依据己方非拆除中建筑、可见格与 `VisionMemory` 判定占位，绝不读取未可见的全局 `TERRAIN_BLOCKED`，彻底关闭灰雾探测敌建/拆建的通道；直接建造与跨视野边缘等待蓝图的 `waitingReason` 均对灰雾格中的敌军与敌建脱敏为 `no_vision`。
   - **瞬态容错与替换**：普通左键放置若地形、视野、覆盖与禁建区均合法，唯独遇 `units_in_way`，预览以琥珀色提示可点击，并自动落为 `STATE_WAITING`，在单位离开后的下一个 `cycleTicks` 激活周期开工；在己方 `STATE_DEMOLISHING` 建筑上允许提前放置蓝图接替重建。
   - **`Shift + 左键` 默认链式排队**：通过 `PlaceCommand.activate` 直接生成 `STATE_WAITING`，支持一口气顺延铺设 `中继站 -> 补给站 -> 炮塔`。
3. **战毁重建残影（Rebuild Blueprint）**：
   - 可建造、非核心、非 `capture` 建筑在 `SITE` 或 `OPERATIONAL` 状态被摧毁时，释放地形阻挡后在原位为原阵营生成休眠重建蓝图（`STATE_BLUEPRINT`, `origin = rebuild`）；
   - 主动取消（`cancelSite`）、主动拆除（`finishDemolition`）、`STATE_DEMOLISHING` 状态被击毁、核心建筑与 `capture` 建筑**绝不**生成重建蓝图；可建造的 `capture` 建筑若被主动取消或拆除，同样塌缩回阻塞地形的中立 `Ruin`，确保占领点永不丢失；
   - UI 提供低高度暖琥珀半透残影区分与建造栏「重建受损 (N)」一键激活按钮。
4. **占领系统增强**：
   - `MatchSetup` 与 `ConstructionOptions` 支持 `neutralRuins` 开局直接生成无阵营废墟，实现开局中立战略点争夺；
   - `capture` 配置新增 `rebuildStartHpBp`（默认 `5000`，即占领后重建工地以 50% 血量起步并随工程进度升至 100%，不再因 10% 脆皮工地被流弹瞬间打碎）与可选 `rebuildCostBp`（默认 `0`，若未来可建造建筑启用占领可按比例收费防送死白嫖）。

## 放弃的方案

1. **暂停期间放行 Worker 的 `command` 阶段但不步进 tick**：会污染 `ctx.tick` 时间戳与同一 tick 内的多次世界状态变异语义，且 `CancelCommand` 已拆工地/掉落废料堆无法在客户端真撤销，与未来多端锁步互斥。
2. **普通建筑战毁直接生成 `STATE_RUIN` 或无条件自动转 `STATE_WAITING`**：前者把防线残骸变成永久阻挡路障卡死寻路，后者会在敌军拆线时源源不断向炮口送 10% 血量的脆皮工地和建材；休眠残影 + 一键/区域激活最安全且零副作用。

## 后果

- **信息战闭环**：黑雾扫图探矿/探敌与灰雾泄漏全局占位漏洞彻底关闭；同时 `supply_depot` 视野半径提升至 10 格，与其服务半径完全对齐。
- **操作流畅度与零阻塞**：直接放置遇单位暂挡不再红字拒单，而是自动转 `STATE_WAITING`；`Shift+点击` 直接进入链式排队；暂停期间全部建造/激活/休眠/取消操作支持单点撤回与 `Ctrl+Z` 撤销，解除暂停才写入仿真历史。
- **战后恢复与战略夺点**：普通建筑被毁留存琥珀色休眠重建残影，可一键或框选激活；开局中立废墟与占领重建 50% 起始血量（可配成本比例）补齐了战略点争夺体验。
- **兼容性边界**：`StructuresChannel` 新增可选 `waitingReason` 与 `flags` 字段，`Capture` schema 新增可选 `rebuildStartHpBp` / `rebuildCostBp`；`eval/match-smoke` 金哈希因 `supply_depot` 视野与新机制同步更新。

## 相关

- [ADR 0012](0012-construction-as-entity.md)、[ADR 0023](0023-grid-layers-groups-commands-rng-runtime-limits.md)、[ADR 0038](0038-outposts-ruins-capture-exclusion.md)、[ADR 0048](0048-interaction-modes-and-inspector-contract.md)
