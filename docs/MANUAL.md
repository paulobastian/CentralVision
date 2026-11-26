# Manual de uso

## Perfis de acesso

| Perfil | Pode |
|---|---|
| **Administrador** | Tudo: câmeras, usuários, gravação, notificações, backup, logs |
| **Operador** | Ver câmeras liberadas, PTZ e gravação manual (se permitido), proteger gravações, reconhecer eventos, relatórios |
| **Somente leitura** | Ver câmeras liberadas e gravações (se permitido) |

Operadores e leitores só enxergam as câmeras liberadas em **Usuários › Permissões** (por câmera ou por grupo).

## Primeiro acesso

1. Acesse `https://<endereço do servidor>` e entre com o usuário e a senha informados na instalação.
2. Defina uma nova senha (mínimo de 10 caracteres, com letras e números).
3. Em **Meu perfil**, ative a **verificação em duas etapas (2FA)** com um aplicativo autenticador.

Após 5 senhas erradas a conta é bloqueada por 15 minutos; o administrador pode desbloquear em **Usuários**.

## Painel

Resumo de câmeras online, câmeras com problema (com o motivo), gravações ativas, alertas pendentes, eventos recentes e saúde dos serviços.

## Ao vivo

- **Layouts**: 1, 4, 9, 16 ou 25 câmeras (teclas **1** a **5**). Com mais câmeras que o layout, use as páginas (**PageUp/PageDown**).
- **Grupos**: clique nos grupos para exibir um ou vários; *Todas* limpa o filtro.
- **Reordenar**: arraste pela alça ⋮⋮ (ou foque a alça e use **Espaço + setas**). A ordem fica salva no navegador.
- **Destacar**: ☆, duplo clique ou **Enter** na câmera focada. A câmera destacada usa o stream principal; as demais ficam ao lado. **Esc** sai.
- **Tela cheia**: da grade inteira (botão ou **F**) ou de uma câmera (⤢).
- **Zoom digital**: roda do mouse, pinça no celular, botões +/− ou teclas **+ − 0**. Arraste para mover a imagem ampliada.
- **Áudio**: 🔈 ativa e mostra o volume (câmeras com áudio). Tecla **M**.
- **Captura**: 📷 baixa uma foto em resolução total (tecla **S**).
- **Gravação manual**: ◯ grava por 5, 15, 30 ou 60 minutos; clique de novo para parar.
- **PTZ**: 🎮 abre o joystick (segure para mover; setas e PageUp/PageDown pelo teclado), velocidade, presets e patrulha.
- Indicadores: **ONLINE/OFFLINE**, **REC** (gravando), **MOVIMENTO**, relógio do servidor e tipo de transmissão (WEBRTC/HLS).

Pressione **?** para ver todos os atalhos.

## Gravações

1. Escolha a câmera e a data.
2. A **linha do tempo** mostra em verde os trechos gravados, em azul os protegidos e marcações de movimento (laranja) e desconexões (vermelho). Use o zoom (24 h, 6 h, 2 h, 1 h).
3. Clique na linha do tempo (ou use as setas, com Shift para saltos de 10 min) para reproduzir.
4. Controles: ±30 s, velocidade 0,5× a 8×, capturar quadro.
5. **Trechos do dia**: lista de segmentos com botão de download.
6. **Exportar MP4**: escolha início e fim (até 4 h por arquivo).
7. **Proteger trecho**: impede a exclusão automática e manual (use para ocorrências).
8. **Excluir trecho** (administrador): exige digitar `EXCLUIR`; trechos protegidos são mantidos.

### Política de gravação (administrador)

Em **Câmeras › 🎬 Gravação**: *Desligada* (só manual), *Contínua*, *Por movimento* (mantém só o que estiver perto de eventos, com segundos antes e depois) ou *Agendada* (intervalos por dia da semana, inclusive atravessando a meia-noite). Defina a **retenção em dias**.

Em **Gravações › Armazenamento**: uso do disco, espaço por câmera e limites (uso máximo, espaço livre mínimo, limite total). Ao atingir um limite, as gravações mais antigas não protegidas são removidas.

## Eventos

Filtre por câmera, tipo, gravidade, situação e período. Eventos de movimento mostram a imagem capturada e o link **Ver gravação**, que abre a gravação poucos segundos antes do evento. **Reconhecer** marca o evento como tratado.

## Câmeras (administrador)

- **Cadastrar câmera**: veja [CONFIGURACAO_CAMERAS.md](CONFIGURACAO_CAMERAS.md).
- **Descobrir**: procura câmeras ONVIF e portas RTSP na sub-rede e permite cadastrar com um clique.
- **Grupos**: crie grupos (ex.: Entrada, Estacionamento) com cores.
- Ações por câmera: reiniciar stream, detecção de movimento, gravação, informações ONVIF, editar e remover (exige digitar o nome).

## Usuários (administrador)

Criar (a senha temporária é exibida uma única vez), editar perfil, ativar/desativar, redefinir senha, desbloquear, desativar 2FA de quem perdeu o celular, permissões por câmera/grupo e **histórico de acessos**.

## Relatórios

Disponibilidade de cada câmera (percentual e minutos offline), desconexões, eventos de movimento, horas e tamanho gravados, eventos por dia e por tipo. Exportação em CSV (abre no Excel).

## Configurações (administrador)

- **Sistema**: CPU, memória, disco, streams, banda, serviços, verificação de atualizações e retenção de registros.
- **Notificações**: canais de e-mail, Telegram e webhook, filtros por tipo e gravidade, botão *Testar*, intervalos anti-excesso e histórico de envios.
- **Backup**: backup criptografado, exportação da configuração, backups automáticos e restauração. Veja [BACKUP.md](BACKUP.md).
- **Logs**: avisos e erros recentes da API e do worker.
- **Auditoria**: quem fez o quê, quando e de onde.

### Configurar Telegram

1. No Telegram, fale com **@BotFather**, envie `/newbot` e copie o token.
2. Adicione o bot ao grupo (ou inicie conversa com ele).
3. Obtenha o chat ID (ex.: acessando `https://api.telegram.org/bot<TOKEN>/getUpdates` após enviar uma mensagem).
4. Em **Configurações › Notificações › Novo canal**, escolha Telegram, informe token e chat ID e clique em **Testar**.

## Tema, idioma e acessibilidade

Alterne o tema claro/escuro no topo. Toda a interface pode ser usada por teclado (Tab, Enter, Esc e atalhos), possui link *Pular para o conteúdo*, rótulos para leitores de tela e respeita a preferência de redução de movimento do sistema.

## Aplicativo (PWA)

Com certificado HTTPS confiável, use "Instalar aplicativo" / "Adicionar à tela inicial" no navegador para abrir o Central Vision como aplicativo no computador ou celular.
