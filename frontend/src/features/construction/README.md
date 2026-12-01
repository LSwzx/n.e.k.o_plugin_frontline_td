# construction

## 职责
负责建筑与道路工程的放置与生命周期：蓝图预订、放置校验、工地材料需求、
建造/拆除进度、取消退款、废料与废墟实体、`UpgradeLinksCommand` 链路升级项目
与 `RoadSegment` 分段施工，以及开局建筑布置。

## 公开接口
- `sim/index.ts`：`createConstructionModule(db, terrain, logistics, opts)`
  （`opts` 注入 `structureParts`/`starts`/`neutralRuins` 与可选 `segmentParts`/
  `healthBp`/`ruinParts`/`visible`/`explored`/`rememberedOccupied`）；`structureStateOf`；`Structure`/`Core`。
- `protocol.ts`：三项 `StatDef`——`BuildSpeed`、`BuildCost`、`SalvageRate`（ADR 0067）；
  `PlaceCommand`/`ActivateCommand`/`DeactivateCommand`/`CancelCommand`/
  `UpgradeLinksCommand`、`ConstructionCompleted`、`StructuresChannel`（含 `paidCostBp`/
  `waitingReason`/`flags`）、`SalvageChannel`/`RoadWorksChannel` 与等待/状态码。
- `rules/index.ts`：`checkFootprint`/`checkRange`、`FOOTPRINT_CODES`/
  `RANGE_CODES`（含 `unexplored`/`no_vision`）、`makePlacementView`（迷雾安全占位）/
  `hasUnitsInFootprint`/`evaluateFootprintCells`、取消分类与退款规则。
- `content.ts`：结构基础字段、`BUILD_CATEGORIES`、
  `STRUCTURE_SILHOUETTES`/`STRUCTURE_GLYPHS`。
- `render/index.ts`：`constructionSceneLayers`（底座与蓝图同宽、重建蓝图琥珀着色、
  HP、RoadWorks、Ghost 逐格红绿/琥珀预览与暂停草稿高亮）、`renderStructureThumbnails`。
- `ui/index.tsx`：`createConstructionHudPanels`（含一键激活重建蓝图按钮）、
  `constructionInspectorSubjects`、`constructionCanvasIntents`、
  `usePausePlanStore`/`findOverlappingDraftIdForHandle`、`subscribeGhostSync`。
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
- 所有命令先校验再改动：`unexplored`（黑雾）先于地形/矿点硬拒，探索灰雾允许放蓝图，
  直接建造与自动开工需实时视野；灰雾与跨视野等待蓝图均脱敏，不泄露迷雾敌建/敌军。
- `Blueprint` 双向切换激活与休眠并缓存 `waitingReason`；可预订己方拆除中建筑；
  直放遇 `units_in_way` 自动落等待蓝图；普通战毁留重建蓝图，`capture` 取消/战毁均变废墟。
- 暂停期间建造/激活/取消进客户端可撤销的 `usePausePlanStore`，恢复时确定性刷出；
  建造进度受已交付材料封顶并随 `HealIntent` 升至满血，`paidCostBp` 锁定拆除返还上限。
- `capture` 结构战毁生成 `Ruin`；`UpgradeLinksCommand` 逐段铺路并校验上游节点。

## 对应设计
- [ADR 0012](../../../../docs/adr/0012-construction-as-entity.md)、
  [ADR 0038](../../../../docs/adr/0038-outposts-ruins-capture-exclusion.md)、
  [ADR 0039](../../../../docs/adr/0039-vision-fog-of-war.md)、
  [ADR 0047](../../../../docs/adr/0047-component-ownership-manifest.md)、
  [ADR 0067](../../../../docs/adr/0067-global-stat-curves-modifier-and-unlock-domains.md)、
  [ADR 0069](../../../../docs/adr/0069-construction-lifecycle-pause-plan-rebuild-and-capture.md)。
- [architecture.md §6.10](../../../../docs/design/architecture.md#610-建造)。
