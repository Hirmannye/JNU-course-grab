# 暨大选课工作台 · JNU-course-grab

Windows 本地应用。网页和 Electron 共用一套 JavaScript 工作台与 Express 服务，Playwright 控制独立浏览器。工作台可用 114 的培养方案和历次成绩 JSON 临时核算学分，Excel 导入与清单生成由 114 工具负责。

[使用与数据格式](README.md) · [运行、依赖与打包](package.json) · [发布版本与附件](https://github.com/Hirmannye/JNU-course-grab/releases) · [诊断样本规则](test/fixtures/README.md)

## 开工前

1. 在仓库根运行 `git rev-parse --show-toplevel` 和 `git status --short --branch`，核对当前分支和已有改动。保留协作者的在途工作，交接时说明涉及的文件。
2. 按下表找到入口和测试，用 `rg` 查调用方。以当前源码、测试和配置核对行为。改字段时沿界面、HTTP/SSE、持久化、导入导出检查往返，兼容旧数据。
3. 优先复用现有规则和组件。在输入、网络和文件读写边界校验。修复缺陷时先用虚构数据复现，再补能捕获该问题的回归用例。

## 按改动定位与验证

在根目录使用 Node.js 20 及以上版本。依赖缺失时按 `package-lock.json` 执行 `npm ci`。开发时可用 `npm run start:web` 启动网页或 `npm start` 打开桌面端。

下表测试文件均在 `test/` 下，可用 `node --test test/course-rules.test.js` 这样的命令单独运行。

| 改动 | 先读 | 重点验证 |
| --- | --- | --- |
| 档案、清单、旧工作区恢复 | `src/profile.js`、`src/store.js` | `profile-model.test.js`、`profile-store.test.js`、`store.test.js` |
| 课程目录、选班与冲突 | `src/catalog-reader.js`、`src/catalog-schema.js`、`public/lib/course-rules.js` | `catalog-reader.test.js`、`catalog-context.test.js`、`catalog-refresh.test.js`、`course-rules.test.js` |
| 学业完成查询 | `src/academic-progress.js`、`src/course-agent.js`、`public/app.js` | `academic-progress.test.js`、`academic-progress-ui.test.js` |
| 快照、预设、预约、HTTP/SSE | `src/plan-library.js`、`src/server.js`、`public/app.js` | `server.test.js`、`profiles-api.test.js`、`preset-catalog-appointment.test.js` |
| 调度、演练与结果核验 | `src/course-agent.js`、`src/enroll-api.js` | `preset-scheduling.test.js`、`course-agent.test.js`、`course-agent-safety.test.js`、`enroll-api.test.js` |
| 工作台交互和布局 | `public/index.html`、`public/style.css`、`public/app.js` | `workbench-ui.test.js`、`preset-catalog-appointment.test.js`。实看浅色窗口、键盘焦点、筛选、长表滚动和目标篮，覆盖 980×680、1280×860 及大屏 |
| 桌面桥接、启动或分发 | `electron-main.js`、`preload.js`、`scripts/start-web.js`、`package.json` | 按受影响入口验证启动、退出、文件对话框及数据目录。打包变更运行 `npm run build:win -- --publish never`，核对 `dist/` 下安装版与便携版 |

收尾运行 `npm run check`（语法）和 `npm test`（离线回归）。浏览器用例需要本机 Edge，可用 `PLAYWRIGHT_EDGE_PATH` 指定可执行文件。核对跳过数，分别说明实际运行的检查、失败或跳过项和未验证范围。改入口、格式或用户操作时同步 README，改表内路径或命令时同步本文件。

## 命名约定

- 所有 Agent 设计接口、路由、字段、函数和变量时，优先使用准确、自然、易读的英语。先查现有调用方、README 和测试，同一概念沿用同一术语。上下文明确时用简短关键词，避免逐字长译、拼音、自造缩写或含义不明的代号。
- 动作用动词，数据用名词，布尔值表达可判断的状态。区分时间点与时长，时长注明单位，例如 `startAt`、`retryAfterMs`。学校接口的原始字段名按协议保留，在适配层映射。
- 项目指定的模式名为蹲课 `snip`、抢课 `garb`。工作台和新调用使用这两个拼写，运行状态用 `snipRunning`、`garbRunning`。v1 响应和存储沿用 `watch`、`rush`，统一通过 `public/lib/course-rules.js` 的 `storedTaskMode` 和 `taskModeName` 转换。改动时验证新旧请求、任务文件和预设往返。

## 必须保留的行为

- **档案隔离**。切换前先停止旧任务。写入校验发起时的 `profileId`，切档后丢弃旧响应。兼容默认工作区的 `state.json`。导入先预览再确认，保留待核验记录与演练设置。
- **清单交接**。`course-list` v1 接收 `name`、`credits`、`category`、`group`、`status`。兼容 `credit-plan` v1，跳过已通过课程。按规范化名称与学分匹配时列出所有候选，由本人选定教学班。
- **目录与预设**。`course-catalog` v1 一份对应一个学期、批次、校区和课型。保留人数 0 与未知的区别，缺页、重复页、截断要显示原因。目录不完整时，缺失项仍待核实。`selection-preset` v1 保留目标顺序、批次和课型，同一学期可跨批次。各类班号与课程号用字符串保留前导零。需要实验班却缺具体班号时交回本人确认。
- **演练与核验**。新档案默认演练，演练提交次数必须为零。受理后以批次、教学班和实验班精确匹配结果为准。已受理但结果未确认时保留待核验状态，重启后只核验，防止重复提交。
- **预约**。按北京时间展示，持久化时间带时区。一次预约只覆盖绑定的档案与任务。重启已过期或执行条件发生变化时需要本人重新确认。

## 运行数据与发布

- 测试只用虚构数据和本地模拟。服务测试在加载 `src/server.js` 前把 `JNU_RUNTIME_DIR` 指向独立临时目录，直接运行服务时默认使用仓库下的 `runtime/`。Electron 主进程自行设置 `%APPDATA%/JNU-course/grab/runtime`，跨工具交换目录为 `%APPDATA%/JNU-course/exchange`。桌面冒烟使用独立测试用户环境，避免读取或迁移个人档案。
- 登录由本人完成，真实选退课须本人明确授权。保持服务仅监听本机回环地址、Electron 上下文隔离与沙箱。禁止输出凭据或含凭据的链接。日志、截图和诊断样本先脱敏。个人档案、真实清单课表、浏览器数据与日志均排除在 Git 和发行包之外，同时检查 `.gitignore` 和 `package.json` 的 `build.files`。
- 目标仓库为本项目主线 `Hirmannye/JNU-course-grab`（独立仓库，版本从 v0.1.0 起，自带完整实现）。提交前核对 origin 的拉取与推送目标，仅暂存明确路径，检查 `git diff --cached --name-status` 和待发布提交范围；发布版本与附件通过 GitHub Releases 管理。
- **本机 DSH**。按 `DSH_HOME`（默认 `%USERPROFILE%/.dsh`）下的 `facts/PATHS.md`、`facts/LEDGER.md` 和数据根内任务 116 的 `CODE-STORE-116.md` 管理仓库。以 `layout.json` 定位数据根内的 `code/repos/<owner>/<repo>/`，按 `code/registry.json` 查询并复用唯一工作树，任务关联只登记在该表。仅在数据根内执行 Git 操作，保留 `.git`，禁止嵌套仓库或在会话目录初始化仓库。
