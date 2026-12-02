# 私有部署手册

本文以 **Linux + systemd + Nginx HTTPS** 为推荐私有部署方式，同时给出 Windows 本机/Windows Server 流程。命令在仓库根目录执行；示例域名、路径和用户名必须按现场替换。不要把真实密码、证书私钥或业务数据库提交到版本库。

## 1. 部署前检查

| 检查项 | 要求 |
| --- | --- |
| Node.js | 22.16.0+（22.x）或 24.x；不要使用已停止维护的版本 |
| 权限 | 应用以非 root 专用账号运行，仅对 `data/` 有写权限 |
| 存储 | 本地 SSD；数据库、上传目录、备份目录有容量与权限监控 |
| 网络 | 默认只监听 `127.0.0.1:3000`，仅本机反代可访问 |
| TLS | 私有 CA 或组织批准的证书；浏览器信任私有 CA 后才能正常登录 |
| 备份 | 数据库 + `data/uploads/` + 环境密钥 + 版本信息，异地留存 |
| 验收 | 先在隔离环境完成 `docs/ACCEPTANCE.md`，再切换真实数据 |
| 边界 | 单实例 SQLite；不要多台服务器共享同一数据库文件 |

检查命令：

```bash
node --version
npm --version
df -h .
free -h
```

当前项目无第三方 npm 运行时依赖，可以不解压 `node_modules` 直接启动；部署前仍应执行一次干净安装验证：

```bash
npm install --ignore-scripts --no-audit --no-fund --no-package-lock
npm test
npm run check
DEMO_MODE=true npm run smoke
```

## 2. 创建部署包

建议只复制源码、静态资源、文档和部署模板，排除运行数据与工作树元数据：

```bash
# 在开发机仓库根目录执行；按现场版本号修改目标名
tar --exclude='./.git' --exclude='./.qoder' --exclude='./.workbuddy' \
  --exclude='./data' --exclude='./artifacts' --exclude='./node_modules' \
  --exclude='./.env' -czf cityhealth-release.tgz .
sha256sum cityhealth-release.tgz
```

在服务器上重新计算哈希并与开发机输出逐字符核对，确认一致后解压：

```bash
sha256sum cityhealth-release.tgz
sudo mkdir -p /opt/cityhealth
sudo tar -xzf cityhealth-release.tgz -C /opt/cityhealth --strip-components=1
```

记录发布版本（Git commit、部署包 SHA256、Node 版本、迁移版本、时间和操作人）。本项目不包含自动升级命令，回滚依赖上一版本发布包和升级前备份。

## 3. Linux 私有部署

以下命令以 Ubuntu/Debian、systemd 为例，应用目录 `/opt/cityhealth`。先在服务器完成第 2 节解压，再进入 `/opt/cityhealth` 执行；`deploy/` 模板来自发布包，不是开发机路径。

### 3.1 专用账号与目录

```bash
sudo useradd --system --home-dir /opt/cityhealth --shell /usr/sbin/nologin cityhealth
sudo mkdir -p /opt/cityhealth/data/uploads /opt/cityhealth/data/backups /etc/cityhealth
sudo cp deploy/cityhealth.env.example /etc/cityhealth/cityhealth.env
sudo chown -R root:root /opt/cityhealth
sudo chown -R cityhealth:cityhealth /opt/cityhealth/data
sudo chmod 0750 /opt/cityhealth/data
sudo chmod 0640 /etc/cityhealth/cityhealth.env
sudo chown root:cityhealth /etc/cityhealth/cityhealth.env
```

编辑 `/etc/cityhealth/cityhealth.env`，至少确认：

```dotenv
DEMO_MODE=false
ROLE_DIRECTORY=false
HOST=127.0.0.1
PORT=3000
COOKIE_SECURE=true
SESSION_DAYS=7
```

- **`DEMO_MODE=false`**：关闭一键角色切换与 `x-user-id` 身份通道。
- **`ROLE_DIRECTORY=false`**：登录页不出现账号清单。需要给交付对象展示可登录角色时改为 `true`，见 3.3。
- **`COOKIE_SECURE=true`**：仅用于 HTTPS；若先用 HTTP 做连通性检查，可临时设 `false`，正式验收前必须改回并重启。HTTPS 下误设 `false` 会丢失 Secure 保护。
- `INITIAL_ADMIN_PASSWORD` 不要写入配置文件。留空时服务生成随机密码并写入 `data/initial-admin-password.txt`。
- systemd 的 `EnvironmentFile` 不是 shell，值不要加引号或变量插值。

### 3.2 安装 systemd 服务

```bash
# 如 Node 不在 /usr/bin/node，先修正模板 ExecStart 为实际绝对路径
command -v node
sudo cp deploy/cityhealth.service /etc/systemd/system/cityhealth.service
sudo systemctl daemon-reload
sudo systemctl enable --now cityhealth
sudo systemctl status cityhealth --no-pager
sudo journalctl -u cityhealth -n 100 --no-pager
```

模板包含非 root、`NoNewPrivileges`、只读系统目录、仅 `data/` 可写和 30 秒优雅停止。若现场 SELinux/AppArmor 或 Node 路径不同，应先按实际策略调整，不要直接关闭所有安全限制。

应用首次启动会创建/迁移 SQLite、生成上传目录与首次管理员凭据。读取本机凭据文件：

```bash
sudo cat /opt/cityhealth/data/initial-admin-password.txt
```

该命令只允许受控运维人员执行。登录后立即改密并删除文件；不要通过聊天工具转发密码。

### 3.3 开通多角色真实账号

安全模式下没有免密身份：专家、政府、街道、社区、巡检、物业、施工、验收等角色必须由运维**显式建号**后才能登录。`npm run role-accounts` 为每个在职角色生成 `demo-<账号id>` 用户名和随机强口令，并把口令写入**项目目录之外**的口令卡（脚本拒绝写进仓库，也不打印到终端）。

```bash
# 口令卡目录：属主必须与服务 User 一致，否则脚本无法写入
# $NODE 取 3.2 中确认的实际 Node 绝对路径（模板里的 /usr/bin/node 未必存在）
sudo install -d -m 0700 -o cityhealth -g cityhealth /var/lib/cityhealth-secrets
cd /opt/cityhealth
sudo -u cityhealth "$NODE" scripts/role-accounts.mjs \
  --out /var/lib/cityhealth-secrets/role-accounts.txt
```

重复执行会跳过已有登录的账号（口令不变）；`--rotate` 重新发口令并覆盖口令卡；`--revoke <账号id|all>` 清空该角色的用户名与口令哈希，使其立即无法登录。

通过受控渠道把口令卡取回到运维人员本机保存，然后删除服务器上的副本：

```bash
sudo cat /var/lib/cityhealth-secrets/role-accounts.txt   # 复制或 scp 走，不落聊天记录
sudo rm -f /var/lib/cityhealth-secrets/role-accounts.txt
sudo rmdir /var/lib/cityhealth-secrets
```

服务器上只保留 scrypt 口令哈希，不保留明文口令。想让登录页显示这份角色清单（**只给用户名，不给口令**），在 `/etc/cityhealth/cityhealth.env` 追加并重启：

```dotenv
ROLE_DIRECTORY=true
```

`ROLE_DIRECTORY` 只在 `DEMO_MODE=false` 时有意义，默认 `false` 时 `/api/auth/demo-users` 返回 404。开启后该端点变为纯只读：响应中 `demoPassword` 恒为 `null`、`passwordless` 恒为 `false`，匿名访问不会写 `users` 表，`POST /api/auth/demo` 与 `PUT /api/session` 仍返回 403。前端据此把面板标题显示为「角色账号」，点击只填入用户名并聚焦口令框，由使用者从口令卡输入。

### 3.4 启动、停止与日志

```bash
sudo systemctl restart cityhealth
sudo systemctl stop cityhealth
sudo systemctl start cityhealth
sudo journalctl -u cityhealth -f
sudo journalctl -u cityhealth --since "1 hour ago" --no-pager
```

`SIGTERM` 会关闭 HTTP 服务并关闭 SQLite 连接。不要在未停服时直接替换 `platform.sqlite`。

## 4. HTTPS 反向代理

使用 `deploy/nginx.conf.example`，替换 `cityhealth.example` 与证书路径：

```bash
sudo cp deploy/nginx.conf.example /etc/nginx/sites-available/cityhealth
sudo ln -s /etc/nginx/sites-available/cityhealth /etc/nginx/sites-enabled/cityhealth
sudo nginx -t
sudo systemctl reload nginx
```

配置要点：

- HTTP 只跳转 HTTPS；证书挑战目录按现场证书工具调整。
- `client_max_body_size 26m` 为应用 24MB 请求体上限留余量；不要无限放大。
- `proxy_set_header Host $host` 必须保留，CSRF 的 Origin 校验依赖正确 Host。**监听非 443 端口时改用 `$http_host`**：`$host` 会丢掉端口号，浏览器发送的 `Origin: https://IP:8443` 与后端看到的 `Host: IP` 不相等，所有写操作都会返回 403 `ORIGIN_REJECTED`。
- 云服务器还需在安全组放行对外端口；只监听 `0.0.0.0` 不等于可访问。无域名/证书时可用自签证书 + 独立 HTTPS 端口，以保持 `COOKIE_SECURE=true`；临时改用 HTTP 必须同时把 `COOKIE_SECURE` 设为 `false`，且不得用于正式验收。
- 不向公网开放 3000 端口；本机反代访问 `http://127.0.0.1:3000`。
- 当前 `/api/health/detail` 是匿名接口并返回表数量、Node 版本、上传容量等内部统计。模板通过 Nginx 精确匹配返回 404，仅允许在本机直接访问；不要删除该限制或把 3000 端口暴露到网络。
- 若前面还有负载均衡/API 网关，继续正确传递 Host 与真实协议，并配置连接数、请求速率和上传限制。

验证：

```bash
curl -fsS https://cityhealth.example/api/health
# 详情接口不应对公网开放，预期 404
curl -sS -o /dev/null -w '%{http_code}\n' https://cityhealth.example/api/health/detail
# 在应用主机本机查看迁移版本、上传数量和表数量
curl -fsS http://127.0.0.1:3000/api/health/detail
```

用浏览器登录后检查 Cookie 中 `cityhealth_session` 具有 `Secure; HttpOnly; SameSite=Strict`。HTTPS 下登录失败/立即退出时优先检查 `COOKIE_SECURE` 和证书信任。

### 4.1 安全组未放行时的 SSH 隧道访问

云安全组只放行 22/80/443、而应用监听独立 HTTPS 端口（如 8443）时，运维可从本机用隧道访问，无需改动服务器边界：

```bash
ssh -N -L 8443:127.0.0.1:8443 <运维账号>@<服务器地址>
```

浏览器打开 `https://localhost:8443/admin/` 与 `/citizen/`；`/api/health/detail` 仍由反代返回 404，需在应用主机本机查看。

Windows 开发机可用 `start-cityhealth-tunnel.cmd`（等价于上面一条命令，额外做断线重连）。该启动器与配套脚本放在仓库外的用户目录，口令只从用户级 secrets 文件读取，不写进项目、命令行或日志。若本地 8443 已被占用，启动器自动改用 18444 并打印实际端口。

隧道只是运维访问通道，不是对外服务方式：给他人提供访问仍需放行端口、配置证书并复验写操作。

## 5. Windows 私有部署

### 5.1 本机演示/验收

```powershell
Set-Location "D:\DesktopProjects\AI驱动的城建设施轻量化体检与健康评估平台"
Copy-Item .env.example .env
.\deploy\windows-start.ps1
```

启动器从 `.env` 读取变量并注入当前进程，应用本身没有 dotenv 自动加载。保持 `DEMO_MODE=true`、`HOST=127.0.0.1`、`COOKIE_SECURE=false`。打开 `http://127.0.0.1:3000/admin/`，按 README 读取初始密码文件。

### 5.2 Windows Server 安全试运行

1. 安装 Node 22.16+ 或 24.x，创建低权限服务账号，例如 `NT SERVICE\CityHealth` 或专用域账号。
2. 将发布包解压到 `C:\Apps\CityHealth`，仅服务账号对 `data\` 有修改权限。
3. 从 `.env.example` 创建 `.env`，设置 `DEMO_MODE=false`、`ROLE_DIRECTORY=false`、`HOST=127.0.0.1`、`COOKIE_SECURE=true`。需要给交付对象展示角色清单时按 3.3 开启 `ROLE_DIRECTORY=true`，并在服务账号可写的目录外另建口令卡路径（例如 `C:\Apps\CityHealthSecrets\`，ACL 只给服务账号和管理员）。
4. 配置 IIS ARR 或 Nginx for Windows 作为本机 HTTPS 反代，绑定组织证书并限制外网来源；不要直接把 Node 的 3000 端口开放给网络。
5. 用任务计划程序创建“计算机启动时启动”任务：程序填写 `powershell.exe` 绝对路径，参数 `-NoProfile -ExecutionPolicy Bypass -File "C:\Apps\CityHealth\deploy\windows-start.ps1" -Secure`，起始位置 `C:\Apps\CityHealth`。启动器会把 `.env` 的键值注入 Node 子进程，`-Secure` 强制关闭演示身份并启用 Secure Cookie。任务使用低权限账号，不勾选“使用最高权限运行”，不授予管理员交互登录权限；服务账号只需读取应用/`.env`，仅对 `data\` 有写权限。
6. 通过受控渠道设置首次管理员密码；或者首次启动后读取 `data\initial-admin-password.txt`。初始密码不要保存在 `.env`、脚本或任务参数中。
7. 重启任务后通过 HTTPS 验收登录、CSRF、上传、备份恢复和权限边界。

安全试运行验证期间若使用纯 HTTP，仅限本机并设 `COOKIE_SECURE=false`；进入验收/试运行前必须改为 HTTPS + `COOKIE_SECURE=true`。Windows 文件权限不能依赖 POSIX `0600`，需用 ACL 限制 `data\`、`.env` 和备份目录。

## 6. 数据库迁移与升级

迁移由 `src/db.js` 在启动时执行，版本记录在 `schema_migrations`；当前迁移只增列、建索引、建触发器和初始化必要数据。**启动时自动迁移不等于无需备份**。

升级流程：

1. 公告停机窗口，停止服务（同时停止请求写入和进程内到期任务计时器）；导出当前待办与版本信息。
2. 执行数据库备份和附件备份，记录 SHA256。
3. 保存当前应用目录/发布包和 `/etc/cityhealth/cityhealth.env`（凭据单独受控保管）。
4. 在隔离目录用旧库副本试启动新版本，检查迁移是否成功；不要直接拿生产库试验。
5. 备份并替换应用文件，保留 `data/`；不要用新安装的空 `data/` 覆盖旧数据。
6. 启动新版本，检查 `/api/health`、本机 `/api/health/detail` 中 `migrationVersion`。
7. 执行关键业务回归：台账、巡检、评估复核、工单复检、公众查询、报告快照和附件下载。
8. 观察错误率、容量、备份任务；异常则按第 8 节回滚。

禁止用旧版本直接打开迁移版本更高的数据库。发现新版本迁移失败时保留现场日志和备份，不手工删除迁移记录来“跳过”错误。

## 7. 备份与恢复演练

### 7.1 备份内容与频率

| 内容 | 方法 | 建议 |
| --- | --- | --- |
| SQLite | `npm run backup`（`node:sqlite backup()` + `integrity_check`） | 每日至少 1 次；重要变更/升级前额外备份 |
| `data/uploads/` | 文件级备份或快照 | 与数据库尽量同一维护窗口，保留目录结构 |
| 配置/证书/密钥 | 受控配置备份 | 与代码分离，加密并限制访问 |
| 版本与校验值 | Git commit、部署包 SHA256、数据库/附件清单 | 每次发布和备份记录 |

数据库备份不包含附件。公众线索照片、附件证据、复检照片可能同时存在于 `data/uploads/` 或数据库字段中，必须两者都备份。不要只备份主 `.sqlite` 而忽略 WAL，也不要在写入过程中手工复制 `-wal/-shm`。

`scripts/backup.mjs` 和 `scripts/restore.mjs` 在写完后会对目标执行 `wal_checkpoint(TRUNCATE)` 并切到 `journal_mode=delete`，输出是**单个自包含文件**；若备份目录里出现 `-wal/-shm` 边车，说明该快照来自旧版本，重跑一次再纳入保留策略（旧版只读校验连接无法 checkpoint，边车会永久残留并被 `*.sqlite` 清理规则漏掉）。

示例（应用运行中也可用在线备份 API 获得一致性快照）：

```bash
cd /opt/cityhealth
npm run backup -- --out "data/backups/platform-$(date -u +%Y%m%dT%H%M%SZ).sqlite"
# 附件建议在低峰期结合文件系统快照或停服复制
tar -C data -czf "data/backups/uploads-$(date -u +%Y%m%dT%H%M%SZ).tgz" uploads
sha256sum data/backups/*.sqlite data/backups/*.tgz > data/backups/SHA256SUMS
```

Linux 定时任务示例（由 `cityhealth` 账号执行）。首次运行前由 root 创建并授权日志文件：

```bash
sudo touch /var/log/cityhealth-backup.log
sudo chown cityhealth:cityhealth /var/log/cityhealth-backup.log
sudo chmod 0640 /var/log/cityhealth-backup.log
```

```cron
# /etc/cron.d/cityhealth（属主 root、权限 0644；第 6 列为执行账号）
PATH=/usr/local/bin:/usr/sbin:/usr/bin:/bin
SHELL=/bin/bash
15 2 * * * cityhealth cd /opt/cityhealth && node scripts/backup.mjs >> /var/log/cityhealth-backup.log 2>&1
30 2 * * * cityhealth cd /opt/cityhealth && tar -C data -czf "data/backups/uploads-$(date -u +\%Y\%m\%dT\%H\%M\%SZ).tgz" uploads >> /var/log/cityhealth-backup.log 2>&1
45 2 * * * cityhealth cd /opt/cityhealth && sha256sum data/backups/*.sqlite data/backups/*.tgz > "data/backups/SHA256SUMS-$(date -u +\%Y\%m\%dT\%H\%M\%SZ).txt"
40 2 * * 0 cityhealth cd /opt/cityhealth/data/backups && find . \( -name 'platform-*.sqlite' -o -name 'uploads-*.tgz' \) -mtime +14 -delete
```

> `/etc/cron.d` 与 `crontab -e` 里 **`%` 是换行符**：未转义时命令在第一个 `%` 处被截断，余下部分转成 stdin，表现为 `unexpected EOF while looking for matching '"'`，且只在邮件里留下线索。日期格式串必须写成 `\%Y\%m\%d`。
> 定时任务用 `node scripts/backup.mjs` 而不是 `npm run backup`：服务账号的 `HOME` 指向安装目录，npm 在其中写缓存会失败。
> 上述三条已在部署环境实测：备份与归档命令均以 `cityhealth` 账号手工执行通过（产出单文件快照与 4 个成员的附件归档）；`%` 转义另用每分钟探针验证，cron 实际生成的文件名带完整 UTC 时间戳。首次自动执行为次日 02:15。

备份成功不等于恢复成功。应限制备份目录容量与保留周期，并将副本异机保存。

### 7.2 恢复为新文件（不覆盖生产）

```bash
cd /opt/cityhealth
npm run restore -- --db data/backups/platform-example.sqlite --out data/restored/platform-check.sqlite
```

CLI 会拒绝覆盖任何已有目标，检查源库与输出库的 `PRAGMA integrity_check`，失败时清理不完整输出。恢复后还需在隔离环境启动应用做迁移和业务核对。切换生产前：

1. 停止服务及所有数据库连接。
2. 将当前 `platform.sqlite`、`platform.sqlite-wal`、`platform.sqlite-shm` 整组改名保存为回滚副本，并另外保存 `data/uploads/`。
3. 确认生产路径没有遗留旧 `-wal/-shm`，将验证过的恢复文件作为新的 `data/platform.sqlite`，恢复同批次附件目录，保持所有者和权限；不得将旧边车文件与新主库混用。
4. 启动服务并做完整性、迁移版本、关键数据和附件哈希核对。
5. 记录恢复时间点、RPO/RTO 实测值和缺失项；不满足预期时继续排查或回滚。

**不要**在运行中的服务上覆盖数据库，不要把恢复输出命名成生产库并直接热替换。应用内 `POST /api/restore` 只做候选文件预检并返回 `maintenanceRequired=true`，不会在线应用恢复。

### 7.3 季度演练记录

- [ ] 从异地备份随机抽取一份数据库和对应附件。
- [ ] 在隔离环境用 CLI 恢复为新文件，记录校验输出。
- [ ] 启动应用，确认迁移版本和核心表数量。
- [ ] 抽查设施、评估、工单、复检、公众查询、报告快照、附件哈希。
- [ ] 记录 RPO（可接受数据丢失窗口）和 RTO（实际恢复耗时）。
- [ ] 删除演练临时数据，保存脱敏记录和整改负责人。

## 8. 升级回滚

满足以下条件才回滚：新版本不可用、数据异常或关键验收失败，且数据库迁移未造成旧版本无法读取的结构。

1. 停止服务，记录故障时间、日志和当前数据库副本。
2. 恢复上一版本应用目录/发布包，保持当前 `data/` 不动。
3. 若旧版本报迁移版本/结构不兼容，**不要强行启动**；使用升级前数据库 + 升级前附件整套备份恢复。
4. 启动旧版本，验证健康检查、登录和关键业务。
5. 将新版本故障数据另存分析，不直接混入旧库。
6. 记录回滚原因、数据损失窗口和后续修复版本。

涉及不可逆迁移时，应使用“恢复升级前备份”，而不是仅回滚代码。项目没有自动回滚命令。

## 9. 监控与告警

应用提供进程内可观测能力，但不是完整监控系统：

| 信号 | 来源 | 建议告警 |
| --- | --- | --- |
| 存活/依赖 | systemd、`GET /api/health` | 服务停止、健康检查连续失败、依赖 `degraded` |
| 迁移/容量 | 本机 `GET /api/health/detail`（公网反代返回 404） | 迁移版本异常、上传数量/容量突增 |
| 请求/延迟/错误 | 登录后 `GET /api/ops/metrics` | 5xx 比例、P95 延迟、请求量异常 |
| 业务时限 | `/api/sla/overview`、消息中心 | 工单/复核/响应超时积压 |
| 安全事件 | `/api/security/events`、`/api/ops/logs` | 连续登录失败、登录限流、异常时段批量操作 |
| 主机资源 | systemd/cgroup、Node 外部采集 | 内存、磁盘 inode/容量、CPU |
| 证书 | Nginx/证书工具 | 到期前 30/7/1 天 |
| 备份 | 定时任务退出码、备份文件与 SHA256 | 失败、文件未生成、容量不足、长期未演练 |

注意：`/api/ops/metrics` 的请求样本在进程内存中，重启清零，上限 2000；不能替代 Prometheus/集中日志。`/api/ops/logs` 是数据库安全事件视图，不是操作系统完整日志。进程内限流在多实例或反代后需要结合反代限制。

建议外部探测只访问公开 `/api/health`；需要登录的运维接口不要配置成免认证公开探针。告警接收人与升级路径应写入现场运维值班表。

## 10. 故障排查

| 现象 | 优先检查 | 处理 |
| --- | --- | --- |
| 启动即退出 | Node 版本、端口占用、`data/` 权限、环境变量 | `node --version`、`ss -ltnp`、`journalctl -u cityhealth`；按实际错误修复 |
| `node:sqlite`/`backup` 不存在 | Node 低于 22.16 | 升级 Node，重启并重跑验收 |
| 演示模式拒绝非本机监听 | `DEMO_MODE=true` + `HOST=0.0.0.0` | 改回回环 + HTTPS 反代；安全部署设 `DEMO_MODE=false` |
| 登录后立即退出/无法保持会话 | HTTP 下 `COOKIE_SECURE=true`、证书不受信、反代 Host 错误 | 本机 HTTP 临时 `false`；HTTPS 必须 `true`；保留正确 Host |
| 写请求 403 CSRF_FAILED | 缺 `X-CSRF-Token`、会话过期、跨站 Origin | 刷新登录；安全模式不要用 `x-user-id`；检查前端同源访问 |
| 登录页没有角色清单 | `ROLE_DIRECTORY` 未开，或 `DEMO_MODE=true` 时标题应为「演示账号」 | 安全部署按 3.3 设 `ROLE_DIRECTORY=true` 并重启 |
| 点角色按钮提示「该角色尚未开通登录」 | 该角色 `username`/`password_hash` 为空 | 按 3.3 执行 `role-accounts.mjs`；被 `--revoke` 过的账号需重新建号 |
| 角色账号登录报「用户名或密码错误」 | 口令卡是旧版本（已 `--rotate`），或账号被停用 | 用最新口令卡；确认 `users.active=1` 与 `locked_until`；连续失败会临时锁定 |
| 写请求 403 ORIGIN_REJECTED（仅非 443 端口） | 反代 `Host` 头被 `$host` 去掉端口，与浏览器 `Origin` 不相等 | 改为 `proxy_set_header Host $http_host`，`nginx -t` 后 reload |
| 公众照片/附件 404 | `data/uploads/` 缺失、恢复不完整、权限不足 | 从同批次备份恢复，校验文件与哈希 |
| SQLite 锁/503 | 多进程写同库、长事务、备份/杀毒扫描 | 保持单实例，停掉多余进程，检查磁盘 I/O；勿盲目删 WAL |
| 恢复目标已存在 | 新文件保护生效 | 换一个不存在的 `--out`；确认不会覆盖生产库 |
| integrity_check 失败 | 磁盘故障、复制不完整、备份损坏 | 保留现场，使用更早备份；不要带病上线 |
| 上传 413 | 超出应用 8MB/24MB 或反代限制 | 压缩图片；核对反代 `client_max_body_size` |
| 导入 400 | 缺列、重复、街道社区不匹配、超过 500 条 | 下载最新模板，按返回行号修正；整批校验失败不会部分导入 |
| 飞行预演卡顿 | 浏览器硬件加速/显卡/后台标签页 | 更新浏览器、开启硬件加速、关闭多余标签；不影响后端业务 |
| 报告 PDF 分页不理想 | 浏览器打印缩放、页边距 | 用横向/合适缩放、关闭浏览器页眉页脚；PDF 由浏览器生成 |
| 备份有数据库但附件丢失 | 只备份了 SQLite | 恢复同批次 `data/uploads/`，重做端到端演练 |

仍无法定位时，收集：发生时间、版本、Node 版本、复现步骤、脱敏响应码、`journalctl` 片段和数据库迁移版本。不要把密码、Cookie、CSRF token、完整居民联系方式或未脱敏数据库上传到公开平台。
