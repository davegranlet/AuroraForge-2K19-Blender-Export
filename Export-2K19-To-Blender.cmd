@echo off
setlocal
cd /d "%~dp0"

set "INPUT=%~1"
if not defined INPUT (
  echo.
  echo Aurora Forge - WWE 2K19 Motion to Blender
  echo.
  set /p "INPUT=Paste the full path to the decoded 2K19 .bin: "
)
set "INPUT=%INPUT:"=%"

if not exist "%INPUT%" (
  echo.
  echo Input not found: %INPUT%
  echo Get a decoded .bin with Aurora Forge: https://auroraforge.live/downloads/2-series/windows
  pause
  exit /b 1
)

for %%F in ("%INPUT%") do set "NAME=%%~nF"
if not exist "%~dp0output" mkdir "%~dp0output"

set "NODE=%~dp0node.exe"
if not exist "%NODE%" set "NODE=node"

echo.
echo Exporting %INPUT%
"%NODE%" "%~dp0tools\export-2k19-blender.js" ^
  --in "%INPUT%" ^
  --out "%~dp0output\%NAME%.glb" ^
  --clip "%NAME%" ^
  --report "%~dp0output\%NAME%.report.json" ^
  --ir "%~dp0output\%NAME%.ir.json"

if errorlevel 1 (
  echo.
  echo Export failed. Read the error above.
  pause
  exit /b 1
)

echo.
echo Done.
echo GLB:    %~dp0output\%NAME%.glb
echo Report: %~dp0output\%NAME%.report.json
echo.
echo In Blender: set Frame Rate to 60, then File -^> Import -^> glTF 2.0.
pause
