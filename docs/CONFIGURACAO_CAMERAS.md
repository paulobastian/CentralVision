# Configuração de câmeras

## Princípios

- O Central Vision acessa as câmeras por **RTSP** (vídeo/áudio) e **ONVIF** (descoberta, perfis, PTZ e eventos).
- A senha da câmera é armazenada criptografada (AES-256-GCM) e nunca é enviada ao navegador.
- Não coloque usuário e senha dentro da URL RTSP: use os campos próprios (se colar uma URL com credenciais, o sistema separa automaticamente).
- Use **Detectar stream automaticamente** após informar IP, usuário e senha. A detecção:
  1. tenta ONVIF nas portas conhecidas do fabricante e pergunta à câmera as URLs reais de cada perfil;
  2. se não houver ONVIF, testa os caminhos RTSP conhecidos da marca;
  3. **para na primeira falha de senha**, para não bloquear a câmera.
- Use **Testar conexão, vídeo e áudio** para diagnosticar: portas HTTP/RTSP/ONVIF, codec, resolução, FPS e áudio.

## Campos

| Campo | Observação |
|---|---|
| Marca (driver) | Define portas padrão, caminhos testados e orientações |
| Protocolo | RTSP ou ONVIF + RTSP |
| URL principal | Stream de maior qualidade: usado em destaque, tela cheia e gravação |
| URL do substream | Opcional, recomendado: usado na grade (menos banda) e na detecção de movimento |
| URL de áudio | Somente se o áudio vier separado |
| Transcodificar para H.264 | Para câmeras H.265 em navegadores sem suporte (consome CPU) |
| Possui PTZ | Habilita o joystick e presets (requer ONVIF) |
| Transporte RTSP | TCP (padrão, atravessa NAT e firewalls), UDP (câmeras que recusam TCP) ou Automático (tenta TCP e cai para UDP) |

## Câmeras que só aceitam UDP

O RTSP via UDP exige que os pacotes de vídeo enviados pela câmera cheguem diretamente ao servidor de streaming. A rede bridge do Docker descarta esses pacotes, portanto:

| Ambiente | Como usar câmeras só-UDP |
|---|---|
| **Servidor Linux** | Suba com `docker compose -f docker-compose.yml -f docker-compose.hostnet.yml up -d` (MediaMTX na rede do host) e bloqueie no firewall as portas 8554, 8888, 8889, 9996 e 9997 |
| **Docker Desktop (Windows/macOS)** | Não suportado: o Docker Desktop não entrega UDP das câmeras aos containers. Use um servidor Linux (pode ser uma VM com rede em modo bridge) ou verifique se a câmera oferece TCP em outro firmware |

Sintoma típico no teste: *"A câmera só envia vídeo via UDP e os pacotes não chegaram ao servidor"*.

## Câmeras P2P (5GSee, Yoosee, ICam365, V360 Pro)

Essas marcas são vendidas para uso com aplicativo e nuvem do fabricante. **O suporte local varia por modelo e firmware.** Antes de cadastrar:

1. Atualize o firmware pelo aplicativo.
2. Procure no aplicativo opções como **ONVIF**, **RTSP**, **NVR**, **Conexão com NVR** ou **Senha do dispositivo** e habilite-as.
3. Fixe o IP da câmera (reserva DHCP no roteador).
4. Cadastre com a marca correspondente e use *Detectar stream*.

Se nenhum caminho responder e as portas 554/5000/8899 estiverem fechadas, o modelo não oferece acesso local. Nesse caso ele não pode ser integrado sem o protocolo proprietário do fabricante.

### Yoosee

| Item | Valor usual |
|---|---|
| Usuário | `admin` |
| Senha | "Senha do NVR/visitante" definida no app (não é a senha da conta) |
| RTSP | porta 554, principal `/onvif1`, secundário `/onvif2` |
| ONVIF | porta 5000 |
| Codec | H.264 (modelos novos podem usar H.265) |
| Transporte | Muitos modelos **só aceitam UDP** (veja abaixo) |

Particularidades observadas em Yoosee:

- Recusam RTSP sobre TCP ("Nonmatching transport"). Use **Transporte RTSP: UDP** (a detecção automática já seleciona).
- Recusam tentativas seguidas por alguns segundos (respondem 400). Aguarde ~20 s entre testes.
- Aceitam **uma única sessão RTSP**: ao abrir `/onvif2` o `/onvif1` cai (e vice-versa). **Não cadastre substream.** O Central Vision abre só uma conexão e redistribui para todos os usuários, gravação e movimento.
- Testado: Yoosee com vídeo 1920×1080 H.264 + áudio G.711, via UDP, servidor Armbian ARMv7 com `docker-compose.hostnet.yml`.

### 5GSee

| Item | Valores testados pela detecção |
|---|---|
| ONVIF | 8899, 5000, 80 |
| RTSP | `/stream0` + `/stream1`, `/live/ch00_0` + `/live/ch00_1`, `/11` + `/12`, `/onvif1` + `/onvif2`, `/ch0_0.h264` |

### ICam365

| Item | Valores testados pela detecção |
|---|---|
| ONVIF | 8899, 80, 5000, 6688 |
| RTSP | `/live/ch00_0` + `/live/ch00_1`, `/stream1` + `/stream2`, `/onvif1`, `/11` + `/12`, `/h264/ch1/main/av_stream` |

### V360 Pro

| Item | Valores testados pela detecção |
|---|---|
| ONVIF | 8899, 5000, 80 |
| RTSP | `/live/ch00_0` + `/live/ch00_1`, `/stream0` + `/stream1`, `/onvif1`, `/11` + `/12`, `/ch0_0.h264` |

### ONVIF (qualquer marca)

Informe a porta ONVIF (comum: 80, 8000, 8080, 8899, 5000, 2020) e um usuário com permissão ONVIF (muitas câmeras exigem criar um usuário ONVIF separado). As URLs, perfis e suporte a PTZ vêm da própria câmera. Veja também **Câmeras › (i) Informações ONVIF**.

### RTSP genérico

Informe a URL completa se conhecer (manual do fabricante, ou ferramentas como ONVIF Device Manager/VLC). Caminhos testados automaticamente: `/stream1`, `/live/ch00_0`, `/onvif1`, `/11`, `/stream0`, `/h264/ch1/main/av_stream`, `/cam/realmonitor?channel=1&subtype=0`, `/Streaming/Channels/101`, `/live`, `/`.

## H.264 × H.265

- Navegadores reproduzem H.264 em todos os sistemas. H.265 depende de hardware e navegador.
- Se o vídeo não aparecer e o teste indicar HEVC, **ative "Transcodificar para H.264"** ou configure a câmera para H.264 (melhor opção: sem custo de CPU).
- A gravação é sempre feita no codec original. Gravações H.265 podem não tocar no navegador; baixe o MP4 e use VLC.

## Status e diagnóstico

| Status | Significado |
|---|---|
| Online | O servidor recebe vídeo |
| Conectando | Câmera recém-cadastrada ou reiniciada |
| Offline | Sem conexão; o detalhe informa a causa: **Rede** (host/porta inacessível), **Autenticação** (senha), **Compatibilidade** (caminho ou codec) |
| Com falha | Conectada, mas sem vídeo (perda de sinal) ou URL não configurada |
| Desativada | Desligada pelo administrador |

A reconexão é automática. Em **Câmeras**, o botão ⟳ reinicia apenas o stream daquela câmera.

## Detecção de movimento

Em **Câmeras › Detecção de movimento**:

- **Origem**: *Servidor* (análise de imagem do substream, 4 quadros/s em baixa resolução) ou *Câmera* (eventos ONVIF da própria câmera, sem custo de CPU).
- **Sensibilidade** e **área mínima**: use o monitor em tempo real; ajuste até que apenas movimentos reais ultrapassem a linha vermelha.
- **Zonas**: desenhe *áreas de detecção* (só elas são analisadas) e *áreas excluídas* (árvores, rua, relógios, reflexos).
- Mudanças bruscas de toda a imagem (acender luz, infravermelho) são ignoradas.
- Para gravar por movimento, em **Gravação** escolha *Por movimento* e ajuste os segundos antes/depois.
