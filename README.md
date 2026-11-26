# Central Vision

Sistema profissional de monitoramento de câmeras IP: conecte, visualize, grave e gerencie câmeras de diferentes marcas em um único lugar, pela rede local ou remotamente, com segurança.

![Stack](https://img.shields.io/badge/stack-Node.js%20%7C%20React%20%7C%20PostgreSQL%20%7C%20MediaMTX-blue)

## Recursos

- **Câmeras**: cadastro manual ou por descoberta automática (ONVIF + varredura RTSP), detecção automática do stream, teste de conexão/vídeo/áudio, informações ONVIF, drivers para **Yoosee, 5GSee, ICam365, V360 Pro, ONVIF e RTSP genérico** (extensível).
- **Ao vivo**: grade 1/4/9/16/25, grupos, arrastar e soltar, destaque, tela cheia, zoom digital (roda, pinça, teclado), áudio, captura de imagem, status em tempo real, WebRTC com fallback HLS, transcodificação H.265 → H.264.
- **Gravação**: contínua, por movimento (com pré e pós-evento), agendada e manual; retenção por câmera, limites de disco, exclusão automática, proteção contra exclusão, linha do tempo, reprodução, download e exportação MP4; disco local, NAS ou diretório configurável.
- **Eventos e alertas**: detecção de movimento com sensibilidade e zonas de inclusão/exclusão, eventos ONVIF da câmera, desconexão/reconexão, perda de sinal, disco baixo, falha de armazenamento, alterações de configuração, logins inválidos e acessos suspeitos. Notificações por **painel, e-mail, Telegram e webhook** (base para WhatsApp e outros).
- **PTZ**: joystick virtual, zoom, velocidade, presets e patrulha automática.
- **Usuários**: administrador, operador e somente leitura; permissões por câmera e por grupo; 2FA (TOTP); bloqueio por tentativas; histórico de acessos; sessões com expiração.
- **Administração**: métricas de CPU/memória/disco/streaming, logs, auditoria, relatórios (CSV), backup criptografado e restauração, backups automáticos, verificação de atualizações.
- **Interface** em português, tema claro/escuro, responsiva (computador, tablet e celular), acessível por teclado, instalável como PWA.

## Início rápido

Requisitos: **Docker 24+** com Docker Compose v2. Recomendado: Linux (Ubuntu 22.04+/Debian 12), 4 núcleos e 4 GB de RAM para até ~16 câmeras.

```bash
git clone <repositório> central-vision && cd central-vision
bash scripts/install.sh            # Linux/macOS
# .\scripts\install.ps1         # Windows (PowerShell)
```

O instalador gera o `.env` com segredos aleatórios, constrói as imagens, sobe os serviços e mostra o endereço e a senha inicial do administrador (troca obrigatória no primeiro acesso).

> **Importante**: o arquivo `.env` **não é versionado** (contém senhas e chaves) — rodar sem o instalador exige copiar [.env.example](.env.example) para `.env` e preencher as variáveis manualmente antes de subir os serviços.

Para experimentar com **câmeras simuladas** e dados de demonstração:

```bash
bash scripts/install.sh --demo
```

## Documentação

| Documento | Conteúdo |
|---|---|
| [docs/ARQUITETURA.md](docs/ARQUITETURA.md) | Arquitetura, banco de dados, fluxo de vídeo, riscos e decisões de segurança |
| [docs/INSTALACAO.md](docs/INSTALACAO.md) | Instalação, HTTPS, acesso remoto, NAS, atualização |
| [docs/TERMUX_M53.md](docs/TERMUX_M53.md) | Execução nativa em celular Android (Termux), sem Docker — Galaxy M53 |
| [docs/CONFIGURACAO_CAMERAS.md](docs/CONFIGURACAO_CAMERAS.md) | Como cadastrar cada marca, URLs RTSP, H.265, ONVIF |
| [docs/MANUAL.md](docs/MANUAL.md) | Manual de uso |
| [docs/API.md](docs/API.md) | API REST, autenticação, WebSocket, webhooks |
| [docs/FABRICANTES.md](docs/FABRICANTES.md) | Como adicionar suporte a um novo fabricante |
| [docs/BACKUP.md](docs/BACKUP.md) | Backup e restauração |
| [docs/SOLUCAO_PROBLEMAS.md](docs/SOLUCAO_PROBLEMAS.md) | Solução de problemas |
| [docs/SEGURANCA.md](docs/SEGURANCA.md) | Medidas de segurança e recomendações de implantação |

## Estrutura

```
apps/server   API (Fastify) + worker (status, gravação, movimento, notificações)
apps/web      Interface React (SPA/PWA)
deploy/       Nginx, MediaMTX e simulador de câmeras (deploy/termux: instalação nativa no Android)
scripts/      Instalação, atualização, backup e teste de fumaça
docs/         Documentação
```

## Desenvolvimento

```bash
npm install
docker compose up -d postgres redis mediamtx   # dependências
npm run dev:api        # API em http://localhost:3000 (usa .env)
npm run dev:worker
npm run dev:web        # interface em http://localhost:5173
npm test               # testes automatizados (servidor e interface)
npm run typecheck
```

## Licença

Uso interno. Ajuste conforme a política da sua organização.


## instruções adicionais
O Central Vision está pronto e rodando na sua máquina, com as quatro fases implementadas e ligadas ao backend de verdade. Testei tudo contra 4 câmeras simuladas e 1 inacessível, porque não havia câmera real disponível.

Acesso agora: https://localhost:8443 (ou https://192.168.0.113:8443). O navegador vai avisar sobre o certificado, que é autoassinado.

Usuário: admin. Senha: NovaSenhaSegura2026. Troquei a senha durante os testes; mude-a em Meu perfil.
Usuários de demonstração operador e visitante: a senha aparece em docker compose logs seed.
Validações feitas:

Testes automatizados: 91 passaram (85 no servidor, 6 na interface).
Teste de fumaça contra a instalação: 16 de 16 verificações.
No navegador (Chromium automatizado):
o vídeo ao vivo toca via WebRTC, inclusive a câmera H.265 transcodificada;
a gravação é reproduzida pela linha do tempo;
o movimento gera evento com imagem e link para a gravação;
backup e restauração preservam o índice das gravações;
o layout no celular não tem rolagem horizontal.
O que foi entregue:

Código: backend (API + worker), frontend React, Docker Compose, .env.example e simulador de câmeras.
Scripts: instalação para Linux e Windows, atualização, backup/restauração completos, teste de fumaça e recuperação de acesso do admin.
Documentação em docs/: arquitetura, instalação, configuração de câmeras, manual, API, guia de novos fabricantes, backup, solução de problemas e segurança.
Corrigi seis problemas encontrados nos testes:

Sessão caía ao recarregar a página: o gateway repassava o host sem a porta.
Horário das gravações deslocado em 3 horas: o servidor de vídeo não tinha base de fusos horários e gravava em UTC.
Tokens de vídeo apareciam nos logs: agora só o caminho é registrado.
Trechos recentes às vezes não tocavam: diferença de precisão entre milissegundos e microssegundos no início do trecho.
Token de acesso antigo ainda funcionava alguns segundos após uma restauração de backup.
Botões sobre o vídeo não cabiam no celular.
O que você precisa saber:

5GSee, ICam365 e V360 Pro são câmeras P2P de nuvem. Muitos modelos só transmitem pelo app do fabricante. Quando a câmera tem RTSP ou ONVIF, o sistema detecta sozinho; quando não tem, não há como integrar sem engenharia reversa. A Yoosee costuma funcionar (RTSP em /onvif1, ONVIF na porta 5000).
Ainda não testado com equipamento real: câmeras físicas das quatro marcas, PTZ e eventos ONVIF, descoberta por multicast e envio real de e-mail e Telegram. O webhook foi testado.
Docker Desktop: nesta máquina ele não enxerga o drive D:. Contornei isso embutindo as configurações nas imagens. Para produção, o recomendado é um servidor Linux.
Instalação como aplicativo (PWA): exige certificado HTTPS confiável.
Git: nada foi commitado. O repositório só foi inicializado.
O próximo passo é cadastrar uma câmera real em Câmeras › Cadastrar câmera e usar Detectar stream automaticamente. Se falhar, me mande a mensagem de diagnóstico que aparece.
