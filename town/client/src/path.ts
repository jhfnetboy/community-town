// 格子上的 A* 寻路（4 方向）。blocked 取自 shared/tmj.ts 的 ParsedMap。
import type { ParsedMap } from '../../shared/tmj';

/** 返回格子下标序列（含起点和终点）；不可达返回 null。 */
export function findPath(m: ParsedMap, from: number, to: number): number[] | null {
  const { cols, rows, blocked } = m;
  const n = cols * rows;
  if (from < 0 || to < 0 || from >= n || to >= n || blocked[to] === 1) return null;
  if (from === to) return [from];
  const tc = to % cols, tr = Math.floor(to / cols);
  const hf = (i: number) => Math.abs((i % cols) - tc) + Math.abs(Math.floor(i / cols) - tr);

  const g = new Float32Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  // 二叉堆：存格子下标，按 f 值排序
  const heap: number[] = [];
  const f = new Float32Array(n).fill(Infinity);
  const push = (i: number) => {
    heap.push(i);
    let k = heap.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (f[heap[p]!]! <= f[heap[k]!]!) break;
      [heap[p], heap[k]] = [heap[k]!, heap[p]!];
      k = p;
    }
  };
  const pop = (): number => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1, r = l + 1;
        let s = k;
        if (l < heap.length && f[heap[l]!]! < f[heap[s]!]!) s = l;
        if (r < heap.length && f[heap[r]!]! < f[heap[s]!]!) s = r;
        if (s === k) break;
        [heap[s], heap[k]] = [heap[k]!, heap[s]!];
        k = s;
      }
    }
    return top;
  };

  g[from] = 0; f[from] = hf(from); push(from);
  while (heap.length) {
    const cur = pop();
    if (closed[cur]) continue;
    if (cur === to) {
      const out: number[] = [];
      for (let i = cur; i !== -1; i = prev[i]!) out.push(i);
      return out.reverse();
    }
    closed[cur] = 1;
    const c = cur % cols, r = Math.floor(cur / cols);
    const nb = [c > 0 ? cur - 1 : -1, c < cols - 1 ? cur + 1 : -1, r > 0 ? cur - cols : -1, r < rows - 1 ? cur + cols : -1];
    for (const j of nb) {
      if (j < 0 || closed[j] || blocked[j] === 1) continue;
      const ng = g[cur]! + 1;
      if (ng < g[j]!) { g[j] = ng; prev[j] = cur; f[j] = ng + hf(j); push(j); }
    }
  }
  return null;
}
