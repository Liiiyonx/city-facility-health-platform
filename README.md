# 城建设施轻量化体检与健康评估平台

面向街道、社区、巡检作业、专家复核和物业/施工单位的私有 Web 工作台。系统把设施台账、巡检任务、疑似缺陷、健康评估、专家复核、部门响应、公众线索、整改工单、复检销号和报告串成可追溯闭环，支持单机 SQLite 部署。

> **产品定位**：当前交付是可运行的业务流程平台与规则辅助评估原型，不是经过计量认证的安全鉴定系统。检测结果、置信度和健康等级主要由演示规则生成；无人机页面是交互式几何/流程预演，不连接真实飞行器。所有结论须由有资质的专业人员复核，不得直接作为撤离、加固、拆除或法定安全鉴定依据。

## 功能范围

- **健康总览**：设施与风险分布、近 7 日巡检、待办和超时概况；街道/社区按辖区收敛。
- **设施台账**：设施—楼栋—构件层级、主数据、CSV 模板/导入/导出、档案变更记录、数字模型与时间线。
- **巡检与初判**：创建任务、状态机推进、采集文件登记、本地规则初判、模型/规则版本与免责声明；授权重跑保留历史。
- **评估与复核**：可解释规则评分、I—IV 级、缺陷确认/修正/否决、几何标定、专家接单/完成/退回、72 小时部门响应跟踪。
- **治理闭环**：评估或公众线索转工单、派单/转派、接单整改、申请复检、复检通过/不通过、销号；未通过复检不能销号。
- **公众服务**：无需内部账号提交线索、现场照片、查询编号与反馈；公众端不暴露内部缺陷、专家意见和其他上报人信息。
- **消息与审计**：派单、转派、复核、SLA 提醒与超时消息；业务审计、安全事件、关键操作留痕。
- **证据与报告**：附件哈希校验与封存、设施报告、周期报告、不可变报告快照；通过浏览器打印保存 PDF。
- **安全模式**：账号密码登录、scrypt 密码哈希、HttpOnly/SameSite Cookie、CSRF 与 Origin 校验、登录失败限流、角色/辖区/单位权限、安全响应头。

完整操作见 [用户手册](docs/USER_GUIDE.md)，验收见 [验收清单](docs/ACCEPTANCE.md)，能力与限制见 [交付说明](docs/DELIVERY.md)。

## 技术架构

```text
浏览器 /admin/、/citizen/
          │ 同源 HTTP JSON / CSV / 静态资源
          ▼
Node.js HTTP 服务（src/server.js）
  ├─ 安全头、请求体限制、进程内限流、静态资源
  └─ 路由与业务规则（src/routes.js）
       ├─ auth.js：密码、会话、CSRF、安全事件
       ├─ domain.js：评分、等级、状态机
       ├─ db.js：SQLite schema、版本迁移、初始管理员
       ├─ seed.js：首次空库演示数据
       ├─ digital-model.js：设施数字模型
       ├─ attachments.js：证据文件、SHA256、封存
       ├─ reports.js：设施/周期报告与不可变快照
       └─ ops.js：健康详情、进程内指标、日志脱敏、恢复预检
          │
          ▼
SQLite 单文件（默认 data/platform.sqlite，WAL）
+ data/uploads/ 下的公众照片与附件
```

- 前端为原生 HTML/CSS/ES modules，无构建步骤、无 CDN、无第三方运行时 npm 依赖。
- 后端使用 Node 内置 `node:http`、`node:sqlite` 和 Web Crypto/密码学能力。
- 数据库迁移版本记录在 `schema_migrations`，启动时执行幂等迁移；旧库先备份再升级。
- 适合单机、单进程、单实例。多副本共享同一 SQLite 文件、跨节点会话或高可用不在当前范围。

## 环境要求

| 项目 | 要求 |
| --- | --- |
| Node.js | **22.16.0 及以上 22.x，或 24.x**（`node:sqlite` 的在线备份 API 需要此级别） |
| npm | Node 官方发行版随附版本即可 |
| 操作系统 | Windows 10/11、Windows Server 或主流 Linux |
| 数据库 | SQLite，由 Node 内置驱动管理，无需另装数据库服务 |
| 浏览器 | 当前受支持的 Chrome/Edge/Firefox/Safari；无人机预演建议开启硬件加速 |
| 端口 | 默认 `127.0.0.1:3000`，可被本机 HTTPS 反向代理转发 |

检查版本：

```bash
node --version
npm --version
```

## 快速开始

### Windows PowerShell（本机演示）

```powershell
Set-Location "D:\DesktopProjects\AI驱动的城建设施轻量化体检与健康评估平台"
Copy-Item .env.example .env
# .env 中保持 DEMO_MODE=true、COOKIE_SECURE=false、HOST=127.0.0.1
.\deploy\windows-start.ps1
```

也可以不使用启动器，直接在当前 PowerShell 中设置变量后启动（应用不会自动读取 `.env`）：

```powershell
$env:DEMO_MODE = "true"
$env:HOST = "127.0.0.1"
$env:PORT = "3000"
$env:COOKIE_SECURE = "false"
npm start
```

### Linux / macOS Bash（本机演示）

```bash
cp .env.example .env
# 手动导出需要的变量；应用本身不读取 dotenv
export DEMO_MODE=true HOST=127.0.0.1 PORT=3000 COOKIE_SECURE=false
npm start
```

无需安装依赖即可启动；如需验证 npm 环境，可执行 `npm install --ignore-scripts --no-package-lock`。打开：

- 管理端：<http://127.0.0.1:3000/admin/>
- 公众端：<http://127.0.0.1:3000/citizen/>
- 公开健康检查：<http://127.0.0.1:3000/api/health>

首次启动会在 `data/` 创建数据库、上传目录和演示数据。**这些目录已被 `.gitignore` 排除，不能提交。**

### 初始密码与首次登录

- 初始管理员用户名为 `admin`。只有创建管理员时才会生成初始密码，不会在日志或 README 中写死密码。
- 启动服务后读取本机文件 `data/initial-admin-password.txt`，在管理端输入账号和该文件中的密码。
- 如果设置了 `INITIAL_ADMIN_PASSWORD` 环境变量，仅首次创建管理员时使用它；必须至少 10 个字符，且只能通过受控渠道一次性注入，不能写进 `.env.example` 或版本库。
- 首次登录按提示修改密码；改密后撤销该用户的其他会话。请删除 `data/initial-admin-password.txt`，限制 `data/` 的本机访问权限。
- 其他账号由管理员在“用户与权限”中创建，初始密码通过受控渠道单独交付，创建后同样要求改密。
- 忘记密码时按 [运维手册](docs/OPERATIONS.md) 的受控流程处理，不提供绕过认证的后门。

## 安全模式与演示模式

`.env.example` 默认是**本机演示配置**。应用不会自动加载 `.env`，必须通过启动器、shell 环境或 systemd 注入。

| 配置 | `DEMO_MODE=true` | `DEMO_MODE=false`（安全模式） |
| --- | --- | --- |
| 适用场景 | 本机培训、验收、演示 | 私有网络正式试运行 |
| 监听限制 | 禁止直接绑定非回环地址 | 默认仍只监听回环，建议经 HTTPS 反代 |
| 身份 | 登录页显示演示账号并可一键填入演示用户名/密码；也支持直接进入演示会话 | 必须账号密码登录，禁用一键切换和演示凭据接口 |
| `x-user-id` | 仅用于演示身份，并绕过 CSRF 校验 | 不接受，不可冒充身份 |
| CSRF | 正式会话仍校验；演示头通道除外 | 所有非 GET 会话请求校验 CSRF；存在 Origin 时校验同源 |
| Cookie | 本机 HTTP 用 `COOKIE_SECURE=false` | HTTPS 部署用 `COOKIE_SECURE=true` |
| 对外暴露 | **禁止**暴露到公网 | 仅可信私网/VPN，或经审批的受控入口 |

安全模式下可额外打开 `ROLE_DIRECTORY=true`，登录页会列出**角色账号清单**方便交付：

| 配置 | `ROLE_DIRECTORY=false`（默认） | `ROLE_DIRECTORY=true` |
| --- | --- | --- |
| `/api/auth/demo-users` | 404，登录页不出现该面板 | 返回用户名、角色、姓名 |
| 响应内容 | — | `demoPassword` 恒为 `null`、`passwordless` 恒为 `false` |
| 匿名访问写库 | 否 | 否（该端点在清单模式下是纯只读） |
| 免密登录 / 切身份 | 关闭 | 关闭，与默认一致 |
| 口令来源 | — | `npm run role-accounts` 生成随机强口令并写入项目外的口令卡 |

口令卡默认落在 `~/.qoder-cn/secrets/cityhealth-role-accounts.txt`（0600），脚本拒绝写进项目目录，也不把口令打印到终端。轮换与吊销：`npm run role-accounts -- --rotate`、`npm run role-accounts -- --revoke <账号id|all>`。详见 [部署手册](docs/DEPLOYMENT.md) 与 [运维手册](docs/OPERATIONS.md)。

生产安全模式的最小配置：

```dotenv
DEMO_MODE=false
HOST=127.0.0.1
PORT=3000
COOKIE_SECURE=true
SESSION_DAYS=7
```

`DEMO_MODE=false` 不等于已经完成安全加固或合规认证。还需 HTTPS、备份、最小权限账号、网络访问控制、监控补丁和审计制度，详见 [私有部署手册](docs/DEPLOYMENT.md)。

## 备份与恢复

```bash
# 创建带 UTC 时间的新备份，绝不覆盖已有备份
npm run backup

# 指定源库与输出
npm run backup -- --db data/platform.sqlite --out data/backups/before-upgrade.sqlite

# 恢复为一个新文件；不会覆盖现有数据库
npm run restore -- --db data/backups/before-upgrade.sqlite --out data/restored/platform-check.sqlite
```

两个 CLI 都使用 Node `node:sqlite` 的 `backup()`，执行 `PRAGMA integrity_check`；目标存在时拒绝执行。**数据库备份不包含 `data/uploads/` 照片与附件，也不包含外部证书/密钥**，必须同步备份并做恢复演练。切换数据库前先停服，不要直接拷贝仍在写入的 `-wal` 文件。

## 测试与验收

在仓库根目录运行。测试使用临时数据库/上传目录，不操作真实 `data/platform.sqlite`。

```bash
# 语法检查
node --check scripts/backup.mjs
node --check scripts/restore.mjs

# 单元、状态机、API、安全、报告等测试
npm test

# 前后端接口契约与资源外链检查
npm run check

# HTTP 服务、页面与静态资源冒烟（脚本使用演示身份头）
DEMO_MODE=true COOKIE_SECURE=false npm run smoke

# 可选：真实 Chromium 浏览器验收（需 playwright-core 与 Chrome/Chromium）
npm run browser:check
```

PowerShell 下 `npm run smoke` 前先执行 `$env:DEMO_MODE = "true"`；Bash 下执行 `export DEMO_MODE=true`。冒烟脚本使用演示身份头，安全模式下不能按该方式调用。

浏览器验收可用 `PLAYWRIGHT_CORE_PATH` 指定 Playwright 安装位置，用 `CHROME_PATH` 指定浏览器。验收产物在 `artifacts/`，同样不提交。`.github/workflows/ci.yml` 在 Ubuntu/Windows × Node 22/24 上运行 `npm test`、`npm run check`、`npm run smoke`；浏览器任务仅在手动触发并勾选时运行。

可复现正反用例、权限矩阵和签字表见 [验收清单](docs/ACCEPTANCE.md)。

## 产品边界

- “AI 缺陷识别”是规则模拟结果，`trained=false`；没有训练数据集、真实模型推理、准确率/召回率或第三方检测报告。
- 健康分为 `DEMO-RULE-0.1` 可解释规则输出，阈值待专家评审，不是结构安全鉴定。
- 无人机预演使用本地几何与模拟缺陷，不执行真实航线审批、避障、飞控、RTK 或空域合规。
- 缺陷详情中的真实研究照片仅作参考，不是本设施实拍或检测证据。
- PDF 由浏览器打印生成，不是服务端渲染的签章 PDF；报告快照用于内容追溯，不等同于电子签名/公证。
- 单实例 SQLite + 本地文件存储，无集群、HA、对象存储、SSO/MFA、短信/邮件、移动 App 或外部检测设备集成。
- 当前 `/api/health/detail` 匿名返回迁移版本、表数量和上传容量；仅供本机运维。交付的 Nginx 模板对公网返回 404，部署时必须保留该限制且不得公开 3000 端口。
- 应用内在线备份下载不是备份制度；恢复接口只做预检，不在线热替换。正式备份以本手册 CLI + 附件备份 + 演练结果为准。

## 交付文档索引

| 文档 | 内容 |
| --- | --- |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Windows/Linux 私有部署、systemd、HTTPS、迁移、备份恢复演练、监控与排障 |
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | 按角色说明登录、台账、巡检复核、公众转工单、派发复检、消息与 PDF |
| [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) | 可复现验收、正反用例、权限矩阵、数据边界 |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | 日志、备份恢复、升级回滚、安全事件响应 |
| [docs/DELIVERY.md](docs/DELIVERY.md) | 能力清单、验收证据与已知边界 |
| [deploy/](deploy/) | systemd、Nginx、Linux/Windows 环境模板 |
