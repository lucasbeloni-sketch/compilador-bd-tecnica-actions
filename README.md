# compilador-bd-tecnica-actions

Le todos os `.xlsx` de uma pasta do Google Drive (Shared Drive), normaliza o cabecalho
conforme a referencia da planilha destino, junta tudo, **deduplica por TRABALHO mantendo
o arquivo mais recente** e cola na aba `BD_Tecnica`.

## O que faz (passo a passo)

1. Le o cabecalho de referencia em `BD_Tecnica!D5:DK5` do destino (nomes + ordem alvo, 112 col).
2. Lista os `.xlsx` da pasta do Drive (`driveFolderId`) — funciona em Shared Drive.
3. Pra cada arquivo:
   - extrai a data do **nome** (`2026.06.25 - BASE SIRTEC_TECNICA` -> 25/06/2026);
   - le a 1a planilha (cabecalho na linha 1, `A1:DH1`);
   - **reordena** as colunas pra ordem da referencia (por nome do cabecalho);
   - colunas extras do arquivo sao ignoradas;
   - se faltar coluna da referencia (cabecalho nao bate) ou nao tiver data no nome -> **pula e loga**.
4. Junta tudo e deduplica por `TRABALHO`: pra cada TRABALHO repetido, **prevalece o arquivo
   com data mais recente** (mesmo que as outras colunas sejam diferentes).
5. Limpa `D6:DK` e cola o resultado a partir de `D6`.

Guarda anti-apagao: se compilar menos que `minRows`, aborta **sem** limpar o destino.

## Etapa 2: Carteira_Planejador

Substitui o Apps Script `atualizarCarteiraPlanejador` da planilha
`1-pTrlIfq4k11cH1rFSz4QOCAZ87ozRHAylcJqOAwRWQ` (CCM - Planejamento - Juazeiro do Norte).
Roda no mesmo `npm start`, depois da BD_Tecnica. Config no bloco `carteira` do `config.json`.

- Fonte = TRABALHO presentes no `.xlsx` mais recente (ATIVO=SIM) = "ultima Tecnica".
- Upsert por TRABALHO na coluna `E` a partir da linha 6:
  - ja existe -> sobrescreve so as colunas de `carteira.map` (nunca E, BB nem BI);
  - novo -> linha nova apos a ultima chave, com carimbo em `BB`
    (`dd/mm/aaaa hh:mm - Entrada na Carteira-Planejador`) e `JUAZEIRO DO NORTE` em `BI`.
- TRABALHO que saiu da Tecnica fica intocado.
- Carimbo opcional de fim da etapa em `carteira.stampCell` (desligado: `""`).
- `map.from` e o NOME no cabecalho de referencia (nao posicao). A aba BD_TECNICA da planilha
  de Juazeiro (colada a mao, a partir da coluna A) nao e mais usada.

## Etapa 3: formulas da Carteira_Planejador

Substitui os Apps Scripts `copiarChecklistGPM`, `Formulas_Carteira_Plan_Nova_Part1/2/3` e
`classificarSoloRochoso`. Roda depois da etapa 2. Config no bloco `formulas` do `config.json`.

1. Copia `BD_Checklist_GPM!A3:AA` da planilha Bases pra `BD_Checklist_GPM!A2` da planilha de
   Juazeiro, ordenado decrescente pela coluna G (vazios no fim); copia o formato de data das colunas.
2. `F3` = "Em Atualização" (gravado no INICIO do robo, antes da etapa 1).
3. Limpa as colunas de `formulas.columns` (hoje `B:D, O:P, R:V, Z:AF, AK, AN:AS, AY, BC:BH, BO`) da linha 6 ate a ultima chave em TRABALHO.
4. Cola as **formulas-modelo da linha 1** (`copyPaste PASTE_FORMULA`, ajusta referencias como o
   `copyTo`), le o calculado (rele se `IMPORTRANGE` responder "Loading...") e grava como valor.
   Pra mudar uma formula, edite a linha 1 da planilha.
5. Classifica o solo: AZ/BA (UTM SIRGAS 2000 fuso 24S ou graus) -> lat/lon -> poligono do Mapa
   Geologico do Ceara (SGB/CPRM 1:500.000, 2021, em `data/ceara_geo.json`) -> rotulo em `BM`.
6. `F3` = data/hora do fim. Se o run falhar no meio, F3 fica "Em Atualização".

## Colunas da Carteira_Planejador por cabecalho

As etapas 2 e 3 acham as colunas da `Carteira_Planejador` pelo **nome do cabecalho da linha 5**
(`carteira.map[].to`, `keyHeader`, `stampHeader`, `cityHeader`, `formulas.columns`,
`formulas.geologia.*Header`), nao pela letra. Inserir/mover colunas na planilha nao quebra o robo.
Comparacao ignora maiusculas, espacos extras e quebra de linha (`"TOTAL 
PT"` = `TOTAL PT`).

- Cabecalho esperado **ausente ou duplicado** -> o run falha **antes de gravar** (abre issue).
  Se renomear um cabecalho na planilha, renomeie tambem no `config.json`.
- `formulas.columns`: vizinhas viram uma faixa; coluna nova inserida no meio NAO e limpa.
- Celula de status = linha `status.row`, `status.offsetCols` a direita de `status.anchorHeader`
  (hoje F3 = TRABALHO + 1).

## Configuracao

Tudo em [`config.json`](./config.json). IDs ja preenchidos:

| campo | valor |
|---|---|
| `driveFolderId` | `1FhiHfhVK5lH7LAzbtYmMm85FKWBNoxLt` |
| `destSpreadsheetId` | `1YtcYEFgrxVW59xG-H57gV25hWpZtROwnabZgVNrPnz0` |
| `destSheet` | `BD_Tecnica` |
| `headerRefRange` | `D5:DK5` |
| `destStartCell` / `destClearRange` | `D6` / `D6:DK` |
| `keyColumn` | `TRABALHO` |

## Pre-requisitos (Service Account)

Reusa a **mesma Service Account** dos outros robos (env `GOOGLE_CREDENTIALS`).
Compartilhe com o email da SA:

- a **pasta origem** no Drive (acesso de leitura) — ela esta num Shared Drive, entao
  adicione a SA como membro do Shared Drive ou compartilhe a pasta;
- a **planilha destino** (acesso de editor).

Scopes usados: `drive.readonly` + `spreadsheets`.

## Rodar local

```bash
npm install

# coloque a chave da SA num arquivo e exporte (PowerShell):
#   $env:GOOGLE_CREDENTIALS = Get-Content credentials.json -Raw

# teste sem escrever no destino:
DRY_RUN=1 npm start      # bash
#   $env:DRY_RUN="1"; npm start    # PowerShell

# rodar de verdade:
npm start

# testes unitarios:
npm test
```

## GitHub Actions

`.github/workflows/compilar.yml` roda de hora em hora (+ botao manual). Configure o secret
`GOOGLE_CREDENTIALS` (JSON da SA) em Settings > Secrets and variables > Actions.
Em falha abre/comenta uma issue; ao voltar a funcionar, fecha.

### Sinal "FORA DA TÉCNICA" (Carteira_Planejador, coluna APTA?)

A etapa 2 grava em cada run, na coluna `carteira.tecnicaHeader` (APTA?), "FORA DA TÉCNICA" nas obras que nao
constam na ultima Tecnica; nas demais fica vazia. A obra nunca e removida e, se voltar pra Tecnica, a marca
sai. O TRABALHO fica laranja via formatacao condicional fixa na aba. Cabecalho
ausente: a etapa 2 avisa, a etapa 4 falha antes de gravar.

## Etapa 4: Cronograma_Obras

Base bruta do cronograma de obras, lida pelo BI, regerada a cada run (depois da etapa 3) na aba
`Cronograma_Obras` da planilha de Juazeiro. Config no bloco `cronograma` do `config.json`.
O BI depende do cabecalho na linha 5 e dos nomes das colunas: nao mudar sem combinar.

- Escopo: carteira inteira (`Carteira_Planejador`), 1 linha por TRABALHO (duplicado: vale a 1a linha),
  sem data base nem limite. Ordem: normais, Interesse ENEL, paralisadas, canceladas, concluidas; em
  cada grupo por DATA PRAZO.
- Linhas 1..4: resumo em posicoes FIXAS (nao mudar), so das abertas atrasadas ou que vencem ate hoje +
  `janelaDias` (45). D2/F2 sao informativos (nao sao parametros) e nao filtram a lista.
- CATEGORIA: CONCLUÍDA (status CONC*), SEM PRAZO, ATRASADA (prazo < hoje) ou A VENCER. Concluida: SITUAÇÃO
  = status, DIAS P/ PRAZO e RECURSO vazios.
- Colunas: TRABALHO, CATEGORIA, STATUS, MUNICIPIO, TIPO DE PRIORIDADE, DATA PRAZO, DIAS P/ PRAZO,
  PREVISAO DE CONCLUSAO, SITUACAO, RECURSO NECESSARIO, OBSERVACOES + ORIGEM DA PREVISAO (oculta).
- `PREVISAO DE CONCLUSAO` = maior `DATA` nas abas `Plan_Principal`/`Plan_Polidrill` com `ETAPA` em
  `etapasConclusao` (CONCLUSAO, DESLIGAMENTO/CONCLUSAO), ignorando `REPROG.`=TRUE e linhas sem EQUIPE
  (ORIGEM = PROGRAMACAO). Sem conclusao programada, vale a data que a equipe digitou na celula
  (ORIGEM = MANUAL). Data gravada pelo robo que some da programacao nao vira manual.
- `RECURSO NECESSARIO`: Polidrill (programada na Plan_Polidrill de hoje em diante, ou citada na OBS),
  Retroescavadeira (OBS ou vistoria Retro=Sim), Forquilha (OBS), Linha viva (OBS "LV" ou vistoria).
- `OBSERVACOES` e a previsao manual sao lidas antes de regravar e devolvidas pela chave TRABALHO.
- Grava so valores (RAW) + reaplica formatos de numero; cores, filtro e validacao ficam na aba.
- Plan_Principal tem dois cabecalhos TRABALHO (K e BF): vale o primeiro.

### Etapa 4b: Gantt_Obras

Aba `Gantt_Obras`, so obras nao concluidas. O robo grava B2 (hoje), A:G (dados da obra) e a grade H6:CS
(90 dias, bloco `cronograma.gantt`); so o cabecalho de datas e formula (H4 = B2 - 14). Grade = codigo da
etapa programada em cada dia (Plan_Principal/Plan_Polidrill, ignorando REPROG.=TRUE e sem EQUIPE):
P Polidrill, I escavacao/implantacao, IL implantacao+lancamento, L lancamento de cabo, C conclusao,
? etapa desconhecida. Mesmo dia com 2 etapas: vale a mais avancada (C > L > IL > I > P).

- Resultado da execucao, dia ate D-1 (antes de hoje), REALIZADO PLANEJADO (R$) x PLANEJADO R$:
  0 = FRUSTRADA; > 0 e < 90% = PARCIAL; >= 90% (ou planejado vazio) = REALIZADA. Hoje/futuro:
  MOTIVO DA NAO CONCLUSAO preenchido = FRUSTRADA, senao PENDENTE (fica normal).
- REALIZADA vai com espaco de largura zero no fim (U+200B) -> letra verde em negrito via formatacao
  condicional (`RIGHT(H6;1)=UNICHAR(8203)`). Grade comeca em H (startCol 8); G = SINALIZAÇÃO.
- PARCIAL (< 90%, ou CONCLUSAO realizada com outro dia programado depois na mesma obra): sufixo
  U+200C -> letra ambar em fundo amarelo claro (`RIGHT(H6;1)=UNICHAR(8204)`).
- SINALIZAÇÃO (coluna L da Cronograma_Obras, G do Gantt; sinalizadas vao pro fim da lista na ordem
  Interesse ENEL, Paralisada, Cancelada): INTERESSE ENEL (CLIENTE da carteira
  vazio ou ENEL DISTRIBUIÇÃO CEARÁ; prazo simbolico, fora do indicador) e PARALISADA/CANCELADA (status). TRABALHO pintado:
  azul = Interesse ENEL, cinza = paralisada, cinza escuro riscado = cancelada. FORA DA TÉCNICA (APTA? da carteira) vem
  primeiro no texto ("FORA DA TÉCNICA / CANCELADA"); sozinha, fica laranja e entra no grupo do Interesse ENEL.
- Dia com varias equipes: frustrado so se todas frustraram. Frustrada vai com espaco no fim ("C ") ->
  letra vermelha via formatacao condicional.
- Barra (verde no prazo / vermelha apos o prazo) vai do dia seguinte a 1a execucao realizada (coluna
  oculta `1ª EXECUÇÃO` = N da Cronograma_Obras, mostrada na col D do Gantt) ate a previsao; sem execucao
  realizada, comeca hoje.
- Cores, marcador da DATA PRAZO e coluna de hoje sao formatacao condicional fixa na aba. `diasAntes`
  tem que bater com a formula H4.
