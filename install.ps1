# Claude Discord Bot - one-line installer for Windows.
# Paste this one line into a PowerShell window:
#
#   irm https://raw.githubusercontent.com/caiperjh000-lab/claude-discord-bot/main/install.ps1 | iex
#
# What it does
#   Downloads the setup helper (scripts/windows-setup.ps1) to a temporary file and runs it.
#   The helper then, asking before each download:
#     1. checks for Git (offers to install it with winget)
#     2. downloads the bot into %USERPROFILE%\claude-discord-bot
#        (if it is already there, updates it; settings and history are kept)
#     3. checks Node.js and Claude Code, installs the packages, asks for the settings,
#        signs in to Claude and starts the bot
#
# Options (set before running, for example:  $env:CLAUDE_BOT_DIR = 'D:\mybot')
#   CLAUDE_BOT_DIR      folder to install into (default: %USERPROFILE%\claude-discord-bot)
#   CLAUDE_BOT_REPO     git repository to download from (default: this repository)
#   CLAUDE_BOT_BRANCH   branch to download (default: main)
#   CLAUDE_BOT_RAW      where to download the setup helper from (default: this repository on GitHub)
#   CLAUDE_BOT_YES      set to 1 to accept the default answers without asking
#
# Keep this file ASCII-only and without a byte order mark:
# Windows PowerShell 5.1 misreads Korean text in a file that has no byte order mark, and
# "irm ... | iex" fails on a file that has one. All Korean messages live in the setup helper.
# It changes no Windows security setting: the helper runs with "-ExecutionPolicy Bypass" for that one process only.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $raw = $env:CLAUDE_BOT_RAW
  if (-not $raw) {
    $branch = $env:CLAUDE_BOT_BRANCH
    if (-not $branch) { $branch = 'main' }
    $raw = "https://raw.githubusercontent.com/caiperjh000-lab/claude-discord-bot/$branch"
  }
  $file = Join-Path ([System.IO.Path]::GetTempPath()) ('claude-discord-bot-setup-{0}.ps1' -f [Guid]::NewGuid().ToString('N'))
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -UseBasicParsing -Uri "$raw/scripts/windows-setup.ps1" -OutFile $file
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $file -Mode install
  } catch {
    Write-Host "Install failed: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'Check your internet connection and run the same line again.'
  } finally {
    Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
  }
}
