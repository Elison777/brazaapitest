@echo off
REM Start script melhorado: mata processos nas portas 3000/3001 e inicia o servidor
cd /d "%~dp0"
echo.
echo ===== Iniciando atalho Brazas =====
echo Matando processos que possam estar usando as portas 3000 ou 3001...

for /f "tokens=5" %%a in ('netstat -ano ^| findstr /R ":3000 " ^| findstr LISTENING') do (
	echo Matando PID %%a (porta 3000)
	taskkill /F /PID %%a >nul 2>&1
)

for /f "tokens=5" %%a in ('netstat -ano ^| findstr /R ":3001 " ^| findstr LISTENING') do (
	echo Matando PID %%a (porta 3001)
	taskkill /F /PID %%a >nul 2>&1
)

echo.
if exist package.json (
	echo package.json encontrado — executando `npm start` (vai usar o script definido)
	npm start
) else (
	echo package.json nao encontrado — executando `node src/index.js`
	node src/index.js
)

echo.
echo ===== Processo finalizado (pressione qualquer tecla) =====
pause
