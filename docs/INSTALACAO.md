# Instalação

## 1. Requisitos

| Item | Mínimo | Recomendado |
|---|---|---|
| Sistema | Linux x86-64 ou ARM64 com Docker | Ubuntu 22.04/24.04 ou Debian 12 |
| CPU | 2 núcleos (até 4 câmeras) | 4+ núcleos (8–16 câmeras); +1 núcleo por câmera H.265 transcodificada |
| Memória | 2 GB | 4–8 GB |
| Disco | 50 GB | Calcule: câmera 1080p H.264 a 2 Mbps ≈ 21 GB/dia |
| Software | Docker 24+ e Docker Compose v2 | — |

Windows e macOS funcionam com Docker Desktop para testes. Em produção prefira Linux: o Docker Desktop tem limitações de rede UDP (WebRTC) e de compartilhamento de pastas.

## 2. Instalação automática

```bash
bash scripts/install.sh              # produção
bash scripts/install.sh --demo       # com câmeras simuladas e usuários de demonstração
bash scripts/install.sh --host=cftv.empresa.com.br --https-port=443
```

No Windows: `powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 [-Demo] [-HostName 192.168.1.50]`.

O script:

1. Verifica Docker e Docker Compose.
2. Cria o `.env` com segredos aleatórios (não sobrescreve um `.env` existente).
3. Constrói as imagens e sobe os serviços.
4. Aguarda a API ficar saudável e exibe endereço, usuário `admin` e senha inicial.

> **Guarde uma cópia segura do `.env`.** A `ENCRYPTION_KEY` é necessária para ler as senhas das câmeras e os backups automáticos.

## 3. Instalação manual

```bash
cp .env.example .env
node scripts/setup.mjs --force          # ou edite o .env gerando segredos (openssl rand -base64 32)
docker compose up -d --build
docker compose logs -f api              # acompanhe a inicialização
```

Com demonstração: `docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d --build`. A senha dos usuários `operador` e `visitante` aparece em `docker compose logs seed`.

## 4. Portas

| Porta | Uso | Exposição |
|---|---|---|
| 443/TCP (`HTTPS_PORT`) | Interface, API e sinalização de vídeo | Rede local / VPN |
| 80/TCP (`HTTP_PORT`) | Redireciona para HTTPS | Opcional |
| 8189/UDP e 8189/TCP (`WEBRTC_PORT`) | Mídia WebRTC | Rede local / VPN |

PostgreSQL, Redis, RTSP (8554) e as APIs internas do MediaMTX **não** são publicados.

## 5. Certificado HTTPS

Na primeira execução o gateway gera um certificado autoassinado para `PUBLIC_HOST`. Os navegadores mostrarão um aviso até que você:

- **Use um certificado próprio/da empresa**: copie `server.crt` (cadeia completa) e `server.key` para o volume do gateway:
  ```bash
  docker compose cp server.crt gateway:/etc/nginx/certs/server.crt
  docker compose cp server.key gateway:/etc/nginx/certs/server.key
  docker compose restart gateway
  ```
- **Use Let's Encrypt** (domínio público apontando para um proxy com portas 80/443): gere o certificado com certbot/acme.sh no host e copie como acima (renove com um cron).
- **Confie no autoassinado** apenas em redes internas, importando `server.crt` no navegador/sistema.

A instalação como aplicativo (PWA) e as notificações do navegador exigem certificado confiável.

## 6. WebRTC e acesso pela rede

Defina `PUBLIC_HOST` com o IP do servidor na LAN (ou o hostname usado pelos clientes). Ele é anunciado aos navegadores para a mídia WebRTC. Se o WebRTC não conectar (firewall, NAT), o player usa HLS automaticamente — com alguns segundos a mais de atraso.

## 7. Acesso remoto seguro

**Nunca abra portas das câmeras (RTSP/HTTP/ONVIF) para a internet.** Opções, da mais segura para a menos:

1. **VPN** (WireGuard, Tailscale, OpenVPN): acesse o Central Vision como se estivesse na rede local. Recomendado.
2. **Proxy reverso com HTTPS válido** publicando apenas a porta 443 do gateway, com **2FA obrigatório** para todos os usuários, `COOKIE_SECURE=true` e WebRTC na porta 8189 (ou apenas HLS).
3. Túnel (Cloudflare Tunnel etc.) com política de acesso adicional.

Coloque as câmeras em VLAN isolada e bloqueie a saída delas para a internet: muitas câmeras P2P enviam dados para nuvens do fabricante.

## 8. Armazenamento em NAS ou diretório próprio

Por padrão as gravações ficam no volume Docker `recordings`. Para usar outro local, defina `RECORDINGS_STORAGE` com um **caminho absoluto no host**:

```bash
# NFS (exemplo /etc/fstab no host)
192.168.1.20:/volume1/cftv  /mnt/nas-cftv  nfs  defaults,hard,_netdev,nofail  0 0

# SMB/CIFS
//192.168.1.20/cftv  /mnt/nas-cftv  cifs  credentials=/root/.smbcred,uid=1000,gid=1000,_netdev,nofail  0 0
```

```bash
sudo mount -a
echo "RECORDINGS_STORAGE=/mnt/nas-cftv" >> .env
docker compose up -d
```

O serviço `storage-init` ajusta a permissão (uid 1000). Em **Gravações › Armazenamento** informe o tipo (NAS) e os limites. Se o NAS cair, o sistema gera o alerta *Falha de armazenamento* e volta a gravar sozinho quando ele retornar.

## 9. Câmeras que só transmitem via UDP

Algumas câmeras (várias Yoosee, por exemplo) não aceitam RTSP sobre TCP. Em servidores **Linux**, suba o servidor de vídeo na rede do host:

```bash
docker compose -f docker-compose.yml -f docker-compose.hostnet.yml up -d
sudo ufw deny 8554,8888,8889,9996,9997/tcp     # mantenha apenas 443 e 8189 acessíveis
```

No Docker Desktop (Windows/macOS) isso não funciona: prefira um servidor Linux para essas câmeras.

### Placas ARM de pouca memória (Raspberry Pi, Cubieboard, Orange Pi)

Use também `docker-compose.lowmem.yml` (limites de memória e healthchecks espaçados). Em placas **ARM 32 bits (armv7)** gere as imagens em outra máquina, pois compilar na placa é muito lento:

```bash
# na máquina de build (com Docker Buildx)
docker buildx build --platform linux/arm/v7 -f apps/server/Dockerfile -t central-vision/server:1.0.0 --output type=docker,dest=server.tar .
docker buildx build --platform linux/arm/v7 -f apps/web/Dockerfile -t central-vision/gateway:1.0.0 --output type=docker,dest=gateway.tar .
docker buildx build --platform linux/arm/v7 -f deploy/mediamtx/Dockerfile -t central-vision/mediamtx:1.0.0 --output type=docker,dest=mediamtx.tar .
for f in server gateway mediamtx; do gzip -c $f.tar | ssh root@PLACA 'gunzip | docker load'; done

# na placa (com o projeto e o .env copiados)
echo "COMPOSE_FILE=docker-compose.yml:docker-compose.hostnet.yml:docker-compose.lowmem.yml" >> .env
docker compose up -d --no-build --pull never
```

Limites práticos em 1 GB de RAM / 2 núcleos ARMv7: poucas câmeras, sem transcodificação H.265, detecção de movimento no máximo em 1–2 câmeras e gravações em disco USB ou NAS (o cartão SD se desgasta com gravação contínua).

## 10. Atualização

```bash
bash scripts/update.sh
```

O script faz backup da configuração, atualiza o código (`git pull`), reconstrói as imagens e reinicia. As migrações do banco rodam automaticamente. Para verificação de novas versões dentro do sistema, configure `UPDATE_CHECK_URL`.

## 11. Desinstalação

```bash
docker compose down              # mantém dados
docker compose down -v           # REMOVE banco, gravações e backups dos volumes
```
