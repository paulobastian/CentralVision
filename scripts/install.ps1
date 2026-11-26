# Central Vision — instalação (Windows / PowerShell)
# Uso: powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 [-Demo] [-HostName 192.168.1.50] [-HttpsPort 443] [-HttpPort 80]
param(
  [switch]$Demo,
  [string]$HostName,
  [int]$HttpsPort = 0,
  [int]$HttpPort = 0
)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

function Info($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Fail($msg) { Write-Host "Erro: $msg" -ForegroundColor Red; exit 1 }

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Fail "Docker Desktop não encontrado. Instale em https://www.docker.com/products/docker-desktop/" }
docker compose version | Out-Null
if (-not $?) { Fail "Docker Compose v2 não encontrado." }
docker info | Out-Null
if (-not $?) { Fail "O Docker Desktop não está em execução." }

if (-not (Test-Path .env)) {
  Info "Gerando .env com segredos aleatórios"
  $setupArgs = @()
  if ($HostName) { $setupArgs += "--host=$HostName" }
  if ($HttpsPort -gt 0) { $setupArgs += "--httpsPort=$HttpsPort" }
  if ($HttpPort -gt 0) { $setupArgs += "--httpPort=$HttpPort" }
  if (Get-Command node -ErrorAction SilentlyContinue) {
    node scripts/setup.mjs @setupArgs
  } else {
    docker run --rm -v "${PWD}:/w" -w /w node:24-alpine node scripts/setup.mjs @setupArgs
  }
  if (-not $?) { Fail "Falha ao gerar o .env" }
} else {
  Info ".env já existe — mantido"
}

$compose = @("compose", "-f", "docker-compose.yml")
if ($Demo) { $compose += @("-f", "docker-compose.demo.yml") }

Info "Construindo imagens (a primeira vez pode levar alguns minutos)"
docker @compose build
if (-not $?) { Fail "Falha no build" }

Info "Iniciando serviços"
docker @compose up -d
if (-not $?) { Fail "Falha ao iniciar" }

Info "Aguardando a API ficar saudável"
$healthy = $false
for ($i = 0; $i -lt 60; $i++) {
  $status = docker @compose ps api --format "{{.Health}}"
  if ($status -eq "healthy") { $healthy = $true; break }
  Start-Sleep -Seconds 3
}
if (-not $healthy) { Fail "A API não ficou saudável. Veja: docker compose logs api" }

$envFile = Get-Content .env
$url = ($envFile | Where-Object { $_ -like "PUBLIC_URL=*" }) -replace "^PUBLIC_URL=", ""
$pass = ($envFile | Where-Object { $_ -like "INITIAL_ADMIN_PASSWORD=*" }) -replace "^INITIAL_ADMIN_PASSWORD=", ""
Write-Host ""
Info "Central Vision instalado: $url"
Write-Host "    Usuário inicial: admin"
Write-Host "    Senha inicial:   $pass  (troca obrigatória no primeiro acesso)"
Write-Host "    Guarde uma cópia segura do arquivo .env (contém a chave de criptografia)."
