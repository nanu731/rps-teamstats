import { createRoot } from "react-dom/client";
import { useState } from "react";
import { SpotShooting } from "../src/SpotShooting";
import { type Session, demoLedger } from "../src/domain";

function Fixture() {
  const params = new URLSearchParams(location.search);
  const [session, setSession] = useState<Session>(() => {
    const saved = sessionStorage.getItem("fixture");
    if (saved) return JSON.parse(saved);
    return {
      ...demoLedger().sessions[0],
      observations: [],
      players: ["Player A", "Player B", "Player C"]
        .slice(0, Number(params.get("size")))
        .map((name, i) => ({
          id: String(i),
          name,
          number: String(i),
          version: 1,
        })),
    };
  });
  return (
    <SpotShooting
      session={session}
      occurrence={{
        id: "00000000-0000-4000-8000-000000000001",
        format: params.get("minutes") === "25" ? 25 : 12,
      }}
      onChange={(next) => {
        sessionStorage.setItem("fixture", JSON.stringify(next));
        setSession(next);
      }}
    />
  );
}
createRoot(document.querySelector("main")!).render(<Fixture />);
