@echo off
echo ========================================
echo   AgentForge - Starting Development
echo ========================================
echo.

REM Check if .env exists in backend, create from example if not
if not exist "backend\.env" (
    echo Creating backend\.env from .env.example...
    copy ".env.example" "backend\.env"
    echo Done. Edit backend\.env to add your OPENAI_API_KEY.
    echo.
)

echo Starting Backend API on http://localhost:8000
start "AgentForge Backend" cmd /k "cd backend && python -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload"

echo Waiting for backend to initialize...
timeout /t 3 /nobreak > nul

echo Starting Frontend on http://localhost:5173
start "AgentForge Frontend" cmd /k "cd frontend && npm run dev"

echo.
echo ========================================
echo   Both servers are starting...
echo.
echo   Frontend: http://localhost:5173
echo   Backend API: http://localhost:8000
echo   API Docs:  http://localhost:8000/docs
echo ========================================
echo.
echo First-time setup:
echo   1. Open http://localhost:5173
echo   2. Click "Get Started Free" to create your account
echo   3. Set up your business workspace
echo   4. Create your first AI agent!
echo.
