# Plano — Fase 3b.1: presença (quem está online, cursor e fantasma do arraste)

## Contexto
- **O que muda para quem usa:** num quadro de grupo, cada pessoa vê quem mais está com o mesmo quadro aberto agora, como bolinhas no cabeçalho. No computador, vê também:
  - o cursor do outro, com o nome dele;
  - enquanto o outro arrasta uma tarefa, um fantasma do cartão no horário de destino, antes de ele soltar.
- **De onde vem:** a 3b do `docs/roteiro.md` acumulou quatro blocos. Em 20/12/2026, o usuário decidiu dividi-la em sub-fases, uma por bloco, cada uma com plano, revisão de segurança, validação e commit próprios:

  | Ordem | Sub-fase | O que já foi decidido |
  |---|---|---|
  | 1 | 3b.1, presença | este plano |
  | 2 | 3b.2, grade de horários | encolher a grade por cima de uma tarefa manda a tarefa ao deck, como o "Resetar quadro" |
  | 3 | 3b.3, gestos | replicar puxando a borda, que continua desejado além do "Repetir também em" do modal, e a troca de dia no celular |
  | 4 | 3b.4, fantasmas de outros quadros | — |

  Os 7 dias já estão no ar (`7ba0465`).
- **Decisões do usuário para a presença (20/12):**
  - quem está online aparece em **bolinhas no cabeçalho**, só com as outras pessoas, também no celular;
  - o rótulo é o **nome de exibição**, com o handle ao passar o mouse;
  - no **celular, só as bolinhas**, sem cursor nem fantasma. O celular nunca envia nada da presença.
- **Base:** o socket da 3a (`docs/fase-3a.md` e a seção "Tempo real" do CLAUDE.md). Continua valendo que o WebSocket nunca recebe mutação. A presença é efêmera e nunca vai ao banco nem ao log.
- **Revisão de segurança do rascunho (20/12):** o `cybersecurity-reviewer` deu "aprovado com ressalvas": 1 bloqueante, 8 recomendados, 6 opcionais e 6 contradições. Todos entraram, salvo os indicados como não adotados. Onde cada um entrou está na última seção.

## Decisões de desenho
1. **A identidade vem só da sessão (R7 do roteiro):**
   - o servidor nunca aceita `userId`, nome nem cor do cliente;
   - o que ele repassa é um objeto **reconstruído** com o `connection.userId`.
2. **O socket leva só `userId`:**
   - o nome de exibição e o handle vêm da lista de membros (`useMembers`, `web/src/api/account.ts`), atrás do `requireMember`;
   - a cor sai do `seq` do handle (`parseHandle` do shared), numa paleta fixa de classes CSS;
   - um `userId` que ainda não está na lista faz a lista ser buscada de novo uma vez, e a bolinha só aparece quando o nome chega.
3. **Junta antes de mandar (coalescência):**
   - o servidor guarda o estado mais recente de cada pessoa em cada quadro e manda **um** frame a cada 50 ms, só com quem mudou;
   - o Buffer é o mesmo para todos os destinatários, como no B2 da 3a. Quem enviou também recebe e descarta o próprio `userId`.
4. **Só recebe o ponteiro quem o desenha (R6):**
   - o `sub` leva `cursors: true` no desktop e `false` no celular, e um `sub` novo sai quando o layout muda;
   - o `presence` só vai a quem pediu `cursors`;
   - o servidor descarta `cursor` e `drag` quando nenhuma **outra** pessoa da sala tem `cursors: true`. Isso cobre o quadro pessoal e as abas da própria pessoa, sem regra especial.
5. **Na tela, uma presença por pessoa; no servidor, por conexão (R2):**
   - duas abas da mesma pessoa mostram um cursor só, o da última que se mexeu;
   - cada campo (`cursor`, `drag`) guarda **qual conexão o escreveu**. Quando essa conexão sai, o campo vira `null`, para não deixar fantasma congelado;
   - a pessoa sai do `online` quando sai a última conexão dela.
6. **Um emissor só no cliente (B1):**
   - no máximo 1 mensagem de presença a cada 66 ms, somando cursor e arraste, com o último valor de cada tipo garantido no fim da janela;
   - os finais (`at: null` e `drag: null`) saem na hora, mas contam;
   - durante o próprio arraste, o cursor não é enviado, porque o fantasma faz o papel dele.
7. **Desempenho na tela:**
   - o estado da presença fica num store externo (`useSyncExternalStore`), como o status do socket na 3a;
   - um cursor andando redesenha só a camada dele, nunca o `App`, o quadro nem as consultas. Essa é a armadilha conhecida da 3a: redesenhar o `App` na hora errada refaz GETs.

## Protocolo (`shared/src/events.ts`)
- **Cliente → servidor:** uma união discriminada por `t`, com `strictObject`. O `WS_MAX_CLIENT_MESSAGE_BYTES` cai de 1 KiB para **256 bytes** (O3), porque a maior mensagem válida tem cerca de 100.

  | Mensagem | Campos | Observações |
  |---|---|---|
  | `sub` | `boardId`, `cursors?: boolean` | sem `cursors`, vale `false` |
  | `cursor` | `at: {day, slot, fx, fy} \| null` | `fx` e `fy` são números finitos entre 0 e 1. O cliente arredonda para 0,01 |
  | `drag` | `drag: {taskId, over: {day, slot} \| null} \| null` | `null` encerra o arraste. Nesse formato, "fim com `over`" não existe (O2) |

  - `day` vai de 0 a `DAY_COUNT - 1`, e `slot` de 0 a `SLOT_COUNT - 1`. O limite fixo de `slot` só vale até a 3b.2, que passa a validar contra a grade do quadro, lida no `sub` (contradição 4).
  - `cursor` e `drag` sem um `sub` antes fecham com 4400.
- **Servidor → cliente:** todo evento leva `boardId`.

  | Evento | Campos | Quando |
  |---|---|---|
  | `online` | `boardId`, `userIds` (até 200) | a foto logo depois do `ready`, por `hub.send`. Para a sala, no flush, só se o conjunto de pessoas mudou |
  | `presence` | `boardId`, `users: [{userId, cursor \| null, drag \| null}]` (até 200) | a cada 50 ms, só com quem mudou. A foto do estado atual vai a quem acabou de assinar, depois do `online` (O5) |

  - `fx` e `fy` saem do servidor arredondados para 0,01.

## Servidor
- **`server/src/realtime/presence.ts` (novo).** O relógio e o timer são injetáveis.
  - **Estado:** `Map<boardId, Map<userId, {cursor, cursorWriter, drag, dragWriter}>>`, mais as marcas de quem mudou e o último `online` enviado em cada quadro.
  - **`update(connection, patch)`:** grava o estado e agenda o flush.
  - **`roomChanged(boardId, connection)`:** só **marca** o quadro (R1). Zera os campos que aquela conexão escreveu (R2). Só dispara quando o `boardId` da conexão muda de fato, porque o `unsubscribe` roda duas vezes no fechamento.
  - **`flush()`:**
    - calcula o `usersIn` e publica o `online` só se o conjunto de pessoas mudou;
    - publica o `presence` de quem mudou;
    - apaga a entrada de quem saiu, depois de mandar o `null`, e o mapa do quadro quando ele esvazia (R5);
    - roda dentro de `try/catch`, com `logError('presence', e)`.
  - **Timer:** um `setTimeout` com `unref()` de `presenceFlushMs` (50), só enquanto há algo pendente. Ele é limpo no `preClose`. Com 0, o envio é manual, como o `pingIntervalMs: 0` da 3a, e os testes chamam `app.realtime.flushPresence()`.
- **`boardHub.ts`:**
  - o `subscribe` aceita a flag `cursors`, que fica na conexão. Ela é gravada mesmo quando o quadro é o mesmo, porque o `subscribe` volta cedo nesse caso;
  - novos `onRoomChange(listener)` e `usersIn(boardId)`;
  - o `publish` ganha opções: `{only: 'cursors'}` filtra os destinatários com o mesmo Buffer, e `{droppable: true}` pula, sem derrubar, a conexão com mais de 64 KiB na fila (O1). Os eventos de tarefa continuam sem essas opções e com o corte de 1 MiB.
  - A invariante B1 da 3a continua: quem não está no registro não entra na sala, então nunca aparece online.
- **`wsServer.ts`, no `onMessage`:**
  - O despacho é pelo `t`, depois do `registry.has`, que continua sendo a primeira linha.
  - **Orçamentos**, todos com o relógio injetado:

    | Orçamento | Limite | Passou do limite |
    |---|---|---|
    | `sub` por socket | 30 por minuto (o de hoje; a opção muda de nome para `subsPerMinute`, contradição 1) | 4008 |
    | presença por socket | 40 por segundo | 4008 |
    | presença por pessoa, somando todos os sockets (R4) | 60 por segundo, num `Map<userId, janela>` limpo quando a pessoa fica sem conexões | 4008 no socket que passou |
    | validação de `taskId` por socket (B1) | 60 consultas por minuto. Toda consulta conta, inclusive repetir um id inválido | o `drag` não é repassado, e o socket não fecha |

  - **`cursor`:** não consulta o banco. Vai para o `presence.update`.
  - **`drag`:**
    - o par `(boardId, taskId)` é validado com `boards.taskBoardForMember(taskId, userId) === connection.boardId`, o que exige membro ativo;
    - o resultado vai para um cache LRU de 32 pares por conexão, com os negativos, zerado a cada `sub` (B1 e R3);
    - o `drag` inválido é descartado em silêncio, porque a tarefa pode ter sido apagada no meio do arraste;
    - `drag: null` não consulta nada.
  - **Sessão:** não é revalidada a cada mensagem de presença. A presença nunca chama o `resolveSessionUser`, que renova a sessão (O4). O `sub` revalida, e a varredura de 30 s mais a revogação na hora cobrem o resto.
- **Opções novas em `RealtimeOptions`:** `presenceFlushMs`, `presencePerSecond`, `presencePerUserPerSecond` e `taskChecksPerMinute`, injetáveis no `createTestApp`.
- **Log:** nada novo. Nunca posição, `taskId` nem `userId`.

## Cliente
- **`web/src/realtime/boardSocket.ts`:**
  - ganha `send(message)`, que só envia com a conexão aberta e depois do `ready` daquela geração. Fora disso, descarta, sem fila;
  - o `sub` leva o `cursors` do layout.
- **`web/src/realtime/presence.ts` (novo):**
  - **o store puro:**
    - aplica o `online` e o `presence`, sempre sem a própria pessoa;
    - ignora o `presence` de quem não está no `online` (O6);
    - quem sai do `online` leva junto o cursor e o arraste;
  - **o emissor único do B1:** janela de 66 ms, com o último valor de cada tipo, finais imediatos e nada de cursor durante o próprio arraste. Ele só envia com outra pessoa online.
- **`useBoardSocket`:**
  - devolve o store da presença e o emissor;
  - os eventos `online` e `presence` vão só para o store, nunca para o cache do TanStack Query;
  - **qualquer status diferente de `open` zera o store (R8)**, inclusive o 4001 enquanto o `/api/me` responde;
  - quando o layout muda entre desktop e celular, refaz o `sub` com o `cursors` novo.
- **`OnlineAvatars` (novo):** fica no cabeçalho, depois do `headerLead`, junto do `ConnectionNotice` (`web/src/App.tsx`), no desktop e no celular.
  - A inicial é `Array.from(nome)[0]`, e a cor vem da classe `person-color--N`.
  - A lista tem nome acessível (ex.: "Também neste quadro: Bia, João"), e cada bolinha tem `title` com o nome e o handle.
- **`CursorLayer` (novo, só desktop):** uma camada `aria-hidden` dentro de `.board__scroll` (`web/src/components/Board.tsx`). **Como foi feito:** o ponteiro e o fantasma ficaram numa camada só, a `PresenceLayer` (`web/src/realtime/PresenceLayer.tsx`).
  - A `<td>` ganha `data-day` e `data-slot` (`BoardCell.tsx`).
  - A posição é a da célula mais `fx`/`fy` vezes o tamanho dela, pelo `style` do React (CSSOM), que a CSP permite. **Como foi feito:** a posição da célula é a diferença entre o `getBoundingClientRect` dela e o da camada, e não o `offsetLeft`/`offsetTop`, que dependem de qual ancestral está posicionado.
  - A seta é um SVG novo em `components/icons.tsx`, com cor por classe. O nome vai ao lado, cortado com reticências.
- **Envio do cursor** (só desktop): pelo `pointermove` em `.board__scroll`, com a célula achada por `closest('td[data-day]')`. O `at: null` sai no `pointerleave`, com a aba oculta e ao desmontar.
- **Arraste** (só desktop): o `DndContext` do `App` ganha o `onDragOver`.
  - Início: `{taskId, over: null}`.
  - Mudança de destino: `{taskId, over}`, com a célula lida do `cellDropId`. O deck vira `over: null`.
  - Fim ou cancelamento: `drag: null`.
- **`DragGhostLayer` (novo, só desktop; feito dentro da `PresenceLayer`):** para cada arraste de outra pessoa com `over`, um `TaskCardView` translúcido da tarefa, tirado do próprio cache, na célula de destino.
  - A altura é a do `span`, cortada quando `slot + span` passa de `SLOT_COUNT` (O6).
  - A borda tem a cor da pessoa, e o nome vai junto.
  - É `aria-hidden`, com `pointer-events: none`.
  - Uma tarefa que não está no cache não é desenhada.
- **CSS (`web/src/styles/app.css`):** a paleta `person-color--0..7`, as bolinhas, o cursor e o fantasma, tudo por classe.

## Privacidade (R7)
- **`/privacidade` (`web/src/components/privacy/PrivacyPage.tsx`):**
  - **"O que coletamos":** enquanto a pessoa está com um quadro de grupo aberto, que ela está nele e, no computador, onde está o ponteiro e qual tarefa ela arrasta. Isso fica só na memória do servidor e não é gravado.
  - **"Quem vê":**
    - os outros membros do grupo que estiverem com o mesmo quadro aberto veem que a pessoa está nele e, no computador, o ponteiro e o arraste;
    - eles podem notar a que horas ela abre o quadro;
    - no quadro pessoal, ninguém vê nada, e sair do grupo encerra isso.
  - **"Para que usamos":** mostrar quem está junto no quadro.
- **Prazos:** uma linha "Presença" no `RETENTION_ROWS` ("Só enquanto o quadro está aberto. Não é gravada."), a mesma linha na tabela de retenção do roteiro e o `PRIVACY_UPDATED_AT` atualizado.

## Passos
Cada passo vai ao `test-runner` antes do seguinte.
0. **Andamento:** registrar a divisão da 3b em 3b.1 a 3b.4 e as decisões de 20/12, e copiar este plano para `docs/fase-3b1-presenca.md`. O Andamento passa a citar esse nome (contradição 6).
1. **`shared`:** os schemas, os tipos, o limite de 256 bytes e os testes.
2. **Servidor:** o `presence.ts`, o hub (`cursors`, `onRoomChange`, `usersIn` e as opções do `publish`), o despacho e os orçamentos no `wsServer`, a validação do `drag` com o LRU e as opções novas.
3. **Web:** o `send` e o `cursors` do `boardSocket`, o store, o emissor e a ligação no `useBoardSocket`.
4. **Web:** `OnlineAvatars`, `CursorLayer`, o envio do cursor e do arraste, o `DragGhostLayer`, o CSS, os ícones e a `/privacidade`.
5. **E2E**, pelo `e2e-validator`, inclusive com `--repeat-each=2`.
6. **Revisão e carga:** o `cybersecurity-reviewer` revisa o código pronto, e a carga descartável roda.
7. **Documentação:**
   - CLAUDE.md: a seção "Tempo real", com as mensagens e os orçamentos novos (contradição 1), e as armadilhas;
   - README;
   - roteiro: a seção "3b — Presença" reescrita (`online {userIds}`, o nome de exibição e o celular só com as bolinhas, contradição 2), a tabela de retenção e o andamento;
   - `docs/casa.md`: o teste humano.
8. **Fechamento:** o commit, a pedido do usuário. Depois, a versão de casa, com backup antes, e o teste humano.

## Verificação
- **Servidor** (porta efêmera e o `ws` real como cliente, como no `wsServer.test.ts`):
  - **Identidade e formato:**
    - um `cursor` com `userId`, `name` ou campo a mais fecha com 4400, e o repasse leva o `userId` da sessão;
    - `cursor` ou `drag` sem `sub` fecham com 4400;
    - `fx` igual a `1e999` (`Infinity`), fora de 0 a 1, dia 7 e horário 34 fecham com 4400;
    - uma mensagem válida com espaços até passar de 256 bytes fecha com 1009 (O3).
  - **`drag`:**
    - tarefa de outro quadro, ou de um quadro do qual a pessoa não é membro, não é repassada;
    - alternar entre duas tarefas faz 2 consultas no total;
    - `sub A`, `drag{X}`, `sub B` e `drag{X}` não repassam nada em B e fazem uma consulta nova (R3).
  - **Orçamentos:**
    - 30 mensagens de presença por segundo passam, e a 41ª fecha com 4008;
    - 40 `taskId` novos num minuto não fecham, e o 61º não é repassado;
    - com 3 sockets da mesma pessoa a 30 por segundo cada e o limite de 60 por pessoa, o socket que passa fecha com 4008 (R4).
  - **Coalescência e destinatários:**
    - 10 cursores em 50 ms viram 1 frame com o último valor, e o mesmo Buffer vai a todos;
    - um socket com `cursors: false` recebe o `online` e nunca o `presence`;
    - sem outra pessoa com `cursors: true`, nenhum `presence` é publicado. O quadro pessoal com 3 abas publica 0 (R6);
    - uma fila acima de 64 KiB pula o `presence` sem derrubar o socket (O1).
  - **`online`:**
    - chega como foto ao assinar, junto da foto do `presence`;
    - duas abas da mesma pessoa contam uma vez, e ela sai só quando a última fecha.
    - **R2:** duas abas, a aba 1 começa um `drag` e cai com `terminate`. O flush seguinte leva `drag: null` para essa pessoa, que continua no `online`.
  - **Remoção (R1):**
    - B tem 2 sockets, e A remove B. Nenhum dos dois recebe frame de dados depois do commit;
    - o 4003, o 4001 e o 4004 tiram a pessoa do `online`;
    - o `evictBoard` com 50 inscritos de 10 pessoas gera 0 `online`.
  - **Robustez (R5):**
    - um `publish` que lança dentro do flush não derruba o processo, e o flush seguinte roda;
    - quando todos saem, os tamanhos internos voltam a 0;
    - o `app.close()` com um flush pendente não trava.
  - **Sessão (O4):** 10 min de cursor, com o relógio mutável, não mudam o `expires_at` nem o `last_seen_at`.
- **Web:**
  - o store puro: aplicar, filtrar a própria pessoa, ignorar quem não está no `online`, e zerar com qualquer status diferente de `open` (R8);
  - o emissor, com timers falsos: 60 `onDragOver` e um `pointermove` a 120 Hz em 1 s saem com no máximo 16 mensagens, com o último `over`. Nada sai sem outra pessoa online, e nenhum cursor sai durante o arraste;
  - o `send` do `boardSocket` antes e depois do `ready`;
  - o `sub` com `cursors` no desktop e no celular, e o `sub` novo quando o layout muda;
  - a posição do cursor, com stub do `getBoundingClientRect` da `<td>`, como no `TaskCard.test.tsx`;
  - o fantasma na célula certa, com a altura do `span` cortada no fim da grade;
  - as bolinhas, com nome acessível, `title` e a inicial de um nome com emoji;
  - um cursor andando não redesenha o `App` (a contagem de renders da 3a);
  - a `/privacidade`: a linha nova do `RETENTION_ROWS` e os textos de "Quem vê" e "O que coletamos".
- **E2E** (`e2e/presenca.spec.ts`, duas pessoas por `openAs`):
  - as bolinhas de cada uma mostram a outra, e quando A fecha a página, a de A some para B;
  - A move o mouse sobre uma célula, e B vê o cursor com o nome de A perto dela;
  - A arrasta sem soltar, e B vê o fantasma no destino. A solta, B vê a tarefa no lugar e o fantasma some;
  - **A remove B do grupo, e o DOM de B fica sem bolinha e sem cursor com o nome de A** (R8, contradição 3);
  - no `producao`, sob a CSP estrita, sem erro no console;
  - no `mobile`, B vê a bolinha de A, e nenhum cursor.
- **Carga (descartável, no scratchpad):**
  - 500 sockets em grupos de 50, com cursores a 10 Hz por 1 min;
  - uma conta com 50 sockets a 40 mensagens por segundo;
  - mede o `monitorEventLoopDelay`, a latência do frame, a de um `PATCH` ao mesmo tempo e a memória.
- **Teste humano** (versão de casa):
  - as bolinhas aparecem e somem;
  - o cursor dela anda no seu quadro, com o nome;
  - o fantasma aparece enquanto ela arrasta;
  - no celular, só as bolinhas.

## Onde a revisão entrou
| Item | Onde |
|---|---|
| B1 | decisão 6 (emissor único), os orçamentos e o LRU no `wsServer` |
| R1 | o `roomChanged` só marca, e o `online` sai no flush, por diferença |
| R2 | decisão 5 (quem escreveu cada campo) |
| R3 | o LRU por `(boardId, taskId)`, zerado a cada `sub` |
| R4 | o orçamento por pessoa |
| R5 | o flush com `try/catch`, `unref` e limpeza dos mapas |
| R6 | decisão 4 (`cursors` no `sub`) |
| R7 | seção "Privacidade" |
| R8 | zerar o store com status diferente de `open`, e o E2E da remoção |
| O1 | `publish` com `droppable` acima de 64 KiB. **Acréscimo:** quem perde um `presence` fica marcado (`missedPresence`) e recebe a foto quando a fila esvazia |
| O2 | `drag: {…} \| null` |
| O3 | o limite de 256 bytes e os testes de `1e999` e do tamanho |
| O4 | a presença nunca renova a sessão, com teste |
| O5 | a foto do `presence` para quem entra. **Não adotado:** a opção "não mostrar meu ponteiro", que não foi pedida |
| O6 | a inicial com `Array.from`, as reticências, o fantasma cortado e o `presence` de quem não está no `online` |
| Contradições 1 a 6 | passos 0, 7 e o protocolo (grade da 3b.2) |

## Revisão do código pronto (20/12)
O `cybersecurity-reviewer` deu "aprovado com ressalvas", sem bloqueantes, com 1 recomendado e 8 opcionais. Todos entraram:

| Item | O que mudou |
|---|---|
| R1 | O "celular" era só a largura: um tablet ou um celular deitado ganhavam o quadro e mandavam o toque. Agora os cursores só ligam com mouse (`FINE_POINTER_QUERY`), o emissor só manda com cursores, e o toque nunca é transmitido (`isTouch`). |
| O1 | Quem deixa de pedir cursores perde a marca de foto pendente e não recebe a foto. |
| O2 | Sem outra mudança na sala, a nova tentativa da foto espera 1 s, e não 50 ms. |
| O3 | A cada `ready`, o store esquece os ponteiros e os arrastes (`clearPeers`). |
| O4 | Um relógio que volta reinicia a janela dos orçamentos. |
| O5 | O `presenceStats()` mostra os orçamentos por pessoa (`budgets`), com teste de que voltam a 0. |
| O6 | Dois online com o mesmo nome: o handle vai junto. O `title` isola o nome com U+2068 e U+2069. |
| O7 | A jornada do fantasma também roda no `producao`. |
| O8 | A camada se redesenha pelo `ResizeObserver` do quadro (recolher o deck). |

As contradições 1 a 7 da revisão do código eram textos desatualizados no `CLAUDE.md`, no README, no roteiro, neste arquivo e no `docs/fase-3a.md`. Foram corrigidas no passo 7.
