# Backup e restauração

## O que proteger

| Item | Onde fica | Como proteger |
|---|---|---|
| **Configuração** (câmeras, senhas, usuários, permissões, políticas, notificações, PTZ, ajustes) | PostgreSQL | Backup criptografado pela interface ou automático |
| **Segredos** (`ENCRYPTION_KEY`, `JWT_SECRET`, senhas internas) | `.env` | Cópia manual em cofre de senhas |
| **Gravações** | Volume `recordings` ou `RECORDINGS_STORAGE` | Snapshot/replicação do disco ou NAS |
| Eventos e auditoria | PostgreSQL | `scripts/backup-full.sh` (dump completo) |

> Sem a `ENCRYPTION_KEY` do `.env`, as senhas das câmeras gravadas no banco não podem ser lidas. Os backups feitos pela interface não dependem dela (usam a senha informada), mas os automáticos usam `BACKUP_PASSPHRASE` ou, se vazia, a `ENCRYPTION_KEY`.

## Backup pela interface

**Configurações › Backup › Backup completo**: informe uma senha (mínimo 10 caracteres) e baixe o arquivo `.cvbackup`.

- Conteúdo: toda a configuração, inclusive senhas das câmeras e hashes das senhas dos usuários.
- Criptografia: AES-256-GCM com chave derivada da senha por scrypt. O arquivo é inútil sem a senha.
- **Exportar configuração (sem senhas)** gera um JSON legível para conferência ou documentação; não serve para restaurar.

## Backups automáticos

O worker gera um backup às 03h todos os dias no volume `backups` e mantém os 14 mais recentes. Defina `BACKUP_PASSPHRASE` no `.env` para usar uma senha própria. Eles aparecem em **Configurações › Backup** para baixar ou restaurar.

Copie-os para fora do servidor regularmente:

```bash
docker compose cp api:/backups ./backups-copia
```

## Restauração

**Configurações › Backup › Restaurar backup** (arquivo enviado) ou **Restaurar** em um backup automático. Digite `RESTAURAR` para confirmar.

- A configuração atual é substituída pela do backup em uma única transação (falhas não deixam o sistema pela metade).
- Câmeras são identificadas pelo mesmo id: **as gravações existentes continuam associadas**.
- Todas as sessões são encerradas; entre com um usuário do backup.
- O backup precisa conter ao menos um administrador ativo.

### Restaurar em um servidor novo

1. Instale o Central Vision (`bash scripts/install.sh`).
2. Entre com o administrador inicial.
3. Restaure o arquivo `.cvbackup` com a senha.
4. Se for usar as gravações antigas, monte o mesmo armazenamento em `RECORDINGS_STORAGE` antes de subir os serviços: o índice é reconstruído automaticamente a partir dos arquivos.

## Backup completo pelo terminal

Para cópia integral do banco (inclui eventos e auditoria) e dos volumes:

```bash
bash scripts/backup-full.sh                 # cria ./backups-full/AAAAMMDD-HHMMSS/
bash scripts/backup-full.sh --with-recordings
bash scripts/restore-full.sh ./backups-full/20260916-030000
```

`backup-full.sh` gera `database.sql.gz` (pg_dump), `env.backup` (cópia do `.env`, **proteja este arquivo**) e opcionalmente `recordings.tar`. `restore-full.sh` para os serviços, recria o banco a partir do dump e sobe tudo novamente.

## Recomendações

- Teste a restauração periodicamente em uma máquina de homologação.
- Guarde a senha dos backups separada dos arquivos.
- Siga a regra 3-2-1: 3 cópias, 2 mídias diferentes, 1 fora do local.
