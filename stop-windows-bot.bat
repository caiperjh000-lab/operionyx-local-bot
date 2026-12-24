@echo off
chcp 65001 >nul
rem Stop the Windows Discord bot in this folder and remove its autostart task.
rem Use this before moving the bot to Linux so the same Discord token is not used in two places.
rem Keep this file ASCII only. On Korean, Japanese and Chinese Windows, cmd.exe miscounts lines
rem that have other letters in them.
title Stop Claude Discord Bot
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows-bot.ps1" stop
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows-bot.ps1" uninstall
echo.
echo The Windows bot in this folder is stopped. Autostart for this folder was removed if it was registered.
echo To start it again later: manage.bat start   (or double-click manage.bat and choose 1)
if "%~1"=="" pause
