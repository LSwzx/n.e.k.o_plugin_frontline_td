# 0066. 补给分诊、重叠覆盖级联、断电停火与三层战场归因

- 状态：已采纳
- 实现：已实现
- 日期：2026-11-28
- 决策者：wislap
- 批次：玩法深化
- 领域：物流
- 部分取代：0013（`FireRate` 接入修正值管线，移动与战斗均经 `ctx.stat` 结算修正）
- 部分取代：0025（生命线改为 30% 保底分诊与余量补满两遍分配；重叠服务圈支持全网主干优先与本地储备级联；空电移速改为可配置 10% 应急跛行；新增走廊拦截未满足原因码 `UNMET_INTERCEPTED`）
- 部分取代：0031（战斗开火接入 `FireRate` 修正值管线，非导出生命线空电施加 `PowerOutModifier` 断电停火修正；检视器修正值改为有符号百分比展示）
- 部分取代：0034（小队低电回撤优先选择对本移动类可通行且连通主网或持有本地能量储备的有效覆盖格）

## 背景

既有 M3/M4 物流与战斗基线在高压交战与多站并网场景中暴露出五类体验与机制闭环缺口：

1. **生命线先到先满**：运力吃紧时 `lifeline` 槽位按先来后到一次补满，易使前排单位满电而旁侧零电单元持续哑火停机。
2. **静态单站死绑定**：`topo.attach[cell]` 仅记录唯一最近节点；当近站断线或满载而次近站点连通（或 `station + supply_depot` 混编共有储备）时，出入库无法回退复用。
3. **空电行为两极断裂**：`EnergyLow/EnergyEmpty` 仅查 `Mover`，炮塔 `0` 能量仍能借弹药全速开火；而机器人一旦在补给圈外漏光电量，`−10000 bp` 移速导致原地永久报废。
4. **小队回撤只认有圈**：`nearestCovered` 只查静态覆盖位图 `covered`，会把低电小队引向已断线且空储备的孤立站点或不可通行边缘格。
5. **拦截与储备不透明**：走廊被 `raider` 掐断时，`LogisticsOverlay` 无拦截警示且 `unmet` 误报为“运力不足”，检视器也未标明储备供货与瓶颈位置。

## 决策

### 1. 非导出生命线分级惩罚与 `FireRate` 管线闭环

- **仅作用于非导出生命线能量槽**（`cls === 0 && (flags & SLOT_EXPORT) === 0 && cap > 0`）：天然限定 `robot` 与 `turret`，确保 `main_base`、`power_plant`、车站与工厂绝不误挂停机/减速修正，无电池单位不受影响。
- **两档明确语义（不引入低电射速折半以免 30% 分诊临界震荡）**：
  - `< 30%`（`lowThresholdBp`）：仅向 `Mover` 施加 `EnergyLowModifier`（`lowSpeedBp = -7500`，25% 移速）。
  - `= 0%`（空电）：向 `Mover` 施加可配置 `emptySpeedBp = -9000`（10% 应急跛行，战中必被追歼但战后残兵可爬回补给圈）；同时经由单向依赖（`sim-registry.ts` 注入 `hasWeapon`，`logistics` 严禁 import `combat`）向带武器实体施加 `PowerOutModifier`（作用于 `FireRate`，`−10000 bp` 停火）。
- `combat.fire` 统一通过 `ctx.stat(FireRate, id, 10000)` 判定能否开火并缩放冷却。

### 2. 生命线双遍分诊分配

- 建造、生产、储备继续严格维持既有 FIFO 先到先满；仅 `lifeline` 拆分为两遍、均按当前填充率 `amt / cap` 升序（并列按 `since → id → slot`）：
  1. **急救唤醒**：先将 `< 30%`（`lowThresholdBp`）槽位补至 `30%` 基线（含主干与储备回退）。
  2. **余量补满**：再将未满生命线槽补向 `100%`，并仅在终态统一结算 `unmet` 计数。
- 该设计依靠填充率自然形成跨周期轮转，零新增组件字段与持久化状态。

### 3. 重叠服务圈运行时级联（主干优先、储备兜底）

- `buildFactionTopo` 在每格记录 `multiCovered`（`O(1)` 跳过单站快路径）与 `warehouseReachable`。
- 位于多站重叠覆盖的普通实体按 `(lastMile, node.id)` 排序枚举覆盖节点：出库先对全部覆盖节点走主干向仓库取货，仍有缺口再按序抽取覆盖节点的 `CARGO_RESERVE`（并置位 `CargoStore.flags` 空闲位 `SLOT_FROM_RESERVE`）；入库导出对称级联。
- 多候选仍失败时按诊断价值偏序 `NO_STOCK > INTERCEPTED > NO_CAPACITY > DISCONNECTED` 保留最关键瓶颈原因；周期初清零 `bottleneck` 与 `SLOT_FROM_RESERVE`，多槽建筑保留首个非零瓶颈。

### 4. 小队活电可通行回撤

- 保留均值 `< 30%` 进入、`≥ 80%` 恢复的简洁滞回判定。
- `LogisticsModule` 提供只读查询 `resupplyCovered(ctx, faction, x, y)`，要求覆盖节点具备“拓扑连通仓库（`warehouseReachable`）**或**本地仍有能量储备”且有可用配送条件（不依赖仓库瞬时库存，消除发电周期 2 秒脉冲造成的掉头震荡）。`nearestCovered` 优先选对当前小队移动类可通行且 `resupplyCovered` 的格。

### 5. 三层可读性闭环

- **沙盘层**：`LogisticsOverlay` 读取 `links.intercept[i]`，对被拦截链路渲染琥珀至警戒红渐进高亮。
- **协议与顶栏**：新增 `UNMET_INTERCEPTED`（由精确条件 `red[link] > 0 && linkLeft < payerQ` 触发），在 `StockPanel` 提示清理走廊突袭单位。
- **检视器**：`LogisticsSection` 展示单槽 `储备直供` 标签与可点击跳转的 `瓶颈 (x, y)` 定位按钮；`ModifiersSection` 将 `mul_bp` 渲染为直观有符号百分比（如 `-75%`、`-90%`、`-100%`）。

## 后果

- 炮塔耗尽供电后真实停火，机器人圈外耗尽电量保留缓慢自救路径，双站重叠与混合布防（如 `station + supply_depot`）可自动互补。
- 生命线急救分诊在不增加任何 ECS 存档字段的前提下，缓解运力不足时的两极分化。
- 走廊拦截与储备消耗同时在三维视图、顶栏摘要和检视器打通可解释链路，无需额外聚合警告中心。

## 相关

- [ADR 0013](0013-modifier-pipeline.md)、[ADR 0025](0025-logistics-model.md)、[ADR 0030](0030-logistics-implementation.md)、[ADR 0031](0031-combat-modifiers-inspect.md)、[ADR 0034](0034-squads.md)、[ADR 0047](0047-component-ownership-manifest.md)、[ADR 0065](0065-third-review-remediation-and-agent-guardrails.md)
