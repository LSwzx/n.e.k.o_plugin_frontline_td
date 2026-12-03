# 0070. 系统暂停菜单、模态叠加层栈、统一偏好设置与三槽位可改键

- 状态：已采纳
- 实现：已实现
- 日期：2026-12-01
- 决策者：wislap
- 批次：前端与体验深化
- 领域：UI
- 部分取代：0048（按键绑定表迁出静态常量并合入平移/旋转镜头键为单一真源、新增系统叠加层 `Esc` 分层回退与按键捕获屏蔽、HUD `<Kbd>` 徽章跟随运行期改键实时刷新）
- 部分取代：0049（顶部居中 `GaugePill` 最左端整合紧凑 `≡` 系统菜单入口按钮，在不增加 HUD 垂直占高的前提下提供鼠标直达暂停入口）
- 部分取代：0063（将原本仅驻留调试面板与 `localStorage` 语言切换的画质与偏好配置统一收口到系统菜单设置工作台与 `PreferencesStorage`）

## 背景

在 [ADR 0048](0048-interaction-modes-and-inspector-contract.md)、[ADR 0049](0049-hud-design-system-and-layout.md)、[ADR 0063](0063-field-visual-pipeline-hud-and-camera-evolution.md) 与 [ADR 0069](0069-construction-lifecycle-pause-plan-rebuild-and-capture.md) 之后，游戏的对局交互与晴野 HUD 已成型，但缺少通用的系统暂停菜单与前端偏好基础设施：

1. **无统一系统菜单与鼠标直达入口**：`Esc` 到顶只停留在指挥默认态而无处可退，重开对局、切换画质或切换语言等操作缺乏集中入口，且在 NEKO 窄窗（如 `800×600`）下 HUD 已高度紧凑，不能为暂停入口额外增加顶栏高度。
2. **模态叠加层、输入门控与自动暂停归属不清**：系统弹窗打开时必须完全冻结战场键盘/镜头输入而不泄露按键到战场，但又要严格区分“系统弹窗触发的临时自动暂停”（关闭菜单后恢复打开前倍速）与玩家主动 `Space` 开启的战术暂停（允许查看菜单并在关闭后维持暂停、保留 `usePausePlanStore` 待提交蓝图）。
3. **偏好散落与缺少可改键机制**：语言、后期处理画质（N8AO / Bloom / SMAA / 阴影 / 散射 / 草地密度 / DPR 上限）散落在独立逻辑中，`WASD` / 方向键 / `Q` / `E` 等连续移动旋转键此前硬编码在 `pan.ts`，未进入 `keymap.ts` 冲突矩阵，更无法支持多键位、冲突检测与一键交换。

## 决策

### 1. 两阶段晴野系统菜单（`src/ui/system-menu/` + `GaugePill` + HUD 退场）

- **底层 HUD 柔化退场与焦点隔离**：叠加层非空时，`Hud.tsx` 向 `HudShell` 下发 `receded`，将四角战场 HUD 平滑淡化退居次席（`opacity: 0.14; filter: blur(1.5px)`）并同步设置 `inert` 与 `aria-hidden`，阻断底层 HUD 按钮被键盘焦点穿透触发，把视觉聚焦让渡给系统菜单与中央战场。
- **Stage A · 暂停枢纽（D3 Frameless Editorial 无框编排）**：摒弃外框卡片与重型玻璃底板，在无缝左侧渐变暗幕（`linear-gradient(90deg, ...)`）之上直接悬排等宽地图/时间遥测与无衬线「已暂停」大标题（仅在玩家战术暂停或存在未提交暂停规划草稿时显示状态微标）；动作列沿左侧基线纵向排布，主操作采用全圆角暖白胶囊按钮与 `Esc` 键帽，次级操作（「系统设置」「重新开始本局」）采用无框文字行并内联重开二次确认，打开时自动接管焦点，支持 `Tab` 焦点陷阱与 `↑↓` / `Enter` 全键盘导航。
- **Stage B · 统一左贴边浅色磨砂设置工作台（D1 Apple HIG Frosted Light）**：三个分页（**常规与显示**、**画面与性能**、**键位与操控**）完全共用同一个四周 `16px` 留白、锚定屏幕左侧的浅色磨砂抽屉（`backdrop-filter: blur(28px) saturate(1.4)`）与固定左侧导航栏（切换任意分页时导航栏与返回按钮 0 像素位移，当前项以纯白胶囊高亮）；背景采用轻量化平铺大气微染遮罩（`--hig-backdrop-wash`）而非全屏糊化黑幕，常规与画面页保持 `616px` 宽度使右侧日光战场始终清晰实时透出，`键位与操控` 仅右边缘平滑放宽至 `820px` 容纳三列对齐键帽表。内容区采用单行 `SettingsHeader` 与纯白圆角内嵌分组卡片（`.groupCard` + 缩进细线分隔），表单原语使用纯平 `FieldSwitch`、无刻度 `FieldSlider`、胶囊分段 `FieldSegmented`（`radiogroup` / `radio`）与扁平实体键帽，并搭配对称左向进退场动画。

### 2. 受控模态叠加层栈与暂停归属桥（`src/client/overlay-store.ts`、`src/client/overlay-pause.ts`）

- 引入 `useOverlayStore` 维护自底向上有序叠加层栈（`dismissible` 标志、`openPause` / `openSettings(tab?)` / `setSettingsTab` / `popDismissible` / `closeAll`），并挂接 LIFO **`registerEscapeInterceptor`** 供内部子状态（改键捕获、搜索词清空、重置/重开二次确认等）抢先消费 `Esc`。
- **`Esc` 逐层返回阶梯**（`src/app/dispatch.ts` 与 `src/input/keyboard.ts`）：
  1. 对局已结束（`isMatchEnded() === true`）时直接忽略；
  2. 叠加层栈非空时，**仅放行非组合输入态的 `Esc`**（即使焦点在搜索框或滑块等 `<input>` 内仍照常放行；其余战场快捷键、连续镜头按键与画布/小地图指针捕获均被 `hasInputBlocker()` 硬门控截断），先执行 `consumeEscape()`：改键捕获 / 二次确认 / 搜索词清空 → 设置工作台 → 暂停枢纽 → 返回战场；
  3. 叠加层为空时延续 ADR 0048 既定战场退避链：取消运转中建筑拆除确认（`demolishConfirm`）→ 退出当前次级工具（放置 / 拆除 / 道路，`tool.kind !== 'none'`）→ 取消固定检视器（`inspector.pinned`）→ **顶层已空且无可取消战场态时打开系统暂停枢纽（`openPause()`）**。
- **暂停归属桥（`installOverlayPauseBridge`）**：在 `hasInputBlocker()` 由 `false -> true` 跳变时立即清理瞬态输入（`panTracker.reset()`、`useBoxStore.getState().setBox(null)`、`useInspectorStore.getState().setHovered(null)`、`cursorState.setShift(false)`）并经 `onInputBlocked` 取消活跃指针拖拽捕获；在 `hasSimPauseLock()` 由 `false -> true` 跳变时检查 `useRuntimeStore.stats`——若当前在运行，则记录原倍速档位（启动竞态 `stats === null` 时按 `1x` 处理）并调用 `client.setSpeedIndex(0)`；若玩家原本已按 `Space` 进入战术暂停，则 `savedSpeedIndex = null` 且 `willResumeOnClose = false`，关闭菜单后严守原有暂停状态与蓝图草稿。文档隐藏（`visibilitychange`）、重开对局、对局结束或 WebGL 上下文丢失触发时均遵循 ADR 0032 清除 `willResumeOnClose`，防止切回窗口或关闭遮罩后意外续跑。

### 3. 顶部极简入口：集成于 `GaugePill` 最左端

- 将系统菜单鼠标触发按钮（`≡` 紧凑圆形按钮 + Tooltip 提示 `Esc`）集成在顶部居中 `GaugePill` 最左侧（仅需约 `36px` 横向宽，`topCenter` 既有胶囊高度零增长），并在 `800×600` 全面板满载下通过 E2E 零重叠门禁。

### 4. 单一真源三槽位改键、镜头键并入与冲突一键交换（`src/input/keymap.ts`、`src/input/keymap-conflicts.ts`、`src/client/keybinding-store.ts`）

- 将 `camera.pan_up/down/left/right`（默认 `W/↑`、`S/↓`、`A/←`、`D/→`）与 `camera.rotate_ccw/cw`（`Q`/`E`）统一纳入 `KEY_ACTIONS` 声明式注册表，区分 `inputKind: 'intent' | 'held'`，`pan.ts` 直接订阅 `resolveKeybindings` 产出的实时 `pan` 映射表。
- 每个可改键动作支持最多 **`MAX_CHORDS_PER_ACTION = 3`** 个槽位（1 主 + 2 副）：支持单槽重绑、副槽添加、单槽清除（至少保留 1 键）与单动作回默认。
- 冲突裁决遵循层重叠规则（`global` 与任意模式层互斥，模式内同层互斥；`held` 镜头单键同时与同键裸键及 `Shift+键` 互斥）：冲突时高亮并自动滚动定位目标动作行，若双方均非锁定键、满足 `held` 单键约束且换回不触发第三方二次冲突，则直接生成并允许用户一键执行**原子 Swap**（对调两槽键位）；单动作回默认遇到占用时提供「强制重置（移除冲突外部覆盖）」确认路径。
- 全 HUD `<Kbd>` 键帽（`ModeTabs`、`GaugePill`、`KeyGuideRail`、`RightRail`、`Inspector`、`BuildMenu`、`RoadPanel`、`SquadPanel` 等）统一经 `useActionPrimaryKey` / `primaryKeyForAction` 订阅 `useKeybindingStore`，改键后无需刷新即时同步。

### 5. 统一偏好持久化（`src/host/storage.ts`、`src/client/preferences.ts`）

- 新增 `PreferencesStorage` 端口隔离底层存储（当前为 `localStorage` 键 `frontline_td.prefs.v1`，后续可无缝替换为 NEKO `PluginStore`），统一承载版本号 `schemaVersion: 1` 的 `language`、`graphics`、`keybindings`；读取侧经定点数/边界清洗与递归改键自愈（`sanitizePreferences` / `sanitizeOverrides`），并在 `?capture=` 截图模式下完全跳过读写避免污染基线。

## 后果

- **正面**：补齐了前端作为 PC 单机策略游戏所需的完整系统级暂停与设置闭环；玩家在暂停与设置间可预测地以 `Esc` 逐层返回；所有键位（含镜头控制）拥有唯一数据源与实时 HUD 映射，多槽绑定与冲突互换大幅降低了键位定制摩擦。
- **约束与成本**：在 `frontend/src/client/` 与 `frontend/src/input/` 之间保持严密的单向依赖，要求系统弹窗及暂停逻辑不得反向耦合具体玩法 `features/*`（暂停草稿计数由 `App.tsx` 注入 `SystemMenuProps`）。未来如增加新一级模式（如 `F4`）或新快捷键，只需向 `KEY_ACTIONS` 追加条目即可自动接入设置列表、冲突检测与持久化。
