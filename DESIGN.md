# 暨大选课工作台 · 操作树与接口设计

学生打开工作台，要能知道离毕业还差什么、本期有哪些课能补上缺口、最终选上了哪些班。用户在受控浏览器中完成登录，学业、成绩和课表按档案保存在本机。

### 一名学生怎样安排本期选课

1. 在「档案管理」选择自己的档案，核对学号。在「学业情况」查学业完成和历次成绩，后续打开先看上次存档。用学期 × 课程群表核对已修学分，点开历次成绩查某门课的重修记录。
2. 点「查看学分计划」。例如基础选修课要求 8 分、已修 6 分，且没有在读课程，先找本期能补足 2 分的课。必修缺课即使本期没开也要保留，成绩与方案归属不清的课程留给本人核对。
3. 在「未来规划」选课程群，点「去目录选班」。双页并排查看缺口和本期开班，核对时间、教师、余量及实验班后投入预设。选入一门 2 分的首选课后，预计缺口降到 0，已修仍为 6 分。另加备选班也只算一次。
4. 在预设中调整首选与备选顺序，用「查看课表」对照已选课和每周冲突，核对本学期上限。选定课程加入抢课或蹲课任务，有明确开放时间时可预约启动。
5. 执行后核对学校已选结果，再到「我的课表」刷新对应学期。期末重读成绩和学业完成情况，以学校最新认定为下次规划的起点。

从第 3 节定位页面操作，第 4 节追踪弹窗返回路径，第 7 节核对接口，第 9 节处理失败。版本目标和验收记录见 [项目清单](TODO.md)。

## 目录

1. [设计原则与层级规则](#1-设计原则与层级规则)
2. [全站骨架：侧栏、顶栏、双页、抽屉](#2-全站骨架侧栏顶栏双页抽屉)
3. [八页操作树](#3-八页操作树)
4. [预设与预约共用分支](#4-预设与预约共用分支)
5. [共用登录、成绩、学业与学分读取](#5-共用登录成绩学业与学分读取)
6. [提交判定、目录直投与数据流](#6-提交判定目录直投与数据流)
7. [接口与路径核对表](#7-接口与路径核对表)
8. [隐私边界与本地数据](#8-隐私边界与本地数据)
9. [失败与恢复矩阵](#9-失败与恢复矩阵)
10. [文案与颜色规范](#10-文案与颜色规范)
11. [最小验证命令](#11-最小验证命令)
12. [三方核算：成绩 × 学业完成 × 培养方案](#12-三方核算成绩--学业完成--培养方案)
13. [成绩页真实结构（实测，供改版时对照）](#13-成绩页真实结构实测供改版时对照)

---

## 1. 设计原则与层级规则

界面文字与颜色按以下优先级从高到低执行：

| 优先级 | 规则 | 判定示例 |
| --- | --- | --- |
| 1 | **无歧义、功能明确** | 同一动词不指两件事；入口名 = 弹窗标题；过长说明放停留提示 `title`/tooltip，不堆在主界面 |
| 2 | **简短准确、去掉无效字段** | `校区：番禺校区` → 黑色粗体 `番禺校区`；用户不需要的英文技术字段（`dryRun`、`profileId`、`v1` 等）不进主文案 |
| 3 | **颜色降低学习成本** | 红 = 删除/不可逆；绿 = 启用/应用生效/开始/保存；黄 = 风险操作；蓝 = 投入选课预设、放入私人档案；中性 = 查看/关闭/刷新/筛选 |
| 4 | **层级尽量浅** | 常规不超过：主页面 → 弹窗 → 弹窗内折叠（3 层）；最多额外加一级“弹窗内弹窗”= 4 层，且必须可返回、不丢草稿 |

### 1.1 层级模型（按用户操作深度，而非 DOM 嵌套）

- **L1 主页面**：七个侧栏页面之一；双页时两个 L1 并排。
- **L2 弹窗/对话框**：通用单例 `#modalBackdrop`（`openModal(title, bodyNodes, footNodes, onDismiss = null)` / `closeModal()` / `dismissModal()`）；`dismissModal()` 关闭后触发 `onDismiss` 用于“返回上一层”，`closeModal()` 不触发。
- **L3 弹窗内折叠**：`<details>`（批次清单等）与弹窗内切换视图（清单导入第 1/2 步）。
- **L4 弹窗内弹窗（例外）**：只允许可返回、可取消、保留上一层草稿的临时层。当前实现通过 `openModal` 第 4 参 `onDismiss` 实现返回（如预设预约、预设导入、取消新建档案）；弹窗替换必须提供返回并保留草稿。
- **气泡确认（Popconfirm）**：风险确认（关闭默认演练、删除/清空、不完整目录确认、清待核验、模式转抢课、替换蹲课等）统一用 `window.Popconfirm.show`（非模态浮层，一次性确认层，不算新增导航层级），不用原生 `window.confirm`，也不得用它承载主流程。

### 1.2 当前 DOM 并发层数结论

预设编辑器和我的课表在工作区内显示，可与目录并排。导入、确认或预约使用通用弹窗。

---

## 2. 全站骨架：侧栏、顶栏、双页、抽屉

DOM：`public/index.html` → `.app-shell` = 左侧 `.sidebar` + 右侧主区（顶栏 + `#workspacePanes` + 右抽屉 `#sideDrawer` + `#toast`）。行为：`public/lib/workspace.js`、`public/app.js` `bindEvents()`/`bindFeatureEvents()`。

```text
应用外壳
├─ 左侧栏（#workspaceNav，可收起 #toggleSidebarButton）
│  ├─ 档案管理 #profilesPage
│  ├─ 学业情况 #creditsPage
│  ├─ 未来规划 #planningPage
│  ├─ 课程目录 #catalogPage
│  ├─ 抢课 #grabTasksPage（初始页，仅 grab 模式任务）
│  ├─ 蹲课 #snipTasksPage（仅 snip 模式任务）
│  ├─ 选课预设 #presetsPage
│  ├─ 我的课表 #timetablePage
│  └─ 设置 #openSettingsButton（侧栏底部）→ 独立页 #settingsPage
│     ├─ 外观配色 #appearanceSettings → 浅色色卡、圆形色轮、色号、无限制调色、恢复默认
│     └─ 常规开关 #preferenceSwitches
├─ 顶栏（topbar）
│  ├─ 登录 #startButton ｜ 登出停止 #stopButton ｜ 展开日志/诊断 #toggleDrawerButton
│  ├─ 当前档案下拉 #profileSelect
│  └─ 引擎 #runtimeStatus ｜ 登录 #loginStatus ｜ 学分 #termCreditChip ｜ 预约 #appointmentBadge
├─ 工作区 #workspacePanes
│  ├─ #pane1（.pane-title + 页面）
│  └─ #pane2（点 #splitViewButton 才出现；#closeSplitButton 关闭）
├─ 右抽屉 #sideDrawer（诊断摘要、健康状态 browser/login/page/course、实时日志；复制诊断 #copyDiagnosticButton、清空显示 #clearLogsButton）
├─ 通用弹窗单例 #modalBackdrop > .modal-box（#modalTitle / #modalCloseButton / #modalBody / #modalFoot）
└─ toast #toast
```

### 2.1 顶栏每个入口的触发与接口

| 入口（DOM） | 用户动作 | 结果 | 关键接口 |
| --- | --- | --- | --- |
| 当前档案 `#profileSelect` | 切换档案 | 先停引擎/关浏览器；清任务选择、弹窗、预览、目录缓存；重渲染当前页 | `POST /api/profiles/:profileId/activate`；默认工作区 `POST /api/profiles/default/activate` |
| 引擎 chip `#runtimeStatus` | 只读状态 | 显示引擎是否运行（`snip`/`grab` 模式由各页按钮控制） | 状态来自 `/api/state` + SSE `/api/events` |
| 登录 `#loginStatus` | 只读 | 与引擎各自显示状态，正常为绿，等待、停止或未知为黄 | `/api/state` 与 SSE |
| 预约 chip `#appointmentBadge`（button） | 点击 | 打开“管理预约”/预约弹窗 | `GET /api/appointment` + `GET /api/state` |
| 登录 `#startButton` | 点击 | 打开统一认证，由本人登录 | `POST /api/login` |
| 登出停止 `#stopButton` | 点击 | 停止任务，清理受控浏览器登录状态并关闭 | `POST /api/stop` |
| 展开日志/诊断 `#toggleDrawerButton` | 展开/收起 | 健康状态（浏览器/登录/选课页/结果）、脱敏日志、复制诊断、清空显示 | 数据来自 `/api/state` + SSE；纯前端展示 |

### 2.2 侧栏与双页

- 八个页面是各自独立的 DOM 容器，在 `#pane1`/`#pane2` 间移动；`grabTasksPage` 与 `snipTasksPage` 各有完整工具栏、列表与历史区，不共享节点、无重复 id。每个 pane 有 `.pane-title`，点击 pane 标题可聚焦该页（`.is-active`）。
- 侧栏提供单页、双页与交换。点击或键盘聚焦决定下次替换哪一侧。双页分隔条可拖动至 20%–80%，方向键微调，双击均分，Esc 撤销拖动。分隔条中心定位、指针捕获释放与取消行为沿用 Quilt DOM 的实现方式（niko-dellic/quilt，e0faf29，packages/dom/src/renderer.ts）。
- 每侧页头 × 只关闭本页，保留另一页。全部关闭后隐藏页头，侧栏任选页面恢复单页。
- 页面切换钩子（`renderWorkspace`）：隐藏 `profilesPage` 清空 `#profileOverview`；隐藏 `creditsPage` 清空 `#creditBudget`；隐藏 `catalogPage` 调用 `clearCatalogPage()`；并刷新倒计时。

---

## 3. 八页操作树

每页按“页面从上到下”的顺序列主入口；缩进即层级。`→` 后是结果/接口。详细接口见 §7，失败恢复见 §9。

### 3.1 抢课页与蹲课页（`#grabTasksPage` / `#snipTasksPage`，原选课台拆分 #1445）

- **两页独立 DOM 与状态**：每页内部元素用唯一前缀 id（如 `grabCourseRows`/`snipCourseRows`、`grabTaskSearchInput`/`snipTaskSearchInput`）加规范 `data-ui` 键；`app.js` 用 `_taskUi(mode, key)` 和 `visibleCourses(mode)` 按模式渲染两份表，一次 `renderTaskTable()` 同时刷新两页，保证双页并排时都实时更新。勾选集合为 `selectedIdsByMode = { grab, snip }`，搜索、状态筛选、备选折叠、批量停用/恢复/删除、加入预设、导出历史均只作用于本页勾选与本模式任务。旧模式值经 `Rules.storedTaskMode` 归一（rush→grab 上抢课页，watch→snip 上蹲课页）。
- **已完成历史**：按 `mode` 分到各自页（导出只导出本页筛选结果）；因后端 `DELETE /api/completed` 为全量清空，两页「清空」确认文案明确说明会清空包含抢课与蹲课的全部历史。
- **行内单按钮双向转换**：每行仅一个 `data-action="toggle-mode"` 按钮（抢课行「改为蹲课」、蹲课行「改为抢课」），调 `toggleTaskMode` → `PATCH /api/courses/:id/mode`（body `{ mode, profileId, startAt? }`）。抢→蹲不弹确认立即移动两页；蹲→抢确认北京时间开抢时间。受保护状态禁用并双重拦截：待核验（`pendingVerification`/`needsVerification`/待核验状态）、`verifyBeforeRetry`、`submissionInFlight`、`checking`/`verifying`、首选/备选分组（`fallbackFor`/`fallbackIds`）、替换成员 `replacement`；按钮 title 写明禁用原因。后端 `patchCourse` 另有校验。
- **预约与设置/添加**：预约入口按入口 `mode` 取本模式勾选集（`selectedIdsByMode[wantMode]`），本页 0 勾选时绑定本模式全部任务，不受另一页勾选串扰造成空交集；`openAppointmentModal` 仅在 `presetsPage` 可见时推断 `fromPreset`，并用 `_apptOpenSeq` 序号令牌拦截异步在途的旧打开请求。两页「时间间隔设置」共用全局设置弹窗，演练徽标双页同步；「添加教学班」弹窗默认模式取入口所在页。「加入预设」取本页勾选并跳转预设独立页草稿（不带另一页目标）。
- **双页并排**：抢课页「并排蹲课」与蹲课页「并排抢课」按钮调用 `workspace.openAdjacentPage(other, { side: 'right' })`，直接形成左抢右蹲（或左蹲右抢）并排；侧栏「双页」按钮、`#splitViewButton` 原逻辑保留。
- **无替换蹲课冲突与诊断码提示（对接后端 #1474 契约）**：当蹲课任务 `status==='paused'` 且 `lastResult.diagnostic.code==='snip_needs_replacement'`（或 `snipReplacementSuggested===true`，排除待核验保护）时，前端自动弹出一次「无替换蹲课遇到课程冲突」弹窗（`_maybePromptSnipConflict`）：说明仅暂停这几门、不自动退选；主按钮「设置替换型蹲课」预选这批冲突任务到 `selectedIdsByMode.snip` 并跳转蹲课页直接调用现有 `configureReplacement(ids)`。防刷屏规则：弹出前即按 `id|code|checkedAt` 记录到 `snipConflictPromptedKeys` 去重（同一结果重复 SSE/关闭弹窗不重弹，`checkedAt` 更新才视为新事件），已有其他弹窗打开时 500ms 延迟重试且不覆盖他窗；切档清空去重集与定时器，`destroy()` 清理定时器。其余 5 个提示码（`snip_credit_insufficient`、`snip_credit_unknown`、`snip_peer_conflict`、`snip_replacement_other_conflict`、`snip_original_withdrawn`）不自动弹窗，在该行状态列显示中文短标签（`.snip-diag-hint`）并在 `title`/最近结果列展示后端完整中文原因。

每页按“页面从上到下”的顺序列主入口；缩进即层级。`→` 后是结果/接口。详细接口见 §7，失败恢复见 §9。

```text
抢课页 #grabTasksPage（L1，仅 grab 任务） / 蹲课页 #snipTasksPage（L1，仅 snip 任务）
├─ 本页工具栏
│  ├─ 导入清单（本页 data-ui="importCourseListButton"）→ 弹窗“导入课程清单”（L2，见下）
│  ├─ 时间间隔设置（本页 settingsButton）→ 弹窗“时间间隔设置”（L2）
│  └─ 演练切换徽标（本页 dryRunBadge，双页同步，关闭需确认）→ PATCH /api/settings
├─ 本页筛选与批量行
│  ├─ 本页搜索框 + 状态筛选（仅过滤本模式列表）
│  ├─ 停用选中 / 恢复选中 → 仅批量处理本页勾选任务 POST /api/courses/batch-status {ids, action}
│  ├─ 批量删除（红，确认；仅本页勾选及折叠组内确认补充的本地任务，不退选）→ POST /api/courses/batch-delete
│  └─ 添加教学班 → 弹窗（L2，模式默认本页 mode）→ POST /api/courses
├─ 本页活动任务面板（可折叠 toggleTasksButton，显示 activeCountBadge）
│  ├─ 本模式运行栏（按钮文案：停止）
│  │  ├─ 抢课页：预约抢课 / 开始抢课（绿）/ 停止（黄，只暂停任务不关登录窗）→ POST /api/appointment 弹窗 或 /api/start|stop {mode:'grab'}
│  │  ├─ 蹲课页：预约蹲课 / 开始蹲课（绿）/ 停止（黄，只暂停任务不关登录窗）→ POST /api/appointment 弹窗 或 /api/start|stop {mode:'snip'}
│  │  ├─ 加入预设（仅本页勾选目标）→ 进入预设页合并草稿（见 §4.1）
│  │  ├─ 蹲课页专属：替换型蹲课（#snipPreviewButton）→ 按本页蹲课勾选设置顺位与原课，或解除整组
│  │  ├─ 全部折叠备选 / 全部展开备选（仅本模式备选组）
│  │  └─ 并排蹲课（抢课页）/ 并排抢课（蹲课页）→ workspace.openAdjacentPage 双页并排
│  └─ 本模式任务行
│     ├─ 勾选 / ↑↓ / order 输入 → 本页勾选隔离，首选整组排序、备选组内排序 POST /api/courses/reorder
│     ├─ 拖拽三热区（`resolveDropZone`）：上/下边缘热区（插前 `before`/插后 `after`，2px 分割线）→ 首选整组插入或备选同组/跨组移入（备选拖到首选下缘线即成为其第 1 备选；后端 `fallbackIds` 同步更新顺位）；行中央热区（`attach`）停留满 3 秒出现绿色就绪胶囊后松手 → `assignTaskFallback` 挂入该首选备选末尾（未满松手不挂并提示，离开行取消；仅抢课页同学期可挂，蹲课页中央显示不可挂原因）
│     ├─ 行首 `组号-优先级` 徽章（如 `1-0` 首选、`1-1` 备选；无备选也为 `G-0` 格式）
│     ├─ 待核验行：核验 → POST /api/courses/:id/verify；清标记（确认）→ POST /api/courses/:id/clear-pending（转换按钮禁用）
│     ├─ 普通行：停用 / 恢复 → PATCH /api/courses/:id {paused}
│     ├─ 抢课首选行：备选 → 弹窗动态备选清单（加号添加、↑↓、拖拽分割线排序、移除）→ PATCH /api/courses/:id {fallbackIds}
│     ├─ 单按钮 改为蹲课（抢课行）/ 改为抢课（蹲课行）→ PATCH /api/courses/:id/mode {mode, profileId, startAt?}（受保护态禁用）
│     └─ 删除（仅本地任务；分组禁用）→ DELETE /api/courses/:id
├─ 本模式已完成历史面板（本页搜索/导出；清空确认提示含两种模式）→ DELETE /api/completed
└─ 空状态提示 / 本模式目录核对横幅
```

**弹窗：导入课程清单（`openCourseListModal`）**

```text
导入课程清单（L2；入口按钮“导入清单”，长说明在 title；无档案时先新建档案）
├─ 第 1 步：粘贴 course-list JSON 或选择文件（预览差异）
│  ├─ POST /api/profiles/:id/course-list/preview（新增/移出/不变/变更 + 受影响旧目标提示）
│  ├─ 勾选“我确认当前档案是本人（脱敏）…并同意按预览更新候选课程” → 按钮“更新清单并选班”（绿 success）→ POST /api/profiles/:id/course-list/apply（baseFingerprint + confirm）→ 同弹窗进入第 2 步
│  └─ 无档案时：新建个人档案后继续 → 新建个人档案弹窗 → 取消回原弹窗（onDismiss），创建成功回本弹窗
└─ 第 2 步（同弹窗内切换）：第二步：匹配候选并确认具体教学班与实验班
   ├─ 载入虚构候选目录（演练）/ 选择教学班目录 JSON → 按课程选目标班、模式、开抢时间、学期、批次、实验班
   ├─ 加入前预检 → 未通过显示原因（冲突/条件不满足），不加入任务
   ├─ 将所选班级加入任务表（绿 success）→ POST /api/courses/batch-add
   └─ 在课程目录中匹配清单 → 关闭弹窗，跳转目录页（catalogPage）
```

**弹窗：手动添加任务（`openQuickAddModal`）**

- 字段：课程号、教学班号（非课程号，必填）、所需实验班号（本人指定）、上课时间地点（可选）、学分（启用学分上限时必填）、模式（蹲课/定时抢课，默认取入口所在页模式，仍可手动改）、开抢时间（仅抢课）、学期/批次（可选）。
- 按钮“核对并加入任务”（绿 success）→ `POST /api/courses`（带 `confirmed:true`、`profileId`）；成功提示“已加入本地计划（未向学校提交）”。不会自动选首个实验班。

**弹窗：备选清单（`openFallbackModal`）**

- 标题「备选清单 · 首选 `<课程号> / <教学班>`」。动态列表 `#fallbackEditList`（`.fallback-edit-row[data-fallback-edit-id]`）展示全部备选，徽标 `优先级 1..N`；每行支持 `↑`（`.fallback-move-up`）、`↓`（`.fallback-move-down`）、`移除`（`.fallback-edit-remove`）及拖拽上下半区 2px 插入线排序。
- 底部加号添加栏：`#fallbackCandidateSelect` 选同学期可用抢课任务 + `#fallbackAddButton`（`＋ 添加`）；达到 `Rules.MAX_FALLBACKS`（99）时禁用添加并提示超限，不静默截断。
- 保存按钮 `#saveFallbacks` → `PATCH /api/courses/:id { profileId, fallbackIds }`（一次提交完整有序数组，后端写 `fallbackRank` 并暂停移出成员）；全部移除后保存即解除分组。备选仅在首选明确满员后才按顺位尝试；0 级首选跨组优先于所有 1/2/3… 顺位，无「空手组保选」特殊插队。

**替换型蹲课（`configureReplacement`）**

- 停止后按勾选顺位绑定同一学期、同一批次的独立蹲课任务，确认原课或至少两个候选。绑定原课后须先解除才能手动改模式。删除前须解除替换组。
- 活动表按 `replacement.group` 合并候选，按 `replacement.rank` 升序显示，徽章优先级为顺位减一。组序取首选的顺序号，筛选和折叠沿用完整列表的组号。首选移动整组，备选箭头与边缘拖动限于组内，直接编辑数字写入整组顺序号。预设和活动表共用 Rules.stepGroups，唯一备选的两个箭头均禁用。活动表筛选隐藏的组保留原槽位。
- 正式执行时先核对身份和完整已选，选中新班并核验后，精确匹配原课所在行的课程、教学班、实验班与批次，再执行退选并重新查询。保留更高顺位，把新班作为下一次替换的原课。身份变化、结果缺页、退选不明或中途重启时转人工核对。演练零提交。

**弹窗：时间间隔设置（`openSettingsModal`）**

- 抢课页或蹲课页工具栏「时间间隔设置」配置蹲课最短和最长间隔、抢课动作间隔及自动确认，修改后点击「保存设置」。
- 侧栏底部「设置」提供每分钟检查登录、跳过批次和开抢时间等待、关闭普通提交学号提示、隐藏默认工作区。独立设置页支持单页和双页，每行左侧为名称与说明，右侧为即时保存的开关。保存期间锁定列表，失败恢复原值，切档后忽略上个档案的响应。跳过等待仍遵守截止时间和重试间隔。
- 设置页首次从 `state.appearance` 初始化外观。七张色卡和色轮共享 `public/lib/appearance.js` 的规则。色轮中心白、外圈彩色，对径色相相差 180°。默认将取色限制在 HSL 明度 91%–95%、饱和度 ≤60%，另允许默认浅灰。开启无限制调色后可调明度，关闭时自动收回到浅色范围。指针拖动实时预览，松开才保存，取消拖动恢复原色。色卡、键盘、色号和开关按操作顺序保存，失败回到最近一次成功值。
- 关闭默认演练需 Popconfirm 气泡确认（危险红实心）；保存 → `PATCH /api/settings`。

**失败/恢复要点**：提交结果只认精确核验；`待核验` 行只允许“核验/清标记”；`清标记` 必须人工确认“已到官网核对未选上”；停止/切档时在途提交保留为待核验；登录失效、429 限流、批次截止均有专门状态与退避（§6、§9）。

### 3.2 学业情况（`#creditsPage`）

```text
学业情况（L1）
├─ 本学期抢课额度
│  ├─ 文本：学期 · 已选 X · 上限 Y（或“尚未设置”）
│  └─ 核对学分 → 弹窗“学分核对与编辑”（L2，见下）
├─ 学校学业记录
│  ├─ 本地学业存档 → 读取当前档案及学号的学业完成明细
│  ├─ 学业完成查询 → 页内「学业完成情况」→ 优先读取本机存档，主动重读时查询学校
│  ├─ 历次成绩查询 → 页内学业历史 #academicHistory→ POST /api/grade-history 先查本地，缺档再查学校
│  └─ 查看学分计划 → 未来规划（§3.3）
├─ 学分核算（全部本地文件，不上传）
│  ├─ 选择培养方案（curriculum-plan v1）→ 当前档案本次会话的 _auditProgram
│  ├─ 导入学校 XLSX → 预览、确认 → POST /api/grade-history/import → 历次成绩 → 按方案核算
│  ├─ 打开核算文件（credit-audit v1）→ 仅本地预览
│  └─ 清除预览 → 清 #auditPreview，重置 program
└─ 三方核算 → 核对学校汇总、成绩明细和方案间的差异（§12）
```

**学分核对与编辑（学业情况 → 核对学分 → `openCreditModal`）**

- 字段：学期、已选学分、上限；有档案且未运行时自动读取（`POST /api/term-credits {profileId}`）；`重新读取`；保存 → `PATCH /api/settings`；三项清空可关闭学分上限。
- 任务运行时禁止读取/编辑/保存，并显示“任务运行中，请先停止任务后再读取或修改学分”。
- 读取结果来自选课系统页面顶部；仅保存到当前档案设置；切档后旧响应丢弃。

**页内学业历史（`openGradeHistory`）**

- 当前档案优先读取 `grades.json`。缺少存档或点击「重新读取」时，先完成认证，再发 `POST /api/grade-history {profileId, accountId}`。
- `GradeViews.render` 依次显示已通过学分表、历次成绩（默认，原七列，保留补考重修）、学生最好成绩表（按历次成绩推算）、学期 × 课程群已修学分、培养方案。交叉表只计首次通过，缺课程群的单列，行列合计均为去重学分。培养方案表对照历史修读结果。
- 若学业页已选培养方案且成绩数据完整：出现 `按方案 <programId> 核算` → 本地生成 student-academic-record 调 `CreditEngine`/`PlannerPreview`，渲染到 `#auditPreview`。
- 查询失败时显示红色错误提示，可点「重新读取」重试。

**页内面板「学业完成情况」（`openAcademicDetails`、`#academicPanel`）**

- `POST /api/academic-progress {profileId, includeDetails:true}` 主动重读。学校计算时间更新后原子写入 `profiles/<profileId>/academic-progress.json`。失败时用 `GET /api/academic-progress?profileId=` 回退本机存档并显示红色错误。
- 展示学校的学分要求、已修、在读与分类汇总。点击「查看学分计划」进入未来规划。
- 顶部操作区的 `#academicRefreshButton` 标为「重新读取学业完成情况」：绿色实心（`.btn-fill-green`）+ 16px 转向箭头图标文字按钮，内边距 9/16、字号 13.5px 比常规按钮大一档；点击以 `{profileId, includeDetails:true}` 主动向学校查询，只有学校上次计算时间更新才替换本地存档。
- 无档案：提示先新建档案。

**失败与恢复**。查询学校数据前先完成学校统一认证。切档或关窗后丢弃旧响应。学业查询失败时显示红色错误并回退本机存档。成绩查询失败时保留上次存档。本地预览文件超过 2 MiB 或格式错误时保留已有预览（见 §9）。

### 3.3 未来规划（`#planningPage`）

```text
未来规划（L1）
├─ 学分计划 #creditPlan → 课程名称、学分、计划学期、课程类别、课程组、修读状态
├─ 逐课程群规划 #planningGroups → 筛选分类、预设和目录 → 对照候选、已修和剩余学分
│  └─ 去目录选班 → 携带学期、课程群、目录、预设和已选记录 → 只看可选
├─ 按培养方案缺口选课 #catalogGaps → 展开后点击分类筛选目录
├─ 理想学习计划
│  ├─ 选择 planFile（ideal-study-plan v1）→ 仅本地解析预览 #planPreview
│  ├─ 本期预设对比 → 选计划学期或候选清单 → 同学期首选、缺课、学分差异、额外课程
│  ├─ 目录匹配 → 按所选学期、规范化课程名和学分筛课，带入目标预设
│  └─ 清除预览、切档或修改学号 → 清空预览和临时计划筛选
└─ 当前档案的候选清单
   ├─ 显示候选数 #candidateCount、清单表 #planningCourses
   ├─ 导入候选清单 → 弹窗“导入课程清单”（同 §3.1）
   └─ 匹配课程目录 → openCatalogPage(true)：跳目录页并只显示清单课程
```

- 计划预览仅驻留在本次工作台内存。优先匹配选课学期，待定占位单独计数，备选班不抵扣缺课。同名但学分不同的课程单列核对。
- 学业、规划和目录共用当前档案的预设。选择预设时沿用 `PUT /api/presets/selection/current` 保存选择，逐课程群规划只显示学校选课学期的预设，也可切到“仅看学校进度”。

### 3.4 档案管理（`#profilesPage`）

```text
档案管理（L1）
├─ 当前档案联动 → 学期与学分、候选与预设数、学业存档时间 → 学业完成 / 与本期预设对比 / 培养方案推荐目录
├─ 本机档案
│  ├─ 当前档案名 #profileLabel
│  ├─ 新建个人档案 → 弹窗“新建个人档案”（L2）→ POST /api/profiles → 创建并激活
│  ├─ 编辑档案信息 → 弹窗“编辑档案信息”（L2）→ PATCH /api/profiles/:profileId/info（默认工作区/未绑定档案禁用）
│  ├─ 导入档案 → 选文件 → 弹窗“导入档案预览与确认”（L2）→ preview → confirm
│  ├─ 导出当前档案（完整备份，含本机学号与待核验）→ GET /api/profiles/:profileId/export
│  └─ 导出分享副本（本地另造新 profileId，名“共享课程档案”，清空 accountId 与待核验）→ 下载 JSON
├─ 档案概览 #profileOverview（名称、脱敏学号、学校、任务数、清单数、当前标记）
└─ 导入档案预览弹窗内：可改昵称/学校/学号、“作为新档案导入”、更新预览、确认 checkbox → POST /api/profiles/import
```

- **编辑档案信息**：显示名称、学校、本人学号（1–20 位数字，保留前导零）；学号与网页登录不一致时仅提示不拦截（编辑弹窗与选课前/提交后都会提示）。
- **新建个人档案**（按钮“新建档案”，弹窗标题“新建个人档案”）：显示名（可选昵称）、学号（必填）、学校；成功后切到新档案。当前 `openNewProfileModal(onCreated)` 把 `onCreated` 同时作为 `onDismiss`：点“取消”会回到来源弹窗（预设/预约/清单导入），创建成功则关窗后带新档案回调。
- **导入档案**：`POST /api/profiles/import/preview` → 可编辑资料并选择“作为新档案导入”避免覆盖 → 勾选确认 → `POST /api/profiles/import {confirm, activate}`（带 `baseFingerprint` 防并发漂移）。分享副本的学号为空，导入时由接收方填写本人资料。
- 默认工作区未绑定个人档案时，不能编辑学号；提示先新建或导入。

### 3.5 课程目录（`#catalogPage`）

```text
课程目录（L1）
├─ 目录工具条（静态）
│  ├─ 培养方案推荐 → GET /api/academic-progress?profileId=当前档案 → 按缺口课程号、同学期预设及可选条件筛选目录快照
│  ├─ 批次清单折叠处用一个按钮切换左侧或上方
│  └─ 最大化 / 还原 #catalogMaximize
├─ 目录工作区（renderCatalogPage 生成）
│  ├─ 实时读取条 liveBar
│  │  ├─ 校区信息 #liveCatalogCampusInfo（深色粗体 #1f2937/700 显示校区名，如“番禺校区”，无“校区：”前缀；无校区名时显示“校区待查询”或“校区 <代码>”，title 为校区代码）
│  │  ├─ 状态 #liveCatalogStatus（如“已加载 N 个批次”）
│  │  ├─ 刷新批次 → POST /api/catalogs/context（只读，不保存）
│  │  ├─ 批次下拉 #liveCatalogBatchSelect（宽度按最长批次名自动测算，单行，上限 620px）；课型下拉 #liveCatalogTypeSelect（TJKC/XGXK/FANKC/QXKC，默认 XGXK）
│  │  ├─ 查询本批次已选课 #syncSelectedButton → POST /api/selected-courses/sync {profileId,batchCode}
│  │  ├─ 从选课系统读取并保存 → POST /api/catalogs/read（保存快照到个人目录库）
│  │  └─ 公告 #liveCatalogNotice（读取/同步状态，role=status）
│  ├─ 折叠“批次清单” details.catalog-sources（L2 折叠，默认展开）
│  │  ├─ 全选 #selectAllCatalogs
│  │  ├─ 导入快照（蓝 soft）→ 文件 → 弹窗“目录快照导入预览”（L2，见下）
│  │  ├─ 载入虚构目录示例（仅演示环境，内存中）
│  │  ├─ 删除全部快照（红 soft，确认）→ POST /api/catalogs/batch-delete
│  │  └─ 快照列表 #catalogSourceList（勾选 / 导出 / 删除；单个删除有确认 → DELETE /api/catalogs/:id）
│  ├─ 筛选行
│  │  ├─ 分类/课程群 #catAcademicGroup（有学业存档或从逐课程群规划带入时启用）
│  │  ├─ 只看可选 #catAvailableOnly / 只看清单课程 #catPlannedOnly / 隐藏已选 / 隐藏冲突 / 隐藏已满
│  │  ├─ 关键词 #catKeywordInput，紧接课程群和筛选项
│  │  ├─ 左侧分页与勾选数：每页 10/20/50/100/全部/自定义（默认 20）、上一页/下一页、#catalogRowCount、已勾选数
│  │  └─ 右侧 #catalogPresetSelect 紧邻「投入预设」→ addCheckedCatalogRowsToPreset
│  ├─ 作用域 #catalogScope（全部方案课程 / 当前分类 + 取消分类筛选）
│  ├─ 不完整提示 #catalogIncompleteBanner（不完整目录仍可浏览；投入前需确认）
│  └─ 结果表 #catalogRowsBody：全选 #catalogCheckAll；列：勾选、课程/教师、课号/班号、学分、时间地点、人数/容量、批次/类别、状态
│     └─ 行内实验班选择（含实验班课程需选具体实验班才能投入）
└─ 弹窗“请选择预设”（无已选预设时）
   ├─ 返回选择 → 关闭弹窗
   └─ 用勾选课程新建预设 → 右侧选课预设草稿 → 保存 POST /api/presets
```

**目录直投（投入预设）分支：**

1. `checkedCatalogTargets()` 从勾选集合取目标：跳过已选课程；跳过“含实验班但未选定具体实验班”；缺课型不猜；返回 `{targets, skipped, keys}`。
2. 无当前档案 → 打开选课预设页（内部提示先新建档案）。
3. 已选预设 → 合并目标（学期不一致 toast 提示；重复跳过）；目录不完整时 Popconfirm 气泡确认并标 `catalogConfirmed`；写 `PUT /api/presets/:id`（带 `expectedUpdatedAt`）；成功后清除已投入项的勾选，openPair 保持左侧目录并立即刷新右侧对应预设。已有草稿按预设 ID 合入新增行，保留编辑内容与勾选，切档清空。
4. 未选预设 → “请选择预设”弹窗 → 用勾选课程新建预设 → 预设编辑器草稿（`_catalogKeys`）→ 保存 `POST /api/presets`。

**弹窗：目录快照导入预览（`handleCatalogSnapshotImport`）**

- 显示摘要与完整性警告；按钮：`仅…快照浏览器临时浏览（不落盘）`（本地内存）与 `确认保存到个人快照库` checkbox（不完整目录需勾选确认）→ `POST /api/catalogs/import/preview` / `POST /api/catalogs/import {confirm:true, profileId}`；`返回目录浏览器` 关闭。

`renderCatalogPage` 在未来规划页提供 `#catalogGaps`。展开后可点课程群筛选目录。课程目录开启双页时，默认与未来规划并排。

---

## 4. 预设与预约共用分支

### 4.1 选课预设（`openPresetsPage`）

```text
入口：侧栏选课预设 ｜ 加入预设 ｜ 课程目录投入预设或新建
└─ #presetsPage（L1）
   ├─ 左栏：预设新建 / 导入（选 JSON 文件）
   │  └─ 导入 → 弹窗“导入选课预设”（L2 临时层，带“返回预设”；onDismiss 回选课预设并保留 activePresetDraft）→ POST /api/presets/import/preview → 勾选“本人确认导入该预设到当前档案” → 确认导入（蓝 primary）→ POST /api/presets/import {confirm:true} → 刷新预设页
   ├─ 左栏：预设列表 #presetListBox（项数/学期/批次前缀）→ 点击切换当前草稿
   ├─ 右栏：编辑器 #presetEditorBox
   │  ├─ 预设名称、学期、默认批次、开抢时间（北京时间）
   │  ├─ 动作栏
   │  │  ├─ 保存 → 新建 POST /api/presets；已有 PUT /api/presets/:id（expectedUpdatedAt 乐观锁）
   │  │  ├─ 另存为 → 名称+“（副本）” → POST /api/presets
   │  │  ├─ 导出 → GET /api/presets/:id/export
   │  │  ├─ 查看课表 → 我的课表（带当前草稿）
   │  │  ├─ 加入活动任务（N）（绿 success）→ 勾选子集应用 → POST /api/courses/batch-add
   │  │  ├─ 按此预设预约 → 弹窗“按预设预约”（L3；关闭/返回走“返回预设”，onDismiss 重开管理弹窗并保留草稿）
   │  │  └─ 删除（确认；危险红）→ DELETE /api/presets/:id
   │  ├─ 从当前任务导入目标 / 手动加一行 / 实验班列显隐
   │  ├─ 目标表：勾选、组序（含拖柄）、操作、课程名称、上课时间与地点、教师、学分、模式、课程号、班号、批次、课型、实验班
   │  │  ├─ 左侧操作列按行提供改为备选、变更归属、添加备选、上移、下移和移出预设
   │  │  ├─ 首选行「＋ 备选」按钮 → `openPresetFallbackPicker`（L2 弹窗：勾选预设内独立目标 / 任务表未入组候选，或手动录入教学班；连续录入保留勾选；超限拒绝）→ 插入到该首选正下方连续排 rank
   │  │  ├─ 三热区拖拽（`planEditor` + `public/lib/fallback-drag.js`，按用户 #1825 恢复中央停留挂备选）：上/下边缘热区（`before`/`after`，`edge=min(max(8,0.22h),16)`px）仅高亮 2px 分割线（`.drop-line-before` / `.drop-line-after`），松手即按线位置插入、不启动计时：首选按组块在组间移动，备选同组调序或跨组插入，备选拖到首选上缘线脱离为独立首选组、拖到首选下半区线立即插为该组第 1 备选；行中央热区（`attach`）高亮目标组（`.drop-attach-group`/`.drop-attach`）并在课程格内悬浮倒计时胶囊（`.drop-countdown`，`position:absolute` 不撑行），连续 `dragover` 同组不重置计时，满 3 秒（`.is-ready`）松手挂入该组首选备选末尾，未满松手不挂并 toast 提示，离开行 `dragleave` 或移至分割线热区立即取消；挂备选与跨组并入经 `canAttachFallback` 校验（仅同学期定时抢课、禁蹲课混入、禁首选带组并入、禁重复班号、≤99 上限），重绘/切档/`destroy()` 通过 `onCleanup` 释放计时器；`window.__fallbackHoverMs` 仅供测试缩短时长；所有落点同步连续重排 `fallbackForOrder`/`order`
   │  │  ├─ 编号与上限：`.plan-priority-badge` 显示 `组号-优先级`（首选 `G-0`、备选 `G-1..G-99`，无备选也带 `G-0`），统一上限 `Rules.MAX_FALLBACKS = 99`（共享常量），满员组禁用加号并在拖拽中央热区提示超限原因
   │  │  ├─ 布局、行高与行点击（#1824/#1826，t3klgy）：`table-layout: fixed` 总宽 1478px，课程/时间/教师/编号各自独立列；常规行高 40px；课程名 14px 加粗（`#111827`）；操作格固定五槽位（归属下拉或空占位 78px ｜ ＋备选或空占位 48px ｜ ↑ 24px ｜ ↓ 24px ｜ 移出 34px，gap 4px，内宽 224px，格内边距左 6 右 18，列宽 248px），首选/备选/蹲课行的 ↑↓移出 x 坐标完全一致、备选与蹲课自动空出对应槽位；移出按钮右缘与课程名输入框左缘净空白约 28px；上课时间与地点列宽 300px，允许换行完整显示（`white-space:normal`、`text-overflow:clip`，无省略号截断，常见两行时行高约 42.2px、超长自然撑高完整容纳），教师列单行省略可悬停/聚焦看原文；点击行内非按钮/下拉/勾选框/可编辑输入/拖柄的任意位置（含只读课程名、时间文本、组序徽章、单元格空白，非折叠选区除外）切换该行勾选，直接点勾选框只原生切换一次；980、1920 与双页窄栏均在 `.preset-table-scroll` 表内横滚且左侧勾选/组序/操作列首屏可见；备选蓝线强调在课程名称格左缘
   │  │  └─ 必填列只读；手填行可编辑（保存后锁定）；组序仅作显示，idx/order/fallbackForOrder 仍按原逻辑处理
   │  └─ 校验：名称/学期/默认批次/至少一个目标/课程名/课型/学分>0/含实验班需具体实验班号；错误显示在 #presetMsgBox 或 toast
   └─ 关闭按钮 → closeModal
```

- 数据模型：`normalizePreset`（v1/v2 兼容），目标含 `courseNumber`、`teachingClassId`、`testTeachingClassId`、`teachingClassType`、`campus`、`isMajor`、`mode`、`term`、`batchCode`、`credit`、`place`、`order`、`fallbackFor` 等；组内备选用 `fallbackFor` 关联首选。
- 学期与当前目录不一致时提示；重复目标跳过；保存后更新目录预设选择与当前草稿。
- 入口与标题：任务“加入预设”打开同名弹窗；预设页“选课预设”；导入预览“导入选课预设”；预约弹窗“按预设预约”；编辑器按钮为“按此预设预约”“加入活动任务（N）”；目录按钮“投入预设”；任务页入口“导入清单”打开“导入课程清单”。

### 4.2 应用内预约（`openAppointmentModal(options)`）

```text
入口：任务页“预约抢课/预约蹲课” ｜ 顶栏预约 chip（管理）｜ 预设编辑器“按此预设预约”
└─ 弹窗（标题：管理预约 / 按预设预约 / 预约抢课 / 预约蹲课；L2，从预设打开时 L3）
   ├─ 无当前档案分支：提示绑定个人档案 → “新建个人档案后继续”（打开新建档案弹窗）→ 关闭
   ├─ 有档案：并行拉 GET /api/state + GET /api/appointment（显示当前预约、问题 banner、到期倒计时）
   ├─ 当前预约卡片：状态 scheduled / expired-pending-confirm / fired / failed；绑定任务数；设定时演练状态
   ├─ 问题 banner（appointmentProblems：任务被删除/停用、条件变化、已过期等）
   │  └─ 重建预约 → 重新选择任务子集（复选列表）→ 确认保存新预约（POST /api/appointment/reconfirm）
   ├─ pending 分支 banner → “立即启动原预约任务” → POST /api/appointment/reconfirm {profileId, appointmentId, confirm:true, runNow:true}
   ├─ 时间输入 #apptTimeInput（北京时间日期时间）
   ├─ 范围说明（绑定任务/模式/演练或自动确认关闭提示）
   ├─ 保存按钮（创建 / 改约 / 替换）→ POST /api/appointment 或 /reconfirm {profileId, appointmentId, scheduledAt(ISO), confirm:true, taskIds, mode}
   ├─ 取消预约（红 danger；仅有效 scheduled/pending；不弹二次确认）→ DELETE /api/appointment 或 POST /api/appointment/cancel → 重开弹窗
   └─ 关闭 / 返回预设（fromPreset 时按钮为“返回预设”）→ dismissModal；fromPreset 时 onDismiss 重开选课预设
```

- 每档案仅一份预约；写入 `state.json` 并由服务端定时器恢复/触发；重启后已过期预约一律 `expired-pending-confirm`，绝不自动补跑，需本人确认（执行、改约或取消）。
- 预约到点条件：任务仍有效、模式匹配、演练开关按设定时状态执行；演练开启时只演练不提交。
- 自动确认关闭时提示先开启；任务运行中不可新设预约；保存/取消后重新加载预约弹窗。
- 选择任务子集时整组备选一起绑定；缺失任务数在重建时显示。

### 4.3 我的课表（`#timetablePage`，`public/lib/timetable-panel.js`）

```text
入口：侧栏“我的课表” ｜ 选课预设“查看课表”（带草稿）
└─ 独立课表页（L1）
   ├─ 顶部：标题“我的课表”、学期 #timetableTerm、周次 #timetableWeek
   │  ├─ 切换学期 → 预读本地存档并补查匹配目录 → 按最后选择更新课表。预读失败时恢复原学期并提示错误
   │  │  └─ 等待期间保留原视图，可继续切换学期，暂停切周、只看首选、导出和打印
   │  ├─ 读取课表 #readSchoolTimetable → POST /api/school-timetable → 更改、选择学期、确定、核验、保存
   │  ├─ 读取学分 #readTimetableCredits → POST /api/term-credits（仅本次预览，不保存、不再开弹窗）
   │  ├─ 导出离线 HTML #exportTimetableButton → 下载前若课表已重绘，取消过期导出
   │  ├─ 打印课表 #printTimetableButton
   │  └─ 返回选课台 #closeTimetableButton → 单页返回来源页，预设预览返回预设。双页独立课表将焦点交给另一页，继续加载当前学期
   ├─ 依次为本期已选、活动已选、只看首选、选课预设和过往学期，默认来源仅本期已选
   ├─ 只看首选 #timetablePrimaryOnly（默认勾选）
   ├─ 状态 #timetableStatus；周视图 #timetableView（并排冲突标红，点击/键盘看详情）
   └─ 空已选提示“请点击「读取课表」”
```

- 教务学期菜单从学号前四位的入学年起，最多四个学年，截止当年。每年含第三学期（暑期），无法判断入学年时按最近四年显示。
- `timetable-panel.js` 优先读取当前档案中学期最新的数据。同学期优先教务课表，否则用 `/api/state` 中按学号隔离的已选快照。选课核验成功时写入快照，批次完整同步时更新。过往学期合并学业和已加载的成绩，缺时间时单列。课表冲突和学分由 `timetable.js` 计算。
- 读取课表与认证后续读共用教务入口。优先从教务首页点击「我的课表」，等待原页跳转或学校新开的课表页，使用学校本次生成的入口。已有正常课表页时原地刷新。若仍遭拒绝（403），提示从教务首页打开课表后重试，保留原存档。
- `readSchoolTimetable` 每次刷新教务课表。指定学期时点击「更改」、选择学期并确认，等待目标学期稳定。前后核对学号和学期，只有学校明确显示无课才允许清空该学期。缺班号的本地标识只用于合并时段。明细模式按列名读取，分页时核对记录范围、总条数、总页数与重复行。页码先于课程行更新时等待新数据，缺页或学期、身份变化时放弃整次结果。

---

## 5. 共用登录、成绩、学业与学分读取

### 5.1 统一登录与共用浏览器上下文

| 入口 | 打开的系统 | 本地接口 | 当前行为 |
| --- | --- | --- | --- |
| 顶栏「登录」 | 统一认证 | `POST /api/login` | 打开或复用当前档案浏览器 |
| 目录、已选、学分、学业、历次成绩、课表 | 选课系统或对应的教务查询页 | `POST /api/login {profileId, target}` | 本人认证后继续原读取，停在认证成功页或教务首页时补跳一次教务目标页 |

- `waitForSchoolLogin` 通过登录响应与 SSE 等待 `runtime.login` 变为 `ok`，成功后继续原查询并保留登录窗口。等待期间切档、改学号、关闭查询、停止登录、未获授权或等待满 30 分钟时取消续读。进入目录只刷新批次。查看本地存档直接读取本机文件。

- **共用上下文**：`CourseAgent.ensureContext(true)` 启动持久化 Chromium（`chromium.launchPersistentContext(activeProfileDir(), …)`），选课页与教务页共用同一 context/cookie；`academicPages`（WeakSet）标记教务页，不随选课主页清理被关闭；选课登录与教务登录的凭证缓存由学校站点决定，程序不导出 cookie/token。
- **身份校验**：`readAcademicRecord()` 读取前校验当前档案与页面登录学号；读取中若档案或登录身份变化，返回“档案或登录身份已变化，请重新查询”。普通提交的学号提示可关闭，学业查询、已选同步和替换退选仍需核对身份（`identityWarning` SSE 脱敏去重提示，不写任务字段）。
- **看门狗/保活**：`src/course-agent.js` 在浏览器启动后每 60 秒触发一次看门狗；仅在引擎未运行（`!running`）且满足 `!browserActive || runtime.login === 'ok'` 时调用 `checkIdleSession()`，而 `checkIdleSession()` 先要求设置 `keepAlive`（UI：“每分钟检查登录状态”）开启并按 60 秒节流。
  - **选课浏览器活跃**：只读调用 `readCatalogContext()` 检查选课系统登录；失效时标记选课登录不可用并提示重新登入；若发现学校与本机时钟相差 ≥5 秒，记录时钟偏差诊断。
  - 仅统一认证或教务查询期间跳过选课保活。启动蹲课或抢课时进入选课系统。
  - 任务调度循环在全部任务均未到期且距下次检查 >15 秒时也会调用 `checkIdleSession()`。
- **切档/停止**：`agent.stop()` 停引擎并关闭受控浏览器；`browser-profile` 按档案目录隔离（默认工作区用 `profileDir`）；切换档案先停引擎再切存储，旧档案任务/回包不会写入新档案。
- **安全**：`EnrollApi` 只在选课页面上下文读取 `sessionStorage` 的 `studentInfo/token/currentCampus` 调学校接口，不回传本地 API；错误与日志不输出数字学号。

### 5.2 历次成绩（全部学期，`src/grade-history.js`）

流程：`openGradeHistory`（`public/app.js`）→ `POST /api/grade-history {profileId}`（`src/server.js`）→ `CourseAgent.readGradeHistory` → `academic-progress.readGrades(context, studentCode)` → `openAcademicPage(context, gradesEntry, '#/cjcx')` → `readGradeHistory(page, studentCode)`。

- **入口地址**：`gradesEntry = 'https://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do'`；已有同源同 pathname 的教务页则复用，否则新开并 `goto(entry + '#/cjcx')`。
- **身份核对**。检查成绩页域名和路径，核对当前档案与已登录学号。成绩页未提供学号且缺选课会话时，查询前后通过同一教务上下文中的学业完成页复核。无法确认或身份不符时终止。
- **全量步骤**：等待加载遮罩（`.loading-mask`/`block-mask`/`blockUI`/`aria-busy`）消失与表格稳定（≥260ms）→ 顶部学期控件切“全部/全部学期”（需与最近两学期同容器）→ 点搜索 → 回到第 1 页 → 每页优先 100 条，兼容 50 条（兼容原生 select 与自定义 portal 菜单）→ 翻页读完：支持下一页箭头/`seek-next`/页码输入/总记录数与总页数核对；每页再核身份。
- **读取顺序**：表格（先切「全部」并翻页读全）→ 导出（仅当表格读不全；下载最长 15 秒）→ 接口（最多 8 秒）。表格必须排在最前，否则页面会停在「最近两学期」、导出的范围也不对。
- **真页面结构**：jqGrid 把表头与表体拆成两个 `<table>`；通过判定用「绩点」（0 不及格），「显示等级成绩」是百分制/五级制，不是分数列。
- **失败即整体失败**：重复页、页码回退、总记录数不一致、未到末页却无下一页、超安全页数 → `{ok:false, error}`，**不返回部分 attempts**。
- **随档案保存**：成功读取后把 `attempts` 整体写入 `<档案目录>/grades.json`（`{ accountId, profileId, savedAt, termScope, attempts }`），原子替换、不做增量合并；读取失败、学号/档案不符、空结果都不改动上次成功存档。`POST /api/grade-history { profileId, preferSaved: true }` 只读本机：有存档返回 `source:'local'`，没有可用存档（含损坏、学号不符）返回 `{ ok:true, source:'empty', attempts:[], savedAt:null }`，**不会自动去学校读**，由前端决定是否登录后重读。
- **导入学校导出文件**：`POST /api/grade-history/import { profileId, accountId, xlsxBase64, confirm }`。`confirm:false` 只预览（`{ok:true, attempts, termScope:'all'}`，不落盘）；`confirm:true` 必须带与当前档案一致的 `accountId`，解析后原子替换 `grades.json` 并返回 `savedAt`。文件 20MB、解压 64MB 上限，解析失败/超限/学号不符一律不改动旧存档。
- **成功返回**：`{ok:true, attempts:[{term, courseCode, courseName, category, group, credits, score, gpa, retake, passed}]}`；`score` 保留字符串原样（无成绩列时为空，改由 `gpa` 表示）；`passed` 为 true/false/null（null 显示“待核对”，如缓考/缺考）；保留重修/补考各次尝试，不去重（仅合并相邻页边界重叠）。
- 学业历史可按已选培养方案调用 `CreditEngine` 核算。本次查询的学期、课程号、课程名和学分可供过往课表匹配，改号和切档时清空。成功查询时间按档案单独记录。

### 5.3 学业完成与修读建议（`src/academic-progress.js`）

- 在学业页点击「学业完成查询」，`openAcademicDetails()` 优先显示本机存档。点击「重新读取学业完成情况」发起 `POST /api/academic-progress {profileId, includeDetails:true}`。
- `CourseAgent.readAcademicProgress` 校验档案身份后调用 `readAcademicProgress(context, studentCode, includeDetails)`：复用/新开教务页 `academicEntry = 'https://jw.jnu.edu.cn/jwapp/sys/xywccx/*default/index.do'`（`#/xywccx`）；异步等待页面就绪、核对身份、点击进入详情、读取分类与节点（含 `currentCredits` 等）。
- 成功且 `includeDetails`：按档案、学号与学校计算时间比对，仅更新较新结果。服务端原子写 `profiles/<profileId>/academic-progress.json`（`profileId` + `accountId` + `savedAt` + `progress`）；`GET /api/academic-progress?profileId=` 只读当前活动档案的本地存档。
- 读取失败时面板显示红色错误和本机存档。切档、收起或重开面板后丢弃旧响应。
- 未来规划内 `去目录选班`：携带 `{progress, groupId, catalogId, presetId, historical}` 调用 `openCatalogPage(false, academic)`，目录页据此填充分类下拉、默认只看可选、选中预设。
- 无节点明细时显示分类列表与“学校未返回分类明细…”说明，不臆造节点。

### 5.4 学分读取（`POST /api/term-credits`）

- 调用方：① 学业情况 `核对学分` → `openCreditModal`（可自动读取、按档案与学期覆盖保存上限）；② 课表页 `读取学分` → `workbench.readTermCredits`（仅本次预览，不保存）；③ 任务运行前的学分上限检查（服务端读取 settings 与官网值）。
- `CourseAgent.readTermCredits` 读取选课页顶部“学期/已选学分/上限”；返回 `{term, termCredits, termCreditLimit, limits}`（字段名以 `public/app.js` `readTermCredits` 使用为准）；官网同名多个上限时提示“官网同名上限为 …”，`null` 提示“待核对”。
- 任务运行时禁止读取/编辑/保存学分；无档案时弹窗只允许手动填写或清空保存。

---

## 6. 提交判定、目录直投与数据流

### 6.1 总体数据流

```text
浏览器 UI（public/app.js + public/lib/*）
  │ fetch JSON（同源 /api/*，仅本机）           ▲ SSE /api/events（state/log）
  ▼                                              │
本地 Express（src/server.js，127.0.0.1）
  ├─ Store（src/store.js）：runtime 目录原子读写、档案隔离、settings/任务/已完成
  ├─ PlanLibrary（src/plan-library.js）：catalogs / presets / appointment 的档案校验与 CRUD
  ├─ Profile（src/profile.js）：档案校验、脱敏学号、分享副本
  ├─ CourseAgent（src/course-agent.js）：Playwright 可见浏览器、调度、提交、核验、目录/成绩读取
  │   ├─ EnrollApi（src/enroll-api.js）：页面上下文内提交/状态查询
  │   ├─ CatalogReader/Schema/Refresh：目录分页读取与规范化
  │   ├─ academic-progress.js + grade-history.js：教务查询
  │   └─ grab-trace.js：实战日脱敏时间线/回执（仅本地）
  └─ 外部学校站点：jwxk.jnu.edu.cn（选课）、jw.jnu.edu.cn（教务/成绩/学业）
```

### 6.2 目录直投到任务/预设

1. **读目录**：`POST /api/catalogs/read` → `agent.readCatalog(options)` 在选课页面分页读取全部教学班 → `validateCatalog`（`src/catalog-schema.js`）校验批次/完整性/字段 → `library.saveCatalog` 存到当前档案 `catalogs/` → 广播 state。`POST /api/catalogs/context` 只刷新批次列表，不落盘。
2. **快照导入**：本地 JSON → 预览（`/api/catalogs/import/preview`）→ 确认（`/api/catalogs/import`，`confirm:true`）；不完整快照需勾选确认并如实标记；临时浏览不落盘。
3. **选目标**：目录页勾选行 → `checkedCatalogTargets()` 跳过已选、缺实验班选择，缺课型不猜 → 已选预设则合并写入（`PUT /api/presets/:id` + `expectedUpdatedAt`），未选预设则新建草稿。
4. **预设 → 任务**：预设编辑器勾选子集 → `POST /api/courses/batch-add`（`applyPresetToTasks`，写任务字段：模式/学期/批次/课型/实验班/order 等）→ 任务进入 `state.courses`，可在任务页开始抢课/蹲课或加入预约。
5. **预约**：绑定任务子集与模式 → `POST /api/appointment` → 到点由服务端触发对应模式；过期/条件变化转待确认，人工重确认。

### 6.3 任务运行与提交判定（`src/course-agent.js`、`src/enroll-api.js`）

- **调度**：`/api/start`（可带 `mode`）或 `/api/start-mode` 启动；按 order 与模式优先级调度；首选与备选组绑定，首选明确满员后才允许备选顺位；默认演练 `dryRun` 时只读核对、**0 次提交**。
- **蹲课余量**。每轮 `processDueCourses` 经 `checkSnipFull` 核对当前档案和批次，复用目录接口读取第 0 页，最多 50 条。推荐班共查，其他课型按课程号查。同页仅在本轮同一会话、学期、批次、校区、主辅修与课型内复用 1.5 秒。读取总数完整、课程号和班号唯一匹配、`isFull=1` 且 `numberOfSelected=classCapacity>0` 时，按满员调度。已选、冲突、实验班、缺页或可选信号转页面核对。登录或请求失败中止该次判断，停止或切档丢弃迟到结果。
- **抢课直投**：`attemptStandardFastEnrollment` / `attemptStandardEnrollment` → 页面上下文 `EnrollApi.submitVolunteerInPage` 向学校 `.../elective/volunteer.do` 提交（带页面 `sessionStorage` 的 `studentInfo/token/currentCampus`、批次、教学班、实验班等参数）；`readStudentStatusInPage` 查 `studentstatus.do`。页面层只回传 `stage/code/message/receiptMessage` 与 `queueState`，**不在页面层判成功**。

## 7. 接口与路径核对表

### 7.1 页面、DOM 与前端实现位置

| 页面 | DOM | 主要前端函数/模块 |
| --- | --- | --- |
| 选课台 | `#tasksPage` | `public/app.js`：`bindEvents`、`renderTasks`、`openCourseListModal`、`openQuickAddModal`、`openFallbackModal`、`openSettingsModal`、`addSelectedTasksToPreset`、`previewSnipRotation`、`openPresetMergeModal` |
| 学业情况 | `#creditsPage` | `openCreditModal`/`readTermCredits`、`openGradeHistory`、`openAcademicDetails`、本地预览 `renderPlannerPreview`、`CreditEngine`、`PlannerPreview` |
| 未来规划 | `#planningPage` | `renderPlanningGroups`、`showAcademicTables`、本地 `planFile` 解析、`openCourseListModal`、`openCatalogPage(true)` |
| 档案管理 | `#profilesPage` | `openNewProfileModal`、`openAccountModal`、`openProfileImportModal`、`exportProfile`/`exportShareProfile` |
| 课程目录 | `#catalogPage` | `renderCatalogPage`、`renderCatalogRows`、`checkedCatalogTargets`、`addCheckedCatalogRowsToPreset`、`handleCatalogSnapshotImport`、`openCatalogPage`、`selectCatalogPreset` |
| 选课预设 | `#presetsPage` | `openPresetsPage`、`renderPresetEditor`、`renderPresetSidebar`、`handlePresetImportPreview`、`collectPresetDraftFromDom` |
| 预约 | `#modalBackdrop` 内 | `openAppointmentModal`、`getAppointment`、`apptStartIso` |
| 我的课表 | `#timetablePage` | `public/lib/timetable-panel.js`（`createTimetablePanel`）、`public/lib/timetable.js` |
| 双页/侧栏 | `#workspacePanes`/`.sidebar` | `public/lib/workspace.js`（`PAGE_IDS` 等） |

### 7.2 本地 HTTP 接口（全部仅本机）

| 业务 | 注册与处理位置 | 主要数据或操作 |
| --- | --- | --- |
| 目录快照和预设 | [plan-library.js](src/plan-library.js) 的 `register` 和 `savePreset` | 导入预览、按档案保存、选择当前预设和更新冲突检查 |
| 任务、预约、运行状态 | [server.js](src/server.js) → [course-agent.js](src/course-agent.js) | 校验档案与任务范围、调度、推送状态和日志 |
| 教务登录与查询 | [server.js](src/server.js) → `CourseAgent.login`、`readGradeHistory`、`readSchoolTimetable` 和 [academic-progress.js](src/academic-progress.js) | 复用本人登录上下文、核对身份，按档案保存学业、成绩和课表 |
| 个人档案 | [server.js](src/server.js) → [profile.js](src/profile.js)、[store.js](src/store.js) | 创建、切换、导入导出及持久化 |

**状态 / 引擎 / 设置**

| 方法与路径 | 用途 | 说明 |
| --- | --- | --- |
| `GET /api/state` | 完整状态 + 最近日志 | 首次加载与兜底刷新；同时有 SSE |
| `GET /api/events` | SSE 推送 `state` / `log` | 保留最近 200 条日志。发送前若该连接已积压至少 1 MiB，服务端断开该连接。EventSource 重连后收到最新状态，断连期间的日志事件不回放。 |
| `POST /api/login` | 可选 `profileId`、`target`（selection、grades、academic、timetable） | 未指定目标时打开统一认证 |
| `POST /api/start` | 启动引擎（可带 mode） | 兼容旧入口 |
| `POST /api/start-mode` | 按模式启动（snip/grab） | 前端 `bindModeButton` 使用 |
| `POST /api/stop` | 停止引擎并清理当前浏览器登录状态 | 顶栏「登出停止」 |
| `POST /api/courses/replacement` | 确认绑定顺位、原课或整组解除 | 选课台「替换型蹲课」 |
| `POST /api/stop-mode` | 按模式停止 | 不影响另一模式 |
| `PATCH /api/settings` | 保存设置 | 蹲课/抢课间隔、演练、自动确认、keepAlive、忽略开放时间、学分上限/已选/学期等 |

**任务 / 已完成**

| 方法与路径 | 用途 |
| --- | --- |
| `POST /api/courses` | 手动新增已确认教学班任务 |
| `POST /api/courses/batch-add` | 批量加任务（清单匹配选班 / 预设应用） |
| `POST /api/courses/batch-delete` | 批量删除本地任务（不退选） |
| `POST /api/courses/reorder` | 拖动/重排顺序（`{profileId, ids}`） |
| `GET /api/courses/catalog-check` | 任务与目录核对 |
| `POST /api/courses/batch-status` | 批量状态查询/刷新 |
| `POST /api/courses/batch` | 批量停用/恢复（`{action:pause|resume}`） |
| `DELETE /api/courses/:id` | 删除单个本地任务 |
| `PATCH /api/courses/:id` | 改单任务字段（paused、fallbackIds、order 等） |
| `PATCH /api/courses/:id/mode` | 切换蹲课/抢课 |
| `POST /api/courses/:id/verify` | 立即只读核验待核验任务 |
| `POST /api/courses/:id/clear-pending` | 人工确认后清除待核验标记 |
| `GET /api/completed` | 查询已完成历史（支持过滤） |
| `DELETE /api/completed` | 清空已完成历史 |

**个人档案 / 清单**

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/profiles` | 档案列表 |
| `POST /api/profiles` | 新建并激活档案 |
| `POST /api/profiles/activate`、`POST /api/profiles/:profileId/activate`、`POST /api/profiles/default/activate` | 切换活动档案/默认工作区 |
| `PATCH /api/profiles/:profileId/info` | 保存显示名、学校、学号（弹窗使用；带 previous* 字段） |
| `PATCH /api/profiles/:profileId/account-id` | 修改学号专用路由（兼容/后端校验） |
| `POST /api/profiles/import/preview` | 导入档案预览（含 `baseFingerprint`） |
| `POST /api/profiles/import` | 确认导入（`confirm`、`activate`、`baseFingerprint`） |
| `GET /api/profiles/:profileId/export` | 完整备份下载（含本机学号与待核验） |
| `POST /api/profiles/:profileId/course-list/preview` | 课程清单差异预览 |
| `POST /api/profiles/:profileId/course-list/apply` | 确认应用课程清单（`baseFingerprint`、`confirm`） |

**教务 / 成绩 / 学分 / 目录同步**

| 方法与路径 | 用途 |
| --- | --- |
| `POST /api/selected-courses/sync` | 查询本批次已选课（`{profileId, batchCode}`；写 `#liveCatalogNotice`） |
| `POST /api/term-credits` | 读取选课页学期学分/上限（`{profileId}`） |
| `POST /api/academic-login` | 统一认证兼容入口（`{profileId}`） |
| `POST /api/grade-history` | `{profileId, accountId?, preferSaved?}`，本地读取或从学校查询成绩 |
| `POST /api/grade-history/import` | `{profileId, accountId, xlsxBase64, confirm}`，预览或确认导入 |
| `POST /api/school-timetable` | `{profileId, accountId?, term?, preferSaved?}`，本地默认最新学期，学校默认教务当前学期。返回 `source, term, courses, savedAt, terms`，无存档时 `source=empty` |
| `POST /api/academic-progress` | 学业完成查询（`{profileId, includeDetails:true}`；成功写存档） |
| `GET /api/academic-progress?profileId=` | 读取当前档案本地学业存档 |

**目录 / 预设 / 预约（`src/plan-library.js` 注册；非 GET 需 `body.profileId === activeProfileId`，否则 409）**

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/catalogs` | 当前档案目录快照列表 |
| `POST /api/catalogs/import/preview`、`POST /api/catalogs/import`、`POST /api/catalogs` | 导入目录预览/确认（`confirm:true`） |
| `GET /api/catalogs/:id`、`GET /api/catalogs/:id/export` | 读取/导出单个目录快照 |
| `DELETE /api/catalogs/:id` | 删除单个快照 |
| `POST /api/catalogs/batch-delete` | 批量删除快照（全部成功才删，部分失败返回 500 与说明） |
| `POST /api/catalogs/context` | 只读刷新批次列表（不保存） |
| `POST /api/catalogs/read` | 从选课系统读取并保存目录快照（服务端 `agent.readCatalog` + `validateCatalog` + `library.saveCatalog`） |
| `GET /api/presets` | 当前档案预设列表 |
| `PUT /api/presets/selection/current` | 保存目录当前选中的预设（`{profileId, presetId}`） |
| `GET /api/presets/:id`、`GET /api/presets/:id/export` | 读取/导出预设 |
| `POST /api/presets`、`POST /api/presets/import/preview`、`POST /api/presets/import` | 新建/导入预览/导入确认（`confirm:true`） |
| `PUT /api/presets/:id` | 更新预设（`expectedUpdatedAt` 乐观锁，冲突 409） |
| `DELETE /api/presets/:id` | 删除预设 |
| `GET /api/appointment` | 当前档案预约与问题检查 |
| `POST /api/appointment` | 创建/更新预约（`profileId, appointmentId?, scheduledAt, confirm:true, taskIds, mode`） |
| `POST /api/appointment/reconfirm` | 过期/待确认预约重确认、改约、立即执行原任务（`confirm:true`、`runNow` 等） |
| `DELETE /api/appointment`、`POST /api/appointment/cancel` | 取消预约 |

### 7.3 外部学校页面/接口（经受控浏览器，不直接暴露给本地前端）

| 目标 | 路径/入口 | 实现位置 |
| --- | --- | --- |
| 选课登录/目录/已选/提交/状态 | `jwxk.jnu.edu.cn` 选课应用：`.../xsxkapp/sys/xsxkapp/elective/volunteer.do`（提交）、`.../studentstatus.do`（队列状态）、结果查询与目录分页接口 | `src/enroll-api.js`、`src/course-agent.js`、`src/catalog-reader.js` |
| 教务首页 | `https://jw.jnu.edu.cn/` | `academic-progress.js` `academicHome` |
| 学业完成 | `https://jw.jnu.edu.cn/jwapp/sys/xywccx/*default/index.do`（`#/xywccx`） | `academic-progress.js` `academicEntry` |
| 历次成绩 | `https://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do`（`#/cjcx`）；`grade-history.js` 严格校验 HTTPS + 该 pathname | `academic-progress.js` `gradesEntry`、`src/grade-history.js` |

---

## 8. 隐私边界与本地数据

### 8.1 网络边界

- 本地服务只监听 `127.0.0.1`（`src/server.js` `startServer`），并带 Origin 守卫：拒绝外部网页 Origin 调用本地 `/api/*`（本机同源页面除外）。
- 安全响应头：CSP `default-src 'self'`、`X-Content-Type-Options`、`Referrer-Policy`；请求体 JSON 上限：`/api/catalogs` 12 MB，其余 512 KB。
- 档案、任务、目录、预设、学业、成绩和课表保存在本机。学校站点通过本人登录的受控浏览器访问。

### 8.2 本地文件布局（`src/store.js`、`src/plan-library.js`、`src/course-agent.js`）

运行时根目录：桌面为 `%APPDATA%\JNU-course\grab\runtime`；Web 为仓库下 `runtime/`（可用 `JNU_RUNTIME_DIR` 覆盖）。`.gitignore` 忽略 `runtime/`、`profiles/`、`*.profile.json`、`browser-profile*/`、`*.log` 等。

| 路径（相对 runtime 根） | 内容 |
| --- | --- |
| `active-profile.json` | 当前活动档案指针（UUID 或 `default`） |
| `state.json`、`snip-tasks.json`、`grab-tasks.json`、`browser-profile/`（默认工作区 `profileDir`） | 默认工作区（未绑定个人档案）的状态、任务与浏览器数据 |
| `profiles/<profileId>/profile.json` | 档案资料：显示名、学校、学号（本机保存）、profileId、更新时间 |
| `profiles/<profileId>/state.json` | 该档案设置、任务、已完成、目录预设选择、预约等 |
| `profiles/<profileId>/snip-tasks.json`、`grab-tasks.json` | 按模式持久化任务（含在途/待核验字段） |
| `profiles/<profileId>/catalogs/` | 目录快照 JSON（按档案隔离） |
| `profiles/<profileId>/presets/` | 选课预设 JSON（按档案隔离） |
| `profiles/<profileId>/query-times.json` | 当前档案对应学号的成绩与学业完成最后成功查询时间，读取本地存档时保留 |
| `profiles/<profileId>/school-timetable.json` | `accountId`、`profileId`、`updatedAt` 和各学期的 `savedAt`、`courses`，按学期原子更新 |
| `profiles/<profileId>/academic-progress.json` | 最近一次成功的学业完成存档（`profileId`、`accountId`、`savedAt`、`progress`） |
| `profiles/<profileId>/browser-profile/` | 该档案的 Chromium 持久化 profile（cookie/登录态/缓存） |
| `<runtime>/grab-*.log`（实战日） | 仅 2026-12-29 北京时间窗口的脱敏追踪/回执（仅本机） |

- 写入采用临时文件 + 原子替换（`_writeAtomic`/`_writeAtomically`），多文件失败回滚；加载兼容旧版任务文件与旧 `state.courses`。
- **导出/分享**：`GET /api/profiles/:id/export` 是完整本机备份（含学号与待核验）；“导出分享副本”由前端另造新 `profileId`、名“共享课程档案”，保留学校/课程/计划，清空 `accountId` 与待核验，文件 `课程档案-分享副本.json`。导入需预览、确认、`baseFingerprint` 防并发漂移；默认“作为新档案导入”，不覆盖原档案。
- 学号在列表/预览中用 `maskedAccountId`；错误与日志不回显数字学号；默认工作区未绑定档案时不可编辑学号。

### 8.3 档案隔离与切换保护

- 每个档案独立目录；切换档案先 `agent.stop()`（停引擎、关浏览器），再切存储指针；前端清任务选择、弹窗、预览、目录缓存并重新拉取状态。
- 所有带 `profileId` 的写接口校验 `profileId === activeProfileId`，不匹配返回 409“档案已切换，请重新核对”；`/api/catalogs`、`/api/presets`、`/api/appointment` 的非 GET 请求由 `plan-library.js` 中间件统一校验。
- 异步读取/提交完成后校验请求代次与档案未变，否则丢弃旧响应；成绩/学业查询读取中还会在页面内复核登录身份。
- 身份不一致：仅 toast/SSE `identityWarning` 脱敏去重提示，不拦截发送、不写入任务字段；但提交后核验、已选同步前仍核对身份，避免把他人结果当本人。

### 8.4 日志与诊断

- 服务端日志保留最近 200 条，经 `scrubDiagnosticText`/`scrubLogData` 脱敏；`复制诊断` 只复制脱敏诊断 JSON；`清空显示` 只清前端日志显示。
- 学校回执原文（如业务提示）只存本地 runtime（脱敏后），不包含 cookie/token/完整学号/请求响应体；禁止贴到群聊、文档或 Git。
- 抓包/追踪仅在实战日窗口写白名单字段；任务用 12 位 hex 别名；超体积停止写且不破坏已有日志。

---

## 9. 失败与恢复矩阵

| 场景 | 用户看到 | 系统行为/恢复 |
| --- | --- | --- |
| 本地服务未启动/断连 | toast“无法连接本地服务”或错误文案；SSE 断开 | `api()` 抛出 status/body.error；重试刷新 `/api/state`；SSE 重连 |
| 档案已切换/旧回包 | 提示“档案已切换，请重新核对” | 服务端 409；前端丢弃旧代次响应，重新读取当前档案 |
| 浏览器启动失败/页面结构变化 | 错误提示/日志诊断；任务转人工 | 不盲目点击；缺唯一精确教学班/实验班不提交；可重新登录后核验/重试 |
| 选课登录失效（302/登录页） | 登录 chip 不可用 + 提示重新登入 | `auth` 分类；停止提交，等待人工登录后恢复；看门狗空闲时只读检查登录 |
| 教务系统未登录或已过期 | 提示重新登录 | 顶栏点「登录」后重新读取 |
| 抢课提交超时/断网（ambiguous） | 任务进入等待/待核验 | 8s 宽限只读核验 → 命中完成不重发；不完整转待核验；完整未命中且窗口内才带 `verifyBeforeRetry` 重试 |
| 回执 code=2 队列忙/未处理完 | 诊断 `site_rejected`，状态 retry-wait | 保留尝试数与学分预留，不置成功、不切备选；下次先只读核验命中即完成 |
| 回执显式满员 | 状态满员/转下一备选 | 仅显式容量文案触发 `capacityRejected` 放行备选；非容量文案不误切；“系统队列已满”走有界重试 |
| 429 限流 | 退避/稍后重试 | 遵守 Retry-After，抢课暂停全局 `next`；不并发重试 |
| 批次已截止/未开放 | 状态 deadline/等待开放 | 截止不再提交；未开放尊重 `ignoreBatchOpenTime` 设置 |
| 待核验 | 行内“待核验”+ 核验/清标记 | 只读重查、不重复提交；清标记需人工 confirm“已到官网核对未选上” |
| 身份不一致 | 非阻塞提示（toast/日志） | 仍提交与核验；`identityWarning` 去重脱敏、不写任务字段 |
| 停止/切档时在途提交 | 任务保留在途/待核验 | `submissionInFlight` 落盘；旧回包只读核对或保留为待核验，不误写新档案 |
| 成绩读取失败/不完整 | 弹窗内错误，不显示残缺表 | 重复页、页码回退、总条数不符、未到末页等整体 `{ok:false,error}`；不返回部分 attempts；不落盘 |
| 学业查询失败 | 回退显示本地存档并标“查询失败 · 显示本地存档” | 不覆盖旧存档；切档/重开清旧响应；无存档时仅错误提示 |
| 学分读取失败/运行中 | 弹窗状态行错误或“任务运行中…” | 运行中禁止读取/编辑/保存；无档案可手动填或清空 |
| 目录读取失败/批次不符 | `#liveCatalogNotice`/toast 错误 | 不保存；校验返回批次与所选批次一致；可刷新批次重读 |
| 目录不完整 | 不完整标记/原因/`#catalogIncompleteBanner` | 可浏览；投入预设/保存快照前需勾选确认，如实标记 `complete:false`/原因 |
| 目录已选同步失败 | 公告区错误 | 需当前档案已登录；失败不改任务/预设 |
| 勾选课程含实验班未选/已选/缺课型 | 跳过并提示 | 已选跳过；实验班未选定跳过；缺课型不猜；不完整目录需确认 |
| 预设保存冲突（409）/校验失败 | `#presetMsgBox`/toast | 乐观锁 `expectedUpdatedAt` 冲突需重开核对；校验必填项并保留草稿 |
| 预设导入非法/取消 | 预览弹窗/toast | 先预览再确认；取消不写入；重名/防覆盖由后端校验 |
| 预约问题/过期/条件变化 | 预约弹窗 banner，状态 `expired-pending-confirm` | 不自动补跑；可立即启动原任务、重建选任务或取消；重启后过期仍待确认 |
| 无当前档案使用预设/预约/目录同步 | 提示先新建/选择档案 | 弹窗内“新建个人档案后继续”或跳档案页；预设/预约/清单导入取消新建后通过 `onDismiss` 返回原弹窗；目录同步提示先登录并选批次 |
| 档案导入非法/指纹冲突 | 预览错误/提示重新预览 | 不改当前档案；`baseFingerprint` 校验失败重预览；分享副本需补填本人学号 |
| 本地文件格式错误/超过 2 MB 预览 | toast 错误 | 仅本地解析；不提交服务端；已有预览不被破坏 |

---

## 10. 文案与颜色规范

### 10.1 文案规则

1. **入口名 = 弹窗标题 = 主按钮的动宾结构**；长说明（格式名、版本号、行为细节）放 `title` 停留提示或弹窗内 `details`，不进入按钮/标题。
2. **去掉面向用户的技术字段**：`course-list JSON`、`student-academic-record v1`、`curriculum-plan v1`、`ideal-study-plan`、`credit-audit`、`profileId`、UUID、`dryRun`、`ms`、`batchCode`、`complete=`、`kind: course-catalog v1`、课型代码（`TJKC/XGXK/FANKC/QXKC` 应显示中文课型名）等。技术细节留给文件选择提示、折叠说明或日志。
3. **短而准**：`校区：番禺校区` → 直接黑色粗体 `番禺校区`；不重复状态（如按钮已表明动作，不在旁重复长句）；保留必要持续状态（如“已加载 N 个批次”）。
4. **错误文案 = 发生了什么 + 下一步怎么做**，不贴原始异常堆栈/英文；细节进日志与“复制诊断”。
5. **名词统一**：蹲课（snip）、抢课（grab）、教学班、实验班、批次、课型、选课预设、任务表、预约。
6. **删除与确认**：单条任务“删除”只删本地任务、不退选，不弹二次确认（title 说明）；批量删除、清空历史、删除预设、删除目录快照均需确认；清除待核验需本人确认已到官网核对未选上。

### 10.2 主要入口文案（当前实现）

| 位置 | 当前文案 | 行为/说明 |
| --- | --- | --- |
| 顶栏登录按钮 | 登录 | 在受控浏览器打开选课与教务页面 |
| 顶栏状态 | 引擎、登录 | 正常绿色，停止、等待或未知黄色 |
| 顶栏停止 | 登出停止 | 风险黄 `.btn.warning`；停止抢课与蹲课并关闭受控浏览器 |
| 学业情况 | 核对学分 | 可读取学校数据并按学期保存上限 |
| 选课台 / 侧栏 | 时间间隔设置 / 设置 | 任务间隔与通用选项分开 |
| 模式运行按钮 | 开始抢课 / 结束抢课 / 开始蹲课 / 结束蹲课 | 开始为绿 `.btn.success`；结束为黄 `.btn.warning` |
| 任务批量操作 | 停用选中 / 恢复选中 / 批量删除 | 停用黄；恢复绿；批量删除红且确认 |
| 任务行 | 核验 / 清标记 / 停用 / 恢复 / 备选 / 删除 | 清标记黄且确认；删除红 soft、单删不弹确认；仅删本地任务 |
| 已完成历史 | 清空 | 红 soft，确认后清空本地历史 |
| 清单导入 | 导入清单 → 导入课程清单 | 弹窗内“更新清单并选班”“将所选班级加入任务表”为绿 `.btn.success` |
| 手动添加 | 添加教学班 → 手动添加任务 → 核对并加入任务 | 提交按钮绿；只加入本地任务，不向学校提交 |
| 预设 | 选课预设 | 编辑器动作：保存、另存为、导出、查看课表、加入活动任务（N，绿）、按此预设预约、删除（红）；导入弹窗“导入选课预设”，带“返回预设” |
| 任务加入预设 | 加入预设 | 弹窗标题同名；可新建或并入已有预设 |
| 目录 | 投入预设 / 导入快照 / 删除全部快照 / 查询本批次已选课 | 投入预设蓝 `.btn.primary`；删除全部快照红 soft 且确认；弹窗“目录快照导入预览” |
| 目录实时条 | 校区名（如“番禺校区”）深色粗体；状态“已加载 N 个批次” | 无“校区：”前缀；无校区名时显示“校区待查询/校区 <代码>”，title 为校区代码 |
| 课表 | 我的课表 / 查看课表 / 读取课表 / 读取学分 / 导出离线 HTML / 打印课表 | 读取学分仅本次预览、不保存；从预设编辑器打开“查看课表”时带未保存草稿 |
| 学分弹窗 | 学分核对与编辑 / 重新读取 | 学业情况“核对学分” |
| 学业与成绩 | 本地学业存档 / 学业完成查询 / 历次成绩查询 / 导入学校 XLSX | 成绩和学业按档案保存，成绩用于核算和过往课表匹配 |
| 未选预设 | 请选择预设 | 返回选择 / 用勾选课程新建预设 |
| 预约 | 管理预约 / 按预设预约 / 预约抢课 / 预约蹲课 / 取消预约 | 取消预约红 `.btn.danger`；从预设打开时带“返回预设” |
| 日志抽屉 | 清空显示 | 仅清空前端日志显示，不影响任务 |

### 10.3 颜色规范与 CSS 实现（`public/style.css`）

颜色语义：**红 = 删除/不可逆**；**绿 = 启用/应用生效/开始**；**黄 = 风险/中断**；**蓝 = 选课预设/私人档案入口及主操作强调**；中性色用于普通查看/关闭/筛选。

| 语义 | 用途 | CSS token / 类 | 当前使用 |
| --- | --- | --- | --- |
| **危险红** | 删除、清空、不可逆操作 | `--danger: #ad263b`、`--danger-bg: #ffecef`；`.btn.danger`（#c0283d 白字）、`.btn.danger-soft`（浅红底红字） | 批量删除、清空已完成历史、删除预设、删除单个/全部目录快照、任务行删除、取消预约 |
| **生效绿** | 启用、开始、恢复、应用生效 | `--teal: #006857`、`--teal-bg: #e0f6ed`；`.btn.success`（#167344 白字）、`.btn.success-soft`（#e6f6ec 绿字） | 开始抢课、开始蹲课、恢复选中、恢复任务、预设“加入活动任务”、清单“更新清单并选班”“将所选班级加入任务表”、手动“核对并加入任务” |
| **风险黄** | 关闭保护、忽略限制、清除待核验、修改上限、预约重确认/取消、停止、暂停、不完整目录确认 | `--amber: #854600`、`--amber-bg: #fff3dc`；`.btn.warning`（#f2b63d 深色字）、`.btn.warning-soft`（#fff5dc 深黄字） | 登出停止、结束抢课/结束蹲课、停用选中、停用、清标记；关闭默认演练后 chip 变黄 `live-mode`；风险横幅与确认提示 |
| **预设/档案蓝** | 选课预设与私人档案入口，以及主操作强调 | `--blue: #1555a5`、`--blue-bg: #e6f1ff`；`.btn.primary`（蓝 #1555a5 白字）、`.btn.primary-soft`（蓝浅底蓝字） | `.btn.primary`：投入预设、加入预设、新建档案、登录、学业完成查询、历次成绩查询、打印课表、保存/确认导入等；`.btn.primary-soft`：导入清单、读取学分、导出离线 HTML、导入档案等次级入口 |
| **中性** | 关闭、取消、返回、刷新、查看、筛选、导出（非危险）、重新读取、载入示例 | `.btn`（白底描边）；`.link-btn`（蓝字链接） | 关闭、取消、返回预设、时间间隔设置、添加教学班、设置学分上限、选择培养方案、打开核算文件、导出当前档案、载入虚构目录示例等 |
| **状态与局部** | 状态 pill、健康状态、导航当前页、校区信息 | `.pill.ok/selected/dry-run-ok` 绿；`.pill.warn/pending-verification/preheated/manual/retry-wait` 黄；`.pill.bad/full/error/permanent-failed/deadline/max-attempts` 红；`#liveCatalogCampusInfo { color:#1f2937; font-weight:700 }`；`--teal` 用于导航当前页/健康 ok/日志 success；`--blue` 用于焦点 outline、链接、选中行 | 任务状态、目录与课表状态、诊断健康格、实时日志与校区信息 |

### 10.4 层级与交互检查清单

- [ ] 主页面 → 弹窗 → 弹窗内折叠，常规 ≤3 层；确需第 4 层必须是可返回的弹窗内弹窗，且取消/返回不丢草稿（使用 `openModal` 第 4 参 `onDismiss` 或显式返回按钮）。
- [ ] 每个弹窗有明确关闭/取消；进入子流程（预约、导入预览、新建档案）有“返回”并保留原草稿。
- [ ] 入口名、弹窗标题、主按钮文案一致；长说明在 `title`/tooltip/`details`。
- [ ] 删除/清空/风险操作有确认（单条任务删除除外，仅删本地任务），按钮颜色符合 §10.3。
- [ ] 主界面不出现英文技术字段/格式名/原始异常；技术细节进 tooltip/日志。
- [ ] 状态可见：引擎、登录、教务登录提示、演练、预约；加载中按钮禁用防重复点击。
- [ ] 档案切换/弹窗关闭后清理预览与旧响应；不把旧档案数据展示给新档案。

---

## 11. 最小验证命令

在仓库根目录执行。浏览器测试使用本机 Edge 和虚构数据。

~~~powershell
npm.cmd run check
node --test test/workbench-ui.test.js test/academic-progress-ui.test.js test/profiles-api.test.js
git diff --check
~~~

最终验收按 [AGENTS.md](AGENTS.md) 执行全量回归和内存检查。

## 12. 三方核算：成绩 × 学业完成 × 培养方案

### 学业历史与未来规划共用的数据

学业查询同时给出培养方案的课程池（节点及课程）和完成情况（要求、已修、在读和修读状态）。历次成绩补充逐次结果。本期推荐班补充开课信息，114 方案和理想学习计划可补充课程及计划学期。工作台打开学业、规划或目录时共用当前档案的本地存档，切档或改号后丢弃旧响应。

- `linkAcademicCourses` 按课号与规范化课名关联课程，分开保存课程群、知识群、学分、所属节点、状态和计划学期。班号描述某次开班。同一课跨学期重修保留历次记录，最终通过后移出重修列表。
- `GradeViews` 展示历史。课程群按基础必修课、基础选修课等分类统计，按首次通过的学期入账，父级和子级学分避免重复累加。
- `buildAcademicPlan` 逐群计算预计缺口，等于要求减已修、在读和未重复的预设首选，最低为零，缺少计算依据时标为未知。`futureCourses` 按本期开课情况排序，列出重修、待修必修、推荐选修和待核对项。选修群达标后停止推荐该群选修。重修和待修必修列入首选后仍显示「已列首选」。历史未通过且缺少课程性质的课程标为待核对。重修通过后从重修清单移出，历次成绩保留所有尝试。学校认定学分只随学业数据更新。

### 额外的差异核对

学业页也可用 `public/lib/three-way-reconcile.js` 核对学校汇总、成绩明细与导入的方案或审计结果。

| 来源 | 取法 | 关键字段 |
|---|---|---|
| 历次成绩 | `POST /api/grade-history` | `attempts[]`：`courseName/courseCode/credits/term/category/group/passed` |
| 学业完成 | `GET /api/academic-progress`（或存档） | `requiredCredits/earnedCredits/currentCredits/categories[]` |
| 培养方案 | 规划导入的 `credit-audit`，或 `program`（requirements[].match） | `totals/requirements[].required/earned/remaining` |

入口：`reconcileFromSources({ attempts, progress, audit?, program?, gradeYear })`，优先级 `audit > program > record-only`；返回
`{ totals, modules[], termTotals[], items[], level, source }`。

判定码：`missing_required`、`school_vs_record_diff`、`school_vs_planner_diff`、`unclassified_course`、`english_exclusive_pair`（大学英语高级/中级二选一）、`needs_recognition`（26 级起重修通识需课程认定）、`duplicate_attempt`、`attribute_mismatch`、`term_all_failed`、`planner_warning`、`plan_term_mismatch`。

约束：只用虚构数据做回归；二选一的重复学分既不进总学分也不进任何模块；缺学校数据时差额保持 `null`，不臆造。


## 13. 成绩页真实结构（实测，供改版时对照）

页面：`jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do#/cjcx`，标签「最近两学期 / 全部」，工具条按钮只有 `导出`、`最好成绩`、`历次成绩`、`双学位成绩`。

| 事实 | 影响 |
|---|---|
| 表格是 jqgrid：表头在 `.ui-jqgrid-hdiv` 的 table，数据在 `.ui-jqgrid-bdiv` 的 table，是两个 table | 表头和数据必须分别取再合并，不能当一张表找 |
| 列：操作、学年学期、课程名、课程号、课序号、课程类别、课程性质、学分、学时、修读方式、是否主修、考试日期、绩点、重修重考、显示等级成绩 | 没有「总成绩」「是否及格」；通过判定用绩点 |
| 绩点 0 表示不及格，>0 通过；缓考/缺考无法判定 | 不应把无法判定写成「未通过」 |
| 「显示等级成绩」的值为百分制/五级制 | 它是成绩制式，不是分数列，必须从成绩列候选中排除 |
| 导出按钮只有一个：`data-action=导出1`、文字「导出」 | 不存在 `导出2`；「最近」只能按文字判断，按 action 排除会误杀真按钮 |
| 导出文件可能是 xlsx（表头前有「全部成绩查询」标题行），也可能是扩展名 .xls 的 HTML 表格 | 两种都要能解析；表头向下扫最多 12 行 |

读取顺序：**表格 → 导出 → 接口**。表格这条路自己会点「全部」并翻页，必须排在最前，否则页面会停在「最近两学期」、导出的范围也不对；表格读不全时才导出（下载最长等 15 秒），最后才试接口（最多 8 秒）。三者都失败时错误里带「识别到的表头」和「点了哪个按钮/是否捕获下载」。

走不走导出由同一个口径决定：页面上存在文字含「导出」且不含「最近/近两」的可见按钮才走；只有「导出最近成绩」时直接跳过，不产生无关错误。
