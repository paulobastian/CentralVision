# Solução de problemas

Comandos úteis:

```bash
docker compose ps                         # estado e healthcheck dos serviços
docker compose logs -f api worker         # logs da API e do worker
docker compose logs -f mediamtx           # conexões com câmeras e WebRTC
curl -k https://localhost/api/health      # saúde: banco, cache, streaming, worker
```

Na interface: **Configurações › Sistema** (serviços e recursos) e **Configurações › Logs**.

## Instalação

| Sintoma | Causa provável | Solução |
|---|---|---|
| API não sobe, log "Configuração inválida" | `.env` com valor de exemplo, ausente ou curto | Rode `node scripts/setup.mjs --force` ou corrija a variável indicada |
| `port is already allocated` | Porta 80/443/8189 em uso | Altere `HTTP_PORT`, `HTTPS_PORT` ou `WEBRTC_PORT` no `.env` |
| `exec /entrypoint.sh: no such file or directory` | Arquivos com quebra de linha Windows (CRLF) em builds antigos | Atualize o código; o Dockerfile já normaliza, ou use `git config core.autocrlf false` e clone novamente |
| Montagens de arquivos vazias no Windows | Drive não compartilhado com o Docker Desktop | As imagens já embutem as configurações; para `RECORDINGS_STORAGE`, use um caminho em drive compartilhado (Settings › Resources › File sharing) |
| Senha do admin perdida / 2FA perdido | — | No servidor: `docker compose exec api node dist/db/reset-admin.js admin`. Gera senha temporária, desbloqueia, desativa o 2FA e encerra as sessões desse usuário (registrado na auditoria) |

## Câmera offline

O detalhe do status indica a categoria:

| Mensagem | O que verificar |
|---|---|
| **Rede: Sem resposta de IP:554** | IP correto? Câmera ligada? O servidor alcança a VLAN das câmeras (`docker compose exec api node -e "require('net').connect(554,'IP').on('connect',()=>console.log('ok'))"`)? |
| **Rede: Porta 554 fechada** | RTSP desabilitado na câmera ou porta diferente |
| **Autenticação: usuário ou senha incorretos** | Senha RTSP/ONVIF (nas Yoosee é a senha do NVR/visitante). Cuidado: várias tentativas podem bloquear a câmera |
| **Compatibilidade: caminho do stream não existe** | URL errada: use *Detectar stream* |
| **Compatibilidade: a câmera não aceita RTSP via TCP** | Edite a câmera e selecione **Transporte RTSP: UDP** |
| **A câmera só envia vídeo via UDP e os pacotes não chegaram ao servidor** | Servidor Linux: use `docker-compose.hostnet.yml`. Docker Desktop (Windows/macOS) não recebe UDP das câmeras. Veja [CONFIGURACAO_CAMERAS.md](CONFIGURACAO_CAMERAS.md#câmeras-que-só-aceitam-udp) |
| Principal cai com "UDP timeout"/"EOF" quando o substream abre | A câmera aceita só uma sessão RTSP: apague a URL do substream |
| **Formato ou codec não suportado** logo após várias tentativas | Algumas câmeras (ex.: Yoosee) recusam conexões seguidas; aguarde ~20 s e teste de novo |
| **Conectada, mas sem receber vídeo** | Câmera travada ou banda insuficiente: reinicie a câmera; reduza bitrate/resolução |

Câmeras P2P sem RTSP/ONVIF não funcionam localmente: veja [CONFIGURACAO_CAMERAS.md](CONFIGURACAO_CAMERAS.md).

## Vídeo não aparece no navegador

| Sintoma | Solução |
|---|---|
| "Codec não suportado" / tela preta com câmera H.265 | Ative *Transcodificar para H.264* ou configure a câmera em H.264 |
| Fica em "Conectando ao vídeo…" e cai para HLS | WebRTC bloqueado: libere 8189/UDP e 8189/TCP no firewall do servidor e confira `PUBLIC_HOST` (IP que os clientes alcançam) |
| Funciona na LAN, não remotamente | Use VPN; ou publique 8189 e defina `PUBLIC_HOST` com o endereço público |
| "Acesso ao vídeo negado" | Usuário sem permissão para a câmera; ou relógio do servidor muito errado (tokens expiram) |
| Atraso de vários segundos | Está em HLS (indicado no canto do vídeo). Resolva o WebRTC |
| Travamentos com muitas câmeras | Use substreams nas câmeras; reduza layout; verifique CPU em Configurações › Sistema |

## Gravação

| Sintoma | Solução |
|---|---|
| Linha do tempo vazia | Política de gravação desligada; câmera offline; aguarde 1–2 minutos (indexação a cada 30 s) |
| Alerta "Falha de armazenamento" | Disco cheio, somente leitura ou NAS desmontado: `docker compose exec worker df -h /recordings` |
| Gravações somem antes do esperado | Limite de disco atingido (Gravações › Armazenamento) ou modo *Por movimento* sem eventos |
| Trechos com pequenas lacunas | Queda de conexão da câmera ou CPU sobrecarregada no servidor (o gravador reinicia o segmento) |
| MP4 não toca no navegador | Gravação H.265: baixe e use VLC |
| Horário das gravações deslocado | Confira `TZ` no `.env`; o MediaMTX trabalha em UTC por projeto e o sistema converte |

## Movimento e notificações

| Sintoma | Solução |
|---|---|
| Nenhum evento | Detecção desativada, câmera offline, ou sensibilidade/área mínima altas: use o monitor em tempo real |
| Eventos demais | Reduza sensibilidade, aumente área mínima, exclua árvores/rua; aumente o intervalo entre alertas |
| Origem ONVIF não gera eventos | A câmera pode não implementar eventos ONVIF: use origem *Servidor* |
| Teste de canal falha | A mensagem mostra o motivo (SMTP recusado, token do Telegram inválido, webhook respondeu 4xx). Histórico em *Últimos envios* |
| Gmail recusa | Use senha de app (conta com 2FA), `smtp.gmail.com`, porta 587 |

## Acesso

| Sintoma | Solução |
|---|---|
| "Conta bloqueada" | Aguarde 15 minutos ou peça ao administrador para desbloquear |
| Sessão cai ao recarregar a página | Acesse sempre pelo mesmo endereço e porta configurados; confira `COOKIE_SECURE=true` com HTTPS |
| Perdi o celular do 2FA | Administrador: Usuários › desativar 2FA |
| Alerta "Reuso de token de sessão" | Possível roubo de sessão: todas as sessões daquele usuário foram encerradas; troque a senha |

## Descoberta não encontra câmeras

- Informe a sub-rede das câmeras (ex.: `192.168.1.0/24`); o multicast não atravessa a rede do Docker, por isso a varredura unicast é usada.
- Habilite ONVIF nas câmeras; marque *Procurar porta RTSP* para câmeras sem ONVIF.
- O servidor precisa ter rota para essa rede.
