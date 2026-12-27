/**
 * Plano de shards compartilhado por audit.mjs e combine.mjs.
 *
 * As cidades entram em ordem de tamanho (bytes) e cada uma vai para o shard menos
 * carregado até o momento (longest processing time). O rodízio anterior (i % shards)
 * jogava a maior cidade da base em cima de um shard médio: São Paulo caía no shard 0
 * junto com ~8 MB de outras cidades, que virava o dobro da média e estourava o tempo
 * máximo do job (5h45) em duas rodadas seguidas.
 *
 * Os dois lados precisam calcular exatamente o mesmo plano: o combine valida que cada
 * lote trouxe as cidades que lhe foram atribuídas.
 */
export function planShards(cities, shardCount) {
  if (!Number.isInteger(shardCount) || shardCount < 1) throw new Error('Invalid shard count');
  const order = Object.entries(cities).sort((a, b) => (b[1].bytes ?? 0) - (a[1].bytes ?? 0) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const loads = new Array(shardCount).fill(0);
  const plan = Array.from({ length: shardCount }, () => []);
  for (const [id, city] of order) {
    let target = 0;
    for (let i = 1; i < shardCount; i++) {
      if (loads[i] < loads[target]) target = i;
    }
    loads[target] += city.bytes ?? 0;
    plan[target].push(id);
  }
  return plan;
}
