# traits

## 职责
层间"词条"抉择（ADR 0071）：模式在每层开始时向某个阵营发出报价，该阵营取用其中一词条或全部放弃。
取用即立刻获得材料并累积难度点，难度点经净难度公式换算成额外奖励，同时把"单波上限 +N、
间歇时长 ×bp"交给玩法导演读取。放弃不产生任何奖励。

## 公开接口
- `protocol.ts`：命令 `traits.offer`（仅敌对阵营可发，用于调度报价）与 `traits.choose`（`picks` 为空即放弃）；
  事件 `TraitsOffered` / `TraitsChosen`；快照通道 `TraitsChannel`（按观察者的待选、已选、净难度、
  剩余次数）与 `TraitsDifficultyChannel`（跨阵营的难度旋钮，专供导演读取）。
- `content.ts`：`traitSchema`（内容注册表 `traits` 的 schema）。
- `sim/index.ts`：`createTraitsModule({ db, logistics, rewardCargo })`、`TRAITS_RNG_ID`。
- `rules/`：`netDifficultyBp` / `traitRewardMilli`（净难度与奖励的纯整数公式）。
- `ui/`：`traitsHudPanels`（ADR 0062 HUD 面板注册，仅在有待选报价时渲染）。
- 导出全表与事件契约见 [exports.md](../../../../docs/generated/exports.md) 与
  [contracts.md](../../../../docs/generated/contracts.md)。

## 拥有的组件
无组件。全部状态是模块状态：每阵营的 `pending / chosen / netBp / grantedMilli / offersUsed /
waveCapDelta / breatherBp`，状态键 `frontline_td:traits`。

## 不变量
- 报价只能由与该阵营敌对的一方发出（`isHostile(issuer, faction)`），否则同一阵营可自行开单刷奖励。
- 命令先完成全部校验再改状态：任一 `pick` 不在待选集合内、或引用未知词条，整条命令拒绝且待选不变（ADR 0027）。
- `picks` 为空与"待选仍挂起未答"不同：前者关闭报价且不发放，后者仍等待下一次 `traits.choose`。
- 每次报价恰好 3 条互不重复的词条；相邻两次报价的集合必定不同（相同则重摇，最多 8 次）。
- 词条效果按叠加计：净难度累加、`waveCapDelta` 累加、`breatherBp` 取更小值、材料逐次发放，已选记录保留重复项。
- 报价挂起期间客户端把时钟暂停（`speedIndex = 0`）；作答后由客户端恢复，命令在恢复后的第一个 tick 结算。
  暂停只发生在客户端，不进入 sim 状态，因此不影响确定性与存档。
- 净难度恒为 `难度点 × (1 − k)`，奖励 `= 基础奖励 × (1 + r × 净难度)`，全整数运算；
  `k`、`r`、基础奖励的取值只出现在 `rules/index.ts` 的命名常数里（ADR 0061）。
- 奖励只经 `logistics.grantStock` 入账：本模块命令调用物流公开写接口，不直写 `CargoStore`（组件单写者）。
- 报价抽取只使用注册过的 `frontline_td:traits.offers` RNG 流（ADR 0023）。
- `waveCapDelta` 累计不超过 12；`breatherBp` 只降不升；每层至多一次报价。

## 对应设计
- [ADR 0071](../../../../docs/adr/0071-traits-and-difficulty-reward.md)
- [ADR 0019](../../../../docs/adr/0019-factions-and-pluggable-modes.md)（通用模块 + 玩法装配）
- [ADR 0023](../../../../docs/adr/0023-grid-layers-groups-commands-rng-runtime-limits.md)（RNG 流与命令 schema）
- [ADR 0020](../../../../docs/adr/0020-numeric-time-capacity-conventions.md)（千分单位与整数运算）
- [ADR 0026](../../../../docs/adr/0026-kernel-implementation-conventions.md)（组件单写者与延迟结构操作）
- [ADR 0027](../../../../docs/adr/0027-map-terrain-flowfield-movement.md)（命令先校验后改）
- [ADR 0062](../../../../docs/adr/0062-client-contribution-registry.md)（HUD 面板由功能声明、app 装配）
- [ADR 0061](../../../../docs/adr/0061-doc-abstraction-and-tuning-records.md)（调参取值只进代码常数，不进文档）
