// ---- Etapa 4: aba Cronograma_Obras (cronologia e planejamento de conclusao das obras). ----
//
// Relatorio regerado a cada run a partir da Carteira_Planejador + Plan_Principal/Plan_Polidrill:
//   - escopo: carteira inteira (base bruta lida pelo BI), 1 linha por TRABALHO: abertas, depois
//     sinalizadas, depois concluidas; em cada grupo por DATA PRAZO;
//   - PREVISAO CONCLUSAO (PLAN) = maior DATA das linhas das abas de plano com ETAPA de conclusao
//     (CONCLUSAO, DESLIGAMENTO/CONCLUSAO), ignorando REPROG.=TRUE e linhas sem EQUIPE;
//   - colunas manuais (PREVISAO MANUAL, RECURSO ESPECIFICO, DETALHE, RESPONSAVEL) sao lidas da propria
//     aba ANTES de regravar e devolvidas pela chave TRABALHO, entao nao desalinham quando a lista muda.
// Grava so VALORES (RAW). Formatacao, filtro e cores condicionais ficam fixos na aba.
const { withRetry } = require("../lib/google");
const { normHeader } = require("./transform");
const { resolverColunas } = require("./colunas");
const { FORA_TECNICA } = require("./carteira");

const q = (name) => `'${String(name).replace(/'/g, "''")}'!`;
const vazio = (v) => v === "" || v === null || v === undefined;
const chave = (v) => (vazio(v) ? "" : String(v).trim());
const MS_DIA = 86400000;

// Data (dia civil no fuso tz) -> serial do Sheets (dias desde 30/12/1899).
function serialHoje(tz = "America/Sao_Paulo", agora = new Date()) {
  const [d, m, a] = new Intl.DateTimeFormat("pt-BR", { timeZone: tz, day: "2-digit", month: "2-digit", year: "numeric" })
    .format(agora)
    .split("/")
    .map(Number);
  return Math.round((Date.UTC(a, m - 1, d) - Date.UTC(1899, 11, 30)) / MS_DIA);
}

function serialParaTexto(s) {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(s) * MS_DIA);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
}

// Aceita serial numerico ou texto "dd/mm/aaaa"; senao null.
function paraSerial(v) {
  if (typeof v === "number" && isFinite(v) && v > 0) return Math.floor(v);
  const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(v ?? ""));
  if (!m) return null;
  return Math.round((Date.UTC(+m[3], +m[2] - 1, +m[1]) - Date.UTC(1899, 11, 30)) / MS_DIA);
}

// "Desligamento / Conclusão " -> "DESLIGAMENTO/CONCLUSÃO"
const normEtapa = (v) => normHeader(v).replace(/\s*\/\s*/g, "/");
const simVistoria = (v) => /^sim/i.test(String(v ?? "").trim());
const reprogramada = (v) => v === true || /^(true|verdadeiro)$/i.test(String(v ?? "").trim());

// Codigo curto da etapa pro Gantt (cabe numa coluna de 20px). Mesmo dia com 2 etapas: vale a
// primeira de PRIORIDADE_ETAPA (a mais avancada).
const PRIORIDADE_ETAPA = ["C", "L", "IL", "I", "P", "?"];
function codigoEtapa(etapa, polidrill) {
  if (polidrill) return "P";
  const e = normEtapa(etapa);
  if (e.includes("CONCLUS")) return "C";
  const imp = e.includes("ESCAV") || e.includes("IMPLANT");
  const lan = e.includes("LANÇ") || e.includes("LANC");
  if (imp && lan) return "IL";
  if (lan) return "L";
  if (imp) return "I";
  return "?";
}

// Execucao frustrada vai pra grade com um ESPACO no fim ("C "): aparece igual, mas a formatacao
// condicional da aba (RIGHT(celula;1)=" ") pinta a letra de vermelho.
const MARCA_FRUSTRADA = " ";
// Execucao realizada: espaco de largura zero no fim (invisivel); a regra RIGHT(celula;1)=UNICHAR(8203)
// deixa a letra verde e em negrito.
const MARCA_REALIZADA = "​";
// Execucao parcial (< 90% do planejado, ou conclusao com outro dia programado depois): sufixo U+200C
// (tambem invisivel) -> letra ambar via RIGHT(celula;1)=UNICHAR(8204).
const MARCA_PARCIAL = "‌";

// Grade do Gantt: 1 linha por obra (mesma ordem da aba Cronograma_Obras), 1 coluna por dia a partir
// de inicio; celula = codigo da etapa programada naquele dia (+ MARCA_FRUSTRADA se frustrou,
// + MARCA_REALIZADA se realizou), ou "".
function montarGantt({ trabalhos, planoIdx, inicio, nDias }) {
  return trabalhos.map((t) => {
    const dias = (planoIdx.get(chave(t)) || {}).dias;
    const linha = new Array(nDias).fill("");
    if (dias)
      for (const [d, x] of dias)
        if (d >= inicio && d < inicio + nDias) linha[d - inicio] =
          x.cod + (x.frustrada ? MARCA_FRUSTRADA : x.parcial ? MARCA_PARCIAL : x.realizada ? MARCA_REALIZADA : "");
    return linha;
  });
}

// "R$ 1.234,56" / 1234.56 / "" -> numero (vazio/lixo = 0).
function paraNumero(v) {
  if (typeof v === "number") return isFinite(v) ? v : 0;
  const s = String(v ?? "").replace(/[^\d,.-]/g, "");
  if (!s) return 0;
  const n = s.includes(",") ? Number(s.replace(/\./g, "").replace(",", ".")) : Number(s);
  return isFinite(n) ? n : 0;
}

// Resultado de uma linha de programacao (criterio do planejamento):
//   dia ate D-1 (data < hoje), pelo REALIZADO PLANEJADO (R$) x PLANEJADO R$:
//     realizado 0 -> FRUSTRADA; realizado < 90% do planejado -> PARCIAL; >= 90% -> REALIZADA
//     (planejado vazio/0 com realizado > 0 -> REALIZADA);
//   hoje ou futuro: MOTIVO DA NAO CONCLUSAO preenchido -> FRUSTRADA, senao PENDENTE.
const LIMIAR_REALIZADA = 0.9;
function resultadoExecucao(realizado, motivo, data, hoje, planejado) {
  if (data === null || data === undefined || data >= hoje) return vazio(chave(motivo)) ? "PENDENTE" : "FRUSTRADA";
  const r = paraNumero(realizado);
  if (r <= 0) return "FRUSTRADA";
  const p = paraNumero(planejado);
  return p > 0 && r < LIMIAR_REALIZADA * p ? "PARCIAL" : "REALIZADA";
}

// Linhas das abas de plano -> Map TRABALHO -> { conclusao, ultima, polidrill, polidrillData,
// primeiraExec, dias: Map(data -> { cod, frustrada, realizada, parcial }) }.
// parcial = execucao PARCIAL (< 90% do planejado) ou dia de CONCLUSAO (cod C) realizado mas com outro
// dia programado depois na obra.
// planos = [{ rows, idx: {reprog, data, equipe, trabalho, etapa, realizado, motivo}, polidrill }]
// Dia com varias linhas (equipes): frustrado so se TODAS frustraram; realizado se ALGUMA realizou;
// codigo = etapa mais avancada.
function indexarPlanos(planos, etapasConclusao, hoje) {
  const etapas = new Set(etapasConclusao.map(normEtapa));
  const out = new Map();
  for (const p of planos) {
    for (const r of p.rows) {
      const k = chave(r[p.idx.trabalho]);
      if (!k) continue;
      const e = out.get(k) || { conclusao: null, ultima: null, polidrill: false, polidrillData: null, primeiraExec: null };
      if (p.polidrill) e.polidrill = true;
      const data = paraSerial(r[p.idx.data]);
      const valida = data !== null && !reprogramada(r[p.idx.reprog]) && !vazio(chave(r[p.idx.equipe]));
      if (valida) {
        if (!e.dias) e.dias = new Map();
        const cod = codigoEtapa(r[p.idx.etapa], p.polidrill);
        const res = resultadoExecucao(r[p.idx.realizado], r[p.idx.motivo], data, hoje, r[p.idx.planejado]);
        if (res === "REALIZADA" || res === "PARCIAL") e.primeiraExec = e.primeiraExec === null ? data : Math.min(e.primeiraExec, data);
        const ant = e.dias.get(data);
        const melhor = !ant || PRIORIDADE_ETAPA.indexOf(cod) < PRIORIDADE_ETAPA.indexOf(ant.cod) ? cod : ant.cod;
        const frustrada = (ant ? ant.frustrada : true) && res === "FRUSTRADA";
        // Varias equipes no dia: vale o melhor resultado (realizada > parcial > frustrada).
        const realizada = (ant ? ant.realizada : false) || res === "REALIZADA";
        const parcialExec = (ant ? ant.parcialExec : false) || res === "PARCIAL";
        e.dias.set(data, { cod: melhor, frustrada, realizada, parcialExec });
        e.ultima = e.ultima === null ? data : Math.max(e.ultima, data);
        if (p.polidrill) e.polidrillData = e.polidrillData === null ? data : Math.max(e.polidrillData, data);
        if (etapas.has(normEtapa(r[p.idx.etapa])))
          e.conclusao = e.conclusao === null ? data : Math.max(e.conclusao, data);
      }
      out.set(k, e);
    }
  }
  for (const e of out.values()) {
    if (!e.dias) continue;
    const ultimoDia = Math.max(...e.dias.keys());
    for (const [d, x] of e.dias)
      x.parcial = !x.frustrada && ((x.parcialExec && !x.realizada) || (x.cod === "C" && x.realizada && d < ultimoDia));
  }
  return out;
}

// Recurso especifico detectado pelas observacoes, vistoria e presenca na Plan_Polidrill.
// Polidrill so conta se ainda vai ser usada (data na Plan_Polidrill >= hoje) ou se a OBS cita;
// Polidrill ja usada no passado (escavacao feita) nao e recurso pendente.
function recursoIdentificado({ obs, retroVist, lvVist, polidrillData, hoje }) {
  const o = String(obs ?? "").toUpperCase();
  const r = [];
  const polFutura = polidrillData !== null && polidrillData !== undefined && polidrillData >= hoje;
  if (polFutura || /POLIDRIL/.test(o)) r.push("Polidrill");
  if (retroVist || /\bRETRO/.test(o)) r.push("Retroescavadeira");
  if (/FORQUILHA/.test(o)) r.push("Forquilha");
  if (lvVist || /\bLV\b|LINHA VIVA/.test(o)) r.push("Linha viva");
  return r.join(", ");
}

// statusProprio: status que ja explica a falta de previsao (PARALISADA/CANCELADA) -> vira a SITUAÇÃO.
// Concluida: a SITUAÇÃO e sempre o proprio status. Sem DATA PRAZO nao ha o que comparar: SEM PRAZO.
function situacao({ prev, prazo, hoje, status = "", statusProprio = [], concluida = false }) {
  if (concluida) return String(status).trim().toUpperCase();
  if (prev === null) {
    const st = normHeader(status);
    if (st && statusProprio.map(normHeader).includes(st)) return String(status).trim().toUpperCase();
    return "SEM PREVISÃO";
  }
  if (prev < hoje) return "PREVISÃO VENCIDA";
  if (prazo === null) return "SEM PRAZO";
  if (prev <= prazo) return "DENTRO DO PRAZO";
  if (prazo < hoje) return "REGULARIZA EM " + serialParaTexto(prev);
  return "VAI ESTOURAR O PRAZO";
}

const SINAL_ENEL = "INTERESSE ENEL";
// Obra de interesse da ENEL: CLIENTE vazio ou a propria distribuidora (ignora acento, caixa e espacos).
const semAcento = (v) => normHeader(v).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const CLIENTE_ENEL = semAcento("ENEL DISTRIBUIÇÃO CEARÁ");
const interesseEnel = (cliente) => ["", CLIENTE_ENEL].includes(semAcento(cliente));

function sinalizacao({ cliente, status, statusProprio = [], tecnica }) {
  const out = [];
  if (normHeader(tecnica) === normHeader(FORA_TECNICA)) out.push(FORA_TECNICA);
  if (interesseEnel(cliente)) out.push(SINAL_ENEL);
  const st = normHeader(status);
  if (st && statusProprio.map(normHeader).includes(st)) out.push(String(status).trim().toUpperCase());
  return out.join(" / ");
}

// Cabecalho da aba (ordem = ordem das colunas). Visao enxuta pra apresentar a concessionaria.
// PREVISÃO DE CONCLUSÃO: o robo grava a data da programacao (ORIGEM = PROGRAMAÇÃO); se a obra nao tem
// conclusao programada, vale a data que a equipe digitou na celula (ORIGEM = MANUAL). ORIGEM fica oculta.
// manual = lida antes de regravar e devolvida pela chave TRABALHO.
const ORIGEM_PLAN = "PROGRAMAÇÃO";
const ORIGEM_MANUAL = "MANUAL";
const COLUNAS = [
  { h: "TRABALHO" },
  { h: "CATEGORIA" },
  { h: "STATUS EXECUÇÃO" },
  { h: "MUNICÍPIO" },
  { h: "TIPO DE PRIORIDADE" },
  { h: "DATA PRAZO" },
  { h: "DIAS P/ PRAZO" },
  { h: "PREVISÃO DE CONCLUSÃO", manual: true },
  { h: "SITUAÇÃO" },
  { h: "RECURSO NECESSÁRIO" },
  { h: "OBSERVAÇÕES", manual: true },
  // INTERESSE ENEL (CLIENTE da carteira vazio ou ENEL: prazo simbolico, fora do indicador) e
  // PARALISADA/CANCELADA (status); FORA DA TÉCNICA (coluna APTA? da carteira). Varios -> " / ".
  { h: "SINALIZAÇÃO" },
  { h: "ORIGEM DA PREVISÃO", manual: true },
  // Data da 1a execucao REALIZADA ou PARCIAL (ver resultadoExecucao). Oculta; o Gantt comeca a barra no dia seguinte.
  { h: "1ª EXECUÇÃO" },
];
const HEADER = COLUNAS.map((c) => c.h);
const MANUAIS = COLUNAS.filter((c) => c.manual).map((c) => c.h);

// carteira: { rows, idx } (idx por nome logico); planoIdx = saida de indexarPlanos;
// manual: Map TRABALHO -> { [header]: valor }.
// Devolve tambem abertas = quantas linhas do inicio de rows nao sao concluidas (as que vao pro Gantt).
function montarCronograma({ carteira, planoIdx, manual, hoje, janelaDias = 45, prefixoConcluido, statusProprio = [] }) {
  const pref = normHeader(prefixoConcluido);
  const ix = carteira.idx;
  const vistos = new Set();
  const duplicados = [];
  const itens = [];

  for (const r of carteira.rows) {
    const k = chave(r[ix.trabalho]);
    if (!k) continue;
    const st = normHeader(r[ix.status]);
    const concluida = !!pref && st.startsWith(pref);
    const prazo = paraSerial(r[ix.prazo]);
    if (vistos.has(k)) {
      duplicados.push(k);
      continue;
    }
    vistos.add(k);

    const p = planoIdx.get(k) || { conclusao: null, ultima: null, polidrill: false, polidrillData: null, primeiraExec: null };
    const m = manual.get(k) || {};
    // Data na celula so e manual se o robo nao a gravou como PROGRAMAÇÃO na rodada anterior.
    const prevManual = m["ORIGEM DA PREVISÃO"] === ORIGEM_PLAN ? null : paraSerial(m["PREVISÃO DE CONCLUSÃO"]);
    const prev = p.conclusao !== null ? p.conclusao : prevManual;
    const obs = r[ix.obs] ?? "";
    const sinal = sinalizacao({ cliente: r[ix.cliente], status: r[ix.status], statusProprio, tecnica: ix.tecnica === undefined ? "" : r[ix.tecnica] });

    const linha = {
      "TRABALHO": typeof r[ix.trabalho] === "number" ? r[ix.trabalho] : k,
      "CATEGORIA": concluida ? "CONCLUÍDA" : prazo === null ? "SEM PRAZO" : prazo < hoje ? "ATRASADA" : "A VENCER",
      "STATUS EXECUÇÃO": r[ix.status] ?? "",
      "MUNICÍPIO": r[ix.municipio] ?? "",
      "TIPO DE PRIORIDADE": r[ix.prioridade] ?? "",
      "DATA PRAZO": prazo ?? "",
      "DIAS P/ PRAZO": concluida || prazo === null ? "" : prazo - hoje,
      "PREVISÃO DE CONCLUSÃO": prev ?? "",
      "SITUAÇÃO": situacao({ prev, prazo, hoje, status: r[ix.status], statusProprio, concluida }),
      "RECURSO NECESSÁRIO": concluida ? "" : recursoIdentificado({
        obs,
        retroVist: simVistoria(r[ix.retro]),
        lvVist: simVistoria(r[ix.lv]),
        polidrillData: p.polidrillData,
        hoje,
      }),
      "OBSERVAÇÕES": m["OBSERVAÇÕES"] ?? "",
      "SINALIZAÇÃO": sinal,
      "ORIGEM DA PREVISÃO": p.conclusao !== null ? ORIGEM_PLAN : prevManual !== null ? ORIGEM_MANUAL : "",
      "1ª EXECUÇÃO": p.primeiraExec ?? "",
    };
    itens.push({ prazo, k, linha, concluida, atrasada: !concluida && prazo !== null && prazo < hoje, prev, semPrev: linha["SITUAÇÃO"] === "SEM PREVISÃO", sinal });
  }

  // Normais, depois Interesse ENEL / Fora da Tecnica, Paralisada, Cancelada e, por ultimo, Concluidas; dentro do grupo,
  // por prazo (sem prazo no fim). Concluidas no fim: o Gantt usa so as primeiras linhas.
  const grupo = (i) => (i.concluida ? 4 : i.sinal.includes("CANCELADA") ? 3 : i.sinal.includes("PARALISADA") ? 2 : i.sinal ? 1 : 0);
  itens.sort((a, b) => grupo(a) - grupo(b) || (a.prazo ?? 1e9) - (b.prazo ?? 1e9) || a.k.localeCompare(b.k));
  const rows = itens.map((it) => HEADER.map((h) => linha0(it.linha[h])));

  // Resumo do topo (linhas 1..4): so abertas atrasadas ou que vencem ate hoje + janelaDias. Nao filtra a lista.
  const limite = hoje + janelaDias;
  const recorte = itens.filter((i) => !i.concluida && i.prazo !== null && i.prazo <= limite);
  const atrasadas = recorte.filter((i) => i.atrasada);
  // Paralisada/cancelada sem previsao nao trava a data de regularizacao (situacao propria).
  const semPrevAtrasadas = atrasadas.filter((i) => i.semPrev).length;
  const comPrev = atrasadas.filter((i) => i.prev !== null);
  const conta = (s) => recorte.filter((i) => i.linha["SITUAÇÃO"].startsWith(s)).length;
  const resumo = {
    hoje,
    limite,
    total: recorte.length, // obras no recorte
    carteira: itens.length,
    concluidas: itens.filter((i) => i.concluida).length,
    atrasadas: atrasadas.length,
    vencem: recorte.length - atrasadas.length,
    semPrevisao: conta("SEM PREVISÃO"),
    vaoEstourar: conta("VAI ESTOURAR"),
    previsaoVencida: conta("PREVISÃO VENCIDA"),
    interesseEnel: recorte.filter((i) => i.sinal.includes(SINAL_ENEL)).length,
    paralisadas: recorte.filter((i) => i.sinal.includes("PARALISADA")).length,
    canceladas: recorte.filter((i) => i.sinal.includes("CANCELADA")).length,
    regularizacao: semPrevAtrasadas
      ? `Falta previsão em ${semPrevAtrasadas} obra(s)`
      : comPrev.length
        ? Math.max(...comPrev.map((i) => i.prev))
        : atrasadas.length
          ? "Sem previsão"
          : "Sem atrasadas",
  };
  const abertas = itens.length - resumo.concluidas;
  // Manuais de obras que sairam da carteira: so pra log.
  const saidas = [...manual.keys()].filter((k) => !vistos.has(k));
  return { rows, abertas, resumo, duplicados, saidas };
}
const linha0 = (v) => (v === null || v === undefined ? "" : v);

// Linhas 1..4 da aba (posicoes fixas, nao mudar). D2/F2 sao so informativos: o robo regrava a cada run.
function blocoTopo(resumo, carimbo) {
  const dias = resumo.limite - resumo.hoje;
  return [
    [`Cronograma de conclusão de obras: atrasadas e vencimento nos próximos ${dias} dias`],
    [
      "Atualizado em", carimbo, "Data base", resumo.hoje, "Limite", resumo.limite, "Obras no recorte", resumo.total,
      "Interesse ENEL", resumo.interesseEnel, "Paralisadas", resumo.paralisadas, "Canceladas", resumo.canceladas,
    ],
    [
      "Atrasadas", resumo.atrasadas,
      "Vencem até o limite", resumo.vencem,
      "Sem previsão", resumo.semPrevisao,
      "Vão estourar o prazo", resumo.vaoEstourar,
      "Regularização das atrasadas até", resumo.regularizacao,
    ],
    ["Previsão de conclusão conforme programação de execução. Dias negativos = dias de atraso."],
  ];
}

// ----------------------------------------------------------------- I/O

async function lerAba(sheets, spreadsheetId, aba, headerRow) {
  const r = await withRetry(
    () =>
      sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `${q(aba)}A${headerRow}:ZZ`,
        valueRenderOption: "UNFORMATTED_VALUE",
        dateTimeRenderOption: "SERIAL_NUMBER",
      }),
    { label: `cronograma-get-${aba}` }
  );
  const v = r.data.values || [];
  return { header: v[0] || [], rows: v.slice(1) };
}

// nomes logicos -> indice 0-based. Carteira: resolverColunas (erro se faltar/duplicar).
// Abas de plano: primeira ocorrencia (Plan_Principal tem "TRABALHO" em K e de novo em BF).
function indices(header, mapa, ctx, { primeira = false } = {}) {
  const out = {};
  if (primeira) {
    const h = header.map(normHeader);
    const falta = [];
    for (const [k, nome] of Object.entries(mapa)) {
      out[k] = h.indexOf(normHeader(nome));
      if (out[k] < 0) falta.push(nome);
    }
    if (falta.length) throw new Error(`[colunas ${ctx}] cabecalho nao bate. Faltando: ${falta.join(" | ")}. Nada foi gravado.`);
    return out;
  }
  const pos = resolverColunas(header, Object.values(mapa), ctx);
  for (const [k, nome] of Object.entries(mapa)) out[k] = pos[nome] - 1;
  return out;
}

async function atualizarCronograma(sheets, cfg, { dryRun, stampNow }) {
  const cc = cfg.cronograma;
  if (!cc || !cc.enabled) return;
  const id = cc.spreadsheetId;
  const hoje = serialHoje(cfg.timezone);

  const cart = await lerAba(sheets, id, cc.carteira.sheet, cc.carteira.headerRow);
  const carteira = { rows: cart.rows, idx: indices(cart.header, cc.carteira.colunas, "cronograma/carteira") };

  const planos = [];
  for (const p of cc.planos) {
    const a = await lerAba(sheets, id, p.sheet, p.headerRow);
    planos.push({ rows: a.rows, idx: indices(a.header, cc.planoColunas, `cronograma/${p.sheet}`, { primeira: true }), polidrill: !!p.polidrill });
  }
  const planoIdx = indexarPlanos(planos, cc.etapasConclusao, hoje);

  // Manuais atuais da propria aba (pode estar vazia na 1a vez).
  const atual = await lerAba(sheets, id, cc.sheet, cc.headerRow);
  const manual = new Map();
  const hAtual = atual.header.map(normHeader);
  const iTrab = hAtual.indexOf(normHeader("TRABALHO"));
  if (iTrab >= 0) {
    const iMan = MANUAIS.map((h) => [h, hAtual.indexOf(normHeader(h))]).filter(([, i]) => i >= 0);
    for (const r of atual.rows) {
      const k = chave(r[iTrab]);
      if (!k) continue;
      const m = {};
      let algum = false;
      for (const [h, i] of iMan) {
        if (!vazio(r[i])) {
          m[h] = r[i];
          algum = true;
        }
      }
      // Linha so com a data que o proprio robo gravou nao e dado manual.
      const soRobo = m["ORIGEM DA PREVISÃO"] === ORIGEM_PLAN && vazio(m["OBSERVAÇÕES"]);
      if (algum && !soRobo) manual.set(k, m);
    }
  }

  const { rows, abertas, resumo, duplicados, saidas } = montarCronograma({
    carteira,
    planoIdx,
    manual,
    hoje,
    janelaDias: Number(cc.janelaDias) || 45,
    prefixoConcluido: cc.prefixoConcluido,
    statusProprio: cc.statusSituacaoPropria || [],
  });
  console.log(
    `[cronograma] ${resumo.carteira} obra(s), ${resumo.concluidas} concluida(s). Resumo ate ${serialParaTexto(resumo.limite)}: ${resumo.total} no recorte, ` +
      `${resumo.atrasadas} atrasada(s), ${resumo.vencem} a vencer, ${resumo.semPrevisao} sem previsao; ${manual.size} TRABALHO com dado manual.`
  );
  if (duplicados.length) console.warn(`[cronograma] TRABALHO duplicado na carteira (vale a 1a linha): ${[...new Set(duplicados)].join(", ")}`);
  if (saidas.length) console.log(`[cronograma] sairam da carteira com dado manual (descartado): ${saidas.join(", ")}`);

  if (dryRun) {
    console.log(`[dry-run] cronograma 1a linha: ${JSON.stringify(rows[0] || [])}`);
    return;
  }

  const carimbo = stampNow(cfg.timezone);
  const a1 = q(cc.sheet);
  const fim = cc.startRow + rows.length - 1;
  const largura = HEADER.length;
  const ultimaCol = String.fromCharCode(64 + largura); // ate Z (21 col = U)

  // Grade suficiente.
  const meta = await withRetry(
    () => sheets.spreadsheets.get({ spreadsheetId: id, fields: "sheets.properties(sheetId,title,gridProperties.rowCount)" }),
    { label: "cronograma-meta" }
  );
  const props = meta.data.sheets.map((s) => s.properties).find((p) => p.title === cc.sheet);
  if (!props) throw new Error(`[cronograma] aba "${cc.sheet}" nao encontrada.`);
  const falta = fim - props.gridProperties.rowCount;
  if (falta > 0)
    await withRetry(
      () =>
        sheets.spreadsheets.batchUpdate({
          spreadsheetId: id,
          requestBody: { requests: [{ appendDimension: { sheetId: props.sheetId, dimension: "ROWS", length: falta + 20 } }] },
        }),
      { label: "cronograma-append" }
    );

  await withRetry(
    () => sheets.spreadsheets.values.clear({ spreadsheetId: id, range: `${a1}A1:${ultimaCol}` }),
    { label: "cronograma-clear" }
  );
  const data = [
    { range: `${a1}A1`, values: blocoTopo(resumo, carimbo) },
    { range: `${a1}A${cc.headerRow}`, values: [HEADER] },
  ];
  if (rows.length) data.push({ range: `${a1}A${cc.startRow}`, values: rows });
  await withRetry(
    () => sheets.spreadsheets.values.batchUpdate({ spreadsheetId: id, requestBody: { valueInputOption: "RAW", data } }),
    { label: "cronograma-write" }
  );
  // Reaplica formatos de numero (colar/digitar por cima costuma apagar). Colunas por posicao no HEADER.
  const fmt = (r1, r2, c1, c2, numberFormat) => ({
    repeatCell: {
      range: { sheetId: props.sheetId, startRowIndex: r1, endRowIndex: r2, startColumnIndex: c1, endColumnIndex: c2 },
      cell: { userEnteredFormat: { numberFormat } },
      fields: "userEnteredFormat.numberFormat",
    },
  });
  const DATA = { type: "DATE", pattern: "dd/MM/yyyy" };
  const c = (h) => HEADER.indexOf(h);
  const r0 = cc.startRow - 1;
  const r1 = Math.max(fim, cc.startRow);
  await withRetry(
    () =>
      sheets.spreadsheets.batchUpdate({
        spreadsheetId: id,
        requestBody: {
          requests: [
            fmt(1, 2, 3, 4, DATA),
            fmt(1, 2, 5, 6, DATA),
            fmt(2, 3, 9, 10, DATA), // J3 = regularizacao das atrasadas
            fmt(r0, r1, c("DATA PRAZO"), c("DATA PRAZO") + 1, DATA),
            fmt(r0, r1, c("DIAS P/ PRAZO"), c("DIAS P/ PRAZO") + 1, { type: "NUMBER", pattern: "0" }),
            fmt(r0, r1, c("PREVISÃO DE CONCLUSÃO"), c("PREVISÃO DE CONCLUSÃO") + 1, DATA),
            fmt(r0, r1, c("1ª EXECUÇÃO"), c("1ª EXECUÇÃO") + 1, DATA),
          ],
        },
      }),
    { label: "cronograma-formatos" }
  );
  console.log(`[cronograma] gravado ${rows.length} linha(s) em ${cc.sheet}.`);

  await atualizarGantt(sheets, cfg, { rows: rows.slice(0, abertas), planoIdx, hoje });
}

// Etapa 4b: grade de etapas da aba Gantt_Obras (so obras nao concluidas). O robo grava A:G (dados da obra) e a grade de
// dias juntos, entao ordenar/filtrar a Cronograma_Obras nao desalinha o Gantt. Grava tambem B2 (hoje);
// o cabecalho de datas sao formulas da aba a partir de B2: o 1o dia tem que ser B2 - diasAntes.
const COLUNAS_GANTT = ["TRABALHO", "CATEGORIA", "DATA PRAZO", "1ª EXECUÇÃO", "PREVISÃO DE CONCLUSÃO", "SITUAÇÃO", "SINALIZAÇÃO"];
async function atualizarGantt(sheets, cfg, { rows, planoIdx, hoje }) {
  const g = cfg.cronograma.gantt;
  if (!g || !g.enabled) return;
  const id = cfg.cronograma.spreadsheetId;
  const inicio = hoje - (Number(g.diasAntes) || 0);
  const nDias = Number(g.nDias);
  const grade = montarGantt({ trabalhos: rows.map((r) => r[0]), planoIdx, inicio, nDias });
  const iCols = COLUNAS_GANTT.map((h) => HEADER.indexOf(h));
  if (g.startCol !== iCols.length + 1) throw new Error(`[gantt] startCol ${g.startCol} nao bate com ${iCols.length} colunas de dados.`);
  const linhas = rows.map((r, i) => [...iCols.map((c) => r[c]), ...grade[i]]);
  const { numToCol } = require("./carteira");
  const c2 = numToCol(g.startCol + nDias - 1);
  const a1 = q(g.sheet);
  await withRetry(
    () => sheets.spreadsheets.values.clear({ spreadsheetId: id, range: `${a1}A${g.startRow}:${c2}` }),
    { label: "gantt-clear" }
  );
  await withRetry(
    () =>
      sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: id,
        requestBody: {
          valueInputOption: "RAW",
          data: [{ range: `${a1}B2`, values: [[hoje]] }, ...(linhas.length ? [{ range: `${a1}A${g.startRow}`, values: linhas }] : [])],
        },
      }),
    { label: "gantt-write" }
  );
  // Formato de data em C:E (DATA PRAZO, 1ª EXECUÇÃO, PREVISÃO): valor gravado nao herda formato como a formula.
  const meta = await withRetry(
    () => sheets.spreadsheets.get({ spreadsheetId: id, fields: "sheets.properties(sheetId,title)" }),
    { label: "gantt-meta" }
  );
  const aba = meta.data.sheets.map((x) => x.properties).find((x) => x.title === g.sheet);
  if (linhas.length)
    await withRetry(
      () =>
        sheets.spreadsheets.batchUpdate({
          spreadsheetId: id,
          requestBody: {
            requests: [
              {
                repeatCell: {
                  range: { sheetId: aba.sheetId, startRowIndex: g.startRow - 1, endRowIndex: g.startRow - 1 + linhas.length, startColumnIndex: 2, endColumnIndex: 5 },
                  cell: { userEnteredFormat: { numberFormat: { type: "DATE", pattern: "dd/MM/yy" } } },
                  fields: "userEnteredFormat.numberFormat",
                },
              },
            ],
          },
        }),
      { label: "gantt-formatos" }
    );
  const marcados = grade.reduce((n, l) => n + l.filter(Boolean).length, 0);
  console.log(`[gantt] ${grade.length} linha(s) x ${nDias} dia(s) a partir de ${serialParaTexto(inicio)}; ${marcados} dia(s) com etapa.`);
}

module.exports = {
  atualizarCronograma,
  montarCronograma,
  montarGantt,
  codigoEtapa,
  resultadoExecucao,
  sinalizacao,
  MARCA_REALIZADA,
  MARCA_PARCIAL,
  paraNumero,
  indexarPlanos,
  recursoIdentificado,
  situacao,
  serialHoje,
  serialParaTexto,
  paraSerial,
  HEADER,
  MANUAIS,
};
