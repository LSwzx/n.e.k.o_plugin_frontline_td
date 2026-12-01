# combat

## 职责
负责生命、命中与武器：目标获取与开火、伤害结算、死亡事件与实体
清理。交付方式只有 instant（ADR 0011），不建视线与高度加成。

## 公开接口
- `sim/index.ts`：`createCombatModule()` 返回 `CombatModule`（附加
  公共查询 `nearestHostile`/`inWeaponReach`/`weaponRange`）；导出
  `Health`/`Weapon`、`healthFraction`、`FireRate`（向后兼容再导出）及
  部件工厂 `unitParts`/`structureParts`/`roadSegmentParts`（经 `app/` 注入）。
- `protocol.ts`：六项 `StatDef`——`FireRate`（`linear`）、
  `AttackDamage`（`linear`）、`DamageTaken`（`hyperbolic`）、
  `WeaponShotCost`（`hyperbolic`）、`WeaponRange`（`log`）、
  `MaxHealth`（`linear`）（ADR 0067）；`DamageIntent`/`HealIntent`（`SITE_START_HP_BP`，
  本模块回读）、`CombatShot`/`CombatDied` 事件（`all` 可见）、检查器契约类型。
- `content.ts`：`weaponSchema`（range/damage/cooldown/可选 `cost`，
  loader 换成索引与 milli/tick）。
- `render/`：`combatSceneLayers`（`BeamsLayer`：弹道瞬时线，
  经事件游标消费 `combat.shot`；ADR 0062 场景层注册）。
- `ui/`：`CombatSection`（ADR 0062：检视器共享战斗小节，
  血量/装填/弹药）。导出全表见
  [exports.md](../../../../docs/generated/exports.md) 与
  [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- `Health { hp, max, baseMax, syncedEpoch }`/`Weapon`（本模块写）；
  `Targetable { radius }`（spawn 烘入、归属本模块、无字段写者，ADR 0047）。
- 检查器 `frontline_td:combat`（血量/武器/目标）。

## 不变量
- 经 `onAfterStructural` 钩子与 `combat.fire` 首步按 `Health.syncedEpoch` 和
  `ctx.hasEntityModifier(MaxHealth, eid)` 无状态同步 `Health.max`：存活实体
  按新旧上限比例整数向下取整缩放 `hp` 并保底保留最小存活血量，绝不复活死亡
  实体；同时经 `bindStat` 按 `Health`/`Weapon` 组件作用域过滤阵营归因（ADR 0067）。
- `combat.fire` 查询带 `OPERATIONAL_EXCLUDE`，目标保留优先，否则与
  `nearestHostile`/`inWeaponReach` 共用 `findNearestHostile`
  （距离相同按 id），三处共用 `effectiveWeaponRange`（仅 `baseRange > 0`
  时应用 `WeaponRange` 对数曲线）。分桶网格按阶段保鲜：每 tick 首次在
  `movement` 前查询时懒重建（消除跨 tick 脏读与读档差异），并在
  `combat_intent` 开火前无条件按移动后坐标重建；命中读取字段前仍用
  `ctx.has(...)` 校验回收 ID（ADR 0040 / ADR 0045）。
- 无消耗武器无需 `CargoStore` 即可开火；开火经 `ctx.stat(FireRate)` 判定
  断电停火（`mult_bp` 独立乘区，ADR 0066/0067）与冷却缩放，射程/伤害/
  单发弹药消耗分别经 `WeaponRange`/`AttackDamage`/`WeaponShotCost`
  求值，有消耗武器需单格货槽余额 ≥ 折算成本；开火发出 `DamageIntent`、
  可选 `ConsumeIntent` 与 `CombatShot`。`BeamsLayer` 仅当两端点均在
  观察者视野外时才隐藏弹道（ADR 0039）。
- 伤害按（目标 id，意图顺序）结算，在 `combat.resolve` 对受击目标
  应用 `DamageTaken` 双曲曲线后进入 `applyDamage`；hp 首次 ≤0 发一次
  `CombatDied`。工地按 `SITE_START_HP_BP` 起血，`combat.heal` 在 `capture_fog`
  按 `HealIntent` 增量回血并保留战损差值、绝不复活死亡实体。
- `CombatDied` 在 cleanup 阶段先被 `movement.release_dead` 与
  `construction.free_dead` 读取，本模块 despawn 最后运行（顺序
  由模块注册决定）。
- 无友伤：目标必须 `ctx.isHostile`。

## 对应设计
- [ADR 0011](../../../../docs/adr/0011-projectile-effect-composition.md)、
  [ADR 0031](../../../../docs/adr/0031-combat-modifiers-inspect.md)、
  [ADR 0039](../../../../docs/adr/0039-vision-fog-of-war.md)、
  [ADR 0040](../../../../docs/adr/0040-entity-id-reuse-component-reads.md)、
  [ADR 0045](../../../../docs/adr/0045-second-review-conventions.md)、
  [ADR 0047](../../../../docs/adr/0047-component-ownership-manifest.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0065](../../../../docs/adr/0065-third-review-remediation-and-agent-guardrails.md)、
  [ADR 0066](../../../../docs/adr/0066-supply-triage-cascading-coverage-and-power-blackout.md)、
  [ADR 0067](../../../../docs/adr/0067-global-stat-curves-modifier-and-unlock-domains.md)。
