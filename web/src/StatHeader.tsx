import { nextRanking, type Sort } from "./stat-ranking.ts";

export function StatHeader({ label, sort, change }: { label: string; sort: Sort; change: (s: Sort) => void }) {
  const active = label === sort.key;
  return <th scope="col" aria-sort={active ? (sort.ascending ? "ascending" : "descending") : undefined}>
    <button type="button" className="stat-sort" onClick={() => change(nextRanking(sort, label))}>
      {label}{active && <span aria-hidden="true">{sort.ascending ? " ↑" : " ↓"}</span>}
    </button>
  </th>;
}
