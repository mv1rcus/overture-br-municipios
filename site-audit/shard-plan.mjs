/**
 * Plano de shards compartilhado por audit.mjs e combine.mjs.
 *
 * Duas coisas quebraram a rodada semanal duas vezes seguidas:
 *
 * 1. Cidade grande demais para um job. São Paulo (25 MB, 92 mil sites) não termina
 *    dentro do tempo máximo do job (5h45), então o lote inteiro é cancelado.
 *    Agora toda cidade acima de SPLIT_BYTES é dividida em partes de ~PIECE_BYTES:
 *    cada parte audita 1/partes dos sites da cidade e o combine junta de volta.
 *
 * 2. Lote com o dobro da média. O rodízio `i % shards` jogava a maior cidade em cima
 *    de um lote médio. Agora as unidades entram em ordem de peso (bytes) e cada uma
 *    vai para o shard menos carregado (longest processing time).
 *
 * Os dois lados (auditoria e combine) precisam calcular exatamente o mesmo plano:
 * o combine valida que cada lote trouxe as unidades que lhe foram atribuídas.
 */
export const SPLIT_BYTES = 6 * 1024 * 1024;
export const PIECE_BYTES = 4 * 1024 * 1024;

/** Quantas partes uma cidade precisa para caber em um job. */
export function cityPieces(city) {
  const bytes = city?.bytes ?? 0;
  return bytes > SPLIT_BYTES ? Math.ceil(bytes / PIECE_BYTES) : 1;
}

/** Nome do arquivo que a unidade grava: <id>.json ou <id>--p<n>.json. */
export function unitFileName(unit) {
  return unit.pieces === 1 ? `${unit.id}.json` : `${unit.id}--p${unit.piece}.json`;
}

export function planShards(cities, shardCount) {
  if (!Number.isInteger(shardCount) || shardCount < 1) throw new Error('Invalid shard count');
  const units = [];
  for (const [id, city] of Object.entries(cities)) {
    const pieces = cityPieces(city);
    const weight = (city.bytes ?? 0) / pieces;
    for (let piece = 0; piece < pieces; piece++) units.push({ id, piece, pieces, weight });
  }
  units.sort((a, b) => b.weight - a.weight || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || a.piece - b.piece);
  const loads = new Array(shardCount).fill(0);
  const plan = Array.from({ length: shardCount }, () => []);
  for (const unit of units) {
    let target = 0;
    for (let i = 1; i < shardCount; i++) {
      if (loads[i] < loads[target]) target = i;
    }
    loads[target] += unit.weight;
    plan[target].push(unit);
  }
  return plan;
}
