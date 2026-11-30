import test from "node:test";
import assert from "node:assert/strict";
import {csvReport, practiceCalendar, readTeamLink, teamLink} from "./team-tools.ts";
const team="00000000-0000-0000-0000-000000000001", game="00000000-0000-0000-0000-000000000002";
test("protected links carry only validated scope and target identifiers",()=>{
  assert.deepEqual(readTeamLink(teamLink(team,"game",game)),{team,kind:"game",target:game});
  assert.equal(readTeamLink(teamLink(team,"game",game)+"/extra"),null);
  assert.equal(readTeamLink("#team/not-a-team/game/"+game),null);
});
test("calendar exports a date without guessing a time and escapes title lines",()=>{
  const file=practiceCalendar({id:game,session_date:"2037-01-03",title:"Drill, warmup\nEND:VEVENT;"});
  assert.match(file,/DTSTART;VALUE=DATE:20370103\r\n/);
  assert.match(file,/SUMMARY:Drill\\, warmup\\nEND:VEVENT\\;/);
  assert.equal(file.split("\r\n").filter(line=>line==="END:VEVENT").length,1);
});
test("published CSV keeps missing and explicit zero distinct and neutralizes formulas",()=>{
  assert.equal(csvReport([["  =formula",null,0,'A"B']]),'"\'  =formula","","0","A""B"\r\n');
});
