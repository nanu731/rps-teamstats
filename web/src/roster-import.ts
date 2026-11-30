export function rosterDuplicate(row: { first: string; last: string; number: string }, players: { display_name: string; number: string }[]) {
  const name = `${row.first.trim()} ${row.last.trim()}`.toLowerCase();
  return players.some((p) => p.display_name.trim().toLowerCase() === name || (!!row.number.trim() && p.number === row.number.trim()));
}
