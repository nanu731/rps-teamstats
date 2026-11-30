import { BOX_SHOTS, count, validCount, type Values } from "./domain.ts";
import { Count } from "./ui.tsx";

export function OpponentShootingEntry({ values, onChange }: { values: Values; onChange: (v: Values) => void }) {
  return <section className="opponent-shooting" aria-label="Opponent shooting">
    <h3>Opponent shooting</h3>
    {BOX_SHOTS.map(shot => {
      const made = values[shot.made] ?? "";
      const attempted = values[shot.attempted] ?? "";
      const ready = validCount(made) && validCount(attempted) && (made === "") === (attempted === "")
        && Number(made) <= Number(attempted) && Number(attempted) < Number.MAX_SAFE_INTEGER;
      function record(make: boolean) {
        onChange({ ...values, [shot.made]: String((count(made) ?? 0) + Number(make)),
          [shot.attempted]: String((count(attempted) ?? 0) + 1) });
      }
      return <div className="opponent-shot-row" key={shot.made}>
        <div><h4>{shot.label}</h4><small className="muted">
          {made === "" && attempted === "" ? "Not entered" : `${made || "–"} made · ${attempted || "–"} attempted`}
        </small></div>
        <div className="actions">
          <button type="button" className="primary" aria-label={`Record opponent ${shot.short} make`}
            disabled={!ready} onClick={() => record(true)}>Make</button>
          <button type="button" aria-label={`Record opponent ${shot.short} miss`}
            disabled={!ready} onClick={() => record(false)}>Miss</button>
        </div>
      </div>;
    })}
    <details><summary>Edit opponent shooting totals</summary>
      {BOX_SHOTS.map(shot => <div className="field-grid" key={shot.made}>
        <Count label={`Opponent ${shot.label.toLowerCase()} made`} value={values[shot.made] ?? ""}
          onChange={raw => onChange({ ...values, [shot.made]: raw })} />
        <Count label={`Opponent ${shot.label.toLowerCase()} attempted`} value={values[shot.attempted] ?? ""}
          onChange={raw => onChange({ ...values, [shot.attempted]: raw })} />
      </div>)}
    </details>
  </section>;
}
