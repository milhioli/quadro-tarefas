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
| `~/.quadro/backups/` | Os backups diários e as cópias manuais. |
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
   - **Users:** convide sua noiva ("Invite users", com o e-mail dela). Ela instala o app Tailscale no celular (e no notebook, se quiser), entra com a conta dela e aceita o convite. **Faça isto antes da política abaixo:** depois que ela entrar, a página Users mostra o login exato dela.
   - **Access controls:** a conta dela alcança só a porta 443 do Mac.
     1. Descubra os três valores:
        - o seu login é o que aparece em Users (`voce@github` se você entrou pelo GitHub, `voce@gmail.com` se entrou pelo Google);
        - o login dela também aparece em Users;
        - o IP `100.x` do Mac sai do `tailscale ip -4` ou da página Machines.
     2. Abra o editor em JSON (o arquivo aceita comentários com `//`).
     3. **Apague a regra que libera tudo para todos.** Na política padrão ela aparece como `{"src": ["*"], "dst": ["*"], "ip": ["*"]}` dentro de `grants`, ou como `{"action": "accept", "src": ["*"], "dst": ["*:*"]}` dentro de `acls`. As regras se somam: se essa ficar, a restrição não vale nada.
     4. Se existir um `nodeAttrs` que dá o atributo `funnel`, apague-o também. Assim nem por engano o app vai para a internet.
     5. Ponha no lugar (as outras seções, como `ssh`, podem ficar):
        ```jsonc
        {
          "hosts": {
            // O Mac (tailscale ip -4).
            "quadro": "100.x.y.z"
          },
          "grants": [
            // Você: tudo, entre todos os seus aparelhos.
            { "src": ["SEU-LOGIN"], "dst": ["*"], "ip": ["*"] },
            // Ela: só o app, na porta 443 do Mac.
            { "src": ["LOGIN-DELA"], "dst": ["quadro"], "ip": ["tcp:443"] }
          ],
          // Conferidos a cada vez que se salva: o painel recusa uma política que os quebre.
          "tests": [
            { "src": "LOGIN-DELA", "accept": ["quadro:443"], "deny": ["quadro:22", "quadro:5173"] }
          ]
        }
        ```
     6. Salve (o editor valida a sintaxe) e use "Preview rules" com o usuário dela: o único destino precisa ser `quadro:443`.

### 2. Google
No mesmo projeto do Google Cloud que você já usa:
1. **Credentials, Create OAuth client ID, Web application.** Dê o nome "Quadro casa" e cadastre só o redirect `https://quadro.<tailnet>.ts.net/api/auth/google/callback`.
   - Troque `<tailnet>` pelo nome da sua tailnet: no painel do Tailscale, DNS, "Tailnet name" (algo como `tail1a2b3c.ts.net`). O resto da URL fica exatamente assim.
   - O redirect precisa bater caractere por caractere com o `APP_ORIGIN` + `/api/auth/google/callback`. Se for renomear a tailnet ou a máquina, faça isso **antes** de cadastrar.
   - O Google tem que aceitar o domínio `.ts.net`. Se recusar, pare e replaneje.
2. **Tela de consentimento** em **Testing**, com vocês dois como usuários de teste. Só eles conseguem entrar.

### 3. O banco (novo)
O banco começa vazio. Não há nada a copiar: o servidor cria o arquivo e roda as migrações na primeira subida. Basta criar as pastas:
```sh
mkdir -p ~/.quadro/data ~/.quadro/backups ~/.quadro/logs
chmod 700 ~/.quadro
```
O LaunchAgent sobe o servidor com `umask 077`, então o banco já nasce legível só por você.

### 4. O app
1. **O código** (já feito em 19/12/2026, na `main`; um agente pode fazer isto a seu pedido, porque é só código):
   ```sh
   git -C ~/Documents/projects/quadro-tarefas worktree add --detach ~/.quadro/app main
   cd ~/.quadro/app && npm ci && npm run build
   ```
2. **O ambiente:**
   ```sh
   cp ~/.quadro/app/deploy/casa/casa.env.example ~/.quadro/casa.env
   chmod 600 ~/.quadro/casa.env
   ```
   Preencha:
   - o `APP_ORIGIN` com o endereço da tailnet;
   - o `DB_PATH` com o caminho absoluto;
   - o client "Quadro casa";
   - o `QUADRO_ADMIN_EMAIL`: o seu e-mail Google, que vira o admin `_00` no primeiro acesso;
   - o contato e o responsável.
3. **Os LaunchAgents.** São o jeito do macOS de manter um programa rodando sem uma janela de terminal aberta. Cada um é um arquivo `.plist` em `~/Library/LaunchAgents/` que diz ao `launchd` o que rodar e quando:
   - `local.quadro.casa` sobe o servidor quando você faz login, reinicia se ele cair e segura o Mac acordado na tomada;
   - `local.quadro.backup` roda o `backup.sh` todo dia às 3h30.

   Só instale depois que o `casa.env` estiver preenchido. Sem ele, o servidor não sobe e o `launchd` fica tentando de novo a cada 30 segundos. Confira antes que o `node --version` dá 24 ou mais.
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
3. **O seu login (primeiro).** Aparece a tela de primeiro acesso. Escolha o nome de usuário, e o handle sai `<nome>_00`, porque o seu e-mail é o `QUADRO_ADMIN_EMAIL`. O menu mostra "Contas". Se o handle não terminar em `_00`, pare: o e-mail do `casa.env` não bate com o da conta Google.
4. **O login dela, pelo celular com o Tailscale ligado.** Ela faz o primeiro acesso e recebe o próprio número. Montem um grupo (convite e aceite) e arrastem uma tarefa.
5. **Com o Tailscale desligado no celular**, o endereço não abre.
6. **No DevTools do navegador:**
   - o cookie se chama `__Host-quadro_session`;
   - o console não mostra violação de CSP, nem com o editor aberto.
7. **Backup:**
   - rode `launchctl kickstart gui/$(id -u)/local.quadro.backup`;
   - o `~/.quadro/logs/backup.log` termina com `backup: ok`, e o arquivo do dia aparece em `~/.quadro/backups/`;
   - restaure numa pasta temporária (ver "Restaurar") e confira o `integrity_check`.
8. **Reinício:** depois de reiniciar o Mac e fazer login, o app volta sozinho.

### Tempo real (desde a Fase 3a)
Com as duas contas no mesmo grupo, uma no Mac e a outra no celular (ou numa janela anônima):
1. **Sem recarregar.** Numa conta, crie, edite, arraste, redimensione e apague uma tarefa, e use o "Resetar quadro". A outra vê cada mudança sem recarregar a página.
2. **Animação no celular.** No celular, a tarefa desliza até o lugar novo, e a tarefa nova entra com um fade. Se o celular estiver com "Reduzir movimento" ligado, a mudança aparece sem animação.
3. **Queda de rede.** Desligue o Wi-Fi do celular por uns 10 s, faça uma mudança no Mac nesse meio-tempo e religue o Wi-Fi.
   - "Reconectando…" aparece no cabeçalho e some sozinho.
   - A mudança feita durante a queda aparece, e o quadro fica igual ao do Mac.
4. **Remoção.** Com a conta que criou o grupo, remova a outra em "Pessoas do grupo". O grupo some do menu dela na hora, e ela volta para o "Meu quadro".
   - Depois, convide de novo, se quiserem continuar no grupo: a remoção pelo dono não bloqueia o reconvite.
   - Não teste com a outra pessoa **saindo** do grupo. Sair bloqueia o reconvite pelo mesmo dono por 30 dias.
5. **A conexão no DevTools** (Network > WS):
   - `wss://quadro.<tailnet>.ts.net/ws` fica aberta, e as mensagens chegam na aba Messages;
   - o status pode aparecer como 101 ou, se a conexão for por HTTP/2, como 200. Os dois estão certos;
   - o console não mostra violação de CSP.

### Presença (desde a Fase 3b.1)
Com as duas contas no mesmo grupo, uma no Mac e a outra no celular ou noutro computador:
1. **As bolinhas.** Com as duas no grupo, cada uma vê no cabeçalho a bolinha da outra, com a inicial e a cor. Passando o mouse, aparecem o nome e o handle. No "Meu quadro", não aparece bolinha nenhuma.
2. **Saída.** Quando uma fecha a aba ou troca de quadro, a bolinha dela some da outra em menos de um segundo.
3. **O ponteiro** (os dois no computador). Mova o mouse sobre o quadro num deles. No outro, a seta aparece com o nome e anda sem travar. Tirando o mouse do quadro, a seta some.
4. **O fantasma** (os dois no computador). Arraste uma tarefa sem soltar. O outro vê um cartão translúcido no horário de destino, com o nome de quem arrasta. Ao soltar, o fantasma some e a tarefa aparece no lugar.
5. **No celular, só as bolinhas.** O celular mostra a bolinha de quem está no computador e nunca mostra seta nem fantasma. Mexer no celular não faz aparecer nada no computador.
   - Deitado, o celular mostra o quadro da semana, mas arrastar uma tarefa nele também não faz aparecer fantasma no computador: só a tarefa no lugar novo, depois de soltar.
6. **A `/privacidade`** fala da presença em "O que coletamos", "Quem vê" e nos prazos.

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
