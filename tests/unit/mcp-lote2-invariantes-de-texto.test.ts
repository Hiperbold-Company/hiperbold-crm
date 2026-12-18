/**
 * (A) e (H, a parte de ligação) do LOTE 2 da Tarefa 9.
 *
 * `executarTurnoDoAgente` não é exportada (é o núcleo do turno inteiro, caro
 * demais para rodar de ponta a ponta num teste unitário sem banco — mesma
 * doutrina de `handoff-por-orcamento.test.ts`, que também recorre ao TEXTO
 * quando o call site não é alcançável por unidade). O que se prova aqui é
 * ausência/presença de um trecho exato, sempre com CONTROLE NEGATIVO: sem
 * ele, um detector quebrado ficaria verde por não medir nada.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const CAMINHO = join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts");
const FONTE = readFileSync(CAMINHO, "utf8");

function blocoDePuladas(fonte: string): string {
  const inicio = fonte.indexOf("if (mcp.puladas.length > 0) {");
  // Pára no `catch` que fecha o `try` deste bloco — não em "A CURA" (mais
  // adiante no arquivo): entre os dois fica o `catch (err)` do item (I), que
  // TEM o seu próprio `impediments.push` legítimo (falha total de montagem,
  // não uma pulada de política) e não pode contaminar esta asserção.
  const fim = fonte.indexOf("} catch (err) {", inicio);
  if (inicio === -1 || fim === -1) {
    throw new Error(
      "não achei o bloco de `mcp.puladas` em inbound-turn.ts — o extrator perdeu o alvo. " +
        "Perder o alvo NÃO é aprovação: conserte o extrator, nunca apague o caso.",
    );
  }
  return fonte.slice(inicio, fim);
}

describe("(A) puladas de ferramenta MCP nunca vira impediment de prévia", () => {
  it("o bloco que trata mcp.puladas não empurra capabilities_unavailable — só loga e (fora da prévia) delega a `mensagensDePuladasParaAvisar` (quais motivos avisam é coberto, sem banco, em mensagens-de-puladas-para-avisar.test.ts)", () => {
    const bloco = blocoDePuladas(FONTE);
    expect(
      bloco,
      "um impediment aqui preenche impediments[0], e reply-drafts.ts grava error_code = " +
        "impediments[0]?.code na MESMA linha que marca o rascunho como sucesso — corrompendo o contrato",
    ).not.toContain("impediments.push");
    expect(bloco).toContain("runLog.info('ferramentas MCP externas puladas no turno'");
    expect(bloco).toContain("mensagensDePuladasParaAvisar(mcp.puladas)");
  });

  it("controle negativo: o detector acusa a volta de um impediment no bloco de puladas", () => {
    const bloco = blocoDePuladas(FONTE);
    const sabotado = bloco.replace(
      "runLog.info('ferramentas MCP externas puladas no turno', { puladas: mcp.puladas });",
      "preview?.result.impediments.push({ code: 'capabilities_unavailable', message: 'x' });\n            runLog.info('ferramentas MCP externas puladas no turno', { puladas: mcp.puladas });",
    );
    expect(sabotado).not.toBe(bloco);
    expect(sabotado).toContain("impediments.push");
  });

  // Desde o #3093 do upstream a guarda mora na função pura `desfechoSemCandidato`
  // (desfecho-da-previa.ts), e inbound-turn.ts lhe passa a contagem de impediments.
  // O contrato é o mesmo: `no_candidate` só sai com impediments vazio.
  const PURA = readFileSync(join(process.cwd(), "lib/agent-engine/agent/desfecho-da-previa.ts"), "utf8");
  const GUARDA = "if (s.candidatos > 0 || s.impedimentos > 0) return null;";
  const REPASSE = "impedimentos: p.result.impediments.length,";

  it("no_candidate continua condicionado a impediments vazio — é o contrato que a ausência acima protege", () => {
    expect(FONTE).toContain("desfechoSemCandidato({");
    const idx = FONTE.indexOf("desfechoSemCandidato({");
    expect(FONTE.slice(idx, idx + 250)).toContain(REPASSE);
    expect(PURA).toContain(GUARDA);
    const g = PURA.indexOf(GUARDA);
    expect(g).toBeGreaterThan(-1);
    expect(g).toBeLessThan(PURA.indexOf("code: 'no_candidate'"));
  });

  it("controle negativo: o detector acusa a guarda de no_candidate enfraquecida (sem checar impediments)", () => {
    const enfraquecida = PURA.replace(GUARDA, "if (s.candidatos > 0) return null;");
    expect(enfraquecida).not.toBe(PURA);
    expect(enfraquecida).not.toContain(GUARDA);
    const semRepasse = FONTE.replace(REPASSE, "impedimentos: 0,");
    expect(semRepasse).not.toBe(FONTE);
    expect(semRepasse).not.toContain(REPASSE);
  });
});

describe("(H) a prévia recebe de inbound-turn.ts só os ids externos que a montagem aprovou", () => {
  it("mcpExternasDeConsulta nasce vazio, é atualizado a partir de mcp.externasDeConsulta, e é o argumento logo depois de conferirAfirmacoes em applyPreviewPolicy", () => {
    expect(FONTE).toContain("let mcpExternasDeConsulta: Set<string> = new Set();");
    expect(FONTE).toContain("mcpExternasDeConsulta = mcp.externasDeConsulta;");

    const inicioChamada = FONTE.indexOf("applyPreviewPolicy(");
    expect(inicioChamada, "a chamada de applyPreviewPolicy sumiu do arquivo").toBeGreaterThan(-1);
    const fimChamada = FONTE.indexOf(");", FONTE.lastIndexOf("agendaToolCalledThisTurn,", inicioChamada + 2000));
    const chamada = FONTE.slice(inicioChamada, fimChamada + 2);
    expect(
      chamada,
      "applyPreviewPolicy sem o Set aprovado cai no default vazio (fail-closed) — nenhuma externa roda na prévia",
    ).toContain("mcpExternasDeConsulta,");
  });

  it("controle negativo: o detector acusa a ligação removida (a chamada some do último argumento)", () => {
    const semLigacao = FONTE.replace(
      "            // (H) só os ids externos que a montagem aprovou como consulta.\n            mcpExternasDeConsulta,\n",
      "",
    );
    expect(semLigacao, "a sabotagem não bateu no texto atual — ajuste o marcador junto com o refactor").not.toBe(
      FONTE,
    );
    const inicioChamada = semLigacao.indexOf("applyPreviewPolicy(");
    const fimChamada = semLigacao.indexOf(
      ");",
      semLigacao.lastIndexOf("agendaToolCalledThisTurn,", inicioChamada + 2000),
    );
    const chamada = semLigacao.slice(inicioChamada, fimChamada + 2);
    expect(chamada).not.toContain("mcpExternasDeConsulta,");
  });

  /**
   * A POSIÇÃO do Set, agora que existe um slot depois dele.
   *
   * O Set era o último argumento. O preparador do material da empresa
   * (`prepararMaterial`) entrou DEPOIS dele, para não deslocar quem já chamava
   * por posição — e a régua passa a ser: o Set fica fixo no slot
   * `externasDeConsulta` (logo depois de `conferirAfirmacoes`), e depois dele só
   * vem o slot do material, que é o ÚLTIMO. Medido nos dois lados: na
   * assinatura de `applyPreviewPolicy` e na chamada de `inbound-turn.ts`.
   */
  const ASSINATURA = readFileSync(join(process.cwd(), "lib/agent-engine/agent/preview.ts"), "utf8");
  const ORDEM_NA_ASSINATURA =
    /conferirAfirmacoes\?: \(candidata: string\) => Promise<ConferenciaDeFato>,(?:\s*\/\/[^\n]*)*\s*externasDeConsulta: ReadonlySet<string> = new Set\(\),\s*(?:\/\*\*[\s\S]*?\*\/\s*)?prepararMaterial\?: \(materialId: string\) => Promise<MaterialPreparado>,\s*\): ToolSet/;
  const ORDEM_NA_CHAMADA =
    /conferirAfirmacoes,\s*\/\/ \(H\) só os ids externos que a montagem aprovou como consulta\.\s*mcpExternasDeConsulta,\s*(?:\/\/[^\n]*\s*)*\(materialId: string\): Promise<MaterialPreparado> =>/;

  function chamadaDaPrevia(fonte: string): string {
    const inicio = fonte.indexOf("applyPreviewPolicy(");
    const fim = fonte.indexOf(": rawTools;", inicio);
    expect(inicio, "a chamada de applyPreviewPolicy sumiu do arquivo").toBeGreaterThan(-1);
    expect(fim, "o fim da chamada de applyPreviewPolicy sumiu do arquivo").toBeGreaterThan(inicio);
    return fonte.slice(inicio, fim);
  }

  it("o Set fica fixo no slot externasDeConsulta, e depois dele só vem o slot do material (o último)", () => {
    expect(ASSINATURA).toMatch(ORDEM_NA_ASSINATURA);
    expect(chamadaDaPrevia(FONTE)).toMatch(ORDEM_NA_CHAMADA);
  });

  it("controle negativo: o detector acusa o Set deslocado para depois do slot do material", () => {
    const trocadaNaAssinatura = ASSINATURA.replace(
      "  externasDeConsulta: ReadonlySet<string> = new Set(),\n",
      "",
    ).replace(
      "  prepararMaterial?: (materialId: string) => Promise<MaterialPreparado>,\n",
      "  prepararMaterial?: (materialId: string) => Promise<MaterialPreparado>,\n  externasDeConsulta: ReadonlySet<string> = new Set(),\n",
    );
    expect(trocadaNaAssinatura, "a sabotagem não bateu na assinatura atual").not.toBe(ASSINATURA);
    expect(trocadaNaAssinatura).not.toMatch(ORDEM_NA_ASSINATURA);

    const semOSet = FONTE.replace(
      "            // (H) só os ids externos que a montagem aprovou como consulta.\n            mcpExternasDeConsulta,\n",
      "",
    );
    expect(semOSet, "a sabotagem não bateu na chamada atual").not.toBe(FONTE);
    expect(chamadaDaPrevia(semOSet)).not.toMatch(ORDEM_NA_CHAMADA);
  });
});
