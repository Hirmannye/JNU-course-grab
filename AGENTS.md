# 暨大选课工作台 · JNU-course-grab

Windows 本地应用。网页和 Electron 共用一套 JavaScript 工作台与 Express 服务，Playwright 控制独立浏览器。工作台可用 114 的培养方案和历次成绩 JSON 临时核算学分，Excel 导入与清单生成由 114 工具负责。

[使用与数据格式](README.md) · [操作树与接口](DESIGN.md) · [运行、依赖与打包](package.json) · [发布版本与附件](https://github.com/Hirmannye/JNU-course-grab/releases) · [诊断样本规则](test/fixtures/README.md)

## 开工前

1. 在仓库根运行 `git rev-parse --show-toplevel` 和 `git status --short --branch`，核对当前分支和已有改动。保留协作者的在途工作，交接时说明涉及的文件。
2. 按下表找到入口和测试，用 `rg` 查调用方。以当前源码、测试和配置核对行为。改字段时沿界面、HTTP/SSE、持久化、导入导出检查往返，明确支持的数据版本。
3. 优先复用现有规则和组件。在输入、网络和文件读写边界校验。修复缺陷时先用虚构数据复现，再补能捕获该问题的回归用例。

## 版本与协作

- **0.1.4 在支线开发**。以运行效率和用户操作逻辑为先，允许破坏性更新，包括停止兼容 0.1.3 的档案、预设和接口。此约定优先于下文的旧版兼容要求。改动时说明受影响的格式、识别方式和重新建档或迁移路径。遇到无法读取的旧数据时提示用户，保留原件，禁止静默清空或覆盖。
- 多人并行前先互通最新需求、分支、工作树、在途改动和文件边界。主管按目标拆出负责人、待办和验收条件。变更需求时明确作废项并同步停工范围。交付前由复核人对照原始需求、变更和实际测试逐项核对完成证据。

## 维护 Goal / Todo / Done 清单

使用 [TODO.md](TODO.md) 作为项目清单。开工前核对原始需求及后续变更，分工、改需求、交接和验收时同步清单与协作任务板。

- **Goal** 记录用户要达成的结果、版本范围和可核验的验收条件。需求变更时明确替代或取消的事项。
- **Todo** 按目标拆出可执行步骤，标注负责人、依赖或阻塞点，保留未验证项。多人协作时明确文件边界。
- **Done** 验证通过后从 Todo 移入，关联原目标、实现入口、验证方法和实际结果。区分模拟验证、实站验证与用户验收。收尾逐项回查需求，每项都有完成证据或明确的剩余待办。

## 维护设计文档与操作层级

修改操作流程、对象或接口前先查 [DESIGN.md](DESIGN.md)，交付时按实际实现同步。主文档保留导航，复杂分支可拆到 `design/`。选用操作树、接口表或调用图，以读者能从入口追到结果为准。

- 操作树写清入口、层级、前置条件、状态变化、返回路径、草稿保留和失败恢复。
- 接口表或调用图串起界面动作、程序模块、方法与路由、请求和响应对象、字段来源与去向，注明读写范围、档案归属及异常处理。对照调用方、实现和测试核查。

### 工作台操作设计

1. 优先消除歧义。按钮写清动作和对象，区分查询、保存到本机、加入任务、启动和实际提交。长说明放在悬停提示，并为键盘用户保留可访问名称或说明。影响真实提交、删除范围或数据完整性的关键信息应直接可见。
2. 删除重复标签和内部字段。校区可用时只显示黑色粗体校区名，代码放入提示。界面用「蹲课」「定时抢课」，技术标识留给代码与协议。
3. 删除等不可逆操作用红色，启用和应用生效用绿色，风险操作用黄色，投入预设和保存到私人档案用蓝色。保留明确文字、禁用状态和键盘焦点。
4. 常规流程最多三级（主页面 → 弹窗 → 折叠区），特殊流程最多四级。优先用并排页面对照信息。子操作可返回来源并保留同档案草稿、勾选和顺序。修改流程时同步 `DESIGN.md` 的操作树、程序调用关系、接口和数据归属。
5. 目录左侧为课程群和筛选，中间搜索，右侧翻页和每页数量。勾选后直接投入当前档案上次选择的预设，未选时提示选择或新建。默认定时抢课，沿用预设学期和时间。预设可勾选子集加入任务，保持首选与备选关系。培养方案缺口在学业页默认折叠，支持与目录分屏对照。

## 按改动定位与验证

在根目录使用 Node.js 20 及以上版本。依赖缺失时按 `package-lock.json` 执行 `npm ci`。开发时可用 `npm run start:web` 启动网页或 `npm start` 打开桌面端。

下表测试文件均在 `test/` 下，可用 `node --test test/course-rules.test.js` 这样的命令单独运行。

| 改动 | 先读 | 重点验证 |
| --- | --- | --- |
| 档案、清单、旧工作区恢复 | `src/profile.js`、`src/store.js` | `profile-model.test.js`、`profile-store.test.js`、`store.test.js` |
| 课程目录、选班与冲突 | `src/catalog-reader.js`、`src/catalog-schema.js`、`public/lib/course-rules.js` | `catalog-reader.test.js`、`catalog-context.test.js`、`catalog-refresh.test.js`、`course-rules.test.js` |
| 学业完成与成绩 | `src/academic-progress.js`、`src/grade-history.js`、`src/course-agent.js`、`public/app.js` | `academic-progress.test.js`、`academic-progress-ui.test.js`、`grade-history.test.js` |
| 快照、预设、预约、HTTP/SSE | `src/plan-library.js`、`src/server.js`、`public/app.js` | `server.test.js`、`profiles-api.test.js`、`preset-catalog-appointment.test.js` |
| 调度、演练与结果核验 | `src/course-agent.js`、`src/enroll-api.js` | `preset-scheduling.test.js`、`course-agent.test.js`、`course-agent-safety.test.js`、`enroll-api.test.js` |
| 工作台交互和布局 | `public/index.html`、`public/style.css`、`public/catalog-page.css`、`public/lib/workspace.js`、`public/app.js` | `workbench-ui.test.js`、`preset-catalog-appointment.test.js`。实看双页焦点、筛选、长表滚动和预设直投，覆盖 980×680、1280×860 及大屏 |
| 桌面桥接、启动或分发 | `electron-main.js`、`preload.js`、`scripts/start-web.js`、`package.json` | 按受影响入口验证启动、退出、文件对话框及数据目录。打包变更运行 `npm run build:win -- --publish never`，核对 `dist/` 下安装版与便携版 |

收尾运行 `npm run check`（语法）和 `npm test`（离线回归）。浏览器用例需要本机 Edge，可用 `PLAYWRIGHT_EDGE_PATH` 指定可执行文件。核对跳过数，分别说明实际运行的检查、失败或跳过项和未验证范围。改入口、格式或用户操作时同步 README，改表内路径或命令时同步本文件。

### 最终检查必须核验内存管理与垃圾回收（GC）

- 蹲课常持续数小时。用虚构数据覆盖长时间轮询、空闲登录检查、重复启停、切档与退出。记录负载、轮次、墙钟时长和模拟时长，区分加速测试与实时时长。
- 预热后分段采集 Node 堆、RSS、活动定时器、监听器及页面数量。涉及前端时检查渲染进程的 DOM、订阅和脱离文档的节点。可在隔离测试中用 `node --expose-gc` 比较各段回收后的堆基线，禁止在生产轮询中强制 GC。
- 检查日志、缓存、待处理请求是否有界，停止和切档后看门狗、SSE、浏览器页面及事件订阅能否按生命周期释放。若回收后持续增长或资源重复累积，定位持有者、修复并复测。交付说明实测数字和未覆盖项。

## 按业务归类并统一命名

- 按档案、目录、预设、任务、学业等业务归类程序名、模块、接口、对象（object）、字段和测试。先确定一个简练准确的英文关键词，跨层保持词根和含义一致，按所在语言或协议的惯例调整大小写与分隔符。
- 例如历次成绩对应 `grade-history.js`、`POST /api/grade-history`、`readGradeHistory()` 和 `gradeHistoryButton`。改名时查全引用，核对请求与响应对象、持久化字段、界面、测试及设计文档，外部协议差异写清映射关系。

- 所有 Agent 设计接口、路由、字段、函数和变量时，优先使用准确、自然、易读的英语。先查现有调用方、README 和测试，同一概念沿用同一术语。上下文明确时用简短关键词，避免逐字长译、拼音、自造缩写或含义不明的代号。
- 动作用动词，数据用名词，布尔值表达可判断的状态。区分时间点与时长，时长注明单位，例如 `startAt`、`retryAfterMs`。学校接口的原始字段名按协议保留，在适配层映射。
- 蹲课统一使用 `snip`，抢课统一使用 `grab`。对象、接口、运行状态、任务文件及预设均使用这两个拼写。旧模式仅在读取时通过 `public/lib/course-rules.js` 的 `storedTaskMode` 归一化。改动时验证新旧请求、任务文件和预设往返。

## 必须保留的行为

- **档案隔离**。切换前先停止旧任务。写入校验发起时的 `profileId`，切档后丢弃旧响应。兼容默认工作区的 `state.json`。导入先预览再确认，保留待核验记录与演练设置。
- **清单交接**。`course-list` v1 接收 `name`、`credits`、`category`、`group`、`status`。兼容 `credit-plan` v1，跳过已通过课程。按规范化名称与学分匹配时列出所有候选，由本人选定教学班。
- **目录与预设**。`course-catalog` v1 一份对应一个学期、批次、校区和课型。保留人数 0 与未知的区别，缺页、重复页、截断要显示原因。目录不完整时，缺失项仍待核实。`selection-preset` v1 保留目标顺序、批次和课型，同一学期可跨批次。各类班号与课程号用字符串保留前导零。需要实验班却缺具体班号时交回本人确认。
- **演练与核验**。新档案默认演练，演练提交次数必须为零。受理后以批次、教学班和实验班精确匹配结果为准。已受理但结果未确认时保留待核验状态，重启后只核验，防止重复提交。
- **预约**。按北京时间展示，持久化时间带时区。一次预约只覆盖绑定的档案与任务。重启已过期或执行条件发生变化时需要本人重新确认。

- **登录与查询**。同一档案复用受控浏览器和登录检查。教务首页由本人手动登录，学业与成绩分别直达查询页。历次成绩切换到全部学期，保持「是否有效」为「是」，优先每页 100 条，兼容 50 条，从首页读至末页，核对身份、条数与重修记录。

## 所有支线合入 main 的流程

1. 按模拟 PR → 审核 → CI → 合并执行。禁止用支线整树覆盖 main、强推或重置主线。开发提交、合入主线、远推、打包分别按授权执行。
2. 模拟 PR 记录主线与支线的提交号、共同祖先、双向独有提交、文件差异和行为变化。可用 `git merge-base main HEAD`、`git log --left-right --cherry-mark --oneline main...HEAD`、`git diff --stat main...HEAD`。0.1.4 还须逐项对照 v0.1.3、0.1.4 早期提交及当前 main 的修复，标出保留、替代和有意废弃的行为及测试依据。
3. 在隔离的临时集成分支从最新 main 试合并。逐项审核文本冲突与逻辑冲突，特别检查无 Git 冲突却改变行为的代码。复核人检查修复清单、兼容性取舍、回归用例和最终差异。
4. 对候选合并结果执行 CI，至少包括语法检查、完整离线测试、受影响入口及内存和 GC 核验。记录通过、失败、跳过和未验证范围。审核通过、CI 通过且获准合入后，才通过 Git merge 合入 main。任一端有新提交时重新比对并复验。合并后核对历史和实际结果。

## 运行数据与发布

- 测试只用虚构数据和本地模拟。服务测试在加载 `src/server.js` 前把 `JNU_RUNTIME_DIR` 指向独立临时目录，直接运行服务时默认使用仓库下的 `runtime/`。Electron 主进程自行设置 `%APPDATA%/JNU-course/grab/runtime`，跨工具交换目录为 `%APPDATA%/JNU-course/exchange`。桌面冒烟使用独立测试用户环境，避免读取或迁移个人档案。
- 登录由本人完成，真实选退课须本人明确授权。保持服务仅监听本机回环地址、Electron 上下文隔离与沙箱。禁止输出凭据或含凭据的链接。日志、截图和诊断样本先脱敏。个人档案、真实清单课表、浏览器数据与日志均排除在 Git 和发行包之外，同时检查 `.gitignore` 和 `package.json` 的 `build.files`。
- 目标仓库为本项目主线 `Hirmannye/JNU-course-grab`（独立仓库，版本从 v0.1.0 起，自带完整实现）。提交前核对 origin 的拉取与推送目标，仅暂存明确路径，检查 `git diff --cached --name-status` 和待发布提交范围；发布版本与附件通过 GitHub Releases 管理。
- **本机 DSH**。按 `DSH_HOME`（默认 `%USERPROFILE%/.dsh`）下的 `facts/PATHS.md`、`facts/LEDGER.md` 和数据根内任务 116 的 `CODE-STORE-116.md` 管理仓库。以 `layout.json` 定位数据根内的 `code/repos/<owner>/<repo>/`，按 `code/registry.json` 查询并复用唯一工作树，任务关联只登记在该表。仅在数据根内执行 Git 操作，保留 `.git`，禁止嵌套仓库或在会话目录初始化仓库。
