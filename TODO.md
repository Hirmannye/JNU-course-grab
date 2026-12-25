# 选课流程核对与修复

按步骤验证。离线模拟、历史目录回放与实站选课分别记录。本文件只记录验证状态与请求形状，不包含真实账号、凭据或运行数据。

## 逐项状态

### 01 档案与 114 清单，确认身份、待修清单和切档隔离
- 离线模拟：[x] 完成。档案新建/导入预览确认/导出/切换与按 profileId 隔离；114 `course-list`/`credit-plan` 校验、预览差异与确认；切换档案保留待核验记录；全部为虚构数据测试。
- 历史目录回放：[ ] 未进行（没有使用真实历史目录样本；旧字段兼容用合成快照覆盖）。
- 实站选课：[ ] 待真实验证（本人真实档案与 114 清单导入；不属于自动提交）。

### 02 登录与批次，检查学期、校区、批次和开放时间
- 离线模拟：[x] 完成。批次/当前批次/学期提示读取；`beginTime/endTime/serverTime` 接受带时区 ISO 或北京时间字符串并处理缺失/非法；校区与 `isMajor` 读取；302/非 JSON/登录失效识别；不返回学生身份或 token。
- 历史目录回放：[x] 合成旧快照缺省字段兼容已覆盖；[ ] 真实历史目录回放未进行。
- 实站选课：[ ] 待验证。真实统一身份认证/CAS 会话、实际学期/校区/批次开放时间与账号档案一致。

### 03 常用课型与目录，标明分页是否完整，保留低频功能恢复说明
- 离线模拟：[x] 完成。实时课型仅展示 `TJKC/XGXK/FANKC/QXKC`，隐藏辅修与手填跨校区入口；旧 `FXKC` 等课型/旧校区仍兼容读取；目录 50/页、最多 20 页并发读取、`totalCount` 校验、缺页/重复/截断标记不完整原因；快照导入/导出/删除与不完整提示；低频入口可从旧快照/旧预设/API 恢复使用，不纳入常用下拉。
- 历史目录回放：[ ] 未进行（合成旧快照兼容测试已覆盖缺省字段）。
- 实站选课：[ ] 待验证。真实目录分页字段、真实低频课型入口、学校接口更新后的读取；不完整目录需补齐后再作为自动提交依据。

### 04 选班与预检，验证教学班、实验班、已选课程、冲突、同课互斥
- 离线模拟：[x] 完成。目录候选规范化保留课程号/班号/实验班/校区/`isMajor`/时间字段；实验班缺班号跳过并提示；已选课程复选框禁用且加入目标篮时二次拦截；同课互斥、已选课程（按班号/课程号/时间）、冲突/不可选、时间不可解析均预检并提示；候选/目标篮/预设应用均使用统一预检。
- 历史目录回放：[ ] 未进行（旧 `tcList`/缺字段合成测试通过）。
- 实站选课：[ ] 待验证。真实已选结果行、实验班 `testTeachingClassID` 返回形状、冲突/余量字段及类型不匹配轮换的实际语义。

### 05 预设与任务，核对校区、课型、顺序、时间往返
- 离线模拟：[x] 完成。`campus`/`isMajor`（均字符串）与 `beginTime/endTime/serverTime` 从批次/目录到选班、预设顶层与 targets、任务全链路往返；缺失/非法为空字符串或安全省略；预设 `startAt` 留空时按持久化 target/预设 `beginTime` 计算开抢时间（不依赖重启后内存目录）；ISO 带时区与北京时间均可；保留预检标记并测试导出/导入/保存。
- 历史目录回放：[x] 缺省字段旧预设兼容合成测试；[ ] 真实历史预设回放未进行。
- 实站选课：[ ] 待验证。真实批次 `beginTime/endTime` 时区口径、校区代码与 `isMajor` 是否被教务接受、任务落盘后实际调度。

### 06 提前登录、预约启动与重启恢复，避免过期补跑
- 离线模拟：[x] 已覆盖分段定时、时钟回拨、改约后旧回调迟到、取消和重启恢复。运行中迟到超过 30 秒或重启时已到点，均需本人确认。重确认只启动原任务子集一次，到点启动仍需本人登录。
- 历史目录回放：不适用。
- 实站选课：[ ] 待验证。提前登录/Session 长时间保持、电脑休眠/合盖与系统时钟偏差下的实际触发；本次仅在离线验证，不承诺替代学校登录流程。

### 07 演练与正式提交前检查，验证浏览器执行环境和请求字段
- 离线模拟：[x] 完成。`enroll-api` 页面内函数在真实本机 Edge 的 `page.evaluate` 中运行于本地虚构 HTTP 服务：请求字段/表单编码/头/超时/302 manual redirect/非 JSON 分类；默认 `dryRun` 0 提交；演练模式与 `autoConfirm=false` 不提交；请求字段来源见下文。
- 历史目录回放：不适用。
- 实站选课：[ ] 待验证。真实登录态下请求头、Cookie/Session、WAF/网关行为与学校实际字段要求；本次未向真实学校发送提交。

### 08 提交状态与结果，区分结果失败、查询异常、未命中和延迟
- 离线模拟：[x] 提交 `code=1` 仅视为受理，随后轮询 `studentstatus.do`（`1` 完成、`-1` 失败）与 `courseResult.do` 精确匹配批次、教学班号、实验班号。已受理未确认时只读复查。
- 离线模拟：[x] 无明确响应时默认宽限 8 秒，约每秒只读核验一次。查询使用 `redirect:manual`，失败、缺页、重复或行无法识别时未命中转待核验。仅最后一次完整查询未命中才允许间隔至少 2 秒重试。已覆盖延迟落库、切档、停止、目录 `endTime` 和配置截止时间。
- 历史目录/回放：不适用。
- 实站选课：[ ] 待验证。真实 `courseResult.do` 的分页参数/默认页宽/总数口径、结果延迟落库、302/HTML 高峰响应、`studentstatus.do` 各类失败语义。

### 09 多任务调度、人工状态、截止与重试次数
- 离线模拟：[x] 等待提交间隔期间截止、暂停、删除或停止后重新启动，旧操作均零提交。Edge 模拟实验班号 `001` 与 `1001` 同时出现和重复班号，只有唯一精确匹配才勾选。
- 离线模拟：[x] 完成。order 调度（先判断到达执行时间再按 order）、到达/截止、固定上限 `maxAttempts` 与有界退避、`deadline` 批次截止、`manual`/暂停/恢复、`pending-verification` 到期只读复核、`verifyTaskNow` 与清除标记、单学号任务串行/停止/删除竞态保护。
- 历史目录回放：不适用。
- 实站选课：[ ] 待验证。真实并发队列、限流/封禁阈值、学校侧批次截止与延迟、多目标同时放出的实际调度效果。

### 10 番禺历史目录、真实浏览器模拟拒绝和完整回归
- 离线模拟：[x] 完成。整库 `npm run check`/`npm test`/`git diff --check`；真实本机 Edge + 本地虚构 HTTP 服务模拟 302 登录重定向、拒绝响应、非 JSON、慢响应；合成数据覆盖分页结果、缺页、跨页精确匹配、重新提交保护。
- 历史目录回放：[ ] 未进行。未提供/未使用真实番禺历史目录快照（避免个人数据）；需在不含身份信息的前提下另行回放。
- 实站选课：[ ] 待验证。真实浏览器登录态下学校对未开放/已满/类型不匹配/会话失效的拒绝，以及真实选课结果落库与重试；本机全流程仅为虚构离线验证。

## 最终 request 形状与字段来源

以下仅记录协议形状；尖括号为运行时来源说明，不包含真实值。凭据、Cookie、真实学号与运行数据不进入仓库、TODO 或文档。

- **提交（真实提交，仅 `dryRun=false` 且 `autoConfirm=true` 才调用）**：
  - `POST {location.origin}{pathPrefix}/elective/volunteer.do`，`pathPrefix` 本科生为 `/xsxkapp/sys/xsxkapp`、研究生为 `/yjsxkapp/sys/xsxkapp`。
  - 同源 `fetch`：`credentials: include`（浏览器 Cookie）、`redirect: manual`、`cache: no-store`；请求头带页面会话 `token`、`language`、`X-Requested-With: XMLHttpRequest`、`Content-Type: application/x-www-form-urlencoded; charset=UTF-8`。`token` 只从页面 `sessionStorage.token` 取，不写入任务。
  - 表单：`addParam=JSON.stringify({ data })` 经 URL 编码。`data` 字段：
    - `operationType`: 固定 `"1"`。
    - `studentCode`: 当前登录页面 `sessionStorage.studentInfo.code`（不取任务字段；提交前由引擎校验与当前档案 `accountId` 一致）。
    - `electiveBatchCode`: 任务 `batchCode`（来自目录快照批次/选班/预设或显式任务；为空时任务校验/执行保护，不猜批次）。
    - `teachingClassId`: 任务 `teachingClassId`（字符串，保留前导零）。
    - `isMajor`: 任务 `isMajor`（字符串）；空时页面提交回退 `"1"`；目录/批次来源为课型派生（`FXKC`→`"0"`，其余常用课型→`"1"`）并随预设/任务往返。
    - `campus` 优先使用任务校区，缺失时依次读取页面 `sessionStorage.currentCampus.code` 和 `studentInfo.campus`。全部缺失时返回 `CAMPUS_MISSING`，转人工核对，零提交。
    - `teachingClassType`: 任务 `submitType || queryType || teachingClassType`（`FLQXKC` 归一为 `QXKC`；目录类型不匹配时按已记录轮换课型提交）。
    - `testTeachingClassID`: 仅当任务有明确 `testTeachingClassId` 时附带（字段名大写 `ID`）；实验班缺具体班号时不提交。
    - `needBook`: 仅当任务 `needBook` 为字符串 `"0"` 或 `"1"` 时附带；默认不采集、不发送。
  - `code=1` 表示受理。HTTP 401、JSON 登录跳转或明确登录失效转登录处理。HTTP 302、opaqueredirect、非 JSON、超时及断线先只读核验。HTTP 429 按限流退避处理。
- **状态查询（只读）** 使用 `POST {origin}{pathPrefix}/elective/studentstatus.do`，表单 `studentCode=<页面会话 studentInfo.code>`。`code=-1` 表示失败，`code=1` 后仍需精确结果。结果延迟或受理后账号变化时保留待核验，恢复原账号后只读复查。
- **结果核验（只读）**：`GET {origin}{pathPrefix}/elective/courseResult.do?studentCode=<页面会话>&electiveBatchCode=<任务 batchCode>&pageSize=50&pageNumber=<0..>&timestamp=<当前毫秒>`；`redirect: manual`；逐页读取 `dataList`，依据 `totalCount/pageSize` 或整页长度判断是否继续；以 `batchCode + teachingClassId + testTeachingClassId` 精确匹配；单页非 JSON/HTTP 错误/无新增页会标记不完整并停止该轮，不把未命中误判为成功。
- **字段来源与留空策略**：批次/上下文提供 `campus`、`beginTime/endTime/serverTime`；目录快照顶层与行提供 `campus`、`isMajor` 与时间；选班目标篮继承；预设顶层与 targets 保存；任务落盘字段由 `server.js` 的字符串白名单接收；缺失值一律按空字符串或安全回退处理，不编造真实值。
