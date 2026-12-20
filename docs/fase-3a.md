<!-- Plano aprovado da Fase 3a (19/12/2026). O andamento fica em docs/roteiro.md. -->
# Plano — Fase 3a: sincronização em tempo real

## Contexto
- **O que muda para quem usa:** hoje, o que uma pessoa faz num quadro de grupo só aparece para a outra depois de recarregar a página. Com a 3a, aparece na hora, no desktop e no celular (no celular, com animação). A conexão volta sozinha, e quem é removido de um quadro deixa de vê-lo na hora.
- **De onde vem:** é a primeira metade da Fase 3 do `docs/roteiro.md`, dividida em 19/12/2026. A 3b (cursor, fantasma do arraste e quem está online e, desde 20/12/2026, a grade de horários por quadro, replicar a tarefa na semana, a semana de segunda a domingo, a troca de dia pelo gesto no celular e ver as tarefas de outros quadros em fantasma) vem depois.
- **Desenho do roteiro, que continua valendo:**
  - o WebSocket em `/ws` **só entrega eventos do servidor**; toda mutação continua por HTTP;
  - o banco é a fonte da verdade, e cada quadro tem um `version`;
  - o cliente aplica o evento `local + 1` e refaz o GET em qualquer outra diferença, e também ao reconectar;
  - sem CRDT.
- **Onde roda:** no dev (atrás do proxy do Vite), no E2E (`desktop`, `mobile` e `producao`), na versão de casa (atrás do `tailscale serve`) e depois na VPS (atrás do Caddy).
- **Pré-requisito:** a leva do menu lateral e do deck recolhível (`Sidebar`, `MenuButton`, `icons`), que está no andamento, precisa estar validada e commitada antes do passo 0. As duas levas mexem no `Shell` e no `App`, e não devem se misturar no mesmo commit.
- **Revisão de segurança:** o `cybersecurity-reviewer` avaliou o rascunho (19/12/2026) e aprovou com ressalvas: 2 bloqueantes, 9 recomendados, 6 opcionais e 8 contradições. Todos estão incorporados abaixo, salvo o O5, que foi descartado. A seção final mostra onde cada um entrou.

## Decisões de desenho
1. **`ws` puro, sem `@fastify/websocket`.** Isso muda o que o roteiro previa.
   - **Por que:** o `ws` 8.x não tem dependências, e o plugin traria o `duplexify` e as dependências dele.
   - Com `noServer: true` e o evento `upgrade` do `app.server`, a ordem das checagens fica explícita: a `Origin` vem antes do cookie. É o mesmo motivo que levou a 2b a trocar `@fastify/static` e `@fastify/rate-limit` por código próprio.
   - **Reuso:** as checagens usam as funções que já existem:
     - `isAllowedHost` e `isAllowedOrigin` (`server/src/http/guard.ts`);
     - o `parseCookie` do `@fastify/cookie`;
     - o limitador (`server/src/http/rateLimit.ts`);
     - o resolvedor de sessão (item 3).
   - **O que se perde fora do pipeline do Fastify, e como se compensa:**
     - a proteção contra crash → R1;
     - a ordem de fechamento → R2;
     - a auditoria das rotas → R7;
     - o `request.ip` → R4.
   - **Política de versão (R6), decidida no passo 4, que é o primeiro a usar o pacote:**
     - **regra:** a versão mais nova com pelo menos 14 dias de publicação, a mesma régua das imagens Docker. Hoje seria a 8.23.1, de 27/11, que já tem a correção da 8.23.0;
     - **exceção:** se as notas da 8.23.2 em diante trouxerem correção de segurança, fica a mais nova, depois de ler por inteiro o diff do pacote publicado contra a escolhida pela regra;
     - **CVEs:** conferir pelos avisos GHSA;
     - **checagens:** `npm audit` e `npm audit signatures`;
     - **opcionais nativos:** nunca instalar `bufferutil` nem `utf-8-validate`. O lockfile tem de sair sem os dois;
     - **tipos:** o `@types/ws` entra só para desenvolvimento, com a mesma régua;
     - **registro:** o andamento guarda o `npm view ws time`, e o `ws` entra na lista do CLAUDE.md de dependências que tocam conteúdo externo.
2. **O `version` passa a contar só mudanças nas tarefas.**
   - Saem o `version = version + 1` do SQL do `rename` (`boardRepository.ts`) e os `bump` do `accept`, `leave`, `removeMember` e `deleteAccount`. Com isso, cada mutação de tarefa vale exatamente +1.
   - Mudanças de membros, de nome ou de dono viram `members.changed`, sem versão. No cliente, ele só invalida as consultas de membros e de quadros.
3. **Sessão:**
   - **Resolvedor único:** a lógica do primeiro hook de `registerSession` (`server/src/auth/session.ts`) sai para `resolveSessionUser(token)`. Ela resolve a sessão, confere a conta ativa, recusa `dev:` fora do e2eEntry e renova o último acesso.
     - O hook HTTP e o upgrade usam a mesma função.
     - Reconectar conta como uso da sessão.
   - **Leitura sem renovar:** o `sessionRepository` ganha `isValid(tokenHash, now)`, que só lê.
     - Ele confere o `expires_at`, o `created_at` + 90 dias, a conta ativa, o perfil e o `dev:`.
     - Serve à revalidação. Uma aba esquecida aberta não estende a sessão.
4. **`clientIp(req, behindProxy)` (R4):**
   - **Quando confia no `X-Forwarded-For`:** só com `behindProxy` ligado e o `remoteAddress` em `127.0.0.1` ou no mesmo endereço mapeado em IPv6, pelo `IPV4_MAPPED` de `rateLimit.ts` (o literal `'::'` é proibido).
   - **Como lê:** percorre o `X-Forwarded-For` da direita para a esquerda, pulando `127.0.0.1`.
   - **O que ignora:** `X-Real-IP`, `Forwarded` e os `Tailscale-*`.
   - **Uso:** só no `ipRateKey`.
   - **Teste de paridade:** os mesmos casos contra o `request.ip` de um `buildApp({behindProxy: true})`.
5. **A versão do quadro vai no header `X-Quadro-Board-Version`.**
   - **Onde:** só nas respostas 2xx do GET da lista e das 5 mutações de tarefa (POST, PATCH, DELETE, PUT position e reset). Nenhum corpo muda.
   - **Consistência (O6):** a lista e a versão são lidas no mesmo bloco síncrono, e um comentário no código explica por quê.
   - **No cliente:** o cache das tarefas vira a foto `{tasks, version}`, e o `useTasks` continua devolvendo `Task[]` por `select`.
6. **CSP (R9):**
   - **Como fica:** `connect-src 'self' ws(s)://<host do APP_ORIGIN>` (`server/src/http/webDist.ts`). Usa `wss` com https e `ws` com http, montado **só** a partir do `APP_ORIGIN` e nunca do header `Host`.
   - **O que o teste recusa:** `wss:` sozinho e `*`.
   - **Por que explícito:** assim a CSP não depende de o navegador tratar `'self'` como CSP3 (o iPhone dela).

## Protocolo (`shared/src/events.ts`, exportado no `index.ts`)
- **Cliente → servidor:** só `{t:'sub', boardId}` (zod `strictObject`), com no máximo 1 KiB. Cada socket tem uma assinatura, e um `sub` novo troca a anterior.
  - **Mudou na 3b.1 (20/12/2026):** o cliente também manda `cursor` e `drag`, o `sub` ganhou `cursors` e o limite caiu para 256 bytes. O que vale agora está em `docs/fase-3b1-presenca.md` e na seção "Tempo real" do `CLAUDE.md`.
- **Servidor → cliente:** todo evento leva `boardId` (O3). O cliente valida cada evento com os schemas do `shared` e descarta o que não for do quadro assinado.

  | Evento | Quando |
  |---|---|
  | `ready {boardId, version}` | ao assinar |
  | `task.created {boardId, task, version}` | criou uma tarefa |
  | `task.updated {boardId, task, version}` | editou ou redimensionou |
  | `task.deleted {boardId, id, version}` | apagou |
  | `positions {boardId, changes, version}` | `PUT position` (inclusive a troca) e reset. O cliente reaproveita o `applyPositions` de `shared/src/move.ts` |
  | `members.changed {boardId}` | membros, nome ou dono mudaram. Não tem versão |

- **Códigos de fechamento:**

  | Código | Motivo |
  |---|---|
  | `4001` | sessão encerrada: logout, sessão vencida, conta desativada ou apagada |
  | `4003` | removido do quadro |
  | `4004` | quadro inexistente ou sem acesso, inclusive o `sub` de quem não é membro ativo. É a mesma resposta do 404 |
  | `4008` | excesso: mensagens demais, ou o quadro chegou ao teto de 200 inscritos (decidido no passo 11, sem código próprio) |
  | `4400` | mensagem inválida |
  | `1009` | mensagem grande demais (do próprio `ws`) |
  | `1001` | o servidor está desligando |

## Servidor
- **Repositório e publicação** (`server/src/repositories/taskRepository.ts`):
  - o `bump()` usa `RETURNING version`, e cada método do `forBoard` devolve a versão nova;
  - o `move` e o `reset` também devolvem os `changes` que já calculam;
  - o `createTaskStore` recebe `publish(boardId, event)` e o chama **depois** que o `withTransaction` retorna;
  - uma falha ao publicar não derruba a resposta HTTP e é logada só como `{kind}`;
  - o que não muda nada não publica nem incrementa: o `update` de tarefa inexistente, o `remove` sem linha e o `move` ou `reset` sem mudanças.
- **Registro de conexões (B1)** (`server/src/realtime/connections.ts`):
  - **O que guarda:** um `Set` de conexões, com índices por `tokenHash` e por `userId`. Cada conexão leva só o `userId`, o `tokenHash` e o quadro assinado, nunca o token cru.
  - **Entrada:** a vaga é reservada **no upgrade**, antes do `handleUpgrade`, e liberada se ele falhar.
  - **Saída:** a conexão sai do registro assim que o `close` ou o `terminate` começa, e de novo no evento `close`.
  - **Quem o percorre:** os tetos, o `evictSession`, o `evictUser`, a revalidação e o desligamento. Assim, um socket que ainda não mandou `sub` também conta e também é derrubado.
- **`BoardHub`** (`server/src/realtime/boardHub.ts`):
  - **Mapa:** só quadro → conexões, com `subscribe`, `unsubscribe` e `publish`;
  - **Expulsões:**
    - `evict(boardId, userId)` fecha com 4003;
    - `evictBoard(boardId)` fecha com 4004;
  - **Teto (O4):** 200 inscritos por quadro.
  - **Envio (B2):**
    - o evento é serializado **uma vez**, com `Buffer.from(JSON.stringify(event))`, e a mesma instância vai a todos;
    - antes de cada envio, `ws.bufferedAmount > MAX_BUFFERED_BYTES` (1 MiB) faz `terminate()`. Não usa `close`, porque o frame de fechamento entraria na mesma fila. O cliente reconecta, refaz o GET e converge.
- **Upgrade** (`server/src/realtime/wsServer.ts`, ligado no `buildApp`):
  - **Ordem das checagens.** Uma falha responde `HTTP/1.1 <status>`, com `Connection: close` e `Content-Length: 0` e sem corpo, e encerra o socket:
    1. o caminho é exatamente `/ws`, por igualdade de texto (`req.url === '/ws'`), sem `new URL()`. Senão, 404 (R3);
    2. o método é `GET` e há `Upgrade: websocket`. Senão, 400. Isso vem antes do cookie, para outro protocolo não acionar os efeitos da sessão (R3);
    3. o limite por IP (`clientIp`), só com `behindProxy` (R5). Senão, 429;
    4. o `Host` passa por `isAllowedHost`. Senão, 403;
    5. a `Origin` existe e é exata (`isAllowedOrigin(..., true)`). Senão, 403, **antes de ler o cookie**;
    6. a sessão pelo cookie (`resolveSessionUser`). Sem sessão, 401; com perfil pendente, 403;
    7. o limite de upgrades por sessão (R5). Senão, 429;
    8. os tetos, contados no registro: 20 sockets por sessão, 50 por pessoa, 100 por IP (só com `behindProxy`) e 5 000 no total. Senão, 429;
    9. `handleUpgrade`.
  - **Opções do `ws`:** `maxPayload: 1024`, `perMessageDeflate: false` e `clientTracking: false`. No passo 11 entraram também `autoPong: false` e `closeTimeout` de 5 s.
  - **Nada derruba o processo (R1):**
    - a primeira linha do handler é `socket.on('error', …)`;
    - toda conexão tem `ws.on('error', …)`, que cobre o 1009, o UTF-8 inválido e o frame sem máscara;
    - há `try/catch` em volta do handler do `upgrade` (o `SQLITE_BUSY` lança), do `message` (o `requireMember` lança `HttpError`) e da varredura;
    - o `catch` responde 500 ou fecha só aquele socket, e loga só `{ws, kind}`.
  - **Durante a conexão:**
    - **Mensagens:** são lidas com zod, no máximo 30 por minuto por socket. O excesso fecha com 4008; um JSON inválido ou um campo a mais, com 4400.
    - **`sub`:** revalida a sessão com `isValid` e passa por `requireMember` antes do `subscribe` e do `ready`.
    - **Ping e revalidação:** a cada 30 s, uma única varredura no registro. Ela manda o ping, encerra quem não respondeu ao anterior e roda `isValid` uma vez por `tokenHash`, sempre com o `now` injetado. Uma sessão inválida fecha com 4001. No passo 11, a varredura passou a reconferir também o vínculo com o quadro assinado e fecha com 4004 quem deixou de ser membro ativo.
  - **Desligamento (R2):** no `preClose`, e não no `onClose`. Ele fecha todos com 1001, para o intervalo e remove o listener do `upgrade`. O `app.close()` não pode travar com clientes abertos.
- **Revogação na hora (B4):**
  - remover ou sair do grupo → `evict`;
  - apagar o quadro → `evictBoard`;
  - logout, e o `startSession` trocando a sessão anterior → `evictSession`;
  - admin desativar, admin apagar, `DELETE /api/me` e a retenção pelo `onAccountDeleted` → `evictUser`;
  - os grupos apagados dentro do `deleteAccount` → `evictBoard`. É redundante, mas inofensivo;
  - a sessão vencida apagada em lote pela retenção cai na varredura, em até cerca de 60 s.
- **`members.changed` completo (R8):** convidar, aceitar, recusar, sair, remover e renomear publicam.
  - No apagar conta, o `DeletedAccount` passa a devolver os quadros em que a pessoa era editora e os que passaram a outro dono. Um `SELECT` vem antes do `UPDATE` do `bumpEditorBoards`.
  - O `onAccountDeleted` da retenção recebe esse resultado, e não só o id.
- **Log:**
  - **O que sai:** só `{ws:'upgrade', status}`, `{ws:'close', code}` e `{ws, kind}`;
  - **O que nunca sai:** IP, cookie, `Origin`, `boardId` ou headers. O `tailscale serve` põe o e-mail da tailnet em `Tailscale-User-*`.
- **Limites novos em `RATE_LIMITS`:**
  - `wsUpgradeIp`: 60 a cada 5 min, só atrás do proxy;
  - `wsUpgradeSession`: 30 a cada 5 min;
  - a taxa de mensagens é por socket, no próprio `wsServer`;
  - os tetos podem ser injetados no `createTestApp` (como `rateLimits`), para os testes usarem números menores.
- **Borda fechada (R7):** o `/ws` é a segunda porta de entrada, fora da tabela de rotas do Fastify.
  - Um teste prova que qualquer outro caminho de upgrade dá 404 e que o servidor tem um só listener de `upgrade`.
  - O CLAUDE.md ganha a regra.

## Cliente
- **API e cache:**
  - O `createApiClient` lê o `X-Quadro-Board-Version`, e o cache passa a ser `{tasks, version}` (`web/src/api/queries.ts`).
  - O `fakeApi` ganha a versão.
  - As regras ficam em funções puras, `applyBoardEvent` e `applyServerSnapshot`:

    | O que chegou | Versão `v` | O que o cliente faz |
    |---|---|---|
    | Evento | `v <= local` | ignora |
    | Evento | `v === local + 1` | aplica |
    | Evento | `v > local + 1` | invalida e refaz o GET |
    | Resposta de mutação | `v <= local` | ignora os dados, porque já tem um estado mais novo |
    | Resposta de mutação | `v === local + 1` | aplica |
    | Resposta de mutação | `v > local + 1` | aplica os dados e mantém o `local`, porque o eco ainda vai chegar e convergir |
    | Lista completa (GET, `PUT position`, reset) | `v > local` | troca a foto inteira |

- **Conexão** (`web/src/realtime/boardSocket.ts`, sem React):
  - **Abertura:** a URL é `ws(s)://${location.host}/ws`, e o `sub` vai ao abrir.
  - **Quando não abre (R5):** sem sessão, ou com `navigator.onLine === false`.
  - **Reconexão:** backoff de 1 s a 30 s, com jitter. A espera só volta a 1 s ao receber o `ready`, e não ao abrir (passo 11). Também reconecta no `online` e quando a aba volta a ficar visível.
  - **Por código de fechamento:**

    | Código | O que o cliente faz |
    |---|---|
    | `4001` | chama o `/api/me`, e o `resetSession` cuida do resto |
    | `4003` (R8) | tira o quadro da lista de quadros na hora e não reconecta àquele quadro. O `removeQueries({queryKey: ['boards', id]})` roda quando o `App` desmonta, e não antes: com o `App` montado, a consulta seria recriada e buscada de novo (passo 8). Se ele era o lembrado, o `Shell` apaga o `quadro:board`. O `pickBoard` do `Shell` (`web/src/lib/boardChoice.ts`) já cai no "Meu quadro" quando o quadro some da lista |
    | `4004` | o mesmo, inclusive o `removeQueries` (mudou na implementação: quem perdeu o acesso não deve guardar as tarefas na memória) |
    | os outros | reconecta |

- **Injeção:** um `SocketProvider` (`connect(url) => WebSocketLike`), no mesmo molde do `ApiProvider`. O real fica no `main.tsx`, e o falso em `web/src/test/fakeSocket.ts`.
- **`useBoardSocket(boardId)`:** fica no topo do `App`, que já remonta por `key={boardId}` no `Shell`. Ele tolera o StrictMode e aplica os eventos no cache.
- **Aviso de conexão:** "Reconectando…" aparece depois de 3 s sem conexão. Fica discreto, no cabeçalho, ao lado do `headerLead`, e tem classe própria. Não usa `role="status"` solto (ver a armadilha do `DndContext`).
- **Animação no celular** (`useFlip`, no `MobileAgenda`):
  - **Marcação:** `data-task-id` no `AgendaTaskButton`.
  - **Movimento:** mede os retângulos antes e depois de o cache mudar e anima com `element.animate()`, que a CSP permite.
  - **Cartão novo:** entra com fade.
  - **Quando não anima:** com `prefers-reduced-motion`, ou sem `Element.animate` (como no jsdom).
- **Dev:** o proxy do Vite ganha `'/ws'` com `ws: true` e `changeOrigin: false` (`web/vite.config.ts` e o teste dele).

## Deploy e documentação
- **Caddy (O1):** `deploy/Caddyfile` passa a ter `@estaticos not path /api/* /ws`, para o upgrade não levar compressão. Confere com `caddy validate`, com variáveis fictícias.
- **Roteiro (contradições 1 a 4):** atualizar a Fase 3, a tabela de dependências (`ws` no lugar de `@fastify/websocket`), o B4 (desativar → `evictUser`; a sessão vencida cai na varredura), os eventos (`ready`, `task.updated` no redimensionar, `members.changed`) e o limite por IP e por sessão.
- **CLAUDE.md:**
  - "nem `@fastify/websocket`" junto do `@fastify/rate-limit` e do `@fastify/static`;
  - o `ws` na lista de dependências;
  - a seção "Tempo real", com o contrato do `/ws`, os códigos, o header, a borda fechada e a regra de log;
  - as armadilhas de teste (o socket falso e o `consoleErrors.allow` do offline).

## Passos
Cada passo vai ao `test-runner` antes do seguinte. Os agentes recriados só carregam numa sessão nova do Claude Code; até lá, um agente geral segue o `~/.claude/agents/test-runner.md`.

0. Conferir o pré-requisito (a leva do menu commitada), copiar este plano para `docs/fase-3a.md` e registrar o início no andamento.
1. `shared/src/events.ts`: schemas, tipos, códigos de fechamento e o nome do header.
2. Servidor:
   - o `version` só das tarefas;
   - os retornos e o `publish` depois do commit;
   - o header nas rotas.
3. Servidor: o registro de conexões e o `BoardHub`, com envio em Buffer único e corte por `bufferedAmount`.
4. Servidor:
   - a dependência `ws`, pela política de versão;
   - `resolveSessionUser`, `isValid` e `clientIp`;
   - o `wsServer` (upgrade, limites, tetos, ping, revalidação, `preClose` e tratamento de erro);
   - a ligação no `buildApp`, no `index.ts` e no `e2eEntry.ts`.
5. Servidor: a revogação em todos os caminhos, o `members.changed` completo e o `DeletedAccount` ampliado.
6. A CSP montada a partir do `APP_ORIGIN`, o `e2e/producao.spec.ts`, o proxy do Vite e o Caddyfile.
7. Web: o cache `{tasks, version}`, o header no cliente e as regras puras.
8. Web: `boardSocket`, `SocketProvider`, `useBoardSocket` e o aviso de conexão.
9. Web: `useFlip` no celular.
10. E2E (`e2e/tempo-real.spec.ts` e `mobile.spec.ts`), pelo `e2e-validator`, inclusive com `--repeat-each=2`.
11. Revisão do código pronto pelo `cybersecurity-reviewer`.
12. Documentação: CLAUDE.md, README, roteiro (fase e andamento) e `docs/casa.md`, com os itens novos do teste humano.
13. Atualizar a versão de casa (worktree), com backup manual antes, e fazer o teste humano.

## Verificação
- **Servidor** (porta efêmera, com o `ws` como cliente):
  - **Upgrade recusado:**
    - `/ws?x=1`, `//ws`, `http://evil/ws` e `/WS` dão 404;
    - `Upgrade: h2c` dá 400, e um spy mostra que o `resolve` não foi chamado;
    - `Origin` ausente ou errada **com cookie válido** dá 403, também sem chamar o `resolve`;
    - `Host` errado dá 403, sem sessão dá 401 e perfil pendente dá 403;
    - a taxa por sessão estourada dá 429. No modo local, 100 upgrades seguidos de sessões diferentes passam;
    - há um só listener de `upgrade`.
  - **Tetos (B1):**
    - 20 sockets sem `sub` na mesma sessão: o 21º recebe 429;
    - 50 por pessoa somando 3 sessões;
    - o teto total, com um limite menor injetado;
    - o logout fecha com 4001 também os sockets sem `sub`;
    - os contadores voltam a 0 depois de `close` e de `terminate`.
  - **Fila (B2):**
    - um cliente com o socket pausado e N `PATCH` de cerca de 250 KiB é derrubado ao passar do limite, e o outro cliente recebe tudo;
    - um spy no `send` mostra a mesma instância de Buffer para todos.
  - **Robustez (R1):**
    - uma mensagem de 2 KiB fecha com 1009, e a `/api/health` continua respondendo;
    - UTF-8 inválido ou um frame sem máscara não derrubam o processo;
    - o cliente que reseta a conexão logo depois dos headers, em cada caminho de recusa, não derruba o processo;
    - o `isValid` que lança na varredura derruba só aquele socket.
  - **Desligamento (R2):** o `app.close()` com 3 clientes abertos termina em menos de 1 s, e os três recebem 1001.
  - **Assinatura:** o `sub` de quem não é membro fecha com 4004, e um `sub` válido recebe `ready` com a versão certa.
  - **Eventos:**
    - cada mutação gera exatamente um evento, com `version + 1` e o `boardId`;
    - um 409, um rollback ou uma mutação sem efeito não publica;
    - o header só aparece em 2xx.
  - **Revogação:**
    - removido do grupo → 4003 na hora, e nenhum evento depois;
    - logout, desativar, `DELETE /me` e a retenção → 4001;
    - quadro apagado → 4004.
  - **Membros (R8):** apagar a conta de uma editora ou passar um grupo a outro dono gera `members.changed` para os outros membros.
  - **Expiração:** com o relógio mutável, a sessão vencida cai na varredura, e o `isValid` não estende o prazo.
  - **Mensagens:** JSON inválido ou campo a mais → 4400; mais de 30 por minuto → 4008.
  - **IP (R4):** a tabela de paridade com o `request.ip`, nos casos:
    - sem XFF, `1.2.3.4`, `a, b` e `b, 127.0.0.1`;
    - `remoteAddress` fora do loopback;
    - IPv6 mapeado;
    - entradas inválidas;
    - `behindProxy: false`.
  - **CSP (R9):** é exatamente `wss://<host>` com https e `ws://127.0.0.1:3201` no `producao`, e não casa com `wss:` sozinho nem com `*`.
- **Web:**
  - as regras de versão (funções puras);
  - o `boardSocket` com timers falsos: backoff, cada código, reassinatura e não abrir offline;
  - o 4003 do socket falso apaga `['boards', id]` e abre o "Meu quadro";
  - o `useBoardSocket` com socket e API falsos;
  - o `useFlip` com `animate` simulado e com `reduced-motion`.
- **E2E:**
  - duas pessoas no grupo (`openAs`): A cria, edita, move e apaga, e B vê tudo sem recarregar;
  - A remove B, e o DOM de B deixa de ter o título da tarefa de A;
  - `context.setOffline` em B, com `consoleErrors.allow` de regex estreita: B perde uma mudança e a recebe ao reconectar;
  - no `mobile`, B no Pixel 7 recebe a mudança;
  - no `producao` (`@producao`): conecta sob a CSP estrita, sem erro no console, e a mudança chega.
- **Carga (descartável, no scratchpad):** 200 sockets num quadro e 50 mutações, medindo a latência do fan-out e a memória.
- **Teste humano** (versão de casa, você e ela no mesmo grupo):
  - uma mexe e a outra vê sem recarregar, no desktop e no celular, com animação no celular;
  - Wi-Fi desligado e religado: a conexão volta e o quadro fica igual;
  - removida do grupo, ela para de ver o quadro na hora;
  - DevTools > Network > WS (O2): a conexão `wss://quadro.<tailnet>.ts.net/ws` fica aberta e as mensagens chegam na aba Messages. Com HTTP/2, o status aparece como 200, e não 101.

## Onde a revisão de segurança entrou

| Item | Onde |
|---|---|
| B1 | Registro de conexões |
| B2 | Envio no `BoardHub` |
| R1 | "Nada derruba o processo" |
| R2 | Desligamento no `preClose` |
| R3 | Passos 1 e 2 do upgrade, revalidação no `sub` e varredura única |
| R4 | Decisão 4 |
| R5 | Limite por IP só atrás do proxy, limite por sessão e cliente offline |
| R6 | Política de versão |
| R7 | Borda fechada |
| R8 | `members.changed` completo e o 4003 no cliente |
| R9 | Decisão 6 |
| O1 | Caddy |
| O2 | Teste humano |
| O3 | `boardId` em todo evento e validação no cliente |
| O4 | Tetos por quadro e por IP |
| O6 | Decisão 5 |
| O5 | Descartado: o `app.routing` não é adotado |
