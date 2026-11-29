# construction

## 职责
负责建筑与道路工程的放置与生命周期：蓝图预订、放置校验、工地材料需求、
建造/拆除进度、取消退款、废料与废墟实体、`UpgradeLinksCommand` 链路升级项目
与 `RoadSegment` 分段施工，以及开局建筑布置。

## 公开接口
- `sim/index.ts`：`createConstructionModule(db, terrain, logistics, opts)`
  （`opts` 注入 `structureParts`/`starts` 与可选 `segmentParts`/`healthBp`/
  `ruinParts`/`visible`）；`structureStateOf` 读工地/废墟状态；`Structure`/`Core`。
- `protocol.ts`：三项 `StatDef`——`BuildSpeed`（`linear`）、
  `BuildCost`（`hyperbolic`）、`SalvageRate`（`sigmoid`）（ADR 0067）；
  `PlaceCommand`/`ActivateCommand`/`CancelCommand`/`UpgradeLinksCommand`、
  `ConstructionCompleted`（issuer 可见）、`StructuresChannel`（含 `paidCostBp`）/
  `SalvageChannel`/`RoadWorksChannel`、`CONSTRUCTION_INSPECTOR_ID` 与状态码。
- `rules/index.ts`：`checkFootprint`/`checkRange`、`FOOTPRINT_CODES`/
  `RANGE_CODES`、`PlacementView`/`makePlacementView`（幽灵预览与 eval 共用）、
  `classifyCancelSelection`/`demolishRefund` 等纯规则。
- `content.ts`：结构基础字段、`BUILD_CATEGORIES`、
  `STRUCTURE_SILHOUETTES`/`STRUCTURE_GLYPHS`。
- `render/index.ts`：`constructionSceneLayers`（ADR 0062 场景层：Structures、
  结构 HP、RoadWorks、道路段 HP、Ghost 含 `WeaponRange` 缩放、Exclusion）、
  `renderStructureThumbnails`（BuildMenu 离线 3D 缩略图，由 `app/` 注入）。
- `ui/index.tsx`：`createConstructionHudPanels`（ADR 0062：BuildMenu 按解锁过滤并
  经 `BuildCost` 缩放需求、频道引用比对）、`constructionInspectorSubjects`、
  `constructionCanvasIntents`（前置校验 `requiresUnlock`）、
  `constructionMinimapMarks`/`subscribeGhostSync`（未解锁标 `'locked'`）。
- 导出全表见 [exports.md](../../../../docs/generated/exports.md) 与
  [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
- `Structure`（含 `paidCostBp: 'u32'` 锁定拆除返还上限）、`Construction`（以毫工
  累加建造/拆除进度）、`Blueprint`、`Core`（只标在运营建筑上）：本模块 `claimWriter`。
- `Salvage`/`Ruin`/`RoadSegment`：spawn 挂载、经 `ownComponent` 声明归属
  本模块、无字段写者（ADR 0047）。
- kernel 契约 `UnderConstruction` 的写者与 `SubjectTags` 写入方（建筑/蓝图标签与
  `frontline_td:kind.road_segment`）；工地与建成建筑立即 `setBlocked` 占地。
- 序列化状态：`frontline_td:construction.reservations`（按阵营隔离）、
  `frontline_td:construction.road_projects`。

## 不变量
- 所有命令先完整校验再改动，`PlaceCommand` 与蓝图激活边界均重验 `requiresUnlock`
  （未解锁拒绝/阻塞 `locked`）；非法或他阵营句柄跳过，`CancelCommand` 对同 tick 已排队实体跳过。
- 占地校验顺序：边界 → 地形/坡道 → 等高 → 动态占用 → 自身预订 → 需求矿床；
  节点建筑另要求连通己方完工网络。
- 蓝图放置只验占地并写预订，延后 `checkRange` 与重验 `requiresUnlock` 至激活排期；
  占格单位使直接放置拒绝 `units_in_way` 并使激活保持等待（`not_covered`/
  `not_connected`/`hostile_zone`/`occupied`/`reserved`/`units_in_way`/`terrain`/`locked`）。
- 建造/拆除/道路段进度按毫工基准经 `BuildSpeed` 推进，建造受已交付材料封顶；
  工地、道路段（`frontline_td:kind.road_segment`）与 `BuildMenu` 统一以基点比例
  经 `BuildCost` 缩放材料需求，`StructuresChannel.paidCostBp` 同步实付比例给客户端；
  拆除返还按 `paidCostBp` 还原实付额再经 `SalvageRate` 缩放并钳制不超过实付额
  （免费占领重建 `paidCostBp = 0`，封堵折扣与免费重建套利，ADR 0067）。
- 取消工地按已交付量退款、拆除生成废料 export 槽；`salvage`/
  `frontline_td:construction.roadworks` 仅观察者己方可见，`structures` 经注入
  `VisibilityQuery` 过滤（ADR 0039）。
- 带 `capture` 档案的结构死亡生成 `Ruin`（无 `Faction`、占地保持封锁）；敌对
  运营 `exclusion` 结构周围禁建（`hostile_zone`）。
- `UpgradeLinksCommand` 校验等级与己方链路、跳过重复与已达标格并拒绝空批；
  道路项目按上游→下游逐段施工（遇 `upstream` 节点失效触发死节点守卫），完工铺路，
  取消退已交付材料进 `Salvage`（已铺格不回滚），战毁 `RoadSegment` 终止项目且不掉废料。

## 对应设计
- [ADR 0012](../../../../docs/adr/0012-construction-as-entity.md)、
  [ADR 0029](../../../../docs/adr/0029-construction-implementation.md)、
  [ADR 0038](../../../../docs/adr/0038-outposts-ruins-capture-exclusion.md)、
  [ADR 0039](../../../../docs/adr/0039-vision-fog-of-war.md)、
  [ADR 0040](../../../../docs/adr/0040-entity-id-reuse-component-reads.md)、
  [ADR 0047](../../../../docs/adr/0047-component-ownership-manifest.md)、
  [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)、
  [ADR 0063](../../../../docs/adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)、
  [ADR 0067](../../../../docs/adr/0067-global-stat-curves-modifier-and-unlock-domains.md)。
- [architecture.md §6.10](../../../../docs/design/architecture.md#610-建造)。
