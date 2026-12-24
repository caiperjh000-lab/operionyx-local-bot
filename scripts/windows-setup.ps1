# 설치·설정 도우미 (윈도우). 봇 폴더의 manage.bat(메뉴 8번·9번)과 한 줄 설치(install.ps1)가 부릅니다.
#
#   install  봇 내려받기: Git 확인 → 봇을 내 폴더에 받기(이미 있으면 새 버전으로) → 이어서 아래 setup을 실행
#            (한 줄 설치가 이 파일만 먼저 받아서 실행합니다. 직접 쓸 일은 없습니다)
#   setup    처음 설치와 설정: Git·Node.js·Claude Code 확인(없으면 설치) → 패키지 설치 → 설정 → Claude 로그인 → 켜기
#            AGENT_BACKEND=local이면 Claude Code 설치·로그인을 건너뛰고 로컬 모델 서버만 확인합니다
#            설치한 뒤에 다시 실행하면 빠진 것만 채우고, 설정을 바꿀지 물어봅니다
#   update   새 버전 받기: git pull → 패키지 설치 → 켜져 있던 봇을 다시 켜기
#
# 인터넷에서 프로그램을 받아 설치하는 일은 이 파일만 합니다.
#   · Git, Node.js: 윈도우의 설치 도구 winget으로 설치합니다 (Git.Git, OpenJS.NodeJS.LTS).
#     설치하는 동안 윈도우가 "이 앱이 디바이스를 변경하도록 허용하시겠어요?"라고 물을 수 있습니다.
#   · Claude Code: 공식 설치 프로그램(https://claude.ai/install.ps1)으로 내 계정에만 설치합니다.
# 프로그램은 받기 전에 무엇을 받는지 알려주고 물어봅니다. 윈도우의 보안 설정은 바꾸지 않습니다.
# 봇에 필요한 패키지(npm install)와 봇의 새 버전(git pull)은 이 도우미가 하려는 일 그 자체라서 묻지 않고 받습니다.
#
# 환경변수로 바꿀 수 있는 것
#   CLAUDE_BOT_YES=1        묻지 않고 기본 답으로 진행 (물어볼 수 없는 자동 실행용)
#   CLAUDE_BOT_NO_START=1   봇을 켜거나 자동 시작을 등록하지 않음 (설치만 확인할 때)
#   CLAUDE_BOT_DIR, CLAUDE_BOT_REPO, CLAUDE_BOT_BRANCH   install에서 받을 폴더 · 저장소 · 브랜치
param(
  [ValidateSet('install', 'setup', 'update')]
  [string]$Mode = 'setup'
)

$ErrorActionPreference = 'Stop'

$NodeMin = [version]'20.12.0'    # 봇이 필요로 하는 Node.js의 가장 낮은 버전 (version.js의 NODE_MIN과 같아야 한다)
$ClaudeMin = [version]'2.1.259'  # 봇이 필요로 하는 Claude Code의 가장 낮은 버전
$DefaultRepo = 'https://github.com/caiperjh000-lab/claude-discord-bot.git'
$OneLiner = 'irm https://raw.githubusercontent.com/caiperjh000-lab/claude-discord-bot/main/install.ps1 | iex'
$NoStart = ($env:CLAUDE_BOT_NO_START -eq '1')
# 물어볼 수 있는지: ask(창에서 직접 실행) · yes(묻지 않고 기본 답으로) · none(물어볼 수 없음)
$Ask = 'ask'
if ($env:CLAUDE_BOT_YES -eq '1') { $Ask = 'yes' } elseif ([Console]::IsInputRedirected) { $Ask = 'none' }
$script:ToldNone = $false
$script:Result = 0

if ($Mode -ne 'install') {
  # 관리 스크립트의 함수(Get-BotProcess, Start-Bot, Stop-Bot, Install-BotTask 등)와 $BotDir을 가져다 쓴다
  . (Join-Path $PSScriptRoot 'windows-bot.ps1') lib
}

# ── 알리기와 묻기 ────────────────────────────────────
function Write-Step([int]$N, [int]$Total, [string]$Text) {
  Write-Host ''
  Write-Host "[$N/$Total] $Text" -ForegroundColor Cyan
}
function Write-Ok([string]$Text) { Write-Host $Text -ForegroundColor Green }
function Write-Warn([string]$Text) { Write-Host $Text -ForegroundColor Yellow }
function Write-Err([string]$Text) { Write-Host $Text -ForegroundColor Red }

# 예/아니오를 묻는다. $Default는 엔터만 쳤을 때의 답이다.
function Confirm-Ask([string]$Question, [bool]$Default = $true) {
  if ($Ask -eq 'yes') {
    if ($Default) { Write-Host "$Question → 예 (묻지 않고 진행)" } else { Write-Host "$Question → 아니오 (묻지 않고 진행)" }
    return $Default
  }
  if ($Ask -eq 'none') {
    # 물어볼 수 없으면 묻는 일은 하지 않는다 (모든 물음에 "아니오": 프로그램을 설치하거나, 설정을 바꾸거나, 봇을 켜지 않는다)
    Write-Host "$Question → 건너뜀 (물어볼 수 없는 환경)"
    if (-not $script:ToldNone) {
      $script:ToldNone = $true
      Write-Warn '창에서 직접 실행한 것이 아니라서 물어볼 수 없습니다. 묻지 않고 기본 답으로 진행하려면 환경변수 CLAUDE_BOT_YES=1 을 주고 다시 실행하세요.'
    }
    return $false
  }
  $hint = '[y/N]'
  if ($Default) { $hint = '[Y/n]' }
  for (;;) {
    $a = Read-Host "$Question $hint"
    if ($null -eq $a) { return $false }  # 입력이 끝났으면(창이 닫히는 중 등) 아니오
    $a = $a.Trim()
    if ($a -eq '') { return $Default }
    if ($a -match '^(y|yes|ㅛ|예|네|응)$') { return $true }
    if ($a -match '^(n|no|ㅜ|아니오|아니요|아니)$') { return $false }
    Write-Host 'y 또는 n으로 답해 주세요.'
  }
}

# ── 프로그램 찾기 ────────────────────────────────────
# 방금 설치한 프로그램을 이 창에서도 찾을 수 있게, 윈도우에 저장된 PATH를 다시 읽는다
function Update-ProcessPath {
  $parts = @()
  foreach ($scope in 'Machine', 'User') {
    $v = [Environment]::GetEnvironmentVariable('Path', $scope)
    if ($v) { $parts += $v.Split(';') }
  }
  if ($env:Path) { $parts += $env:Path.Split(';') }
  $seen = @{}
  $list = New-Object System.Collections.Generic.List[string]
  foreach ($p in $parts) {
    $key = $p.Trim().TrimEnd('\').ToLowerInvariant()
    if ($key -and -not $seen.ContainsKey($key)) {
      $seen[$key] = $true
      $list.Add($p.Trim())
    }
  }
  $env:Path = $list -join ';'
}

# PATH에서 찾고, 없으면 흔히 설치되는 자리에서 찾는다 (없으면 $null)
function Find-App([string[]]$Names, [string[]]$Fallbacks) {
  foreach ($n in $Names) {
    $cmd = Get-Command $n -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { return $cmd.Source }
  }
  foreach ($f in $Fallbacks) {
    if ($f -and (Test-Path -LiteralPath $f)) { return $f }
  }
  return $null
}
function Find-Git {
  Find-App @('git.exe') @((Join-Path $env:ProgramFiles 'Git\cmd\git.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\Git\cmd\git.exe'))
}
function Find-Node {
  Find-App @('node.exe') @((Join-Path $env:ProgramFiles 'nodejs\node.exe'))
}
function Find-Claude {
  Find-App @('claude.exe', 'claude.cmd') @((Join-Path $env:USERPROFILE '.local\bin\claude.exe'))
}
function Find-Winget {
  Find-App @('winget.exe') @((Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\winget.exe'))
}

# 'v22.11.0' 이나 '2.1.335 (Claude Code)' 에서 버전만 읽는다 (못 읽으면 $null)
function Get-AppVersion([string]$Exe) {
  try {
    $lines = @(& $Exe --version)
    if ("$($lines[0])" -match '(\d+)\.(\d+)(\.(\d+))?') {
      $patch = '0'
      if ($Matches[4]) { $patch = $Matches[4] }
      return [version]('{0}.{1}.{2}' -f $Matches[1], $Matches[2], $patch)
    }
  } catch {
    # 실행하지 못하면 버전을 모르는 것으로 둔다
  }
  return $null
}

# winget으로 프로그램을 설치한다. 설치 화면이 그대로 보이도록 값을 돌려주지 않고, 결과를 $script:Installed 에 남긴다.
function Install-WithWinget([string]$Id) {
  $script:Installed = $false
  $winget = Find-Winget
  if (-not $winget) { return }
  & $winget install --id $Id --exact --source winget --accept-package-agreements --accept-source-agreements
  # 0: 설치함 · -1978335189: 이미 설치돼 있고 더 새 버전이 없음
  $script:Installed = ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -eq -1978335189)
  Update-ProcessPath
}

# ── 단계 ─────────────────────────────────────────────
# 각 단계는 결과를 $script: 변수에 남긴다. 값을 돌려받는 식으로 부르면, 그 안에서 실행하는 프로그램
# (설치 화면, 설정 물음, 로그인)의 화면이 이 창에 나오지 않기 때문이다.

function Step-Git {
  $script:Git = Find-Git
  if ($script:Git) {
    Write-Ok "✓ Git ($script:Git)"
    return
  }
  Write-Warn 'Git이 설치돼 있지 않습니다.'
  Write-Host '  Claude Code가 윈도우에서 돌려면 Git이 있어야 하고, 봇을 내려받고 업데이트하는 데에도 씁니다.'
  if (-not (Find-Winget)) {
    Write-Host '  https://git-scm.com/download/win 에서 받아 설치한 뒤 다시 실행하세요.'
    return
  }
  Write-Host '  윈도우의 설치 도구(winget)로 Git for Windows를 설치할 수 있습니다.'
  Write-Host '  설치하는 동안 윈도우가 "이 앱이 디바이스를 변경하도록 허용하시겠어요?"라고 물으면 [예]를 누르세요.'
  if (-not (Confirm-Ask 'Git을 설치할까요?' $true)) {
    Write-Host '  직접 설치하려면 https://git-scm.com/download/win 에서 받으세요. 설치한 뒤 다시 실행하면 이어서 합니다.'
    return
  }
  Install-WithWinget 'Git.Git'
  $script:Git = Find-Git
  if ($script:Git) {
    Write-Ok "✓ Git 설치됨 ($script:Git)"
  } else {
    Write-Err 'Git을 설치하지 못했습니다. https://git-scm.com/download/win 에서 받아 설치한 뒤 다시 실행하세요.'
  }
}

function Step-Node {
  $script:Node = $null
  $found = Find-Node
  $v = $null
  if ($found) { $v = Get-AppVersion $found }
  if ($found -and $v -and $v -ge $NodeMin) {
    $script:Node = $found
    Write-Ok "✓ Node.js $v ($found)"
    return
  }
  if ($found) {
    Write-Warn "설치된 Node.js($v)는 너무 오래돼서 봇을 돌릴 수 없습니다 (20.12 이상 필요)."
  } else {
    Write-Warn 'Node.js가 설치돼 있지 않습니다.'
  }
  if (-not (Find-Winget)) {
    Write-Host '  https://nodejs.org/ko/download 에서 LTS 버전을 받아 설치한 뒤 다시 실행하세요.'
    return
  }
  Write-Host '  윈도우의 설치 도구(winget)로 Node.js LTS 버전을 설치할 수 있습니다.'
  Write-Host '  설치하는 동안 윈도우가 "이 앱이 디바이스를 변경하도록 허용하시겠어요?"라고 물으면 [예]를 누르세요.'
  if (-not (Confirm-Ask 'Node.js를 설치할까요?' $true)) {
    Write-Host '  직접 설치하려면 https://nodejs.org/ko/download 에서 LTS 버전을 받으세요. 설치한 뒤 다시 실행하면 이어서 합니다.'
    return
  }
  Install-WithWinget 'OpenJS.NodeJS.LTS'
  $found = Find-Node
  $v = $null
  if ($found) { $v = Get-AppVersion $found }
  if ($found -and $v -and $v -ge $NodeMin) {
    $script:Node = $found
    Write-Ok "✓ Node.js $v 설치됨 ($found)"
  } else {
    Write-Err 'Node.js를 설치하지 못했습니다. https://nodejs.org/ko/download 에서 LTS 버전을 받아 설치한 뒤 다시 실행하세요.'
  }
}

function Step-Claude {
  $script:Claude = Find-Claude
  if (-not $script:Claude) {
    Write-Warn 'Claude Code가 설치돼 있지 않습니다.'
    Write-Host '  공식 설치 프로그램(https://claude.ai/install.ps1)으로 내 계정에만 설치합니다. 관리자 권한은 쓰지 않습니다.'
    if (-not (Confirm-Ask 'Claude Code를 설치할까요?' $true)) {
      Write-Host '  직접 설치하려면 https://code.claude.com/docs/ko/setup 의 안내를 따르세요. 설치한 뒤 다시 실행하면 이어서 합니다.'
      return
    }
    # 설치 프로그램이 이 창의 설정을 바꾸지 않게, 따로 띄운 PowerShell에서 실행한다.
    # 명령은 그 PowerShell의 입력으로 넘긴다 (PowerShell 창에 붙여 넣는 것과 같다).
    # 실행 줄에 "받아서 바로 실행"하는 명령을 적어서 띄우면, 백신이 악성 프로그램의 수법으로 잘못 보고 막는 일이 있다.
    $command = '[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; irm https://claude.ai/install.ps1 | iex'
    $command | & powershell.exe -NoProfile -Command -
    Update-ProcessPath
    $script:Claude = Find-Claude
    if (-not $script:Claude) {
      Write-Err 'Claude Code를 설치하지 못했습니다. 잠시 뒤 다시 해 보거나 https://code.claude.com/docs/ko/setup 의 방법으로 설치하세요.'
      return
    }
  }
  $v = Get-AppVersion $script:Claude
  if ($v) { Write-Ok "✓ Claude Code $v ($script:Claude)" } else { Write-Ok "✓ Claude Code ($script:Claude)" }
  if ($v -and $v -lt $ClaudeMin) {
    Write-Warn "⚠ 이 봇은 Claude Code $ClaudeMin 이상이 필요합니다. 명령 프롬프트에서  claude update  로 업데이트하세요."
  }
}

# 패키지를 설치하고 나면 그때의 package.json을 node_modules 안에 적어 둔다 (.bot-package.json).
# 새 버전에서 필요한 패키지가 바뀌었거나 전에 설치가 중간에 끊겼으면, 적어 둔 것이 지금의 package.json과 달라서 다시 설치한다.
function Test-PackagesCurrent {
  $pkg = Join-Path $BotDir 'package.json'
  $stamp = Join-Path $BotDir 'node_modules\.bot-package.json'
  if (-not (Test-Path -LiteralPath (Join-Path $BotDir 'node_modules\discord.js'))) { return $false }
  if (-not ((Test-Path -LiteralPath $pkg) -and (Test-Path -LiteralPath $stamp))) { return $false }
  return ([System.IO.File]::ReadAllText($pkg) -ceq [System.IO.File]::ReadAllText($stamp))
}

# Step-Packages [-Force]: 이미 맞게 설치돼 있으면 건너뛴다 (-Force를 주면 다시 맞춘다)
function Step-Packages([switch]$Force) {
  $script:PackagesOk = $false
  if (-not $Force -and (Test-PackagesCurrent)) {
    Write-Ok '✓ 봇에 필요한 패키지가 이미 설치돼 있습니다.'
    $script:PackagesOk = $true
    return
  }
  $nodeDir = Split-Path -Parent $script:Node
  $npm = Join-Path $nodeDir 'npm.cmd'
  if (-not (Test-Path -LiteralPath $npm)) { $npm = Find-App @('npm.cmd') @() }
  if (-not $npm) {
    Write-Err 'npm을 찾을 수 없습니다. npm은 Node.js와 함께 설치됩니다. Node.js를 다시 설치해 보세요.'
    return
  }
  Write-Host '봇에 필요한 패키지를 받습니다 (npm install). 1분쯤 걸릴 수 있습니다.'
  $env:Path = "$nodeDir;$env:Path"
  Push-Location -LiteralPath $BotDir
  try {
    # 저장소에 없는 package-lock.json을 만들지 않는다
    & $npm install --no-audit --no-fund --no-package-lock
    $script:PackagesOk = ($LASTEXITCODE -eq 0)
  } finally {
    Pop-Location
  }
  if ($script:PackagesOk) {
    try {
      # 다음에 견줄 수 있게 적어 둔다 (받을 패키지가 없어서 node_modules가 안 생겼으면 적지 못해도 된다)
      [System.IO.File]::Copy((Join-Path $BotDir 'package.json'), (Join-Path $BotDir 'node_modules\.bot-package.json'), $true)
    } catch {
      # 적지 못하면 다음에 한 번 더 설치할 뿐이다
    }
    Write-Ok '✓ 패키지를 설치했습니다.'
  } else {
    Write-Err '패키지를 받지 못했습니다. 인터넷 연결을 확인하고 다시 해 보세요.'
  }
}

# 물음에 답하며 설정 파일(.env)을 만든다.
# $script:Wizard: ok(설정이 있음. 방금 만들었거나 전부터 있었음) · stop(저장하지 않고 끝남) · cannot(물어볼 수 없어서 못 함)
function Step-Wizard {
  $script:Wizard = 'ok'
  $had = Test-Path -LiteralPath (Join-Path $BotDir '.env')
  if ($had) {
    Write-Ok '✓ 설정 파일(.env)이 이미 있습니다.'
    if (-not (Confirm-Ask '설정을 바꿀까요? (봇 토큰, 작업 폴더, 코드 잠금 등)' $false)) { return }
  }
  if ($Ask -ne 'ask') {
    if ($had) { return }
    Write-Warn '설정(봇 토큰 등)은 물음에 답해야 해서 여기서는 할 수 없습니다. 봇 폴더의 manage.bat을 더블클릭하고 8번을 고르면 이어서 합니다.'
    $script:Wizard = 'cannot'
    return
  }
  $code = 1
  Push-Location -LiteralPath $BotDir
  try {
    & $script:Node (Join-Path $BotDir 'scripts\setup.js') --no-next
    $code = $LASTEXITCODE
  } finally {
    Pop-Location
  }
  if ($code -eq 0) { return }
  if ($had) {
    Write-Host '설정은 바꾸지 않았습니다. 전에 저장한 설정 그대로 계속합니다.'
    return
  }
  Write-Warn '설정을 저장하지 않아서 여기서 멈춥니다. 준비되면 봇 폴더의 manage.bat을 더블클릭하고 8번을 고르세요.'
  $script:Wizard = 'stop'
}

# .env의 AGENT_BACKEND가 local인지 본다 (내용은 화면에 찍지 않고 Node.js로 읽는다).
# 로컬 백엔드는 Claude Code 설치와 Claude 로그인이 필요 없다.
function Test-LocalBackend {
  $node = $script:Node
  if (-not $node) { $node = Find-Node }
  if (-not $node) { return $false }
  $envFile = Join-Path $BotDir '.env'
  if (-not (Test-Path -LiteralPath $envFile)) { return $false }
  # 작은따옴표만 쓴다: PowerShell 5.1이 외부 프로그램에 인자를 넘길 때 큰따옴표를 지우기 때문
  $js = 'const fs=require(''fs''),{parseEnv}=require(''util'');try{const e=parseEnv(fs.readFileSync(process.argv[1],''utf8''));process.exit(String(e.AGENT_BACKEND||'''').trim().toLowerCase()===''local''?0:1)}catch{process.exit(1)}'
  Push-Location -LiteralPath $BotDir
  try {
    & $node -e $js $envFile | Out-Null
    return ($LASTEXITCODE -eq 0)
  } finally {
    Pop-Location
  }
}

# 봇이 Claude를 실행할 때와 같은 조건으로 로그인 여부를 본다 (.env에 넣은 로그인 정보도 본다)
function Test-ClaudeLogin {
  # 봇은 켠 폴더의 .env를 먼저 읽는다. 다른 폴더에서 이 도우미를 불러도 봇 폴더의 설정으로 보게 한다
  Push-Location -LiteralPath $BotDir
  try {
    & $script:Node (Join-Path $BotDir 'tools\selftest.mjs') login | Out-Null
    return ($LASTEXITCODE -eq 0)
  } finally {
    Pop-Location
  }
}

function Step-Login {
  $script:LoggedIn = $false
  if (Test-ClaudeLogin) {
    Write-Ok '✓ Claude에 로그인돼 있습니다.'
    $script:LoggedIn = $true
    return
  }
  Write-Warn 'Claude에 아직 로그인돼 있지 않습니다.'
  Write-Host '  봇은 이 PC에 로그인된 Claude Code(구독 계정)를 그대로 씁니다. 로그인은 한 번만 하면 됩니다.'
  if ($Ask -ne 'ask') {
    Write-Host '  명령 프롬프트에서 실행하세요:  claude auth login'
    return
  }
  if (-not (Confirm-Ask '지금 로그인할까요? (브라우저가 열립니다)' $true)) {
    Write-Host '  나중에 하려면 명령 프롬프트에서:  claude auth login'
    return
  }
  & $script:Claude auth login
  if (Test-ClaudeLogin) {
    Write-Ok '✓ 로그인했습니다.'
    $script:LoggedIn = $true
  } else {
    Write-Warn '로그인을 확인하지 못했습니다. 나중에 다시 하려면 명령 프롬프트에서:  claude auth login'
  }
}

# 봇을 켠다. 켜려고 했는지를 $script:TriedStart 에 남긴다 (켜려고 했는데 꺼져 있으면 켜지 못한 것이다).
function Step-TurnOn {
  $script:TriedStart = $false
  if ($NoStart) {
    Write-Host '봇을 켜지 않고 끝냅니다 (CLAUDE_BOT_NO_START=1).'
    return
  }
  if (@(Get-BotProcess).Count -gt 0) {
    Write-Host '봇이 켜져 있습니다. 바뀐 설정은 다시 켜야 적용됩니다.'
    if (Confirm-Ask '지금 다시 켤까요?' $true) {
      $script:TriedStart = $true
      Stop-Bot
      Start-Bot
    }
    return
  }
  if (Get-BotTask) {
    # 이 폴더의 봇이 이미 자동 시작으로 등록돼 있다 (물어볼 수 없으면 켜지 않는다)
    if (Confirm-Ask '지금 봇을 켤까요?' $true) {
      $script:TriedStart = $true
      Start-Bot
    }
    return
  }
  if (Get-AnyBotTask) {
    # 바꿔 등록하면 전에 등록한 폴더의 봇이 꺼지므로, 묻지 않고 진행할 때에도 바꾸지 않는다 (엔터만 쳤을 때의 답이 "아니오")
    Write-Warn '다른 폴더의 봇이 자동 시작으로 등록돼 있습니다. 자동 시작은 한 폴더만 등록할 수 있습니다.'
    if (Confirm-Ask '이 폴더의 봇으로 바꿔 등록할까요? (전에 등록한 폴더의 봇은 꺼집니다)' $false) {
      $script:TriedStart = $true
      Install-BotTask
      return
    }
  } elseif (Confirm-Ask 'PC를 켜면 봇이 자동으로 켜지게 등록할까요?' $true) {
    $script:TriedStart = $true
    Install-BotTask
    return
  }
  if (Confirm-Ask '지금 봇을 켤까요?' $true) {
    $script:TriedStart = $true
    Start-Bot
  }
}

# ── 전체 흐름 ────────────────────────────────────────
function Invoke-Setup {
  $script:Result = 1
  Write-Host ''
  Write-Host '==== Claude 디스코드 봇 설치·설정 도우미 ====' -ForegroundColor Cyan
  Write-Host "봇 폴더: $BotDir"

  Write-Step 1 6 'Git'
  Step-Git
  if (-not $script:Git) { return }
  Write-Step 2 6 'Node.js'
  Step-Node
  if (-not $script:Node) { return }
  if (Test-LocalBackend) {
    Write-Step 3 6 '로컬 모델 서버'
    Write-Ok '✓ 로컬 백엔드(AGENT_BACKEND=local)를 씁니다. Claude Code 설치와 로그인은 필요 없습니다.'
    Write-Host '  로컬 모델 서버(Basalt)를 먼저 켜 두세요. 연결 상태는 아래 설치 점검에서 확인합니다.'
  } else {
    Write-Step 3 6 'Claude Code'
    Step-Claude
    if (-not $script:Claude) { return }
  }
  Write-Step 4 6 '봇에 필요한 패키지'
  Step-Packages
  if (-not $script:PackagesOk) { return }
  Write-Step 5 6 '설정'
  Step-Wizard
  if ($script:Wizard -eq 'cannot') {
    $script:Result = 3
    return
  }
  if ($script:Wizard -ne 'ok') { return }
  if (Test-LocalBackend) {
    Write-Step 6 6 '로컬 모델 확인과 봇 켜기'
    Write-Ok '✓ 로컬 백엔드에서는 Claude 로그인을 하지 않습니다. 아래 설치 점검에서 로컬 모델 서버 연결을 확인합니다.'
  } else {
    Write-Step 6 6 'Claude 로그인과 봇 켜기'
    Step-Login
  }

  Write-Host ''
  Write-Host '설치 점검' -ForegroundColor Cyan
  $checked = $false
  Push-Location -LiteralPath $BotDir
  try {
    & $script:Node (Join-Path $BotDir 'tools\selftest.mjs') check
    $checked = ($LASTEXITCODE -eq 0)
  } finally {
    Pop-Location
  }

  Write-Host ''
  if (-not $checked) {
    # 토큰이 틀렸거나 로그인이 안 된 채로 켜면 봇이 바로 꺼지거나 답하지 못한다
    Write-Warn '아직 고칠 것이 남아 있어서 봇을 켜지 않았습니다. 위의 ❌ 항목을 고친 뒤 이 도우미를 다시 실행하세요 (manage.bat을 더블클릭하고 8번).'
    return
  }
  Step-TurnOn
  $running = (@(Get-BotProcess).Count -gt 0)
  if ($script:TriedStart -and -not $running) {
    # 켜지지 않았는데 "끝났습니다"라고 하지 않는다
    Write-Host ''
    Write-Warn '봇을 켜지 못했습니다. 위의 안내와 로그를 확인한 뒤, manage.bat에서 "켜기"를 골라 다시 켜 보세요.'
    return
  }

  Write-Host ''
  Write-Host '끝났습니다' -ForegroundColor Cyan
  if ($NoStart -or $running) {
    Write-Host '  · 디스코드에서 봇에게 DM으로  !도움말  을 보내 보세요.'
  } else {
    Write-Host '  · 봇은 꺼져 있습니다. manage.bat에서 "켜기"를 고른 뒤, 디스코드에서 봇에게 DM으로  !도움말  을 보내 보세요.'
  }
  Write-Host "  · 켜기·끄기·로그·설정 바꾸기·업데이트: $BotDir 폴더의 manage.bat을 더블클릭"
  Write-Host '  · 방금 Node.js나 Claude Code를 설치했다면, 창을 새로 열어야 node · claude 명령을 직접 쓸 수 있습니다.'
  $script:Result = 0
}

function Invoke-Update {
  $script:Result = 1
  Write-Host ''
  Write-Host '==== 업데이트 ====' -ForegroundColor Cyan
  Write-Host "봇 폴더: $BotDir"
  $git = Find-Git
  if (-not $git) {
    Write-Err 'Git을 찾을 수 없습니다. 먼저 메뉴의 8번(설치·설정 도우미)으로 설치하세요.'
    return
  }
  if (-not (Test-Path -LiteralPath (Join-Path $BotDir '.git'))) {
    Write-Warn '이 폴더는 git으로 받은 것이 아니라서 여기서는 업데이트할 수 없습니다.'
    Write-Host '아래 두 줄을 PowerShell 창에 붙여 넣으면, 설정(.env)과 기록은 그대로 두고 이 폴더를 새 버전으로 바꿉니다:'
    Write-Host "  `$env:CLAUDE_BOT_DIR = '$($BotDir.Replace("'", "''"))'"
    Write-Host "  $OneLiner"
    return
  }
  $before = "$(& $git -C $BotDir rev-parse HEAD)".Trim()
  Write-Host '새 버전이 있는지 확인합니다...'
  & $git -C $BotDir pull --ff-only
  if ($LASTEXITCODE -ne 0) {
    Write-Err '새 버전을 받지 못했습니다.'
    Write-Host '인터넷 연결을 확인하세요. 봇 폴더의 파일을 직접 고쳤다면 그 때문일 수도 있습니다. 고친 파일:'
    & $git -C $BotDir status --short | Select-Object -First 20 | Out-Host
    return
  }
  $after = "$(& $git -C $BotDir rev-parse HEAD)".Trim()
  # 받은 뒤 패키지를 맞추고 봇을 다시 켜기 전에 끊기면, 다음에는 "이미 최신"이라 봇이 옛 코드로 계속 돈다.
  # 그래서 다 끝날 때까지 받은 버전을 파일에 적어 두고(끝나면 비운다), 적혀 있으면 이어서 한다.
  $pending = Join-Path "$(& $git -C $BotDir rev-parse --absolute-git-dir)".Trim() 'claude-bot-update'
  $resumed = ($before -eq $after) -and (Test-Path -LiteralPath $pending) -and ("$(Get-Content -LiteralPath $pending -TotalCount 1)".Trim() -eq $after)
  if ($before -ne $after) { Set-Content -LiteralPath $pending -Value $after -Encoding ascii }
  if ($before -eq $after -and -not $resumed) {
    Write-Ok '✓ 이미 최신 버전입니다.'
    # 전에 패키지 설치가 중간에 끊겼으면 여기서 다시 맞춘다
    if (-not (Test-PackagesCurrent)) {
      Step-Node
      if (-not $script:Node) { return }
      Step-Packages
      if (-not $script:PackagesOk) { return }
    }
    $script:Result = 0
    return
  }
  Write-Host ''
  if ($resumed) {
    Write-Host '전에 받다가 멈춘 업데이트를 이어서 합니다.'
  } else {
    Write-Host '바뀐 내용:'
    & $git -C $BotDir log --oneline --no-decorate "$before..$after" | Select-Object -First 15 | Out-Host
  }
  Write-Host ''
  Step-Node
  if (-not $script:Node) { return }
  Step-Packages -Force
  if (-not $script:PackagesOk) { return }
  $script:Result = 0
  $old = @(Get-BotProcess | ForEach-Object { $_.ProcessId })
  if ($NoStart) {
    Write-Ok '✓ 새 버전을 받았습니다 (CLAUDE_BOT_NO_START=1 이라 봇은 건드리지 않습니다).'
  } elseif (@(Get-BotProcess).Count -gt 0) {
    Write-Host '새 버전을 적용하려고 봇을 다시 켭니다.'
    Stop-Bot
    Start-Bot
    if (@(Get-BotProcess).Count -eq 0) {
      # 다시 켜지 못했으면 끝난 값으로도 알린다 (까닭은 바로 위에 로그와 함께 나와 있다)
      Write-Warn '새 버전은 받았지만 봇을 다시 켜지 못했습니다. 위의 로그를 확인한 뒤, manage.bat에서 "켜기"를 골라 다시 켜 보세요.'
      $script:Result = 1
    }
  } else {
    Write-Ok '✓ 새 버전을 받았습니다. 봇은 꺼져 있습니다 (manage.bat에서 "켜기"를 고르세요).'
  }
  if (-not $NoStart -and @(Get-BotProcess | Where-Object { $old -contains $_.ProcessId }).Count -gt 0) {
    # 적어 둔 것을 비우지 않고 끝내므로, 봇을 끈 뒤 업데이트를 다시 하면 이어서 한다
    Write-Warn '새 버전은 받았지만 켜져 있던 봇을 끄지 못해서, 아직 옛 버전으로 돌고 있습니다. 봇을 끈 뒤 업데이트를 다시 하세요.'
    $script:Result = 1
    return
  }
  # 옛 코드로 도는 봇이 없다 (다시 켜지 못했어도, 다음에 켜면 새 코드다)
  Set-Content -LiteralPath $pending -Value '' -Encoding ascii
}

# 쓰던 봇 폴더를 업데이트를 받을 수 있는 폴더(git 저장소)로 바꾼다. 결과는 $script:Converted 에 남긴다.
# 전에 바꾸다가 끊긴 폴더에서 다시 해도 되게, 이미 해 둔 것이 있으면 그 위에 이어서 한다.
function Convert-ToGitFolder([string]$Git, [string]$Dir, [string]$Repo, [string]$Branch) {
  $script:Converted = $false
  & $Git -C $Dir init -q
  if ($LASTEXITCODE -ne 0) { return }
  if (@(& $Git -C $Dir remote) -contains 'origin') {
    & $Git -C $Dir remote set-url origin $Repo
  } else {
    & $Git -C $Dir remote add origin $Repo
  }
  if ($LASTEXITCODE -ne 0) { return }
  & $Git -C $Dir fetch -q origin
  if ($LASTEXITCODE -ne 0) {
    Write-Err '저장소에서 받아 오지 못했습니다. 인터넷 연결을 확인하고 다시 실행하세요.'
    return
  }
  if (-not $Branch) {
    # 저장소의 기본 브랜치: 'ref: refs/heads/main<탭>HEAD'
    foreach ($line in @(& $Git -C $Dir ls-remote --symref origin HEAD)) {
      if ("$line" -match '^ref: refs/heads/(\S+)\s+HEAD$') { $Branch = $Matches[1] }
    }
  }
  if ($Branch) {
    & $Git -C $Dir checkout -q -f -B $Branch --track "origin/$Branch"
    $script:Converted = ($LASTEXITCODE -eq 0)
  }
  if (-not $script:Converted) { Write-Err '새 버전으로 바꾸지 못했습니다.' }
}

# 한 줄 설치의 본체: 봇을 내 폴더에 받고, 받은 폴더의 설치·설정 도우미를 이어서 실행한다
function Invoke-Install {
  $script:Result = 1
  $dir = $env:CLAUDE_BOT_DIR
  if (-not $dir) { $dir = Join-Path $env:USERPROFILE 'claude-discord-bot' }
  $dir = [System.IO.Path]::GetFullPath($dir)
  # 끝에 붙은 \ 는 뗀다 (C:\ 같은 드라이브의 뿌리는 그대로): 공백이 든 경로가 \ 로 끝나면 git에 넘길 때 따옴표가 깨진다
  if ($dir.Length -gt 3) { $dir = $dir.TrimEnd('\') }
  $repo = $env:CLAUDE_BOT_REPO
  if (-not $repo) { $repo = $DefaultRepo }
  $branch = $env:CLAUDE_BOT_BRANCH

  Write-Host ''
  Write-Host '==== Claude 디스코드 봇 설치 ====' -ForegroundColor Cyan
  Write-Host "받을 폴더: $dir"

  Write-Host ''
  Step-Git
  if (-not $script:Git) { return }
  $git = $script:Git

  Write-Host ''
  $hasFiles = (Test-Path -LiteralPath $dir) -and (@(Get-ChildItem -LiteralPath $dir -Force | Select-Object -First 1).Count -gt 0)
  if ($hasFiles) {
    # 비어 있지 않은 폴더는 이 봇의 폴더일 때만 건드린다 (.git이 있어도 다른 프로젝트의 폴더일 수 있다)
    if (-not ((Test-Path -LiteralPath (Join-Path $dir 'bot.js')) -and (Test-Path -LiteralPath (Join-Path $dir 'package.json')))) {
      Write-Err "폴더가 이미 있고 비어 있지 않습니다: $dir"
      Write-Host '이 봇의 폴더가 아니어서(bot.js가 없음) 건드리지 않았습니다. 전에 받다가 끊긴 폴더라면 지운 뒤 다시 실행하세요.'
      Write-Host '다른 폴더에 받으려면 먼저  $env:CLAUDE_BOT_DIR = ''D:\다른폴더''  처럼 정한 뒤 다시 실행하세요.'
      return
    }
    # 받아 둔 내용(커밋)이 있어야 git으로 받은 폴더다. .git만 있고 비어 있으면 전에 바꾸다가 끊긴 폴더다.
    $gitDir = Join-Path $dir '.git'
    $hadGit = Test-Path -LiteralPath $gitDir
    $cloned = $false
    if ($hadGit) {
      & $git -C $dir rev-parse -q --verify HEAD | Out-Null
      $cloned = ($LASTEXITCODE -eq 0)
    }
    if ($cloned) {
      Write-Host "이미 받아 둔 봇이 있습니다. 새 버전이 있는지 확인합니다: $dir"
      & $git -C $dir pull --ff-only
      if ($LASTEXITCODE -ne 0) {
        Write-Warn '⚠ 새 버전을 받지 못했습니다 (인터넷 연결, 또는 직접 고친 파일 때문일 수 있습니다). 지금 있는 버전으로 계속합니다.'
      }
    } else {
      # 압축 파일로 받았거나 복사해 둔 봇 폴더: 설정과 기록은 그대로 두고, 업데이트를 받을 수 있는 폴더로 바꾼다
      Write-Host "봇 폴더가 이미 있지만 git으로 받은 것이 아닙니다: $dir"
      Write-Host '설정(.env)과 기록 파일은 그대로 두고, 봇 파일만 새 버전으로 바꿉니다.'
      Write-Host '봇 파일(bot.js 등)을 직접 고친 것이 있으면 새 버전으로 덮어씁니다.'
      if (-not (Confirm-Ask '계속할까요?' $true)) { return }
      Convert-ToGitFolder $git $dir $repo $branch
      if (-not $script:Converted) {
        # 바꾸지 못했으면 처음대로 돌려놓는다 (이번에 만든 .git만 지운다. 전부터 있던 것은 두고, 다음에 이어서 한다)
        if (-not $hadGit -and (Test-Path -LiteralPath $gitDir)) { Remove-Item -LiteralPath $gitDir -Recurse -Force -Confirm:$false }
        return
      }
      Write-Ok '✓ 새 버전으로 바꿨습니다.'
    }
  } else {
    Write-Host "봇을 내려받습니다: $repo"
    if ($branch) {
      & $git clone --branch $branch $repo $dir
    } else {
      & $git clone $repo $dir
    }
    if ($LASTEXITCODE -ne 0) {
      Write-Err '봇을 내려받지 못했습니다. 인터넷 연결을 확인하고 다시 실행하세요.'
      return
    }
  }

  $setup = Join-Path $dir 'scripts\windows-setup.ps1'
  if (-not (Test-Path -LiteralPath $setup)) {
    Write-Err "받은 버전에 설치 도우미가 없습니다 ($setup). 저장소의 README를 따라 직접 설치하세요."
    return
  }
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setup -Mode setup
  $script:Result = $LASTEXITCODE
}

# Claude 등이 내는 글자가 깨지지 않게, 일하는 동안만 이 창의 글자 방식을 UTF-8로 둔다
$oldEncoding = $null
try {
  $oldEncoding = [Console]::OutputEncoding
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
} catch {
  # 창이 없는 곳(자동 실행)에서는 바꿀 수 없다. 그대로 진행한다.
}
try {
  switch ($Mode) {
    'install' { Invoke-Install }
    'setup' { Invoke-Setup }
    'update' { Invoke-Update }
  }
} catch {
  Write-Err "[오류] $($_.Exception.Message)"
  $script:Result = 1
} finally {
  if ($oldEncoding) {
    try { [Console]::OutputEncoding = $oldEncoding } catch { }
  }
}
exit $script:Result
