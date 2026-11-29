@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [StreamFlow] Node.js est introuvable. Installez Node.js 20+ puis relancez ce script.
    pause
    exit /b 1
)

if not exist "dist\index.html" (
    echo [StreamFlow] Premier lancement : compilation de l'application...
    call npm run build
    if errorlevel 1 (
        echo [StreamFlow] Echec du build.
        pause
        exit /b 1
    )
)

echo [StreamFlow] Demarrage du lecteur Web avec conversion audio/video sur http://localhost:4173 ...
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:4173"
call npm run start:pc
