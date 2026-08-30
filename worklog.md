# Project Worklog

---
Task ID: 1
Agent: main (Z.ai Code)
Task: Build "Operation Sandstorm" — a 3D open-world FPS survival game (CoD Modern Warfare style) in Next.js 16 + Three.js

Work Log:
- Inspected project scaffold (Next.js 16 App Router, shadcn/ui, Tailwind 4); installed `three` + `@types/three`.
- Created `src/game/audio.ts`: fully procedural WebAudio sound engine (layered noise-burst gunshots, distance-attenuated enemy fire, reload foley, hitmarkers, pickups, footsteps, heartbeat, boss roar, ambient wind). No audio assets needed.
- Created `src/game/world.ts`: 236x236m desert combat zone with permanent mid-day sun, procedural canvas textures (sand/concrete/metal), HQ building, warehouse, barracks, ruins, container yard, fuel depot, outposts, watchtowers, sandbag ring, jersey barriers, barrels, crates, palm/dead trees, distant hills, drifting clouds, road network. AABB collider system + slab-method raycast + circle resolution + walkable box tops + LOS checks.
- Created `src/game/weapon.ts`: M4A1-style viewmodel built from primitives (receiver, M-LOK handguard, red dot sight with emissive reticle, curved mag, stock, foregrip), overlay scene + camera, ADS blend (LMB), full-auto 800 RPM fire (RMB per spec), recoil (view kick + model kick), heat-based spread, reload timeline with mag-out/mag-in/bolt animation, breathing sway, movement bob, sprint pose, deploy animation, muzzle flash sprites + light, shell ejection pool.
- Created `src/game/entities.ts`: Enemy class (grunt/heavy/sniper variants with distinct stats, models, colors; wander/combat AI, strafing, burst fire, sniper laser telegraph, flinch, fall-death, fade-out), Boss class (JUGGERNAUT minigun / WARLORD DMR, level scaling, always hunting), Pickup (ammo/health with glow ring, blink expiry), TracerPool (traveling tracers), ImpactFX (dust/sparks/blood sprites), MuzzleLights pool.
- Created `src/game/engine.ts`: main Game class — pointer-lock FPS controller (WASD, Space jump, Shift sprint, C crouch, R reload, RMB fire, LMB ADS per spec), accel/friction movement, gravity + box-top standing, head bob, CoD-style health regen, hitscan combat vs head sphere/body cylinder with tracers/impacts/blood, score+kills+headshot bonus, kill feed events, respawn queue (55% chance = "not always"), boss scheduling (first at 70s, then every ~34s), boss death => unlock new enemy variant + spawn 2 (grunt→heavy→sniper), player death => unlock next variant too, ammo/health drops with pity system, localStorage best score, HUD snapshots at 10Hz, pause on pointer-lock loss, death cam, full restart.
- Created `src/components/game/GameShell.tsx` + wired `src/app/page.tsx`: CoD MW-style HUD (compass strip with fire pips, minimap canvas with radar dots, score/threat panel, kill feed with [HS] tags, boss health bar, segmented health bar, ammo block with reload bar, dynamic crosshair, hitmarker, damage vignette + directional indicators, center messages) plus Start/Pause/Death screens, sensitivity slider, mute toggle.
- Browser-verified end-to-end with agent-browser; found & fixed critical bug (camera rig never added to scene => view froze at origin) and visual issues (metallic viewmodel rendering black, washed-out sand, oversized hip pose).
- Verified in-browser: menu→deploy, mouse look + compass agreement, WASD movement, RMB full-auto (ammo drain), LMB ADS zoom with sight alignment, hitscan headshot kill (kills=1, score=150 incl. +50 HS bonus), enemy AI shooting player (HP 41), boss spawn + boss bar + death screen with stats, respawn queue refill, reload (24/150→30/144), lint + typecheck clean, no runtime errors.

Stage Summary:
- All requested features implemented: 3D open world, FPS survival, death=>restart, scoring, random (not guaranteed) ammo drops, realistic M4, permanent daylight, occasional enemy respawn, bosses that unlock another kind of enemy on death (also on player death), CoD MW presentation.
- Artifacts: src/game/{audio,world,weapon,entities,engine}.ts, src/components/game/GameShell.tsx, src/app/page.tsx.
- Controls: WASD move, Space jump, Shift sprint, C crouch, R reload, RIGHT mouse = fire, LEFT mouse = aim, ESC pause, M mute.

---
Task ID: 2
Agent: main (Z.ai Code)
Task: Make ALL enemies fire (not just boss) + add multiplayer (AI or co-op) with squad room codes

Work Log:
- Fixed critical AI bug in src/game/entities.ts: enemies with moveWhileFire=true (grunts) could never accumulate aimT while moving, so the most common enemy NEVER fired. Now aim builds on the move (0.7x rate, 0.35 hip-ready floor) and grunts fire on the move with 0.65x accuracy penalty; stationary heavy/sniper logic unchanged.
- Refactored CombatCtx for multi-target combat: targets: CombatTarget[] (local player + squad mates), damageTarget(id,...) routing, recordShot(...) batching. Enemy + Boss now pick the nearest living combatant every 2-3.5s (targetIdx retarget) and route shots per-target.
- Added net mirror entities: RemoteEnemy/RemoteBoss (interpolated host snapshots, hitTest + death anim inherited) and RemotePlayer (friendly operator model + canvas nameplate with HP bar, walk anim).
- Created src/game/net.ts (socket.io-client via gateway /?XTransformPort=3003, polling-first transport): create/join rooms, lobby events, relays for e:snap / e:shots / e:die / pk:spawn / pk:gone, p:hit reports, aggregated mp:ps player states.
- Created mini-services/game-server (socket.io, port 3003, bun --hot): 5-char squad codes (A5ZXZ-style), max 4 players, host promotion pre-start, host-authoritative relays, 15Hz player-state aggregation, host-left disband, late-join into running operations.
- Engine (src/game/engine.ts): startMultiplayer(host|client), host-authoritative enemy sim (12Hz snapshots + batched shot FX), client hit reporting (p:hit -> host applies -> e:die attribution with kills/score/headshot), pickups with host-validated takes, MP death -> 4s auto redeploy (score persists), host keeps simulating while dead/backgrounded (no pause on blur for host), click-to-engage overlay when unlocked, squad HUD panel + ally radar dots, squad pause info (code, host-only RESTART relay, LEAVE SQUAD).
- GameShell UI: main menu now has DEPLOY SOLO + MULTIPLAYER; MP panel with callsign + CREATE SQUAD (generates code) / JOIN (enter code); squad lobby with big code, copy button, live operator list (2/4 verified), host START OPERATION / client waiting state; MP death overlay with redeploy countdown.
- Browser-verified end-to-end with 2 agent-browser sessions through the Caddy gateway (:81): create room -> join by code -> lobby 2/4 -> start -> both playing (host sim + client mirrors, 6 enemies synced); host enemy fired and damaged BOTH players (client via e:shots relay); client shots applied on host (enemy hp 100->32); client kill attributed (kills=1, score=150 incl. headshot bonus); late-join + host-left disband observed working.
- Verified solo combat after AI fix: pinned grunt in combat state fires and hits player (hp 100->82), RMB fire kills with headshot bonus (150 pts).
- Fixed during verification: (1) NetClient.start() now triggers host onStart locally (server only relays to others); (2) host no longer hard-pauses on pointer-lock loss/window blur (would freeze the whole co-op session); (3) socket.io transports polling->websocket order for proxy reliability.

Stage Summary:
- All enemies (grunt/heavy/sniper + bosses) actively fire at the nearest player — solo AND multiplayer.
- Multiplayer co-op: AI enemies by default; "MULTIPLAYER" menu -> create squad (generate code) or join with code -> host starts -> shared open-world operation with synced enemies, shots, kills, pickups, squad HUD.
- Artifacts: src/game/{entities,net,engine}.ts (modified), src/game/net.ts (new), mini-services/game-server/{package.json,index.ts} (new), src/components/game/GameShell.tsx (menu/lobby/HUD).
- Controls unchanged: WASD move, Space jump, Shift sprint, C crouch, R reload, RIGHT mouse = fire, LEFT mouse = aim, ESC pause, M mute. Solo death -> restart with new enemy variant; MP death -> auto redeploy.
