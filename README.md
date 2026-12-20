# Quadro de tarefas

Quadro semanal de tarefas, em pt-BR, com contas e grupos. No desenvolvimento roda só na própria máquina (`127.0.0.1`). Para publicar, há um pacote de deploy com Docker, HTTPS e backup (veja "Deploy").

- **Contas:** cada pessoa entra com Google e escolhe um nome de usuário. O sistema acrescenta um número, e o resultado (ex.: `ana_07`) é o nome pelo qual os outros a encontram.
- **Quadros:** cada conta tem o seu quadro pessoal. Um **grupo** tem um quadro compartilhado: quem criou convida pelo nome de usuário, e a pessoa aceita ou recusa.
- **Tempo real:** o que uma pessoa faz num quadro aparece para as outras sem recarregar. Se a conexão cair, o cabeçalho mostra "Reconectando…", e o quadro se acerta sozinho quando ela volta. Quem é removido de um grupo deixa de ver o quadro na hora.
- **Presença:** num grupo, as bolinhas no cabeçalho mostram quem mais está com o quadro aberto agora. No computador, você vê também o ponteiro da outra pessoa, com o nome, e um fantasma da tarefa que ela está arrastando, no horário de destino. No celular e no tablet, só as bolinhas: o toque nunca é transmitido.
- **Menu lateral:** fica fechado e abre pelo botão **Menu** do cabeçalho. Em cima, a seção **Quadros** tem um botão para cada quadro, além de "Novo grupo", "Pessoas do grupo" e os convites. Embaixo fica a conta: "Minha conta", "Contas" (admin) e "Sair". Quando há convite, o botão **Menu** mostra quantos.
- **Cabeçalho** numa linha só: o menu, o nome do quadro aberto, o calendário e as ações.
- **Deck** à esquerda com as tarefas ainda não agendadas. Ele pode ser **recolhido**: vira um ícone de caixa de entrada à esquerda do quadro, que ganha a largura. Soltar uma tarefa no ícone devolve a tarefa ao deck.
- **Quadro** à direita, com colunas de segunda a domingo da semana atual e 34 linhas de 30 minutos (`05:00 – 05:30` até `21:30 – 22:00`). No sábado e no domingo, a semana mostrada é a que termina.
- Arraste uma tarefa do deck para uma célula, entre células ou de volta para o deck. Cada horário tem uma tarefa só.
- Uma tarefa pode ter **duração**: uma faixa de 30 min ou várias seguidas no mesmo dia (ex.: 05:00 – 20:00).
  - Ela aparece como um cartão alto, que começa na célula do início.
  - Para mudar a duração, **puxe a borda de baixo** do cartão (de 30 em 30 min) ou use o campo **Até** do modal.
- Ao soltar sobre outra tarefa:
  - se as duas têm o mesmo tamanho, elas **trocam** de lugar;
  - se não, aparece o aviso de horário ocupado e nada muda.
- Também dá para agendar sem arrastar: no modal da tarefa, o campo **Quando** escolhe o dia, o horário e até quando vai. Horários ocupados aparecem desabilitados.
- Com dia e horário escolhidos, **Repetir também em** marca outros dias da semana. Ao salvar, cada dia marcado ganha uma **cópia independente** da tarefa, no mesmo horário e com a mesma duração. Um dia em que o horário já está ocupado aparece desabilitado.
- No cabeçalho, lado a lado, aparece o calendário brasileiro: mês, "Semana N de M", hoje e o próximo feriado.
- **Feriados** aparecem como **bolinhas** no topo e nos cabeçalhos dos dias: vermelha para feriado nacional, azul para ponto facultativo (Carnaval e Corpus Christi). Clicar numa bolinha abre o modal com os feriados.
- **Resetar quadro** devolve todas as tarefas ao deck, sem apagar nenhuma.
- Cada tarefa abre um modal com título, cor e um editor rico com títulos, listas, **checklist**, citação e desfazer/refazer.
- **Minha conta:** mostra quem está logado e permite **apagar a própria conta**. Os grupos que a pessoa criou passam para quem participa deles há mais tempo.
- **Contas** (só o admin, `_00`): lista as contas, desativa, reativa e apaga uma conta desativada. O admin não vê os quadros de ninguém.
- **Privacidade:** a página `/privacidade` abre sem login e diz o que é guardado, por quanto tempo e como falar com o responsável. O link fica no rodapé.

## Requisitos

- Node.js 24 ou mais novo (a API usa o `node:sqlite` embutido)
- npm 10 ou mais novo

## Como rodar

```sh
npm install
npm run dev
```

Abra <http://127.0.0.1:5173>. Use `127.0.0.1`, não `localhost`.

**O app exige login com Google** (veja abaixo). Sem ele configurado, a tela de entrada explica o que falta.

- A API Fastify sobe em `127.0.0.1:3001` e o Vite em `127.0.0.1:5173`, com proxy de `/api` para a API.
- Os dados ficam em `server/data/quadro.sqlite`, que é criado na primeira execução e fica fora do git.
- As portas e o caminho do banco podem ser trocados com um `.env` na raiz (veja o `.env.example`).

### Login com Google

1. No [Google Cloud Console](https://console.cloud.google.com), crie um projeto e configure a **tela de consentimento OAuth**.
   - Os escopos são só os padrão (`openid`, `email` e `profile`), que não exigem verificação do app.
   - Enquanto o app estiver em modo de teste, só entram as contas listadas como usuários de teste.
2. Em **Credenciais → Criar credenciais → ID do cliente OAuth**, escolha **Aplicativo da Web** e cadastre este URI de redirecionamento:
   ```
   http://127.0.0.1:5173/api/auth/google/callback
   ```
3. No `.env` da raiz, preencha:
   ```
   GOOGLE_CLIENT_ID=xxxx.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=xxxx
   QUADRO_ADMIN_EMAIL=seu-email@gmail.com
   ```
4. Rode `npm run dev`, abra <http://127.0.0.1:5173> e clique em **Entrar com Google**.

- **Quem entra com o `QUADRO_ADMIN_EMAIL`** recebe o número `00` (ex.: `ana_00`) e fica com as tarefas que já existiam no banco. Isso é decidido uma vez só, no primeiro acesso.
- **Qualquer conta Google pode entrar** e ganha um quadro pessoal vazio. Como o app só escuta em `127.0.0.1`, na prática são as contas usadas nesta máquina.
- **A agenda da Apple** continua sendo a do `.env` e só aparece para o admin.

### Em outra máquina

```sh
git clone https://github.com/milhioli/quadro-tarefas.git
cd quadro-tarefas
npm install
npx playwright install chromium   # só para o E2E; o ignore-scripts não baixa o navegador
npm test && npm run test:e2e      # confere que está tudo de pé
```

- **O `.env` não vai pelo git.** Recrie a partir do `.env.example`, com as chaves do login Google (e as da agenda da Apple, se for usar).
- **As tarefas também não vão pelo git.** Elas ficam em `server/data/quadro.sqlite`. Para levar as tarefas:
  1. Na máquina de origem, pare o `npm run dev`.
  2. Copie `quadro.sqlite` e também `quadro.sqlite-wal` e `quadro.sqlite-shm`, se existirem: parte dos dados pode estar no `-wal`.
  3. Na máquina nova, coloque os arquivos em `server/data/` antes de subir o servidor.
- As decisões do projeto estão em `docs/plano-original.md` (a base) e `docs/roteiro.md` (as fases e o andamento).
- Quem usa o Claude Code: o fluxo do `CLAUDE.md` depende de agentes e hooks que ficam na configuração do usuário (`~/.claude`), fora do repositório.

### Simular outra data (só em desenvolvimento)

Acrescente `?hoje=AAAA-MM-DD` à URL, por exemplo:

- `http://127.0.0.1:5173/?hoje=2026-11-18`: a semana de 16 a 22/11, com a Consciência Negra na sexta
- `http://127.0.0.1:5173/?hoje=2026-02-18`: a semana do Carnaval
- `http://127.0.0.1:5173/?hoje=2026-12-31`: a semana que atravessa o ano novo

## No celular

Em telas de até 768 px, o quadro com arraste dá lugar a uma **agenda por toque**. Três tags trocam a visualização, e a escolha fica salva no navegador:

- **Dia:** só os horários ocupados do dia escolhido nas abas Seg–Dom.
- **Dia completo:** as 34 faixas do dia. Tocar em "+ livre" abre "Nova tarefa" já com aquele horário.
- **Semana:** os sete dias em lista.

As tarefas sem horário ficam em "Sem horário", no fim. Para agendar ou mudar o horário, toque na tarefa e use o campo **Quando**. Quando outra pessoa muda o quadro, as tarefas deslizam até o lugar novo (sem animação se o celular pedir menos movimento).

**Como abrir no celular (no desenvolvimento):** o `npm run dev` só aceita conexões da própria máquina (`127.0.0.1`). Ele não tem HTTPS nem as proteções da rede, que só existem no pacote de deploy. Por isso, abrir pelo Wi-Fi continua proibido. Há duas formas:

- Numa janela estreita no computador, ou no modo dispositivo do DevTools.
- No celular Android ligado por cabo USB, com `adb reverse tcp:5173 tcp:5173`, abrindo `http://127.0.0.1:5173` no celular. Enquanto o `adb reverse` estiver ativo, os outros apps do celular também alcançam essa porta.

## Agenda da Apple (opcional)

O quadro pode mostrar os eventos da sua agenda do iCloud. Os dias com evento ganham **uma bolinha roxa**, e clicar nela lista os eventos do dia com o horário à direita.

A integração é **só leitura**: nada é criado nem alterado na sua agenda. De cada evento só saem título, início e fim. Descrição, local e participantes nunca saem do servidor. Os eventos ficam 5 minutos em memória e não vão para o banco.

### Como ligar

1. Em [account.apple.com](https://account.apple.com), vá em **Entrar e segurança → Senhas de app** e gere uma senha chamada **quadro-tarefas**. Não use a senha do Apple ID: ela é recusada.
2. No `.env` da raiz (veja o `.env.example`), preencha:
   ```
   ICLOUD_APPLE_ID=seu-email@icloud.com
   ICLOUD_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx
   ICLOUD_CALENDARS=Pessoal          # opcional: só estes calendários
   ```
3. Rode **`npm run dev:agenda`**. O `npm run dev` de sempre **não** liga a agenda, mesmo com as chaves no `.env`.

Se a senha for recusada, o topo mostra "A Apple recusou a senha de app" e o app espera 15 minutos antes de tentar de novo. Isso evita bloquear o seu Apple ID.

### Antes de ligar, saiba que

- **A senha de app não tem escopo.** Ela vale para todo o iCloud: e-mail (ler e enviar), contatos e agenda com escrita. O "somente leitura" é do código, não da senha. Para revogar, apague a senha "quadro-tarefas" em account.apple.com.
- **Ela fica em texto puro no `.env`.** Qualquer programa rodando com o seu usuário consegue ler o arquivo. Confira que a pasta do projeto não está sincronizada no OneDrive ou em outra nuvem.
- **Em rede corporativa com inspeção de TLS,** o proxy vê a credencial. Com `NODE_TLS_REJECT_UNAUTHORIZED=0` no ambiente, o app se recusa a ligar a agenda.
- **LGPD:** se a agenda tiver compromissos de trabalho que citem colegas ou associados, a exceção de uso particular da LGPD (art. 4º, I) pode não se aplicar. Prefira listar só os calendários pessoais em `ICLOUD_CALENDARS` e consulte o encarregado de dados antes de incluir os de trabalho.

## Testes

```sh
npm test            # Vitest: shared, server e web
npm run typecheck   # TypeScript nos três pacotes e no e2e
npm run test:e2e    # Playwright no navegador (desktop, celular e o build de produção)
```

- Os testes da API usam SQLite real em arquivo temporário.
- Os testes do frontend rodam no jsdom, com uma API fake em memória que aplica as mesmas regras de posição do servidor.
- O arraste, o layout de celular e as jornadas completas rodam no **Playwright**, na pasta `e2e/`:
  - antes da primeira vez, rode `npx playwright install chromium`;
  - o teste sobe o próprio servidor (`npm run dev:e2e`) nas portas 3101/5273, com um banco temporário, então dá para rodar com o seu `npm run dev` aberto;
  - esse servidor troca o Google por um login de teste que só aceita e-mails `@example.com`, e nunca liga a agenda. Cada teste entra com uma conta nova;
  - o projeto `producao` sobe um segundo servidor (`npm run dev:e2e:static`, porta 3201) com o build do web servido pelo próprio Fastify. É lá que a CSP estrita do HTML é exercida; cada execução refaz o build;
  - para ver o relatório, use `npx playwright show-report e2e/playwright-report`.

## Deploy

O pacote fica em `deploy/`: Caddy (TLS automático), o app em Docker e o Litestream (backup contínuo do SQLite). O passo a passo completo está em `docs/deploy.md`: como testar localmente em `https://localhost` e o checklist da VPS, do bucket e da restauração. O plano de incidente está em `docs/incidente.md`.

```sh
npm run build      # build do web (web/dist)
npm start          # servidor de produção (node --import tsx); exige NODE_ENV=production e APP_ORIGIN https
```

- O arquivo de ambiente do deploy fica fora do repositório (veja `deploy/.env.example`) e vai sempre por `--env-file`.
- No Google, o deploy usa um client OAuth próprio, com o redirect `https://<domínio>/api/auth/google/callback`. O teste local usa `https://localhost/api/auth/google/callback`.
- Em produção, o servidor recusa a agenda da Apple global. A agenda por pessoa é a Fase 4.
- Em produção, o servidor não lê o `.env` do repositório: a configuração vem só do ambiente do processo.

### Versão de casa (provisória)

Enquanto não há VPS nem domínio, o app pode rodar num Mac, no mesmo modo público, e ser acessado só pela rede privada do Tailscale (`https://quadro.<tailnet>.ts.net`), nunca pela internet aberta. O passo a passo está em `docs/casa.md`, e os modelos (ambiente, LaunchAgents e backup) estão em `deploy/casa/`.

## Estrutura

```
shared/   regras puras e validação (slots, dias, cores, schemas zod, movimentos, whitelist do conteúdo rico)
server/   API Fastify + SQLite (node:sqlite), guard de Host/Origin, login e sessão, rotas e repositórios;
          server/src/realtime/: o WebSocket do tempo real (/ws), o registro das conexões e o hub por quadro
web/      React + Vite: login, quadros e grupos, deck, quadro, calendário, modal da tarefa e editor TipTap
deploy/   Dockerfile, compose (Caddy, app e Litestream), Caddyfile e configs do Litestream;
          deploy/casa/: modelos da versão de casa (Mac + Tailscale)
```

## Segurança

No desenvolvimento, o app roda **só em `127.0.0.1`**. Publicado, ele roda **atrás do Caddy com HTTPS**, pelo pacote de `deploy/`.

- **Só loopback:** a API e o Vite escutam apenas em `127.0.0.1`, inclusive no deploy, onde o Node fica no mesmo namespace de rede do Caddy. Nunca exponha o `npm run dev` nem o Vite (Wi-Fi, túnel, outra interface).
- **Modo público:** só com `NODE_ENV=production` **e** `APP_ORIGIN` https. Ele recusa subir sem o login Google, o admin, o contato de privacidade e o responsável, e recusa a agenda global.
- **Limites:** há limites de tentativas de login e de contas novas (por IP, por conta Google e no total), de ações por pessoa, de grupos e de convites. Também há tetos de grupos, membros, tarefas e conteúdo, e um disjuntor de disco. Um convite recusado bloqueia o reconvite por 30 dias.
- **Retenção:** um job diário apaga sessões vencidas, a auditoria com mais de 180 dias, convites sem resposta, contas sem perfil, contas desativadas há 12 meses e contas sem uso há 24 meses. Os prazos estão na `/privacidade`.
- **Login:**
  - O login Google usa authorization code com PKCE, `state` e `nonce`, guardados no servidor por 10 minutos.
  - A assinatura do ID token é conferida pelas chaves do Google, e só entra e-mail verificado.
  - O endereço de volta sai do `APP_ORIGIN`, nunca do `Host` da requisição.
- **Sessão:**
  - O cookie é `HttpOnly` e `SameSite=Lax`, com um token aleatório de 256 bits. O banco guarda só o sha256 dele. No deploy, ele vira `__Host-quadro_session`, com `Secure`.
  - Apagar a conta exige uma sessão aberta há no máximo 10 minutos.
  - A sessão vence com 30 dias sem uso ou 90 dias no total. Conta desativada perde o acesso na hora.
  - Toda rota exige sessão, menos uma lista fechada que é conferida em teste.
- **Acesso aos quadros:** é decidido no servidor, pela lista de membros. A tarefa de um quadro que não é seu responde 404, igual a uma que não existe.
- **Tempo real (`/ws`):**
  - O WebSocket só entrega eventos. Toda mudança continua pela API, com as mesmas regras.
  - O upgrade confere o `Host` e a `Origin` exata **antes** de ler o cookie, e depois a sessão, os limites de taxa e os tetos de conexões (por sessão, por pessoa, por IP e no total).
  - É o único caminho de upgrade do servidor: qualquer outro responde 404.
  - A mensagem do cliente tem no máximo 256 bytes. Ela serve para assinar um quadro, com a mesma checagem de membro da API, ou para a presença (o ponteiro e o arraste).
  - Na presença, a identidade vem só da sessão: o servidor reconstrói o que repassa. A tarefa do arraste é conferida contra o quadro assinado, e cada socket e cada pessoa têm um limite de mensagens por segundo. A presença fica só na memória e nunca vai ao banco nem ao log.
  - Sair do grupo, ser removido, apagar o quadro, sair da conta, desativar e apagar a conta fecham as conexões na hora. A cada 30 s, o servidor também confere de novo a sessão e o vínculo com o quadro.
  - Um cliente que não lê é derrubado quando a fila de saída dele passa de 1 MiB, para não prender a memória do servidor.
  - O log do WebSocket guarda só o status e o código de fechamento: nunca IP, cookie, `Origin`, quadro ou headers.
- **Horário ocupado:** criar ou editar com `position` numa célula ocupada responde 409 dentro de uma transação, e nada é gravado. Só o arraste (`PUT /position`) troca as tarefas.
- **Guard da API:**
  - O `Host` é conferido por igualdade (contra DNS rebinding).
  - Um `Origin` estranho ou `null` recebe 403, e toda mutação precisa mandar o `Origin`.
  - No `127.0.0.1` o cookie não separa porta. Por isso o guard também é o que barra outros projetos locais.
  - Toda mutação exige o header `X-Quadro-Client: 1`, o que força preflight e bloqueia CSRF.
- **CORS:** está desligado no Vite e não existe na API.
- **Headers:** a API e o Vite respondem com `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` e CSP com `frame-ancestors 'none'`.
  - No deploy, o HTML recebe uma CSP estrita (`default-src 'self'`, sem nada inline, e o `connect-src` só com o WebSocket do próprio endereço, montado a partir do `APP_ORIGIN`), e toda resposta leva COOP e CORP `same-origin`.
  - O HSTS vem do Caddy.
- **Conteúdo rico:**
  - É gravado como JSON do ProseMirror validado por uma whitelist estrita de nós, marcas e atributos, com profundidade máxima de 32 e corpo de até 256 KiB.
  - Só é renderizado pelo próprio editor. Nenhum HTML é montado à mão.
  - Links e imagens não existem no editor.
- **Erros e log:** mensagens genéricas em pt-BR, sem stack trace. O log guarda só o método, o caminho sem a query e o status: nunca o corpo, os cookies, o `code` do Google ou o e-mail.
- **Dependências:** versões exatas, lockfile versionado e `ignore-scripts=true` no `.npmrc`.
- **Rede de saída:**
  - A única saída de rede é o `server/src/calendar/guardedFetch.ts`, com uma lista de hosts por provedor, sempre por HTTPS.
  - O login Google só fala com `accounts.google.com`, `oauth2.googleapis.com` e `www.googleapis.com`, sem seguir redirecionamentos.
  - A agenda (só com `npm run dev:agenda`) só fala com `caldav.icloud.com` e `pNN-caldav.icloud.com`.
  - A URL é validada em toda requisição e em cada redirecionamento, antes de o `Authorization` ser enviado.
  - Há limites de tempo e de tamanho.
  - O XML (`sax`) e o iCalendar (`ical.js`) são tratados como conteúdo não confiável: DOCTYPE é recusado e há limite de iterações em eventos recorrentes.
  - O log nunca registra a senha, os títulos nem as URLs do iCloud.
