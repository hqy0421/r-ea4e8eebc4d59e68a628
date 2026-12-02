# TrailKind

TrailKind is a small Expo app for planning and following accessible walks on a locally saved street network. The areas, field conditions and coordinates are synthetic. The app replays local metre-based fixes through the same projection and routing logic used by the location controls. It does not request device GPS permissions.

## Run

Use Node 22.14 or later.

```sh
npm install
npm run typecheck
npm test
npm run build
npm start
```

Scan the Expo QR code on a device with a matching SDK 54 client or start an emulator. `npm run web` runs the same screen in a browser. `npm run build` exports the web bundle to `dist`. Dependency installation uses the npm registry. After installation, the route tests need no service or network.

## Try a walk

1. Download Riverside from the sample catalogue. Select the Tram stop and Library with the Manual wheelchair profile. The plan's outbound route shows Platform walk, East ramp and Library walk, for 109 m. The new **Round-trip check** panel evaluates both legs before departure: outbound Tram stop → Library is the 109 m ramp route, while the return Library → Tram stop is planned independently in the real reverse direction and takes Library crossing (reverse), Greenway (reverse) and Meadow walk (reverse), 173 m — the East ramp is a forward-only segment and has no reverse arc. The map draws the outbound in green and the return in amber. Switch to Gentler slopes to see both legs use the Meadow bend and signal crossing corridor (173 m each way).
2. Press **Start round trip**. The Active walk card shows an Outbound → Return → Complete phase track. Pick **Midpoint · East ramp** in Location samples: guidance stays on the outbound. Tap the **Tram stop** junction sample while still outbound (a reposition back toward the eventual home) — the phase must stay Outbound and must not switch early. Tap **Library** to arrive: the session switches to Return and guidance resumes the real 173 m reverse route from the Library position. A midpoint fix on Greenway keeps the Return phase; tap **Tram stop** to finish (Complete).
3. To see the degraded case, record a Field closure on **Greenway** (any reason, 15 min) with the Manual wheelchair profile. The Round-trip check still shows the outbound ramp route as Conditions met and fully viewable, but the return card is Not passable and the panel states plainly that only the outbound is usable and **this round trip cannot be completed**; Start round trip is disabled. The one-way **Start walk** action still opens the available outbound. Withdraw the closure (or advance the clock past its exclusive end) and both legs pass again.
4. Select Work offline, return to Manual wheelchair, and start a (one-way) walk. Pick Midpoint · East ramp in Location samples. Guidance should show the remaining half of East ramp toward Upper landing and then Library walk.
5. In Field closures, choose East ramp, enter a reason, select 15 min, and record it. The route stops at the current position and shows the closure reason. The map and route list give no reverse guidance. Use the Upper landing fix to verify a new legal start. Alternatively, stay at the midpoint and advance the clock 15 minutes so the closure expires and forward guidance resumes.
6. Return to the Tram stop fix with the closure still active to use the meadow detour. Withdraw the closure to restore the ramp route. End the walk, download Pine Grove after re-enabling the catalogue, and reopen both saved areas offline.

The source is embedded for repeatable download and connection-loss demonstrations. Work offline gates that source. Downloaded maps and field records are stored in AsyncStorage. The active walk and controlled clock reset when the app restarts, and stored closure windows continue to refer to the same synthetic clock timeline. The default clock is June 16, 2025 at 10:00 UTC.

## Routing contracts

- Grades are signed in the mapped forward direction and negate on permitted reverse arcs. Surface, signal, physical breaks and closures are hard restrictions. The shortest legal distance wins.
- A round trip (`src/journey/roundtrip.ts`) evaluates the outbound and return as two independent `plan` calls with the endpoints swapped and the same profile, records and clock. The return is never the reversed outbound leg list: one-way segments and direction-signed grades are re-evaluated in the genuine return direction. The verdict is `complete` (both legs route), `outbound-only` (outbound routes, return does not — the outbound remains viewable and the UI states the round trip cannot be completed), or `unavailable` (outbound does not route).
- Round-trip navigation is an explicit phase machine (`outbound` → `return` → `complete`). A relocation switches outbound to return only when the located fix is a confirmed place at the outbound destination; repositioning to any other point — including the trip origin while still outbound — updates the position without changing phase. Arrival at the trip origin during return marks the trip complete. Phase changes are not driven by clock or observation recomputation.
- Field closures have half-open windows, begin inclusive and end exclusive. The baseline evaluates the whole route at the current clock reading and recomputes on location, profile and observation changes.
- A fix can locate a junction, a fraction inside a segment, or an unconfirmed position. Interior starts can only use legally traversable remaining portions, including direction restrictions. Full closures at the current segment suspend directions until there is a valid position or the closure ends.
- Saved areas are self-contained. Observations are attached to a particular area revision and segment ID. Field records survive region removal.
