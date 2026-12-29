# 暨大选课工作台（JNU-course-grab）

面向暨南大学本科生选课系统（`jwxk.jnu.edu.cn`）的 Windows 助手：本地网页工作台 + Electron 桌面窗口，支持按个人档案管理清单、只读课程目录、选课预设、蹲课、定时抢课和应用内单次预约。新档案默认演练（0 提交），登录认证由本人在受控浏览器中完成。

> 本项目不是暨南大学官方产品，与学校及选课系统开发方无隶属关系。请先确认学校规则允许自动化辅助，并自行核对课程、教师、时间冲突与教学班。真实选退课需要本人在软件中明确关闭演练并确认。

## 版本

- **0.1.4 开发分支**基于已发布的 0.1.3。
- 数据格式：`course-list`、`course-catalog` 和普通 `selection-preset` 使用 v1，含备选的 `selection-preset` 使用 v2；本地路由与 SSE 覆盖档案、目录、预设、预约、任务与诊断。
- 桌面端将个人档案、快照、预设、预约、完成历史和浏览器数据保存在 `%APPDATA%\JNU-course\grab\runtime`，跨工具交换的课程 JSON 放在 `%APPDATA%\JNU-course\exchange`。

## 功能总览

各页面的操作步骤、接口和数据流见[工作台设计](DESIGN.md)。

- 个人档案：新建/导入预览确认/导出/切换；任务、完成历史、目录快照、预设、预约按 `profileId` 隔离；切换档案前先停止旧任务。
- 114 计划清单：导入 planner 的 `course-list` v1，包含课程名、学分、类别、组和状态五个字段。也接受 `credit-plan` v1，跳过已通过课程。导入时先预览再确认。
- 课程目录：登录后只读读取当前学期/批次/校区/课型的教学班列表；按页并发读取、完整性校验、秒级时间戳保存快照；支持导入预览确认、导出、删除与跨快照勾选。
- 选课预设：把选中的具体教学班（含明确实验班）按顺序保存为预设；支持新建、编辑排序、另存、删除、导入预览确认、导出，并应用到任务表。
- 应用内单日预约：为当前档案绑定一部分任务与执行设置，在未来某一北京时间点自动启动引擎一次；支持取消、改约、过期后人工确认。
- 蹲课（`snip`）和定时抢课（`grab`）可以独立启停、同时运行，共用一个受控浏览器和串行调度器。活动任务表支持逐行切换模式、批量暂停、恢复和删除，按 `order` 调度到期任务，同课互斥。点击「活动任务」或「已完成历史」可独立折叠和展开表格。勾选活动任务后，点「结束蹲课」右侧的「加入预设」，可新建预设或并入同学期的已有预设，核对后点「保存」。
- 已完成历史：按关键字、模式、结果类型、时间区间筛选，分页返回；可导出或清空。
- 诊断与日志：浏览器、登录、页面、课程返回的脱敏诊断；可展开日志、复制不含凭据的诊断信息。
- 启动/分发方式：最终用户运行 `JNU-course-grab-Setup-<版本>-x64.exe` 安装（创建「暨大选课工作台」桌面快捷方式，安装目录内主程序 `JNU-course-grab.exe`）；开发时可用 `npm start` 打开 Electron 窗口或 `npm run build:win` 打包。`start-web.vbs`/`stop-web.vbs`/`start-web.cmd` 仅为本地开发辅助，已列入 `.gitignore`，不随仓库/发行包发布。

## 快速开始（Windows 10/11）

系统要求：Windows 10/11，已安装 Microsoft Edge / Chrome 或其他受支持的 Chromium（Playwright 只控制系统浏览器，不改日常浏览器配置）。仅源码开发需要 Node.js 20+。

### 最终用户：安装 Setup（推荐）

1. 从发布页（GitHub Releases）下载 `JNU-course-grab-Setup-<版本>-x64.exe`；
2. 运行安装器，可选择安装目录；安装后创建桌面/开始菜单快捷方式「暨大选课工作台」，实际主程序为安装目录中的 `JNU-course-grab.exe`；
3. 双击桌面快捷方式，工作台以最大化窗口启动。点击标题栏的还原按钮后，窗口尺寸按 1920×1080 和屏幕可用区域取较小值。桌面版内置本地服务与前端，无需 Node.js/npm/VBS。
4. 可选便携版 `JNU-course-grab-Portable-<版本>-x64.exe`（单文件自解压到临时目录后运行，启动较慢，仅备用）；
5. 当前构建未做代码签名，Windows SmartScreen 可能提示未知发布者（需点「更多信息 → 仍要运行」）。

> 仓库只保存源码，不提交 EXE/Setup；安装包由构建产出并作为 Release 资产发布，不要提交进 Git。

### 本地数据目录与多程序协作

- Grab 私有数据：`%APPDATA%\JNU-course\grab\runtime`（Electron `userData` 下 `grab\runtime`；含 `profiles\` 个人档案及导入的 114 清单 `courses`、任务、完成历史、`catalogs\`、`presets\`、`browser-profile*`、`state.json`、`active-profile.json` 等）。
- 共享交换目录：`%APPDATA%\JNU-course\exchange`（学分/清单工具与 grab 之间只通过版本化 JSON 交接：`course-list` v1 / `credit-plan` v1；生成方原子写入，grab 只读，导入需预览→本人确认→写入当前档案，不自动覆盖）。建议其他工具使用 `%APPDATA%\JNU-course\credits`、`%APPDATA%\JNU-course\planner` 各自私有目录，不共用同一个 `runtime`。
- 导入/导出文件对话框默认打开 `%APPDATA%\JNU-course\`（Electron 原生对话框 `preload.js` + `ipcMain`；导出默认路径同样在 `%APPDATA%\JNU-course\`）。
- 如需彻底清除登录状态：关闭程序后删除对应 `browser-profile*` 目录；个人档案/清单只在本地，不上传仓库或安装包。

### 源码开发 / 自行打包

```bat
cd D:\dsh-data\code\repos\Hirmannye\JNU-course-grab
npm ci                   :: 或 npm install（需要 electron/electron-builder 时会联网）
npm start                :: 打开 Electron 桌面窗口（开发）
npm run build:win        :: 生成 NSIS Setup + Portable EXE 到 dist/
```

- `npm run start:web` 默认使用仓库下的 `runtime/`。本机辅助脚本 `start-web.vbs` 和 `start-web.cmd` 默认使用 `%APPDATA%\JNU-course\grab\runtime`。两种网页启动方式均可在启动前设置 `JNU_RUNTIME_DIR` 指定数据目录。辅助脚本和 `stop-web.vbs` 仅供本地开发。
- 打包产物命名：`dist\JNU-course-grab-Setup-<版本>-x64.exe`（发行主下载）与 `dist\JNU-course-grab-Portable-<版本>-x64.exe`（可选）。`build.files` 只打包 `electron-main.js`、`preload.js`、`src/**/*.js`、`public/**/*.js`、`public/index.html`、`public/style.css`、`public/timetable.css`、`public/icon.png`、`build/icon.png`、`package.json`，不会打包 `runtime/`、档案、快照或预设；应用图标为仓库 `build/icon.png`（暨大校徽样式）。

## 我的课表

侧栏打开「我的课表」，默认只显示「本期已选」。可叠加「活动已选」和「选课预设」，切换「只看首选」或查看过往学期。点击课程块查看班号、教师、教室和来源。预设编辑器中的「查看课表」可直接预览当前草稿。过往学期按本地学业记录和本次查询的历次成绩整理，匹配同学期目录补充上课信息，时间缺失时单列。

同一课程号的多个首选班即使时间错开，也会标红并列出班号。请保留一个首选，把其他班设为备选或移除。不同课程号的同名同学分课程会提示「疑似重复」，请核对课程号和总学分。

每个课程块显示学分。缺少学分或时间时，工作台会查找当前档案的目录快照。学分不明确时显示待核对，时间不明确时单独列出。

核对预设前，在「课程目录」中同步相关批次的已选课程。课表默认勾选「只看首选」，预计总学分为同学期已选学分加上勾选来源中尚未选中的首选和独立课程，按课程号去重。取消勾选可对照备选的时间冲突，备选始终排除在预计总数外。切换周次不影响学期总数。点击「读取学分」可用选课页同学期的最新数据临时预览，关闭课表后恢复使用已保存的参数。

完整同步按批次保存本期已选，核验成功的课程随即加入。退出登录后仍能查看。改学号后需重新同步。学校另行选退课后，点「查询本批次已选课」刷新该批次，完整的空清单也会生效。提交核验使用学校实时结果。

「导出离线 HTML」保存当前学期勾选的课程与学分估算，离线仍可切换周次。「打印课表」使用当前周次，支持横向打印和保存 PDF。

## 本地开发版工作台与 114 文件

左侧栏切换页面，收起后只显示图标。点「双页」可并排查看两个页面。点击一侧或用键盘将焦点移入该侧，再点侧栏，只切换这一侧。如果目标页面已在另一侧打开，则直接聚焦该页。点「单页」保留当前聚焦的页面。两侧共用顶栏选定的档案，切换页面保留任务勾选和筛选。 拖动分隔条可在 20% 至 80% 间调整宽度，按 Esc 取消拖动，双击恢复均分。侧栏可交换左右页。点页头 × 关闭，全部关闭后从侧栏任选一页恢复单页。

- **选课台**提供演练开关、时间间隔设置、任务和预约，默认打开这一页。搜索和状态筛选位于工具栏左侧。单击任务行的非控件区域可勾选或取消，表头复选框全选可见任务。单条删除立即移除该本地任务。学期统一显示为 `2026-2027-2`。日志面板可复制脱敏诊断信息。
- **课程目录**可读取课程目录、导入快照、筛选教学班并投入预设。课程群和筛选条件在左，紧跟搜索、每页行数和翻页，右侧选择预设并投入。默认每页 20 行，也可自定义正整数。
- **学业情况**可以设置本学期抢课额度、手动查询学校记录，或打开 114 的 `credit-audit` v1 核算结果。要从原始文件核算，点「选择培养方案」打开 `curriculum-plan` v1，再点「选择历次成绩并核算」打开 `student-academic-record` v1。两份文件的 `programId` 必须相同。
- **未来规划**可以打开单份 `ideal-study-plan` v1 查看目标学分、分学期课程和占位项。下方另列当前档案的候选清单。通过「导入候选清单」预览并确认 `course-list` 或 `credit-plan`，再点「匹配课程目录」选择具体教学班。
- **档案管理**提供脱敏档案列表、新建、编辑档案信息（昵称/学校/学号）、完整备份导入与导出，以及独立的「导出分享副本」入口供不同用户间分享模板。 每个档案分行显示脱敏学号、历次成绩与学业完成的最后成功查询时间。

本地核算按课程号归并历次成绩，缺号时按课程名归并，同名课程可能合并。已选包含未通过课程，已修只计通过课程。知识群列在所属分类下。学校学业记录和抢课额度以对应学期的学校数据为准。

每份预览 JSON 上限 2 MiB。请本人核对文件归属。预览只在当前窗口显示，点击「清除预览」、切换档案或退出即可清除。任务、候选清单和抢课额度由各自的确认操作写入。

## 典型使用流程

1. **新建、自定义或分享个人档案**。进入「档案管理」新建档案或预览并确认导入。顶部显示当前档案名和脱敏账号。要修改基础信息，先选中该档案，再点「档案管理 → 编辑档案信息」，可同时修改显示名称（昵称）、学校 `school` 和学号（1–20 位纯数字、保留前导零）并一次原子保存；三项旧值任一已被并发修改都会拒绝覆盖并提示重开窗口。档案 `profileId`、原有清单、任务和历史记录都会保留。选课前或提交后核验时，若档案学号与学校登录学号不一致，工作台会弹出提示并继续使用网页当前登录的账号。修改档案信息不会切换网页登录账号。
   - **完整备份导出与分享副本分开**：「导出当前档案」导出完整备份（含原 `profileId`、学号、`pendingVerifications` 待核验记录等，文件名 `<profileId>.json`），适合本人备份迁移。「导出分享副本」导出中性名称文件 `课程档案-分享副本.json`：使用新 UUID `profileId`、清空 `accountId`、去除 `pendingVerifications`、名称固定为中性名称（`共享课程档案`），只带课程清单 `courses` 和计划 `plans`，适合发给其他用户。
   - **导入前自定义与防覆盖**：导入档案预览弹窗中可直接修改昵称、学校和学号（接收方分享副本需填写本人学号），也可勾选「作为新档案导入」生成新 `profileId` 并不带入原文件待核验记录。同一 `profileId` 但学校或学号不同会被后端拒绝覆盖（409 保护跨人档案），前端会打开弹窗并预选「作为新档案导入」供安全导入，不会覆盖已有档案。
   - 如果预览后本机档案又有修改，点击「更新预览」核对最新差异，再确认导入。
2. **导入 114 清单**：在独立的学分/planner 工具生成 `course-list` v1；回到工作台点击「导入清单」，在「导入课程清单」弹窗核对差异后确认。也可导入本地教学班目录 JSON（数组或带 `rows` 对象），编号一律按字符串保留前导零。
3. **读取教务课程目录**：点击右上角「登录」，在受控浏览器中本人登录并进入选课系统；回到工作台打开「课程目录」，选择批次和常用课型（推荐班/专业课 `TJKC`、通识选修 `XGXK`、方案内 `FANKC`、全校 `QXKC`），校区由批次与选课上下文自动带出（不提供手填跨校区入口），点击「从选课系统读取并保存」。保存时复用本次目录查询返回的批次列表，保留有效的批次和课型。看到「已保存」后，可立即在左上角切换批次继续读取。要重新获取最新批次时，点「刷新批次」。读取结果按 `course-catalog` v1 保存在当前档案的 `catalogs/`，文件名 `catalog-YYYYMMDD-HHmmss.json`（北京时间，同秒加序号）。旧课型（如 `FXKC`）或旧快照/预设/任务中的类别仍可兼容读取与使用。
4. **筛选与勾选**。批次清单的「全选」可勾选或取消全部快照。点击「删除全部快照」并确认后会清空当前档案列表中包括未勾选项在内的全部快照，并清除临时快照，已有任务和预设保留。
   - 多份快照中课程名、教师、上课时间地点、学分、学期、校区、主辅修和实验班信息一致的课程合并显示。默认显示较新的记录，优先保留已勾选的班级。不同批次、课型或编号可在批次列切换来源，同一快照内的平行班分别保留。
   - 勾「只看清单课程」按清单课程名和学分匹配，可再按课程号、班号、课程名或教师搜索。含实验班时须选定具体实验班。
5. **投入预设**。在「课程目录」上方选择预设。工作台会记住该档案上次的选择。勾选教学班后点「投入预设」，课程按勾选顺序追加并自动保存。重复的教学班会跳过。新课程默认定时抢课，沿用预设的学期和开抢时间。未选择预设时，弹窗可返回选择或用勾选课程新建，填写学期后保存。投入成功后左侧保留目录，右侧「选课预设」立即显示新增班次。未保存的名称、勾选和排序保留在本档案的页面草稿中，切档或重启前请保存。
6. **选课预设**：编辑/命名/排序/另存/删除；可导入预览确认或导出 JSON。预设记录 `term`、`batchCode`、可选 `startAt`、`campus`、`isMajor`（字符串）、`beginTime/endTime/serverTime`（带时区 ISO 或北京时间字符串，缺失为空串）与有序 `targets`（含 `order`、mode、课程号、教学班号、实验班号、课型上下文及同名字段）。预设 `startAt` 留空时按目标批次 `beginTime` 计算开抢时间（重启后仍生效）；应用预设到任务表时保留上述字段、默认演练与待核验记录，并对已选、不可选和时间冲突做预检。
7. **预约**。正式抢课请先关闭默认演练并开启自动确认。主页预约绑定勾选的活动任务，未勾选则绑定全部，至少须有一个可执行任务。请提前登录对应账号，保持电脑唤醒、工作台运行、引擎空闲。预约到点启动一次引擎，任务按预约和自身开抢时间中较晚的时间开始尝试。更改任务或执行设置后请核对并重新预约。
8. **运行任务**。在选课台分别预约、开始或结束抢课和蹲课。结束最后一个模式后可继续待命。顶栏「登出停止」结束两种模式，清理受控浏览器的登录状态并关闭浏览器。默认演练只做检查，提交次数为零。

### 本地开发版的学分、备选与替换型蹲课

- **本学期学分**。停止任务并登录本人选课系统，在「学业情况」点击「核对学分」。「全校课程」读取主修已选学分和主修上限，「方案内课程」读取页顶的已选学分和上限。核对学期与任务一致、已选学分和上限准确后点击「保存学分」。学分上限按档案和学期保存，同学期再次保存覆盖旧值。官网有多个同名上限时会列出候选值，只预填唯一的正数。只有明确标为已选的学分才会填入已选栏。缺项可手动补齐，最多两位小数。三项一起清空并保存可关闭限制。在官网另行选退课后请重新核对。
- **达限停抢**。同学期新核验成功的课程按课程号去重，计入已选学分。待核验任务预留额度，学期不符、学分缺失或单门超出剩余额度的抢课任务转人工核对。达到本地上限后停止抢课，蹲课继续运行。学校明确返回学分上限时停止全部任务。
- **添加抢课备选**。把首选和备选班级投入同一预设，在「选课预设」中将备选行的归属改为对应首选。每个定时抢课首选可带 1–3 个备选班，同课不同班可以编为一组。
- **保存和调整**。拖动或上下移动首选会带着整组移动，备选只在组内排序。备选可改挂到其他首选或改为独立首选。移除首选时确认整组移除。调整后点「保存」，需要执行时再勾选课程并点「加入活动任务」。合并同一首选时保留已有顺位，新备选接在末尾。勾选部分活动任务加入预设时可确认带上整组。
- **应用预设**。含备选的预设使用 v2，旧版会拒绝导入，避免误把备选都当作首选。备选紧跟所属首选，`fallbackForOrder` 指向首选的 `order`，按出现顺序确定顺位。应用时生成本档案的新任务 ID 并一次保存整组。预约需包含整组。停止任务后可在任务表改组，改组后请核对暂停状态并重新预约。解除分组会暂停移出的备选。
- **核对开抢时间**。从当前任务导入空预设时，若所有抢课任务同一时刻开始，自动填入共同时间。预设开始时间对所有抢课目标生效。各批次时间不同时请留空，按各自批次的开始时间执行。缺时间时会列出需要补齐的班级，整批等确认后再加入。
- **查看备选**。备选默认按顺位展开。点击首选课程号上方的箭头可以单独收起或展开一组，也可以在活动任务栏点击「全部折叠备选」「全部展开备选」。行末的「备选」用于调整分组和顺序。折叠只影响列表显示和勾选，预约和执行仍按整组处理。
- **只加入部分课程**。打开预设时默认全选。点表头复选框取消全选，再勾选需要的课程，点「加入活动任务」。勾选备选会同时勾选对应首选，取消首选会取消其全部备选。也可以只勾选首选。工作台按预设顺序预检并加入勾选的课程，显示首选、备选和任务总数。保存和导出仍包含整份预设。
- **核对预设**。已保存、从任务导入或来自目录的课程资料只读。需要更换班级时，移除旧行并从目录重新添加。仅「手动加一行」创建的新行可填写课程资料和实验班号，保存后锁定。仍可调整开抢时间、模式、备选归属和排序。点击「加入活动任务」后，首屏显示加入结果或具体拦截原因。
- **批量删除**。全选只勾选可见行。勾选折叠组的首选时，确认框列出隐藏的备选数量和删除总数，确认后整组删除。展开的组需手动勾齐全部成员。取消、展开后漏选组员、组内仍有提交中或待核验任务时，整批保留。删除只影响本地任务。
- **何时切换**。只有明确的课程满员拒绝才会启动备选。超时、限流、网络错误、混合错误和结果待核验时均等待原目标处理。若 A 的备选 A1 与另一个首选 B 同课或上课时间冲突，先等 B。B 核验成功后跳过 A1 评估 A2，B 明确满员后才允许 A1。无法核对时间时交回本人确认。组内选中一门后其余任务暂停并解除分组。
- **不同组的备选冲突**。A1 先入队后，同学期的 B1 若与 A1 同课或上课时间重叠，就等待 A1 的结果。A1 退避重试或待核验期间，B1 和 B2 都等待。A1 明确满员后重新评估 B1，A1 确认选中后跳过 B1、评估 B2。同时满足入队条件的备选按任务顺序处理。
- **替换型蹲课**。停止任务，按偏好从高到低勾选同学期同批次的蹲课任务，点击「替换型蹲课」，确认原课和顺位。例如已有 A，依次勾选 B、C。如果先选中 C，核验成功后才退 A，继续等 B。选中 B 后核验并退 C。正式执行需要开启自动确认并关闭演练。学号、班号、批次或结果不明确时整组转人工，先到学校核对再解除替换关系。

[任务 160 的进度与验收](TODO.md)

## 两种任务模式与实现方式（核心）

### 1. 蹲课（snip）：页面模拟点击

- 适合持续等待放出余量：默认每 20–30 秒随机检查一次（设置允许 15–180 秒）；每轮按课程号刷新/搜索最新数据。
- 提交路径使用 Playwright 在受控页面模拟操作：找到目标行点击「选择」（`.cv-choice`）→ 确认弹窗「选择」（`.cv-sure`）→ 处理成功/失败提示；方案内课程按页面流程先选择教学班再确认；含实验班时点击实验班选择按钮（`#testCourse_choice_btn`）。
- 实验班号保留前导零，只有唯一精确匹配时才自动勾选。找不到或匹配多项时交给本人确认。
- 演练模式下只读取/预检，**0 次提交**，不点击确认按钮；只有关闭演练且本人确认后才会点击。
- 若返回的容量、可选标记、按钮状态相互矛盾，标记「返回结果无法可靠识别」并停止本轮自动点击。

### 2. 定时抢课（grab）：页面内直连 HTTP 请求

- 有课型上下文（`teachingClassType` / `queryType` / `submitType`，来自目录选班或预设）的任务，**不模拟点击**：在已登录的受控页面内用 `page.evaluate(fetch)` 直接向学校接口发请求（`src/enroll-api.js`）。
- 提交：`POST /xsxkapp/sys/xsxkapp/elective/volunteer.do`，表单 `addParam = JSON.stringify({ data: { operationType: "1", studentCode, electiveBatchCode, teachingClassId, isMajor, campus, teachingClassType, ... } })`（其中 `isMajor` 取任务 `isMajor` 字符串、空时默认 `"1"`；`campus` 优先取任务 `campus`、空时回退页面当前校区）。可选 `testTeachingClassID`（仅任务有明确实验班号时）；教材字段 `needBook` 默认不采集、不发送。
- 受理与确认：`code === "1"` 只表示**已受理入队**，不等于最终成功。随后轮询 `POST /elective/studentstatus.do`（`code 1` 完成、`-1` 失败）与 `GET /elective/courseResult.do` 精确匹配（批次、教学班号、实验班号一致）后才算成功。
- 直选请求默认 1.8 秒超时。超时、断线或响应无法解析时，只读查询 `courseResult.do`，默认宽限 8 秒，每轮间隔约 1 秒。学校提示已选、处理中或页面调用仍未结束时，仅核验结果。批次、教学班、实验班匹配后确认成功。
- 宽限结束时完整查询仍未命中，才安排至少 2 秒后的重试。补发前再查一次，已选则完成，查询失败、重复页、缺页或无法识别教学班则转待核验。重试受 `maxAttempts` 和批次截止时间约束。目录的 `endTime` 与配置的截止时间同时存在时取较早值。
- 抢课等待提交间隔结束后再核对任务、身份和截止时间。等待期间已暂停、删除或已截止的任务跳过本次提交，保留剩余尝试次数。
- 已受理 `code=1` 但确认窗口内未看到精确结果：进入「待核验」，**只查询结果、不自动重发**；本人可在官网核对后点击核验/清除标记。
- 学校明确返回教学班类型不匹配时，在四种常用课型内轮换，每类最多一次。实验班类型不匹配或候选耗尽时转人工核对。
- 抢课任务有批次开放时间时等到开放再提交。首轮默认间隔 300 毫秒。已满、尚未开放等明确业务暂拒只让对应目标退避。有截止时间且未显式设次数上限时，默认在开放后的前三分钟内（缺少开放时间时从任务启动时刻起算）按 1、2、3 秒退避，之后上限为 10 秒，到截止停止。学校指定更长等待时间时以学校为准。限流触发账号共享退避。HTTP 302 或 HTML 触发只读结果核验，明确登录失效时提示登录。
- 正式执行带批次快照的任务前重新读取批次。批次失效、校区、主辅修标记或时间变化时转人工核对。旧任务缺少快照时只能核对已有信息。
- 在「课程目录」中选择批次，点击「查询本批次已选课」从学校只读获取已选记录，可查看课程数和已知学分。结果按课程号去重，学分缺失单独计数。缓存命中时执行前会再查学校结果。
- 导入目录时遇到「理论课选课轮次」弹窗，工作台会选择与所选批次唯一匹配的可用轮次并确认。匹配不明确时，请在学校页面手动确认后点「刷新批次」。读目录报错时可展开「日志/诊断」，查看失败阶段和耗时。
- 顶栏点「登录」，由本人在受控浏览器完成学校认证。选课和教务共用当前档案的浏览器。切档或「登出停止」时关闭浏览器。
- 点击「学业完成查询」优先打开本地三栏明细，「本地学业存档」只读本机。工作台复用学业查询标签页，自动点击唯一可用的「查看详情」。有多个培养方案时，请本人打开对应详情，再点「重新读取」。学号匹配且学校「本数据上次计算时间」更新时替换当前档案存档。查询失败时显示该档案上次保存的结果与时间。
- 点击「历次成绩查询」核对本人学号，选择全部学期，保持「是否有效」为「是」，优先每页 100 条，兼容 50 条，读取至末页。工作台在弹窗中显示各次成绩，保留重修记录。要按方案核算，先选择培养方案文件。遇到通过状态不明的记录，请核对成绩后再用文件核算。
- 学业查询显示培养方案总计和一级分类的要求学分、已修学分及在读学期已选学分，缺失值显示「未知」。未考试的课可能已计入学校的在读已选学分。选课学期与在读学期不同时，两学期的选课额度分开核对。
- 点击左栏分类的任意位置，中栏按下级分段展示缺口、已选和课程候选，右栏列出已修明细。选择同选课学期的预设，唯一匹配时自动选中。预计缺口按在读课程全部通过、预设首选成功估算。备选不计分，同一课程按课号去重，跨分支归属不明的首选单列。父级包含子级，查看总量请用学校汇总。
- 从学业页点「去目录选班」，或在左页打开「课程目录」，右页打开「学业情况」。有学业查询记录时，右页可展开默认折叠的「按培养方案缺口选课」。各课程群显示要求、已修、已选、预选和剩余缺口，并统计可选课程数与教学班数。切换预设或投入课程后，首选参与缺口、冲突和可用学分计算，备选不重复占用额度。
- 点击分类卡片会筛选选课学期内该分类及下级的课程，并勾选「只看可选」。可切换课程群、查看「全部方案课程」或叠加关键词。筛选排除已知已修、已选、已满、不可选、时间冲突和超过剩余学分的班次，切换课程群或启用「只看可选」会取消范围外的勾选。取消「只看可选」可查看满员等教学班。余量取自快照，选课前可刷新目录、查询本批次已选课。
- 在读学期已选课程会从可选池移出，切换预设时仍计入已选明细。选课学期与在读学期不同时，下学期已选的预设首选可抵扣预计缺口，选课额度只扣一次。学期或课号缺失时请核对学校明细。
- 用「必修」「知识群」「已达标」「还有缺口」筛选。必修会比较剩余候选学分与缺口。若学校未返回分页总数、明细缺页或学分未知，仍列出已知候选课程，所属分类及上级分类显示「可选总分待核对」。知识群没有独立要求时参考上级要求。选择完整的同学期目录，可按余量、已知冲突、首选及本地学分上限筛选推荐班次。目录快照的余量以读取时间为准。
- 学校只给出状态码时，逐门修读结果待核对。可点「核对 114 成绩」选择本人的 `student-academic-record` v1 JSON，按课号补充已通过课程。有分数且未通过的记录提示核对重修，同号已有通过记录时优先认定通过。缺课号的记录单列参考。成绩只在本次弹窗内使用，关闭或切档即清除，汇总仍取学校值。
- 含实验班但拿不到 `testTeachingClassId`：任务停在 `manual` 跳过、不猜测；明确指定实验班号后才带该字段直发（该直发字段尚待实站验证）。
- 无课型上下文的旧任务/手填任务：回退调用学校页面自带 `window.addVolunteer(window.buildAddVolunteerParam(tcId))`（仍是 JS 请求而非点击），并用页面结果函数确认。
- `source` 只读页面会话：`token` 从页面 `sessionStorage` 读取，只用于页面内同源请求，不写入磁盘/日志、不打包。请求头包含 `token`、`language`、`X-Requested-With: XMLHttpRequest`、表单 `Content-Type`，同源 Cookie 由浏览器自动携带。
- 抢课任务需要指定教学班号与启动时间（`startAt`）。同一账号按 `order` 串行处理到期任务，同批次同课程号互斥。默认两次提交至少间隔 300 毫秒，设为 0 也按序等待。同账号的抢课任务共享限流等待时间。
- 队列已处理但结果尚未出现时，任务转待核验，调度器继续检查其他课程。账号队列状态缺少班号，若前一次提交的处理状态仍不明，后续受理只按目标班核验，避免串课。
- 北京时间 2026-12-29 当天，桌面版在 `%APPDATA%\JNU-course\grab\runtime` 本地记录实际抢课，次日自动停写。两个文件按任务别名、尝试次数和事件序号关联。
  - `grab-20261229.log` 记录提交、核验、重试、明确满员后评估备选、冲突跳过和完成时间，上限 2 MiB。客户端超时无法判断学校是否收到请求。
  - `grab-20261229-receipts.log` 独立保存提交、页面确认、队列和迟到回执，含阶段、返回码、分类和耗时。文件上限 8 MiB，写满时工作台提示并停止追加。每行一条 JSON，`msg` 保存学校 `msg` 或 `message` 的业务原文，保留换行、连续空格、课号、流水号和超过 500 字的内容。可识别的凭据、链接、学号和邮箱会替换为 `[redacted]`。网页正文和本地异常省略文案。回执仅供本机复盘，队列状态属于账号，选中结果仍需按班号核验。

> 说明：通识/全校与方案内课程直发均以学校当前实测为准；**方案内课程直发与实验班直发字段尚需实站验证**；未验证场景可先用蹲课页面点击流程。

### 3. 只读目录读取（不提交）

- 登录后在页面内调用 `GET /student/{code}.do?timestamp=...` 获取学生上下文（批次列表、当前批次、校区、服务器时间、当前课型提示）。
- 课程列表按类别映射接口（POST 表单 `querySetting` JSON：`data{studentCode,campus,electiveBatchCode,isMajor,teachingClassType,checkConflict,checkCapacity,queryContent}` + `pageSize:"50"` + `pageNumber` 从 0 起 + `order:""`）：
  - `TJKC` 推荐班：`recommendedCourse.do`（失败回退 `queryCourse.do`）；
  - `XGXK` 通识选修：`publicCourse.do`（回退 `queryCourse.do`）；
  - `QXKC` 全校：`publicCourse.do` 或 `queryCourse.do`（按 `sysParam.canSelectALLKC`，互为回退）；
  - `FANKC/FAWKC/TYKC/CXKC/FXKC` 等方案内/其他：`programCourse.do`（回退 `queryCourse.do`）；`FXKC` 使用 `isMajor:"0"`，`FLQXKC` 归一为 `QXKC`。
- 每页读取 50 条，最多 120 页（6000 条），最多并发 6 路。缺少 `totalCount`、页失败、重复行、跳过无效行、截断或数量不一致时，原因记入 `incompleteReasons` 并标记 `complete=false`。完整时 `total === rows.length`。旧快照若因 1000 或 2000 条上限被截断，请用新版后台重新读取并保存。
- `tcList` 扁平化：同一课程下多个教学班各自成行，父级字段补齐缺失的课程号/课程名/教师/学分/院系；`testTeachingClassID` 字符串保留；`hasTest` 由接口标记、实验班号或 `testClasses` 推导；人数/容量明确 0 与未知分开（`peopleKnown` / `capacityKnown`）。
- 读取结果保存为 `course-catalog` v1 快照（`runtime/profiles/<profileId>/catalogs/catalog-YYYYMMDD-HHmmss.json`，北京时间秒级防重名）。历史快照用于浏览与制定预设，执行前仍需重新核对当期课程信息。

## 数据分层与本地存储

| 数据 | kind | 内容 | 位置 |
| --- | --- | --- | --- |
| 学业进度 | 学校明细 | 汇总、分类、逐门状态和保存时间 | `<runtime>\profiles\<profileId>\academic-progress.json` |
| 个人档案 | `profile` v1 | 本人姓名/学校/账号、候选课程 `courses`、计划 `plans` | `%APPDATA%\JNU-course\grab\runtime\profiles\<profileId>\profile.json`（旧数据可在同目录 `state.json` 默认工作区） |
| 计划课程清单 | `course-list` v1（也接受 `credit-plan` v1） | 114 输出的五字段课程（名称/学分/类别/组/状态） | 导入到当前档案 `courses`；跨工具交换放 `%APPDATA%\JNU-course\exchange` |
| 获取到的课程列表 | `course-catalog` v1 | 学期/批次/校区/课型 + 教学班行 + 完整性 | `%APPDATA%\JNU-course\grab\runtime\profiles\<profileId>\catalogs\` |
| 选课预设 | `selection-preset` v1 / v2 | 名称/term/batchCode/startAt/有序 targets | `%APPDATA%\JNU-course\grab\runtime\profiles\<profileId>\presets\<presetId>.json` |
| 任务（按模式分开） | 当前工作区模式文件 | snip/grab 任务数组（API/引擎仍聚合为 `courses`） | `<runtime>\snip-tasks.json`、`<runtime>\grab-tasks.json`（个人档案在其 `profiles\<profileId>\` 下） |
| 完成/预约/设置 | 当前工作区 state | `completed`、`appointment`、`settings` 等（不再重复保存课程任务） | `<runtime>\state.json` 或 `<runtime>\profiles\<profileId>\state.json`；旧 state.json 中的 `courses` 仍可读取并迁移 |
| 浏览器数据 | Chromium profile | Cookie/登录状态 | `<runtime>\browser-profile*\`（按门户区分） |

- 当前档案指针：`<runtime>\active-profile.json`（默认 `<runtime> = %APPDATA%\JNU-course\grab\runtime`）。切换档案先 `agent.stop()`，旧任务停止后才切换存储；切换后旧档案任务不会污染新档案。
- 三份数据不混淆：计划清单管「学什么」；课程目录是学校某次读取的教学班快照（带秒级文件名、完整性、批次/类别）；预设管「按什么顺序抢哪些具体教学班/实验班、何时」。
- 导入前请核对预览并确认。档案身份不一致或清单预览已过期时，请重新核对当前档案并刷新预览。导入保留既有待核验记录和当前演练设置。导出时请核对所选档案与文件名。
- 所有个人数据不进 Git、不进安装包；`.gitignore` 忽略 `runtime/`、`profiles/`、`*.profile.json`、`start-web.vbs`、`stop-web.vbs`、`start-web.cmd`、`*.exe` 等。分享源码或 EXE 时不要附带 runtime。

## 应用内单日预约（非 Windows 计划任务）

- 在活动任务栏点「预约抢课」或「预约蹲课」。未勾选时预约该模式的全部任务，勾选后仅预约其中符合该模式的任务。首选与备选整组绑定。每个档案同时保留一份有效预约，保存新预约会替换原预约。点击顶部预约状态可查看、改期或取消。改期保留原任务范围和模式，不受当前勾选影响。
- 预约绑定当前档案、任务范围 `taskIds`、任务内容、演练设置和门户。自 0.1.2 起新建的预约还会核对自动确认设置。支持取消及过期后本人重新确认、立即执行或改约。
- 预约每隔最多 1 小时核对本机时间，时钟回拨后继续等待。程序持续运行时，定时器迟到不超过 30 秒、所属档案和任务快照一致且引擎空闲，服务才会启动所选任务一次，状态置 `fired`。
- 运行中迟到超过 30 秒，或重启时预约时间已到，预约转为 `expired-pending-confirm`，需本人重新确认。任务、演练或门户设置变化以及引擎忙碌时也会暂停执行。切档后只在原档案恢复预约，触发失败记录为 `failed`。
- 预约只负责「到点启动引擎」，不会自动切换登录账号或绕过认证；到点后若浏览器会话失效/需要验证码，会停下等待人工登录。
- 程序未运行或电脑关机时**不会**触发；本版本不注册 Windows 计划任务/开机自启。需要的话另行由用户授权配置。

## 设置与默认值

- 默认演练 `dryRun: true`、`autoConfirm: true`、`autoPickExperiment: false`；蹲课间隔 `snipMinSeconds: 20` / `snipMaxSeconds: 30`（允许 15–180）；`grabActionGapMs: 300`（毫秒，取 [jnu-course-grabber 的最小提交间隔](https://github.com/x1nghao/jnu-course-grabber/blob/82f61d8e6f668954c28ec0617727dad114aec288/jnu-course-grabber.user.js#L47-L48)，可设为 0，旧档案沿用已保存值）；`maxAttempts: 8`（任务或设置可配 1–100）；`baseBackoffMs: 1000`；`batchDeadlineAt: null`。
- `PATCH /api/settings` 仅接受本科入口 `portal=standard`，可改 `snipMinSeconds`、`snipMaxSeconds`、`grabActionGapMs`、`autoConfirm`、`autoPickExperiment`、`dryRun`、`maxAttempts`、`baseBackoffMs`、`batchDeadlineAt`、`keepAlive`、`ignoreBatchOpenTime`、`disableIdentityWarning`、`hideDefaultWorkspace`。
- 任务字段：`courseNumber`、`teachingClassId`（字符串 1–64 位，保留前导零）、`testTeachingClassId`、`mode`（`snip` 或 `grab`）、`startAt`、`term`、`batchCode`、`courseName`、`teacher`、`place`、`teachingClassType/queryType/submitType/typeCode`、`confirmed`、`dryRun`、`maxAttempts`、`order`、`presetId` 等。

## 任务状态与核验

- 常见状态：`queued`、`scheduled`、`checking`、`verifying`、`preheated`、`dry-run-ok`、`available`、`full`、`retry-wait`、`pending-verification`、`not-found`、`paused`、`manual`、`error`、`permanent-failed`、`max-attempts`、`deadline`、`selected`。
- 停止/重启恢复：`checking` 但未提交 → 恢复为 `queued`；存在在途提交/`pendingVerification` → 标记待核验先只读查询；`paused` 尊重用户停用。
- 待核验：已受理但确认超时/在途提交未知/重启中断，进入 `pending-verification`；期间只查结果不重发；确认未选上后由本人点击清除标记（`POST /api/courses/:id/clear-pending`）或核验（`POST /api/courses/:id/verify`）。
- 超时/断线策略见上文抢课实现；同课程号目标互斥，按任务顺序与到期时间执行。

## 浏览器与登录

- 程序先查找系统默认 Chromium、Edge 和 Chrome，再查找本机已安装的 Playwright Chromium。找不到时显示浏览器诊断。选择按钮缺失、重复或班号变化时转人工核对。
- 灰色侧栏底部的「设置」打开独立页面，可与其他页面并排使用。四项开关逐项立即保存，保存失败时恢复原值并提示原因。可在此开启等待期间的登录检查，默认关闭。仅登录教务时检查教务首页，选课待命时检查选课登录状态。任务运行期间只在所有任务距检查还有 15 秒以上时检查。每分钟最多一次。读取批次时发现本机与学校时钟相差至少 5 秒会提示，预约按本机时间执行。 跳过等待会允许提前尝试，仍遵守截止时间和失败重试间隔。关闭学号提示只影响普通提交。隐藏默认工作区的选择对本机所有档案生效。
- 首次运行通常需在受控窗口完成统一认证；出现账号密码、验证码、短信时程序响铃并等待；Session 失效自动返回入口并尝试恢复；人工登录完成后自动继续任务。
- 请保持受控浏览器窗口存在；程序坚持单浏览器、单 Session，避免并发操作互相覆盖。

## 诊断与页面适配

- 顶部显示引擎、登录、当前档案、预约状态。引擎运行和登录正常显示绿色，停止、未知或等待显示黄色。「展开日志/诊断」可看浏览器/登录/选课页面/课程返回分类（网络、人工认证、访问未授权、页面适配、课程数据、学校返回、本机程序）。
- 「复制诊断信息」只含脱敏结构摘要，不含 Cookie/token/密码/学号；请勿提交原始凭据。
- 旧档案如果使用其他入口，打开后将切换至本科生入口并开启演练，已安排的预约转为待本人确认。请核对档案、批次和教学班后再启用真实提交。[研究生入口归档](docs/graduate-portal.md)按文件和原行号保留旧实现。
- 学校返回「当前未在选课开放时间」时，工作台记录为开放时间限制。该回复只能确认请求收到了业务响应，选课成功仍需核验选课结果。

## 本地路由与 API 概览

- 保留原有 7 个本地路由与 SSE：`GET /api/state`、`GET /api/events`、`POST /api/courses`、`DELETE /api/courses/:id`、`PATCH /api/settings`、`POST /api/start`、`POST /api/stop`。
- `POST /api/login` 打开受控浏览器，等待本人登录。此时 `runtime.loginOnly` 为 `true`，`runtime.running` 为 `false`，`runtime.runningModes` 为空。已设置的预约仍会按时启动绑定的任务。
- 分模式运行用 `POST /api/start` 和 `POST /api/stop`，在 JSON 请求体传 `{"mode":"snip"}`（蹲课）或 `{"mode":"grab"}`（抢课），也支持查询参数 `?mode=`。省略模式会同时启停两种模式。`/api/start-mode`、`/api/stop-mode` 要求指定模式。
- HTTP 和 SSE 通过 `runtime.snipRunning` 和 `runtime.grabRunning` 返回运行状态。任务、预设、预约和 `runtime.runningModes` 统一使用 `snip` 和 `grab`。旧请求和旧数据中的 `watch` 按 `snip` 读取，`rush` 和 `garb` 按 `grab` 读取。每种模式优先读取新任务文件，缺失时读取对应的旧文件。保存时只写新文件，旧文件留存。任务文件损坏时会提示文件路径并停止加载，修复原文件后再打开。
- 停止某一模式后，已发出的请求可能仍在学校处理。结果未确认的任务会保留为待核验，重启后先查选课结果。
- 档案：`GET/POST /api/profiles`、`POST /api/profiles/import/preview|import`、`POST /api/profiles/:profileId/activate`（`default` 回旧默认工作区）、`GET /api/profiles/:profileId/export`（完整备份）、`PATCH /api/profiles/:profileId/account-id`（`{ previousAccountId, accountId }`）、`PATCH /api/profiles/:profileId/info`（`{ previousDisplayName, previousSchool, previousAccountId, displayName, school, accountId }` 三旧值并发保护原子更新）、`POST /api/profiles/:profileId/course-list/preview|apply`。
- 目录包括 `GET /api/catalogs`、`GET /api/catalogs/:catalogId`、`GET /api/catalogs/:catalogId/export`、`DELETE /api/catalogs/:catalogId`、`POST /api/catalogs/batch-delete`（传当前档案 `profileId`、确认过的 `catalogIds` 和 `confirm: true`）、`POST /api/catalogs/import/preview|import`、`POST /api/catalogs/read`（登录后传入当前档案 `profileId` 和所选批次 `batchCode`，课程或教学班批次不符时拒绝保存）、`POST /api/catalogs/context`。
- 预设：`GET /api/presets`、`POST /api/presets`、`PUT /api/presets/:id`、`DELETE /api/presets/:id`、`POST /api/presets/import/preview|import`、`GET /api/presets/:id/export`。
- 任务：`POST /api/courses/replacement`（设置或解除整组替换）、`POST /api/courses/batch-add`、`POST /api/courses/batch-delete`、`POST /api/courses/batch-status`（pause/resume）、`POST /api/courses/batch`、`PATCH /api/courses/:id {paused}` 或 `{mode:'snip'|'grab', startAt?}`（`PATCH /api/courses/:id/mode` 同义）、`POST /api/courses/:id/verify`、`POST /api/courses/:id/clear-pending`。切换到 `grab` 需要具体教学班号和有效的 `startAt`。工作台按顺序取未来的任务时间、批次开始时间，两者均不可用时提议 5 分钟后开抢。弹窗显示北京时间，确认后生效。检查、提交或核验期间暂缓切换。切换保留原班号、批次、校区、课型、演练及暂停和待核验状态。
- 历史：`GET /api/completed?q=&mode=&status=&from=&to=&limit=&offset=`、`DELETE /api/completed`。
- `POST /api/academic-login`、`POST /api/grade-history` 均传当前档案 `profileId`，分别打开教务首页和读取全部学期成绩。历次成绩只在内存中使用。
- `GET /api/academic-progress?profileId=…` 只读当前档案的本地学业进度。缺少有效存档时返回 `{ progress: null }`。
- `POST /api/academic-progress` 传当前档案 `profileId` 和 `preferSaved: true`，优先返回存档及原保存时间。缺少有效存档时查询学校明细并保存。成功响应的 `source` 为 `local` 或 `school`。主动刷新时只传 `profileId` 和 `includeDetails: true`。仅传 `profileId` 时查询学校概要。写盘失败时返回本次数据和 `saveError`，原存档仍可读取。
- 学分设置随 `PATCH /api/settings` 一起提交 `profileId`、`creditTerm`、`termCredits`、`termCreditLimit`。清空时学期传空字符串，两个学分值传 `null`。
- 批量添加任务时，`POST /api/courses/batch-add` 接收与预设相同的 `fallbackForOrder`，引用本次请求内的首选。调整已有抢课分组用 `PATCH /api/courses/:id` 单独提交 `{profileId, fallbackIds}`，路径指定首选任务，数组按优先级列出备选任务 ID。空数组解除分组。组内有未决提交时先核验。
- 预约使用 `GET/POST /api/appointment`、`POST /api/appointment/reconfirm`、`POST /api/appointment/cancel` 或 `DELETE /api/appointment`。创建时用 `mode` 限定抢课 `grab` 或蹲课 `snip`。混合预设可省略模式。过期重确认沿用原任务范围和模式。
- 所有接口只监听 `127.0.0.1`；`/api/state` 与 SSE `state` 事件包含 `activeProfileId`、`profile`（脱敏）、`profiles`、`catalogs`、`presets`、`appointment`、`pendingVerifications`、`selectedCourses`、`knownSelectedRows` 等；响应的 `logs` 保留最近日志。

## 开发验证

```bat
npm run check
npm test
```

- `check` 对 Electron 主进程、server、store、profile、course-agent、各库模块与 public 脚本做语法检查；`npm test` 全部使用虚构数据/模拟响应/无头浏览器离线验证，不访问真实教务账号、不做实站提交。
- 单独运行 `npm run check:school` 进行实站只读检查。先启动新版网页后台，在空闲工作台选择档案并登录本科选课页。命令访问学校入口，通过本机工作台（默认端口 3210，可用 `PORT` 指定）查询批次、读取页面顶部学分。输出状态、耗时、批次数和字段是否齐全，失败时退出码为 1。目录需在工作台手动「读取并保存」。若本机学分接口报 404，请重启新版网页后台后重试。
- 真实选退课受学校开放时间、规则、网络与页面升级影响。受理、落库和重试需在开放期另行核验。

## 运行与打包注意

- `npm start` 打开 Electron 桌面窗口（需先 `npm install` 安装 electron）；`npm run start:web` 仅开发调试本地页面；`npm run build:win` 生成 `dist\JNU-course-grab-Setup-<版本>-x64.exe` 与 `dist\JNU-course-grab-Portable-<版本>-x64.exe`。
- 发布流程：构建产物放 GitHub Releases（本仓库 `Hirmannye/JNU-course-grab`），**不提交进 Git**；发布附件包含 Setup、Portable 与 `SHA256SUMS.txt`。
- VPN 导致统一认证超时：关闭 VPN 或为 `*.jnu.edu.cn` 设 DIRECT。

## License

[MIT](LICENSE)
