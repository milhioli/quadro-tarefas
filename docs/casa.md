# Versão de casa (Mac + Tailscale)

Como rodar o Quadro de tarefas no seu Mac para você e sua noiva usarem, sem custo, enquanto não há VPS nem domínio. A decisão está em `docs/roteiro.md` ("Andamento", 19/12/2026). A publicação em VPS (Fase 2b, `docs/deploy.md`) continua sendo o destino; isto é provisório.

```
celular ou notebook (app Tailscale) ──HTTPS──▶ tailscale serve (no Mac, porta 443, certificado *.ts.net)
                                                 └─▶ Node em 127.0.0.1:3002 (modo público)
                                                       └─ ~/.quadro/data/quadro.sqlite
```

- **É o mesmo modo público do deploy.** Ele liga com `NODE_ENV=production` e `APP_ORIGIN` https, e traz:
  - o guard só com o Host e o Origin do `APP_ORIGIN`;
  - os cookies `__Host-`;
  - o `trustProxy` em `127.0.0.1`;
  - o `web/dist` servido pelo Fastify com a CSP estrita;
  - os limites e a retenção.

  O `tailscale serve` faz o papel do Caddy: tem o certificado e repassa para o Node.
- **Só a rede privada (tailnet) alcança o app.** Na internet aberta o endereço não existe. **Nunca use `tailscale funnel`**, que publicaria o app.
- **Sem HSTS:** quem o põe é o Caddy, que aqui não existe. Como só a tailnet chega ao app, isso é aceitável.
- **O Mac precisa estar ligado e acordado.** Desligado, o app some; os dados ficam guardados e ele volta sozinho.
- **Tudo fica em `~/.quadro/`, fora do repositório.** Agentes nunca leem, copiam nem abrem nada dessa pasta, que guarda o ambiente com o segredo do Google, o banco com contas reais e os backups.

| Caminho | O que é |
|---|---|
| `~/.quadro/app/` | Um `git worktree` destacado deste repositório: o código que roda. Seu trabalho de dev (build, banco de dev, `.env`) não mexe nele. |
| `~/.quadro/casa.env` | O ambiente (`chmod 600`), a partir de `deploy/casa/casa.env.example`. |
| `~/.quadro/data/quadro.sqlite` | O banco real (com o `-wal` e o `-shm` ao lado). |
| `~/.quadro/backups/` | Os backups diários e a cópia original que veio do Windows. |
| `~/.quadro/logs/` | `app.log` (só método, caminho e status) e `backup.log`. |

| Modelo no repositório | Para quê |
|---|---|
| `deploy/casa/casa.env.example` | As chaves do `casa.env`, comentadas. |
| `deploy/casa/local.quadro.casa.plist.example` | LaunchAgent do servidor: sobe no login, reinicia se cair e segura o Mac acordado na tomada (`caffeinate -s`). |
| `deploy/casa/local.quadro.backup.plist.example` | LaunchAgent do backup, todo dia às 3h30. |
| `deploy/casa/backup.sh` | Backup online do SQLite, conferido com `integrity_check`. Guarda 30 dias. |

A porta é a 3002, para o `npm run dev` (3001) e o E2E (3101, 5273 e 3201) continuarem rodando ao lado.

## Configuração (uma vez)

### 1. Tailscale
1. Instale o Tailscale no Mac e entre com a sua conta. Se o comando `tailscale` não existir no terminal, use o caminho completo `/Applications/Tailscale.app/Contents/MacOS/Tailscale`.
2. No painel (login.tailscale.com):
   - **DNS:** ligue o MagicDNS e o **HTTPS Certificates**. Anote o nome da tailnet (`<tailnet>.ts.net`).
   - **Machines, no Mac:**
     - renomeie a máquina para `quadro`, e o endereço fica `https://quadro.<tailnet>.ts.net`. O HTTPS publica esse nome nos logs públicos de certificados (Certificate Transparency), por isso ele é neutro;
     - use **Disable key expiry**, senão o Mac sai da rede em 180 dias.
   - **Users:** convide sua noiva. Ela instala o app Tailscale no celular (e no notebook, se quiser) e entra com a conta dela.
   - **Access controls:** a conta dela alcança só a porta 443 do Mac. Troque a política padrão (todo mundo alcança tudo) por algo assim, com os e-mails de vocês e o IP `100.x` do Mac, que aparece em Machines:
     ```json
     {
       "hosts": { "quadro": "100.x.y.z" },
       "grants": [
         { "src": ["seu-email@exemplo.com"], "dst": ["*"], "ip": ["*"] },
         { "src": ["email-dela@exemplo.com"], "dst": ["quadro"], "ip": ["tcp:443"] }
       ]
     }
     ```
     O editor do painel valida a sintaxe ao salvar. Confira lá se o formato atual ainda é esse.

### 2. Google
No mesmo projeto do Google Cloud que você já usa:
1. **Credentials, Create OAuth client ID, Web application.** Dê o nome "Quadro casa" e cadastre só o redirect `https://quadro.<tailnet>.ts.net/api/auth/google/callback`. O Google tem que aceitar o domínio `.ts.net`; se recusar, pare e replaneje.
2. **Tela de consentimento** em **Testing**, com vocês dois como usuários de teste. Só eles conseguem entrar.

O `sub` do Google é o mesmo em qualquer client, então as contas que vieram do Windows são reconhecidas pelo client novo.

### 3. O banco do Windows
1. **Na máquina Windows**, pare o servidor e copie o banco com `VACUUM INTO`, abrindo-o só para leitura. É o mesmo método da 2a. Copiar só o `.sqlite` perderia o que ainda está no `-wal`. No PowerShell:
   ```powershell
   node -e "const { DatabaseSync } = require('node:sqlite'); const [src, dest] = process.argv.slice(1); new DatabaseSync(src, { readOnly: true }).prepare('VACUUM INTO ?').run(dest)" "C:\caminho\do\quadro.sqlite" "$env:USERPROFILE\Desktop\quadro-copia.sqlite"
   ```
   O banco é o do `DB_PATH` do `.env` daquela máquina.
2. **Traga a cópia** pelo Taildrop (o Windows entra na sua tailnet e envia o arquivo para o Mac) ou por um pendrive. **Nunca por e-mail nem por nuvem.** Depois apague a cópia do Windows e do pendrive.
3. **No Mac:**
   ```sh
   mkdir -p ~/.quadro/data ~/.quadro/backups ~/.quadro/logs
   chmod 700 ~/.quadro
   mv ~/Downloads/quadro-copia.sqlite ~/.quadro/data/quadro.sqlite
   cp ~/.quadro/data/quadro.sqlite ~/.quadro/backups/quadro-windows-original.sqlite
   chmod 600 ~/.quadro/data/quadro.sqlite ~/.quadro/backups/quadro-windows-original.sqlite
   sqlite3 ~/.quadro/data/quadro.sqlite "PRAGMA integrity_check"
   ```
   O último comando precisa responder `ok`. As migrações que faltarem rodam na primeira subida.
4. **Daqui em diante o Mac é a fonte da verdade.** Não volte a usar o banco do Windows, para as duas cópias não divergirem.

### 4. O app
1. **O código** (depois do commit desta etapa na `main`):
   ```sh
   git -C ~/Documents/projects/quadro-tarefas worktree add --detach ~/.quadro/app main
   cd ~/.quadro/app && npm ci && npm run build
   ```
2. **O ambiente:**
   ```sh
   cp ~/.quadro/app/deploy/casa/casa.env.example ~/.quadro/casa.env
   chmod 600 ~/.quadro/casa.env
   ```
   Preencha o `APP_ORIGIN` com o endereço da tailnet, o `DB_PATH` com o caminho absoluto, o client "Quadro casa", o `QUADRO_ADMIN_EMAIL` (o mesmo e-mail do admin `_00`), o contato e o responsável.
3. **Os LaunchAgents.** Confira antes que o `node --version` dá 24 ou mais.
   ```sh
   sed -e "s|__NODE__|$(which node)|" -e "s|__HOME__|$HOME|g" ~/.quadro/app/deploy/casa/local.quadro.casa.plist.example > ~/Library/LaunchAgents/local.quadro.casa.plist
   sed -e "s|__HOME__|$HOME|g" ~/.quadro/app/deploy/casa/local.quadro.backup.plist.example > ~/Library/LaunchAgents/local.quadro.backup.plist
   plutil -lint ~/Library/LaunchAgents/local.quadro.casa.plist ~/Library/LaunchAgents/local.quadro.backup.plist
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.quadro.casa.plist
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.quadro.backup.plist
   ```
   - O macOS pode avisar "Itens de segundo plano adicionados", e isso é normal.
   - Se o `node` mudar de caminho (atualização pelo nvm, por exemplo), gere o plist de novo.
4. **Confira se o servidor subiu:**
   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: quadro.<tailnet>.ts.net' http://127.0.0.1:3002/api/health
   ```
   - O esperado é `200`.
   - Se der outro código, veja o fim do `~/.quadro/logs/app.log`. Ele diz o que falta no `casa.env`, mas nunca mostra os valores.
5. **Publique na tailnet** (nunca com `funnel`):
   ```sh
   tailscale serve --bg --https=443 http://127.0.0.1:3002
   tailscale serve status
   ```

### 5. Energia
- O `caffeinate -s` do LaunchAgent impede o repouso só com o Mac na tomada.
- Em Ajustes do Sistema, Bateria (ou Energia), ligue "Impedir repouso automático no adaptador de energia quando a tela estiver desligada".
- Um notebook com a tampa fechada dorme, a menos que esteja ligado a um monitor externo.
- Depois de reiniciar, o app volta quando você faz login (com o FileVault, o login é obrigatório de qualquer jeito).

## Verificação (teste humano)
Siga na ordem e pare no primeiro item que falhar.
1. **O Tailscale mantém o Host.** Do Mac ou do celular, `curl -sI https://quadro.<tailnet>.ts.net/api/info` responde `200`, com `content-security-policy`, `cross-origin-opener-policy` e `cross-origin-resource-policy`. Um `403` quer dizer que o `tailscale serve` não repassa o Host do navegador: pare e replaneje.
2. **O Google aceitou o redirect `.ts.net`** (passo 2 da configuração).
3. **O seu login.** Você cai direto no quadro como `_00`, com as tarefas do Windows. Se aparecer a tela de primeiro acesso, **não preencha**: a conta não foi reconhecida. Pare e replaneje.
4. **O login dela, pelo celular com o Tailscale ligado.** Se a conta dela veio do Windows, ela cai no próprio quadro; senão, faz o primeiro acesso. Montem um grupo (convite e aceite) e arrastem uma tarefa.
5. **Com o Tailscale desligado no celular**, o endereço não abre.
6. **No DevTools do navegador:**
   - o cookie se chama `__Host-quadro_session`;
   - o console não mostra violação de CSP, nem com o editor aberto.
7. **Backup:**
   - rode `launchctl kickstart gui/$(id -u)/local.quadro.backup`;
   - o `~/.quadro/logs/backup.log` termina com `backup: ok`, e o arquivo do dia aparece em `~/.quadro/backups/`;
   - restaure numa pasta temporária (ver "Restaurar") e confira o `integrity_check`.
8. **Reinício:** depois de reiniciar o Mac e fazer login, o app volta sozinho.
9. **Contas de teste:** em "Contas" (admin), desative e apague as contas de teste que vieram do Windows e que vocês não usam.

Registre o resultado na seção "Andamento" do `docs/roteiro.md`.

## No dia a dia

### Atualizar o app
```sh
sh ~/.quadro/app/deploy/casa/backup.sh
cd ~/.quadro/app && git checkout --detach main && npm ci && npm run build
launchctl kickstart -k gui/$(id -u)/local.quadro.casa
```
As migrações novas rodam na subida. Por isso o backup vem antes.

### Restaurar um backup
```sh
launchctl bootout gui/$(id -u)/local.quadro.casa
mkdir -p ~/.quadro/data/antes-de-restaurar
mv ~/.quadro/data/quadro.sqlite* ~/.quadro/data/antes-de-restaurar/
cp ~/.quadro/backups/quadro-AAAA-MM-DD.sqlite ~/.quadro/data/quadro.sqlite
chmod 600 ~/.quadro/data/quadro.sqlite
sqlite3 ~/.quadro/data/quadro.sqlite "PRAGMA integrity_check"
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.quadro.casa.plist
```
O `-wal` e o `-shm` antigos saem junto com o banco. Um `-wal` de outro banco aplicado sobre o restaurado corromperia os dados.

Para só conferir um backup sem mexer no app, copie-o para uma pasta temporária e rode o `integrity_check` na cópia.

### Outras situações
- **O Mac ficou desligado:** o app volta sozinho no login, sem perda. O que vocês fizeram até a última gravação está no banco.
- **Log:** o `app.log` cresce devagar. Para zerar: `: > ~/.quadro/logs/app.log`.
- **Parar tudo:**
  ```sh
  launchctl bootout gui/$(id -u)/local.quadro.casa
  launchctl bootout gui/$(id -u)/local.quadro.backup
  tailscale serve reset
  ```

## Regras
- **Nunca `tailscale funnel`, nem abrir porta no roteador.** Ir para a internet aberta é a publicação da 2b, com o checklist dela.
- **Agentes nunca leem `~/.quadro/`:** nem o `casa.env`, nem o banco, nem os backups, nem os logs. Eles também não sobem nem param os LaunchAgents.
- **O client "Quadro casa"** fica em Testing, só com vocês dois.

## Depois: a VPS
Na publicação da 2b (`docs/deploy.md`):
- o banco vai daqui do mesmo jeito: um backup do `backup.sh`, restaurado no volume `dados`;
- o texto de "Onde ficam" na `/privacidade` (`web/src/components/privacy/PrivacyPage.tsx`) volta a ser o do provedor e do país da VPS;
- o client do Google passa a ser o de produção.
