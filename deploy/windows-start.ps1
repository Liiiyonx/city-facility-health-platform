param(
    [switch]$Secure
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $root '.env'

if (-not (Test-Path -LiteralPath $envFile -PathType Leaf)) {
    throw '缺少 .env。请从 .env.example 复制为 .env，并按 docs/DEPLOYMENT.md 配置。'
}

# 应用本身不读取 dotenv；此启动器将键值注入当前 Node 进程。
# 仅支持简单 KEY=VALUE，不做变量插值；真实初始密码请通过受控进程环境注入。
foreach ($line in [System.IO.File]::ReadAllLines($envFile, [System.Text.Encoding]::UTF8)) {
    $text = $line.Trim()
    if ($text -eq '' -or $text.StartsWith('#')) { continue }
    $index = $text.IndexOf('=')
    if ($index -lt 1) { throw "无法解析 .env 行：$text" }
    $key = $text.Substring(0, $index).Trim()
    if ($key -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { throw ".env 变量名无效：$key" }
    $value = $text.Substring($index + 1).Trim()
    if ($value.Length -ge 2 -and (($value[0] -eq '"' -and $value[-1] -eq '"') -or ($value[0] -eq "'" -and $value[-1] -eq "'"))) {
        $value = $value.Substring(1, $value.Length - 2)
    }
    if ($key -eq 'INITIAL_ADMIN_PASSWORD' -and $value -ne '') {
        throw '不要把 INITIAL_ADMIN_PASSWORD 写入 .env；请通过受控的进程环境一次性注入。'
    }
    [Environment]::SetEnvironmentVariable($key, $value, 'Process')
}

$nodeVersion = (& node --version).Trim()
$versionMatch = [regex]::Match($nodeVersion, '^v(\d+)\.(\d+)\.(\d+)$')
if (-not $versionMatch.Success) { throw "无法识别 Node 版本：$nodeVersion" }
$major = [int]$versionMatch.Groups[1].Value
$minor = [int]$versionMatch.Groups[2].Value
$patch = [int]$versionMatch.Groups[3].Value
if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 16) -or $major -ge 25) {
    throw "需要 Node.js 22.16+（22.x）或 24.x，当前为 $nodeVersion。"
}

if ($Secure) {
    $env:DEMO_MODE = 'false'
    $env:COOKIE_SECURE = 'true'
} else {
    if ([string]::IsNullOrWhiteSpace($env:DEMO_MODE)) { $env:DEMO_MODE = 'true' }
    if ([string]::IsNullOrWhiteSpace($env:COOKIE_SECURE)) { $env:COOKIE_SECURE = 'false' }
}
if ([string]::IsNullOrWhiteSpace($env:HOST)) { $env:HOST = '127.0.0.1' }
if ($env:HOST -notin @('127.0.0.1', 'localhost', '::1', '[::1]')) {
    throw '请保持 HOST=127.0.0.1，由本机反向代理提供 HTTPS 访问。'
}
if ($Secure -and $env:COOKIE_SECURE -ne 'true') { throw 'HTTPS 模式要求 COOKIE_SECURE=true。' }
if (-not $Secure -and $env:COOKIE_SECURE -eq 'true') {
    throw '纯 HTTP 本机访问要求 COOKIE_SECURE=false；不要通过 HTTP 使用生产安全模式。'
}

Push-Location $root
try {
    & node src/server.js
    if ($LASTEXITCODE -ne 0) { throw "应用退出，代码 $LASTEXITCODE" }
} finally {
    Pop-Location
}
