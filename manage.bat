@echo off
chcp 65001 >nul
rem Claude Discord Bot manager. Double-click for the menu: setup, start, stop, restart, log, autostart, update.
rem Keep this file ASCII only. On Korean, Japanese and Chinese Windows, cmd.exe miscounts a line that has
rem other letters in it, and then runs part of the following line as if it were a command.
title Claude Discord Bot
rem Keep the next line as ONE line. Update may replace this file while it is running. cmd has already
rem read the whole line by then, so it still runs to the end. The tail of the line passes the exit code on.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows-bot.ps1" %* & (if not "%~1"=="" pause) & call exit /b %%ERRORLEVEL%%
