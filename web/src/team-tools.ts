export const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function readPreference(key: string) {
  try { return localStorage.getItem(key) ?? ""; } catch { return ""; }
}

export function rememberPreference(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Preference storage is optional. */ }
}

type LinkKind = "game" | "practice" | "review" | "chart";
export function teamLink(team: string, kind: LinkKind, target: string) {
  return "#team/" + team + "/" + kind + "/" + target;
}

export function readTeamLink(hash: string): {team: string; kind: LinkKind; target: string} | null {
  const [prefix, team, kind, target, extra] = hash.split("/");
  return prefix === "#team" && uuidPattern.test(team ?? "") && uuidPattern.test(target ?? "") &&
    ["game", "practice", "review", "chart"].includes(kind) && extra === undefined
      ? {team, kind: kind as LinkKind, target} : null;
}

export function practiceCalendar(practice: {id: string; title: string; session_date: string}) {
  if (!uuidPattern.test(practice.id) || !/^\d{4}-\d{2}-\d{2}$/.test(practice.session_date))
    throw Error("This practice does not have a verified calendar date.");
  const title = practice.title.replaceAll("\\","\\\\").replace(/\r\n|[\r\n]/g,"\\n").replace(/[,;]/g,"\\$&");
  const stamp = new Date().toISOString().replace(/[-:]/g,"").replace(/\.\d+Z$/,"Z");
  const encoder=new TextEncoder();
  const fold=(line:string)=>{
    const out:string[]=[]; let part="",length=0;
    for(const ch of line){
      const bytes=encoder.encode(ch).length;
      if(length+bytes>75){out.push(part);part=" ";length=1;}
      part+=ch;length+=bytes;
    }
    return [...out,part].join("\r\n");
  };
  return ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//TeamStats//Practice dates//EN","BEGIN:VEVENT",
    `UID:${practice.id}@teamstats`,`DTSTAMP:${stamp}`,
    "DTSTART;VALUE=DATE:"+practice.session_date.replaceAll("-",""),
    "SUMMARY:"+title,"DESCRIPTION:Date only. Confirm the practice time and location with your team.",
    "END:VEVENT","END:VCALENDAR",""].map(fold).join("\r\n");
}

export function csvReport(rows: (number|string|null|undefined)[][]) {
  return rows.map(row=>row.map(value=>{
    let text=String(value??"");
    if(typeof value==="string" && /^[\s]*[=+@-]/.test(text)) text="'"+text;
    return '"'+text.replaceAll('"','""')+'"';
  }).join(",")).join("\r\n")+"\r\n";
}
