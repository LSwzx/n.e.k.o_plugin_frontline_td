# 0067. 全局数值管线、非线性响应曲线、开放标签与阵营修饰/解锁域

- 状态：已采纳
- 实现：已实现
- 日期：2026-11-29
- 决策者：wislap
- 批次：玩法深化
- 领域：架构
- 部分取代：0013（升级二元线性叠加为三段式 `add -> curve(rate_bp) -> BigInt mult_bp` 通用管线与单注册 `defineStat`）
- 部分取代：0014（开放 `ContentId` 原型能力标签与 `requiresUnlock`，以内核单写者 `FactionUnlocks` 域原语替代外部回调/待定解锁口，在不越界脚本化的前提下支撑科技/词条/事件定向作用域）
- 部分取代：0020（建造与生产由每 tick 整拍计数升级为 `1000/tick` milli-work 连续工效累加；占领保留对数拉锯并按 `CaptureSpeed` 缩放）
- 部分取代：0022（`MatchSetup.factions[].carryIn` 扩展 `modifiers` 并打通开局 `unlocks` 与修饰注入）
- 部分取代：0023（内核新增 `SubjectTags` 驻留契约组件、`claimModifierDomain`/`claimUnlockDomain` 单写者域与快照通道）
- 部分取代：0026（内核新增 `ctx.hasEntityModifier`、结构后置钩子 `onAfterStructural`、`bindStat` 组件归因门控与 `FactionModifiersChannel`/`FactionUnlocksChannel` 保留通道）
- 部分取代：0029（`Structure.paidCostBp: 'u32'` 与 `StructuresChannel.paidCostBp` 锁定拆解上限并同步客户端预览，`PlaceCommand` 与蓝图激活增加解锁校验，建造/道路统一按 `BuildCost` 基点缩放）
- 部分取代：0031（修正源从仅实体扩展为实体与阵营双层，检视器按组件相关性归因（`bindStat`）并支持三段式曲线与净倍率汇总，区分 `add`/`rate_bp`/`mult_bp`）
- 部分取代：0035（导演波次上限与喘息间隔接入 `DirectorWaveCap` / `DirectorBreather` 统计量管线）
- 部分取代：0039（视野半径由静态固定值扩展为经 `VisionRange` 对数曲线动态求值）
- 部分取代：0047（内核契约组件清单新增 `SubjectTags`，由内核定义归属并由建造/单位模块写入）
- 部分取代：0066（`PowerOutModifier`、`EnergyLowModifier`、`EnergyEmptyModifier` 迁入第三段独立乘区 `mult_bp`，根除断电被加法攻速稀释漏洞）

## 背景

既有修正值管线（[ADR 0013](0013-modifier-pipeline.md)、[ADR 0031](0031-combat-modifiers-inspect.md)）仅覆盖实体级组件修饰与线性 `add + mul_bp` 二元叠加，在支撑科技树、Rogue 词条、全局事件、开局携带（`carryIn`）与多子系统数值联动时暴露出五类结构性缺口：

1. **线性 `mul_bp` 易失控且独立乘区被稀释**：同一加法百分比池同时承担增益叠乘与硬性惩罚。例如 [ADR 0066](0066-supply-triage-cascading-coverage-and-power-blackout.md) 中的断电停火 `PowerOutModifier`（`-10000 bp`）若与外部高额攻速加成线性求和，仍可继续开火；而移速、冷却、减伤等叠乘缺乏边际递减曲线，极易触及 `0` 或无上限膨胀。
2. **缺少阵营级与定向作用域修饰通道**：仅有挂在实体上的 `ModifierRef` 组件，无法以阵营为粒度按能力标签对某类单位或建筑（如全炮塔、全地面单位、特定原型）施加修饰，也缺少开局 `MatchSetup.factions[].carryIn` 的统一修饰与解锁注入入口（[ADR 0022](0022-match-setup-content-ids-packs.md)）。
3. **缺少实体能力的开放静态标签**：既有的 `requiresUnlock` 与内容能力分类停留在声明期设想（[ADR 0014](0014-data-driven-boundaries.md)），模拟内核没有驻留原型标签的契约组件，导致定向加成要么硬编码种类判断、要么在每个系统自建过滤表。
4. **规则与客户端同构评估、外壳解耦与增量传输缺位**：客户端建造预览、UI 面板与外部控制者需要与模拟层完全一致地求值阵营修饰与内容解锁状态；同时检视器壳层不得硬编码具体功能的统计量单位与正负偏好（[ADR 0019](0019-factions-and-pluggable-modes.md)、[ADR 0062](0062-client-contribution-registry.md)），且大体积阵营修饰/解锁通道不能每 tick 重复触发前端无效重渲染。
5. **受控子系统的数值边界尚未成文锁定**：血量/载重上限在实体出生、修饰增删与结构变更后的同步时机与物理守恒语义（区分初生满格与运行期存量）、建造/生产的连续工效累加与占领对数拉锯、折扣建造下的拆解退款套利、拓扑半径静态锚定，以及主动暂停态下提交命令的锁步队列语义，均需作为全局数值管线落地的刚性不变量一并确立。

## 决策

### 1. 三段式通用数值管线与自描述 `defineStat`

- **唯一真源与幂等定义**：每个统计量 `StatDef` 由所属功能在其 `protocol.ts` 中通过 `defineStat(id, spec?)` 注册。`STAT_REGISTRY` 对规范化字段完全等价的重复注册幂等返回既有 `StatDef`，对任意字段冲突立即抛出异常，保证 `core`、模拟系统与客户端 UI 读取同一份定义。
- **自描述展示元数据与壳层解耦**：`StatDef` 携带可选展示元数据 `lowerIsBetter`（默认 `false`）与 `displayUnit`（`'raw' | 'milli' | 'bp' | 'per_tick' | 'ticks'`）。`core/stats` 统一提供单项格式化与三段式净效应汇总辅助，使 `src/ui/` 壳层（如检视器）无需硬编码任何功能或玩法统计量表即可完成单位换算与正负增益着色（维护 [ADR 0019](0019-factions-and-pluggable-modes.md)、[ADR 0062](0062-client-contribution-registry.md) 壳层解耦）。
- **三段式叠加顺序**：废弃既有单一 `mul_bp` 操作，将 `ModifierOp` 定义为 `'add' | 'rate_bp' | 'mult_bp'`。`evaluateStat` 对任意实体或阵营查询严格执行四步求值：
  1. **基础加值段**：对基础值与全部 `add` 项求和；
  2. **曲线响应段**：汇总实体与匹配阵营域的 `rate_bp` 之和，送入该 `StatDef` 唯一绑定的 `CurveSpec` 求解乘区基点或偏移量；
  3. **独立乘区段**：对 `mult_bp` 项执行精确可交换的 `BigInt` 累乘（任意因子 $\le -10000\text{ bp}$ 时结果直接归零），保证跨平台与数组顺序无关的严格确定性；
  4. **夹紧与量化段**：按 `[stat.min, stat.max]` 夹紧并执行 `stat.quantize`（`'none' | 'floor' | 'round' | 'ceil'`），同时规范化 `-0` 为 `0`；当 `mult_bp` 全为 `0` 时 `evaluateStat` 与空乘区列表走同一计算路径，确保结果位级一致且非有限输入被安全夹紧。
- **统一整数口径、`StatDef.max` 与 SoA 位宽对齐**：
  - **`MoveSpeed` 统一为整数 milli-cells/s**：`MoveSpeed` 以 `1000 = 1 cell/s`（`displayUnit: 'milli'`）定标，受地形单格单步安全上限 `max: 20_000`（即 20Hz 下每 tick 最多 1 格）约束，使 `op: 'add'` 可直接使用全整数线协议与 ECS `{ value: i32 }` 修饰而无需浮点加法。
  - **显式 `StatDef.max` 上限**：`CargoCapacity`（`CargoStore` `i32`）、`MaxHealth`（`Health` `i32`）、`LogisticsLoad` 以及 `combat`、`construction`、`production`、`capture`、`assault` 各 `StatDef` 均声明与对应 SoA `i32`/`u32` 字段位宽及物理上限匹配的显式 `max`，彻底阻断溢出与非有限值扩散。
- **顺序无关的 `BigInt` 汇总与能源乘区隔离**：`snapshotFactionStat`、内核 `computeStatBucket` 与 `evalEntityStat` 对 `add` 和 `rate_bp` 统一采用 `BigInt` 累加并在转换回 `number` 时夹紧至安全整数区间，消除 `Map` 插入序与大数累加顺序差异；[ADR 0066](0066-supply-triage-cascading-coverage-and-power-blackout.md) 中的 `PowerOutModifier`、`EnergyLowModifier`、`EnergyEmptyModifier` 全部由线性百分比迁入第三段独立乘区 `'mult_bp'`，`PowerOutModifier` 在独立乘区直接令射速归零，彻底根除被高额 `rate_bp` 攻速加成稀释的漏洞。

### 2. 确定性定点非线性响应曲线（无超越函数与幂运算）

- **纯整数定点超越函数近似**：在 `core/int.ts` 提供纯整数定点区间规约与级数近似（`lnMilliBig` / `expMicro`，内部采用 `BigInt` 防止大倍率溢出）。`core/`、`kernel/` 与模拟纯度区严禁调用 `Math.exp`、`Math.log`、`Math.tanh` 与 `**`（[ADR 0006](0006-determinism.md)）。
- **曲线族与双模式**：`CurveSpec` 支持 `'linear'`、`'hyperbolic'`、`'log'`、`'sigmoid'`、`'tanh'` 五种曲线族，并提供两种组合模式 `CurveMode`：
  - **`'mul'` 模式（适用于 `Base > 0` 的倍率型属性）**：正 `rate_bp` 在基点之上叠加非负增益；对非线性曲线，负 `rate_bp` 采用**倒数对称**，使倍率恒落于 `(0, 1.0x]`、无除零奇点（pole-free）且全区间严格单调；`'linear'` 钳制非负。
  - **`'offset'` 模式（适用于 `Base = 0` 的偏移型属性）**：直接向加值段结果叠加关于 `0` 反对称的有符号偏移。

### 3. 开放 `ContentId` 原型标签、`SubjectTags` 驻留与缓存快路径

- **开放 `ContentId` 标签与 `requiresUnlock`**：单位与建筑内容 schema 开放可选 `tags: ContentId[]` 与 `requiresUnlock: ContentId`（`ContentId` 长度上限锁定为 `128` 字符）。内容加载与解析阶段自动派生规范化能力标签（单位类/移动类/建筑分类/道路段 `frontline_td:kind.road_segment`/条件角色标签）并合并作者显式标签（去重后升序排序）。
- **不越界脚本化（[ADR 0014](0014-data-driven-boundaries.md)）**：`tags` 与 `requiresUnlock` 仅作为静态 `ContentId` 全包含过滤条件（`matchesSubjectTags`）与开局/局内解锁键，不在数据层引入布尔表达式、DSL 或脚本求值；模拟系统仍禁止直接判断具体原型 ID，科技、词条与事件通过能力标签对能力子集生效。
- **内核 `SubjectTags` 契约组件、桶缓存与快路径**：
  - 内核定义契约组件 `SubjectTags`（按 [ADR 0047](0047-component-ownership-manifest.md) 登记于 `KERNEL_COMPONENTS` 与清单，并由 `claimWriter` 强制守卫禁止功能模块篡改 `Faction`/`InWorld`/`SubjectTags`），由 `ctx.internTags(tags)` 将排序去重后的标签集驻留为唯一 `u16` 整数（`0` 代表空集）。
  - 内核按 `(faction, tagSet, stat)` 维护 `statBucketCache` 桶缓存，经 `BigInt` 顺序无关累加汇总阵营域 `add`/`rate_bp` 贡献（与 `snapshotFactionStat` 严格一致），使热路径 `ctx.stat(stat, id, base)` 以 $O(1)$ 查表求值；缓存仅在修饰域写入实际产生变更、触发 `modifierEpoch` 递增时清空（空操作写入不推进 epoch）。
  - 内核维护每统计量的活跃实体级修饰计数 `activeEntityModCounts`（随 `applyStructural` 增删与读档重算同步）及 `structuralRevision`；当某统计量不存在实体级修饰时，`ctx.stat` 与 `ctx.hasEntityModifier` 走 $O(1)$ 快路径跳过逐实体成分扫描。

### 4. 单写者修饰/解锁域、组件归因与 epoch 差量快照通道

- **单写者域原语与清单可审计**：内核在 `ModuleBuilder` 开放对称原语 `claimModifierDomain(id)` 与 `claimUnlockDomain(id)`，强制每个域 ID 全局仅能有一个写者；域写者在内容与数值完全未变化时执行无操作（no-op）守卫，避免空刷 `modifierEpoch`/`unlockEpoch`；`Simulation.describeManifest()` 与 `tooling/gen-index.ts` 在 `docs/generated/contracts.md` 中同步输出各模块的「修饰域」与「解锁域」。
- **内置 `carry_in` 域与 `MatchSetup` 扩展**：内核保留内置域 `'frontline_td:kernel.carry_in'`。`MatchSetup.factions[].carryIn` 在既有 `unlocks` 基础上扩展可选 `modifiers`，由 `resolveSetup` 校验所有 `stat` 已注册后在模拟初始化时注入 `carry_in` 解锁域与修饰域（[ADR 0022](0022-match-setup-content-ids-packs.md)）。
- **组件相关性门控的合并归因（`bindStat`）**：`SimBuilder.bindStat(stat, applicability)` 为统计量绑定实体组件相关性谓词（未绑定谓词的统计量保持默认适用）。`ctx.modifiersOf(id)` 与 `Simulation.inspect` 返回实体级（`scope: 'entity'`）与命中当前实体且满足 `bindStat` 相关性判定的阵营域（`scope: 'faction'`）合并视图，按规范序输出并显式携带 `op`，防止无相关组件实体展示无关阵营修饰（例如无武器单位不归因 `FireRate`/`WeaponRange`）。
- **每观察者 epoch 门控差量通道与迷雾隔离**：内核保留内置只读通道 `FactionModifiersChannel`（`frontline_td:kernel.faction_modifiers`）与 `FactionUnlocksChannel`（`frontline_td:kernel.faction_unlocks`），禁止功能模块自行声明占用。`snapshotFor(observer)` 维护**每观察者独立 epoch（per-observer epoch）**缓存（观察者可见本阵营全部修饰与他方 `visibility: 'all'` 修饰，全知观察者可见全部）：全局 `modifierEpoch`/`unlockEpoch` 推进时，仅当观察者过滤后的载荷与上次缓存存在结构差异才递增该观察者通道 `epoch` 并生成新快照，否则保持原 `observerEpoch` 与 `===` 引用不变，彻底防止他方 `visibility: 'faction'` 修饰或隐蔽解锁经由全局 epoch 递增泄露战争迷雾信息。在传输层（`worker-handler` 与 `SimClient`），首帧之后当对应通道 `epoch` 未发生变化时省略这两个通道载荷，由客户端沿用上一帧通道对象以保持引用恒等性（`restart` 时重置状态重发全量）。客户端 UI 与外部控制者直接消费通道与 `core/stats.ts` 同一套纯评估函数，保证同构一致。
- **完整序列化与严格读档校验**：`serializeState` / `restoreState` 按确定性排序序列化并恢复 `tagSets`、`modifierEpoch`、`unlockEpoch`、`modifierDomains` 与 `unlockDomains`，读档时严格校验 `tick`（非负安全整数）、epochs（`modifierEpoch <= 0xfffffffe`、`unlockEpoch` 非负安全整数）、`generations`（长度等于 `maxId + 1` 且全为 `u32`，写入前先自动扩容 `i.generations` 避免高实体数截断）、`tagSets`（长度 `1..65536`、`tagSets[0] === []`、非空且严格升序去重的合法 `ContentId` 且在世实体 `SubjectTags.id < tagSets.length`）以及所有修饰/解锁域（`domain` 一致性、已注册域/阵营/`stat`、合法 `ContentId` 与安全整数值、规范排序并裁剪空阵营条目），随后重算 `activeEntityModCounts` 与清零 `statBucketCache`。

### 5. 受控子系统不变量

- **`onAfterStructural`、`syncedEpoch`、即时 `SiteStore` 转换与无状态上限同步**：
  - 内核提供 `SimBuilder.onAfterStructural` 钩子，紧随 `applyStructural` 在建局初始化与每 tick 末运行（钩子内禁止触发新的结构变更、域写入或事件发射，保证派生组件上限与状态转换在实体出生、修饰增删或结构变更后立即与管线对齐；读档恢复不重复触发）。物流模块借此在工地移除 `UnderConstruction` 时立即完成 `SiteStore` → 运营 `CargoStore` 转换并同步 `CargoCapacity`，消除竣工当拍与下拍 `logistics.resolve` 之间的空窗。
  - `Health`（`syncedEpoch: 'u32'`）与 `CargoStore`（`syncedEpoch: 'u32'`）将上次同步的 `modifierEpoch() + 1` 保存在 ECS 组件字段中，**禁止**在模块闭包中缓存 `lastSyncedEpoch` 或句柄集合；实体携带对应属性的实体级修饰（`ctx.hasEntityModifier` 为真）时绕过 epoch 缓存并置 `syncedEpoch = 0`，确保实体修饰增删与读档恢复完全确定性一致。
  - **`MaxHealth` 精确整数比例缩放**：当 `MaxHealth` 动态变化时，严格按 `oldHp > 0 ? clamp(floor(oldHp * newMax / oldMax), 1, newMax) : oldHp` 执行整数比例缩放——存活实体至少保留 `1`，死亡实体（`oldHp <= 0`）绝不复活。
  - **`CargoStore` 初生满格 vs 运行期货物守恒**：初生自带满仓语义的槽位标记 `SLOT_SPAWN_FILLED`，仅在首次同步时按新计算出的 `newCap` 一次性填满并立即清除该标记；此后运行期无论 `CargoCapacity` 扩容或缩容，均严格遵守物理货物守恒——既有 `amt` 仅在超出 `newCap` 时向下截断（`min(amt, newCap)`），绝不凭空增殖或按比例缩放存量；缩容后若既有存量已满足新上限（`amt >= newCap`），同步清空 `since` 与 `unmet` 状态，防止满仓后仍残留陈旧缺货标记。
- **建造/生产 `1000/tick` 毫工累加与占领对数拉锯**：`construction` 与 `production` 统一以每 tick `1000` 毫工（milli-work）为基准累加进度，使非整倍速率修饰（`BuildSpeed`、`ProductionSpeed`）能平滑且确定性地反映在耗时上；`capture` 保持既有的每 tick 对数 `SINGLE_RATE` 拉锯机制，仅将各阵营占领速率按匹配废墟 `kind.tags` 经 `CaptureSpeed` 缩放。
- **`BuildCost` 统一基点口径、`StructuresChannel.paidCostBp` 同步与解锁重验**：工地建造、道路段（标签 `frontline_td:kind.road_segment`）与客户端 `BuildMenu` 统一以 `base = 10000` 求值 `BuildCost` 并按基点比例缩放材料需求；`Structure.paidCostBp: 'u32'` 记录实际建造比例并通过 `StructuresChannel.paidCostBp` 同步给客户端，使拆除返还（服务端 `Salvage` 与客户端 `demolishRefund` 预览）均先按 `paidCostBp` 还原实付材料上限，再经 `SalvageRate` 缩放并硬性钳制不超过实付额（免费占领废墟重建 `paidCostBp = 0`，彻底封堵折扣建造或免费重建后拆解套利）。已放置或排队激活的蓝图在激活边界重验 `requiresUnlock`；`ProductionInspection` 增加 `'locked'` 状态显式汇报未解锁产线；道路段施工遇到 `upstream` 节点失效时执行死节点守卫。
- **拓扑几何半径保持静态**：建筑 `footprint`、敌方禁建 `exclusion` 半径以及物流节点 `connect` / `service` 拓扑半径均维持静态内容参数、不接入动态修饰管线，保障寻路阻挡网格、禁建边界与物流拓扑缓存的局部增量假设不被破坏（[ADR 0010](0010-terrain-model-sector-flowfields.md)、[ADR 0025](0025-logistics-model.md)、[ADR 0038](0038-outposts-ruins-capture-exclusion.md)）。
- **主动暂停（Active Pause）锁步命令队列约定**：`speedIndex = 0` 为客户端/运行时局部暂停态；主动暂停期间提交的命令留在命令队列中等待恢复后的 `tick + 1` 边界执行，**严禁**在暂停态直接突变模拟状态，也不得因提交命令而强制解除暂停（对齐 [ADR 0005](0005-fixed-timestep-speed-pause.md) 与 [ADR 0065](0065-third-review-remediation-and-agent-guardrails.md)）。

## 放弃的方案

1. **采用宿主浮点 `Math.log` / `Math.exp` / `Math.tanh` 计算非线性曲线**：不同引擎、CPU 架构与运行时版本的超越函数存在末位舍入差异，直接破坏 [ADR 0006](0006-determinism.md) 跨平台确定性，因此改用纯整数定点区间规约与级数近似。
2. **局中 `CargoCapacity` 变动时按比例缩放运行期 `CargoStore.amt`**：扩容会凭空制造弹药/能量、缩容会破坏已送达货物的物理守恒语义，因此仅保留出生首拍的 `SLOT_SPAWN_FILLED` 一次性初始化语义，运行期严格保留既有存量并仅做上限截断。
3. **在 `ui/inspector` 壳层硬编码各统计量的正负偏好与显示单位表**：将具体功能与玩法模式的统计量知识泄漏进通用 UI 壳层，违反 [ADR 0019](0019-factions-and-pluggable-modes.md) 与 [ADR 0062](0062-client-contribution-registry.md) 的依赖与可插拔边界，因此改由 `StatDef` 自带元数据并收口到 `core/stats` 汇总辅助。

## 后果

- 全游戏数值（移动、战斗、建造、生产、占领、后勤、视野、导演、开局配置与客户端预览）统一收口至单一确定性三段式管线，具备非线性收敛特性、抗稀释独立乘区、壳层无感知展示与全端同构可解释性。
- 开放 `ContentId` 能力标签与单写者修饰/解锁域为后续科技、词条、局外携带与事件系统提供了无脚本化、低耦合的扩展平面。
- `SubjectTags` 驻留、`(faction, tagSet, stat)` 桶缓存、`activeEntityModCounts` 快路径、`modifierEpoch` 惰性上限同步与传输层 epoch 差量把全局修饰与解锁对模拟热路径和前端渲染的性能影响收窄在常量级开销内；同时通过 `paidCostBp`、静态拓扑半径与锁步暂停规则锁死了经济套利与非确定性风险。
- 代价：内核引入了域映射表、`tagSets`、`BigInt` 第三段乘区计算与 `onAfterStructural`/`bindStat` 生命周期钩子，存档结构随之扩展；相关不变量由 `core/`、`kernel/`、子系统场景测试与契约清单生成门禁持续守护。

## 相关

- [architecture.md §6.3、§6.10、§6.11、§7](../design/architecture.md)
- [ADR 0005](0005-fixed-timestep-speed-pause.md)、[ADR 0006](0006-determinism.md)、[ADR 0010](0010-terrain-model-sector-flowfields.md)、[ADR 0013](0013-modifier-pipeline.md)、[ADR 0014](0014-data-driven-boundaries.md)、[ADR 0019](0019-factions-and-pluggable-modes.md)、[ADR 0020](0020-numeric-time-capacity-conventions.md)、[ADR 0022](0022-match-setup-content-ids-packs.md)、[ADR 0023](0023-grid-layers-groups-commands-rng-runtime-limits.md)、[ADR 0025](0025-logistics-model.md)、[ADR 0026](0026-kernel-implementation-conventions.md)、[ADR 0029](0029-construction-implementation.md)、[ADR 0031](0031-combat-modifiers-inspect.md)、[ADR 0035](0035-assault-mode-director-victory.md)、[ADR 0038](0038-outposts-ruins-capture-exclusion.md)、[ADR 0039](0039-vision-fog-of-war.md)、[ADR 0047](0047-component-ownership-manifest.md)、[ADR 0062](0062-client-contribution-registry.md)、[ADR 0065](0065-third-review-remediation-and-agent-guardrails.md)、[ADR 0066](0066-supply-triage-cascading-coverage-and-power-blackout.md)
