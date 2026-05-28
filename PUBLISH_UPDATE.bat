@echo off
chcp 65001 >nul
title Discord Overlay — Publier une mise à jour

echo.
echo  ╔══════════════════════════════════════════════════╗
echo  ║  PUBLIER UNE MISE A JOUR — Discord Overlay       ║
echo  ╚══════════════════════════════════════════════════╝
echo.

:: ── Vérifier Node.js ────────────────────────────────────────
where node >nul 2>&1
if %ERRORLEVEL% neq 0 (
    echo  [ERREUR] Node.js n'est pas installe.
    pause & exit /b 1
)

:: ── Vérifier GH_TOKEN ───────────────────────────────────────
if "%GH_TOKEN%"=="" (
    echo  [ERREUR] La variable GH_TOKEN n'est pas definie !
    echo.
    echo  Comment faire :
    echo  1. Va sur https://github.com/settings/tokens/new
    echo  2. Coche la permission "repo" (acces complet)
    echo  3. Genere le token et copie-le
    echo  4. Dans Windows : Rechercher "Variables d'environnement"
    echo     → Variables utilisateur → Nouveau
    echo     Nom  : GH_TOKEN
    echo     Valeur : colle ton token
    echo  5. Redemarrer ce script
    echo.
    pause & exit /b 1
)

echo  [OK] GH_TOKEN detecte.
echo.

:: ── Lire la version actuelle ─────────────────────────────────
for /f "tokens=2 delims=:, " %%v in ('findstr /C:"\"version\"" package.json') do (
    set RAW_VER=%%v
    goto :got_ver
)
:got_ver
set RAW_VER=%RAW_VER:"=%
echo  Version actuelle : %RAW_VER%
echo.

:: ── Nouvelle version ─────────────────────────────────────────
set /p NEW_VER="  Nouvelle version (ex: 1.1.0) : "
if "%NEW_VER%"=="" (
    echo  [ERREUR] Version invalide.
    pause & exit /b 1
)

:: ── Mettre à jour package.json ───────────────────────────────
echo.
echo  [1/3] Mise a jour de package.json → v%NEW_VER%...

powershell -Command ^
  "(Get-Content package.json) -replace '\"version\": \"%RAW_VER%\"', '\"version\": \"%NEW_VER%\"' | Set-Content package.json"

if %ERRORLEVEL% neq 0 (
    echo  [ERREUR] Impossible de modifier package.json.
    pause & exit /b 1
)

echo  [OK] package.json mis a jour.
echo.

:: ── Installer les dépendances ────────────────────────────────
echo  [2/3] Installation des dependances...
call npm install
if %ERRORLEVEL% neq 0 (
    echo  [ERREUR] npm install echoue.
    pause & exit /b 1
)

:: ── Build + publish sur GitHub ───────────────────────────────
echo.
echo  [3/3] Build et publication sur GitHub Releases...
echo        (Cela peut prendre 5-10 minutes)
echo.
call npm run publish
if %ERRORLEVEL% neq 0 (
    echo.
    echo  [ERREUR] La publication a echoue.
    echo  Verifiez que :
    echo   - Le nom du repo dans package.json correspond a ton repo GitHub
    echo   - GH_TOKEN a les droits "repo"
    echo   - Tu es connecte a internet
    pause & exit /b 1
)

echo.
echo  ╔══════════════════════════════════════════════════╗
echo  ║  MISE A JOUR v%NEW_VER% PUBLIEE !                     ║
echo  ╚══════════════════════════════════════════════════╝
echo.
echo  Tes amis recevront la notification au prochain
echo  demarrage de l'application. Elle se telecharge
echo  automatiquement et s'installe a la fermeture.
echo.
pause
