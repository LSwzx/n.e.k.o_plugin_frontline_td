# logistics

## 职责
按阵营维护物流网络：拓扑推导（节点、链路、覆盖）、每 tick 意图结算与工地转正、
车辆运力分配、资源运输（外发/回收）、供应状态（能量档位）与检查器。

## 公开接口
- `sim/index.ts`：`createLogisticsModule(db, terrain, opts)`（`starts`、
  可选 `healthBp` / `hasWeapon`）；`unitParts`/`structureParts`/
  `roadSegmentParts`/`exportStoreInit`；`LogisticsModule`（含
  `covered`、`resupplyCovered`、`linkPath`、`pave` 等）。
- `protocol.ts`：三项 `StatDef`——`LogisticsLoad`（`linear`）、
  `SupplyUpkeep`（`hyperbolic`）、`CargoCapacity`（`linear`）（ADR 0067）；
  `SetPrioritiesCommand`、`ConsumeIntent`/`DepositIntent`、unmet 原因码
  （含 `UNMET_INTERCEPTED`）、`LogisticsNetworkChannel`、`SERVICE_LAYER_ID`/
  `ROAD_LAYER_ID`、`LOGISTICS_INSPECTOR_ID` 与检查器契约。
- `content.ts`：货物、store、node 与全局配置 schema（含
  `emptySpeedBp`、`roadLevels`）、`lowestBuildableRoadLevel`。
- `render/`：`logisticsSceneLayers`（ADR 0062 场景层：RoadLayer、
  LogisticsOverlay 渲染覆盖与流量/拦截链路高亮、RoadToolLayer）。
- `ui/`：`logisticsHudPanels`（StockPanel/RoadPanel）、
  `logisticsCanvasIntents`、`logisticsMinimapRasters`、
  `LogisticsSection`（含 `储备直供` 标签与可跳转瓶颈坐标）、道路选路辅助。
- 导出全表见 [exports.md](../../../../docs/generated/exports.md) 与
  [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- `CargoStore`（含 `baseCap0..3`、`syncedEpoch`）、`SiteStore { kind: u16, converted: u8 }`、
  `EnergyLow`/`EnergyEmpty`/`PowerOutModifier`（均走第三段 `mult_bp`，
  `PowerOutModifier` 作用于 `combat/protocol` 的 `FireRate`）：本模块 `claimWriter`。
- `LogisticsNode`、`Interceptor`、`FixedAttach`：spawn 挂载、经
  `ownComponent` 声明归属本模块、无字段写者（写者 `—`，ADR 0047）。
- 网格层：`frontline_td:logistics.road`（全局 u8 道路等级）、
  `frontline_td:logistics.service`（按阵营覆盖位图）。
- 序列化状态：`frontline_td:logistics.state`、`frontline_td:logistics.roads`。

## 不变量
- 经 `onAfterStructural` 钩子与 `logistics.resolve` 按 `syncedEpoch` 和
  `ctx.hasEntityModifier` 无状态同步 `baseCap > 0` 槽位的 `CargoCapacity`
  （工地/回收/路牌免疫）：初生满载槽仅在带 `SLOT_SPAWN_FILLED` 首次同步时
  按新上限填满并清标志，此后运行期严守物理货物守恒——既有 `amt` 仅向下截断至
  `newCap`、不按比例增减，缩容已满时清零陈旧 `since`/`unmet`（ADR 0067）。
- `logistics.resolve` 同步上限后结算 `ConsumeIntent`/`DepositIntent`；工地竣工移除
  `UnderConstruction` 时经 `onAfterStructural` 即时将 `SiteStore` 转为运营 `CargoStore`
  （`resolve` 亦兜底清理）。
- `logistics.allocate` 按周期拍运行：负速率经 `SupplyUpkeep` 双曲曲线缩放后
  结算并清零周期瓶颈与储备标记，再按受 `StatDef.max` 约束的 `LogisticsLoad` 车辆载重执行生命线双遍
  分诊、重叠覆盖主干优先与储备兜底、回收级联及 `mult_bp` 能量修正（ADR 0066/0067）。
- 电量耗尽为硬停止：`emptySpeedBp` 取 `-10000`，第三段乘区归零，`add`/`rate_bp`/`mult_bp`
  任何速度加成都不能复活断电单位；代价是覆盖区外断电的单位无法自行返回补给，需依赖覆盖触及后恢复（低电档仍可爬行，ADR 0068）。
- `LogisticsNode` 的 `connect` 与 `service` 半径严格保持静态，不接入动态修正。
- 每方向付费方为上游节点（外发近端、回收远端）；被拦截截断报告
  `UNMET_INTERCEPTED`；多候选按诊断偏序保留瓶颈与原因。
- `since` 以正值记录首次缺货拍、0 表示无；export 槽也写 unmet 原因码，
  需求与回收分开统计；数量统一用整数 milli。
- 派生拓扑不序列化；阻挡变更或读档恢复后按需重算并回填 `env.topos` 连通网（含节点集合
  变化与读档触发）；链路折线不含跨越悬崖或阻挡的步。
- 道路只改链路有效倍率不改拓扑；`pave` 只升不降并在 `capture_fog` 镜像路层；
  道路工具选择存规范化 `RoadLinkKey`，渲染/下单时再解析为当前下标（ADR 0045）。

## 对应设计
- [ADR 0013](../../../../docs/adr/0013-modifier-pipeline.md)、
  [ADR 0025](../../../../docs/adr/0025-logistics-model.md)、
  [ADR 0030](../../../../docs/adr/0030-logistics-implementation.md)、
  [ADR 0043](../../../../docs/adr/0043-review-remediation.md)、
  [ADR 0045](../../../../docs/adr/0045-second-review-conventions.md)、
  [ADR 0047](../../../../docs/adr/0047-component-ownership-manifest.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0063](../../../../docs/adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)、
  [ADR 0066](../../../../docs/adr/0066-supply-triage-cascading-coverage-and-power-blackout.md)、
  [ADR 0067](../../../../docs/adr/0067-global-stat-curves-modifier-and-unlock-domains.md)、
  [ADR 0068](../../../../docs/adr/0068-energy-blackout-hard-stop-and-stranded-squad-isolation.md)。
- [architecture.md §6.11](../../../../docs/design/architecture.md#611-修正值管线)。
