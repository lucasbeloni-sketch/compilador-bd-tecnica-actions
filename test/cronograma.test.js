const { test } = require("node:test");
const assert = require("node:assert");
const {
  montarCronograma,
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

const planoIdx = { reprog: 0, data: 1, equipe: 2, trabalho: 3, etapa: 4 };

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
    ["CONCLUSÃO", "DESLIGAMENTO/CONCLUSÃO"]
  );
  assert.deepEqual(m.get("111"), { conclusao: d("10/12/2026"), ultima: d("10/12/2026"), polidrill: false, polidrillData: null });
  assert.equal(m.get("222").conclusao, d("15/12/2026"));
  assert.equal(m.get("333").conclusao, null);
  assert.deepEqual(m.get("444"), { conclusao: null, ultima: d("03/12/2026"), polidrill: true, polidrillData: d("03/12/2026") });
});

test("recursoIdentificado: obs, vistoria e Plan_Polidrill", () => {
  assert.equal(recursoIdentificado({ obs: "DESL BT - NECESSÁRIO RETRO ESCAVADEIRA", polidrill: true, polidrillData: paraSerial("03/12/2026") }), "Polidrill (prog. 03/12) | Retroescavadeira");
  assert.equal(recursoIdentificado({ obs: "AGUARDANDO POLIDRIL QUEBRADA" }), "Polidrill");
  assert.equal(recursoIdentificado({ obs: "NECESSÁRIO O USO DA FORQUILHA" }), "Forquilha");
  assert.equal(recursoIdentificado({ obs: "01 LV + 01 LM" }), "Linha viva");
  assert.equal(recursoIdentificado({ obs: "SOLVENTE", retroVist: false }), "");
});

test("situacao", () => {
  assert.equal(situacao({ prev: null, prazo: HOJE, hoje: HOJE }), "SEM PREVISÃO");
  assert.equal(situacao({ prev: HOJE - 1, prazo: HOJE + 5, hoje: HOJE }), "PREVISÃO VENCIDA");
  assert.equal(situacao({ prev: HOJE + 3, prazo: HOJE + 5, hoje: HOJE }), "DENTRO DO PRAZO");
  assert.equal(situacao({ prev: HOJE + 3, prazo: HOJE - 10, hoje: HOJE }), "REGULARIZA EM 04/12/2026");
  assert.equal(situacao({ prev: HOJE + 9, prazo: HOJE + 5, hoje: HOJE }), "VAI ESTOURAR O PRAZO");
});

test("montarCronograma: escopo, ordem, previsao e manuais por TRABALHO", () => {
  const idx = { trabalho: 0, status: 1, municipio: 2, prazo: 3, prioridade: 4, supervisor: 5, valor: 6, obs: 7, solo: 8, poda: 9, rocha: 10, retro: 11, lv: 12, desl: 13 };
  const L = (t, st, prazo, extra = {}) => {
    const r = [t, st, "MAURITI", prazo, "FLUXO", "", 1000, extra.obs || "", "", "", "", extra.retro || "", "", ""];
    return r;
  };
  const rows = [
    L(1, "PROGRAMADA", HOJE + 10),
    L(2, "CANCELADA", HOJE - 10),
    L(3, "CONCLUÍDA/ANEXADA", HOJE - 10),
    L(4, "PARALISADA", HOJE - 30, { retro: "Sim, maquinario" }),
    L(5, "SEM PROGRAMAR", HOJE + 46), // fora da janela
    L(6, "PROGRAMADA", HOJE + 45),
    L(4, "PROGRAMADA", HOJE - 30), // duplicado
  ];
  const plano = new Map([["1", { conclusao: HOJE + 5, ultima: HOJE + 5, polidrill: false }]]);
  const manual = new Map([
    ["4", { "RESPONSÁVEL": "Fulano", "PREVISÃO MANUAL": HOJE + 20 }],
    ["99", { "RESPONSÁVEL": "Saiu" }],
  ]);
  const r = montarCronograma({
    carteira: { rows, idx },
    planoIdx: plano,
    manual,
    hoje: HOJE,
    janelaDias: 45,
    statusExcluidos: ["CANCELADA"],
    prefixoConcluido: "CONC",
  });
  const col = (h) => HEADER.indexOf(h);
  assert.deepEqual(r.rows.map((x) => x[0]), [4, 1, 6]);
  assert.deepEqual(r.duplicados, ["4"]);
  assert.deepEqual(r.saidas, ["99"]);
  const [o4, o1, o6] = r.rows;
  assert.equal(o4[col("CATEGORIA")], "ATRASADA");
  assert.equal(o4[col("DIAS P/ PRAZO")], -30);
  assert.equal(o4[col("RESPONSÁVEL")], "Fulano");
  assert.equal(o4[col("PREVISÃO CONSIDERADA")], HOJE + 20);
  assert.equal(o4[col("SITUAÇÃO DO PLANO")], "REGULARIZA EM 21/12/2026");
  assert.equal(o4[col("INDICAÇÕES DA VISTORIA")], "Retro");
  assert.equal(o4[col("RECURSO IDENTIFICADO")], "Retroescavadeira");
  assert.equal(o1[col("CATEGORIA")], "VENCE ATÉ 15/01");
  assert.equal(o1[col("PREVISÃO CONCLUSÃO (PLAN)")], HOJE + 5);
  assert.equal(o1[col("SITUAÇÃO DO PLANO")], "DENTRO DO PRAZO");
  assert.equal(o6[col("SITUAÇÃO DO PLANO")], "SEM PREVISÃO");
  assert.equal(r.resumo.atrasadas, 1);
  assert.equal(r.resumo.vencem, 2);
  assert.equal(r.resumo.regularizacao, HOJE + 20);
});
