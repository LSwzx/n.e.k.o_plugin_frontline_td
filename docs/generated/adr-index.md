<!-- 自动生成，勿手改：npm run gen:index -->

# ADR 索引

## 当前有效（按领域）

### 工程
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0001](../adr/0001-adr-process-and-docs.md) | ADR 流程与文档体系 | 已采纳；部分被 0041 取代（ADR 头部字段：新增可选的"部分取代"行）、部分被 0044 取代（ADR 头部字段：新增必填"实现"行，与"状态""部分取代"同属可更新的元数据）、部分被 0046 取代（ADR 领域取值"补给"改名为"物流"）、部分被 0064 取代（`docs/design/game_design.md` 冻结为无直接约束力的早期概念讨论归档，不再作为现行玩法规范；同时正式移除未启用的 `docs/guides/` 白名单） | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0002](../adr/0002-plugin-form-static-panel.md) | 插件形态：static 面板 + Python 薄壳 | 已采纳；部分被 0032 取代（启动时主动请求显示模式） | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0003](../adr/0003-tech-stack.md) | 技术栈 | 已采纳；部分被 0063 取代（新增运行时依赖 `@react-three/postprocessing`、`postprocessing`、`n8ao`） | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0017](../adr/0017-anti-decay-mechanisms.md) | 防腐化机制 | 已采纳；部分被 0041 取代（棘轮的超长文件阈值、公共接口清单的形式）、部分被 0042 取代（CI 管道固定顺序：改为 verify:static → test → verify:build 三段、三个并行 job）、部分被 0065 取代（棘轮指标新增 `viMockReact: 0`，强制禁止 `vi.mock('react')` 手写 Hook 替身） | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0018](../adr/0018-licenses.md) | 许可证与依赖许可证 | 已采纳；部分被 0063 取代（补记三个后期处理依赖的许可证核查：MIT / Zlib / ISC） | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0024](../adr/0024-evaluation-framework.md) | 评估框架：性能基线与数值平衡 | 已采纳 | 部分（eval 尚无独立数值平衡计算工具） | wislap | M1 前置 | 2026-11-15 |
| [0032](../adr/0032-host-display-autopause.md) | 宿主显示模式与自动暂停 | 已采纳 | 已实现 | wislap | M3 跨模块参考实现 | 2026-11-17 |
| [0033](../adr/0033-design-checklist-referenced-items.md) | 《设计决策清单 v2》被引用条目 | 已采纳 | 已实现 | wislap | M3 跨模块参考实现 | 2026-11-17 |
| [0037](../adr/0037-eval-bots-balance-runner.md) | 策略机器人与对拍 | 已采纳；部分被 0042 取代（确定性测试重命名为 eval/determinism.scenario.test.ts 并共享对局运行） | 已实现 | wislap | M4 MVP 收尾 | 2026-11-17 |
| [0040](../adr/0040-entity-id-reuse-component-reads.md) | 实体 ID 复用与组件数组读取 | 已采纳 | 已实现 | wislap | M5 | 2026-11-18 |
| [0041](../adr/0041-governance-and-indexes-v2.md) | 门禁与索引 v2 | 已采纳；部分被 0042 取代（CI 单一顺序 job 描述改为并行 job；整局冒烟重命名为 eval/match-smoke.scenario.test.ts）、部分被 0065 取代（补齐客户端 UI 与纯 Node 测试防线，收口“React 组件测试仍缺”未覆盖项） | 已实现 | wislap | 治理 | 2026-11-18 |
| [0042](../adr/0042-verification-segmentation-parallel-ci.md) | 验证分段与 CI 并行 | 已采纳；部分被 0063 取代（`verify:static` 新增 `check:styles` 并与 `verify` 一并改为 `run-parallel.ts` 并发执行） | 已实现 | wislap | 治理 | 2026-11-18 |
| [0043](../adr/0043-review-remediation.md) | 评审整改约定 | 已采纳；部分被 0065 取代（Worker 崩溃路径升级为 `ErrorBoundary` + `ToastStack` `runtime.restart` 重建失效 Worker 与 WebGL 上下文丢失 `<Canvas>` 重挂恢复；`sim-order.test.ts` 扩展为 4 组全量依赖序断言） | 已实现 | wislap | 治理 | 2026-11-18 |
| [0044](../adr/0044-adr-implementation-field.md) | ADR 实现状态字段 | 已采纳 | 已实现 | wislap | 治理 | 2026-11-18 |
| [0046](../adr/0046-doc-consistency-conventions.md) | 文档一致性约定 | 已采纳 | 已实现 | wislap | 治理 | 2026-11-20 |
| [0061](../adr/0061-doc-abstraction-and-tuning-records.md) | 文档抽象层级与调参记录约定 | 已采纳 | 已实现 | wislap | 治理 | 2026-11-22 |
| [0062](../adr/0062-client-contribution-registry.md) | 客户端贡献点注册：场景层、HUD 面板、检视器与小地图由功能声明、app 装配 | 已采纳；部分被 0063 取代（落地契约校正：`{ ctx }` 包装属性、`ui/inspector` 的 `InspectorSubjectDef`、`ui/minimap` 的 `MinimapRasterDef`/`MinimapMarkDef`、第 5 类 `CanvasIntentHandlerDef` 与 4 段 `SCENE_ORDER`） | 已实现 | wislap | 前端重构 P3 | 2026-11-24 |
| [0064](../adr/0064-downgrade-game-design-doc-to-historical-draft.md) | 将 `game_design.md` 降级为无约束力的早期概念讨论归档 | 已采纳 | 已实现 | wislap | 文档治理收口 | 2026-11-28 |
| [0065](../adr/0065-third-review-remediation-and-agent-guardrails.md) | 第三轮外部评审整改与 Agent 防误判护栏 | 已采纳 | 已实现 | wislap | 治理 | 2026-11-28 |

### 架构
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0004](../adr/0004-headless-sim-worker-protocol.md) | 无头模拟核心、Worker 与命令 / 快照 / 事件协议 | 已采纳 | 部分（事件流以 all 下发未按观察者过滤；摘要通道每步重发未做差量；全局阻挡与道路网格层未按迷雾裁剪） | wislap | M0 架构基线 | 2026-11-14 |
| [0007](../adr/0007-feature-first-layout-dependency-rules.md) | 功能优先目录与依赖规则 | 已采纳；部分被 0062 取代（新增 shell-not-to-features 禁止客户端壳层引用 features/*）、部分被 0063 取代（新增 `ui-not-to-render`、`no-cross-feature-render`、`no-three-reachable-outside-render` 依赖门禁，并纳管 `src/dev/`） | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0008](../adr/0008-module-collaboration.md) | 模块协作模式 | 已采纳 | 部分（伤害管线已接入修正值与抗性曲线阶段，护盾阶段未做；格子占用走同步 setBlocked 而非意图结算） | wislap | M0 架构基线 | 2026-11-14 |
| [0009](../adr/0009-partial-ecs-boundary.md) | 部分 ECS 的边界 | 已采纳 | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0014](../adr/0014-data-driven-boundaries.md) | 数据驱动的边界 | 已采纳；部分被 0067 取代（开放 `ContentId` 原型能力标签与 `requiresUnlock`，以内核单写者 `FactionUnlocks` 域原语替代外部回调/待定解锁口，在不越界脚本化的前提下支撑科技/词条/事件定向作用域） | 部分（占领模块写入局内解锁与小队读取尚未接入；开放能力标签、requiresUnlock、carryIn.unlocks 与解锁域及建造/生产/UI 消费已实现） | wislap | M0 架构基线 | 2026-11-14 |
| [0019](../adr/0019-factions-and-pluggable-modes.md) | 阵营模型与玩法可插拔 | 已采纳；部分被 0038 取代（归属变更方式：占领后新建实体，不改写 Faction） | 已实现 | wislap | M1 前置 | 2026-11-15 |
| [0023](../adr/0023-grid-layers-groups-commands-rng-runtime-limits.md) | 网格图层、编组、命令 schema、RNG 登记与运行时限制 | 已采纳；部分被 0034 取代（编组可嵌套：小队为单层，嵌套编组不做）、部分被 0067 取代（内核新增 `SubjectTags` 驻留契约组件、`claimModifierDomain`/`claimUnlockDomain` 单写者域与快照通道） | 部分（经济收入来源注册接口与局外进度前端占位；MatchSetup 开局修正值与解锁已实现） | wislap | M1 前置 | 2026-11-15 |
| [0045](../adr/0045-second-review-conventions.md) | 第二轮评审整改约定 | 已采纳；部分被 0065 取代（`combat` 空间分桶由跨 tick 复用升级为同 tick 阶段保鲜惰性重建与 `combat_intent` 刷新并统一 `findNearestHostile`；补充 Worker 崩溃后可恢复路径） | 已实现 | wislap | 治理 | 2026-11-20 |
| [0047](../adr/0047-component-ownership-manifest.md) | 组件归属声明与契约清单 | 已采纳；部分被 0067 取代（内核契约组件清单新增 `SubjectTags`，由内核定义归属并由建造/单位模块写入） | 已实现 | wislap | 治理 | 2026-11-20 |
| [0067](../adr/0067-global-stat-curves-modifier-and-unlock-domains.md) | 全局数值管线、非线性响应曲线、开放标签与阵营修饰/解锁域 | 已采纳 | 已实现 | wislap | 玩法深化 | 2026-11-29 |

### 模拟
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0005](../adr/0005-fixed-timestep-speed-pause.md) | 固定步长 20Hz、变速与暂停 | 已采纳 | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0006](../adr/0006-determinism.md) | 确定性 | 已采纳 | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0013](../adr/0013-modifier-pipeline.md) | 修正值管线 | 已采纳；部分被 0066 取代（`FireRate` 接入修正值管线，移动与战斗均经 `ctx.stat` 结算修正）、部分被 0067 取代（升级二元线性叠加为三段式 `add -> curve(rate_bp) -> BigInt mult_bp` 通用管线与单注册 `defineStat`） | 已实现（已在 ADR 0067 升级为三段式全局数值管线，覆盖全部战斗/移动/物流/建造/生产/占领/视野/导演统计量） | wislap | M0 架构基线 | 2026-11-14 |
| [0020](../adr/0020-numeric-time-capacity-conventions.md) | 数值、时间与容量约定 | 已采纳；部分被 0067 取代（建造与生产由每 tick 整拍计数升级为 `1000/tick` milli-work 连续工效累加；占领保留对数拉锯并按 `CaptureSpeed` 缩放） | 部分（地图未提供初始实体容量提示值，固定从默认容量扩容；建筑库存速率按物流周期而非每 tick 换算） | wislap | M1 前置 | 2026-11-15 |
| [0021](../adr/0021-scheduled-effects-entity-relations.md) | 延迟效果与实体关系 | 已采纳；部分被 0043 取代（容纳关系的 ContainedIn 契约组件设计） | 已实现（调度队列已实现，尚无生产使用方） | wislap | M1 前置 | 2026-11-15 |
| [0026](../adr/0026-kernel-implementation-conventions.md) | 模拟内核的实现约定 | 已采纳；部分被 0043 取代（契约组件清单中的 ContainedIn）、部分被 0047 取代（组件归属不再只由 claimWriter 表达：新增 ownComponent，声明 spawn 即挂但无字段写者的组件）、部分被 0067 取代（内核新增 `ctx.hasEntityModifier`、结构后置钩子 `onAfterStructural`、`bindStat` 组件归因门控与 `FactionModifiersChannel`/`FactionUnlocksChannel` 保留通道） | 已实现 | wislap | M1 模拟核心 | 2026-11-15 |
| [0034](../adr/0034-squads.md) | 小队 | 已采纳；部分被 0054 取代（小队升级为持久职能分排阵型槽位、虚拟领航锚点、隘口柔缩/展开与行军巡航同步，经 MoveIntent.slots 与 FormationGuideIntent 驱动，仍不直写移动组件）、部分被 0056 取代（MoveCommand 改为近端 3 环可达吸附，不再零容错拒绝）、部分被 0057 取代（小队 `advance` 可达性探针改为 $O(1)$ 连通分量查询，且 `SquadsOrder` / `SquadsGather` 下令次 tick 立即生效）、部分被 0066 取代（小队低电回撤优先选择对本移动类可通行且连通主网或持有本地能量储备的有效覆盖格）、部分被 0068 取代（小队回补电量均值、质心到达、警戒偏离与走失召回排除有效补给覆盖区外移速归零的停机成员，全员停机时回退全量成员） | 已实现 | wislap | M4 MVP 收尾 | 2026-11-17 |
| [0035](../adr/0035-assault-mode-director-victory.md) | 攻占模式、导演与胜负 | 已采纳；部分被 0038 取代（开局据点驻军、hive_guard 锚定核心与波次目标优先级）、部分被 0039 取代（导演阵营配置为 omniscient 全知视野）、部分被 0067 取代（导演波次上限与喘息间隔接入 `DirectorWaveCap` / `DirectorBreather` 统计量管线） | 已实现（怪物共用 units 注册表无独立 monster 表；hivehp 探针输出万分比而非血量毫） | wislap | M4 MVP 收尾 | 2026-11-17 |
| [0036](../adr/0036-controller-state-save-load.md) | 控制者状态与存档 | 已采纳 | 已实现 | wislap | M4 MVP 收尾 | 2026-11-17 |
| [0038](../adr/0038-outposts-ruins-capture-exclusion.md) | 据点、废墟、占领与禁建区 | 已采纳；部分被 0069 取代（占领系统补齐开局中立废墟、可配置重建起始血量 `rebuildStartHpBp` 与可选重建成本比例 `rebuildCostBp`） | 已实现 | wislap | M5 | 2026-11-18 |
| [0039](../adr/0039-vision-fog-of-war.md) | 视野与战争迷雾 | 已采纳；部分被 0063 取代（删除客户端 `FogLayer` 双层实例网格，改为 `FogOfWar` 数据纹理与着色器内联 `ftdFogApply`）、部分被 0067 取代（视野半径由静态固定值扩展为经 `VisionRange` 对数曲线动态求值）、部分被 0069 取代（修正客户端绕过迷雾读取全局占地的泄露；`supply_depot` 视野半径由 8 提升至 10 对齐服务半径） | 已实现 | wislap | M5 | 2026-11-18 |
| [0053](../adr/0053-damped-asymmetric-avoidance-arrival-hysteresis-and-wall-margins.md) | 阻尼非对称避让、到达迟滞与墙体边距 | 已采纳；部分被 0056 取代（在同阵营双行进单位分离中增加纵向后车让行与单侧超车切向滑步，消除后车顶推前车抽动；resolveTierTarget 改为 maxSnapRing）、部分被 0059 取代（`integrate` 实际位移回写 `Velocity` 并对 `steer` 航向引入保留标量速率的惯性滤波；新增 `MoveTarget.stall` 3 tick 接触传染本地停驻与 `blockedByHolder` 存档往返） | 已实现 | wislap | S2 阻尼避让与到达迟滞 | 2026-11-21 |
| [0054](../adr/0054-squad-leader-anchor-role-formations-and-cruise-sync.md) | 小队虚拟领航锚点、混编职能分排与巡航控速 | 已采纳；部分被 0056 取代（在流场之上引入共享宽门走廊链 `RouteChain` 与内部组件 `RouteFollow`，从根源消除障碍物中线处的分水岭分裂与稀疏孤立绕路）、部分被 0057 取代（移除 2D 虚拟领航锚点与路径点转向覆盖，简化 `FormationGuide` 为标量巡航限速并改用 1D 连续测地距截尾中位数控速）、部分被 0059 取代（交战包抄改用 `projectSurroundArcSlots` 15 射线射程扇弧落位与同射程带 2-opt 解交叉，替代向敌心投影成块；混编显式槽位按单兵净空档位校验） | 已实现 | wislap | S3 小队编队领航与混编协同 | 2026-11-21 |
| [0056](../adr/0056-watershed-proof-corridor-chains-command-snap-and-rear-yielding.md) | 分水岭防分裂空间聚类与宽门走廊链、MoveCommand 近端吸附及纵向后车让行 | 已采纳；部分被 0058 取代（lineWalkable 升级为精确亚格 Amanatides–Woo DDA；buildWideGate 强制门间直线直通并加入拐角补门与桥前反向宽度漏斗；steerRouteFollow 移除旧门回望并收口为实例局部重入缓冲）、部分被 0059 取代（`MoveIntent` 轻重混编优先共享重型可达 `GoalField` 消除 1 格窄缝分道拆队；引入 1.5 格弧长 C¹ 平滑空间孔径脊柱与 `[3.8, 8.0]` 终端平滑渐隐替代离散路门硬切换） | 已实现 | wislap | P2 寻路与运动 V2 重构 | 2026-11-21 |
| [0057](../adr/0057-geodesic-distance-cruise-pacing-and-immediate-squad-orders.md) | 基于连续测地距截尾中位数的巡航控速与小队指令首拍瞬发 | 已采纳；部分被 0058 取代（新增 resolveSquadGoalAtTier 对不可通行目标做 6 格来向面吸附、projectFormationSlots 测地距防跨崖过滤、统一混编小队净空口径并将 SquadAnchor 精简为 heading） | 已实现 | wislap | P3 寻路与运动 V2 重构 | 2026-11-21 |
| [0058](../adr/0058-real-map-locomotion-hardening-and-squad-cleanup.md) | 实图寻路硬化、混编净空统一与走廊及状态收口 | 已采纳；部分被 0059 取代（将 `squadGoalTier` 混编小队默认净空统一提升至 `CLEARANCE_HEAVY`，仅对跨墙离群标准成员懒惰探测 `CLEARANCE_STANDARD`；桥前反向宽度漏斗斜率由 `1.25` 改为 `0.7`） | 已实现 | wislap | P4 寻路与运动实图硬化与收口 | 2026-11-21 |
| [0059](../adr/0059-damped-aperture-locomotion-mixed-cohesion-and-surround-arcs.md) | 阻尼速度惯性、混编统一流域、空间孔径缩列与弧形包抄 | 已采纳 | 已实现 | wislap | P5 寻路与集群运动融合重构 | 2026-11-21 |

### 地形
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0010](../adr/0010-terrain-model-sector-flowfields.md) | 地形模型与分区流场 | 已采纳；部分被 0052 取代（补齐按移动类别 × 净空分档 1×1 标准档 / 2×2 重型档的门户流场，并在离散 8 向流场之上新增扇区内对偶双线性连续流向梯度查询 smoothDirectionAt）、部分被 0055 取代（以按需暂停/恢复的迎风 Eikonal 连续距离场、Dial 环形桶队列与懒惰连通分量缓存取代 16×16 扇区门户图与局部 Dijkstra） | 部分（高度影响视线/射程、空地可攻击性与两栖/海域/空中类别未做；原分区流场已由 ADR 0055 迎风 Eikonal 取代） | wislap | M0 架构基线 | 2026-11-14 |
| [0027](../adr/0027-map-terrain-flowfield-movement.md) | 地图格式、地形规则、分区流场与移动的实现约定 | 已采纳；部分被 0053 取代（转向接入连续流向梯度 smoothDirectionAt 并引入到达减速带与守位迟滞死区；分离改为双斜率过阻尼排斥、r²×状态非对称让路、友军/对向切向绕行与单 tick 推挤限幅；积分增加按净空分档的平面墙距与凸角圆弧夹紧；移动编组与出兵按 (cls, tier) 分档）、部分被 0055 取代（分区流场与门户近似实现改为全图无缝迎风 Eikonal 求解与 O(1) 连通分量可达性判定）、部分被 0056 取代（为 `MoveCommand` 引入 `<= 3` 格近端向己侧吸附，替代死区零容错直接拒绝） | 已实现 | wislap | M2 第一个参考实现 | 2026-11-16 |
| [0052](../adr/0052-terrain-clearance-tiers-and-smooth-flow-gradients.md) | 地形净空分档与连续流场方向梯度 | 已采纳；部分被 0055 取代（保留两档净空与三段式连续流向梯度契约，并将双线性插值与中心差分从扇区内限制升级为全图无缝跨区查询）、部分被 0059 取代（在 `smoothDirectionAt` Stage 1/2 失败时增加 Stage 2b 贴墙单侧迎风合法梯度回退，保留亚格安全门控） | 已实现 | wislap | S1 地形净空与连续流场 | 2026-11-21 |
| [0055](../adr/0055-resumable-upwind-eikonal-and-component-reachability.md) | 可恢复迎风 Eikonal 求解器与连通分量可达性 | 已采纳；部分被 0058 取代（澄清 Dial 环形桶采用 O(1) FIFO 尾插出队，由固定起点与 DIR_ORDER 保证确定性） | 已实现 | wislap | P1 寻路与运动 V2 重构 | 2026-11-21 |

### 战斗
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0011](../adr/0011-projectile-effect-composition.md) | 弹道与效果的组合模型 | 已采纳 | 部分（仅 instant 交付与单体伤害；追踪/抛物线投送、地面/区域目标选择与范围/状态效果包未做） | wislap | M0 架构基线 | 2026-11-14 |
| [0031](../adr/0031-combat-modifiers-inspect.md) | 战斗、修正值与检视约定 | 已采纳；部分被 0043 取代（修正值数量类 floorDiv / 几何类浮点之分；combat 最后注册的理由）、部分被 0066 取代（战斗开火接入 `FireRate` 修正值管线，非导出生命线空电施加 `PowerOutModifier` 断电停火修正；检视器修正值改为有符号百分比展示）、部分被 0067 取代（修正源从仅实体扩展为实体与阵营双层，检视器按组件相关性归因（`bindStat`）并支持三段式曲线与净倍率汇总，区分 `add`/`rate_bp`/`mult_bp`） | 已实现（战斗六项统计量与能源/断电惩罚均已接入三段式管线，检视归因扩展至阵营级，见 ADR 0067） | wislap | M3 跨模块参考实现 | 2026-11-17 |

### 建造
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0012](../adr/0012-construction-as-entity.md) | 建造即实体 | 已采纳；部分被 0029 取代（下令即占格可攻击：新增蓝图状态，不占格、不可攻击，激活后才成为工地）、部分被 0069 取代（建造蓝图支持激活与休眠双向切换；普通直接放置遇单位暂挡时自动落为等待蓝图；战毁普通建筑保留休眠重建残影） | 部分（修复与升级未复用工地机制；可调优先级只有建造、生产两档） | wislap | M0 架构基线 | 2026-11-14 |
| [0029](../adr/0029-construction-implementation.md) | 建造实现：蓝图、工地、拆除残骸与道路工程 | 已采纳；部分被 0037 取代（选址快照适配器迁入 features/construction/rules/placement-view.ts）、部分被 0038 取代（带 capture 档案的建筑被毁保留无阵营 Ruin 实体）、部分被 0067 取代（`Structure.paidCostBp: 'u32'` 与 `StructuresChannel.paidCostBp` 锁定拆解上限并同步客户端预览，`PlaceCommand` 与蓝图激活增加解锁校验，建造/道路统一按 `BuildCost` 基点缩放）、部分被 0069 取代（放置引入三层视野门控、遇单位暂挡自动转为等待蓝图、支持激活与休眠双向切换，以及战毁普通建筑保留休眠重建残影） | 已实现（待开工蓝图按物流周期而非每 tick 尝试激活，客户端直线连接预览为偏松下界；`waitingReason` 已自 ADR 0069 起写入 `Blueprint` 并经 `StructuresChannel` 导出） | wislap | M3 跨模块参考实现 | 2026-11-17 |
| [0069](../adr/0069-construction-lifecycle-pause-plan-rebuild-and-capture.md) | 建造生命周期收束、三层视野放置校验、暂停规划缓冲与战毁重建 | 已采纳 | 已实现 | wislap | 玩法深化 | 2026-11-30 |

### 物流
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0025](../adr/0025-logistics-model.md) | 物流模型：运力配额、统一货物与自动路由 | 已采纳；部分被 0030 取代（连线沿道路走、倍率按长度加权；线路车辆时间由两端节点共同消耗，改为每个方向由一端节点付费）、部分被 0066 取代（生命线改为 30% 保底分诊与余量补满两遍分配；重叠服务圈支持全网主干优先与本地储备级联；空电移速改为可配置 10% 应急跛行；新增走廊拦截未满足原因码 `UNMET_INTERCEPTED`） | 部分（修复类别与节点修复、车站造车与车队表现、单位移动耗能、线宽随流量缩放及道路升级预览排队运量未做） | wislap | M1 前置 | 2026-11-15 |
| [0030](../adr/0030-logistics-implementation.md) | 物流实现约定：付费方、道路倍率、走廊拦截与拓扑增量失效 | 已采纳 | 已实现 | wislap | M3 跨模块参考实现 | 2026-11-17 |
| [0066](../adr/0066-supply-triage-cascading-coverage-and-power-blackout.md) | 补给分诊、重叠覆盖级联、断电停火与三层战场归因 | 已采纳；部分被 0067 取代（`PowerOutModifier`、`EnergyLowModifier`、`EnergyEmptyModifier` 迁入第三段独立乘区 `mult_bp`，根除断电被加法攻速稀释漏洞）、部分被 0068 取代（空电移速惩罚由 10% 应急跛行 `emptySpeedBp = -9000` 改为硬停止 `-10000`，借助 ADR 0067 第三段乘区归零杜绝速度加成复活断电单位） | 已实现 | wislap | 玩法深化 | 2026-11-28 |
| [0068](../adr/0068-energy-blackout-hard-stop-and-stranded-squad-isolation.md) | 断电移速硬停止与小队停机成员隔离 | 已采纳 | 已实现 | wislap | 玩法深化 | 2026-11-30 |

### 内容
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0015](../adr/0015-map-format-versioning.md) | 地图格式契约与版本号 | 已采纳 | 部分（内容包无 formatVersion，回放格式未做；进攻轴线与初始节点/据点放在模式开局而非地图契约） | wislap | M0 架构基线 | 2026-11-14 |
| [0022](../adr/0022-match-setup-content-ids-packs.md) | 对局启动参数、内容 ID 与内容包 | 已采纳；部分被 0067 取代（`MatchSetup.factions[].carryIn` 扩展 `modifiers` 并打通开局 `unlocks` 与修饰注入） | 部分（别名表、包补丁与多包加载未做；单一 ContentId 未分品类品牌类型；i18n 未按包分命名空间；存档保存 u16 内容索引） | wislap | M1 前置 | 2026-11-15 |
| [0071](../adr/0071-traits-and-difficulty-reward.md) | 层间词条与难度-奖励机制 | 待定 | 部分（「不期而遇」特殊事件，另开 PR） | LSwzx | 玩法 | 2026-11-29 |

### UI
| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |
|---|---|---|---|---|---|---|
| [0016](../adr/0016-i18n-strategy.md) | 多语言策略 | 已采纳 | 已实现 | wislap | M0 架构基线 | 2026-11-14 |
| [0028](../adr/0028-rendering-camera-picking.md) | 渲染、镜头与拾取 | 已采纳；部分被 0048 取代（按 V 切换视角改为 Tab；删除暂停自动切指挥视角，改为进入建造/物流模式自动切 2D 且可锁定视角；点选拆分为己方可控选中集合与可固定检视对象）、部分被 0060 取代（观战镜头由固定正南 55° 升级为无奇点全向 3D 轨道阻尼镜头，支持自由旋转、智能俯角与一键归北；拖拽平移与滚轮缩放升级为三维平面射线精确锚定；点选升级为三维实体包围体优先拾取）、部分被 0063 取代（引入后期处理库；`world.ts` 迁入 `client/`；3D 地表改用高度色阶与植被散射；3D↔2D 升级为 Dolly-Zoom 变焦过渡；右键选中小队成员走 `squads.order`） | 已实现 | wislap | M2 第一个参考实现 | 2026-11-16 |
| [0048](../adr/0048-interaction-modes-and-inspector-contract.md) | 客户端交互模式、检视焦点与强类型检查器契约 | 已采纳；部分被 0049 取代（快捷键速查由居中浮层改为左中常驻可折叠快捷键引导栏并以 K 键开关、Esc 不再关闭引导栏；战术检视面板移至右下角，左下角承载一级模式栏并预留小地图槽位）、部分被 0060 取代（补充 Q/E 连续旋转、Alt+左键与中键轨道旋转、Shift+中键抓地平移及 N/Home 归北快捷键）、部分被 0062 取代（删除 client/inspect-subject.ts 与 pick 汇总，修路工具状态拆入 features/logistics/ui/road-tool-store.ts）、部分被 0063 取代（`PinnableSubject` 新增 `multi_own`；`C`/`Delete` 支持切换退出拆除工具且按可取消建筑/路段分流；`useSnapshot` 改为基于 `client.subscribe` 的事件驱动首尾节流合并器）、部分被 0069 取代（暂停态下建造/激活/取消指令进入客户端可撤销编辑的 `usePausePlanStore`，解除暂停时原子确定性刷出）、部分被 0070 取代（按键绑定表迁出静态常量并合入平移/旋转镜头键为单一真源、新增系统叠加层 `Esc` 分层回退与按键捕获屏蔽、HUD `<Kbd>` 徽章跟随运行期改键实时刷新） | 已实现 | wislap | F1 客户端交互底座 | 2026-11-20 |
| [0049](../adr/0049-hud-design-system-and-layout.md) | 近未来战术 HUD 设计系统、九宫格布局与建造分类字段 | 已采纳；部分被 0062 取代（Hud 面板改为按槽位与 order 注册装配）、部分被 0063 取代（淘汰三模式变色切角终端，统一为晴野固定信号黄无框胶囊主题；`HudShell` 扩至 8 槽位新增右侧 `RightRail` 并重排各面板槽位；`KeyGuideRail` 默认收起）、部分被 0070 取代（顶部居中 `GaugePill` 最左端整合紧凑 `≡` 系统菜单入口按钮，在不增加 HUD 垂直占高的前提下提供鼠标直达暂停入口） | 已实现 | wislap | F2 战术 HUD 主体 | 2026-11-20 |
| [0050](../adr/0050-tactical-sandbox-rendering-and-gpu-lifecycle.md) | 电子沙盘程序化建筑渲染、战术圈层反馈与 WebGL 资源生命周期 | 已采纳；部分被 0051 取代（屋顶战术图标升级为 128×128 各向异性过滤加 polygonOffset；全图动态 InstancedMesh 与 LineSegments 强制显式声明 frustumCulled 并由 ESLint 守门）、部分被 0063 取代（建筑与单位升级为倒角 `MeshStandardMaterial` 与地基垫片/统一机器人网格；物流覆盖平面改为 `CoverUniforms` 着色器内联合成） | 已实现 | wislap | F4 电子沙盘渲染与 GPU 治理 | 2026-11-20 |
| [0051](../adr/0051-scene-culling-depth-precision-and-decal-stack.md) | 全图批次视锥裁剪契约、动态深度窗口与地表贴花层级 | 已采纳；部分被 0063 取代（从 Y-lift 栈移除迷雾与物流覆盖网格；`RoadToolLayer` 抬至 `0.090`、`CaptureLayer` 进度弧 `0.070`；过渡近裁面放宽为 `perspectiveTransitionClipPlanes`） | 已实现 | wislap | R1 场景视锥裁剪与深度精度治理 | 2026-11-21 |
| [0060](../adr/0060-orbital-3d-camera-ray-anchored-controls-and-volume-picking.md) | 全 3D 自由轨道沙盘镜头、射线锚定操控与三维实体拾取 | 已采纳；部分被 0062 取代（三维拾取拆分为 client/picking.ts 与 features/selection/ui/pick-ray.ts）、部分被 0063 取代（默认观战俯仰/距离调为 `50°`/`26`；焦点高度改用预计算盒式模糊 `CameraElevationField` 与缩放门控；地形外裙改为程序化缓丘 `buildOutskirtsGeometry`；指北针迁入右侧 `RightRail`；屋顶徽章朝向实为 `+camera.rotation.y`） | 已实现 | wislap | R2 全 3D 自由轨道镜头与三维交互 | 2026-11-21 |
| [0063](../adr/0063-field-visual-pipeline-hud-and-camera-evolution.md) | 晴野（Field）视觉管线、8 槽位胶囊 HUD、Dolly-Zoom 镜头与客户端契约收口 | 已采纳；部分被 0070 取代（将原本仅驻留调试面板与 `localStorage` 语言切换的画质与偏好配置统一收口到系统菜单设置工作台与 `PreferencesStorage`） | 已实现 | wislap | 视觉与前端架构收口 | 2026-11-28 |
| [0070](../adr/0070-system-pause-menu-overlay-stack-and-preferences.md) | 系统暂停菜单、模态叠加层栈、统一偏好设置与三槽位可改键 | 已采纳 | 已实现 | wislap | 前端与体验深化 | 2026-12-01 |

## 已取代 / 已废弃

无

## 批次时间线

### M0 架构基线（2026-11-14）
- [0001 ADR 流程与文档体系](../adr/0001-adr-process-and-docs.md)
- [0002 插件形态：static 面板 + Python 薄壳](../adr/0002-plugin-form-static-panel.md)
- [0003 技术栈](../adr/0003-tech-stack.md)
- [0004 无头模拟核心、Worker 与命令 / 快照 / 事件协议](../adr/0004-headless-sim-worker-protocol.md)
- [0005 固定步长 20Hz、变速与暂停](../adr/0005-fixed-timestep-speed-pause.md)
- [0006 确定性](../adr/0006-determinism.md)
- [0007 功能优先目录与依赖规则](../adr/0007-feature-first-layout-dependency-rules.md)
- [0008 模块协作模式](../adr/0008-module-collaboration.md)
- [0009 部分 ECS 的边界](../adr/0009-partial-ecs-boundary.md)
- [0010 地形模型与分区流场](../adr/0010-terrain-model-sector-flowfields.md)
- [0011 弹道与效果的组合模型](../adr/0011-projectile-effect-composition.md)
- [0012 建造即实体](../adr/0012-construction-as-entity.md)
- [0013 修正值管线](../adr/0013-modifier-pipeline.md)
- [0014 数据驱动的边界](../adr/0014-data-driven-boundaries.md)
- [0015 地图格式契约与版本号](../adr/0015-map-format-versioning.md)
- [0016 多语言策略](../adr/0016-i18n-strategy.md)
- [0017 防腐化机制](../adr/0017-anti-decay-mechanisms.md)
- [0018 许可证与依赖许可证](../adr/0018-licenses.md)

### M1 前置（2026-11-15）
- [0019 阵营模型与玩法可插拔](../adr/0019-factions-and-pluggable-modes.md)
- [0020 数值、时间与容量约定](../adr/0020-numeric-time-capacity-conventions.md)
- [0021 延迟效果与实体关系](../adr/0021-scheduled-effects-entity-relations.md)
- [0022 对局启动参数、内容 ID 与内容包](../adr/0022-match-setup-content-ids-packs.md)
- [0023 网格图层、编组、命令 schema、RNG 登记与运行时限制](../adr/0023-grid-layers-groups-commands-rng-runtime-limits.md)
- [0024 评估框架：性能基线与数值平衡](../adr/0024-evaluation-framework.md)
- [0025 物流模型：运力配额、统一货物与自动路由](../adr/0025-logistics-model.md)

### M1 模拟核心（2026-11-15）
- [0026 模拟内核的实现约定](../adr/0026-kernel-implementation-conventions.md)

### M2 第一个参考实现（2026-11-16）
- [0027 地图格式、地形规则、分区流场与移动的实现约定](../adr/0027-map-terrain-flowfield-movement.md)
- [0028 渲染、镜头与拾取](../adr/0028-rendering-camera-picking.md)

### M3 跨模块参考实现（2026-11-17）
- [0029 建造实现：蓝图、工地、拆除残骸与道路工程](../adr/0029-construction-implementation.md)
- [0030 物流实现约定：付费方、道路倍率、走廊拦截与拓扑增量失效](../adr/0030-logistics-implementation.md)
- [0031 战斗、修正值与检视约定](../adr/0031-combat-modifiers-inspect.md)
- [0032 宿主显示模式与自动暂停](../adr/0032-host-display-autopause.md)
- [0033 《设计决策清单 v2》被引用条目](../adr/0033-design-checklist-referenced-items.md)

### M4 MVP 收尾（2026-11-17）
- [0034 小队](../adr/0034-squads.md)
- [0035 攻占模式、导演与胜负](../adr/0035-assault-mode-director-victory.md)
- [0036 控制者状态与存档](../adr/0036-controller-state-save-load.md)
- [0037 策略机器人与对拍](../adr/0037-eval-bots-balance-runner.md)

### M5（2026-11-18）
- [0038 据点、废墟、占领与禁建区](../adr/0038-outposts-ruins-capture-exclusion.md)
- [0039 视野与战争迷雾](../adr/0039-vision-fog-of-war.md)
- [0040 实体 ID 复用与组件数组读取](../adr/0040-entity-id-reuse-component-reads.md)

### 治理（2026-11-18）
- [0041 门禁与索引 v2](../adr/0041-governance-and-indexes-v2.md)
- [0042 验证分段与 CI 并行](../adr/0042-verification-segmentation-parallel-ci.md)
- [0043 评审整改约定](../adr/0043-review-remediation.md)
- [0044 ADR 实现状态字段](../adr/0044-adr-implementation-field.md)
- [0045 第二轮评审整改约定](../adr/0045-second-review-conventions.md)
- [0046 文档一致性约定](../adr/0046-doc-consistency-conventions.md)
- [0047 组件归属声明与契约清单](../adr/0047-component-ownership-manifest.md)
- [0061 文档抽象层级与调参记录约定](../adr/0061-doc-abstraction-and-tuning-records.md)
- [0065 第三轮外部评审整改与 Agent 防误判护栏](../adr/0065-third-review-remediation-and-agent-guardrails.md)

### F1 客户端交互底座（2026-11-20）
- [0048 客户端交互模式、检视焦点与强类型检查器契约](../adr/0048-interaction-modes-and-inspector-contract.md)

### F2 战术 HUD 主体（2026-11-20）
- [0049 近未来战术 HUD 设计系统、九宫格布局与建造分类字段](../adr/0049-hud-design-system-and-layout.md)

### F4 电子沙盘渲染与 GPU 治理（2026-11-20）
- [0050 电子沙盘程序化建筑渲染、战术圈层反馈与 WebGL 资源生命周期](../adr/0050-tactical-sandbox-rendering-and-gpu-lifecycle.md)

### R1 场景视锥裁剪与深度精度治理（2026-11-21）
- [0051 全图批次视锥裁剪契约、动态深度窗口与地表贴花层级](../adr/0051-scene-culling-depth-precision-and-decal-stack.md)

### S1 地形净空与连续流场（2026-11-21）
- [0052 地形净空分档与连续流场方向梯度](../adr/0052-terrain-clearance-tiers-and-smooth-flow-gradients.md)

### S2 阻尼避让与到达迟滞（2026-11-21）
- [0053 阻尼非对称避让、到达迟滞与墙体边距](../adr/0053-damped-asymmetric-avoidance-arrival-hysteresis-and-wall-margins.md)

### S3 小队编队领航与混编协同（2026-11-21）
- [0054 小队虚拟领航锚点、混编职能分排与巡航控速](../adr/0054-squad-leader-anchor-role-formations-and-cruise-sync.md)

### P1 寻路与运动 V2 重构（2026-11-21）
- [0055 可恢复迎风 Eikonal 求解器与连通分量可达性](../adr/0055-resumable-upwind-eikonal-and-component-reachability.md)

### P2 寻路与运动 V2 重构（2026-11-21）
- [0056 分水岭防分裂空间聚类与宽门走廊链、MoveCommand 近端吸附及纵向后车让行](../adr/0056-watershed-proof-corridor-chains-command-snap-and-rear-yielding.md)

### P3 寻路与运动 V2 重构（2026-11-21）
- [0057 基于连续测地距截尾中位数的巡航控速与小队指令首拍瞬发](../adr/0057-geodesic-distance-cruise-pacing-and-immediate-squad-orders.md)

### P4 寻路与运动实图硬化与收口（2026-11-21）
- [0058 实图寻路硬化、混编净空统一与走廊及状态收口](../adr/0058-real-map-locomotion-hardening-and-squad-cleanup.md)

### P5 寻路与集群运动融合重构（2026-11-21）
- [0059 阻尼速度惯性、混编统一流域、空间孔径缩列与弧形包抄](../adr/0059-damped-aperture-locomotion-mixed-cohesion-and-surround-arcs.md)

### R2 全 3D 自由轨道镜头与三维交互（2026-11-21）
- [0060 全 3D 自由轨道沙盘镜头、射线锚定操控与三维实体拾取](../adr/0060-orbital-3d-camera-ray-anchored-controls-and-volume-picking.md)

### 前端重构 P3（2026-11-24）
- [0062 客户端贡献点注册：场景层、HUD 面板、检视器与小地图由功能声明、app 装配](../adr/0062-client-contribution-registry.md)

### 视觉与前端架构收口（2026-11-28）
- [0063 晴野（Field）视觉管线、8 槽位胶囊 HUD、Dolly-Zoom 镜头与客户端契约收口](../adr/0063-field-visual-pipeline-hud-and-camera-evolution.md)

### 文档治理收口（2026-11-28）
- [0064 将 `game_design.md` 降级为无约束力的早期概念讨论归档](../adr/0064-downgrade-game-design-doc-to-historical-draft.md)

### 玩法深化（2026-11-28）
- [0066 补给分诊、重叠覆盖级联、断电停火与三层战场归因](../adr/0066-supply-triage-cascading-coverage-and-power-blackout.md)
- [0067 全局数值管线、非线性响应曲线、开放标签与阵营修饰/解锁域](../adr/0067-global-stat-curves-modifier-and-unlock-domains.md)
- [0068 断电移速硬停止与小队停机成员隔离](../adr/0068-energy-blackout-hard-stop-and-stranded-squad-isolation.md)
- [0069 建造生命周期收束、三层视野放置校验、暂停规划缓冲与战毁重建](../adr/0069-construction-lifecycle-pause-plan-rebuild-and-capture.md)

### 前端与体验深化（2026-12-01）
- [0070 系统暂停菜单、模态叠加层栈、统一偏好设置与三槽位可改键](../adr/0070-system-pause-menu-overlay-stack-and-preferences.md)

### 玩法（2026-11-29）
- [0071 层间词条与难度-奖励机制](../adr/0071-traits-and-difficulty-reward.md)
