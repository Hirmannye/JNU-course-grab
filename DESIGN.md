# 暨大选课工作台 · 操作树与接口设计

工作台负责在当前档案中选班、制定预设、调度任务和核验结果。用户在受控浏览器中人工登录，学业与成绩入口读取学校数据。114 负责产生培养方案、清单与成绩文件。工作台可在本地核算，学校成绩查询结果仅供本次查看与核算。

从第 3 节定位页面操作，第 4 节追踪弹窗返回路径，第 7 节核对接口，第 9 节处理失败。版本目标和验收记录见 [项目清单](TODO.md)。

## 目录

1. [设计原则与层级规则](#1-设计原则与层级规则)
2. [全站骨架：侧栏、顶栏、双页、抽屉](#2-全站骨架侧栏顶栏双页抽屉)
3. [五页操作树](#3-五页操作树)
4. [预设与预约共用分支](#4-预设与预约共用分支)
5. [共用登录、成绩、学业与学分读取](#5-共用登录成绩学业与学分读取)
6. [提交判定、目录直投与数据流](#6-提交判定目录直投与数据流)
7. [接口与路径核对表](#7-接口与路径核对表)
8. [隐私边界与本地数据](#8-隐私边界与本地数据)
9. [失败与恢复矩阵](#9-失败与恢复矩阵)
10. [文案与颜色规范](#10-文案与颜色规范)
11. [最小验证命令](#11-最小验证命令)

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

- **L1 主页面**：五个侧栏页面之一；双页时两个 L1 并排。
- **L2 弹窗/对话框**：通用单例 `#modalBackdrop`（`openModal(title, bodyNodes, footNodes, onDismiss = null)` / `closeModal()` / `dismissModal()`）；`dismissModal()` 关闭后触发 `onDismiss` 用于“返回上一层”，`closeModal()` 不触发。独立原生 `<dialog id="timetableDialog">`（我的课表）也是 L2，但可从 L2 预设编辑器上再打开，此时算 L3。
- **L3 弹窗内折叠**：`<details>`（批次清单、培养方案缺口、历次成绩里的 114 参考等）与弹窗内切换视图（清单导入第 1/2 步）。
- **L4 弹窗内弹窗（例外）**：只允许可返回、可取消、保留上一层草稿的临时层。当前实现通过 `openModal` 第 4 参 `onDismiss` 实现返回（如预设预约、预设导入、取消新建档案）；弹窗替换必须提供返回并保留草稿。
- **原生 `confirm()`**：只用于风险确认（关闭默认演练、删除/清空、不完整目录确认、清待核验），是一次性确认层，不算新增导航层级；不得用它承载主流程。

### 1.2 当前 DOM 并发层数结论

真实同时叠放的层数最多 3 层：主页 → `#modalBackdrop` → `<dialog id="timetableDialog">`。未发现 4 层同时叠放。预设→预约、预设→导入预览、无档案→新建档案均带返回并保留草稿（`onDismiss`）；目录未选预设→新建预设→预设管理→查看课表为多步流程，保留“请选择预设”提示。

---

## 2. 全站骨架：侧栏、顶栏、双页、抽屉

DOM：`public/index.html` → `.app-shell` = 左侧 `.sidebar` + 右侧主区（顶栏 + `#workspacePanes` + 右抽屉 `#sideDrawer` + `#toast` + 底部 `<dialog>`）。行为：`public/lib/workspace.js`、`public/app.js` `bindEvents()`/`bindFeatureEvents()`。

```text
应用外壳
├─ 左侧栏（#workspaceNav，可收起 #toggleSidebarButton）
│  ├─ 抢课与蹲课        #tasksPage
│  ├─ 学分与学业完成    #creditsPage
│  ├─ 未来学分与课程规划 #planningPage
│  ├─ 档案管理          #profilesPage
│  └─ 目录与选班        #catalogPage（导航按钮 #openCatalogsButton）
├─ 顶栏（topbar）
│  ├─ 当前档案下拉 #profileSelect
│  ├─ 状态 chip：引擎 #runtimeStatus ｜ 选课登录 #loginStatus ｜ 演练 #dryRunBadge（button，可点/键盘）｜ 学分 #termCreditChip（默认隐藏）｜ 预约 #appointmentBadge（button，可点）
│  └─ 动作：登录选课系统 #startButton（蓝）｜ 停止全部 #stopButton（黄）｜ 核对学分 #openCreditsButton（蓝 soft）｜ 时间间隔设置 #settingsButton ｜ 展开日志/诊断 #toggleDrawerButton
├─ 工作区 #workspacePanes
│  ├─ #pane1（.pane-title + 页面）
│  └─ #pane2（点 #splitViewButton 才出现；#closeSplitButton 关闭）
├─ 右抽屉 #sideDrawer（诊断摘要、健康状态 browser/login/page/course、实时日志；复制诊断 #copyDiagnosticButton、清空显示 #clearLogsButton）
├─ 通用弹窗单例 #modalBackdrop > .modal-box（#modalTitle / #modalCloseButton / #modalBody / #modalFoot）
├─ 我的课表 <dialog id="timetableDialog">
└─ toast #toast
```

### 2.1 顶栏每个入口的触发与接口

| 入口（DOM） | 用户动作 | 结果 | 关键接口 |
| --- | --- | --- | --- |
| 当前档案 `#profileSelect` | 切换档案 | 先停引擎/关浏览器；清任务选择、弹窗、预览、目录缓存；重渲染当前页 | `POST /api/profiles/:profileId/activate`；默认工作区 `POST /api/profiles/default/activate` |
| 引擎 chip `#runtimeStatus` | 只读状态 | 显示引擎是否运行（`snip`/`grab` 模式由各页按钮控制） | 状态来自 `/api/state` + SSE `/api/events` |
| 选课登录 chip `#loginStatus` | 只读状态 | 标签为“选课登录”；title 明确仅反映选课系统（jwxk.jnu.edu.cn）登录态。教务系统（jw）登录态无独立 chip，未登录时在成绩/学业弹窗内报错提示 | 状态来自 `/api/state` |
| 演练 chip `#dryRunBadge`（`<button type="button">`） | 点击 / Enter / Space | 带确认切换默认演练；与 `#dryRunCheckbox`、设置弹窗同一开关；关闭后 chip 变黄 live-mode | `PATCH /api/settings` |
| 预约 chip `#appointmentBadge`（button） | 点击 | 打开“管理预约”/预约弹窗 | `GET /api/appointment` + `GET /api/state` |
| 登录选课系统 `#startButton`（蓝 `.btn.primary`） | 点击 | 打开受控浏览器选课系统，人工登录；不自动填验证码 | `POST /api/login` |
| 停止全部 `#stopButton`（黄 `.btn.warning`） | 点击 | 停止抢课+蹲课并关闭受控浏览器；在途提交转待核验保护（title 说明不删除本地任务） | `POST /api/stop` |
| 核对学分 `#openCreditsButton`（蓝 soft） | 点击 | 打开“学分核对与编辑”弹窗；有档案且空闲时会先从选课系统只读查询最新学分，可编辑保存 | `POST /api/term-credits`、`PATCH /api/settings` |
| 时间间隔设置 `#settingsButton` | 点击 | 打开设置弹窗（蹲课间隔、抢课动作间隔、演练、自动确认、登录保活、忽略批次开放时间） | `PATCH /api/settings` |
| 展开日志/诊断 `#toggleDrawerButton` | 展开/收起 | 健康状态（浏览器/登录/选课页/结果）、脱敏日志、复制诊断、清空显示 | 数据来自 `/api/state` + SSE；纯前端展示 |

### 2.2 侧栏与双页

- 五个页面是**同一份 DOM 在 `#pane1`/`#pane2` 间移动**，不是复制；每个 pane 有 `.pane-title`，点击 pane 标题可聚焦该页（`.is-active`）。
- `#splitViewButton` 开启双页：若当前活动页是 `tasksPage`，第二页默认 `creditsPage`；否则默认 `tasksPage`。侧栏点击把目标页移入当前活动 pane（若已在另一 pane 则聚焦）。
- 关闭双页保留活动页，另一页回到隐藏池。窗口窄时自动单页。
- 页面切换钩子（`renderWorkspace`）：隐藏 `profilesPage` 清空 `#profileOverview`；隐藏 `creditsPage` 清空 `#creditBudget`；隐藏 `catalogPage` 调用 `clearCatalogPage()`；并刷新倒计时。

---

## 3. 五页操作树

每页按“页面从上到下”的顺序列主入口；缩进即层级。`→` 后是结果/接口。详细接口见 §7，失败恢复见 §9。

### 3.1 抢课与蹲课（`#tasksPage`）

每页按“页面从上到下”的顺序列主入口；缩进即层级。`→` 后是结果/接口。详细接口见 §7，失败恢复见 §9。

```text
抢课与蹲课（L1）
├─ 工具栏第一行
│  ├─ 导入清单（title 说明导入课程清单文件…）→ 弹窗“导入课程清单”（L2，见下）
│  ├─ 选课预设（蓝 soft）→ 弹窗“选课预设管理”（L2，见 §4.1）
│  ├─ 我的课表（蓝 soft）→ <dialog> 我的课表（L2，见 §4.3）
│  └─ 默认演练 checkbox（风险：关闭需确认）→ PATCH /api/settings
├─ 工具栏第二行：搜索框 + 状态筛选 + 批量操作
│  ├─ 停用选中（黄）/ 恢复选中（绿）→ POST /api/courses/batch {action:pause|resume}
│  ├─ 批量删除（红，确认；仅本地任务，不退选）→ POST /api/courses/batch-delete
│  └─ 添加教学班 → 弹窗“手动添加任务”（L2）→ POST /api/courses
├─ 活动任务面板（可折叠 #toggleTasksButton，显示 #activeCountBadge）
│  ├─ 模式运行栏
│  │  ├─ 预约抢课 / 预约蹲课 → 预约弹窗（L2，见 §4.2）
│  │  ├─ 开始抢课 / 结束抢课（绿 / 黄）→ POST /api/start | /api/stop {mode:'grab'}
│  │  ├─ 开始蹲课 / 结束蹲课（绿 / 黄）→ POST /api/start | /api/stop {mode:'snip'}
│  │  ├─ 加入预设（蓝 primary；有勾选任务）→ 弹窗“加入预设”（L2）→ 并入已有或新建预设（见 §4.1）
│  │  ├─ 模拟蹲课顺序 → 弹窗“模拟蹲课顺序”（L2，纯本地）
│  │  └─ 全部折叠备选 / 全部展开备选（纯前端）
│  └─ 任务行（每条课程/备选组）
│     ├─ 勾选、拖拽或 ↑↓ 或 order 输入 → POST /api/courses/reorder 或 PATCH /api/courses/:id {order}
│     ├─ 待核验行：核验 → POST /api/courses/:id/verify；清标记（黄，确认）→ POST /api/courses/:id/clear-pending
│     ├─ 普通行：停用（黄）/ 恢复（绿）→ PATCH /api/courses/:id {paused}
│     ├─ 抢课首选行：备选 → 弹窗“首选 <课程号> / <教学班>”（L2，设 1–3 个备选）→ PATCH /api/courses/:id {fallbackIds}
│     ├─ 改为蹲课 / 改为抢课 → PATCH /api/courses/:id/mode（转抢课需确认开抢时间）
│     ├─ 备选组展开/折叠（L3 折叠，纯前端）
│     └─ 删除（红 soft；仅本地任务；单删不弹二次确认，title 说明不退选）→ DELETE /api/courses/:id
├─ 已完成历史面板（可折叠）
│  ├─ 搜索 #completedSearchInput；导出 #exportCompletedButton（本地 JSON）
│  ├─ 清空（红 soft，确认）→ DELETE /api/completed
│  └─ 记录行 #completedRows（只读）
└─ 空状态提示 / 待核验横幅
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

- 字段：课程号、教学班号（非课程号，必填）、所需实验班号（本人指定）、上课时间地点（可选）、学分（启用学分上限时必填）、模式（蹲课/定时抢课）、开抢时间（仅抢课）、学期/批次（可选）。
- 按钮“核对并加入任务”（绿 success）→ `POST /api/courses`（带 `confirmed:true`、`profileId`）；成功提示“已加入本地计划（未向学校提交）”。不会自动选首个实验班。

**弹窗：备选（`openFallbackModal`）**

- 首选 `<课程号> / <教学班>`；备选 1–3 下拉，可设“无”；保存 → `PATCH /api/courses/:id {profileId, fallbackIds}`；可解除分组。备选仅在首选明确满员后才按顺位尝试。

**弹窗：模拟蹲课顺序（`previewSnipRotation`）**

- 需勾选同一学期且有班号的蹲课任务；选原课 → 本地规则 `CourseRules.planSnipRotation` 计算候选队列与顺位；纯本地，不提交。

**弹窗：时间间隔设置（`openSettingsModal`）**

- 蹲课最短/最长间隔（秒）、抢课动作间隔 ms、默认演练、自动确认、等待任务时每分钟只读检查登录状态（keepAlive）、忽略批次开放时间检验。
- 关闭默认演练需 confirm（风险黄）；保存 → `PATCH /api/settings`。

**失败/恢复要点**：提交结果只认精确核验；`待核验` 行只允许“核验/清标记”；`清标记` 必须人工确认“已到官网核对未选上”；停止/切档时在途提交保留为待核验；登录失效、429 限流、批次截止均有专门状态与退避（§6、§9）。

### 3.2 学分与学业完成（`#creditsPage`）

```text
学分与学业完成（L1）
├─ 本学期抢课额度
│  ├─ 文本：学期 · 已选 X · 上限 Y（或“尚未设置”）
│  └─ 设置学分上限 → 弹窗“学分核对与编辑”（L2，见下）
├─ 学校学业记录
│  ├─ 登录教务系统 → POST /api/academic-login {profileId}（在共用受控浏览器打开 jw.jnu.edu.cn 首页，人工登录）
│  ├─ 学业完成查询 → 弹窗“学业完成与修读建议”（L2）→ POST /api/academic-progress {profileId, includeDetails:true}；失败回退本地存档
│  ├─ 历次成绩查询 → 弹窗“历次成绩”（L2）→ POST /api/grade-history {profileId}
│  └─ （由目录渲染追加）折叠面板“按培养方案缺口选课” #catalogGaps（L2 折叠，默认 hidden，见 §3.5 说明）
├─ 学分核算（全部本地文件，不上传）
│  ├─ 选择培养方案（curriculum-plan v1）→ 局部变量 program
│  ├─ 选择历次成绩并核算（student-academic-record v1）→ 本地 CreditEngine/PlannerPreview → 预览 #auditPreview
│  ├─ 打开核算文件（credit-audit v1）→ 仅本地预览
│  └─ 清除预览 → 清 #auditPreview，重置 program
└─ 学业完成弹窗内的折叠：预选首选 details、114 成绩参考 details（L3）
```

**弹窗：学分核对与编辑（`openCreditModal`，顶栏“核对学分”与学分页“设置学分上限”共用）**

- 字段：学期、已选学分、上限；有档案且未运行时自动读取（`POST /api/term-credits {profileId}`）；`重新读取`；保存 → `PATCH /api/settings`；三项清空可关闭学分上限。
- 任务运行时禁止读取/编辑/保存，并显示“任务运行中，请先停止任务后再读取或修改学分”。
- 读取结果来自选课系统页面顶部；仅保存到当前档案设置；切档后旧响应丢弃。

**弹窗：历次成绩（`openGradeHistory(program, cb)`）**

- 需当前档案；打开即“正在读取全部学期的成绩…” → `POST /api/grade-history {profileId}`。
- 成功：显示“全部学期 · 共 N 条成绩”+ 表格（学期/课程号/课程/类别/学分/成绩/通过情况；`passed=null` 显示“待核对”），保留重修/补考各次尝试，不去重。
- 若学分页已选培养方案且成绩数据完整：出现 `按方案 <programId> 核算` → 本地生成 student-academic-record 调 `CreditEngine`/`PlannerPreview`，渲染到 `#auditPreview` 并关弹窗。
- 失败：弹窗内显示错误（例如请先登录教务系统），不返回残缺 attempts；可 `重新读取`。

**弹窗：学业完成与修读建议（`openAcademicDetails`）**

- `POST /api/academic-progress {profileId, includeDetails:true}`；成功原子写 `profiles/<profileId>/academic-progress.json`；失败回退 `GET /api/academic-progress?profileId=` 并标注“查询失败 · 显示本地存档”。
- 内容：总要求/已修/本学期已选/待修 totals；分类行；有节点明细时：分类筛选、预设筛选、推荐班次目录、`核对 114 成绩` 文件、`去目录选班`；明细表选择行更新 detail/passed。
- `去目录选班` → 关闭弹窗 → `openCatalogPage(false, {progress, groupId, catalogId, presetId, historical})`：带学业分类与预设进入目录页；可选默认“只看可选”。
- 无档案：提示先新建档案。

**失败/恢复要点**：成绩/学业依赖教务系统（jw）登录；未登录或登录失效 → 错误显示在弹窗内并提示先“登录教务系统”；切档/关窗后旧响应丢弃；学业查询失败不覆盖本地存档；成绩不落盘；本地预览文件 >2 MiB 或格式错误只提示、不清空已有预览（见 §9）。

### 3.3 未来学分与课程规划（`#planningPage`）

```text
未来学分与课程规划（L1）
├─ 理想学习计划
│  ├─ 选择 planFile（ideal-study-plan v1）→ 仅本地解析预览 #planPreview
│  └─ 清除预览 → 清空 #planPreview
└─ 当前档案的候选清单
   ├─ 显示候选数 #candidateCount、清单表 #planningCourses
   ├─ 导入候选清单 → 弹窗“导入课程清单”（同 §3.1）
   └─ 匹配课程目录 → openCatalogPage(true)：跳目录页并只显示清单课程
```

- 本页不直接写服务端；导入清单/目录匹配复用任务页与目录页的接口。

### 3.4 档案管理（`#profilesPage`）

```text
档案管理（L1）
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

### 3.5 目录与选班（`#catalogPage`）

```text
目录与选班（L1）
├─ 目录工具条（静态）
│  ├─ 预设下拉 #catalogPresetSelect（placeholder 请选择预设；切换保存当前选择）→ PUT /api/presets/selection/current
│  ├─ 管理预设（蓝 soft）→ 弹窗“选课预设管理”（L2，见 §4.1）
│  ├─ 批次清单位置：左 / 上（宽屏默认左，用户手动选择后记住）
│  └─ 最大化 / 还原 #catalogMaximize
├─ 目录工作区（renderCatalogPage 生成）
│  ├─ 实时读取条 liveBar
│  │  ├─ 校区信息 #liveCatalogCampusInfo（深色粗体 #1f2937/700 显示校区名，如“番禺校区”，无“校区：”前缀；无校区名时显示“校区待查询”或“校区 <代码>”，title 为校区代码）
│  │  ├─ 状态 #liveCatalogStatus（如“已加载 N 个批次”）
│  │  ├─ 刷新批次 → POST /api/catalogs/context（只读，不保存）
│  │  ├─ 批次下拉 #liveCatalogBatchSelect；课型下拉 #liveCatalogTypeSelect（TJKC/XGXK/FANKC/QXKC，默认 XGXK）
│  │  ├─ 从选课系统读取并保存 → POST /api/catalogs/read（保存快照到个人目录库）
│  │  ├─ 查询本批次已选课 #syncSelectedButton → POST /api/selected-courses/sync {profileId,batchCode}
│  │  └─ 公告 #liveCatalogNotice（读取/同步状态，role=status）
│  ├─ 折叠“批次清单” details.catalog-sources（L2 折叠，默认展开）
│  │  ├─ 全选 #selectAllCatalogs
│  │  ├─ 导入快照（蓝 soft）→ 文件 → 弹窗“目录快照导入预览”（L2，见下）
│  │  ├─ 载入虚构目录示例（仅演示环境，内存中）
│  │  ├─ 删除全部快照（红 soft，确认）→ POST /api/catalogs/batch-delete
│  │  └─ 快照列表 #catalogSourceList（勾选 / 导出 / 删除；单个删除有确认 → DELETE /api/catalogs/:id）
│  ├─ 筛选行
│  │  ├─ 分类/课程群 #catAcademicGroup（有学业存档或从学业弹窗带入时启用）
│  │  ├─ 只看可选 #catAvailableOnly / 只看清单课程 #catPlannedOnly / 隐藏已选 / 隐藏冲突 / 隐藏已满
│  │  └─ 关键词 #catKeywordInput
│  ├─ 分页与勾选行：每页 10/20/50/100/全部/自定义（默认 20）、上一页/下一页、#catalogRowCount、已勾选数
│  │  └─ 投入预设（蓝 primary）→ addCheckedCatalogRowsToPreset（直投，见下）
│  ├─ 作用域 #catalogScope（全部方案课程 / 当前分类 + 取消分类筛选）
│  ├─ 不完整提示 #catalogIncompleteBanner（不完整目录仍可浏览；投入前需确认）
│  └─ 结果表 #catalogRowsBody：全选 #catalogCheckAll；列：勾选、课程/教师、课号/班号、学分、时间地点、人数/容量、批次/类别、状态
│     └─ 行内实验班选择（含实验班课程需选具体实验班才能投入）
└─ 弹窗“请选择预设”（无已选预设时）
   ├─ 返回选择 → 关闭弹窗
   └─ 用勾选课程新建预设 → 弹窗“选课预设管理”（草稿，L2/L3）→ 保存 PUT/POST
```

**目录直投（投入预设）分支：**

1. `checkedCatalogTargets()` 从勾选集合取目标：跳过已选课程；跳过“含实验班但未选定具体实验班”；缺课型不猜；返回 `{targets, skipped, keys}`。
2. 无当前档案 → 打开选课预设弹窗（内部提示先新建档案）。
3. 已选预设 → 合并目标（学期不一致 toast 提示；重复跳过）；目录不完整时原生 confirm 确认并标 `catalogConfirmed`；写 `PUT /api/presets/:id`（带 `expectedUpdatedAt`）；成功清空勾选并刷新。
4. 未选预设 → “请选择预设”弹窗 → 用勾选课程新建预设 → 预设编辑器草稿（`_catalogKeys`）→ 保存 `POST /api/presets`。

**弹窗：目录快照导入预览（`handleCatalogSnapshotImport`）**

- 显示摘要与完整性警告；按钮：`仅…快照浏览器临时浏览（不落盘）`（本地内存）与 `确认保存到个人快照库` checkbox（不完整目录需勾选确认）→ `POST /api/catalogs/import/preview` / `POST /api/catalogs/import {confirm:true, profileId}`；`返回目录浏览器` 关闭。

**`#catalogGaps` 位置**：`renderCatalogPage` 把“按培养方案缺口选课”折叠面板插到学分页 `#academicProgressButton` 所在块之后（即 `#creditsPage` 内，默认隐藏，有学业 rows 才显示）；按钮会设置目录筛选。从“学业完成 → 去目录选班”跳到目录页后，该面板不在目录页。

---

## 4. 预设与预约共用分支

### 4.1 选课预设（`openPresetManagerModal`）

```text
入口：任务页“选课预设” ｜ 目录“管理预设” ｜ 任务“加入预设”弹窗核对后 ｜ 目录“请选择预设→新建” ｜ 无档案分支
└─ 弹窗“选课预设管理”（L2；操作说明在按钮 title）
   ├─ 左栏：预设新建 / 导入（选 JSON 文件）
   │  └─ 导入 → 弹窗“导入选课预设”（L3 临时层，带“返回预设”；onDismiss 回选课预设管理并保留 activePresetDraft）→ POST /api/presets/import/preview → 勾选“本人确认导入该预设到当前档案” → 确认导入（蓝 primary）→ POST /api/presets/import {confirm:true} → 重开管理弹窗
   ├─ 左栏：预设列表 #presetListBox（项数/学期/批次前缀）→ 点击切换当前草稿
   ├─ 右栏：编辑器 #presetEditorBox
   │  ├─ 预设名称、学期、默认批次、开抢时间（北京时间）
   │  ├─ 动作栏
   │  │  ├─ 保存 → 新建 POST /api/presets；已有 PUT /api/presets/:id（expectedUpdatedAt 乐观锁）
   │  │  ├─ 另存为 → 名称+“（副本）” → POST /api/presets
   │  │  ├─ 导出 → GET /api/presets/:id/export
   │  │  ├─ 查看课表 → <dialog> 我的课表（L3；带 source='preset' 与当前草稿）
   │  │  ├─ 加入活动任务（N）（绿 success）→ 勾选子集应用 → POST /api/courses/batch-add
   │  │  ├─ 按此预设预约 → 弹窗“按预设预约”（L3；关闭/返回走“返回预设”，onDismiss 重开管理弹窗并保留草稿）
   │  │  └─ 删除（确认；危险红）→ DELETE /api/presets/:id
   │  ├─ 从当前任务导入目标 / 手动加一行 / 实验班列显隐
   │  ├─ 目标表：勾选、序、拖动/上移/下移、课程信息、课号·班号、模式、批次·课型、实验班、操作（移出预设）
   │  │  ├─ 首选/备选组排序（首选决定整组顺位，备选组内排序；首选明确满员后才尝试备选）
   │  │  └─ 必填列只读；实验班/备选可编辑
   │  └─ 校验：名称/学期/默认批次/至少一个目标/课程名/课型/学分>0/含实验班需具体实验班号；错误显示在 #presetMsgBox 或 toast
   └─ 关闭按钮 → closeModal
```

- 数据模型：`normalizePreset`（v1/v2 兼容），目标含 `courseNumber`、`teachingClassId`、`testTeachingClassId`、`teachingClassType`、`campus`、`isMajor`、`mode`、`term`、`batchCode`、`credit`、`place`、`order`、`fallbackFor` 等；组内备选用 `fallbackFor` 关联首选。
- 学期与当前目录不一致时提示；重复目标跳过；保存后更新目录预设选择与当前草稿。
- 入口与标题：任务“加入预设”打开同名弹窗；预设弹窗“选课预设管理”；导入预览“导入选课预设”；预约弹窗“按预设预约”；编辑器按钮为“按此预设预约”“加入活动任务（N）”；目录按钮“管理预设”；任务页入口“导入清单”打开“导入课程清单”。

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
   └─ 关闭 / 返回预设（fromPreset 时按钮为“返回预设”）→ dismissModal；fromPreset 时 onDismiss 重开选课预设管理
```

- 每档案仅一份预约；写入 `state.json` 并由服务端定时器恢复/触发；重启后已过期预约一律 `expired-pending-confirm`，绝不自动补跑，需本人确认（执行、改约或取消）。
- 预约到点条件：任务仍有效、模式匹配、演练开关按设定时状态执行；演练开启时只演练不提交。
- 自动确认关闭时提示先开启；任务运行中不可新设预约；保存/取消后重新加载预约弹窗。
- 选择任务子集时整组备选一起绑定；缺失任务数在重建时显示。

### 4.3 我的课表（`<dialog id="timetableDialog">`，`public/lib/timetable-panel.js`）

```text
入口：任务页“我的课表” ｜ 预设编辑器“查看课表”（带草稿）
└─ 原生 dialog（L2；从预设打开时浮在弹窗上 = L3）
   ├─ 顶部：标题“我的课表”、学期 #timetableTerm、周次 #timetableWeek
   │  ├─ 读取学分 #readTimetableCredits → POST /api/term-credits（仅本次预览，不保存、不再开弹窗）
   │  ├─ 导出离线 HTML #exportTimetableButton
   │  ├─ 打印课表 #printTimetableButton
   │  └─ 关闭课表 #closeTimetableButton
   ├─ 来源筛选：学校已选 / 活动任务 / 选课预设；预设下拉 #timetablePreset（从预设编辑器打开时含“编辑中 · draft”）
   ├─ 只看首选 #timetablePrimaryOnly（默认勾选）
   ├─ 状态 #timetableStatus；周视图 #timetableView（并排冲突标红，点击/键盘看详情）
   └─ 空已选提示“可在目录中点击‘查询本批次已选课’”
```

- 课表数据来自 `/api/state`（已选、活动任务、预设、settings），冲突/学分由 `public/lib/timetable.js` 本地计算；导出 HTML 为本地生成文件。

---

## 5. 共用登录、成绩、学业与学分读取

### 5.1 两个登录入口与共用浏览器上下文

| 入口 | 打开的系统 | 本地接口 | 当前行为 |
| --- | --- | --- | --- |
| 顶栏 `登录选课系统` `#startButton` | 选课系统 `jwxk.jnu.edu.cn` | `POST /api/login` | 启动/复用当前档案的受控 Chromium，打开选课系统登录页；验证码/统一身份认证由本人完成；引擎不自动处理验证码 |
| 学分页 `登录教务系统` `#academicLoginButton` | 教务系统 `jw.jnu.edu.cn` | `POST /api/academic-login {profileId}` | `agent.openAcademicLogin()`：`ensureContext(true)` 后用**同一浏览器上下文**新建/复用 `academicHomePage`，`page.goto('https://jw.jnu.edu.cn/')`；成功后提示“请在教务首页完成登录，再回到此处选择查询项目” |

- **共用上下文**：`CourseAgent.ensureContext(true)` 启动持久化 Chromium（`chromium.launchPersistentContext(activeProfileDir(), …)`），选课页与教务页共用同一 context/cookie；`academicPages`（WeakSet）标记教务页，不随选课主页清理被关闭；选课登录与教务登录的凭证缓存由学校站点决定，程序不导出 cookie/token。
- **身份校验**：`readAcademicRecord()` 读取前校验当前档案与页面登录学号；读取中若档案或登录身份变化，返回“档案或登录身份已变化，请重新查询”。身份不一致只提示、不拦截选课提交（`identityWarning` SSE 脱敏去重提示，不写任务字段）。
- **看门狗/保活**：`src/course-agent.js` 在浏览器启动后每 60 秒触发一次看门狗；仅在引擎未运行（`!running`）且满足 `!browserActive || runtime.login === 'ok'` 时调用 `checkIdleSession()`，而 `checkIdleSession()` 先要求设置 `keepAlive`（UI：“等待任务时每分钟只读检查登录状态”）开启并按 60 秒节流。
  - **选课浏览器活跃**：只读调用 `readCatalogContext()` 检查选课系统登录；失效时标记选课登录不可用并提示重新登入；若发现学校与本机时钟相差 ≥5 秒，记录时钟偏差诊断。
  - **选课浏览器未运行但教务首页独立打开**（先点过“登录教务系统”）：只读请求 `academicHomePage` 的教务首页（`fetch('/', {cache:'no-store', redirect:'manual'})`，超时 8 秒）；返回 401/403 时将运行状态标记为需人工登录并提示“请重新登录教务系统”。教务首页须仍打开且 URL 以 `https://jw.jnu.edu.cn/` 开头。
  - 任务调度循环在全部任务均未到期且距下次检查 >15 秒时也会调用 `checkIdleSession()`。顶栏“选课登录” chip 只反映选课系统；教务登录状态由查询弹窗错误与上述提示体现。
- **切档/停止**：`agent.stop()` 停引擎并关闭受控浏览器；`browser-profile` 按档案目录隔离（默认工作区用 `profileDir`）；切换档案先停引擎再切存储，旧档案任务/回包不会写入新档案。
- **安全**：`EnrollApi` 只在选课页面上下文读取 `sessionStorage` 的 `studentInfo/token/currentCampus` 调学校接口，不回传本地 API；错误与日志不输出数字学号。

### 5.2 历次成绩（全部学期，`src/grade-history.js`）

流程：`openGradeHistory`（`public/app.js`）→ `POST /api/grade-history {profileId}`（`src/server.js`）→ `CourseAgent.readGradeHistory` → `academic-progress.readGrades(context, studentCode)` → `openAcademicPage(context, gradesEntry, '#/cjcx')` → `readGradeHistory(page, studentCode)`。

- **入口地址**：`gradesEntry = 'https://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do'`；已有同源同 pathname 的教务页则复用，否则新开并 `goto(entry + '#/cjcx')`。
- **读取前校验**：页面必须在 HTTPS `jw.jnu.edu.cn` 且 pathname 匹配 `GRADE_PATH_RE`（`/jwapp/sys/cjcx/(*default|default)/index.do`）；学号 6–24 位纯数字，并与页面/参数中的完整学号逐页核对；部分星号、无法确认、他人学号一律拒绝；错误文案不回显数字学号。
- **全量步骤**：等待加载遮罩（`.loading-mask`/`block-mask`/`blockUI`/`aria-busy`）消失与表格稳定（≥260ms）→ 顶部学期控件切“全部/全部学期”（需与最近两学期同容器）→ 点搜索 → 回到第 1 页 → 每页切 50 条（兼容原生 select 与自定义 portal 菜单）→ 翻页读完：支持下一页箭头/`seek-next`/页码输入/总记录数与总页数核对；每页再核身份。
- **失败即整体失败**：重复页、页码回退、总记录数不一致、未到末页却无下一页、超安全页数 → `{ok:false, error}`，**不返回部分 attempts**。
- **成功返回**：`{ok:true, attempts:[{term, courseCode, courseName, category, credits, score, passed}]}`；`score` 保留字符串原样；`passed` 为 true/false/null（null 显示“待核对”）；保留重修/补考各次尝试，不去重（仅合并相邻页边界重叠）。
- **前端展示与用途**：仅弹窗表格展示；若学分页已选培养方案且成绩完整，可“按方案核算”，在本地生成 student-academic-record 调 `CreditEngine` 渲染到学分页预览；**成绩不持久化**（`POST /api/grade-history` 只读返回 attempts），切档/关窗清预览。`#gradeHistoryButton` 的 title 说明“仅供本次查看与核算”，与实现一致。

### 5.3 学业完成与修读建议（`src/academic-progress.js`）

- 入口：学分页 `学业完成查询` → `openAcademicDetails()` → `POST /api/academic-progress {profileId, includeDetails:true}`。
- `CourseAgent.readAcademicProgress` 校验档案身份后调用 `readAcademicProgress(context, studentCode, includeDetails)`：复用/新开教务页 `academicEntry = 'https://jw.jnu.edu.cn/jwapp/sys/xywccx/*default/index.do'`（`#/xywccx`）；异步等待页面就绪、核对身份、点击进入详情、读取分类与节点（含 `currentCredits` 等）。
- 成功且 `includeDetails`：服务端原子写 `profiles/<profileId>/academic-progress.json`（`profileId` + `savedAt` + `progress`）；`GET /api/academic-progress?profileId=` 只读当前活动档案的本地存档。
- 查询失败：弹窗回退显示本地存档并标注“查询失败 · 显示本地存档”，不覆盖旧存档；切档/重开时旧响应丢弃（请求代次 + 档案校验）。
- 弹窗内 `去目录选班`：携带 `{progress, groupId, catalogId, presetId, historical}` 关闭弹窗并调用 `openCatalogPage(false, academic)`，目录页据此填充分类下拉、默认只看可选、选中预设。
- 无节点明细时显示分类列表与“学校未返回分类明细…”说明，不臆造节点。

### 5.4 学分读取（`POST /api/term-credits`）

- 调用方：① 顶栏 `核对学分` / 学分页 `设置学分上限` → `openCreditModal`（可自动读取、可编辑保存）；② 课表 dialog `读取学分` → `workbench.readTermCredits`（仅本次预览，不保存）；③ 任务运行前的学分上限检查（服务端读取 settings 与官网值）。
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
- **抢课直投**：`attemptStandardFastEnrollment` / `attemptStandardEnrollment` → 页面上下文 `EnrollApi.submitVolunteerInPage` 向学校 `.../elective/volunteer.do` 提交（带页面 `sessionStorage` 的 `studentInfo/token/currentCampus`、批次、教学班、实验班等参数）；`readStudentStatusInPage` 查 `studentstatus.do`。页面层只回传 `stage/code/message/receiptMessage` 与 `queueState`，**不在页面层判成功**。
- **蹲课**：`attemptStandardEnrollment` 经 Playwright 点击学校页面按钮（唯一精确匹配教学班/实验班，缺实验班转人工，不点重复按钮/不猜）；配合只读核验。
- **成功唯一标准**：`verifyCourseResult` 只读精确核验 `findExactResultRow`（匹配批次 `batchCode`、教学班 `teachingClassId`、实验班 `testTeachingClassId`，必要时学期）命中后 `completeCourse` 才移入已完成；`code=1`“添加选课成功”只代表学校受理，仍必须精确核验。

| 学校回执/状态（`classifyReceipt` + 原有 `classifyFailure`） | 判定 | 程序行为 |
| --- | --- | --- |
| `code=1`「添加选课成功」 | accepted（非最终成功） | 轮询/只读精确核验；命中才完成 |
| 状态查询 `code=0`（如 `query...`） | `processing`（`queueState=pending`） | 继续等待/查询，不判成功、不重发 |
| 状态查询 `code=1` / `code=-1` | `queueState=finished` / `failed` | finished 仍需精确核验；failed 按失败分类处理 |
| 显式容量：「教学班人数已满」「超过课容量」「超出课容量」等 | `full` | 若为抢课且有备选组且 code ∈ {-1, 0, 2} → `capacityRejected=true`、状态转人工、`activeCourses()` 放行下一备选；非显式容量文案（如“系统队列已满”）不误切，仍走有界重试 |
| `code=2`「上次提交的选课还没有处理完，请稍后」 | 未受理 `processing` 且 `attempt.queueBusy=true` | 不置成功、不换备选、不清尝试数、保留 `creditPending`；`scheduleBoundedRetry(...verifyBeforeRetry:true)` → `retry-wait`；下次先只读 `verifyCourseResult({timeoutMs:0})`，命中→完成不重发；核验不完整→待核验；完整未命中且窗口/次数允许才重试；诊断 `site_rejected` |
| 通用 processing（如「正在处理请勿重复提交」） | `processing` | 原待核验/只读核验路径，不重复提交 |
| 开放时间/批次未开始（「当前未在选课开放时间」等） | `temporary`/窗口外 | 尊重批次开放时间与 `ignoreBatchOpenTime` 设置，窗口内重试或等待 |
| 429 / 限流 | `rate_limit` | 遵守 Retry-After/退避；抢课暂停全局 `next`，不并发轰炸 |
| 302/登录页/登录失效 | `auth` | 标记登录不可用，提示重新登入；不把登录页当结果 |
| TIMEOUT / NETWORK / BAD_JSON / 缺失响应 | `ambiguous` | 先有界只读宽限核验（`noResponseGraceMs` 默认 8s、轮询 1s、`requireFinalRead`）：命中→完成不重发；核验失败/不完整→`pending-verification` 只读；完整查询明确未命中且窗口内→`verifiedMiss` + `verifyBeforeRetry` 才间隔重试 |
| 已选/重复/其他实验班 | 原分类（`already_selected` 等） | 其他实验班或已选但未精确命中→保持待核验，不降格成功、不重复提交 |

- **待核验**：只允许只读重查（`verify` 或调度器重查），绝不发起新提交；`清标记` 需本人 confirm“已到官网核对未选上”。
- **防重复**：`submissionInFlight` 落盘；停止/切档时在途提交转待核验或保留迟到结果；`verifyBeforeRetry`；同课互斥（`same_course_mutex`）；`runSeq`/`modeToken` 使旧模式旧回包失效；429 队列暂停；`attempts`/`maxAttempts`/截止时间控制。
- **身份提示**：`identityWarning` 仅脱敏去重提示，不拦截发送、不写任务字段；`sessionIdentityMatchesProfile` 记录身份核对结果；提交后核验与同步前仍核对身份。
- **诊断**：`lastResult` 含 `diagnostic`（如 `course_full`、`site_rejected`、`deadline_reached`、`course_blocked`、`fallback_review`）；右侧日志抽屉可看脱敏日志并“复制诊断”。
- **实战日追踪**：`src/grab-trace.js` 仅在 2026-12-29 北京时间窗口写时间线与回执（任务 12 位 hex 别名、白名单字段、局部遮盖、体积上限）；原始业务回执仅存本机 runtime，不进 Git、不在群聊/文档中回显。

---

## 7. 接口与路径核对表

### 7.1 页面、DOM 与前端实现位置

| 页面 | DOM | 主要前端函数/模块 |
| --- | --- | --- |
| 抢课与蹲课 | `#tasksPage` | `public/app.js`：`bindEvents`、`renderTasks`、`openCourseListModal`、`openQuickAddModal`、`openFallbackModal`、`openSettingsModal`、`addSelectedTasksToPreset`、`previewSnipRotation`、`openPresetMergeModal` |
| 学分与学业完成 | `#creditsPage` | `openCreditModal`/`readTermCredits`、`openGradeHistory`、`openAcademicDetails`、本地预览 `renderPlannerPreview`、`CreditEngine`、`PlannerPreview` |
| 未来学分与课程规划 | `#planningPage` | 本地 `planFile` 解析、`openCourseListModal`、`openCatalogPage(true)` |
| 档案管理 | `#profilesPage` | `openNewProfileModal`、`openAccountModal`、`openProfileImportModal`、`exportProfile`/`exportShareProfile` |
| 目录与选班 | `#catalogPage` | `renderCatalogPage`、`renderCatalogRows`、`checkedCatalogTargets`、`addCheckedCatalogRowsToPreset`、`handleCatalogSnapshotImport`、`openCatalogPage`、`selectCatalogPreset` |
| 选课预设 | `#modalBackdrop` 内 | `openPresetManagerModal`、`renderPresetEditor`、`renderPresetSidebar`、`handlePresetImportPreview`、`collectPresetDraftFromDom` |
| 预约 | `#modalBackdrop` 内 | `openAppointmentModal`、`getAppointment`、`apptStartIso` |
| 我的课表 | `<dialog id="timetableDialog">` | `public/lib/timetable-panel.js`（`createTimetablePanel`）、`public/lib/timetable.js` |
| 双页/侧栏 | `#workspacePanes`/`.sidebar` | `public/lib/workspace.js`（`PAGE_IDS` 等） |

### 7.2 本地 HTTP 接口（全部仅本机）

| 业务 | 注册与处理位置 | 主要数据或操作 |
| --- | --- | --- |
| 目录快照和预设 | [plan-library.js](src/plan-library.js) 的 `register` 和 `savePreset` | 导入预览、按档案保存、选择当前预设和更新冲突检查 |
| 任务、预约、运行状态 | [server.js](src/server.js) → [course-agent.js](src/course-agent.js) | 校验档案与任务范围、调度、推送状态和日志 |
| 教务登录与查询 | [server.js](src/server.js) → `openAcademicLogin`、`readGradeHistory` 和 [academic-progress.js](src/academic-progress.js) | 登录上下文、本人身份校验、学业存档和临时成绩 |
| 个人档案 | [server.js](src/server.js) → [profile.js](src/profile.js)、[store.js](src/store.js) | 创建、切换、导入导出及持久化 |

**状态 / 引擎 / 设置**

| 方法与路径 | 用途 | 说明 |
| --- | --- | --- |
| `GET /api/state` | 完整状态 + 最近日志 | 首次加载与兜底刷新；同时有 SSE |
| `GET /api/events` | SSE 推送 `state` / `log` | 保留最近 200 条日志。发送前若该连接已积压至少 1 MiB，服务端断开该连接。EventSource 重连后收到最新状态，断连期间的日志事件不回放。 |
| `POST /api/login` | 打开选课系统登录 | 受控浏览器人工登录 |
| `POST /api/start` | 启动引擎（可带 mode） | 兼容旧入口 |
| `POST /api/start-mode` | 按模式启动（snip/grab） | 前端 `bindModeButton` 使用 |
| `POST /api/stop` | 停止全部并关浏览器 | 顶栏“停止全部” |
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
| `POST /api/academic-login` | 打开教务系统首页（共用 context；`{profileId}`） |
| `POST /api/grade-history` | 读取全部学期成绩（`{profileId}`） |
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
- 不上传云端、无遥测；所有档案、任务、目录、预设、学业存档只在本机，历次成绩仅在内存展示/核算、不落盘。学校站点只经受控浏览器访问，且使用本人人工登录态。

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
| `profiles/<profileId>/academic-progress.json` | 最近一次成功的学业完成存档（`profileId`、`savedAt`、`progress`） |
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
| 教务系统未登录/登录过期 | 弹窗内错误“请先点击‘登录教务系统’…” | 不返回空数据冒充成功；人工登录后重新读取 |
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
| 顶栏登录按钮 | 登录选课系统 | 打开选课系统 `jwxk.jnu.edu.cn` 人工登录；不自动处理验证码 |
| 顶栏登录 chip | 选课登录 | 只反映选课系统登录状态；教务登录在学分页单独入口，状态由查询弹窗与看门狗提示 |
| 顶栏停止 | 停止全部 | 风险黄 `.btn.warning`；停止抢课与蹲课并关闭受控浏览器 |
| 顶栏学分 | 核对学分 | 打开“学分核对与编辑”弹窗，可自动读取并编辑保存 |
| 顶栏设置/日志 | 时间间隔设置 / 展开日志/诊断 | 打开设置弹窗 / 展开右侧日志抽屉 |
| 模式运行按钮 | 开始抢课 / 结束抢课 / 开始蹲课 / 结束蹲课 | 开始为绿 `.btn.success`；结束为黄 `.btn.warning` |
| 任务批量操作 | 停用选中 / 恢复选中 / 批量删除 | 停用黄；恢复绿；批量删除红且确认 |
| 任务行 | 核验 / 清标记 / 停用 / 恢复 / 备选 / 删除 | 清标记黄且确认；删除红 soft、单删不弹确认；仅删本地任务 |
| 已完成历史 | 清空 | 红 soft，确认后清空本地历史 |
| 清单导入 | 导入清单 → 导入课程清单 | 弹窗内“更新清单并选班”“将所选班级加入任务表”为绿 `.btn.success` |
| 手动添加 | 添加教学班 → 手动添加任务 → 核对并加入任务 | 提交按钮绿；只加入本地任务，不向学校提交 |
| 预设 | 选课预设 → 选课预设管理 | 编辑器动作：保存、另存为、导出、查看课表、加入活动任务（N，绿）、按此预设预约、删除（红）；导入弹窗“导入选课预设”，带“返回预设” |
| 任务加入预设 | 加入预设 | 弹窗标题同名；可新建或并入已有预设 |
| 目录 | 管理预设 / 投入预设 / 导入快照 / 删除全部快照 / 查询本批次已选课 | 投入预设蓝 `.btn.primary`；删除全部快照红 soft 且确认；弹窗“目录快照导入预览” |
| 目录实时条 | 校区名（如“番禺校区”）深色粗体；状态“已加载 N 个批次” | 无“校区：”前缀；无校区名时显示“校区待查询/校区 <代码>”，title 为校区代码 |
| 课表 | 我的课表 / 查看课表 / 读取学分 / 导出离线 HTML / 打印课表 | 读取学分仅本次预览、不保存；从预设编辑器打开“查看课表”时带未保存草稿 |
| 学分弹窗 | 学分核对与编辑 / 重新读取 | 顶栏“核对学分”与学分页“设置学分上限”共用 |
| 学业与成绩 | 登录教务系统 / 学业完成查询 / 历次成绩查询 | 历次成绩仅供本次查看与核算，不保存；学业完成成功写本地存档 |
| 未选预设 | 请选择预设 | 返回选择 / 用勾选课程新建预设 |
| 预约 | 管理预约 / 按预设预约 / 预约抢课 / 预约蹲课 / 取消预约 | 取消预约红 `.btn.danger`；从预设打开时带“返回预设” |
| 日志抽屉 | 清空显示 | 仅清空前端日志显示，不影响任务 |

### 10.3 颜色规范与 CSS 实现（`public/style.css`）

颜色语义：**红 = 删除/不可逆**；**绿 = 启用/应用生效/开始**；**黄 = 风险/中断**；**蓝 = 选课预设/私人档案入口及主操作强调**；中性色用于普通查看/关闭/筛选。

| 语义 | 用途 | CSS token / 类 | 当前使用 |
| --- | --- | --- | --- |
| **危险红** | 删除、清空、不可逆操作 | `--danger: #ad263b`、`--danger-bg: #ffecef`；`.btn.danger`（#c0283d 白字）、`.btn.danger-soft`（浅红底红字） | 批量删除、清空已完成历史、删除预设、删除单个/全部目录快照、任务行删除、取消预约 |
| **生效绿** | 启用、开始、恢复、应用生效 | `--teal: #006857`、`--teal-bg: #e0f6ed`；`.btn.success`（#167344 白字）、`.btn.success-soft`（#e6f6ec 绿字） | 开始抢课、开始蹲课、恢复选中、恢复任务、预设“加入活动任务”、清单“更新清单并选班”“将所选班级加入任务表”、手动“核对并加入任务” |
| **风险黄** | 关闭保护、忽略限制、清除待核验、修改上限、预约重确认/取消、停止、暂停、不完整目录确认 | `--amber: #854600`、`--amber-bg: #fff3dc`；`.btn.warning`（#f2b63d 深色字）、`.btn.warning-soft`（#fff5dc 深黄字） | 停止全部、结束抢课/结束蹲课、停用选中、停用、清标记；关闭默认演练后 chip 变黄 `live-mode`；风险横幅与确认提示 |
| **预设/档案蓝** | 选课预设与私人档案入口，以及主操作强调 | `--blue: #1555a5`、`--blue-bg: #e6f1ff`；`.btn.primary`（蓝 #1555a5 白字）、`.btn.primary-soft`（蓝浅底蓝字） | `.btn.primary`：投入预设、加入预设、选课预设、管理预设、新建档案、登录选课系统、学业完成查询、历次成绩查询、打印课表、保存/确认导入等；`.btn.primary-soft`：导入清单、我的课表、登录教务系统、读取学分、导出离线 HTML、导入档案等次级入口 |
| **中性** | 关闭、取消、返回、刷新、查看、筛选、导出（非危险）、重新读取、载入示例 | `.btn`（白底描边）；`.link-btn`（蓝字链接） | 关闭、取消、返回预设、时间间隔设置、添加教学班、设置学分上限、选择培养方案、打开核算文件、导出当前档案、载入虚构目录示例等 |
| **状态与局部** | 状态 pill、健康状态、导航当前页、校区信息 | `.pill.ok/selected/dry-run-ok` 绿；`.pill.warn/pending-verification/preheated/manual/retry-wait` 黄；`.pill.bad/full/error/permanent-failed/deadline/max-attempts` 红；`#liveCatalogCampusInfo { color:#1f2937; font-weight:700 }`；`--teal` 用于导航当前页/健康 ok/日志 success；`--blue` 用于焦点 outline、链接、选中行 | 任务状态、目录与课表状态、诊断健康格、实时日志与校区信息 |

### 10.4 层级与交互检查清单

- [ ] 主页面 → 弹窗 → 弹窗内折叠，常规 ≤3 层；确需第 4 层必须是可返回的弹窗内弹窗，且取消/返回不丢草稿（使用 `openModal` 第 4 参 `onDismiss` 或显式返回按钮）。
- [ ] 每个弹窗有明确关闭/取消；进入子流程（预约、导入预览、新建档案）有“返回”并保留原草稿。
- [ ] 入口名、弹窗标题、主按钮文案一致；长说明在 `title`/tooltip/`details`。
- [ ] 删除/清空/风险操作有确认（单条任务删除除外，仅删本地任务），按钮颜色符合 §10.3。
- [ ] 主界面不出现英文技术字段/格式名/原始异常；技术细节进 tooltip/日志。
- [ ] 状态可见：引擎、选课登录、教务登录提示、演练、预约；加载中按钮禁用防重复点击。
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
