# 运维手册

面向私有部署的日常巡检、日志、备份恢复、升级回滚和安全事件处置。部署步骤见 [DEPLOYMENT.md](DEPLOYMENT.md)，用户操作见 [USER_GUIDE.md](USER_GUIDE.md)。

## 1. 运维职责与安全底线

- 应用以非 root/非管理员账号运行；运维账号不共享，不把密码写进脚本、工单或聊天记录。
- 生产、测试、演示数据库和上传目录分离；不在生产库上试验新迁移或损坏恢复样本。
- 数据库与附件按同一批次备份；备份加密、限制访问并异地保存。
- 所有升级、恢复、权限调整和批量数据修复保留操作记录、前后版本与校验值。
- 安全事件先控制影响，再保留证据；不要为“清理现场”删除日志、审计或 WAL。
- 本项目是单实例 SQLite 应用，不提供高可用、自动故障切换或集群会话共享。

## 2. 日常巡检

建议每个工作日检查，低峰期可自动采集：

| 检查 | 命令/入口 | 正常标准 |
| --- | --- | --- |
| 服务状态 | `systemctl status cityhealth` 或 Windows 服务状态 | active/running，无频繁重启 |
| 公开健康检查 | `curl -fsS http://127.0.0.1:3000/api/health` | `status=ok`，database/storage 为 ok |
| 详情健康检查 | 本机 `GET /api/health/detail` | 迁移版本符合发布清单，上传目录可读写 |
| 主机资源 | `df -h`、`df -i`、`free -h`、CPU/内存 | 有足够余量，无持续增长趋势 |
| 最近错误 | `journalctl -u cityhealth --since today` | 无持续 5xx、SQLITE_BUSY、权限错误 |
| 备份退出码 | 定时任务日志/监控 | 最近一次成功，文件与 SHA256 齐全 |
| 证书有效期 | Nginx/证书工具 | 到期前有告警且续期演练通过 |
| 超时业务 | 管理员 `/api/sla/overview` | 超时积压有责任人和处置记录 |
| 安全事件 | 管理员 `/api/security/events` | 无异常登录、批量失败或越权尝试 |

公开健康检查只验证数据库和上传目录，不代表所有业务都可用；需要登录的运维接口不要改成匿名公开。当前 `/api/health/detail` 本身是匿名接口，会返回表数量、Node 版本和上传容量；它仅供本机运维，Nginx 模板对公网请求返回 404。若绕过反代直连 3000，该统计也会暴露，因此端口必须限制为本机/可信反代。

## 3. 日志与审计

### 3.1 日志来源

| 来源 | 内容 | 访问方式 |
| --- | --- | --- |
| 进程标准输出/错误 | 启动、监听地址、请求错误、未捕获异常 | systemd journal / Windows 任务日志 |
| `audit_logs` | 设施、巡检、评估、工单、复检、用户、报告等业务操作 | 政府/管理员“审计日志”或 `/api/audit` |
| `security_events` | 登录成功/失败、登录限流、改密等 | 管理员 `/api/security/events` |
| `login_attempts` | 登录尝试记录 | 受控数据库诊断，不直接公开 |
| 运维日志视图 | 安全事件摘要与元数据脱敏 | 管理员 `/api/ops/logs` |
| 反代/系统日志 | TLS、访问量、413/499/502、主机事件 | Nginx/IIS、journal/事件查看器 |

### 3.2 常用命令

```bash
# 最近日志与实时跟踪
sudo journalctl -u cityhealth -n 200 --no-pager
sudo journalctl -u cityhealth -f

# 最近一小时错误（输出仍可能含请求路径，按敏感信息处理）
sudo journalctl -u cityhealth --since "1 hour ago" --no-pager

# 反代错误
sudo tail -n 200 /var/log/nginx/error.log

# 磁盘与 inode
df -h
df -i
```

Windows 使用任务计划程序历史记录、应用重定向日志和事件查看器；不要用管理员交互会话代替服务日志。

### 3.3 日志保留与脱敏

- 建议进程/反代日志至少保留 30—90 天，业务审计按行业和单位制度保留；容量不足时先归档再轮转。
- 日志中禁止记录密码、完整 Cookie、CSRF token、证书私钥和数据库二进制。
- `/api/ops/logs` 提供摘要脱敏，但**不能保证覆盖所有敏感文本**；导出前仍需人工检查。
- 对日志访问实行最小权限，导出文件加密并记录去向。
- 不提供普通用户清空审计的页面。任何数据修正应新增更正记录，而不是删除历史。

## 4. 备份

### 4.1 备份策略

| 数据类型 | 工具 | 频率 |
| --- | --- | --- |
| SQLite 主库 | `npm run backup`（`node:sqlite backup()`） | 每日；升级/批量变更前额外执行 |
| 上传照片/附件 | 文件快照或 `tar`/文件备份工具 | 与数据库同窗口，建议每日 |
| 环境/证书/密钥 | 受控配置备份 | 变更后 |
| 版本与校验 | Git commit、发布包和备份 SHA256 | 每次发布/备份 |

数据库备份不包含 `data/uploads/`。恢复时必须数据库与附件配套，否则会出现“页面有记录、文件打不开”的部分恢复。

### 4.2 手动备份

```bash
cd /opt/cityhealth
npm run backup -- --db data/platform.sqlite --out "data/backups/manual-$(date -u +%Y%m%dT%H%M%SZ).sqlite"
sha256sum "data/backups/manual-$(date -u +%Y%m%dT%H%M%SZ).sqlite"
```

Windows：

```powershell
Set-Location "C:\Apps\CityHealth"
$stamp = Get-Date -Format "yyyyMMddHHmmss"
npm run backup -- --db "data\platform.sqlite" --out "data\backups\manual-$stamp.sqlite"
Get-FileHash "data\backups\manual-$stamp.sqlite" -Algorithm SHA256
```

CLI 行为：

- 源库必须存在，目标必须不存在；目标存在则非零退出，不覆盖。
- 使用在线备份 API 获得 SQLite 一致性快照，执行源库和输出库 `PRAGMA integrity_check`。
- 输出经 `wal_checkpoint(TRUNCATE)` 转为 `journal_mode=delete`，是单个自包含文件，不依赖 `-wal/-shm` 边车。
- 备份失败会清理本次创建的不完整目标。
- 不代替附件备份，不校验所有业务语义，也不自动清理旧备份。

### 4.3 定时备份与校验

```bash
# 首次由 root 创建日志文件，避免 cityhealth 用户无权限写入 /var/log
sudo touch /var/log/cityhealth-backup.log
sudo chown cityhealth:cityhealth /var/log/cityhealth-backup.log
sudo chmod 0640 /var/log/cityhealth-backup.log
```

定时任务写成 `/etc/cron.d/cityhealth`（属主 root、权限 0644，第 6 列为执行账号），可直接安装而不必进交互编辑器：

```cron
PATH=/usr/local/bin:/usr/sbin:/usr/bin:/bin
SHELL=/bin/bash
15 2 * * * cityhealth cd /opt/cityhealth && node scripts/backup.mjs >> /var/log/cityhealth-backup.log 2>&1
30 2 * * * cityhealth cd /opt/cityhealth && tar -C data -czf "data/backups/uploads-$(date -u +\%Y\%m\%dT\%H\%M\%SZ).tgz" uploads >> /var/log/cityhealth-backup.log 2>&1
45 2 * * * cityhealth cd /opt/cityhealth && sha256sum data/backups/*.sqlite data/backups/*.tgz > "data/backups/SHA256SUMS-$(date -u +\%Y\%m\%dT\%H\%M\%SZ).txt"
40 2 * * 0 cityhealth cd /opt/cityhealth/data/backups && find . \( -name 'platform-*.sqlite' -o -name 'uploads-*.tgz' \) -mtime +14 -delete
```

- **`%` 必须转义为 `\%`**：cron 把未转义的 `%` 当换行，命令会在第一个 `%` 处被截断、余下内容转为 stdin，失败只出现在邮件里（实测报错 `unexpected EOF while looking for matching '"'`）。
- 用 `node scripts/backup.mjs` 而非 `npm run backup`：服务账号的 `HOME` 指向安装目录，npm 往里写缓存会失败。
- `tar -C data` 之后归档路径仍按**原工作目录**解析，所以写 `data/backups/...` 而不是 `backups/...`。
- 校验安装是否真的生效：临时加一条每分钟任务把带 `\%` 的命令输出写到 `/tmp`，等一分钟后核对文件名，再删除该探针；只看 `crontab -l` 证明不了任何事。

生产环境建议把附件备份改成文件系统快照或成熟备份软件，避免长时间复制大目录。为备份目录设置容量和保留策略；不要长期无限制堆积。监控退出码和“文件是否实际生成”，不能只看任务是否被调度。

### 4.4 应用内备份接口的定位

管理员可调用 `POST /api/backup` 下载 SQLite，`POST /api/restore` 校验候选恢复文件。它们便于应急和预检，但存在以下边界：

- 在线下载实现与 CLI 的 `node:sqlite backup()` 不同；生产例行备份以 CLI + 附件备份为准。
- 恢复接口只校验魔数、完整性、外键、必要表和迁移版本，并保留预恢复备份；不会在线替换数据库。
- 上传恢复文件受 50MB 限制；更大的库使用本机 CLI。随附 Nginx 模板的 `client_max_body_size` 为 26MB，Base64 编码膨胀后实际约 19.5MB；更大备份必须使用 CLI，不要为恢复而全局放大所有接口限制。

不要把应用内“校验成功”理解为“恢复已经完成”。

## 5. 恢复

### 5.1 恢复前检查

- [ ] 确认故障类型、恢复时间点和 RPO/RTO 要求。
- [ ] 选择经过完整性校验的数据库备份和同批次附件备份。
- [ ] 准备隔离目录/备机，磁盘空间充足。
- [ ] 保存当前故障现场（数据库、WAL 状态、日志、配置），不在原文件上试验。
- [ ] 确认目标应用版本与备份迁移版本兼容。

### 5.2 CLI 恢复为新文件

```bash
cd /opt/cityhealth
npm run restore -- --db data/backups/selected.sqlite --out data/restored/platform-check.sqlite
```

必须使用不存在的 `--out`。CLI 对源库和输出库执行 `PRAGMA integrity_check`；失败非零退出并清理不完整输出。输出成功后再进行业务核对，不能仅凭完整性检查就上线。

隔离启动验证：

1. 使用独立端口、独立数据目录和临时上传目录启动恢复副本；不要与生产共用 `platform.sqlite`。
2. 确认迁移成功，检查设施、巡检、评估、复核、工单、复检、公众查询和报告快照。
3. 下载若干附件，核对 SHA256、大小、MIME 和业务关联。
4. 检查公众编号查询与内部权限范围。
5. 记录恢复耗时、缺失项和负责人。

### 5.3 切换生产

1. 公告停机，停止应用和所有数据库连接。
2. 将当前 `platform.sqlite` 及 `-wal/-shm` 整组改名保存为故障现场和回滚副本，同时保存上传目录。
3. 确认生产路径没有旧 `-wal/-shm`，用验证过的恢复文件替换 `data/platform.sqlite`，恢复同批次 `data/uploads/`，保持所有者和权限；不得混用旧边车文件。
4. 清理/归档故障副本，不能遗留多个服务同时写同一路径。
5. 启动应用，执行健康检查、关键业务和附件抽查。
6. 记录实际恢复时间、数据缺失窗口和后续整改。

如果在切换后发现问题，按“升级回滚”恢复上一套完整数据，不要反复在两个库之间复制。

## 6. 升级

### 6.1 升级前

1. 明确变更范围、数据库迁移、Node 版本要求和回滚触发条件。
2. 在隔离副本执行 `npm test`、`npm run check`、`DEMO_MODE=true npm run smoke`；涉及页面时执行浏览器验收。
3. 备份数据库、附件、配置和发布版本；计算校验值。
4. 保存上一版本应用目录/发布包，确认可重新部署。
5. 公告停机窗口，停止新写入。

### 6.2 升级步骤

1. 部署新版本应用文件，保留旧 `data/`。
2. 启动新版本，由 `src/db.js` 执行幂等迁移，记录 `schema_migrations` 最大版本。
3. 检查健康、日志、权限、关键业务、报告和附件。
4. 观察至少一个业务周期，确认错误率、容量和备份任务。
5. 更新版本、迁移和验收记录；清理旧进程但保留回滚副本。

不要在运行中混用新旧代码读取同一 SQLite 文件。启动失败且提示迁移不兼容时，保留日志，不手工修改迁移表。

## 7. 回滚

回滚触发示例：启动失败、关键接口持续 5xx、数据错误、越权、附件不可用、迁移不可逆或核心验收失败。

1. 停止应用，保存故障数据库和日志。
2. 恢复上一版本应用文件，重新应用上一版本配置。
3. 判断数据库兼容性：
   - 旧版本能读取当前结构：保留当前数据启动，完成回归。
   - 旧版本不能读取/迁移版本更高：使用升级前数据库 + 附件整套备份。
4. 启动并验证健康、登录、关键链路和附件。
5. 将新版本数据另存分析，记录数据损失窗口，不直接合并回旧库。
6. 修复后重新走隔离验收，不直接重试生产升级。

项目没有自动回滚命令。代码回滚不等于数据回滚，只有完整恢复整套数据才可保证一致性。

## 8. 安全事件响应

### 8.1 事件类型

- 异常时间/地点登录、连续登录失败、账号锁定频率突增。
- 非授权角色访问、跨辖区/跨单位访问、CSRF/Origin 拒绝激增。
- 公众端异常批量提交、超大请求、扫描器/暴力破解特征。
- 附件哈希不一致、数据库完整性失败、备份异常。
- 密钥/证书泄露、工作目录或备份被外部访问。

### 8.2 处置流程

1. **确认与分级**：记录发现时间、影响范围、账号、对象编号和告警来源；不公开传播敏感信息。
2. **控制影响**：暂停相关账号/入口；必要时停服或通过反代限制来源。紧急情况下优先保证人身和数据安全。
3. **保留证据**：保存日志、安全事件、会话/登录记录、数据库备份和文件哈希。不要在未备份前清理表或删除文件。
4. **阻断与修复**：重置受影响凭据、撤销会话、修补权限/配置、轮换泄露密钥、更新证书。
5. **验证**：重放授权与越权用例，检查是否仍有异常会话或数据变更。
6. **恢复与通报**：按单位事件制度通报、复盘和整改；必要时遵守监管/个人信息保护报告要求。
7. **归档**：形成时间线、根因、影响数据范围、恢复点、责任人和预防措施。

### 8.3 账号与凭据处置

- 单个用户异常：管理员立即停用账号，必要时重置密码；停用会撤销其会话。
- 初始密码文件泄露：立即改密并删除文件，检查首次登录审计。
- 管理员凭据泄露：通过另一名管理员停用/重置；所有管理员均不可用时，进入受控离线恢复流程，保留备份和双人记录，不使用应用后门。
- Cookie/CSRF 泄露：撤销相关会话（改密/账号停用），检查 Origin 和反代配置；不要把 token 放进 URL 或日志。

### 8.4 角色口令卡轮换与吊销

安全模式下专家、政府、街道、社区、巡检、物业、施工、验收等角色使用 `npm run role-accounts` 建立的真实账号登录（用户名 `demo-<账号id>`），口令只存在于项目外的口令卡；服务器与仓库都不保留明文口令。人员变动、口令卡外发可疑、或到达周期（建议季度）时按下列流程处置。

```bash
# $NODE 为服务实际使用的 Node 绝对路径（见部署手册 3.2，本机部署为 /usr/local/bin/node）
# 1) 换发全部角色口令（覆盖口令卡，旧口令立即失效）
cd /opt/cityhealth
sudo install -d -m 0700 -o cityhealth -g cityhealth /var/lib/cityhealth-secrets
sudo -u cityhealth "$NODE" scripts/role-accounts.mjs \
  --out /var/lib/cityhealth-secrets/role-accounts.txt --rotate

# 2) 只吊销离岗角色，口令立即不可用（用户名与哈希一起清空）
sudo -u cityhealth "$NODE" scripts/role-accounts.mjs --revoke expert-1
```

处置要求：

- 口令卡通过受控渠道分发后**删除服务器侧副本**，不进版本库、不进工单、不进聊天记录。
- 轮换与吊销都不会撤销已有会话；对可疑账号还需在管理端「用户与权限」停用，或等待会话自然过期。
- 复核开通情况：管理端「用户与权限」列表可见用户名与状态；命令行核对（不依赖 `sqlite3` CLI）：

  ```bash
  sudo -u cityhealth "$NODE" -e 'const {DatabaseSync}=require("node:sqlite");
    const d=new DatabaseSync("/opt/cityhealth/data/platform.sqlite");
    for (const r of d.prepare("SELECT id, username, active, last_login_at FROM users ORDER BY role").all())
      console.log(r.id, r.username || "未开通", r.active, r.last_login_at || "从未登录");'
  ```
- `--revoke all` 会让所有非管理员角色无法登录，属于紧急熔断，执行前先确认影响范围并通知业务方。
- 若开启了 `ROLE_DIRECTORY=true`，登录页清单只反映用户名，轮换与吊销后**无需改前端配置**：清空的用户名会显示「未开通登录」。

### 8.5 数据损坏与勒索类事件

- 停止写入，镜像/保留故障磁盘和日志。
- 使用最近可信备份在隔离环境恢复，核对迁移版本和附件哈希。
- 不支付、不谈判、不执行可疑附件；按组织安全事件制度联系专业人员。
- 确认根因和入口前不要直接恢复对外服务，避免二次污染。

## 9. 容量、性能与清理

- 数据库增长主要来自巡检、检测、审计、消息、报告快照，以及公众/复检可能存入数据库的照片。
- 上传目录增长来自公众照片和附件。定期查看 `/api/health/detail` 的上传数量/字节并设置阈值。
- 普通用户没有物理删除入口；业务归档不等于释放磁盘。需要清理时先制定保留规则，备份并审批，再按表/文件关系处理。
- 不直接删除 WAL/SHM 来“释放空间”；先正常停服，由 SQLite 完成检查点，再处理备份副本。
- 进程内指标上限 2000，重启清零；持续性能分析应使用系统/反代指标，不能依赖其长期历史。
- 应用启动时执行一次到期任务检查，之后每 60 秒由进程内计时器执行；`/api/sla/overview` 也会触发检查。它是单实例内置调度，不是独立高可用调度服务；服务停止期间不执行，多实例部署会造成重复/竞争，不能直接扩展为集群。
- 磁盘、内存或 CPU 持续异常时，先降级非关键入口、限制上传速率并扩容/迁移，不要无监控地重启掩盖问题。

## 10. 运维交接清单

- [ ] 应用版本、发布包 SHA256、Node 版本、数据库迁移版本已登记。
- [ ] 服务账号、目录权限、systemd/Windows 服务配置已交接。
- [ ] HTTPS 证书、续期任务、告警接收人已确认。
- [ ] 数据库和附件备份已自动执行，最近一次恢复演练通过。
- [ ] RTO/RPO 实测值、备份保留周期和异地副本位置已明确。
- [ ] 日志/审计保留、脱敏和访问审批流程已明确。
- [ ] 升级与回滚包、操作步骤和兼容性说明已交接。
- [ ] 安全事件联系人、升级路径和通报制度已明确。
- [ ] 已知边界（单实例、演示规则、无真实无人机/模型、浏览器 PDF）已确认。
- [ ] 交接双方签字、日期和遗留问题负责人已记录。
