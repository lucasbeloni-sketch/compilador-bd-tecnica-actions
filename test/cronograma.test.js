const { test } = require("node:test");
const assert = require("node:assert");
const {
  montarCronograma,
  montarGantt,
  codigoEtapa,
  resultadoExecucao,
  sinalizacao,
  MARCA_REALIZADA,
  MARCA_PARCIAL,
  indexarPlanos,
  recursoIdentificado,
  situacao,
  serialHoje,
  serialParaTexto,
  paraSerial,
  HEADER,
} = require("../src/cronograma");

const HOJE = paraSerial("01/12/2026");

test("serial: 01/12/2026 ida e volta; serialHoje no fuso de SP", () => {
  assert.equal(serialParaTexto(HOJE), "01/12/2026");
  assert.equal(paraSerial(HOJE + 0.7), HOJE);
  // 02:00 UTC de 02/12 ainda e 01/12 em Sao Paulo
  assert.equal(serialHoje("America/Sao_Paulo", new Date(Date.UTC(2026, 11, 2, 2, 0))), HOJE);
});

const planoIdx = { reprog: 0, data: 1, equipe: 2, trabalho: 3, etapa: 4, realizado: 5, motivo: 6, planejado: 7 };

test("indexarPlanos: conclusao = maior data com etapa de conclusao; ignora REPROG e sem equipe", () => {
  const d = (s) => paraSerial(s);
  const principal = [
    [false, d("05/12/2026"), "EQ1", 111, "ESCAVAÇÃO/IMPLANTAÇÃO"],
    [false, d("10/12/2026"), "EQ1", 111, "CONCLUSÃO"],
    [true, d("20/12/2026"), "EQ1", 111, "CONCLUSÃO"], // reprogramada: ignora
    [false, d("22/12/2026"), "", 111, "CONCLUSÃO"], // sem equipe: ignora
    [false, d("15/12/2026"), "EQ2", "222", "Desligamento / Conclusão"],
    [false, "", "EQ2", 333, "CONCLUSÃO"], // sem data
  ];
  const poli = [[false, d("03/12/2026"), "POL", 444, "ESCAVAÇÃO"]];
  const m = indexarPlanos(
    [
      { rows: principal, idx: planoIdx, polidrill: false },
      { rows: poli, idx: planoIdx, polidrill: true },
    ],
    ["CONCLUSÃO", "DESLIGAMENTO/CONCLUSÃO"],
    HOJE
  );
  const t111 = m.get("111");
  assert.equal(t111.conclusao, d("10/12/2026"));
  assert.equal(t111.ultima, d("10/12/2026"));
  assert.deepEqual([...t111.dias].map(([k, v]) => [k, v.cod]), [[d("05/12/2026"), "I"], [d("10/12/2026"), "C"]]); // reprog/sem equipe fora
  assert.equal(m.get("222").conclusao, d("15/12/2026"));
  assert.equal(m.get("333").conclusao, null);
  assert.equal(m.get("444").polidrillData, d("03/12/2026"));
  assert.deepEqual([...m.get("444").dias].map(([k, v]) => [k, v.cod]), [[d("03/12/2026"), "P"]]);
});

test("recursoIdentificado: Polidrill so se futura ou citada; obs e vistoria", () => {
  const h = HOJE;
  assert.equal(recursoIdentificado({ obs: "DESL BT - NECESSÁRIO RETRO ESCAVADEIRA", polidrillData: h + 2, hoje: h }), "Polidrill, Retroescavadeira");
  assert.equal(recursoIdentificado({ obs: "", polidrillData: h - 2, hoje: h }), ""); // ja escavou
  assert.equal(recursoIdentificado({ obs: "AGUARDANDO POLIDRIL QUEBRADA", polidrillData: null, hoje: h }), "Polidrill");
  assert.equal(recursoIdentificado({ obs: "NECESSÁRIO O USO DA FORQUILHA", hoje: h }), "Forquilha");
  assert.equal(recursoIdentificado({ obs: "01 LV + 01 LM", hoje: h }), "Linha viva");
  assert.equal(recursoIdentificado({ obs: "SOLVENTE", retroVist: false, hoje: h }), "");
});

test("situacao", () => {
  assert.equal(situacao({ prev: null, prazo: HOJE, hoje: HOJE }), "SEM PREVISÃO");
  assert.equal(situacao({ prev: HOJE - 1, prazo: HOJE + 5, hoje: HOJE }), "PREVISÃO VENCIDA");
  assert.equal(situacao({ prev: HOJE + 3, prazo: HOJE + 5, hoje: HOJE }), "DENTRO DO PRAZO");
  assert.equal(situacao({ prev: HOJE + 3, prazo: HOJE - 10, hoje: HOJE }), "REGULARIZA EM 04/12/2026");
  assert.equal(situacao({ prev: HOJE + 9, prazo: HOJE + 5, hoje: HOJE }), "VAI ESTOURAR O PRAZO");
  const sp = ["PARALISADA", "CANCELADA"];
  assert.equal(situacao({ prev: null, prazo: HOJE, hoje: HOJE, status: "Paralisada ", statusProprio: sp }), "PARALISADA");
  assert.equal(situacao({ prev: null, prazo: HOJE, hoje: HOJE, status: "CANCELADA", statusProprio: sp }), "CANCELADA");
  assert.equal(situacao({ prev: null, prazo: HOJE, hoje: HOJE, status: "PROGRAMADA", statusProprio: sp }), "SEM PREVISÃO");
  assert.equal(situacao({ prev: HOJE + 3, prazo: HOJE + 5, hoje: HOJE, status: "PARALISADA", statusProprio: sp }), "DENTRO DO PRAZO");
});

test("montarCronograma: carteira inteira, ordem, previsao (programacao x manual) e obs por TRABALHO", () => {
  const idx = { trabalho: 0, status: 1, municipio: 2, prazo: 3, prioridade: 4, obs: 5, retro: 6, lv: 7, cliente: 8 };
  const L = (t, st, prazo, extra = {}) => [t, st, "MAURITI", prazo, "FLUXO", extra.obs || "", extra.retro || "", "", "FULANO"];
  const rows = [
    L(1, "PROGRAMADA", HOJE + 10),
    L(2, "CANCELADA", HOJE - 10),
    L(3, "CONCLUÍDA/ANEXADA", HOJE - 10),
    L(4, "PARALISADA", HOJE - 30, { retro: "Sim, maquinario" }),
    L(5, "SEM PROGRAMAR", HOJE + 400), // prazo distante tambem entra
    L(6, "PROGRAMADA", HOJE + 45),
    L(7, "PROGRAMADA", HOJE + 20),
    L(4, "PROGRAMADA", HOJE - 30), // duplicado
    L(8, "PROGRAMADA", ""), // sem prazo
  ];
  const plano = new Map([["1", { conclusao: HOJE + 5, ultima: HOJE + 5, polidrill: false, polidrillData: null }]]);
  const manual = new Map([
    // 4: data digitada pela equipe (sem origem) -> manual
    ["4", { "OBSERVAÇÕES": "Aguardando desligamento", "PREVISÃO DE CONCLUSÃO": HOJE + 20 }],
    // 1: data que o robo gravou -> programacao continua valendo
    ["1", { "PREVISÃO DE CONCLUSÃO": HOJE + 99, "ORIGEM DA PREVISÃO": "PROGRAMAÇÃO" }],
    // 7: tinha data da programacao e ela sumiu (reprogramada) -> nao vira manual
    ["7", { "PREVISÃO DE CONCLUSÃO": HOJE + 3, "ORIGEM DA PREVISÃO": "PROGRAMAÇÃO" }],
    ["99", { "OBSERVAÇÕES": "Saiu" }],
  ]);
  const r = montarCronograma({
    carteira: { rows, idx },
    planoIdx: plano,
    manual,
    hoje: HOJE,
    prefixoConcluido: "CONC",
    statusProprio: ["PARALISADA", "CANCELADA"],
  });
  const col = (h) => HEADER.indexOf(h);
  assert.deepEqual(r.rows.map((x) => x[0]), [1, 7, 6, 5, 8, 4, 2, 3]);
  assert.equal(r.abertas, 7); // so a 3 e concluida
  assert.deepEqual(r.duplicados, ["4"]);
  assert.deepEqual(r.saidas, ["99"]);
  const [o1, o7, o6, , o8, o4, , o3] = r.rows;
  assert.equal(o4[col("CATEGORIA")], "ATRASADA");
  assert.equal(o4[col("DIAS P/ PRAZO")], -30);
  assert.equal(o4[col("OBSERVAÇÕES")], "Aguardando desligamento");
  assert.equal(o4[col("PREVISÃO DE CONCLUSÃO")], HOJE + 20);
  assert.equal(o4[col("ORIGEM DA PREVISÃO")], "MANUAL");
  assert.equal(o4[col("SITUAÇÃO")], "REGULARIZA EM 21/12/2026");
  assert.equal(o4[col("RECURSO NECESSÁRIO")], "Retroescavadeira");
  assert.equal(o1[col("CATEGORIA")], "A VENCER");
  assert.equal(o1[col("PREVISÃO DE CONCLUSÃO")], HOJE + 5);
  assert.equal(o1[col("ORIGEM DA PREVISÃO")], "PROGRAMAÇÃO");
  assert.equal(o1[col("SITUAÇÃO")], "DENTRO DO PRAZO");
  assert.equal(o7[col("PREVISÃO DE CONCLUSÃO")], "");
  assert.equal(o7[col("SITUAÇÃO")], "SEM PREVISÃO");
  assert.equal(o6[col("ORIGEM DA PREVISÃO")], "");
  assert.equal(o8[col("CATEGORIA")], "SEM PRAZO");
  assert.equal(o8[col("DATA PRAZO")], "");
  assert.equal(o8[col("DIAS P/ PRAZO")], "");
  assert.equal(o3[col("CATEGORIA")], "CONCLUÍDA");
  assert.equal(o3[col("SITUAÇÃO")], "CONCLUÍDA/ANEXADA");
  assert.equal(o3[col("DATA PRAZO")], HOJE - 10);
  assert.equal(o3[col("DIAS P/ PRAZO")], "");
// resumo do topo: so abertas com prazo ate hoje + 45 (fora: 3 concluida, 5 distante, 8 sem prazo)
  const { total, atrasadas, vencem, semPrevisao, carteira, concluidas, limite, regularizacao } = r.resumo;
  assert.deepEqual({ total, atrasadas, vencem, semPrevisao, carteira, concluidas }, { total: 5, atrasadas: 2, vencem: 3, semPrevisao: 2, carteira: 8, concluidas: 1 });
  assert.equal(limite, HOJE + 45);
  assert.equal(regularizacao, HOJE + 20);
});

test("codigoEtapa: etapas da Plan_Principal/Polidrill", () => {
  assert.equal(codigoEtapa("ESCAVAÇÃO/IMPLANTAÇÃO", false), "I");
  assert.equal(codigoEtapa("IMPLANTAÇÃO", false), "I");
  assert.equal(codigoEtapa("ESCAVAÇÃO/IMPLANTAÇÃO/LANÇAMENTO", false), "IL");
  assert.equal(codigoEtapa("LANÇAMENTO DE CABO", false), "L");
  assert.equal(codigoEtapa("CONCLUSÃO", false), "C");
  assert.equal(codigoEtapa("Desligamento / Conclusão", false), "C");
  assert.equal(codigoEtapa("ESCAVAÇÃO", true), "P");
  assert.equal(codigoEtapa("", false), "?");
});

test("indexarPlanos: mesmo dia com 2 etapas fica a mais avancada", () => {
  const d = paraSerial("05/12/2026");
  const m = indexarPlanos(
    [
      { rows: [[false, d, "EQ", 1, "CONCLUSÃO"]], idx: planoIdx, polidrill: false },
      { rows: [[false, d, "POL", 1, "ESCAVAÇÃO"]], idx: planoIdx, polidrill: true },
    ],
    ["CONCLUSÃO"],
    HOJE
  );
  assert.equal(m.get("1").dias.get(d).cod, "C");
});

test("montarGantt: grade por obra a partir do inicio, fora da janela ignorado", () => {
  const ini = HOJE - 2;
  const planos = new Map([
    ["10", { dias: new Map([[HOJE - 3, { cod: "I" }], [HOJE - 1, { cod: "I", frustrada: true }], [HOJE, { cod: "L" }], [HOJE + 2, { cod: "C" }]]) }],
  ]);
  const g = montarGantt({ trabalhos: [10, 20], planoIdx: planos, inicio: ini, nDias: 5 });
  assert.deepEqual(g, [["", "I ", "L", "", "C"], ["", "", "", "", ""]]);
});

test("resultadoExecucao: ate D-1 decide realizado x planejado; hoje/futuro so motivo", () => {
  const ontem = HOJE - 1;
  assert.equal(resultadoExecucao(0, "", ontem, HOJE, 1000), "FRUSTRADA");
  assert.equal(resultadoExecucao("", "GESTÃO | VEÍCULO", HOJE - 10, HOJE, 1000), "FRUSTRADA");
  assert.equal(resultadoExecucao(500, "ENEL | FALTA DE MATERIAL", ontem, HOJE, 1000), "PARCIAL");
  assert.equal(resultadoExecucao(899.99, "", ontem, HOJE, 1000), "PARCIAL");
  assert.equal(resultadoExecucao(900, "", ontem, HOJE, 1000), "REALIZADA");
  assert.equal(resultadoExecucao("R$ 1.234,56", "", ontem, HOJE, ""), "REALIZADA"); // sem planejado
  assert.equal(resultadoExecucao(0, "GESTÃO | VEÍCULO", HOJE + 3, HOJE, 1000), "FRUSTRADA");
  assert.equal(resultadoExecucao(0, "", HOJE, HOJE, 1000), "PENDENTE");
  assert.equal(resultadoExecucao(5000, "", HOJE + 2, HOJE, 1000), "PENDENTE");
});

test("indexarPlanos: frustrada so se todas as equipes do dia frustraram; 1a execucao realizada", () => {
  const d = (s) => paraSerial(s);
  const rows = [
    [false, d("20/11/2026"), "EQ1", 5, "ESCAVAÇÃO/IMPLANTAÇÃO", 0, "GESTÃO OPERACIONAL | VEÍCULO"],
    [false, d("27/11/2026"), "EQ1", 5, "ESCAVAÇÃO/IMPLANTAÇÃO", 0, "ENEL | FALTA DE MATERIAL"],
    [false, d("27/11/2026"), "EQ2", 5, "ESCAVAÇÃO/IMPLANTAÇÃO", 9000, ""],
    [false, d("10/12/2026"), "EQ1", 5, "CONCLUSÃO", "", ""],
  ];
  const m = indexarPlanos([{ rows, idx: planoIdx, polidrill: false }], ["CONCLUSÃO"], HOJE).get("5");
  assert.equal(m.dias.get(d("20/11/2026")).frustrada, true);
  assert.equal(m.dias.get(d("27/11/2026")).frustrada, false);
  assert.equal(m.dias.get(d("10/12/2026")).frustrada, false);
  assert.equal(m.primeiraExec, d("27/11/2026"));
  assert.equal(m.dias.get(d("27/11/2026")).realizada, true);
  assert.equal(m.dias.get(d("20/11/2026")).realizada, false);
});

test("montarGantt: realizada ganha espaco de largura zero; sinalizacao ENEL/status", () => {
  const planos = new Map([["10", { dias: new Map([[HOJE - 1, { cod: "C", realizada: true }], [HOJE, { cod: "L", frustrada: true, realizada: false }]]) }]]);
  assert.deepEqual(montarGantt({ trabalhos: [10], planoIdx: planos, inicio: HOJE - 1, nDias: 2 }), [["C" + MARCA_REALIZADA, "L "]]);
  const sp = ["PARALISADA", "CANCELADA"];
  assert.equal(sinalizacao({ cliente: " enel  distribuicao Ceará ", status: "PROGRAMADA", statusProprio: sp }), "INTERESSE ENEL");
  assert.equal(sinalizacao({ cliente: "", status: "PARALISADA", statusProprio: sp }), "INTERESSE ENEL / PARALISADA");
  assert.equal(sinalizacao({ cliente: "FULANO DE TAL", status: "CANCELADA", statusProprio: sp }), "CANCELADA");
  assert.equal(sinalizacao({ cliente: "ENEL GREEN POWER", status: "", statusProprio: sp }), "");
});

test("indexarPlanos/montarGantt: conclusao realizada com dia programado depois = parcial", () => {
  const d = (s) => paraSerial(s);
  const rows = [
    [false, d("25/11/2026"), "EQ1", 7, "CONCLUSÃO", 5000, ""],
    [false, d("28/11/2026"), "EQ1", 7, "DESLIGAMENTO/CONCLUSÃO", 3000, ""],
    [false, d("03/12/2026"), "EQ1", 8, "CONCLUSÃO", "", ""],
    [false, d("27/11/2026"), "EQ1", 8, "CONCLUSÃO", 900, ""],
  ];
  const m = indexarPlanos([{ rows, idx: planoIdx, polidrill: false }], ["CONCLUSÃO", "DESLIGAMENTO/CONCLUSÃO"], HOJE);
  assert.equal(m.get("7").dias.get(d("25/11/2026")).parcial, true);
  assert.equal(m.get("7").dias.get(d("28/11/2026")).parcial, false); // ultima: concluiu
  assert.equal(m.get("8").dias.get(d("27/11/2026")).parcial, true); // tem programacao futura
  const g = montarGantt({ trabalhos: [7], planoIdx: m, inicio: d("25/11/2026"), nDias: 4 });
  assert.deepEqual(g, [["C" + MARCA_PARCIAL, "", "", "C" + MARCA_REALIZADA]]);
});

test("indexarPlanos: execucao < 90% vira parcial e conta como 1a execucao; outra equipe >= 90% vence", () => {
  const d = (s) => paraSerial(s);
  const rows = [
    [false, d("20/11/2026"), "EQ1", 9, "ESCAVAÇÃO", 400, "ENEL | CHUVA", 1000],
    [false, d("21/11/2026"), "EQ1", 9, "LANÇAMENTO", 300, "", 1000],
    [false, d("21/11/2026"), "EQ2", 9, "LANÇAMENTO", 950, "", 1000],
  ];
  const m = indexarPlanos([{ rows, idx: planoIdx, polidrill: false }], ["CONCLUSÃO"], HOJE).get("9");
  assert.equal(m.dias.get(d("20/11/2026")).parcial, true);
  assert.equal(m.dias.get(d("21/11/2026")).parcial, false);
  assert.equal(m.dias.get(d("21/11/2026")).realizada, true);
  assert.equal(m.primeiraExec, d("20/11/2026"));
});

test("montarCronograma: sinalizadas no fim (ENEL, paralisada, cancelada), cada grupo por prazo", () => {
  const idx = { trabalho: 0, status: 1, municipio: 2, prazo: 3, prioridade: 4, obs: 5, retro: 6, lv: 7, cliente: 8 };
  const L = (t, st, prazo, cliente = "FULANO") => [t, st, "X", prazo, "F", "", "", "", cliente];
  const rows = [
    L(1, "CANCELADA", HOJE - 50),
    L(2, "PARALISADA", HOJE - 40),
    L(3, "PROGRAMADA", HOJE - 30, ""),
    L(4, "PROGRAMADA", HOJE + 5),
    L(5, "PROGRAMADA", HOJE - 1),
    L(6, "PARALISADA", HOJE - 60, "ENEL DISTRIBUIÇÃO CEARÁ"),
  ];
  const r = montarCronograma({
    carteira: { rows, idx }, planoIdx: new Map(), manual: new Map(), hoje: HOJE,
    prefixoConcluido: "CONC", statusProprio: ["PARALISADA", "CANCELADA"],
  });
  assert.deepEqual(r.rows.map((x) => x[0]), [5, 4, 3, 6, 2, 1]);
});

test("sinalizacao/montarCronograma: FORA DA TÉCNICA vem antes das outras marcas e nao muda o grupo da cancelada", () => {
  const sp = ["PARALISADA", "CANCELADA"];
  assert.equal(sinalizacao({ status: "CANCELADA", statusProprio: sp, cliente: "FULANO", tecnica: "FORA DA TÉCNICA" }), "FORA DA TÉCNICA / CANCELADA");
  assert.equal(sinalizacao({ status: "PROGRAMADA", statusProprio: sp, cliente: "FULANO", tecnica: "" }), "");
  const idx = { trabalho: 0, status: 1, municipio: 2, prazo: 3, prioridade: 4, obs: 5, retro: 6, lv: 7, tecnica: 8, cliente: 9 };
  const L = (t, st, prazo, tec = "") => [t, st, "X", prazo, "F", "", "", "", tec, "FULANO"];
  const r = montarCronograma({
    carteira: { rows: [L(1, "CANCELADA", HOJE - 9, "FORA DA TÉCNICA"), L(2, "PROGRAMADA", HOJE - 9, "FORA DA TÉCNICA"), L(3, "PARALISADA", HOJE), L(4, "PROGRAMADA", HOJE)], idx },
    planoIdx: new Map(), manual: new Map(), hoje: HOJE, prefixoConcluido: "CONC", statusProprio: sp,
  });
  assert.deepEqual(r.rows.map((x) => x[0]), [4, 2, 3, 1]);
  assert.equal(r.resumo.canceladas, 1);
});
