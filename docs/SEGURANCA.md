# Segurança

## Controles implementados

| Requisito | Implementação |
|---|---|
| Senhas de usuários | argon2id (hash irreversível), política mínima (10+ caracteres, letras e números, sem nome de usuário, sem senhas comuns) |
| Credenciais das câmeras | AES-256-GCM com `ENCRYPTION_KEY` fora do banco; nunca enviadas ao navegador nem registradas em log |
| Credenciais padrão | Não existem: segredos e senha do admin gerados na instalação; troca obrigatória no primeiro acesso; a API recusa iniciar com valores de exemplo |
| HTTPS | Nginx com TLS 1.2/1.3, redirecionamento HTTP→HTTPS, HSTS |
| Sessões | JWT de acesso (15 min) em memória; refresh token opaco em cookie HttpOnly/Secure/SameSite=Strict com rotação e detecção de reuso; expiração por inatividade (12 h) e idade máxima (7 dias) |
| 2FA | TOTP (RFC 6238) opcional por usuário, segredo criptografado, proteção contra reutilização do código |
| Bloqueio | 5 falhas → 15 min; alertas de tentativas inválidas e de acesso suspeito (10 falhas por IP em 15 min) |
| Controle de acesso | Papéis (admin, operador, leitura) + permissões por câmera/grupo verificadas na API e na autorização de cada leitor de vídeo |
| Segregação | Não administradores não veem IPs, usuários e URLs das câmeras nem eventos de sistema |
| Validação | Zod em todas as entradas (tipos, formatos, tamanhos, hosts); mensagens de erro sem detalhes internos |
| SQL Injection | Consultas parametrizadas (Drizzle ORM) |
| XSS | React com escape automático, CSP restritiva (`script-src 'self'`), sem HTML dinâmico |
| CSRF | API autenticada por cabeçalho `Authorization`; refresh/logout exigem cookie SameSite=Strict, cabeçalho customizado e verificação de origem |
| SSRF | Webhooks: apenas HTTPS (por padrão), sem credenciais na URL, sem redirecionamentos, bloqueio de loopback/link-local/serviços internos |
| Rate limiting | API (Redis) e Nginx (login) |
| Auditoria | Logins, falhas, alterações de câmeras/usuários/permissões/configurações, exportações, visualização de gravações, backup/restauração |
| Rede | Apenas 443/80 e 8189 publicados; banco e Redis em rede Docker sem saída externa; RTSP interno |
| Streams | Tokens de vídeo de 5 min por câmera e ação; tokens de reprodução por intervalo; tokens retirados dos logs |
| Backup | AES-256-GCM + scrypt, senha exigida para restaurar, confirmação explícita |
| Contêineres | Processos sem root (API/worker `node`, MediaMTX uid 1000), imagens mínimas, `tini` como init |
| Cabeçalhos | `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy` |

## Recomendações de implantação

1. **Câmeras em VLAN isolada**, sem acesso à internet e acessíveis apenas pelo servidor.
2. **Troque as senhas padrão das câmeras** e desative serviços não usados (P2P/nuvem, Telnet, UPnP).
3. **Acesso remoto somente por VPN.** Se expor o Central Vision, use certificado válido e 2FA para todos.
4. Atualize o sistema e o firmware das câmeras regularmente.
5. Guarde o `.env` e a senha dos backups em cofre de senhas; restrinja o acesso SSH ao servidor.
6. Revise **Configurações › Auditoria** e os eventos *Acesso suspeito*.
7. Configure notificações para *Câmera desconectada*, *Falha de armazenamento* e *Acesso suspeito*.

## Rotação de segredos

| Segredo | Como rotacionar |
|---|---|
| `JWT_SECRET` | Altere e reinicie `api` e `worker`: todos precisarão entrar novamente |
| `MEDIAMTX_INTERNAL_PASSWORD`, `REDIS_PASSWORD` | Altere e `docker compose up -d` |
| `POSTGRES_PASSWORD` | Altere no banco (`ALTER USER central_vision PASSWORD '…'`) e no `.env`, depois reinicie |
| `ENCRYPTION_KEY` | Gere backup pela interface, instale com a nova chave e restaure o backup (os segredos são recriptografados) |

## Relato de vulnerabilidades

Reporte problemas de segurança diretamente ao responsável pelo sistema, sem divulgação pública, com passos para reprodução.
