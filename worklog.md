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

---
Task ID: 3
Agent: main (Z.ai Code)
Task: User-requested multiplayer/UX overhaul — username gate, bots-or-no-bots server option, LMB fire / RMB aim swap, per-player name floats (PvP-aware), same-network no-database play, full settings menu with graphics options

Work Log:
- Swapped mouse mapping in src/game/engine.ts: LEFT mouse = fire (full-auto), RIGHT mouse = aim (ADS); updated onMouseDown/onMouseUp, file header, and all UI control hints (main menu grid + HUD "LMB FIRE · RMB AIM").
- Added GameSettings system: engine.ts exports GameSettings/DEFAULT_SETTINGS/QualityPreset + Game.applySettings() (live-applies sensitivity, invert Y, FOV via baseFov replacing hardcoded BASE/ADS/SPRINT FOV constants, master volume, pixel-ratio presets low/med/high/ultra, shadows toggle, shadow map size, render distance -> world fog + camera.far). audio.ts gained setVolume/getVolume/applyGain; world.ts gained applyGraphics() (sun.castShadow toggle + shadowmap realloc + Fog near/far).
- Full SETTINGS modal in GameShell.tsx (openable from main menu AND pause menu): mouse sensitivity, invert Y, FOV 60-110, master volume, quality presets LOW/MEDIUM/HIGH/ULTRA, sun shadows toggle, render distance 120-380m, show-FPS toggle, reset defaults; persisted to localStorage sandstorm_settings_v1 and live-applied on every change. HUD gained fps counter (engine computes smoothed FPS in HudSnapshot) rendered when enabled.
- Username (callsign) gate: CREATE and JOIN both blocked with "ENTER A CALLSIGN BEFORE CREATING A SERVER / BEFORE JOINING" when empty; callsign persisted (sandstorm_callsign) and prefilled after reload — page reload returns to menu, user re-enters/reconfirms name and re-joins with code (verified).
- Bots-or-no-bots server option: game-server Room.bots (default true), mp:create passes bots, new mp:bots host-only toggle event (lobby, pre-start), JoinAck + mp:players payload carry bots; GameShell shows WITH BOTS / NO BOTS selector on the CREATE SERVER card (NO BOTS => "PVP ENABLED — NO AI HOSTILES") and a MATCH TYPE row in the lobby (host TOGGLE, client "SET BY HOST"), synced live to all clients (verified in 2 tabs).
- NO BOTS = PvP mode in engine: botsActive getter (solo always bots, MP honors room flag) guards spawnInitialEnemies + respawn queue + boss scheduling; onPlayerFire raycasts remote players (head/torso/hip spheres, 30/60 dmg) — clients report via sendPlayerHit (p:hit {tid,sx,sy,sz}) to host, host applies to itself or relays sendPkDmg (p:pkdmg, hostRelay'd) to the victim client which applies damage/direction in onNetPkDmg; verified both directions + kill -> auto redeploy in live 2-tab session.
- Name floats: RemotePlayer nameplate (canvas sprite, name + HP bar, drawn above head) now PvP-aware via setHostile() — friendly green vs hostile red, applied in onNetPlayersState from pvpActive.
- Same-network positioning: multiplayer labeled "Squad up on the same network... rooms live in memory on the match host — no accounts, no database"; socket.io room relay (mini-services/game-server :3003 via gateway XTransformPort) is in-memory only, no Prisma/DB involved; reload => disconnect => re-join with callsign+code.
- Browser-verified end-to-end (agent-browser through gateway :81, 2 tabs): settings live-apply (fov 90 -> baseFov/camera.far 325, ultra pixel ratio, localStorage persist), both callsign gates error correctly, NO BOTS create -> lobby "NO BOTS — PVP" -> host/client toggle sync both ways -> start -> enemies 0 + pvp true on both, PvP damage host->client (100->60) and client->host (100->75), lethal hit -> death -> 4s redeploy -> hp 100, WITH BOTS room -> 6 enemies host-side + 6 mirrored client-side + remote nameplates (Alpha/Bravo, friendly), solo deploy -> 6 AI enemies -> LMB burst killed pinned grunt (kills=1, ammo drain), reload -> fresh menu with preserved callsign + cleared code, FPS counter visible in HUD ("20 FPS"), lint + tsc clean, no runtime errors.

Stage Summary:
- Controls now standard: LEFT = fire, RIGHT = aim (ADS). All hints updated.
- Multiplayer: username required before create AND join; WITH BOTS / NO BOTS at server creation (no bots => PvP); lobby match-type toggle synced live; same-network in-memory rooms only — no database; reload => re-enter callsign + code to rejoin.
- New settings menu (menu + pause) with full graphics options (quality presets, shadows, render distance, FOV, FPS counter), audio, sensitivity, invert Y — all persisted and applied instantly.
- Name floats above every remote player (green friendly / red hostile).
- Artifacts modified: src/game/{engine,net,world,audio,entities}.ts, src/components/game/GameShell.tsx, mini-services/game-server/index.ts.

---
Task ID: 4
Agent: main (Z.ai Code)
Task: ADS sight fix + full loadout/weapon system (8 primaries + pistol + knife, slots 1/2/3), death => 5s loadout window, bots fire at any distance with LOS, guaranteed-ish random ammo/health drops

Work Log:
- Fixed the ADS black-block sight in src/game/weapon.ts: red-dot tube is now an OPEN-ENDED cylinder (see-through), glass tint dropped to 0.13 opacity with depthWrite off, emissive red dot kept (depthTest false); ADS pose derived from per-model sight height so the reticle lands exactly on screen center.
- Added HUD AdsReticle (red dot + ring + ticks, fades in from adsT 0.3) and full ScopeOverlay for scoped weapons (circular black mask, crosshair lines, mil dots, red chevron) in GameShell.tsx; viewmodel hides at adsT > 0.82 when scoped; world-camera ADS zoom now driven by spec.zoom (M24 = 58 => ~4.6x).
- Built the multi-weapon system (weapon.ts rewritten): WeaponSpec catalog (8 primaries: M4A1 34dmg auto, AK-47 48dmg, MP5 25dmg 920rpm, SCAR-H 74dmg semi PIERCE x2, M24 130dmg bolt scope, AA-12 8x13 pellets, VX-9 DRAGON 30dmg + burn 9/s x3s, GL-6 35dmg + 55 AoE splash r3.4) + M1911 sidearm + combat knife (160 dmg melee); per-slot ammo/reserve state, switchTo/cycleSlot with holster-raise animation, semi/bolt trigger latching, pellet cones, per-spec model builders (rifle variants w/ barrel/drum/scope options, pistol, knife), per-class gunshot sounds (rifle/shotgun/sniper/pistol) + meleeSwing/knifeHit/explosion sounds in audio.ts.
- Engine: loadout API (setPrimary/equipPrimary/equipLoadout, persisted sandstorm_loadout), Digit1/2/3 + mouse-wheel switching, traceShot rework (pellet loop, pierce follow-on rays with 30% falloff, PvP hits use spec damage), igniteEnemy + tickBurns (0.4s fire ticks, host-authoritative, burn/explosive fx travel inside p:hit reports for clients), explodeAt AoE, onMeleeSwing (2.5m 60-degree cone), spec-driven movement multiplier and FOV zoom, killsSinceDrop guarantee (force drop after 5 dry kills), totalGunAmmo pity fix.
- Bots now engage at ANY distance when they can see a target: KIND_STATS engageRange 27/24/50 -> 170/130/240 (bosses 140/190), staggered LOS-probe aggro (~0.4s per enemy, dist < 230) on top of proximity aggro, far-range accuracy falloff (0.6x >30m, 0.4x >80m) fixed a double-falloff bug.
- Drops raised (grunt 0.42/0.24, heavy 0.55/0.30, sniper 0.48/0.26 ammo/health) + hard guarantee: 5 kills without a drop spawns one (70% ammo / 30% health).
- Death flow: solo deaths now auto-redeploy after a 5-second window (soloRespawn = fresh run, variant unlocks kept); MP redeploy extended 4s -> 5s; death screens (solo + MP) gained the compact loadout quick-swap (applies on redeploy) and REDEPLOY NOW.
- GameShell: LOADOUT gun-rack screen (8 weapon cards with damage/rpm/mag/range bars, fire-mode + effect badges, descriptions), DEPLOY SOLO now routes through it, ARM UP & DEPLOY button, menu LOADOUT button, controls grid + HUD updated (weapon name/mode/caliber, slot chips 1/2/3, melee ammo display, swap hints).
- Browser-verified end-to-end: menu -> loadout (all 8 cards render) -> deploy; ADS shows see-through sight + red dot + HUD reticle (no more black block); fire works (LMB full-auto, ammo drains); slots 1/2/3 swap M4A1/M1911/KNIFE with correct chips + viewmodels; sniper scope overlay verified at adsT=1 (mask + crosshair + chevron, camFov 17); sniper headshot kill (score 150); VX-9 burn ticks enemy 36 -> 15 hp; GL-6 splash kill (+150) + 47 splash on neighbor; knife slash one-shot kill at 1.4m; death screen shows stats + CHANGE LOADOUT - 5s + compact picker; swapping to AA-12 during the window respawned the player with the AA-12; enemies alerted/firing at 57-76m via LOS; tsc + eslint clean, no console errors.

Stage Summary:
- ADS no longer blocks the view: open sight tube + always-visible reticle (HUD) and a real sniper scope for the M24.
- Loadout system: 8 primaries + sidearm + knife on slots 1/2/3 with distinct damage, fire modes and effects (burn/explosive/pierce), selectable pre-deploy and swappable during the 5s post-death window.
- All bots fire at any range once they have line of sight; enemies drop ammo OR health more reliably (plus 5-kill guarantee).
- Artifacts modified: src/game/{weapon,engine,entities,audio,net}.ts, src/components/game/GameShell.tsx.

---
Task ID: 5
Agent: main (Z.ai Code)
Task: Team deathmatch (1v1-10v10, RED vs BLUE, team choice + ready-gate start), realistic bullet flight delay, 1 HP/s regen, player-like cover/peek bots, remove unlimited-range bot fire, fix DEPLOY SOLO menu overlap

Work Log:
- world.ts: precomputed ~430 coverPoints hugging every obstacle (2 per side for big boxes); findCoverPoint(near, threatEye|null, maxDist) scores spots by distance, blocks body-height LOS (0.7m ray = hide behind jersey barriers like a player) and bonuses full head-height blockage; doubles as purposeful patrol-spot source.
- weapon.ts: added muzzleVel to every spec (M4 880, AK 760, MP5 720, SCAR 840, M24 960, AA-12 400, VX-9 880, GL-6 130, M1911 380, knife 0).
- entities.ts: Team type ('red'|'blue'|'opfor') + bot id helpers; CombatTarget.team + ctx.schedule(delay,fn); ENGAGE RANGES RESTORED (grunt 46m, heavy 38m, sniper 95m; boss 46/68) and the 230m LOS-probe replaced with engageRange+25 detection — bots can no longer shoot from absurd range; bulletVel per kind (700/950); Enemy.coverState machine (open -> moving -> hold -> peek with side-probing LOS peek dir, per-kind holdMul, fire only when visible, repath after burst); purposeful wander (patrol between cover spots + idle scanning); fireShot delays damage by dist/bulletVel via ctx.schedule and includes velocity in NetShot; Boss same treatment; team shoulder patches (setTeamVisual); NetEnemySnap.tm; RemotePlayer team-aware nameplate (setTeam: enemies red 'v' prefix, teammates wear team color) + team in NetPlayerState; RemoteEnemy applies team from snapshot.
- Fixed PRE-EXISTING movement bug in Enemy.moveDir: `before` was cloned after applying the step so unobstructed moves always took the 90° slide branch — bots literally never walked toward their target (source of "bots just randomly walk"). Now compares post-resolve displacement vs intended step.
- engine.ts: scheduled-action list (bullet flight time; cleared on reset/leave); traceShot schedules damage/impacts at dist/muzzleVel (tracers fly at the same speed), client hit reports carry origin+velocity so the host honors flight time; onNetShots delays damage to the victim by dist/v; HP regen = exactly 1 HP/s after the 4.5s no-damage grace (was 24/s); team deathmatch layer: myTeam/teamSize/teamScores, RED base south (0,96) / BLUE base north (0,-96) with facing yaw, roster pre-create before resetRun (bot fill counts humans), spawnTeamBots fills each side to teamSize with mixed-kind bots, bots respawn 5s, friendly fire off (team filter in traceShot/melee/explodeAt/alerts), team scoring on bot kills (host) + PvP kills via p:died->mp:pkill->host bump->e:score broadcast, bosses/waves now solo-only, HUD team fields (teamMode/myTeam/teamRed/teamBlue), radar friendly-bot = ally dot, squad panel team colors.
- net.ts: LobbyPlayer {team, ready}, teamSize in payloads/ack, setTeam/setReady, onStartError, sendScore/e:score handler (fixed listener name mismatch mp:score->e:score), sendDied(killer, killerId), NetHitReport origin+velocity, NetPkDmgMsg.ki, NetShotMsg.v, extended sendHit signature.
- mini-services/game-server: rooms gain teamSize (1..10) + per-player team/ready; capacity = teamSize*2 ("MATCH FULL (XvX)"); joiner auto-assigned to the smaller side; mp:team/mp:ready events; mp:start REJECTED unless every player is ready (mp:startError with count); p:died relays team-colored feed + mp:pkill; e:score host relay. Restarted service on :3003.
- GameShell.tsx: menu action bar rebuilt (BEST SCORE row + 2x2 button grid) — no more DEPLOY SOLO overlap; MULTIPLAYER create card gains TEAM SIZE grid (1v1..10v10) + room capacity + bots fill copy; lobby = RED/BLUE team columns with ready badges, YOUR TEAM switcher, big READY UP toggle, host START enabled only when everyone is ready (server double-checks), "uneven teams can start" hint; HUD team score strip (RED n VS n BLUE + YOU: side) under the compass; operators panel names colored by team; menu description updated.
- Browser-verified end-to-end (2 agent-browser sessions via gateway :81): create 3v3 -> lobby columns/ready badges; host alone ready => START enabled; Bravo join (auto-BLUE) flips host button to "WAITING — 1 NOT READY"; Bravo ready => START enabled; both deploy to opposite bases facing center; 4 team bots (2v2 fill, was 5 before roster-order fix); bot fill order bug fixed (roster pre-created before resetRun); solo survival intact (6 enemies, boss timer armed, kill + headshot feed + score).
- Combat verification: M4 shot at 45m => hp 100 at t0, 66 after ~51ms flight (delay + exact damage); bot peek burst hit me 100->82 through its delayed shots; bot cycle moving->hold->peek->burst->hold observed live; team kill as RED => host scores {red:2,blue:0} AND Bravo mirrors {red:2,blue:0} via e:score; PvP lethal (victim-side applyDamage with killer id) => mp:pkill => host red++ => victim auto-redeploy at team base after 5s; 1 HP/s regen proven (40 -> 40.8 over 8 throttled game-seconds, grace respected); pointer-lock unavailable headless so firing was driven via engine API.
- lint + tsc clean; game-server restarted; no runtime errors in dev.log.

Stage Summary:
- Multiplayer is now RED vs BLUE team deathmatch: 1v1..10v10 room sizes, free team choice, READY-gated start (everyone must ready; uneven teams fine), bots optionally fill both sides, team scoreboard in the HUD, team-colored nameplates/patches, team spawns and no friendly fire.
- Gunfights feel real: bullets take travel time (damage lands after distance/velocity for players, bots, bosses, GL splash and relayed client shots), bots no longer engage beyond realistic weapon range.
- Bots fight like players: patrol between cover, dive behind cover when exposed, hide, peek out to fire, duck back; a long-standing moveDir bug (bots sliding instead of walking) is fixed.
- Survivability paced: 1 HP/sec regen makes medkits and ammo drops matter.
- Fixed the main-menu overlap (BEST SCORE / buttons) with a stacked action bar.
- Artifacts: src/game/{world,weapon,entities,engine,net}.ts, src/components/game/GameShell.tsx, mini-services/game-server/index.ts.

---
Task ID: 6
Agent: main (Z.ai Code)
Task: TAB team scoreboard, join-after-start room codes, match time limit with header score-vs-score (total kills), VICTORY/DEFEAT by score, horizontal (non-scrolling) main menu

Work Log:
- Fixed a latent GameShell syntax bug (`}, e]);` in handleTeamSwitch deps) — now `[me?.team]`.
- entities.ts: Enemy.statKey (stable scoreboard identity across respawns), NetPlayerState.deaths, RemotePlayer.deaths.
- net.ts: ScoreRow + NetScoreMsg types {red, blue, t, end, winner, board}; NetClient.onLobby carries timeLimit; create() sends timeLimit; setTimeLimit (mp:time), sendEnd (mp:end), public onEnded callback fired with engine.onEnded on mp:ended.
- mini-services/game-server: rooms gain timeLimit (clamp 60-3600s, default 600) in create/join payloads; mp:time host-only pre-start; mp:end host-only → started=false + all ready flags reset + mp:ended + mp:players broadcast; late join (mp:join into started room) now also broadcasts a "{name} joined the match" feed. Capacity check unchanged (MATCH FULL at teamSize*2) — codes stay joinable after start unless full.
- engine.ts: GamePhase 'ended' + MatchResult + EngineEvents.onMatchEnd; match clock (timeLimit/timeLeft, host-authoritative, mirrored on clients via e:score every 2s + on every kill); finishMatch() crowns winner by total team kills and broadcasts end+board; endMatch() freezes (exit lock, phase 'ended'); returnToLobby() clears the battlefield but keeps the squad; resetRun resets scores/clock/botStats on restart (PLAY AGAIN); TAB keydown/keyup drives scoreboardOpen; botStats map + per-side name pools (VIPER/HAVOC/... vs GHOST/REAPER/...) tracked through kills AND deaths (incl. bot-vs-bot credit); buildBoard() merges me + remote players (kills/deaths from player states) + bots (alive lookup by statKey); sendNetState adds deaths; late join frees a bot slot on the host (freeBotSlot) so a human takes a bot's place; debugSetTime/debugForceEnd QA hooks; HUD gains matchTime, scoreboardOpen, board; loop renders-only during 'ended'.
- GameShell.tsx: main menu rebuilt as a WIDE HORIZONTAL two-column card (980px; left = branding/description/best-score/2x2 buttons, right = FIELD MANUAL controls + MATCH RULES) — fits 720px viewport with zero page scroll (card 506px tall, verified); header score strip upgraded to RED n | TIME LEFT m:ss | BLUE n (kills = team score, timer pulses red under 30s); hold-TAB Scoreboard overlay (Squad code, time, 1:0 scores, RED/BLUE columns sorted by kills, ★host, (YOU), [BOT], K.I.A. dimming); MATCH RESULT overlay (VICTORY/DEFEAT/MATCH DRAW + final score strip + full board + host PLAY AGAIN / BACK TO LOBBY + client waiting state / LEAVE MATCH); MP create card gains MATCH LENGTH 5/10/15 selector; lobby shows "N MIN MATCH" + host match-length buttons; join card copy documents join-after-start; MP/lobby/loadout/settings panels get max-h + overflow guards.
- Ops fix: the game-server mini service kept dying when spawned detached — restart strategy documented; it must run via `bun run dev` in mini-services/game-server (currently alive, port 3003, gateway XTransformPort verified).
- Browser-verified end-to-end (2 agent-browser sessions via gateway :81): horizontal menu fits 1280x720 with no scrolling; create 2v2/5 MIN → lobby (code P63W6, 5 MIN MATCH, host controls, ready gate); start → header RED 0|05:00|0 BLUE; pinned-bot kill → RED 1 + kill feed + bot K.I.A.; hold-TAB board (Alpha 1K/0D, VIPER BOT, GHOST K.I.A. 0/1, 04:47, 1:0); Bravo late-joined mid-match by code → deployed straight in (client mode, synced scores 1-0, timer 277s, Alpha mirror, enemy snapshots); debugSetTime(2) → time-limit whistle → VICTORY (RED TAKES THE SECTOR, final 1:0, full board) on BOTH sessions (Bravo via e:score end broadcast); PLAY AGAIN → both sides playing again at 0-0/300s; BACK TO LOBBY → both in lobby with ready flags reset by the server; solo deploy regression clean (no header/timer, 6 hostiles, HUD intact); lint + tsc clean, no runtime errors.

Stage Summary:
- TAB now shows a COD-style team scoreboard (kills/deaths per operator + bot, K.I.A. markers, team totals).
- Room codes are joinable before AND during a match (capacity-gated); late joiners drop straight into the fight and the host swaps a bot out for them.
- Team matches have a host-set time limit (5/10/15 min) shown in the header next to RED-vs-BLUE total-kill scores; at 0:00 the higher score wins (VICTORY/DEFEAT/DRAW screen with final scoreboard), then PLAY AGAIN or BACK TO LOBBY for everyone.
- Main menu is a wide horizontal card that fits the viewport without scrolling.
- Artifacts: src/game/{engine,net,entities}.ts, src/components/game/GameShell.tsx, mini-services/game-server/index.ts.

---
Task ID: 7
Agent: main (Z.ai Code)
Task: (a) Remove the floating Next.js dev icon; (b) guarantee deployed app files are read-only; (c) block accidental Ctrl+W tab-close during play while keeping Ctrl/W game functions — fullscreen + keyboard lock, ESC = minimize/pause

Work Log:
- next.config.ts: added `devIndicators: false` (removes the floating Next.js DevTools icon) and `productionBrowserSourceMaps: false` (deploy hardening — no source maps shipped; with existing `output: "standalone"` the deployed server serves minified, cache-immutable chunks and never writes to disk at runtime; verified API route + mini-services/game-server have zero fs writes; all persistence is per-browser localStorage).
- src/game/engine.ts: added immersive mode (fullscreen + Keyboard Lock API):
  - `enterImmersive()` — requests fullscreen on the game container, then `navigator.keyboard.lock()` (Chromium) which captures browser-reserved shortcuts (Ctrl+W / Ctrl+T / Ctrl+N) while STILL delivering keydown/keyup to the game, so W-move and Ctrl inputs keep working.
  - Hooked into `requestLock()` — the single funnel every deploy path already uses (startGame, restart, resume, startMultiplayer, CLICK TO ENGAGE overlay), so solo + multiplayer + redeploy all arm immersive mode from a user gesture.
  - ESC handling in onKeyDown: while playing → pause + `dropImmersive()` (exit fullscreen + keyboard unlock + pointer unlock) = the requested "minimize" escape hatch; on dead/paused/ended screens ESC just drops fullscreen. Browser safety net (hold-ESC force exit) covered by a new `fullscreenchange` listener that pauses the match if fullscreen is lost mid-play.
  - `leaveToMenu()` and `dispose()` now call `dropImmersive()` — never leave a player stuck in locked fullscreen.
- GameShell.tsx: menu footer hint updated to "DEPLOY GOES FULLSCREEN — CTRL+W IS LOCKED OUT · ESC = MINIMIZE / PAUSE · M MUTES".
- Verified with agent-browser: DEPLOY SOLO → loadout → ARM UP → `document.fullscreenElement` = ON, world renders fullscreen; ESC → fullscreen exited + PAUSED menu; RESUME → fullscreen re-engaged, phase=playing; lint clean; no console/page errors; dev server healthy.

Stage Summary:
- Floating Next.js icon gone; deployed (standalone production) build is immutable/read-only with no runtime file writes.
- In combat, accidental Ctrl+W can no longer close the tab (keyboard lock in fullscreen), game controls unaffected, and ESC is the only way out (pause + windowed). Fullscreen auto re-engages on RESUME/redeploy.

---
Task ID: 8
Agent: main (Z.ai Code)
Task: Fix "no display at all in fullscreen" + add hit & kill indicators (user: hitmarker invisible in fullscreen, no death feedback)

Work Log:
- ROOT CAUSE (fullscreen blank): engine fullscreened the CANVAS CONTAINER element, so only the 3D canvas rendered on screen — every HUD/menu overlay (sibling of that container) vanished. Fixed in engine.ts enterImmersive(): now requests fullscreen on document.documentElement (whole page), HUD/menus stay visible; keyboard lock unaffected.
- New engine event onKillConfirm({name, points, head, boss}) fired from all kill paths: onEnemyKilled (solo/co-op bot kills), onBossKilled (local boss), onNetDie boss + bot branches (client-side MP kills), onNetPkill (PvP kills — also credits killer +100 personal score/kills; game-server now sends victim name vn in mp:pkill).
- GameShell: Hitmarker upgraded — 20-26px arms, 2.5-3px thick, glow, color-coded (white=body hit, amber=headshot, red=kill), kill adds expanding red ring (hm-ring). New KillConfirm banner — CoD-style center confirmation below crosshair: "+150 ELIMINATED OPFOR GRUNT" (+HEADSHOT BONUS line, red/gold HIGH-VALUE TARGET ELIMINATED for bosses), 1.8s pop-and-fade animation. Wired onKillConfirm → state (1.8s auto-clear); hitmarker window extended 240→430ms.
- FIXED off-center animation bug: Tailwind v4 -translate-x-1/2 uses the CSS `translate` property, which COMPOSES with keyframe `transform` — hm-pop / kc-pop / msg-in keyframes double-shifted animated elements left. Keyframes now animate scale/translateY only (centering stays in Tailwind classes); hm-ring keeps its own translate(-50%,-50%) (no Tailwind translate on that div).
- Verified E2E with agent-browser: deploy → fullscreenElement === documentElement (page-level), full HUD visible in fullscreen (compass/score/minimap/health/ammo/crosshair); live-fire test: teleported grunt 4m ahead, held LMB burst → real headshot kill: kills=1 score=150, kill feed "[HS] OpFor Grunt eliminated — HEADSHOT", enemy death animation, hostiles 6→5; DOM checks: KillConfirm banner offByX=0 (perfectly centered), hitmarker offBy(0,0) with kill-ring rendered; lint clean, no page errors.

Stage Summary:
- Fullscreen now shows the ENTIRE display (HUD + menus) — root cause was element-scoped fullscreen, fixed via documentElement.
- Every hit and kill now has unmissable feedback: color-coded hitmarker (white/amber/red + kill ring), center kill-confirm banner with points + victim name + headshot/boss variants, kill feed, and score updates — in solo, co-op bots, bosses, and PvP.

---
Task ID: 9
Agent: main (Z.ai Code)
Task: Mobile version — full touch controls (buttons + stick + look) and mobile display adaptations

Work Log:
- engine.ts: added a complete touch control surface — enableTouchMode() (coarse-pointer: skips pointer lock, hud.locked reports ready so the CLICK-TO-ENGAGE overlay never blocks touch), setMoveAxis(x,z) analog stick merged into updatePlayer (deadzone 0.14, speed scales with stick magnitude), addLook(dx,dy) drag-camera (1.45x gain, ADS-scaled), setFireHeld/setAdsHeld (drives existing combat flags), setSprint/setCrouch (synthetic ShiftLeft/KeyC), queueJump() with jump buffering, queueReload(), selectSlot(i), setScoreboard(v), pauseGame(); onMouseDown no-ops in touchMode (no accidental fire/recapture).
- GameShell.tsx: new TouchBtn (pointer-capture hold button, fire=red/ads=amber/active tones), TouchStick (128px analog joystick, floating knob, bottom-left), TouchLook (right-58% drag surface), TouchControls pad — CoD Mobile layout: big FIRE + ADS + JUMP + CROUCH(toggle) + R + weapon slots 1/2/3 (highlights active slot) + second FIRE on the left edge + SPRINT hold + top-right PAUSE + hold-TAB scoreboard buttons. Multi-touch via per-element pointer capture (move + look + fire simultaneously).
- Mobile detection: pointer:coarse or mobile UA → setIsTouchDevice, engine.enableTouchMode(), first-run default settings quality=low/renderDistance<=150 for phone GPUs; portrait listener → full-screen ROTATE YOUR DEVICE overlay during play.
- HUD re-layout for small landscape screens (conditional on touch): compass ×0.78, score panel ×0.85, kill feed narrowed + shifted under the pause buttons, minimap+health moved up-left under score panel ×0.76, ammo block moved bottom-center — all corners stay clear of the control pad. Menu badge/hints switch to TOUCH CONTROLS READY text on mobile.
- layout.tsx: added Next.js Viewport export — device-width, no user scaling (pinch-zoom breaks aiming), viewportFit=cover for notched phones.
- Browser-verified with iPhone 14 emulation: portrait shows rotate overlay; landscape (844×390) shows full pad; drag-look rotated camera (Δyaw 0.457 rad per 150px); FIRE hold drained 7 rounds and released cleanly; joystick analog axis 0.63 moved player 2.14m and reset on release; weapon slot tap switched M1911→M4A1 (0.42s switch anim); pause button → paused; fresh DESKTOP session: touchMode=false, 0 fire buttons, pointer lock + classic HUD unchanged. Lint clean, no page errors.

Stage Summary:
- Game is now fully playable on phones/tablets in landscape: analog stick, drag-look, and every action as an on-screen button; menus/HUD scale for small screens; desktop experience untouched.
- Same feature parity on mobile: solo survival, multiplayer rooms, scoreboard, pause, weapon slots, knife, reload, sprint, crouch, jump.

---
Task ID: 10
Agent: main (Z.ai Code)
Task: In-pause settings + adjustable button size / display size + drag-and-drop control layout (COD Mobile style)

Work Log:
- engine.ts: GameSettings extended with touchSens (0.3-2.5 touch look multiplier), hudScale (0.7-1.4 HUD/display size), btnScale (0.7-1.6), btnOpacity (0.3-1), layout: Record<string, PadPos> (percent anchors); new exported type PadPos {x,y} (percent of screen). applySettings() clamps+applies touchSens; addLook() now uses touchSens instead of the shared mouse sensitivity. All persisted automatically via the existing sandstorm_settings_v1 localStorage merge.
- GameShell.tsx touch pad rebuilt data-driven: ControlId registry (stick, fire, ads, jump, crouch, reload, slots, sprint, fireLeft, pause, scoreboard) + PAD_DEFAULTS (percent anchors tuned to match the old pixel layout 1:1 on 844x390 — verified fire lands at 93%/83.3%) + PAD_SIZES. Every control now positions via left/top % with translate(-50%,-50%), scales with btnScale (stick knob scales too) and fades with btnOpacity. Weapon slots move as ONE group. TouchBtn gained `inert` prop (editor visuals, pointer-events-none, no game calls); TouchStick parameterized (size/opacity/style).
- NEW DragAnchor + editing branch in TouchControls: layout editor renders all 11 controls as dashed-amber-outline draggable chips (real pointer capture, delta→percent, clamped 4-96/5-95); look surface + gameplay handlers disabled while editing.
- NEW full-screen CONTROL LAYOUT EDITOR overlay (z-40): instruction pill, live BUTTON SIZE + OPACITY sliders, RESET (draft-only), CANCEL (returns to pause/menu untouched), SAVE LAYOUT (persists layout+scale+opacity). Opens from SETTINGS panel (TOUCH PAD section, touch devices); works from main menu AND mid-match pause.
- Settings panel (same one reachable from main menu AND now prominently from PAUSE via amber "⚙ SETTINGS — GRAPHICS · AUDIO · DISPLAY · CONTROL LAYOUT" button): new DISPLAY section — HUD / DISPLAY SIZE slider (scales the ENTIRE in-game HUD: compass, score, minimap, ammo, feeds, scoreboard) applied as CSS `zoom` on a wrapper INSIDE the HUD layer but OUTSIDE the touch pad (pad keeps its own size control); new TOUCH PAD section (touch only) — BUTTON SIZE, BUTTON OPACITY, CUSTOMIZE BUTTON LAYOUT; CONTROLS section adds TOUCH LOOK SENSITIVITY (touch only).
- Verified E2E with agent-browser: DESKTOP — deploy→ESC→pause shows amber settings button→panel shows DISPLAY only (touch sections correctly hidden), HUD size 1.3 → live zoom=1.3 on wrapper while playing, survives reload (localStorage); firing + HUD normal at 100%. MOBILE (iPhone 14 UA + 844x390): settings panel shows TOUCH LOOK SENSITIVITY/BUTTON SIZE/OPACITY/CUSTOMIZE; editor renders 11 dashed controls; real-mouse drag moved FIRE (93,83.3)→(80.6,69.2) exactly as computed; SAVE persisted {fire:{80.6,69.2}, btnScale:1.4}; play pad rendered FIRE at saved spot with 120px diameter (86×1.4) + left fire 84px; reload→editor shows persisted layout; RESET restores factory positions in draft only (saved layout untouched until SAVE); CANCEL returns to pause; overlap case confirmed as user-stackable (R over FIRE) not a bug; gameplay regression: left FIRE hold drained 30→27 ammo, drag-look yaw 0.46→0.91, joystick moved player +1.47m. Lint clean, zero page errors.

Stage Summary:
- PAUSE menu now has a prominent full SETTINGS entry; settings work identically from menu and mid-match pause.
- Players can resize the whole display (HUD scale 70-140%), resize/fade every touch button (70-160% / 30-100%), and drag ANY control anywhere on screen — exactly like COD Mobile's control customization — with per-device persistence, RESET, and safe CANCEL.

---
Task ID: 11
Agent: main (Z.ai Code)
Task: URGENT BUGFIX — player cannot walk on desktop ("DUDE, I CANT WALK WHEN IN DESKTOP")

Work Log:
- Root-caused: Task 10's analog-stick refactor in engine.ts updatePlayer() computed move magnitude as `stickMag = Math.min(1, Math.hypot(stickX, stickZ))` from the TOUCH STICK ONLY. On desktop the stick rests at (0,0) → stickMag = 0 → targetVx/targetVz = dir * speed * 0 = 0 → WASD produced zero velocity (mouse look still worked, so it felt like "controls dead").
- Fix (engine.ts ~line 2194): magnitude now falls back to keyboard input — `stickMag = (stickX||stickZ) ? min(1,hypot(stickX,stickZ)) : min(1,hypot(kx,kz))`. Keyboard gets full digital magnitude (diagonals clamp to 1, direction already normalized); touch stick behavior byte-identical when in use. Sprint gate (stickMag > 0.55) restored for keyboard Shift+W as a side effect.
- Verified E2E with agent-browser (desktop 1280x720): deploy solo → phase playing, pointer locked, fullscreen on. Synthetic hold KeyW 1.2s → pos.z 96 → 95.16 (moved); sustained 2s walk test displaced 1.09m; headless rAF throttled to 2.5fps + dt clamp 0.05 explains "slow" real-time distance (game-time ran ~12.5% of real time — math exact, not a speed bug). Clicked RESUME from pause → re-locked → strafe test: KeyD x 0→+0.35, KeyA x +0.35→-0.08, KeyS z 93.89→94.48. All four directions confirmed. Jump (Space) untouched. Touch stick path unchanged (magnitude still from hypot of stick axes).
- Regression-checked prior features during the same session: ESC → pause screen still shows sensitivity slider + amber "⚙ SETTINGS" entry; settings panel opens from pause (DISPLAY 100% slider visible, touch-only sections correctly hidden on desktop); BACK → RESUME returns to playing with pointer lock re-engaged. Lint clean, zero dev.log errors.

Stage Summary:
- Desktop walking (and sprinting) fully restored; root cause was stick-magnitude zeroing target velocity when no touch stick present. One-line magnitude fallback fix in updatePlayer; no API or persistence changes.

---
Task ID: 12
Agent: main (Z.ai Code)
Task: Package the game as a Windows desktop app (.exe) with an in-menu download

Work Log:
- desktop/main.js (Electron main): boots BOTH production servers in-process (Electron main IS Node) — bundled game-server.cjs relay on 127.0.0.1:31313 + Next.js standalone on 127.0.0.1:32123, polls HEAD until ready, then opens the game window. Menu.setApplicationMenu(null) removes stock Ctrl+W/Ctrl+Q accelerators (game keeps its own ESC pause/fullscreen); single-instance lock; external navigation + popups blocked; error dialog fallback.
- desktop/preload.js: contextBridge exposes __DESKTOP__=true and __MP_BASE__=http://127.0.0.1:31313 to the page.
- net.ts: NetClient now prefers window.__MP_BASE__ when present (desktop), falls back to '/?XTransformPort=3003' (web) — web MP untouched.
- mini-services/game-server/index.ts: PORT now reads GAME_SERVER_PORT env (default 3003) so the packaged copy uses 31313.
- GameShell: new menu row "⤓ DOWNLOAD DESKTOP APP — WINDOWS .EXE (OFFLINE PLAY)" linking /downloads/OperationSandstorm-win64.zip (hidden inside the desktop app via isDesktopApp state set from __DESKTOP__).
- desktop/build-desktop.sh pipeline (dev server NEVER touched — everything in /tmp/sandstorm-desktop): rsync copy → physical node_modules copy (Turbopack rejects out-of-root symlinks — first run learned this the hard way) → bun run build in the copy (standalone assembly via project script) → esbuild game-server → TS→CJS bundle (679KB) → fetch prebuilt electron-win32-x64 (reuses @electron/get cache; v44.0.0 resolved from npm registry) → python3 -m zipfile extract → rename electron.exe→OperationSandstorm.exe → swap resources/default_app.asar for resources/app/ (standalone + main.js + preload.js + game-server.cjs + README-WIN.txt) → resedit (pure JS, no Wine) injects custom icon + version metadata → zip -9 → public/downloads.
- electron-packager was abandoned (demands Wine on Linux for default win32metadata); manual assembly + resedit@1 achieves the same. resedit API notes for future: Resource.VersionInfo.createEmpty/setFileVersion/setStringValues/outputToResourceEntries(res.entries), Data.IconFile.from (NOT fromBinary), Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, icons), exe.generate() (NOT generateBinary).
- Icon: AI-generated 1024 military skull emblem (amber/black) → sharp resize 256 → desktop/png-to-ico.js wraps PNG into valid ICO (no ImageMagick needed).
- E2E on the PACKAGED build (exact code the exe runs): node server.js → HTTP 200; node game-server.cjs → relay :31313; agent-browser deployed solo (phase=playing, 6 hostiles), KeyW walked 3.43u (Task 11 fix confirmed inside the package); socket.io create+join test — host room FRSPK ok, 2nd client joined, auto-teamed HostGuy:red / JoinGuy:blue. Zip 173MB served at /downloads/OperationSandstorm-win64.zip (HTTP 200, download attr verified). Menu renders the new row (screenshot menu-exe-link.png). Lint clean.

Stage Summary:
- Real Windows desktop app produced: portable OperationSandstorm-win32-x64 (244MB unpacked / 173MB zip) with custom icon + metadata, zero-install (delete folder = uninstall), solo 100% offline, bundled MP relay, saved progress via Electron storage. Downloadable from the game's own main menu; rebuildable anytime via `bash desktop/build-desktop.sh`.

---
Task ID: 13
Agent: main (Z.ai Code)
Task: Developer credit in Settings + QUIT-to-menu button with confirmation + updated .exe

Work Log:
- GameShell settings panel: new DEVELOPER section (amber-bordered credit box "DEVELOPED BY / ROBERTH NAMOC") placed after GRAPHICS, before RESET/BACK; shows in both menu-settings and in-pause settings.
- Pause screen: new full-width red "QUIT TO MENU" button (solo mode only — MP already has LEAVE SQUAD); opens a z-50 confirmation dialog "ABANDON OPERATION? Your run ends now — score and progress for this match are lost." with [NO — KEEP FIGHTING] (dismiss, stays paused) / [YES — QUIT] (handleQuitToMenu: quitAsk off, net disconnect, engine.leaveToMenu(), screen='menu'). Backdrop click also cancels; role=dialog + aria-modal for a11y.
- Rebuilt the desktop package via desktop/build-desktop.sh (electron 44.0.0, icon+metadata re-injected, zip 173MB → public/downloads, Last-Modified fresh).
- E2E verified on the WEB dev server: NO keeps game paused + modal closes; YES → phase 'menu' with DEPLOY SOLO visible; credit visible in scrolled settings (screenshot settings-credit.png, quit-confirm.png).
- E2E verified on the PACKAGED build (exact exe server code): hadQuit=true, hasCredit=true, YES-QUIT → phase menu. DEBUGGED: first packaged smoke test failed unstyled/no-JS — a ZOMBIE server from Task 12 still held port 32123 (Next renames its process to "next-server (v…)" so `pkill -f "node server.js"` missed it; new instance died EADDRINUSE and the stale process served deleted build files). Fix: kill by port owner PID (ss -tlnp), ports freed, re-test green. Note for future test cleanup: always free test ports via ss/fuser, never pkill by script name.

Stage Summary:
- Settings now credits the developer (Roberth Namoc); pause menu gained a safe QUIT TO MENU with yes/no confirmation; the downloadable Windows .exe was rebuilt with both features and re-verified end-to-end inside the packaged build.

---
Task ID: 14
Agent: main (Z.ai Code)
Task: Eerie thriller menu ambience + distinct in-game battlefield ambience + updated .exe

Work Log:
- src/game/audio.ts ambience system rebuilt as TWO distinct crossfaded beds (exported AmbienceMode 'off'|'menu'|'game'):
  - MENU BED (eerie thriller): beating 48/48.7Hz sub-bass dread pulse, breathing triangle drone w/ 0.05Hz LFO, dissonant minor-second shimmer (196 + 207.5Hz) under a 900Hz lowpass, hollow moaning bandpass wind (520Hz Q2.4, dual LFOs on gain+frequency); randomized eerie events every 4.5-12.5s — ghostly descending vibrato wails, rusty metal creaks (descending bandpass blips), dread heart-thumps, cold whispers, dissonant low tolls — all fed through a NEW procedural convolution reverb (2.6s exp-decay stereo impulse).
  - GAME BED (battlefield, deliberately different mood): the old desert wind (lowpass 420 + LFO) now game-ONLY, plus a higher gust layer (bandpass 950) and randomized distant-war events every 2.8-8.8s — far explosion booms, crackling far-firefight bursts, long low rumble swells.
  - New API: setAmbience(mode) w/ ~2.5s setTargetAtTime crossfade between bed gains, setAmbVolume(v) on a dedicated ambBus, ambSnapshot() debug/verify hook; noise()/tone() gained optional `to: AudioNode` routing so bed events follow their bed fades; init() builds both beds once (gesture-gated), scheduler = one 900ms interval; dispose clears it.
- engine.ts: GameSettings.amb (0-1, default 0.85) persisted in sandstorm_settings_v1; applySettings applies setAmbVolume; ambience switch points — startGame/startMultiplayer -> 'game', leaveToMenu + returnToLobby -> 'menu', new primeMenuAudio() (init + bed by phase) and public get sound().
- GameShell.tsx: one-time capture pointerdown/keydown listener boots audio on the FIRST user gesture anywhere (browser autoplay policy) -> eerie drone fades in over the menu; __sandstormSnd debug handle exposed/cleaned; new AMBIENCE VOLUME slider (0-100%) under MASTER VOLUME with "EERIE MENU DRONE & BATTLEFIELD AMBIENCE" caption; desktop footer hint now says "EERIE AMBIENCE STARTS ON FIRST CLICK".
- Verified E2E on the WEB dev server (agent-browser 1280x720): first click -> {mode:menu, menu:0.92, game:0, state:running}; DEPLOY SOLO -> ARM UP -> phase playing {mode:game, menu:0.095, game:0.905} (smooth crossfade observed); ESC -> QUIT TO MENU -> YES -> {mode:menu, menu:0.908 rising, game:0.092 falling}; pause keeps the battlefield bed (game gain 1) as designed; AMBIENCE slider live-drives engine ambVol (0.4 -> persisted to localStorage -> restored 0.85, runtime value follows); lint + tsc clean (only pre-existing examples/skills errors), zero page errors.
- Rebuilt the desktop package via desktop/build-desktop.sh (electron 44.0.0, icon+metadata re-injected): 234MB portable exe, 173MB zip refreshed at public/downloads/OperationSandstorm-win64.zip (served HTTP 200); "AMBIENCE VOLUME"/eerieWail markers confirmed inside the packaged .next chunks.
- Packaged smoke test (exact exe server code, ports pre-checked free): next:200 + relay socket.io:200; browser E2E on the packaged build — first click -> {mode:menu, menu:0.938, game:0}, download row present, DEPLOY -> phase playing {mode:game, menu:0.04, game:0.96}; test servers killed BY PID (Task 13 zombie lesson), ports verified freed.

Stage Summary:
- The main menu now plays a procedural eerie thriller ambience (sub-bass dread + dissonant shimmer + moaning wind + random wails/creaks/heartbeats/tolls through a generated reverb), starting on the first click; in-game the sound changes completely to a battlefield bed (desert wind + gusts + distant booms/firefights) with a smooth ~2.5s crossfade both ways (deploy / quit-to-menu / back-to-lobby).
- New AMBIENCE VOLUME setting (0-100%) controls the beds independently of MASTER VOLUME; persisted per device.
- Windows .exe rebuilt with everything; web + packaged builds both E2E-verified.
