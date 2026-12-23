@echo off
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
 "$app = '%~dp0'.TrimEnd('\');" ^
 "$lnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Meowtube.lnk';" ^
 "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk);" ^
 "$s.TargetPath = Join-Path $app 'Meowtube.exe';" ^
 "$s.WorkingDirectory = $app;" ^
 "$s.IconLocation = Join-Path $app 'data\mikuicon.ico';" ^
 "$s.Description = 'Meowtube';" ^
 "$s.Save()"
echo Done! Meowtube added to Start Menu.
pause